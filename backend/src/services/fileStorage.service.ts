import fs from "fs/promises";
import path from "path";
import { env } from "../config/env";
import type { StoredFile } from "../types/domain";
import { HttpError } from "../utils/httpError";
import { previewTypeForPath } from "../utils/preview";

function toPosix(filePath: string) {
  return filePath.split(path.sep).join("/");
}

function timestampSlug(date = new Date()) {
  const pad = (value: number) => String(value).padStart(2, "0");
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    "_",
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds())
  ].join("");
}

export function sanitizeFileName(fileName: string) {
  const baseName = path.basename(fileName);
  const cleaned = baseName.replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+|_+$/g, "");
  return cleaned || `file_${Date.now()}`;
}

export class FileStorageService {
  async ensureRoot() {
    await fs.mkdir(env.DATA_ROOT, { recursive: true });
  }

  resolveRelativePath(relativePath: string) {
    if (!relativePath || path.isAbsolute(relativePath)) {
      throw new HttpError(400, "Path must be relative to DATA_ROOT");
    }

    const normalized = path.normalize(relativePath);
    const absolutePath = path.resolve(env.DATA_ROOT, normalized);
    const dataRoot = path.resolve(env.DATA_ROOT);
    if (absolutePath !== dataRoot && !absolutePath.startsWith(`${dataRoot}${path.sep}`)) {
      throw new HttpError(400, "Path escapes DATA_ROOT");
    }

    return absolutePath;
  }

  async resolveRunPath(workingDir: string | null | undefined, relativePath: string) {
    if (!workingDir) throw new HttpError(404, "Run directory not found");
    const root = this.resolveRelativePath(workingDir);
    const file = this.resolveRelativePath(relativePath);
    const inside = (parent: string, child: string) => child.startsWith(parent + path.sep);
    if (!inside(root, file)) throw new HttpError(404, "Run file not found");
    const realRoot = await fs.realpath(root).catch(() => undefined);
    const realDataRoot = await fs.realpath(env.DATA_ROOT);
    if (!realRoot || !inside(realDataRoot, realRoot)) throw new HttpError(404, "Run directory not found");
    // Logs may not exist yet. Check the nearest existing ancestor for symlink escapes.
    let ancestor = file;
    while (inside(root, ancestor)) {
      const real = await fs.realpath(ancestor).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
      });
      if (real) {
        if (!inside(realRoot, real)) throw new HttpError(404, "Run file not found");
        break;
      }
      ancestor = path.dirname(ancestor);
    }
    return file;
  }

  relativeFromAbsolute(absolutePath: string) {
    const resolved = path.resolve(absolutePath);
    const dataRoot = path.resolve(env.DATA_ROOT);
    if (resolved !== dataRoot && !resolved.startsWith(`${dataRoot}${path.sep}`)) {
      throw new HttpError(500, "Stored file path escapes DATA_ROOT");
    }
    return toPosix(path.relative(dataRoot, resolved));
  }

  async createRunDirs(runId: string) {
    const folderName = `${timestampSlug()}_${runId}`;
    const runDir = path.join(env.DATA_ROOT, "runs", folderName);
    const inputDir = path.join(runDir, "input");
    const outputDir = path.join(runDir, "output");
    const tempDir = path.join(runDir, "temp");
    const logsDir = path.join(runDir, "logs");
    await Promise.all([inputDir, outputDir, tempDir, logsDir].map((dir) => fs.mkdir(dir, { recursive: true })));
    return { runDir, inputDir, outputDir, tempDir, logsDir };
  }

  async copySelectedInput(sourceRelativePath: string, inputDir: string, inputName: string): Promise<StoredFile> {
    if (!path.isAbsolute(sourceRelativePath)) throw new HttpError(400, "File input must be an absolute path");
    const sourceAbsolutePath = sourceRelativePath;
    const sourceStat = await fs.stat(sourceAbsolutePath).catch(() => { throw new HttpError(400, `Cannot read input file: ${sourceRelativePath}`); });
    if (!sourceStat.isFile()) {
      throw new HttpError(400, "Selected input path is not a file");
    }

    const safeName = `${sanitizeFileName(inputName)}_${sanitizeFileName(path.basename(sourceRelativePath))}`;
    const destination = path.join(inputDir, safeName);
    await fs.copyFile(sourceAbsolutePath, destination).catch(() => { throw new HttpError(400, `Cannot copy input file: ${sourceRelativePath}`); });
    return {
      name: inputName,
      originalName: path.basename(sourceRelativePath),
      size: sourceStat.size,
      relativePath: this.relativeFromAbsolute(destination),
      preview: previewTypeForPath(safeName)
    };
  }

  async readText(relativePath: string, maxBytes = 2_000_000) {
    const absolutePath = this.resolveRelativePath(relativePath);
    const stat = await fs.stat(absolutePath);
    if (stat.size > maxBytes) {
      throw new HttpError(413, "File is too large to preview as text");
    }
    return fs.readFile(absolutePath, "utf8");
  }

  async writeManifest(runDir: string, manifest: unknown) {
    await fs.writeFile(path.join(runDir, "manifest.json"), JSON.stringify(manifest, null, 2));
  }

  async removeRelativePath(relativePath: string) {
    const absolutePath = this.resolveRelativePath(relativePath);
    if (absolutePath === path.resolve(env.DATA_ROOT)) throw new HttpError(400, "Cannot remove DATA_ROOT");
    await fs.rm(absolutePath, { recursive: true, force: true });
  }

  async estimateRelativePathSize(relativePath: string) {
    const absolutePath = this.resolveRelativePath(relativePath);

    async function walk(entryPath: string): Promise<number> {
      let stat;
      try {
        stat = await fs.stat(entryPath);
      } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          return 0;
        }
        throw error;
      }

      if (stat.isFile()) {
        return stat.size;
      }
      if (!stat.isDirectory()) {
        return 0;
      }

      const entries = await fs.readdir(entryPath, { withFileTypes: true });
      const sizes = await Promise.all(entries.map((entry) => walk(path.join(entryPath, entry.name))));
      return sizes.reduce((total, size) => total + size, 0);
    }

    return walk(absolutePath);
  }
}

export const fileStorageService = new FileStorageService();
