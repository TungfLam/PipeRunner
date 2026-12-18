import AddIcon from "@mui/icons-material/Add";
import DeleteIcon from "@mui/icons-material/Delete";
import DownloadIcon from "@mui/icons-material/Download";
import HistoryIcon from "@mui/icons-material/History";
import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import UploadFileIcon from "@mui/icons-material/UploadFile";
import AccountTreeIcon from "@mui/icons-material/AccountTree";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Chip from "@mui/material/Chip";
import Divider from "@mui/material/Divider";
import IconButton from "@mui/material/IconButton";
import Paper from "@mui/material/Paper";
import Snackbar from "@mui/material/Snackbar";
import Stack from "@mui/material/Stack";
import Table from "@mui/material/Table";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import TextField from "@mui/material/TextField";
import Tooltip from "@mui/material/Tooltip";
import Typography from "@mui/material/Typography";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link as RouterLink } from "react-router-dom";
import { api } from "../api/client";
import { ConfirmDialog } from "../components/ConfirmDialog";
import type { RecentRun, Workflow } from "../types/domain";
import { statusColor } from "../utils/status";

interface WorkflowExportFile {
  format: "workflow-app.workflow";
  version: 1;
  exportedAt: string;
  workflow: Pick<Workflow, "name" | "description" | "nodes" | "edges" | "executionOrder" | "defaultExportRoot">;
}

type ImportableWorkflow = Pick<Workflow, "name" | "description" | "nodes" | "edges" | "executionOrder" | "defaultExportRoot">;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseImportedOrder(value: unknown): string[] | null {
  if (value === null) return null;
  if (!Array.isArray(value) || !value.every((id) => typeof id === "string")) {
    throw new Error("Invalid execution order in workflow export.");
  }
  return value;
}

function extractImportableWorkflow(value: unknown): ImportableWorkflow {
  const candidate = isRecord(value) && isRecord(value.workflow) ? value.workflow : value;
  if (!isRecord(candidate) || !Array.isArray(candidate.nodes) || !Array.isArray(candidate.edges)) {
    throw new Error("Invalid workflow export file.");
  }

  return {
    name: typeof candidate.name === "string" ? candidate.name : "Imported workflow",
    description: typeof candidate.description === "string" ? candidate.description : "",
    nodes: candidate.nodes as Workflow["nodes"],
    edges: candidate.edges as Workflow["edges"],
    defaultExportRoot: typeof candidate.defaultExportRoot === "string" ? candidate.defaultExportRoot : undefined,
    executionOrder: candidate.executionOrder === undefined ? undefined : parseImportedOrder(candidate.executionOrder)
  };
}

const exampleNodes: Workflow["nodes"] = [
  {
    id: "extract-audio",
    type: "tool",
    label: "Extract Audio",
    position: { x: 80, y: 120 },
    toolConfig: {
      bin: "python3",
      args: [
        "../tools/examples/extract_audio.py",
        "--input",
        "{{inputs.video}}",
        "--output",
        "{{outputs.audio}}"
      ]
    },
    inputs: [{ name: "video", type: "file", flag: "--input", accept: ["mp4", "mov", "mkv", "txt"], required: true }],
    outputs: [{ name: "audio", type: "file", flag: "--output", extension: "wav", preview: "audio" }],
    defaultParams: {}
  },
  {
    id: "transcribe",
    type: "tool",
    label: "Transcribe Mock",
    position: { x: 420, y: 120 },
    toolConfig: {
      bin: "python3",
      args: [
        "../tools/examples/transcribe_mock.py",
        "--input",
        "{{inputs.audio}}",
        "--output",
        "{{outputs.subtitle}}",
        "--language",
        "{{params.language}}"
      ]
    },
    inputs: [{ name: "audio", type: "file", flag: "--input", accept: ["wav", "mp3"], required: true }],
    outputs: [{ name: "subtitle", type: "file", flag: "--output", extension: "srt", preview: "text" }],
    defaultParams: { language: "en" }
  },
  {
    id: "convert",
    type: "tool",
    label: "Build Summary",
    position: { x: 760, y: 120 },
    toolConfig: {
      bin: "python3",
      args: [
        "../tools/examples/convert_mock.py",
        "--input",
        "{{inputs.subtitle}}",
        "--output",
        "{{outputs.result}}",
        "--metadata",
        "{{outputs.metadata}}"
      ]
    },
    inputs: [{ name: "subtitle", type: "file", flag: "--input", accept: ["srt"], required: true }],
    outputs: [
      { name: "result", type: "file", flag: "--output", extension: "txt", preview: "text" },
      { name: "metadata", type: "file", flag: "--metadata", extension: "json", preview: "json" }
    ],
    defaultParams: {}
  }
];

