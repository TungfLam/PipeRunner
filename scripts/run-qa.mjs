import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import mongoose from "mongoose";
import { chromium } from "@playwright/test";

const root = process.cwd();
const data = await fs.mkdtemp(path.join(os.tmpdir(), "piperunner-qa-"));
const artifacts = path.join(root, ".cache", "qa");
await fs.mkdir(artifacts, { recursive: true });
const dbName = `piperunner_qa_${Date.now()}`;
const uri = new URL(process.env.QA_MONGODB_URI || "mongodb://127.0.0.1:27017");
uri.pathname = `/${dbName}`;
const port = Number(process.env.QA_PORT || 4017);
const webPort = Number(process.env.QA_WEB_PORT || 5185);
const base = `http://127.0.0.1:${port}`;
const web = `http://127.0.0.1:${webPort}`;
const env = { ...process.env, NODE_ENV: "test", PORT: String(port), MONGODB_URI: uri.toString(),
  JWT_SECRET: "piperunner_qa_secret_only", DATA_ROOT: data, FRONTEND_URL: web, VITE_API_URL: base };
const reports = [];
let backend, frontend, browser;
let serverOutput = "";
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(check, label, timeout = 30000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) { const result = await check(); if (result) return result; await delay(100); }
  throw new Error(`Timed out: ${label}\n${serverOutput.slice(-3000)}`);
}
async function command(bin, args, options = {}) {
  const child = spawn(bin, args, { cwd: root, env, stdio: "inherit", ...options });
  const [code] = await once(child, "exit");
  if (code !== 0) throw new Error(`${bin} ${args.join(" ")} failed (${code})`);
}
async function startBackend() {
  backend = spawn(process.execPath, ["dist/server.js"], { cwd: path.join(root, "backend"), env, stdio: ["ignore", "pipe", "pipe"] });
  for (const stream of [backend.stdout, backend.stderr]) stream.on("data", (chunk) => { serverOutput = (serverOutput + chunk).slice(-12000); });
  await waitFor(async () => {
    if (backend.exitCode !== null) throw new Error(serverOutput);
    return fetch(`${base}/health`).then((response) => response.ok).catch(() => false);
  }, "backend startup");
}
async function stopBackend(signal = "SIGTERM") {
  if (!backend || backend.exitCode !== null || backend.signalCode) return;
  const exited = once(backend, "exit"); backend.kill(signal); await exited;
}
async function request(route, body, token, method = body === undefined ? "GET" : "POST", expected = 200) {
  const response = await fetch(`${base}/api${route}`, { method,
    headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body) });
  const result = await response.json();
  assert.equal(response.status, expected, `${method} ${route}: ${JSON.stringify(result)}`);
  return result;
}
async function test(name, action) {
  const started = Date.now(); await action(); reports.push({ name, passed: true, durationMs: Date.now() - started }); console.log(`PASS ${name}`);
}
const processGone = async (pid) => {
  const stat = await fs.readFile(`/proc/${pid}/stat`, "utf8").catch(() => "");
  return !stat || stat.slice(stat.lastIndexOf(")") + 2).startsWith("Z");
};

