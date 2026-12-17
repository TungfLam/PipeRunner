import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogTitle from "@mui/material/DialogTitle";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import type { WorkflowRun } from "../types/domain";

export function RunInputsDialog({ run, onClose }: { run: WorkflowRun; onClose: () => void }) {
  const jobs = run.items || [];
  const groups = jobs.map((job) => ({
    id: job.itemId,
    title: `Job ${job.index + 1}`,
    values: job.inputValues || [],
    files: job.inputFiles?.length ? job.inputFiles : run.inputFiles.filter((file) => file.itemId === job.itemId)
  }));
  const groupedPaths = new Set(groups.flatMap(({ files }) => files.map((file) => file.relativePath)));
  const otherFiles = run.inputFiles.filter((file) => !groupedPaths.has(file.relativePath));
  if (otherFiles.length || !groups.length) {
    groups.push({ id: run._id, title: "Input files", values: [], files: otherFiles });
  }

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="md" aria-labelledby="run-inputs-title">
      <DialogTitle id="run-inputs-title">Run inputs</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2}>
          {groups.map(({ id, title, values, files }) => (
            <Stack key={id} spacing={1}>
              {title && <Typography variant="subtitle2">{title}</Typography>}
              {values.map(({ name, value }) => (
                <Box key={name}>
                  <Typography variant="caption" color="text.secondary">{name}</Typography>
                  <Typography variant="body2" sx={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{value}</Typography>
                </Box>
              ))}
              {files.map((file) => (
                <Box key={file.relativePath}>
                  <Typography variant="caption" color="text.secondary">{file.name}</Typography>
                  <Typography variant="body2" sx={{ overflowWrap: "anywhere" }}>{file.originalName || file.name}</Typography>
                </Box>
              ))}
              {!values.length && !files.length && <Typography color="text.secondary" variant="body2">No recorded inputs.</Typography>}
            </Stack>
          ))}
        </Stack>
      </DialogContent>
      <DialogActions><Button onClick={onClose}>Close</Button></DialogActions>
    </Dialog>
  );
}
