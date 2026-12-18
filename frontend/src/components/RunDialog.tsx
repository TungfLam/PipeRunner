import { isAxiosError } from "axios";
import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api/client";
import type { Workflow, WorkflowInputDefinition } from "../types/domain";

interface Props {
  workflow: Workflow;
  open: boolean;
  onClose: () => void;
}

export function RunDialog({ workflow, open, onClose }: Props) {
  const navigate = useNavigate();
  const [inputValues, setInputValues] = useState<Record<string, string>>({});
  const [exportRoot, setExportRoot] = useState("");
  const [paramsJson, setParamsJson] = useState("{}");
  const [error, setError] = useState("");
  const [running, setRunning] = useState(false);

  useEffect(() => {
    if (open) setExportRoot(workflow.defaultExportRoot ?? "");
  }, [open, workflow._id, workflow.defaultExportRoot]);

  const requiredInputs = useMemo(() => {
    const incomingTargets = new Set(workflow.edges.map((edge) => `${edge.target}:${edge.targetHandle || ""}`));
    const definitions = new Map<string, WorkflowInputDefinition>();
    for (const node of workflow.nodes) {
      if (node.type === "fileInput") {
        for (const output of node.outputs || []) {
          definitions.set(output.name, {
            name: output.name,
            type: output.type || "file",
            accept: output.extension ? [output.extension] : [],
            required: true
          });
        }
        continue;
      }
      for (const input of node.inputs || []) {
        if (!incomingTargets.has(`${node.id}:${input.name}`)) {
          definitions.set(input.name, input);
        }
      }
    }
    return Array.from(definitions.values());
  }, [workflow]);

  const startRun = async () => {
    setRunning(true);
    setError("");
    try {
      const inputs: Record<string, string[]> = {};
      const textValues: Record<string, string[]> = {};
      for (const input of requiredInputs) {
        const values = (inputValues[input.name] || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
        if (input.required && !values.length) throw new Error(`Enter a value for ${input.name}`);
        if (values.length) (input.type === "file" ? inputs : textValues)[input.name] = values;
      }
      const response = await api.post(`/workflows/${workflow._id}/runs`, {
        inputs, textInputs: textValues, exportRoot: exportRoot.trim(), params: JSON.parse(paramsJson || "{}")
      });
      navigate(`/runs/${response.data.run._id}`);
    } catch (requestError) {
      setError(isAxiosError(requestError) && requestError.response?.data?.message || (requestError instanceof Error ? requestError.message : "Failed to start run"));
    } finally {
      setRunning(false);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} fullWidth maxWidth="sm">
      <DialogTitle>Run Workflow</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          {requiredInputs.length === 0 ? (
            <Typography variant="body2" color="text.secondary">
              This workflow has no unconnected inputs.
            </Typography>
          ) : (
            requiredInputs.map((input) => (
              <TextField key={input.name} label={input.name} required={input.required}
                value={inputValues[input.name] || ""}
                onChange={(event) => setInputValues((current) => ({ ...current, [input.name]: event.target.value }))}
                multiline minRows={4} fullWidth
                helperText={input.type === "file"
                  ? `Enter one absolute path on the backend machine per line.${input.accept?.length ? ` Accepted: ${input.accept.join(", ")}` : ""}`
                  : "Each non-empty line becomes one batch item."}
              />
            ))
          )}
          <TextField
            label="Auto download root folder"
            placeholder="/home/user/Downloads/workflow-output"
            value={exportRoot}
            onChange={(event) => setExportRoot(event.target.value)}
            size="small"
            fullWidth
            helperText="Optional absolute path for file and text inputs. Numbered folders are created from the next available number, one per job. Files marked Auto download are copied there."
          />
          <TextField
            label="Run params JSON"
            value={paramsJson}
            onChange={(event) => setParamsJson(event.target.value)}
            minRows={4}
            multiline
            fullWidth
            error={Boolean(error)}
            helperText={error}
          />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button disabled={running} onClick={startRun} startIcon={<PlayArrowIcon />} variant="contained">
          {running ? "Starting..." : "Run"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
