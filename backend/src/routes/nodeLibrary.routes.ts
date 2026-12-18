import { Router } from "express";
import { Schema, model } from "mongoose";
import { z } from "zod";
import { asyncHandler } from "../utils/asyncHandler";
import { HttpError } from "../utils/httpError";
import { workflowNodeSchema } from "../utils/validation";

const configSchema = workflowNodeSchema.omit({ id: true, position: true }).extend({
  type: z.enum(["tool", "fileInput"]),
  label: z.string().trim().min(1)
});

const entrySchema = new Schema({
  config: { type: Schema.Types.Mixed, required: true },
  command: String,
  revision: { type: Number, required: true, default: 0 }
}, { timestamps: true });
entrySchema.index({ command: 1 });
const Entry = model("NodeLibraryEntry", entrySchema);
const idSchema = z.string().regex(/^[a-f0-9]{24}$/i);
const revisionSchema = z.coerce.number().int().nonnegative();
const writeSchema = z.object({
  config: configSchema,
  allowDuplicate: z.boolean().optional(),
  overwrite: z.boolean().optional()
});

function normalizeConfig(config: z.infer<typeof configSchema>) {
  const command = config.type === "tool" ? config.toolConfig.bin.trim() : undefined;
  if (command === "") throw new HttpError(400, "Command is required");
  return { config: { ...config, toolConfig: { ...config.toolConfig, bin: command ?? "__file_input__" } }, command };
}

async function findDuplicates(command?: string, except?: string) {
  if (!command) return [];
  return Entry.find({ command, ...(except && { _id: { $ne: except } }) })
    .select("config.label updatedAt revision").sort({ updatedAt: -1 }).lean();
}

// The backend lease gives this app one writer. Serialize duplicate checks with writes.
let pendingWrite: Promise<unknown> = Promise.resolve();
function writeInOrder<T>(operation: () => Promise<T>) {
  const result = pendingWrite.then(operation);
  pendingWrite = result.catch(() => undefined);
  return result;
}

export const nodeLibraryRouter = Router();
nodeLibraryRouter.get("/", asyncHandler(async (_req, res) => {
  res.json({ entries: await Entry.find().sort({ updatedAt: -1, _id: -1 }).lean() });
}));

nodeLibraryRouter.post("/", asyncHandler((req, res) => writeInOrder(async () => {
  const { config, allowDuplicate } = writeSchema.parse(req.body);
  const entry = normalizeConfig(config);
  const duplicates = allowDuplicate ? [] : await findDuplicates(entry.command);
  if (duplicates.length) return res.status(409).json({ message: "Command already exists", duplicates });
  res.status(201).json({ entry: await Entry.create(entry) });
})));

nodeLibraryRouter.patch("/:id", asyncHandler((req, res) => writeInOrder(async () => {
  const id = idSchema.parse(req.params.id);
  const { config, allowDuplicate, overwrite, revision } = writeSchema.extend({ revision: revisionSchema }).parse(req.body);
  const entry = normalizeConfig(config);
  const filter = { _id: id, revision };
  const current = await Entry.findOne(filter).select("command").lean();
  if (!current || (overwrite && (!entry.command || current.command !== entry.command))) {
    throw new HttpError(409, "This template changed or was deleted. Refresh and try again.");
  }
  if (!overwrite && !allowDuplicate && current.command !== entry.command) {
    const duplicates = await findDuplicates(entry.command, id);
    if (duplicates.length) return res.status(409).json({ message: "Command already exists", duplicates });
  }
  const updated = await Entry.findOneAndUpdate(filter, {
    $set: { config: entry.config, ...(entry.command && { command: entry.command }) },
    ...(!entry.command && { $unset: { command: 1 } }),
    $inc: { revision: 1 }
  }, { new: true }).lean();
  if (!updated) throw new HttpError(409, "This template changed or was deleted. Refresh and try again.");
  res.json({ entry: updated });
})));

nodeLibraryRouter.delete("/:id", asyncHandler((req, res) => writeInOrder(async () => {
  const result = await Entry.deleteOne({ _id: idSchema.parse(req.params.id), revision: revisionSchema.parse(req.query.revision) });
  if (!result.deletedCount) throw new HttpError(409, "This template changed or was deleted. Refresh and try again.");
  res.status(204).end();
})));
