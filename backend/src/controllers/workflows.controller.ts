import type { Response } from "express";
import { z } from "zod";
import { RunModel } from "../models/Run";
import { WorkflowModel } from "../models/Workflow";
import { asyncHandler } from "../utils/asyncHandler";
import { HttpError } from "../utils/httpError";
import { resolveExecutionOrder, validateExecutionOrder } from "../utils/executionOrder";
import { workflowGraphSchema } from "../utils/validation";
import { repairWorkflowGraphHandles } from "../utils/workflowHandles";
import { workflowRunnerService } from "../services/workflowRunner.service";

const workflowBaseSchema = z.object({
  name: z.string().min(1).max(160),
  description: z.string().max(3000).optional().default(""),
  defaultExportRoot: z.string().trim().optional(),
  executionOrder: workflowGraphSchema.shape.executionOrder,
  nodes: workflowGraphSchema.shape.nodes.optional().default([]),
  edges: workflowGraphSchema.shape.edges.optional().default([])
});

function refineWorkflowEdges(value: { nodes?: Array<{ id: string }>; edges?: Array<{ id: string; source: string; target: string }> }, context: z.RefinementCtx) {
    if (!value.nodes || !value.edges) {
      return;
    }
    const ids = new Set((value.nodes || []).map((node) => node.id));
    for (const edge of value.edges || []) {
      if (!ids.has(edge.source) || !ids.has(edge.target)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Edge ${edge.id} references a missing node`,
          path: ["edges"]
        });
      }
    }
}

const workflowBodySchema = workflowBaseSchema.superRefine(refineWorkflowEdges);
const workflowUpdateSchema = workflowBaseSchema.partial().superRefine(refineWorkflowEdges);

function repairWorkflowBody<T extends { nodes?: unknown[]; edges?: unknown[] }>(body: T): T {
  if (!body.nodes || !body.edges) {
    return body;
  }
  const graph = repairWorkflowGraphHandles(workflowGraphSchema.parse({ nodes: body.nodes, edges: body.edges }));
  return {
    ...body,
    nodes: graph.nodes,
    edges: graph.edges
  };
}

function checkWorkflowOrder(nodes: { id: string; label: string }[], edges: { source: string; target: string }[], order?: string[] | null) {
  try {
    if (order) validateExecutionOrder(nodes, edges, order);
    else resolveExecutionOrder(nodes, edges);
  } catch (error) {
    throw new HttpError(400, (error as Error).message);
  }
}

export const listWorkflows = asyncHandler(async (req, res: Response) => {
  const workflows = await WorkflowModel.find().sort({ updatedAt: -1 }).lean();
  res.json({ workflows });
});

export const createWorkflow = asyncHandler(async (req, res: Response) => {
  const body = repairWorkflowBody(workflowBodySchema.parse(req.body));
  checkWorkflowOrder(body.nodes, body.edges, body.executionOrder);
  const workflow = await WorkflowModel.create(body);
  res.status(201).json({ workflow });
});

export const getWorkflow = asyncHandler(async (req, res: Response) => {
  const workflow = await WorkflowModel.findOne({ _id: req.params.workflowId }).lean();
  if (!workflow) {
    throw new HttpError(404, "Workflow not found");
  }
  res.json({ workflow });
});

export const updateWorkflow = asyncHandler(async (req, res: Response) => {
  const body = repairWorkflowBody(workflowUpdateSchema.parse(req.body));
  const filter = { _id: req.params.workflowId };
  const changesGraph = body.nodes !== undefined || body.edges !== undefined || body.executionOrder !== undefined;
  if (changesGraph) {
    const current = await WorkflowModel.findOne(filter).lean();
    if (!current) throw new HttpError(404, "Workflow not found");
    const graph = workflowGraphSchema.parse({
      nodes: body.nodes ?? current.nodes,
      edges: body.edges ?? current.edges
    });
    if (body.executionOrder === undefined && current.executionOrder) {
      checkWorkflowOrder(graph.nodes, graph.edges);
      body.executionOrder = resolveExecutionOrder(graph.nodes, graph.edges, current.executionOrder).map((node) => node.id);
    } else {
      checkWorkflowOrder(graph.nodes, graph.edges, body.executionOrder);
    }
    // Avoid committing an order validated against a graph changed by another save.
    Object.assign(filter, { updatedAt: current.updatedAt });
  }
  const workflow = await WorkflowModel.findOneAndUpdate(
    filter,
    { $set: body },
    { new: true }
  ).lean();
  if (!workflow) {
    if (changesGraph) throw new HttpError(409, "Workflow changed. Reload before saving.");
    throw new HttpError(404, "Workflow not found");
  }
  workflowRunnerService.updateLimits(req.params.workflowId, workflowGraphSchema.parse(workflow).nodes, workflow.updatedAt);
  res.json({ workflow });
});

export const deleteWorkflow = asyncHandler(async (req, res: Response) => {
  const workflow = await WorkflowModel.findOneAndDelete({ _id: req.params.workflowId }).lean();
  if (!workflow) {
    throw new HttpError(404, "Workflow not found");
  }
  await RunModel.deleteMany({ workflowId: workflow._id });
  res.status(204).send();
});
