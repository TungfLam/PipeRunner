import { useState } from "react";
import Alert from "@mui/material/Alert";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import Slider from "@mui/material/Slider";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import type { WorkflowRunItem } from "../types/domain";

export function StopAfterStepDialog({ item, pending, error, sameAttempt, onClose, onSave }: {
  item: WorkflowRunItem;
  pending: boolean;
  error?: string;
  sameAttempt: boolean;
  onClose: () => void;
  onSave: (nodeId: string | null) => void;
}) {
  const first = item.steps.findIndex((step) => step.status !== "success");
  const last = item.steps.length - 2;
  const scheduled = item.steps.findIndex((step) => step.nodeId === item.stopAfterNodeId);
  const [index, setIndex] = useState(scheduled >= 0 ? scheduled : first);
  const active = sameAttempt && !item.cancelRequestedAt && ["await", "running"].includes(item.status);
  const hasChoices = active && first >= 0 && first <= last;
  const choice = Math.max(first, index);
  const step = hasChoices ? item.steps[choice] : undefined;
  const passed = hasChoices && index < first;

  return (
    <Dialog open onClose={pending ? undefined : onClose} fullWidth maxWidth="sm">
      <DialogTitle>Stop after step</DialogTitle>
      <DialogContent>
        <Stack spacing={2}>
          <Typography variant="body2" sx={{ overflowWrap: "anywhere" }}>Job {item.index + 1} · {item.label}</Typography>
          {step ? <>
            <Typography fontWeight={600}>Step {choice + 1} of {item.steps.length} · {step.label}</Typography>
            <Slider aria-label="Stop after step" getAriaValueText={(value) => item.steps[value]?.label || ""}
              min={first} max={Math.max(first + 1, last)} step={1} value={choice}
              marks={Array.from({ length: last - first + 1 }, (_, offset) => ({ value: first + offset }))}
              disabled={pending || first === last} onChange={(_, value) => setIndex(value as number)} />
            <Typography variant="body2">The job will save its results through {step.label} and stop. Rerun will continue at {item.steps[choice + 1]?.label}.</Typography>
            {passed && <Alert severity="warning" action={<Button size="small" onClick={() => setIndex(first)}>Select current step</Button>}>
              The job has passed your selected step. Choose a remaining step.
            </Alert>}
          </> : <Alert severity="info">{active ? "There are no remaining steps before the final step." : "This job is no longer active in the selected attempt."}</Alert>}
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ flexWrap: "wrap" }}>
        <Button disabled={pending} onClick={onClose}>Close</Button>
        {active && item.stopAfterNodeId && <Button disabled={pending} onClick={() => onSave(null)}>Remove scheduled stop</Button>}
        <Button disabled={pending || !step || passed} variant="contained" onClick={() => step && onSave(step.nodeId)}>
          {pending ? "Saving…" : `Stop after ${step?.label || "step"}`}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
