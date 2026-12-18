import { Router } from "express";
import {
  bulkDeleteRuns,
  cancelRun,
  downloadRunFile,
  getRun,
  listRecentRuns,
  listRunHistory,
  previewRunFile,
  getRunFiles,
  getRunLogs,
  rerunRunFromStep,
  setJobStopAfter
} from "../controllers/runs.controller";

export const runsRouter = Router();

runsRouter.get("/", listRecentRuns);
runsRouter.get("/history", listRunHistory);
runsRouter.get("/:runId/files/preview", previewRunFile);
runsRouter.post("/bulk-delete", bulkDeleteRuns);
runsRouter.get("/:runId", getRun);
runsRouter.post("/:runId/cancel", cancelRun);
runsRouter.post("/:runId/rerun", rerunRunFromStep);
runsRouter.put("/:runId/items/:itemId/stop-after", setJobStopAfter);
runsRouter.get("/:runId/logs", getRunLogs);
runsRouter.get("/:runId/files", getRunFiles);
runsRouter.get("/:runId/files/download", downloadRunFile);
