import type { Response } from "express";
import { z } from "zod";
import type { AuthenticatedRequest } from "../middleware/auth";
import { RunModel } from "../models/Run";
import { WorkflowModel } from "../models/Workflow";
import { fileStorageService, sanitizeFileName } from "../services/fileStorage.service";
import { workflowRunnerService } from "../services/workflowRunner.service";
import { asyncHandler } from "../utils/asyncHandler";
import { HttpError } from "../utils/httpError";
import { readLogWindow } from "../services/logReader";
import { isActiveStatus } from "../services/runState";

const runBodySchema = z.object({
  inputs: z.record(z.string(), z.union([z.string(), z.array(z.string())])).optional().default({}),
  textInputs: z.record(z.string(), z.array(z.string())).optional().default({}),
  exportRoot: z.string().trim().optional(),
  exportDirs: z.record(z.string(), z.array(z.string())).optional().default({}),
  params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional().default({})
});

const bulkDeleteRunsSchema = z.object({
  runIds: z.array(z.string().regex(/^[0-9a-fA-F]{24}$/)).min(1).max(200)
});

const rerunBodySchema = z.object({
  itemId: z.string().min(1).max(255).optional(),
  itemIds: z.array(z.string().min(1).max(255)).min(1).max(10000).optional(),
  nodeId: z.string().min(1).max(255).optional(),
  mode: z.literal("rewind").optional(),
  expectedAttemptId: z.string().max(255).nullable().optional()
}).refine((body) => !(body.itemId && body.itemIds), "Use itemId or itemIds, not both")
  .refine((body) => !body.mode || (!!body.itemId && !!body.nodeId && body.expectedAttemptId !== undefined),
    "Rewind requires one job, a step and the current attempt");

const cancelBodySchema = z.object({ itemIds: z.array(z.string().min(1).max(255)).min(1).max(10000).optional() });

function parseJsonField(value: unknown) {
  if (typeof value !== "string") {
    return value;
  }
  if (!value.trim()) {
    return undefined;
  }
  return JSON.parse(value);
}

export const createRun = asyncHandler<AuthenticatedRequest>(async (req, res: Response) => {
  const body = runBodySchema.parse({
    inputs: parseJsonField(req.body.inputs),
    textInputs: parseJsonField(req.body.textInputs),
    exportDirs: parseJsonField(req.body.exportDirs),
    exportRoot: req.body.exportRoot,
    params: parseJsonField(req.body.params)
  });
  const run = await workflowRunnerService.startRun({
    userId: req.user.id,
    workflowId: req.params.workflowId,
    selectedInputs: body.inputs,
    textInputs: body.textInputs,
    exportDirs: body.exportDirs,
    exportRoot: body.exportRoot,
    uploadedFiles: Array.isArray(req.files) ? req.files : [],
    params: body.params
  });
  res.status(201).json({ run });
});

export const listWorkflowRuns = asyncHandler<AuthenticatedRequest>(async (req, res: Response) => {
  const workflow = await WorkflowModel.findOne({ _id: req.params.workflowId, userId: req.user.id }).select("_id").lean();
  if (!workflow) {
    throw new HttpError(404, "Workflow not found");
  }
  const filter: Record<string, unknown> = { workflowId: workflow._id, userId: req.user.id };
  if (typeof req.query.status === "string" && req.query.status) {
    filter.status = ["pending", "waiting"].includes(req.query.status) ? "await" : req.query.status;
  }
  const runs = await RunModel.find(filter).sort({ createdAt: -1 }).limit(100).lean();
  const runsWithStorage = await Promise.all(
    runs.map(async (run) => {
      const fallbackSize = [...(run.inputFiles || []), ...(run.outputFiles || [])].reduce(
        (total, file) => total + (file.size || 0),
        0
      );
      const storageBytes = run.workingDir
        ? await fileStorageService.estimateRelativePathSize(req.user.id, run.workingDir).catch(() => fallbackSize)
        : fallbackSize;
      return { ...run, storageBytes };
    })
  );
  res.json({ runs: runsWithStorage });
});

export const getRun = asyncHandler<AuthenticatedRequest>(async (req, res: Response) => {
  const run = await RunModel.findOne({ _id: req.params.runId, userId: req.user.id }).lean();
  if (!run) {
    throw new HttpError(404, "Run not found");
  }
  res.json({ run });
});

export const cancelRun = asyncHandler<AuthenticatedRequest>(async (req, res: Response) => {
  const body = cancelBodySchema.parse(req.body || {});
  res.json(await workflowRunnerService.cancelRun(req.user.id, req.params.runId, body.itemIds));
});

const stopAfterBodySchema = z.object({
  nodeId: z.string().min(1).max(255).nullable(),
  expectedAttemptId: z.string().min(1).max(255).nullable()
});

export const setJobStopAfter = asyncHandler<AuthenticatedRequest>(async (req, res: Response) => {
  const { nodeId, expectedAttemptId } = stopAfterBodySchema.parse(req.body);
  const run = await workflowRunnerService.setJobStopAfter(req.user.id, req.params.runId, req.params.itemId, nodeId, expectedAttemptId);
  res.json({ run });
});