const exampleEdges: Workflow["edges"] = [
  {
    id: "extract-to-transcribe",
    source: "extract-audio",
    target: "transcribe",
    sourceHandle: "audio",
    targetHandle: "audio"
  },
  {
    id: "transcribe-to-convert",
    source: "transcribe",
    target: "convert",
    sourceHandle: "subtitle",
    targetHandle: "subtitle"
  }
];

export function WorkflowsPage() {
  const queryClient = useQueryClient();
  const [workflowName, setWorkflowName] = useState("");
  const [workflowToDelete, setWorkflowToDelete] = useState<Workflow | null>(null);
  const [toast, setToast] = useState<{ open: boolean; severity: "success" | "error"; message: string }>({
    open: false,
    severity: "success",
    message: ""
  });

  const workflowsQuery = useQuery({
    queryKey: ["workflows"],
    queryFn: async () => (await api.get<{ workflows: Workflow[] }>(`/workflows`)).data.workflows
  });

  const recentRunsQuery = useQuery({
    queryKey: ["recent-runs"],
    queryFn: async () => (await api.get<{ runs: RecentRun[] }>("/runs")).data.runs,
    refetchInterval: 5000
  });

  const createWorkflow = useMutation({
    mutationFn: async (kind: "blank" | "example") => {
      const name = workflowName.trim() || (kind === "example" ? "Mock media workflow" : "Untitled workflow");
      return api.post(`/workflows`, {
        name,
        description: kind === "example" ? "Example three-step workflow using the bundled Python mock tools." : "",
        nodes: kind === "example" ? exampleNodes : [],
        edges: kind === "example" ? exampleEdges : []
      });
    },
    onSuccess: async () => {
      setWorkflowName("");
      await queryClient.invalidateQueries({ queryKey: ["workflows"] });
    }
  });

  const deleteWorkflow = useMutation({
    mutationFn: async (workflowId: string) => api.delete(`/workflows/${workflowId}`),
    onSuccess: async () => {
      setWorkflowToDelete(null);
      void queryClient.invalidateQueries({ queryKey: ["recent-runs"] });
      await queryClient.invalidateQueries({ queryKey: ["workflows"] });
    }
  });

  const importWorkflow = useMutation({
    mutationFn: async (file: File) => {
      const text = await file.text();
      const workflowPayload = extractImportableWorkflow(JSON.parse(text));

      const importedName =
        workflowPayload.name.trim()
          ? workflowPayload.name.trim()
          : file.name.replace(/\.json$/i, "") || "Imported workflow";

      return api.post(`/workflows`, {
        name: `${importedName} imported`,
        description: typeof workflowPayload.description === "string" ? workflowPayload.description : "",
        nodes: workflowPayload.nodes,
        defaultExportRoot: workflowPayload.defaultExportRoot,
        executionOrder: workflowPayload.executionOrder,
        edges: workflowPayload.edges
      });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["workflows"] });
      setToast({ open: true, severity: "success", message: "Workflow imported." });
    },
    onError: (error) => {
      setToast({
        open: true,
        severity: "error",
        message: error instanceof Error ? error.message : "Failed to import workflow."
      });
    }
  });

  const exportWorkflow = (workflow: Workflow) => {
    const payload: WorkflowExportFile = {
      format: "workflow-app.workflow",
      version: 1,
      exportedAt: new Date().toISOString(),
      workflow: {
        name: workflow.name,
        description: workflow.description || "",
        nodes: workflow.nodes,
        executionOrder: workflow.executionOrder,
        defaultExportRoot: workflow.defaultExportRoot,
        edges: workflow.edges
      }
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${workflow.name.replace(/[^a-zA-Z0-9._-]+/g, "_") || "workflow"}.workflow.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Stack spacing={3}>
      <Paper sx={{ p: 2 }} elevation={1}>
        <Stack direction={{ xs: "column", md: "row" }} spacing={1.5} alignItems={{ md: "center" }}>
          <TextField
            size="small"
            label="Workflow name"
            value={workflowName}
            onChange={(event) => setWorkflowName(event.target.value)}
            sx={{ minWidth: 280 }}
          />
          <Button
            startIcon={<AddIcon />}
            variant="contained"
            onClick={() => createWorkflow.mutate("blank")}
            disabled={createWorkflow.isPending}
          >
            Blank
          </Button>
          <Button startIcon={<UploadFileIcon />} variant="outlined" component="label" disabled={importWorkflow.isPending}>
            Import
            <input
              hidden
              type="file"
              accept="application/json,.json"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) {
                  importWorkflow.mutate(file);
                }
              }}
            />
          </Button>
          <Button
            startIcon={<PlayArrowIcon />}
            variant="outlined"
            onClick={() => createWorkflow.mutate("example")}
            disabled={createWorkflow.isPending}
          >
            Example
          </Button>
          <Button component={RouterLink} to="/runs" startIcon={<HistoryIcon />} variant="outlined">
            History
          </Button>
        </Stack>
      </Paper>

      <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", lg: "2fr 1fr" }, gap: 3 }}>
        <Paper sx={{ overflow: "hidden" }} elevation={1}>
          <Box sx={{ px: 2, py: 1.5 }}>
            <Typography variant="h6">Workflows</Typography>
          </Box>
          <Divider />
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>Name</TableCell>
                <TableCell>Nodes</TableCell>
                <TableCell>Updated</TableCell>
                <TableCell align="right">Actions</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {(workflowsQuery.data || []).map((workflow) => (
                <TableRow key={workflow._id} hover>
                  <TableCell>
                    <Button
                      component={RouterLink}
                      to={`/workflows/${workflow._id}`}
                      startIcon={<AccountTreeIcon />}
                    >
                      {workflow.name}
                    </Button>
                  </TableCell>
                  <TableCell>{workflow.nodes.length}</TableCell>
                  <TableCell>{new Date(workflow.updatedAt).toLocaleString()}</TableCell>
                  <TableCell align="right">
                    <Tooltip title="Export workflow">
                      <IconButton onClick={() => exportWorkflow(workflow)}>
                        <DownloadIcon />
                      </IconButton>
                    </Tooltip>
                    <Tooltip title="Delete workflow">
                      <IconButton color="error" onClick={() => setWorkflowToDelete(workflow)}>
                        <DeleteIcon />
                      </IconButton>
                    </Tooltip>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Paper>

        <Stack spacing={3}>
          <Paper sx={{ overflow: "hidden" }} elevation={1}>
            <Box sx={{ px: 2, py: 1.5 }}>
              <Typography variant="h6">Recent Runs</Typography>
            </Box>
            <Divider />
            <Table size="small">
              <TableBody>
                {(recentRunsQuery.data || []).map((run) => (
                  <TableRow key={run._id} hover>
                    <TableCell>
                      <Button component={RouterLink} to={`/runs/${run._id}`}>
                        {run.workflowName} · {new Date(run.createdAt).toLocaleString()}
                      </Button>
                    </TableCell>
                    <TableCell align="right">
                      <Chip size="small" label={run.status} sx={{ color: "#fff", bgcolor: statusColor(run.status) }} />
                    </TableCell>
                  </TableRow>
                ))}
                {!recentRunsQuery.data?.length && (
                  <TableRow>
                    <TableCell>
                      <Typography variant="body2" color="text.secondary">
                        No runs yet.
                      </Typography>
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </Paper>


        </Stack>
      </Box>
      <ConfirmDialog
        open={Boolean(workflowToDelete)}
        title="Delete Workflow"
        description={
          workflowToDelete
            ? `Delete "${workflowToDelete.name}"? Previous runs for this workflow will also be removed.`
            : ""
        }
        confirmLabel="Delete"
        loading={deleteWorkflow.isPending}
        onCancel={() => setWorkflowToDelete(null)}
        onConfirm={() => workflowToDelete && deleteWorkflow.mutate(workflowToDelete._id)}
      />
      <Snackbar
        open={toast.open}
        autoHideDuration={3000}
        onClose={() => setToast((current) => ({ ...current, open: false }))}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
      >
        <Alert
          severity={toast.severity}
          variant="filled"
          onClose={() => setToast((current) => ({ ...current, open: false }))}
          sx={{ width: "100%" }}
        >
          {toast.message}
        </Alert>
      </Snackbar>
    </Stack>
  );
}
