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

export function RewindJobDialog({ item, pending, error, onClose, onConfirm }: {
  item: WorkflowRunItem;
  pending: boolean;
  error?: string;
  onClose: () => void;
  onConfirm: (nodeId: string) => void;
}) {
  const firstIncomplete = item.steps.findIndex((step) => step.status !== "success");
  const last = firstIncomplete < 0 ? item.steps.length - 1 : firstIncomplete;
  const pendingIndex = item.steps.findIndex((step) => step.nodeId === item.pendingRewindNodeId);
  const [index, setIndex] = useState(last);
  const choice = pendingIndex >= 0 ? pendingIndex : Math.min(index, last);
  const step = item.steps[choice];
  const labels = (from: number, to?: number) => item.steps.slice(from, to).map((step) => step.label).join(" → ");
  return (
    <Dialog open onClose={pending ? undefined : onClose} fullWidth maxWidth="sm">
      <DialogTitle>Rerun from step</DialogTitle>
      <DialogContent>
        <Stack spacing={2}>
          <Typography variant="body2" sx={{ overflowWrap: "anywhere" }}>Job {item.index + 1} · {item.label}</Typography>
          {step && <>
            <Typography fontWeight={600}>Step {choice + 1} of {item.steps.length} · {step.label}</Typography>
            <Slider aria-label="Starting step" getAriaValueText={(value) => item.steps[value]?.label || ""}
              min={0} max={Math.max(1, last)} step={1} value={choice} marks={Array.from({ length: last + 1 }, (_, value) => ({ value }))}
              disabled={pending || last <= 0 || pendingIndex >= 0}
              onChange={(_, value) => setIndex(value as number)} />
            {choice > 0 && <Typography variant="body2" sx={{ overflowWrap: "anywhere" }}>Keep {labels(0, choice)}.</Typography>}
            <Alert severity="warning" sx={{ overflowWrap: "anywhere" }}>
              Delete existing outputs and verified Auto download copies for {labels(choice)}, then rerun from {step.label}.
            </Alert>
          </>}
          {pendingIndex >= 0 && <Alert severity="info">Confirm again to finish the pending cleanup.</Alert>}
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button disabled={pending} onClick={onClose}>Close</Button>
        <Button disabled={pending || !step || !["failed", "cancelled"].includes(item.status)} color="error" variant="contained"
          onClick={() => step && onConfirm(step.nodeId)}>
          {pending ? "Preparing rerun…" : `Rerun from ${step?.label || "step"}`}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
