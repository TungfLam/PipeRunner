import CheckIcon from "@mui/icons-material/Check";
import AddIcon from "@mui/icons-material/Add";
import DragIndicator from "@mui/icons-material/DragIndicator";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import { Alert, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, Menu, MenuItem, Stack, TextField, Typography } from "@mui/material";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { isAxiosError } from "axios";
import { useState } from "react";
import { api } from "../api/client";
import type { WorkflowNodeConfig } from "../types/domain";
import { ConfirmDialog } from "./ConfirmDialog";
import { NodeConfigPanel } from "./NodeConfigPanel";

type Config = Omit<WorkflowNodeConfig, "id" | "position">;
export type LibraryEntry = { _id: string; config: Config; updatedAt: string; revision: number };
type Duplicate = Omit<LibraryEntry, "config"> & { config: Pick<Config, "label"> };
export const libraryDragType = "application/x-piperunner-node-template";

export function useNodeLibrary() {
  return useQuery({
    queryKey: ["node-library"],
    queryFn: async () => (await api.get<{ entries: LibraryEntry[] }>("/node-library")).data.entries
  });
}

export function NodeLibrary({ entries, loading, usedCommands, onAdd, onEdit, onDelete }: {
  entries: LibraryEntry[]; loading: boolean;
  usedCommands: ReadonlySet<string>;
  onAdd: (entry: LibraryEntry) => void;
  onEdit: (entry: LibraryEntry) => void;
  onDelete: (entry: LibraryEntry) => void;
}) {
  const [menu, setMenu] = useState<{ anchor: HTMLElement; entry: LibraryEntry }>();
  return <Stack spacing={1}>
    <Typography variant="h6">Node Library</Typography>
    {!entries.length && <Typography variant="body2" color="text.secondary">
      {loading ? "Loading templates…" : "Save a node from its editor to reuse it here."}
    </Typography>}
    {entries.map((entry) => {
      const inUse = entry.config.type === "tool" && usedCommands.has(entry.config.toolConfig.bin.trim());
      return <Stack key={entry._id} direction="row" alignItems="center" gap={0.5}
      sx={{ border: 1, borderColor: inUse ? "success.main" : "divider", borderRadius: 1, p: 0.75 }}>
        <Stack draggable direction="row" alignItems="center" gap={0.75}
          onDragStart={(event) => {
            event.dataTransfer.setData(libraryDragType, entry._id);
            event.dataTransfer.effectAllowed = "copy";
          }}
          sx={{ flex: 1, minWidth: 0, cursor: "grab" }}>
          <DragIndicator fontSize="small" />
          <Box sx={{ minWidth: 0 }}>
            <Typography variant="body2" noWrap title={entry.config.label}>{entry.config.label}</Typography>
            <Typography variant="caption" display="block" color="text.secondary" noWrap>
              {entry.config.type === "fileInput" ? "Input" : entry.config.toolConfig.bin}
            </Typography>
          </Box>
        </Stack>
        {inUse && <Chip icon={<CheckIcon />} label="In use" size="small" color="success" variant="outlined"
          title="This command is used in the current workflow" />}
        <IconButton aria-label={`Add ${entry.config.label} to canvas`} size="small" onClick={() => onAdd(entry)}>
          <AddIcon fontSize="small" />
        </IconButton>
        <IconButton aria-label={`Options for ${entry.config.label}`} size="small"
          onClick={(event) => setMenu({ anchor: event.currentTarget, entry })}>
          <MoreVertIcon fontSize="small" />
        </IconButton>
      </Stack>;
    })}
    <Menu anchorEl={menu?.anchor} open={!!menu} onClose={() => setMenu(undefined)}>
      <MenuItem onClick={() => { if (menu) onEdit(menu.entry); setMenu(undefined); }}>Edit</MenuItem>
      <MenuItem onClick={() => { if (menu) onDelete(menu.entry); setMenu(undefined); }}>Delete</MenuItem>
    </Menu>
  </Stack>;
}

export type LibraryAction = { kind: "create"; node: WorkflowNodeConfig } |
  { kind: "edit" | "delete"; entry: LibraryEntry };