try {
  await mongoose.connect(uri.toString());
  await startBackend();
  const auth = await request("/auth/register", { username: `qa_${Date.now()}`, password: "piperunner-test-pass" }, undefined, "POST", 201);
  const stranger = await request("/auth/register", { username: `other_${Date.now()}`, password: "piperunner-test-pass" }, undefined, "POST", 201);
  const token = auth.token;
  const project = (await request("/projects", { name: "Runner QA", description: "Isolated test data" }, token, "POST", 201)).project;
  const events = path.join(data, "events.jsonl");
  const failMarker = path.join(data, "fail-marker");
  const tool = (id, maxConcurrent = 1, canFail = false) => ({ id, type: "tool", label: `Tool ${id}`, position: { x: id === "A" ? 0 : 440, y: 0 },
    toolConfig: { bin: process.execPath, maxConcurrent, args: ["-e", `
      const fs=require('fs'); const [label,input,out,duration]=process.argv.slice(1);
      const record=(event)=>fs.appendFileSync(${JSON.stringify(events)},JSON.stringify({event,label,pid:process.pid,at:Date.now()})+'\\n');
      record('start'); process.on('SIGTERM',()=>{record('end');process.exit(1)});
      let n=0; const timer=setInterval(()=>process.stdout.write('log '+label+' '+(++n)+' xin chào 🌏\\n'),10);
      setTimeout(()=>{clearInterval(timer);record('end');
        if(${canFail} && fs.existsSync(${JSON.stringify(failMarker)})){console.error('intentional failure');process.exit(2)}
        fs.writeFileSync(out, input+' complete');},Number(duration));
    `, id, "{{inputs.value}}", "{{outputs.result}}", "{{params.delay}}"] },
    inputs: [{ name: "value", type: "text", required: true }], outputs: [{ name: "result", type: "file", extension: "txt", preview: "text" }] });
  const createWorkflow = async (nodes, edges = []) => (await request(`/projects/${project._id}/workflows`, { name: "Batch processing", nodes, edges }, token, "POST", 201)).workflow;
  const workflow = await createWorkflow([tool("A")]);
  const start = async (count, duration = 500, workflowId = workflow._id) => (await request(`/workflows/${workflowId}/runs`, {
    textInputs: { value: Array.from({ length: count }, (_, i) => `input-${i + 1}`) }, params: { delay: duration }
  }, token, "POST", 201)).run;
  const read = async (id) => (await request(`/runs/${id}`, undefined, token)).run;
  const finished = (id) => waitFor(async () => { const run = await read(id); return !["await", "running"].includes(run.status) && run; }, `run ${id} completion`);
  let first;
  const exportFlows = {};

  await test("Shared concurrency, queued status, individual cancel and duplicate bulk rerun", async () => {
    first = await start(6, 500);
    const second = await start(2, 500);
    await waitFor(async () => (await read(first._id)).items[0].process, "registered child");
    const queued = await read(second._id);
    assert.equal(queued.status, "await");
    assert.ok(queued.items.every((item) => item.status === "await" && !item.startedAt));
    const waitingCancel = await request(`/runs/${first._id}/cancel`, { itemIds: ["item_003"] }, token);
    assert.equal(waitingCancel.run.items[2].status, "cancelled");
    assert.equal(waitingCancel.run.items[0].status, "running");
    const pid = (await read(first._id)).items[0].process.pid;
    const cancelled = await request(`/runs/${first._id}/cancel`, { itemIds: ["item_001"] }, token);
    assert.equal(cancelled.run.items[0].status, "cancelled");
    await waitFor(() => processGone(pid), "cancelled process gone");
    const results = await Promise.all([1, 2].map(() => request(`/runs/${first._id}/rerun`, { itemIds: ["item_001", "item_003"] }, token)));
    assert.equal(results.reduce((sum, result) => sum + result.acceptedItemIds.length, 0), 2);
    const state = await read(first._id);
    assert.equal(state.items[0].status, "await");
    assert.equal(state.items[0].startedAt, undefined);
    assert.equal((await finished(first._id)).status, "success");
    assert.equal((await finished(second._id)).status, "success");
    const records = (await fs.readFile(events, "utf8")).trim().split("\n").map(JSON.parse);
    const running = new Set(); let maximum = 0;
    for (const event of records) { event.event === "start" ? running.add(event.pid) : running.delete(event.pid); maximum = Math.max(maximum, running.size); }
    assert.equal(maximum, 1);
  });

  await test("Same Command shares a FIFO queue and the lowest active limit across workflows", async () => {
    const high = await createWorkflow([tool("High", 3)]);
    const low = await createWorkflow([tool("Low")]);
    const equal = await createWorkflow([tool("Equal")]);
    const runningCount = async (id) => (await read(id)).items.filter((item) => item.status === "running").length;
    const waitRunning = (id, count) => waitFor(async () => await runningCount(id) === count, `${count} running in ${id}`);

    const firstLow = await start(1, 3000, low._id);
    await waitRunning(firstLow._id, 1);
    const secondLow = await start(1, 100, equal._id);
    const highRun = await start(3, 1000, high._id);
    assert.equal((await read(secondLow._id)).items[0].status, "await");
    assert.ok((await read(highRun._id)).items.every((item) => item.status === "await" && !item.startedAt));
    const firstFinished = await finished(firstLow._id);
    const secondFinished = await finished(secondLow._id);
    const highFinished = await finished(highRun._id);
    assert.ok(Date.parse(secondFinished.items[0].startedAt) >= Date.parse(firstFinished.items[0].steps[0].finishedAt));
    assert.ok(Date.parse(highFinished.items[0].startedAt) >= Date.parse(secondFinished.items[0].steps[0].finishedAt));

    const activeHigh = await start(4, 12000, high._id);
    await waitRunning(activeHigh._id, 3); // Idle low-limit workflows do not contribute.
    const lateLow = await start(1, 3000, low._id);
    assert.equal((await read(lateLow._id)).items[0].status, "await");
    assert.equal(await runningCount(activeHigh._id), 3);
    await request(`/runs/${activeHigh._id}/cancel`, { itemIds: ["item_001", "item_002"] }, token);
    assert.equal((await read(activeHigh._id)).items[3].status, "await");
    assert.equal((await read(lateLow._id)).items[0].status, "await");
    await request(`/runs/${lateLow._id}/cancel`, {}, token);
    await waitFor(async () => !!(await read(activeHigh._id)).items[3].startedAt, "slot after low-limit waiter cancelled");
    await request(`/runs/${activeHigh._id}/cancel`, {}, token);

    const otherProject = (await request("/projects", { name: "Other account" }, stranger.token, "POST", 201)).project;
    const otherFlow = (await request(`/projects/${otherProject._id}/workflows`, {
      name: "Same command, separate account", nodes: [tool("Other")]
    }, stranger.token, "POST", 201)).workflow;
    const different = tool("Different");
    different.toolConfig = { bin: "/bin/cp", args: ["/dev/null", "{{outputs.result}}"], maxConcurrent: 1 };
    const differentFlow = await createWorkflow([different]);
    const held = await start(1, 5000, low._id);
    await waitRunning(held._id, 1);
    const independent = await start(1, 20, differentFlow._id);
    const other = (await request(`/workflows/${otherFlow._id}/runs`, {
      textInputs: { value: ["other"] }, params: { delay: 20 }
    }, stranger.token, "POST", 201)).run;
    assert.equal((await finished(independent._id)).status, "success");
    await waitFor(async () => (await request(`/runs/${other._id}`, undefined, stranger.token)).run.status === "success", "other account finishes");
    assert.equal(await runningCount(held._id), 1);
    await request(`/runs/${held._id}/cancel`, {}, token);
  });

  await test("Live concurrency updates and cancel all", async () => {
    const run = await start(8, 2000);
    await waitFor(async () => (await read(run._id)).items.some((item) => item.process), "first running");
    await request(`/workflows/${workflow._id}`, { nodes: [tool("A", 2)] }, token, "PATCH");
    await waitFor(async () => (await read(run._id)).items.filter((item) => item.status === "running").length === 2, "limit increased to two");
    await request(`/workflows/${workflow._id}`, { nodes: [tool("A", 1)] }, token, "PATCH");
    const result = await request(`/runs/${run._id}/cancel`, {}, token);
    assert.equal(result.run.status, "cancelled"); assert.ok(result.run.items.every((item) => item.status === "cancelled"));
    assert.ok(result.run.items.every((item) => !item.process));
    await request(`/runs/${run._id}/cancel`, { itemIds: [] }, token, "POST", 400);
    await request(`/runs/${run._id}`, undefined, stranger.token, "GET", 404);
    await request(`/runs/${run._id}/cancel`, {}, stranger.token, "POST", 404);
    await request(`/runs/${run._id}/logs?itemId=item_001&nodeId=A`, undefined, stranger.token, "GET", 404);
  });

  const stopNodes = ["D", "E", "F", "G", "H"].map((id) => tool(id, 1, id === "F"));
  stopNodes[2].outputs[0].autoDownload = true;
  const stopEdges = stopNodes.slice(1).map((node, index) => ({
    id: node.id, source: stopNodes[index].id, target: node.id, sourceHandle: "result", targetHandle: "value"
  }));
  const stopFlow = await createWorkflow(stopNodes, stopEdges);
  const stopAfter = (run, item, nodeId, expected = 200, authToken = token) =>
    request(`/runs/${run._id}/items/${item.itemId}/stop-after`,
      { nodeId, expectedAttemptId: item.attemptId }, authToken, "PUT", expected);

  await test("Scheduled stop while running or queued preserves target output and resumes at the next step", async () => {
    const exportRoot = path.join(data, "scheduled-stop-exports");
    const run = (await request(`/workflows/${stopFlow._id}/runs`, {
      textInputs: { value: ["first", "second", "third"] }, params: { delay: 350 }, exportRoot
    }, token, "POST", 201)).run;
    const live = await waitFor(async () => {
      const state = await read(run._id);
      return state.items[0].steps[0].status === "running" && state;
    }, "D running");
    const [running, queued, sibling] = live.items;
    assert.equal(queued.status, "await");
    await stopAfter(run, running, "H", 409);
    await stopAfter(run, running, "F", 404, stranger.token);
    await stopAfter(run, running, "E");
    await stopAfter(run, running, "F");
    await stopAfter(run, queued, "F");
    await stopAfter(run, sibling, "G");
    await stopAfter(run, sibling, null);
    const terminal = await finished(run._id);
    assert.equal(terminal.items[2].status, "success");
    for (const item of terminal.items.slice(0, 2)) {
      assert.equal(item.status, "cancelled");
      assert.equal(item.errorMessage, "Stopped after Tool F");
      assert.equal(item.stopAfterNodeId, undefined);
      assert.deepEqual(item.steps.map((step) => step.status), ["success", "success", "success", "cancelled", "cancelled"]);
      assert.ok(item.steps.slice(3).every((step) => !step.startedAt && !step.logPath));
      const f = item.steps[2];
      await fs.access(path.join(data, f.outputs.result));
      await fs.access(f.exportCopies[0].path);
    }
    await request(`/runs/${run._id}/rerun`, { itemId: running.itemId }, token);
    await stopAfter(run, running, "G", 409);
    const resumed = (await finished(run._id)).items[0];
    assert.equal(resumed.status, "success");
    assert.deepEqual(resumed.steps.slice(0, 3), terminal.items[0].steps.slice(0, 3));
    assert.ok(resumed.steps.slice(3).every((step) => step.attemptId === resumed.attemptId));
  });

  await test("Scheduled stop is cleared on failure, immediate cancel and crash recovery", async () => {
    await fs.writeFile(failMarker, "fail");
    const run = await start(1, 100, stopFlow._id);
    await stopAfter(run, run.items[0], "F");
    const failed = (await finished(run._id)).items[0];
    assert.equal(failed.status, "failed");
    assert.equal(failed.steps[2].status, "failed");
    assert.equal(failed.stopAfterNodeId, undefined);
    await fs.unlink(failMarker);

    const cancelled = await start(1, 3000, stopFlow._id);
    await stopAfter(cancelled, cancelled.items[0], "F");
    const stopped = (await request(`/runs/${cancelled._id}/cancel`, {}, token)).run.items[0];
    assert.equal(stopped.status, "cancelled");
    assert.equal(stopped.stopAfterNodeId, undefined);

    const crashed = await start(1, 3000, stopFlow._id);
    await stopAfter(crashed, crashed.items[0], "F");
    await stopBackend("SIGKILL");
    await startBackend();
    const recovered = (await read(crashed._id)).items[0];
    assert.equal(recovered.status, "cancelled");
    assert.equal(recovered.stopAfterNodeId, undefined);
  });

  await test("Resume uses saved workflow and previous outputs; logs are isolated per attempt", async () => {
    const flow = await createWorkflow([tool("A"), tool("B", 1, true)], [{ id: "ab", source: "A", target: "B", sourceHandle: "result", targetHandle: "value" }]);
    await fs.writeFile(failMarker, "fail");
    const run = await start(1, 150, flow._id);
    const failed = await finished(run._id);
    assert.equal(failed.status, "failed");
    const firstStep = failed.items[0].steps[0];
    const oldLog = failed.items[0].steps[1].logPath;
    await fs.unlink(failMarker);
    const changed = [tool("A"), tool("B", 1, true)].map((node) => ({ ...node, toolConfig: { ...node.toolConfig, bin: "/missing-new-workflow-command" } }));
    await request(`/workflows/${flow._id}`, { nodes: changed }, token, "PATCH");
    const accepted = await request(`/runs/${run._id}/rerun`, {}, token);
    assert.equal(accepted.acceptedItemIds.length, 1);
    const success = await finished(run._id);
    assert.equal(success.status, "success");
    assert.deepEqual(success.items[0].steps[0], firstStep);
    assert.notEqual(success.items[0].steps[1].logPath, oldLog);
    assert.equal(success.items[0].outputFiles.length, 2);
    const result = await request(`/runs/${run._id}/logs?itemId=item_001&nodeId=B&attemptId=${success.items[0].steps[1].attemptId}`, undefined, token);
    assert.ok(!result.logs[0].log.includes("\nintentional failure\n"));
    await request(`/runs/${run._id}/logs?itemId=item_001&nodeId=B&attemptId=${failed.items[0].steps[1].attemptId}`, undefined, token, "GET", 409);
    // A large log should remain readable, rather than silently returning empty.
    const absolute = path.join(data, success.items[0].steps[1].logPath);
    await fs.appendFile(absolute, "xin chào 🌏\n".repeat(500000));
    const large = (await request(`/runs/${run._id}/logs?itemId=item_001&nodeId=B`, undefined, token)).logs[0];
    assert.ok(Buffer.byteLength(large.log) <= 262144); assert.ok(large.startCursor > 0); assert.ok(!large.log.includes("�"));
    const incremental = (await request(`/runs/${run._id}/logs?itemId=item_001&nodeId=B&cursor=${large.nextCursor}`, undefined, token)).logs[0];
    assert.equal(incremental.log, "");
  });

  let rewindFixture;
  await test("Rewind preserves earlier results and deletes only selected outputs and verified copies", async () => {
    const gate = path.join(data, "allow-step-d");
    const nodes = ["A", "B", "C", "D"].map((id) => {
      const node = tool(id);
      node.outputs[0].autoDownload = true;
      if (id === "D") node.toolConfig.args[1] = `
        const fs = require("fs");
        const out = process.argv[3];
        fs.writeFileSync(out, "partial D");
        const timer = setInterval(() => {
          if (!fs.existsSync(${JSON.stringify(gate)})) return;
          clearInterval(timer);
          fs.writeFileSync(out, "finished D");
        }, 20);
      `;
      return node;
    });
    const edges = nodes.slice(1).map((node, index) => ({
      id: node.id, source: nodes[index].id, target: node.id, sourceHandle: "result", targetHandle: "value"
    }));
    const flow = await createWorkflow(nodes, edges);
    const exportRoot = path.join(data, "rewind-exports");
    for (const [index, node] of nodes.entries()) {
      await fs.rm(gate, { force: true });
      const run = (await request(`/workflows/${flow._id}/runs`, {
        textInputs: { value: ["input"] }, params: { delay: 20 }, exportRoot
      }, token, "POST", 201)).run;
      await waitFor(async () => {
        const relative = (await read(run._id)).items[0].steps[3].outputs?.result;
        return relative && await fs.access(path.join(data, relative)).then(() => true, () => false);
      }, "partial D output");
      const cancelled = (await request(`/runs/${run._id}/cancel`, {}, token)).run.items[0];
      const changedCopy = cancelled.steps[2].exportCopies[0].path;
      if (index === 1) {
        await fs.writeFile(changedCopy, "user changed");
        const blockedOutput = path.join(data, cancelled.steps[2].outputs.result);
        await fs.unlink(blockedOutput);
        await fs.mkdir(blockedOutput);
        const failed = await request(`/runs/${run._id}/rerun`, {
          itemId: cancelled.itemId, nodeId: "B", mode: "rewind", expectedAttemptId: cancelled.attemptId
        }, token);
        assert.equal(failed.acceptedItemIds.length, 0);
        assert.equal(failed.run.items[0].pendingRewindNodeId, "B");
        assert.equal(failed.run.items[0].status, "cancelled");
        await stopBackend("SIGKILL"); await startBackend();
        assert.equal((await read(run._id)).items[0].pendingRewindNodeId, "B");
        const quick = await request(`/runs/${run._id}/rerun`, { itemId: cancelled.itemId }, token);
        assert.equal(quick.acceptedItemIds.length, 0);
        await fs.rmdir(blockedOutput);
      }
      await fs.writeFile(gate, "");
      const rewind = { itemId: cancelled.itemId, nodeId: node.id, mode: "rewind", expectedAttemptId: cancelled.attemptId };
      const result = await request(`/runs/${run._id}/rerun`, rewind, token);
      assert.deepEqual(result.acceptedItemIds, [cancelled.itemId]);
      const stale = await request(`/runs/${run._id}/rerun`, rewind, token);
      assert.equal(stale.acceptedItemIds.length, 0);
      const final = (await finished(run._id)).items[0];
      assert.equal(final.status, "success");
      assert.equal(final.pendingRewindNodeId, undefined);
      for (const [stepIndex, step] of cancelled.steps.entries()) {
        const kept = stepIndex < index;
        assert.equal(final.steps[stepIndex].outputs.result === step.outputs.result, kept);
        if (kept) await fs.access(path.join(data, step.outputs.result));
        else {
          await assert.rejects(fs.access(path.join(data, step.outputs.result)), { code: "ENOENT" });
          assert.ok(final.archivedLogs.some((log) => log.logPath === step.logPath));
        }
        await fs.access(path.join(data, step.logPath));
        for (const copy of step.exportCopies || []) {
          if (kept) await fs.access(copy.path);
          else if (index === 1 && copy.path === changedCopy) {
            assert.equal(await fs.readFile(copy.path, "utf8"), "user changed");
            assert.ok(result.warnings.some((warning) => warning.includes(copy.path)));
          } else {
            // Rerun may recreate a verified export under the same name.
            assert.notEqual(final.steps[stepIndex].exportCopies[0].fingerprint, copy.fingerprint);
          }
        }
      }
      if (index === 3) {
        await fs.rm(gate, { force: true });
        const fresh = (await request(`/workflows/${flow._id}/runs`, {
          textInputs: { value: ["browser rewind"] }, params: { delay: 20 }
        }, token, "POST", 201)).run;
        await waitFor(async () => (await read(fresh._id)).items[0].steps[3].status === "running", "browser D running");
        await request(`/runs/${fresh._id}/cancel`, {}, token);
        await fs.writeFile(gate, "");
        rewindFixture = fresh;
      }
    }
  });

  await test("Missing previous outputs reject rerun without changing job state", async () => {
    const flow = await createWorkflow([tool("A"), tool("B", 1, true)], [{ id: "ab", source: "A", target: "B", sourceHandle: "result", targetHandle: "value" }]);
    await fs.writeFile(failMarker, "fail");
    const run = await start(1, 50, flow._id);
    const failed = await finished(run._id);
    await fs.unlink(path.join(data, failed.items[0].steps[0].outputs.result));
    const rejected = await request(`/runs/${run._id}/rerun`, {}, token);
    assert.equal(rejected.acceptedItemIds.length, 0);
    assert.match(rejected.skipped[0].reason, /ENOENT/);
    assert.equal(rejected.run.status, "failed");
    await fs.unlink(failMarker);
  });

  await test("Timeout retains its slot until process group cleanup finishes", async () => {
    const node = tool("A"); node.toolConfig.timeoutSeconds = 0.1;
    const flow = await createWorkflow([node]);
    const run = await start(2, 2000, flow._id);
    await waitFor(async () => (await read(run._id)).items[0].process, "timed command registered");
    await delay(500);
    const duringCleanup = await read(run._id);
    assert.equal(duringCleanup.items[1].status, "await");
    const failed = await finished(run._id);
    assert.ok(failed.items.every((item) => item.status === "failed" && item.steps[0].errorMessage.includes("timed out")));
  });

  await test("SIGKILL recovery stops orphan processes and enables bulk rerun", async () => {
    const run = await start(4, 500);
    const identity = await waitFor(async () => (await read(run._id)).items.find((item) => item.process)?.process, "crash process registered");
    await stopBackend("SIGKILL");
    await waitFor(() => processGone(identity.pid), "parent-death watchdog");
    await startBackend();
    const recovered = await read(run._id);
    assert.equal(recovered.status, "cancelled");
    assert.ok(recovered.items.every((item) => item.status === "cancelled"));
    assert.ok(recovered.items.every((item) => item.steps.every((step) => step.status === "cancelled")));
    assert.equal((await request(`/runs/${run._id}/rerun`, {}, token)).acceptedItemIds.length, 4);
    assert.equal((await finished(run._id)).status, "success");
  });

  await test("Legacy pending/waiting documents are cancelled on startup and rerunnable", async () => {
    const source = await read(first._id);
    const legacyId = new mongoose.Types.ObjectId();
    const legacyRoot = `${source.workingDir}_legacy`;
    await fs.cp(path.join(data, source.workingDir), path.join(data, legacyRoot), { recursive: true });
    const item = JSON.parse(JSON.stringify(source.items[0]).replaceAll(source.workingDir, legacyRoot));
    item.status = "pending"; delete item.finishedAt; delete item.attemptId;
    item.steps = item.steps.map((step) => ({ nodeId: step.nodeId, label: step.label, status: "waiting" }));
    await mongoose.connection.collection("runs").insertOne({ ...source, _id: legacyId, userId: new mongoose.Types.ObjectId(auth.user.id),
      projectId: new mongoose.Types.ObjectId(project._id), workflowId: new mongoose.Types.ObjectId(workflow._id),
      workflowSnapshot: undefined, workingDir: legacyRoot, items: [item], steps: item.steps, status: "running" });
    await stopBackend(); await startBackend();
    const recovered = await read(String(legacyId));
    assert.equal(recovered.items[0].status, "cancelled");
    assert.equal(recovered.items[0].steps[0].status, "cancelled");
    assert.equal((await request(`/runs/${legacyId}/rerun`, {}, token)).acceptedItemIds.length, 1);
    assert.equal((await finished(String(legacyId))).status, "success");
  });

  await test("File and text inputs share numbered auto-download roots", async () => {
    const exportRoot = path.join(data, "shared-exports");
    await fs.mkdir(path.join(exportRoot, "4"), { recursive: true });
    await fs.mkdir(path.join(exportRoot, "2"), { recursive: true });
    const verify = async (runId, numbers) => {
      const run = await finished(runId);
      assert.equal(run.status, "success");
      assert.deepEqual(run.items.map((item) => item.exportDir), numbers.map((number) => path.join(exportRoot, String(number))));
      for (const item of run.items) {
        const file = item.outputFiles[0];
        assert.equal(await fs.readFile(path.join(item.exportDir, path.basename(file.relativePath)), "utf8"),
          await fs.readFile(path.join(data, file.relativePath), "utf8"));
      }
      return run;
    };
    for (const type of ["text", "file"]) {
      const node = tool("A");
      node.inputs[0].type = type;
      node.outputs[0].autoDownload = true;
      exportFlows[type] = await createWorkflow([node]);
    }
    const text = (await request(`/workflows/${exportFlows.text._id}/runs`, {
      textInputs: { value: ["first", "second"] }, exportRoot, params: { delay: 20 }
    }, token, "POST", 201)).run;
    await verify(text._id, [5, 6]);
    const form = new FormData();
    form.append("value", new Blob(["first subtitle"]), "one.srt");
    form.append("value", new Blob(["second subtitle"]), "two.srt");
    form.append("exportRoot", exportRoot);
    form.append("params", JSON.stringify({ delay: 20 }));
    const response = await fetch(`${base}/api/workflows/${exportFlows.file._id}/runs`, {
      method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form
    });
    assert.equal(response.status, 201);
    const files = await verify((await response.json()).run._id, [7, 8]);
    const selected = (await request(`/workflows/${exportFlows.file._id}/runs`, {
      inputs: { value: files.items.map((item) => item.inputFiles[0].relativePath) }, exportRoot, params: { delay: 20 }
    }, token, "POST", 201)).run;
    await verify(selected._id, [9, 10]);
    for (const type of ["text", "file"]) {
      await request(`/workflows/${exportFlows[type]._id}/runs`, {
        textInputs: { value: ["unused"] }, exportRoot: "relative/path", params: { delay: 20 }
      }, token, "POST", 400);
    }
  });

  await command(process.execPath, ["node_modules/vite/bin/vite.js", "build", "frontend", "--outDir", path.join(data, "web"), "--emptyOutDir"], { env: { ...env, NODE_ENV: "production" } });
  frontend = spawn(process.execPath, ["node_modules/vite/bin/vite.js", "preview", "frontend", "--outDir", path.join(data, "web"), "--host", "127.0.0.1", "--port", String(webPort), "--strictPort"], { cwd: root, env, stdio: "ignore" });
  await waitFor(() => fetch(web).then((response) => response.ok).catch(() => false), "frontend");
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || (existsSync("/usr/bin/chromium") ? "/usr/bin/chromium" : undefined), headless: true, args: ["--no-sandbox"] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  await context.addInitScript(({ token, user }) => {
    localStorage.setItem("workflow-auth-token", token); localStorage.setItem("workflow-auth-user", JSON.stringify(user));
  }, auth);
  const page = await context.newPage();
  const errors = []; page.on("pageerror", (error) => errors.push(error.message));

  await test("Browser: run inputs and job copy retain full values from saved input data", async () => {
    const firstInput = "https://example.test/video/" + "long-identifier-".repeat(12);
    const secondInput = "second job input";
    const { run } = await request(`/workflows/${workflow._id}/runs`, {
      textInputs: { value: [firstInput, secondInput] }, params: { delay: 20 }
    }, token, "POST", 201);
    await finished(run._id);
    assert.notEqual(run.items[0].label, firstInput);
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: web });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${web}/runs/${run._id}`);
    await page.getByText(`1. ${firstInput}`, { exact: true }).waitFor();
    await page.getByRole("button", { name: "Copy job input" }).click();
    await page.getByText("Job input copied.", { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), firstInput);
    await page.getByRole("button", { name: "View inputs", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Run inputs" });
    await dialog.getByText(firstInput, { exact: true }).waitFor();
    await dialog.getByText(secondInput, { exact: true }).waitFor();
    await dialog.getByRole("button", { name: "Close" }).click();
    await page.setViewportSize({ width: 1440, height: 1000 });
  });

  await test("Browser: cancelled job can use the keyboard to rewind from D to B", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${web}/runs/${rewindFixture._id}`);
    await page.getByRole("button", { name: "Rerun from step for job 1" }).click();
    const dialog = page.getByRole("dialog");
    const slider = dialog.getByRole("slider", { name: "Starting step" });
    assert.equal(await slider.getAttribute("aria-valuetext"), "Tool D");
    await slider.press("ArrowLeft");
    await slider.press("ArrowLeft");
    await dialog.getByText("Keep Tool A.", { exact: true }).waitFor();
    await dialog.getByRole("button", { name: "Rerun from Tool B", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await page.getByText("Queued for rerun: 1 job(s).", { exact: true }).waitFor();
    assert.equal((await finished(rewindFixture._id)).status, "success");
    await page.setViewportSize({ width: 1440, height: 1000 });
  });

  await test("Browser: failed job can rewind to an earlier successful step", async () => {
    const flow = await createWorkflow([tool("A"), tool("B", 1, true)], [
      { id: "ab", source: "A", target: "B", sourceHandle: "result", targetHandle: "value" }
    ]);
    await fs.writeFile(failMarker, "fail");
    const run = await start(1, 50, flow._id);
    const failed = await finished(run._id);
    assert.equal(failed.status, "failed");
    await fs.unlink(failMarker);
    await page.goto(`${web}/runs/${run._id}`);
    await page.getByRole("button", { name: "Rerun from step for job 1" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("slider", { name: "Starting step" }).press("Home");
    await dialog.getByRole("button", { name: "Rerun from Tool A", exact: true }).click();
    await page.getByText("Queued for rerun: 1 job(s).", { exact: true }).waitFor();
    assert.equal((await finished(run._id)).status, "success");
    await assert.rejects(fs.access(path.join(data, failed.items[0].steps[0].outputs.result)), { code: "ENOENT" });
  });

  await test("Browser: schedule, remove and schedule a stop using the step slider", async () => {
    const run = await start(1, 1300, stopFlow._id);
    await page.goto(`${web}/runs/${run._id}`);
    const open = page.getByRole("button", { name: "Stop after step for job 1", exact: true });
    const dialog = page.getByRole("dialog");
    const slider = dialog.getByRole("slider", { name: "Stop after step", exact: true });
    await open.click();
    await slider.press("End");
    await dialog.getByRole("button", { name: "Stop after Tool G", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await page.getByText("Will stop after Tool G", { exact: true }).first().waitFor();
    await open.click();
    await dialog.getByRole("button", { name: "Remove scheduled stop" }).click();
    await dialog.waitFor({ state: "hidden" });
    await open.click();
    await slider.press("End");
    await slider.press("ArrowLeft");
    await dialog.getByRole("button", { name: "Stop after Tool F", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal((await finished(run._id)).items[0].errorMessage, "Stopped after Tool F");
    await page.getByRole("button", { name: "Rerun from step for job 1", exact: true }).waitFor();
  });

  await test("Browser: both input types show the same root field and export into numbered folders", async () => {
    for (const type of ["text", "file"]) {
      const flow = exportFlows[type];
      const exportRoot = path.join(data, `browser-${type}-exports`);
      const editorUrl = `${web}/projects/${project._id}/workflows/${flow._id}`;
      const defaultRoot = path.join(data, `browser-${type}-default`);
      await page.goto(editorUrl);
      const defaultField = page.getByRole("textbox", { name: "Default auto download root folder", exact: true });
      assert.equal(await defaultField.inputValue(), "");
      await defaultField.fill(defaultRoot);
      const saved = page.waitForResponse((response) =>
        response.request().method() === "PATCH" && response.url().endsWith(`/workflows/${flow._id}`));
      await page.getByRole("button", { name: "Save", exact: true }).click();
      assert.equal((await saved).status(), 200);
      await page.reload();
      await page.waitForFunction((expected) =>
        document.querySelector('input[value="' + expected + '"]') !== null, defaultRoot);
      assert.equal(await defaultField.inputValue(), defaultRoot);
      await page.getByRole("button", { name: "Run", exact: true }).click();
      const dialog = page.getByRole("dialog");
      const rootField = dialog.getByRole("textbox", { name: "Auto download root folder", exact: true });
      await rootField.waitFor();
      assert.equal(await rootField.inputValue(), defaultRoot);
      await rootField.fill(exportRoot);
      if (type === "text") await dialog.getByRole("textbox", { name: "value *", exact: true }).fill("subtitle text");
      else await dialog.locator('input[type="file"]').setInputFiles({ name: "input.srt", mimeType: "text/plain", buffer: Buffer.from("subtitle file") });
      assert.equal(await rootField.inputValue(), exportRoot);
      assert.equal(await dialog.getByRole("textbox", { name: "Auto download folder", exact: true }).count(), 0);
      await dialog.getByRole("textbox", { name: "Run params JSON", exact: true }).fill('{"delay":20}');
      await page.screenshot({ path: path.join(artifacts, `run-dialog-${type}.png`) });
      const responsePromise = page.waitForResponse((response) => response.request().method() === "POST" && response.url().endsWith(`/workflows/${flow._id}/runs`));
      await dialog.getByRole("button", { name: "Run", exact: true }).click();
      const response = await responsePromise;
      assert.equal(response.status(), 201);
      const run = await finished((await response.json()).run._id);
      assert.equal(run.status, "success");
      assert.equal(run.items[0].exportDir, path.join(exportRoot, "1"));
      await fs.access(path.join(exportRoot, "1", path.basename(run.items[0].outputFiles[0].relativePath)));
      await page.goto(editorUrl);
      await page.getByRole("button", { name: "Run", exact: true }).click();
      assert.equal(await rootField.inputValue(), defaultRoot);
    }
  });

  await test("Browser: individual/bulk actions, virtual jobs, lazy graph/files and mobile themes", async () => {
    const run = await start(50, 5000);
    const previews = []; page.on("request", (request) => { if (request.url().includes("/files/preview")) previews.push(request.url()); });
    await page.goto(`${web}/runs/${run._id}`);
    await page.getByText("Live updates", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Cancel job 1", exact: true }).waitFor();
    assert.ok(await page.getByTestId("job-row").count() < 15, "only visible jobs are mounted");
    assert.equal(await page.locator(".react-flow").count(), 0);
    assert.equal(previews.length, 0);
    await page.screenshot({ path: path.join(artifacts, "run-desktop.png"), fullPage: true });
    await page.getByRole("checkbox", { name: "Select job 1", exact: true }).check();
    await page.getByRole("checkbox", { name: "Select job 2", exact: true }).check();
    await page.getByRole("button", { name: "Cancel selected (2)", exact: true }).click();
    await page.getByText("Cancelled: 2 job(s).", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Rerun selected (2)", exact: true }).click();
    await page.getByText("Queued for rerun: 2 job(s).", { exact: true }).waitFor();
    await page.getByRole("tab", { name: "Workflow", exact: true }).click();
    await page.locator(".react-flow").waitFor();
    assert.equal(await page.locator(".tool-node-running").count(), 0);
    await page.getByRole("button", { name: "Cancel all", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Cancel all", exact: true }).click();
    await page.getByText(/Cancelled: \d+ job\(s\)\./).waitFor();
    await page.goto(`${web}/runs/${first._id}`);
    await page.getByRole("tab", { name: /Files/ }).click();
    assert.equal(previews.length, 0);
    await page.getByRole("button", { name: "Preview", exact: true }).first().click();
    await waitFor(() => previews.length === 1, "explicit preview");
    await page.getByRole("tab", { name: "Steps & Logs", exact: true }).click();
    await page.getByRole("button", { name: "Switch to dark theme" }).click();
    await page.screenshot({ path: path.join(artifacts, "run-dark.png"), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.mouse.move(380, 800);
    await page.screenshot({ path: path.join(artifacts, "run-mobile.png") });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "mobile has no page overflow");
    await page.setViewportSize({ width: 1440, height: 1000 });
  });
  await test("Browser reconnect after backend crash and rerun", async () => {
    const run = await start(3, 500);
    await page.goto(`${web}/runs/${run._id}`);
    await page.getByText("Live updates", { exact: true }).waitFor();
    await waitFor(async () => (await read(run._id)).items.some((item) => item.process), "browser running job");
    await stopBackend("SIGKILL");
    await startBackend();
    await page.getByText("Live updates", { exact: true }).waitFor();
    const button = page.getByRole("button", { name: "Rerun failed / cancelled", exact: true });
    await waitFor(() => button.isEnabled(), "rerun enabled after reconnect");
    await button.click();
    await page.getByText(/Queued for rerun: [1-3] job\(s\)\./).waitFor();
    assert.equal((await finished(run._id)).status, "success");
  });
  await test("Graceful shutdown marks active and queued jobs cancelled", async () => {
    const run = await start(3, 5000);
    await waitFor(async () => (await read(run._id)).items.some((item) => item.process), "graceful shutdown running job");
    await stopBackend();
    const stored = await mongoose.connection.collection("runs").findOne({ _id: new mongoose.Types.ObjectId(run._id) });
    assert.equal(stored.status, "cancelled");
    assert.ok(stored.items.every((item) => item.status === "cancelled"));
  });
  assert.deepEqual(errors, [], "no browser runtime errors");
  await fs.writeFile(path.join(artifacts, "report.json"), JSON.stringify({ passed: true, tests: reports, dataRoot: data }, null, 2));
  console.log(`QA passed. Artifacts: ${artifacts}`);
} catch (error) {
  await fs.writeFile(path.join(artifacts, "report.json"), JSON.stringify({ passed: false, tests: reports, error: String(error), serverOutput }, null, 2));
  console.error(error); process.exitCode = 1;
} finally {
  await browser?.close(); frontend?.kill("SIGTERM");
  await stopBackend();
  if (mongoose.connection.readyState === 1) { assert.ok(dbName.startsWith("piperunner_qa_")); await mongoose.connection.dropDatabase(); }
  await mongoose.disconnect();
}
