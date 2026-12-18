# Local Workflow Runner

A private personal workflow automation app for running local Python and terminal tools as visual workflows. It stores workflows and runs in MongoDB, keeps files on the local filesystem under `DATA_ROOT`, and streams child process logs to the browser with Socket.IO.

<img width="1364" height="764" alt="image" src="https://github.com/user-attachments/assets/3ce80a0a-585d-44d2-9fe3-c7be0b6bdf87" />

## Stack

- Frontend: React, Vite, TypeScript, MUI, Zustand, TanStack Query, React Hook Form, Zod, Socket.IO Client, `@xyflow/react`
- Backend: Node.js, Express, TypeScript, MongoDB, Mongoose, Socket.IO, `child_process.spawn`
- Tools: example Python scripts in `tools/examples`

## Setup

1. Copy env values:

   ```bash
   cp .env.example .env
   ```

2. Start MongoDB:

   ```bash
   docker compose up -d mongo
   ```

3. Install dependencies:

   ```bash
   npm install
   ```

4. Start both apps:

   ```bash
   npm run dev
   ```

5. Open:

   - Frontend: `http://localhost:5175`
   - Backend health: `http://localhost:4000/health`

## First Run

1. Click `Example` to create the bundled three-step workflow.
2. Open the workflow editor.
3. Click `Run` and enter the absolute path of any small file on the backend machine for the `video` input. The mock extractor accepts any existing file and creates a valid short WAV.
4. Open the run page to see step status, live logs, and output previews.

## Upgrade an existing installation

Stop the backend and back up MongoDB and `DATA_ROOT` together. Use the same database and storage configuration for the migration and the app.

```sh
npm run migrate:personal
npm run migrate:personal -- --apply
```

The first command reports legacy workflow and run counts. Apply preserves record IDs, history and file paths while removing Project and account fields. Both commands check the backend lease and stop if active runs remain. It is safe to retry an interrupted migration. The old Project and user collections and files remain on disk for recovery. Restart the app after migration.

New runs accept JSON with `textInputs` and `inputs` keyed by input name. Use arrays of absolute file paths in `inputs`. The runner stores a copy of each file for reruns.

## Data Layout

Runs are stored under:

```text
DATA_ROOT/runs/{timestamp}_{runId}/
  input/
  output/
  temp/
  logs/
  manifest.json
```

The database stores metadata and DATA_ROOT-relative paths. File preview/download endpoints reject absolute paths and paths outside the selected run directory.

## Command Model

Commands are stored as a binary plus arguments:

```json
{
  "bin": "python3",
  "args": [
    "../tools/examples/transcribe_mock.py",
    "--input",
    "{{inputs.audio}}",
    "--output",
    "{{outputs.subtitle}}"
  ]
}
```

The backend runs tools with:

```ts
spawn(bin, args, { shell: false, cwd, env })
```

Supported template variables:

- `{{inputs.name}}`
- `{{outputs.name}}`
- `{{params.name}}`
- `{{runDir}}`
- `{{inputDir}}`
- `{{outputDir}}`
- `{{tempDir}}`

## Easier CLI Tool Setup

In the workflow editor, click a tool node and configure it with form fields:

- `Command`: binary name, for example `vocremove`
- `Inputs`: one row per file input, with a CLI flag such as `--mp4-input` and accepted extension such as `mp4`
- `Outputs`: one row per output file, with CLI flags such as `--mp4-output` and `--mav-output`
- `Fixed options`: one argument per line, for example:

  ```text
  --chunk-duration
  10
  --medium
  --device
  cpu
  --verbose
  ```

The UI generates the stored `args` automatically. You can also add a `File Input` node, connect its output handle to the first tool input, and the run dialog will ask for absolute file paths on the backend machine, one per line.

## API Summary

