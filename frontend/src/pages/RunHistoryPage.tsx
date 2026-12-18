import Alert from "@mui/material/Alert";
import TablePagination from "@mui/material/TablePagination";
import DeleteIcon from "@mui/icons-material/Delete";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import RefreshIcon from "@mui/icons-material/Refresh";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Checkbox from "@mui/material/Checkbox";
import Chip from "@mui/material/Chip";
import FormControl from "@mui/material/FormControl";
import InputLabel from "@mui/material/InputLabel";
import MenuItem from "@mui/material/MenuItem";
import Paper from "@mui/material/Paper";
import Select from "@mui/material/Select";
import Stack from "@mui/material/Stack";
import Table from "@mui/material/Table";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableHead from "@mui/material/TableHead";
import TableRow from "@mui/material/TableRow";
import Typography from "@mui/material/Typography";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Link as RouterLink } from "react-router-dom";
import { api } from "../api/client";
import { ConfirmDialog } from "../components/ConfirmDialog";
import type { RunHistoryEntry } from "../types/domain";
import { readableBytes, statusColor } from "../utils/status";

function canDeleteRun(run: RunHistoryEntry) {
  return run.status !== "running" && run.status !== "await";
}

export function RunHistoryPage() {
  const queryClient = useQueryClient();
  const [page, setPage] = useState(0);
  const [status, setStatus] = useState("");
  const [selectedRunIds, setSelectedRunIds] = useState<string[]>([]);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);

  const runsQuery = useQuery({
    queryKey: ["run-history", page, status],
    queryFn: async () => (await api.get<{ runs: RunHistoryEntry[]; total: number; pageSize: number }>("/runs/history", {
      params: { page, status: status || undefined }
    })).data
  });

  useEffect(() => {
    if (!runsQuery.data) return;
    const lastPage = Math.max(0, Math.ceil(runsQuery.data.total / runsQuery.data.pageSize) - 1);
    if (page > lastPage) {
      setPage(lastPage);
      setSelectedRunIds([]);
    }
  }, [page, runsQuery.data]);

  const runs = runsQuery.data?.runs || [];
  const deletableRuns = useMemo(() => runs.filter(canDeleteRun), [runs]);
  const selectedIds = deletableRuns.filter((run) => selectedRunIds.includes(run._id)).map((run) => run._id);
  const selectedSet = new Set(selectedIds);
  const allDeletableSelected = deletableRuns.length > 0 && deletableRuns.every((run) => selectedSet.has(run._id));
  const someDeletableSelected = deletableRuns.some((run) => selectedSet.has(run._id));
  const selectedStorageBytes = runs
    .filter((run) => selectedSet.has(run._id))
    .reduce((total, run) => total + (run.storageBytes || 0), 0);

  const bulkDeleteRuns = useMutation({
    mutationFn: async (runIds: string[]) => api.post<{ deleted: string[]; skipped: Array<{ runId: string; reason: string }> }>("/runs/bulk-delete", { runIds }),
    onSuccess: async () => {
      setSelectedRunIds([]);
      setDeleteDialogOpen(false);
      await queryClient.invalidateQueries({ queryKey: ["run-history"] });
      await queryClient.invalidateQueries({ queryKey: ["recent-runs"] });
    }
  });

  const toggleRun = (runId: string) => {
    setSelectedRunIds((current) =>
      current.includes(runId) ? current.filter((id) => id !== runId) : [...current, runId]
    );
  };

  const toggleAllVisible = () => {
    if (allDeletableSelected) {
      setSelectedRunIds((current) => current.filter((id) => !deletableRuns.some((run) => run._id === id)));
      return;
    }
    setSelectedRunIds((current) => Array.from(new Set([...current, ...deletableRuns.map((run) => run._id)])));
  };

  return (
    <Stack spacing={2}>
      <Paper sx={{ p: 2 }} elevation={1}>
        <Stack direction={{ xs: "column", md: "row" }} spacing={1.5} alignItems={{ md: "center" }}>
          <Box sx={{ flexGrow: 1 }}>
            <Typography variant="h5" sx={{ fontWeight: 700 }}>
              Run History
            </Typography>
          </Box>
          <FormControl size="small" sx={{ minWidth: 180 }}>
            <InputLabel>Status</InputLabel>
            <Select label="Status" value={status} onChange={(event) => { setStatus(event.target.value); setPage(0); setSelectedRunIds([]); }}>
              <MenuItem value="">All</MenuItem>
              <MenuItem value="await">Await</MenuItem>
              <MenuItem value="running">Running</MenuItem>
              <MenuItem value="success">Success</MenuItem>
              <MenuItem value="failed">Failed</MenuItem>
              <MenuItem value="cancelled">Cancelled</MenuItem>
            </Select>
          </FormControl>
          <Button startIcon={<RefreshIcon />} variant="outlined" onClick={() => runsQuery.refetch()}>
            Refresh
          </Button>
          <Button
            startIcon={<DeleteIcon />}
            variant="outlined"
            color="error"
            disabled={selectedIds.length === 0 || bulkDeleteRuns.isPending}
            onClick={() => setDeleteDialogOpen(true)}
          >
            Delete Selected
          </Button>
          {selectedIds.length > 0 && (
            <Typography variant="body2" color="text.secondary">
              Selected: {selectedIds.length}, about {readableBytes(selectedStorageBytes) || "0 B"}
            </Typography>
          )}
        </Stack>
      </Paper>

      {runsQuery.isError && <Alert severity="error">Could not load run history.</Alert>}
      {bulkDeleteRuns.isError && <Alert severity="error">Could not delete the selected runs.</Alert>}
      <Paper sx={{ overflowX: "auto" }} elevation={1}>
        <Table>
          <TableHead>
            <TableRow>
              <TableCell padding="checkbox">
                <Checkbox
                  checked={allDeletableSelected}
                  indeterminate={!allDeletableSelected && someDeletableSelected}
                  disabled={deletableRuns.length === 0}
                  onChange={toggleAllVisible}
                />
              </TableCell>
              <TableCell>Workflow</TableCell>
              <TableCell>Started</TableCell>
              <TableCell>Status</TableCell>
              <TableCell>Storage</TableCell>
              <TableCell>Steps</TableCell>
              <TableCell>Outputs</TableCell>
              <TableCell>Finished</TableCell>
              <TableCell align="right">Open</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {runs.map((run) => (
              <TableRow key={run._id} hover>
                <TableCell padding="checkbox">
                  <Checkbox
                    checked={selectedSet.has(run._id)}
                    disabled={!canDeleteRun(run)}
                    onChange={() => toggleRun(run._id)}
                  />
                </TableCell>
                <TableCell>{run.workflowName}</TableCell>
                <TableCell>{run.startedAt ? new Date(run.startedAt).toLocaleString() : new Date(run.createdAt).toLocaleString()}</TableCell>
                <TableCell>
                  <Chip size="small" label={run.status} sx={{ bgcolor: statusColor(run.status), color: "#fff" }} />
                </TableCell>
                <TableCell>{readableBytes(run.storageBytes) || "0 B"}</TableCell>
                <TableCell>{run.stepCount}</TableCell>
                <TableCell>{run.outputCount}</TableCell>
                <TableCell>{run.finishedAt ? new Date(run.finishedAt).toLocaleString() : ""}</TableCell>
                <TableCell align="right">
                  <Button component={RouterLink} to={`/runs/${run._id}`} startIcon={<OpenInNewIcon />} size="small">
                    Run
                  </Button>
                </TableCell>
              </TableRow>
            ))}
            {!runsQuery.isLoading && runsQuery.data?.runs.length === 0 && (
              <TableRow>
                <TableCell colSpan={9}>
                  <Typography variant="body2" color="text.secondary">
                    No runs match this filter.
                  </Typography>
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
        {runsQuery.data && (
          <TablePagination component="div" count={runsQuery.data.total}
            rowsPerPageOptions={[runsQuery.data.pageSize]} rowsPerPage={runsQuery.data.pageSize}
            page={Math.min(page, Math.max(0, Math.ceil(runsQuery.data.total / runsQuery.data.pageSize) - 1))}
            onPageChange={(_event, nextPage) => { setPage(nextPage); setSelectedRunIds([]); }}
          />
        )}
      </Paper>
      <ConfirmDialog
        open={deleteDialogOpen}
        title="Delete Runs"
        description={`Delete ${selectedIds.length} selected run${selectedIds.length === 1 ? "" : "s"} using about ${readableBytes(selectedStorageBytes) || "0 B"}? Database records and local run folders under DATA_ROOT will be removed.`}
        confirmLabel="Delete"
        loading={bulkDeleteRuns.isPending}
        onCancel={() => setDeleteDialogOpen(false)}
        onConfirm={() => bulkDeleteRuns.mutate(selectedIds)}
      />
    </Stack>
  );
}
