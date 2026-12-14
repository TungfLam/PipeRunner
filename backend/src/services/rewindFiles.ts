import fs from "fs/promises";
import path from "path";
import type { Stats } from "fs";
import type { RunItem, RunStep, WorkflowNode } from "../types/domain";
import { fileStorageService } from "./fileStorage.service";

export function fileFingerprint(stat: Stats) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(":");
}

async function statIfPresent(file: string) {
  try { return await fs.lstat(file); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export async function removeRewindFiles(
  userId: string,
  item: RunItem,
  retained: Set<string>,
  steps: { node: WorkflowNode; step: RunStep }[]
) {
  const root = path.resolve(fileStorageService.resolveRelativePath(item.workingDir!));
  fileStorageService.assertUserOwnsPath(userId, item.workingDir!);
  const outputRoot = path.join(root, "output");
  const protectedPaths = new Set([...retained, ...(item.inputFiles || []).map((file) => file.relativePath)]);
  const warnings: string[] = [];
  for (const { node, step } of steps) {
    if (node.type !== "fileInput") {
      for (const output of node.outputs.filter((output) => output.type === "file")) {
        const relative = step.outputs?.[output.name];
        if (!relative || protectedPaths.has(relative)) continue;
        fileStorageService.assertUserOwnsPath(userId, relative);
        const file = fileStorageService.resolveRelativePath(relative);
        if (!file.startsWith(outputRoot + path.sep)) throw new Error(`Output for ${node.label} is outside this job's output folder`);
        const stat = await statIfPresent(file);
        if (!stat) continue;
        if (await fs.realpath(path.dirname(file)) !== path.dirname(file) || !stat.isFile()) {
          throw new Error(`Cannot safely remove output for ${node.label}`);
        }
        await fs.unlink(file);
      }
    }
    if (item.exportDir && (step.startedAt || step.logPath) && !step.exportCopies?.length &&
      [...node.inputs, ...node.outputs].some((port) => port.autoDownload && port.type === "file")) {
      warnings.push(`Untracked Auto download copies for ${node.label}, if any, were kept.`);
    }
    for (const copy of step.exportCopies || []) {
      const stat = await statIfPresent(copy.path);
      if (!stat) continue;
      if (!stat.isFile() || fileFingerprint(stat) !== copy.fingerprint ||
        await fs.realpath(path.dirname(copy.path)) !== path.dirname(copy.path)) {
        warnings.push(`Kept changed Auto download file: ${copy.path}`);
        continue;
      }
      await fs.unlink(copy.path);
    }
  }
  return warnings;
}
