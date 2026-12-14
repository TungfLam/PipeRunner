import type { Types } from "mongoose";

export type MongoId = Types.ObjectId | string;

export type PreviewType = "video" | "audio" | "text" | "json" | "image";
export type RunStatus = "await" | "running" | "success" | "failed" | "cancelled";
export type StepStatus = "await" | "running" | "success" | "failed" | "skipped" | "cancelled";

export interface ToolCommandConfig {
  bin: string;
  args: string[];
  workingDir?: string;
  env?: Record<string, string>;
  timeoutSeconds?: number;
  maxConcurrent?: number;
}

export interface WorkflowInputDefinition {
  name: string;
  type: "file" | "text" | "number" | "boolean";
  flag?: string;
  accept?: string[];
  required?: boolean;
  autoDownload?: boolean;
}

export interface WorkflowOutputDefinition {
  name: string;
  type: "file" | "text";
  flag?: string;
  extension?: string;
  preview?: PreviewType;
  autoDownload?: boolean;
}

export interface WorkflowNode {
  id: string;
  type: string;
  label: string;
  position: {
    x: number;
    y: number;
  };
  toolConfig: ToolCommandConfig;
  inputs: WorkflowInputDefinition[];
  outputs: WorkflowOutputDefinition[];
  defaultParams?: Record<string, string | number | boolean>;
}

export interface WorkflowEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string;
  targetHandle?: string;
}

export interface StoredFile {
  name: string;
  originalName?: string;
  mimeType?: string;
  size?: number;
  relativePath: string;
  preview?: PreviewType;
  itemId?: string;
}

export interface RunInputValue {
  name: string;
  type: "text";
  value: string;
}

export interface ExportCopy {
  path: string;
  fingerprint: string;
}

export interface RunStep {
  exportCopies?: ExportCopy[];
  attemptId?: string;
  nodeId: string;
  label: string;
  status: StepStatus;
  startedAt?: Date;
  finishedAt?: Date;
  exitCode?: number | null;
  command?: string;
  args?: string[];
  inputs?: Record<string, string>;
  outputs?: Record<string, string>;
  logPath?: string;
  errorMessage?: string;
}

export interface RunItem {
  stopAfterNodeId?: string;
  pendingRewindNodeId?: string;
  archivedLogs?: { nodeId: string; label: string; logPath: string }[];
  attemptId?: string;
  waitReason?: string;
  cancelRequestedAt?: Date;
  process?: { pid: number; startTime?: string; bootId?: string };
  itemId: string;
  index: number;
  label: string;
  status: RunStatus;
  startedAt?: Date;
  finishedAt?: Date;
  workingDir?: string;
  exportDir?: string;
  inputFiles?: StoredFile[];
  inputValues?: RunInputValue[];
  outputFiles?: StoredFile[];
  steps: RunStep[];
  errorMessage?: string;
}
