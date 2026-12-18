import { previewTypeForPath } from "../utils/preview";
import type { Response } from "express";
import { z } from "zod";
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

export const createRun = asyncHandler(async (req, res: Response) => {
  if (!req.is("application/json")) throw new HttpError(415, "Use application/json");
  const body = runBodySchema.parse(req.body);
  const run = await workflowRunnerService.startRun({
    workflowId: req.params.workflowId,
    selectedInputs: body.inputs,
    textInputs: body.textInputs,
    exportDirs: body.exportDirs,
    exportRoot: body.exportRoot,
    params: body.params
  });
  res.status(201).json({ run });
});

export const listRunHistory = asyncHandler(async (req, res) => {
  const { page, status } = z.object({
    page: z.coerce.number().int().min(0).max(10_000_000).default(0),
    status: z.enum(["await", "running", "success", "failed", "cancelled"]).optional()
  }).parse(req.query);
  const pageSize = 25;
  const filter = status ? { status } : {};
  const [total, runs] = await Promise.all([
    RunModel.countDocuments(filter),
    RunModel.find(filter).sort({ createdAt: -1, _id: -1 }).skip(page * pageSize).limit(pageSize)
      .select("workflowId workflowSnapshot.name status createdAt startedAt finishedAt workingDir steps.nodeId inputFiles.size outputFiles.size").lean()
  ]);
  const workflows = await WorkflowModel.find({ _id: { $in: runs.map((run) => run.workflowId) } }).select("name").lean();
  const names = new Map(workflows.map((workflow) => [String(workflow._id), workflow.name]));
  const summaries = await Promise.all(runs.map(async (run) => {
    const fallbackSize = [...(run.inputFiles || []), ...(run.outputFiles || [])]
      .reduce((total, file) => total + (file.size || 0), 0);
    const storageBytes = run.workingDir
      ? await fileStorageService.estimateRelativePathSize(run.workingDir).catch(() => fallbackSize)
      : fallbackSize;
    return {
      _id: run._id, workflowId: run.workflowId, status: run.status,
      workflowName: run.workflowSnapshot?.name || names.get(String(run.workflowId)) || "Workflow",
      createdAt: run.createdAt, startedAt: run.startedAt, finishedAt: run.finishedAt,
      storageBytes, stepCount: run.steps?.length || 0, outputCount: run.outputFiles?.length || 0
    };
  }));
  res.json({ runs: summaries, total, pageSize });
});

export const getRun = asyncHandler(async (req, res: Response) => {
  const run = await RunModel.findOne({ _id: req.params.runId }).lean();
  if (!run) {
    throw new HttpError(404, "Run not found");
  }
  res.json({ run });
});

export const cancelRun = asyncHandler(async (req, res: Response) => {
  const body = cancelBodySchema.parse(req.body || {});
  res.json(await workflowRunnerService.cancelRun(req.params.runId, body.itemIds));
});

const stopAfterBodySchema = z.object({
  nodeId: z.string().min(1).max(255).nullable(),
  expectedAttemptId: z.string().min(1).max(255).nullable()
});

export const setJobStopAfter = asyncHandler(async (req, res: Response) => {
  const { nodeId, expectedAttemptId } = stopAfterBodySchema.parse(req.body);
  const run = await workflowRunnerService.setJobStopAfter(req.params.runId, req.params.itemId, nodeId, expectedAttemptId);
  res.json({ run });
});

export const rerunRunFromStep = asyncHandler(async (req, res: Response) => {
  const body = rerunBodySchema.parse(req.body || {});
  res.json(await workflowRunnerService.rerunFromNode(req.params.runId, body.nodeId, body.itemId, body.itemIds,
    body.mode ? { expectedAttemptId: body.expectedAttemptId ?? null } : undefined));
});

export const bulkDeleteRuns = asyncHandler(async (req, res: Response) => {
  const { runIds } = bulkDeleteRunsSchema.parse(req.body);
  const uniqueRunIds = Array.from(new Set(runIds));
  const runs = await RunModel.find({ _id: { $in: uniqueRunIds } }).lean();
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
      await fileStorageService.removeRelativePath(run.workingDir);
    }
    await RunModel.deleteOne({ _id: runId });
    deleted.push(runId);
  }

  res.json({ deleted, skipped });
});

export const getRunLogs = asyncHandler(async (req, res: Response) => {
  const query = z.object({
    nodeId: z.string().max(255).optional(), itemId: z.string().max(255).optional(), attemptId: z.string().max(255).optional(),
    cursor: z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    before: z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional()
  }).parse(req.query);
  const run = await RunModel.findOne({ _id: req.params.runId }).lean();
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
      const window = await readLogWindow(await fileStorageService.resolveRunPath(run.workingDir, logPath), {
        cursor: query.cursor, before: query.before, complete: !isActiveStatus(source.step.status),
        limit: Math.max(4, Math.floor(256 * 1024 / Math.max(1, logSources.length)))
      });
      return { itemId: source.itemId, itemLabel: source.itemLabel, nodeId: source.step.nodeId, label: source.step.label,
        attemptId: source.step.attemptId, logPath, ...window };
    })
  );

  res.json({ logs });
});

export const getRunFiles = asyncHandler(async (req, res: Response) => {
  const run = await RunModel.findOne({ _id: req.params.runId }).select("inputFiles outputFiles").lean();
  if (!run) {
    throw new HttpError(404, "Run not found");
  }
  res.json({ inputFiles: run.inputFiles || [], outputFiles: run.outputFiles || [] });
});

async function runFilePath(runId: string, relativePath: string) {
  const run = await RunModel.findOne({
    _id: runId,
    $or: [{ "inputFiles.relativePath": relativePath }, { "outputFiles.relativePath": relativePath }, { "items.inputFiles.relativePath": relativePath }, { "items.outputFiles.relativePath": relativePath }, { "steps.logPath": relativePath }, { "items.steps.logPath": relativePath }, { "items.archivedLogs.logPath": relativePath }]
  }).lean();
  if (!run) {
    throw new HttpError(404, "Run file not found");
  }
  return fileStorageService.resolveRunPath(run.workingDir, relativePath);
}

export const downloadRunFile = asyncHandler(async (req, res) => {
  res.download(await runFilePath(req.params.runId, String(req.query.path || "")));
});

export const previewRunFile = asyncHandler(async (req, res) => {
  const relativePath = String(req.query.path || "");
  const absolutePath = await runFilePath(req.params.runId, relativePath);
  const preview = previewTypeForPath(absolutePath);
  if (!preview) throw new HttpError(415, "File type is not previewable");
  if (preview === "text" || preview === "json") {
    res.type(preview === "text" ? "text/plain" : "application/json").send(await fileStorageService.readText(relativePath));
    return;
  }
  res.sendFile(absolutePath);
});


export const listRecentRuns = asyncHandler(async (_req, res) => {
  const runs = await RunModel.find().sort({ createdAt: -1 }).limit(10)
    .select("workflowId status createdAt workflowSnapshot.name").lean();
  const workflows = await WorkflowModel.find({ _id: { $in: runs.map((run) => run.workflowId) } }).select("name").lean();
  const names = new Map(workflows.map((workflow) => [String(workflow._id), workflow.name]));
  res.json({ runs: runs.map(({ _id, workflowId, status, createdAt, workflowSnapshot }) => ({
    _id, workflowId, status, createdAt, workflowName: workflowSnapshot?.name || names.get(String(workflowId)) || "Workflow"
  })) });
});