export function NodeLibraryDialog({ action, onClose, onSaved }: {
  action: LibraryAction; onClose: () => void; onSaved: (message: string) => void;
}) {
  const client = useQueryClient();
  const [draft, setDraft] = useState<WorkflowNodeConfig>(() => structuredClone(action.kind === "create"
    ? action.node : { ...action.entry.config, id: action.entry._id, position: { x: 0, y: 0 } }));
  const [target, setTarget] = useState(action.kind === "create" ? undefined : action.entry);
  const [duplicates, setDuplicates] = useState<Duplicate[]>();
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [stale, setStale] = useState(false);
  const valid = Boolean(draft.label.trim() && (draft.type === "fileInput" || draft.toolConfig.bin.trim()));
  const overwrite = duplicates?.find((entry) => entry._id === selected);

  async function submit(allowDuplicate = false, replace?: Duplicate) {
    setError("");
    setBusy(true);
    try {
      if (action.kind === "delete" && target) {
        await api.delete(`/node-library/${target._id}`, { params: { revision: target.revision } });
      } else {
        const { id: _id, position: _position, ...config } = draft;
        const destination = replace || target;
        if (destination) {
          await api.patch(`/node-library/${destination._id}`, {
            config, allowDuplicate, overwrite: !!replace, revision: destination.revision
          });
        } else {
          await api.post("/node-library", { config, allowDuplicate });
        }
      }
      await client.invalidateQueries({ queryKey: ["node-library"] });
      onSaved(action.kind === "delete" ? "Template deleted." : "Node template saved.");
    } catch (reason) {
      const response = isAxiosError(reason) ? reason.response : undefined;
      const matches = response?.data?.duplicates as Duplicate[] | undefined;
      if (matches?.length) {
        setDuplicates(matches);
        setSelected(matches.length === 1 ? matches[0]._id : "");
      } else {
        setError(response?.data?.message || "Unable to update the node library.");
        if (response?.status === 409) {
          await client.invalidateQueries({ queryKey: ["node-library"] });
          setStale(true);
        }
      }
    } finally {
      setBusy(false);
    }
  }

  function refreshTarget() {
    const entries = client.getQueryData<LibraryEntry[]>(["node-library"]) || [];
    if (action.kind === "create") {
      setDuplicates(undefined);
    } else {
      const latest = entries.find((entry) => entry._id === target?._id);
      if (!latest) { setError("This template was deleted."); return; }
      setTarget(latest);
      if (action.kind === "delete") setDraft({ ...latest.config, id: latest._id, position: { x: 0, y: 0 } });
    }
    setError("");
    setStale(false);
  }

  if (action.kind === "delete" && !error) return <ConfirmDialog open title="Delete template"
    description={`Delete "${draft.label}" from the library? Nodes in workflows keep their configuration.`}
    confirmLabel="Delete" loading={busy} onCancel={onClose} onConfirm={() => void submit()} />;

  return <Dialog open onClose={busy ? undefined : onClose} fullWidth maxWidth={action.kind === "edit" ? "sm" : "xs"}>
    <DialogTitle>{action.kind === "edit" ? "Edit template" : action.kind === "delete" ? "Delete template" : "Save to Node Library"}</DialogTitle>
    <DialogContent>
      <Stack spacing={2}>
        {error && <Alert severity="error">{error}</Alert>}
        {action.kind === "edit" && <Box sx={{ "& > div": { width: "100%", border: 0 } }}>
          <NodeConfigPanel node={draft} normalizeOnOpen={false} readOnly={busy} onClose={busy ? () => undefined : onClose} onChange={(node) => {
            setDraft(node);
            setDuplicates(undefined);
          }} />
        </Box>}
        {action.kind === "create" && <Typography>{draft.label}</Typography>}
        {!valid && action.kind !== "delete" && <Alert severity="warning">Enter a node label and a Command for Tool nodes.</Alert>}
        {duplicates && !stale && <>
          <Alert severity="warning">A template already uses this Command.</Alert>
          {action.kind === "create" && <TextField select label="Template to overwrite" value={selected}
            onChange={(event) => setSelected(event.target.value)}>
            {duplicates.map((entry) => <MenuItem key={entry._id} value={entry._id}>
              {entry.config.label} · {new Date(entry.updatedAt).toLocaleString()} · {entry._id.slice(-6)}
            </MenuItem>)}
          </TextField>}
        </>}
      </Stack>
    </DialogContent>
    <DialogActions>
      <Button disabled={busy} onClick={onClose}>Cancel</Button>
      {stale ? <Button disabled={busy} onClick={refreshTarget}>Review latest</Button>
        : action.kind !== "delete" && <>
          {action.kind === "create" && duplicates && <Button color="warning" disabled={busy || !overwrite}
            onClick={() => void submit(false, overwrite)}>Overwrite</Button>}
          <Button variant="contained" disabled={busy || !valid}
            onClick={() => void submit(!!duplicates)}>
            {duplicates ? action.kind === "create" ? "Save new" : "Keep both" : "Save"}
          </Button>
        </>}
      {action.kind === "delete" && !stale && <Button color="error" disabled={busy} onClick={() => void submit()}>Retry delete</Button>}
    </DialogActions>
  </Dialog>;
}
