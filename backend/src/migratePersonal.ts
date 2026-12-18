import mongoose from "mongoose";
import { env } from "./config/env";
import { acquireBackendLease } from "./services/backendLease";
import { fileStorageService } from "./services/fileStorage.service";

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || args.some((arg) => arg !== "--dry-run" && arg !== "--apply")) {
    throw new Error("Usage: npm run migrate:personal -- [--dry-run | --apply]");
  }
  const apply = args.includes("--apply");
  await fileStorageService.ensureRoot();
  const release = await acquireBackendLease();
  try {
    await mongoose.connect(env.MONGODB_URI);
    const db = mongoose.connection.db!;
    const runs = db.collection("runs");
    const active = { $in: ["await", "pending", "waiting", "running"] };
    if (await runs.findOne({ $or: [{ status: active }, { "items.status": active }] }, { projection: { _id: 1 } })) {
      throw new Error("Active runs or jobs remain. Stop them before migration.");
    }
    const legacy = { $or: [{ projectId: { $exists: true } }, { userId: { $exists: true } }] };
    const indexesByCollection: Record<string, Record<string, 1 | -1>[]> = {
      workflows: [{ updatedAt: -1 }],
      runs: [{ workflowId: 1, createdAt: -1 }, { createdAt: -1 }]
    };
    for (const [name, indexes] of Object.entries(indexesByCollection)) {
      const collection = db.collection(name);
      console.log(`${name}: ${await collection.countDocuments(legacy)} legacy document(s)`);
      if (!apply) continue;
      for (const index of indexes) await collection.createIndex(index);
      await collection.updateMany(legacy, { $unset: { projectId: "", userId: "" } });
      for (const { key, name: indexName } of await collection.indexes()) {
        if (indexName && ("projectId" in key || "userId" in key)) await collection.dropIndex(indexName);
      }
    }
    console.log(apply ? "Migration complete" : "Dry run complete. No database changes.");
  } finally {
    try { await mongoose.disconnect(); } finally { await release(); }
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