- Workflows: `GET|POST /api/workflows`, `GET|PATCH|DELETE /api/workflows/:workflowId`
- Recent runs: `GET /api/runs` returns the 10 latest run summaries.
- Runs: `POST /api/workflows/:workflowId/runs`, `GET /api/runs/history`, `GET /api/runs/:runId`, `POST /api/runs/:runId/cancel`
- Cancel: `POST /api/runs/:runId/cancel` with `{}` cancels every active job in that run; `{ "itemIds": ["item_001"] }` cancels selected jobs.
- Rerun: `POST /api/runs/:runId/rerun` with `{}` resumes all failed/cancelled jobs; `itemIds` selects jobs. The previous `itemId` + `nodeId` request is also supported. Both actions return `{ run, acceptedItemIds, skipped }`; skipped entries include a reason.
- Logs: `GET /api/runs/:runId/logs?itemId=...&nodeId=...&attemptId=...` returns a bounded tail (at most 256 KiB total), with `startCursor`, `nextCursor`, `totalBytes` and `hasMore`. Pass `cursor=nextCursor` for new bytes or `before=startCursor` for earlier output. Download complete logs using the run file download endpoint.
- Files: `GET /api/runs/:runId/files/preview?path=...`, `GET /api/runs/:runId/files/download?path=...`

## Notes

- The runner validates the graph is acyclic and currently executes nodes sequentially in topological order.
- Multiple input and output handles are supported in the schema and node UI.
- The app has no login and executes local commands. Keep it on loopback and place `DATA_ROOT` on a persistent disk. Set `FRONTEND_URL` to the exact local origin if you change the frontend port.

## Job lifecycle and recovery

- Waiting jobs and steps use `await`; `running` means a tool slot has been granted. A job returns to `await` if its next tool has no free slot.
- Jobs across workflows with the same **Command** share a FIFO queue. The lowest **Max concurrent runs** among active jobs governs new admissions. Saved workflows without active jobs do not contribute. Lowering a limit leaves existing processes running.
- Individual jobs can be cancelled and rerun while siblings continue. Reruns resume at the first unfinished step, reuse successful upstream outputs, and keep new outputs/logs in separate attempt folders. Missing prerequisite files produce a skipped result instead of an apparently running job.
- New runs retain a workflow snapshot. Legacy runs validate their step IDs against the current workflow before rerunning and retain a snapshot after the first accepted rerun.
- Run **one backend per DATA_ROOT**, on Linux. An owner file rejects a second live backend. On startup, interrupted active jobs are marked `cancelled` before the API opens; successful results are retained. Existing `pending`/`waiting` records are normalized automatically. Recovery does not restart commands; use Rerun.
- Commands run under a supervisor that stops their process group when the backend connection disappears, including after SIGKILL. Cancellation/timeout waits for cleanup before releasing a slot. Process identity is persisted and verified against Linux boot ID/start time before recovery signals a leftover process. Processes started by older versions without ownership metadata cannot be identified safely by recovery.
- The Run page subscribes to state patches and the selected step's log notifications. It reads new log bytes at most four times per second, keeps at most 2,000 lines/1 MiB in the browser, and loads the workflow graph/file previews on demand. Full logs remain on disk.

## Validation

```bash
npm run typecheck
npm run build
npm test
npm run test:e2e
npm run test:performance
```

`test:e2e` requires MongoDB at `mongodb://127.0.0.1:27017` (override with `QA_MONGODB_URI`) and Chromium at `/usr/bin/chromium` (override with `CHROMIUM_PATH`, or install Playwright's browser). It creates a separate temporary database and DATA_ROOT, tests concurrency/cancellation/reruns/crash recovery and desktop/mobile interactions, then drops only its test database. Screenshots and results are written to `.cache/qa`.

`test:performance` needs Chromium and Git. It compares production builds of the committed frontend (`HEAD`) and the working frontend using 50 synthetic jobs, 20 log chunks per job per second and a status event each second. It records renderer CPU, heap, layout time and traffic in `.cache/qa/performance.json`; its regression target is at least 50% lower renderer CPU and at most approximately four log DOM updates per second. It does not connect to MongoDB or execute workflow commands.

### Auto download root folder

The Run Workflow dialog has one optional **Auto download root folder** for both File and Text inputs. Enter an absolute backend-local path. Every job gets its own numbered subfolder, starting after the largest existing numbered directory (for example, existing `4/` means the next jobs use `5/`, `6/`, etc.). Inputs/outputs marked **Auto download** in the workflow are copied into that job's folder. The create-run API accepts `exportRoot` in JSON or multipart requests; the older `exportDirs` field remains supported for existing clients.