export const rerunRunFromStep = asyncHandler<AuthenticatedRequest>(async (req, res: Response) => {
  const body = rerunBodySchema.parse(req.body || {});
  res.json(await workflowRunnerService.rerunFromNode(req.user.id, req.params.runId, body.nodeId, body.itemId, body.itemIds,
    body.mode ? { expectedAttemptId: body.expectedAttemptId ?? null } : undefined));
});

export const bulkDeleteRuns = asyncHandler<AuthenticatedRequest>(async (req, res: Response) => {
  const { runIds } = bulkDeleteRunsSchema.parse(req.body);
  const uniqueRunIds = Array.from(new Set(runIds));
  const runs = await RunModel.find({ _id: { $in: uniqueRunIds }, userId: req.user.id }).lean();
  const runById = new Map(runs.map((run) => [String(run._id), run]));

  const deleted: string[] = [];
  const skipped: Array<{ runId: string; reason: string }> = [];

  for (const runId of uniqueRunIds) {
    const run = runById.get(runId);
    if (!run) {
      skipped.push({ runId, reason: "not_found" });
      continue;
    }

    if (isActiveStatus(run.status)) {
      skipped.push({ runId, reason: "run_is_active" });
      continue;
    }

    if (run.workingDir) {
      await fileStorageService.removeRelativePath(req.user.id, run.workingDir);
    }
    await RunModel.deleteOne({ _id: runId, userId: req.user.id });
    deleted.push(runId);
  }

  res.json({ deleted, skipped });
});

export const getRunLogs = asyncHandler<AuthenticatedRequest>(async (req, res: Response) => {
  const query = z.object({
    nodeId: z.string().max(255).optional(), itemId: z.string().max(255).optional(), attemptId: z.string().max(255).optional(),
    cursor: z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    before: z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional()
  }).parse(req.query);
  const run = await RunModel.findOne({ _id: req.params.runId, userId: req.user.id }).lean();
  if (!run) {
    throw new HttpError(404, "Run not found");
  }

  const logSources = run.items?.length
    ? run.items.flatMap((item) =>
        (item.steps || [])
          .filter((step) => !query.nodeId || step.nodeId === query.nodeId)
          .filter((step) => !query.itemId || item.itemId === query.itemId)
          .map((step) => ({ itemId: item.itemId, itemLabel: item.label, step, baseDir: item.workingDir }))
      )
    : (run.steps || [])
        .filter((step) => !query.nodeId || step.nodeId === query.nodeId)
        .map((step) => ({ itemId: undefined, itemLabel: undefined, step, baseDir: run.workingDir }));

  const logs = await Promise.all(
    logSources.map(async (source) => {
      const guessedLogPath = source.baseDir && !source.step.attemptId ? `${source.baseDir}/logs/${sanitizeFileName(source.step.nodeId)}.log` : undefined;
      const logPath = source.step.logPath || guessedLogPath;
      if (query.attemptId && query.attemptId !== source.step.attemptId) throw new HttpError(409, "Log attempt has changed; refresh the job");
      if (!logPath) {
        return { itemId: source.itemId, nodeId: source.step.nodeId, attemptId: source.step.attemptId, log: "", startCursor: 0, nextCursor: 0, totalBytes: 0, hasMore: false };
      }
      fileStorageService.assertUserOwnsPath(req.user.id, logPath);
      const window = await readLogWindow(fileStorageService.resolveRelativePath(logPath), {
        cursor: query.cursor, before: query.before, complete: !isActiveStatus(source.step.status),
        limit: Math.max(4, Math.floor(256 * 1024 / Math.max(1, logSources.length)))
      });
      return { itemId: source.itemId, itemLabel: source.itemLabel, nodeId: source.step.nodeId, label: source.step.label,
        attemptId: source.step.attemptId, logPath, ...window };
    })
  );

  res.json({ logs });
});

export const getRunFiles = asyncHandler<AuthenticatedRequest>(async (req, res: Response) => {
  const run = await RunModel.findOne({ _id: req.params.runId, userId: req.user.id }).select("inputFiles outputFiles").lean();
  if (!run) {
    throw new HttpError(404, "Run not found");
  }
  res.json({ inputFiles: run.inputFiles || [], outputFiles: run.outputFiles || [] });
});

export const downloadRunFile = asyncHandler<AuthenticatedRequest>(async (req, res: Response) => {
  const relativePath = String(req.query.path || "");
  fileStorageService.assertUserOwnsPath(req.user.id, relativePath);
  const run = await RunModel.findOne({
    _id: req.params.runId,
    userId: req.user.id,
    $or: [{ "inputFiles.relativePath": relativePath }, { "outputFiles.relativePath": relativePath }, { "steps.logPath": relativePath }, { "items.steps.logPath": relativePath }, { "items.archivedLogs.logPath": relativePath }]
  }).lean();
  if (!run) {
    throw new HttpError(404, "Run file not found");
  }
  res.download(fileStorageService.resolveRelativePath(relativePath));
});
