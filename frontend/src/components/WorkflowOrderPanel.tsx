import ArrowForward from "@mui/icons-material/ArrowForward";
import ArrowBack from "@mui/icons-material/ArrowBack";
import DragIndicator from "@mui/icons-material/DragIndicator";
import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import IconButton from "@mui/material/IconButton";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import { useState, type ReactNode } from "react";
import { validateExecutionOrder } from "../../../backend/src/utils/executionOrder";
import type { WorkflowEdgeConfig, WorkflowNodeConfig } from "../types/domain";

export function WorkflowOrderPanel({ order, edges, error, custom, onOrderChange, children }: {
  children?: ReactNode;
  order: WorkflowNodeConfig[];
  edges: WorkflowEdgeConfig[];
  error?: string;
  custom: boolean;
  onOrderChange: (order: string[] | null) => void;
}) {
  const [draggedId, setDraggedId] = useState<string>();
  const [dropId, setDropId] = useState<string>();
  // Moving a single step only changes its position relative to the steps it crosses.
  const positions = new Map(order.map((node, index) => [node.id, index]));
  const bounds = order.map(() => ({ first: 0, last: order.length - 1 }));
  for (const { source, target } of edges) {
    const from = positions.get(source);
    const to = positions.get(target);
    if (from === undefined || to === undefined) continue;
    bounds[from].last = Math.min(bounds[from].last, to - 1);
    bounds[to].first = Math.max(bounds[to].first, from + 1);
  }

  // A wire between consecutive steps breaks the horizontal row.
  const groups: number[][] = [];
  bounds.forEach(({ first }, index) => {
    if (first === index) groups.push([]);
    groups[groups.length - 1].push(index);
  });

  const canMove = (id: string, target: number) => {
    const from = positions.get(id);
    return from !== undefined && from !== target && target >= bounds[from].first && target <= bounds[from].last;
  };

  const move = (id: string, target: number) => {
    if (!canMove(id, target)) return;
    const ids = order.map((node) => node.id);
    ids.splice(positions.get(id)!, 1);
    ids.splice(target, 0, id);
    validateExecutionOrder(order, edges, ids);
    onOrderChange(ids);
  };

  const clearDrag = () => {
    setDraggedId(undefined);
    setDropId(undefined);
  };

  return (
    <Box sx={{ width: { xs: "100%", md: 520 }, flex: { xs: "1 1 0", md: "0 0 auto" }, minHeight: 0, overflowY: "auto", p: 2, bgcolor: "background.paper" }}>
      <Stack spacing={2}>
        <Stack direction="row" alignItems="center" justifyContent="space-between" gap={1}>
          <Typography variant="h6">Execution order</Typography>
          <Button size="small" disabled={!custom} onClick={() => onOrderChange(null)}>Reset order</Button>
        </Stack>
        {error && <Alert severity="error">{error}</Alert>}
        {!error && !order.length && <Typography color="text.secondary">Add a node to see the execution order.</Typography>}
        {!error && !!order.length && <>
          {groups.some((group) => group.length > 1) && (
            <Typography variant="body2" color="text.secondary">
              Steps run in number order. Drag or use ← to run earlier and → to run later.
            </Typography>
          )}
          <Stack role="list" aria-label="Execution order" spacing={0.75}>
            {groups.map((group) => (
              <Box key={group[0]} sx={{
                display: "grid", gap: 0.75,
                gridTemplateColumns: group.length === 1 ? "1fr" : "repeat(auto-fit, minmax(min(100%, 144px), 1fr))"
              }}>
                {group.map((index) => {
                  const node = order[index];
                  const { first, last } = bounds[index];
                  const movable = first !== last;
                  const validDrop = draggedId && canMove(draggedId, index);
                  return (
                    <Stack key={node.id} role="listitem" justifyContent="center" gap={0.5}
                      draggable={movable}
                      onDragStart={(event) => {
                        if (!movable) return;
                        event.dataTransfer.setData("text/plain", node.id);
                        event.dataTransfer.effectAllowed = "move";
                        setDraggedId(node.id);
                      }}
                      onDragOver={(event) => {
                        if (validDrop) event.preventDefault();
                        setDropId(validDrop ? node.id : undefined);
                      }}
                      onDrop={(event) => {
                        event.preventDefault();
                        if (draggedId) move(draggedId, index);
                        clearDrag();
                      }}
                      onDragEnd={clearDrag}
                      sx={{
                        minWidth: 0, minHeight: 38, px: 1.25, py: 0.75, borderRadius: 1,
                        border: "1px solid", borderColor: validDrop && dropId === node.id ? "primary.main" : "divider",
                        bgcolor: movable ? "action.hover" : undefined, cursor: movable ? "grab" : undefined
                      }}>
                      <Stack direction="row" alignItems="center" gap={0.5}>
                        {movable && <DragIndicator fontSize="small" aria-hidden sx={{ color: "text.secondary" }} />}
                        <Typography variant="body2" sx={{ overflowWrap: "anywhere" }}>{index + 1}. {node.label}</Typography>
                      </Stack>
                      {movable && (
                        <Stack direction="row" justifyContent="flex-end" gap={0.5}>
                          {index > first && (
                            <IconButton size="small" color="primary" title="Run earlier" aria-label={`Move ${node.label} left`} onClick={() => move(node.id, index - 1)}>
                              <ArrowBack fontSize="small" />
                            </IconButton>
                          )}
                          {index < last && (
                            <IconButton size="small" color="primary" title="Run later" aria-label={`Move ${node.label} right`} onClick={() => move(node.id, index + 1)}>
                              <ArrowForward fontSize="small" />
                            </IconButton>
                          )}
                        </Stack>
                      )}
                    </Stack>
                  );
                })}
              </Box>
            ))}
          </Stack>
        </>}
        {children}
      </Stack>
    </Box>
  );
}
