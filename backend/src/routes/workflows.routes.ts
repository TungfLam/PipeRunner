import { Router } from "express";
import { createRun } from "../controllers/runs.controller";
import { createWorkflow, listWorkflows, deleteWorkflow, getWorkflow, updateWorkflow } from "../controllers/workflows.controller";
export const workflowsRouter = Router();

workflowsRouter.get("/", listWorkflows);
workflowsRouter.post("/", createWorkflow);
workflowsRouter.get("/:workflowId", getWorkflow);
workflowsRouter.patch("/:workflowId", updateWorkflow);
workflowsRouter.delete("/:workflowId", deleteWorkflow);

workflowsRouter.post("/:workflowId/runs", createRun);
