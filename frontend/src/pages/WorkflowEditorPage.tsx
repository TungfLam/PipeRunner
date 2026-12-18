import { NodeLibrary, NodeLibraryDialog, libraryDragType, useNodeLibrary, type LibraryAction, type LibraryEntry } from "../components/NodeLibrary";
import AddIcon from "@mui/icons-material/Add";
import LinkOffIcon from "@mui/icons-material/LinkOff";
import PlayArrowIcon from "@mui/icons-material/PlayArrow";
import SaveIcon from "@mui/icons-material/Save";
import Alert from "@mui/material/Alert";
import { useTheme } from "@mui/material/styles";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Divider from "@mui/material/Divider";
import Paper from "@mui/material/Paper";
import Snackbar from "@mui/material/Snackbar";
import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import Typography from "@mui/material/Typography";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Background,
  Controls,
  MiniMap,
  ReactFlow,
  addEdge,
  useEdgesState,
  useNodesState,
  type Connection,
  type Edge,
  type EdgeChange,
  type Node,
  type ReactFlowInstance
} from "@xyflow/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link as RouterLink, useParams } from "react-router-dom";
import { api } from "../api/client";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { NodeConfigPanel } from "../components/NodeConfigPanel";
import { WorkflowOrderPanel } from "../components/WorkflowOrderPanel";
import { RunDialog } from "../components/RunDialog";
import { ToolNode, type ToolNodeData } from "../components/ToolNode";
import type { Workflow, WorkflowEdgeConfig, WorkflowNodeConfig } from "../types/domain";
import { resolveExecutionOrder } from "../../../backend/src/utils/executionOrder";
import { repairWorkflowGraphHandles } from "../utils/workflowHandles";

function makeId(prefix: string) {
  if ("randomUUID" in crypto) {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}-${Date.now()}`;
}

function newToolNode(index: number): WorkflowNodeConfig {
  const id = makeId("tool");
  return {
    id,
    type: "tool",
    label: `Tool ${index}`,
    position: { x: 120 + index * 40, y: 120 + index * 30 },
    toolConfig: {
      bin: "",
      args: ["--input", "{{inputs.input}}", "--output", "{{outputs.result}}"]
    },
    inputs: [{ name: "input", type: "file", flag: "--input", required: false }],
    outputs: [{ name: "result", type: "file", flag: "--output", extension: "txt", preview: "text" }],
    defaultParams: {}
  };
}

function newFileInputNode(index: number): WorkflowNodeConfig {
  const id = makeId("file-input");
  return {
    id,
    type: "fileInput",
    label: "Input",
    position: { x: 40 + index * 25, y: 80 + index * 25 },
    toolConfig: {
      bin: "__file_input__",
      args: []
    },
    inputs: [],
    outputs: [{ name: "mp4", type: "file", flag: "", extension: "mp4", preview: "video" }],
    defaultParams: {}
  };
}

function toFlowNodes(workflow: Workflow): Node<ToolNodeData>[] {
  return workflow.nodes.map((node) => ({
    id: node.id,
    type: "tool",
    position: node.position,
    data: { workflowNode: node }
  }));
}

function toFlowEdges(workflow: Workflow): Edge[] {
  return workflow.edges.map((edge) => ({
    id: edge.id,
    source: edge.source,
    target: edge.target,
    sourceHandle: edge.sourceHandle,
    targetHandle: edge.targetHandle,
    type: "smoothstep"
  }));
}

function toDraftGraph(nodes: Node<ToolNodeData>[], edges: Edge[]) {
  return repairWorkflowGraphHandles({
    nodes: nodes.map((node) => ({ ...node.data.workflowNode, id: node.id, position: node.position })),
    edges: edges.map((edge): WorkflowEdgeConfig => ({
      id: edge.id, source: edge.source, target: edge.target,
      sourceHandle: edge.sourceHandle || undefined, targetHandle: edge.targetHandle || undefined
    }))
  });
}

function remapEdgesForNodeUpdate(previous: WorkflowNodeConfig, updated: WorkflowNodeConfig, currentEdges: Edge[]) {
  const inputRenames = new Map<string, string>();
  const outputRenames = new Map<string, string>();
  const validInputs = new Set(updated.inputs.map((input) => input.name));
  const validOutputs = new Set(updated.outputs.map((output) => output.name));

  previous.inputs.forEach((input, index) => {
    const nextInput = updated.inputs[index];
    if (nextInput && input.name !== nextInput.name) {
      inputRenames.set(input.name, nextInput.name);
    }
  });

  previous.outputs.forEach((output, index) => {
    const nextOutput = updated.outputs[index];
    if (nextOutput && output.name !== nextOutput.name) {
      outputRenames.set(output.name, nextOutput.name);
    }
  });

  return currentEdges.flatMap((edge) => {
    let sourceHandle = edge.sourceHandle || undefined;
    let targetHandle = edge.targetHandle || undefined;

    if (edge.source === updated.id && sourceHandle) {
      sourceHandle = outputRenames.get(sourceHandle) || sourceHandle;
      if (!validOutputs.has(sourceHandle)) {
        return [];
      }
    }

    if (edge.target === updated.id && targetHandle) {
      targetHandle = inputRenames.get(targetHandle) || targetHandle;
      if (!validInputs.has(targetHandle)) {
        return [];
      }
    }

    return [
      {
        ...edge,
        sourceHandle,
        targetHandle,
        id: `edge-${edge.source}-${sourceHandle || ""}-${edge.target}-${targetHandle || ""}`
      }
    ];
  });
}

export function WorkflowEditorPage() {
  const theme = useTheme();
  const { workflowId = "" } = useParams();
  const queryClient = useQueryClient();
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [deleteEdgeDialogOpen, setDeleteEdgeDialogOpen] = useState(false);
  const [runDialogOpen, setRunDialogOpen] = useState(false);
  const [saveToast, setSaveToast] = useState<{ open: boolean; severity: "success" | "error" | "info"; message: string }>({
    open: false,
    severity: "info",
    message: ""
  });
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [defaultExportRoot, setDefaultExportRoot] = useState("");
  const [savedDraft, setSavedDraft] = useState<{ workflowId: string; content: string }>();
  const [preferredOrder, setPreferredOrder] = useState<string[] | null>(null);
  const [nodes, setNodes, onNodesChange] = useNodesState<Node<ToolNodeData>>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const library = useNodeLibrary();
  const [libraryAction, setLibraryAction] = useState<LibraryAction>();
  const insertedTemplateIds = useRef(new Set<string>());
  const canvasRef = useRef<HTMLDivElement>(null);
  const [flow, setFlow] = useState<ReactFlowInstance<Node<ToolNodeData>, Edge>>();
  const nodeTypes = useMemo(() => ({ tool: ToolNode }), []);

  const workflowQuery = useQuery({
    queryKey: ["workflow", workflowId],
    queryFn: async () => (await api.get<{ workflow: Workflow }>(`/workflows/${workflowId}`)).data.workflow
  });

  useEffect(() => {
    if (!workflowQuery.data) return;
    const repairedWorkflow = repairWorkflowGraphHandles(workflowQuery.data);
    setPreferredOrder(repairedWorkflow.executionOrder ?? null);
    setSelectedNodeId(null);
    setName(repairedWorkflow.name);
    setDescription(repairedWorkflow.description || "");
    setDefaultExportRoot(repairedWorkflow.defaultExportRoot ?? "");
    const loadedNodes = toFlowNodes(repairedWorkflow);
    const loadedEdges = toFlowEdges(repairedWorkflow);
    setNodes(loadedNodes);
    setEdges(loadedEdges);
    setSavedDraft({
      workflowId: repairedWorkflow._id,
      content: JSON.stringify({
        name: repairedWorkflow.name,
        description: repairedWorkflow.description || "",
        defaultExportRoot: repairedWorkflow.defaultExportRoot?.trim() ?? "",
        executionOrder: repairedWorkflow.executionOrder ?? null,
        ...toDraftGraph(loadedNodes, loadedEdges)
      })
    });
  }, [workflowQuery.data?._id, setEdges, setNodes]);

  const draftGraph = useMemo(() => toDraftGraph(nodes, edges), [nodes, edges]);

  const usedCommands = useMemo(() => new Set(draftGraph.nodes
    .filter((node) => node.type === "tool")
    .map((node) => node.toolConfig.bin.trim())
    .filter(Boolean)), [draftGraph.nodes]);

  const preview = useMemo(() => {
    try {
      return { order: resolveExecutionOrder(draftGraph.nodes, draftGraph.edges, preferredOrder ?? undefined), error: undefined };
    } catch (error) {
      return { order: [], error: (error as Error).message };
    }
  }, [draftGraph, preferredOrder]);

  const savedWorkflow = workflowQuery.data;
  const orderNeedsSave = useMemo(() => {
    if (!savedWorkflow || preview.error) return false;
    if ((savedWorkflow.executionOrder != null) !== (preferredOrder !== null)) return true;
    try {
      const graph = repairWorkflowGraphHandles(savedWorkflow);
      const saved = resolveExecutionOrder(graph.nodes, graph.edges, graph.executionOrder ?? undefined);
      return saved.length !== preview.order.length || saved.some((node, index) => node.id !== preview.order[index]?.id);
    } catch {
      return true;
    }
  }, [savedWorkflow, preview, preferredOrder]);

  const draftPayload = useMemo(() => ({
    name,
    description,
    defaultExportRoot: defaultExportRoot.trim(),
    executionOrder: preferredOrder ? (preview.error ? preferredOrder : preview.order.map((node) => node.id)) : null,
    ...draftGraph
  }), [name, description, defaultExportRoot, preferredOrder, preview, draftGraph]);
  const hasUnsavedChanges = !!savedDraft && savedDraft.workflowId === workflowId &&
    JSON.stringify(draftPayload) !== savedDraft.content;

  const saveWorkflow = useMutation({
    mutationFn: (payload: typeof draftPayload) => api.patch<{ workflow: Workflow }>(`/workflows/${workflowId}`, payload),
    onMutate: () => {
      setSaveToast({ open: true, severity: "info", message: "Saving workflow..." });
    },
    onSuccess: ({ data }, payload) => {
      queryClient.setQueryData(["workflow", data.workflow._id], data.workflow);
      setSavedDraft((current) => current?.workflowId === data.workflow._id
        ? { workflowId: data.workflow._id, content: JSON.stringify(payload) }
        : current);
      setSaveToast({ open: true, severity: "success", message: "Workflow saved successfully." });
    },
    onError: () => {
      setSaveToast({ open: true, severity: "error", message: "Failed to save workflow." });
    }
  });

  const selectedNode = nodes.find((node) => node.id === selectedNodeId)?.data.workflowNode || null;
  const selectedEdge = edges.find((edge) => edge.id === selectedEdgeId) || null;
  const displayEdges = useMemo(
    () =>
      edges.map((edge) => ({
        ...edge,
        selected: edge.id === selectedEdgeId,
        style:
          edge.id === selectedEdgeId
            ? { ...edge.style, stroke: theme.palette.error.main, strokeWidth: 3 }
            : edge.style
      })),
    [edges, selectedEdgeId, theme.palette.error.main]
  );

  const onConnect = useCallback(
    (connection: Connection) => {
      setSelectedEdgeId(null);
      setEdges((current) =>
        addEdge(
          {
            ...connection,
            id: `edge-${connection.source}-${connection.sourceHandle}-${connection.target}-${connection.targetHandle}`,
            type: "smoothstep"
          },
          current
        )
      );
    },
    [setEdges]
  );

  const handleEdgesChange = useCallback(
    (changes: EdgeChange[]) => {
      onEdgesChange(changes);
      if (selectedEdgeId && changes.some((change) => change.type === "remove" && "id" in change && change.id === selectedEdgeId)) {
        setSelectedEdgeId(null);
        setDeleteEdgeDialogOpen(false);
      }
      const selectedChange = changes.find(
        (change): change is EdgeChange & { id: string; selected: boolean } =>
          change.type === "select" && "id" in change && "selected" in change && change.selected
      );
      if (selectedChange) {
        setSelectedNodeId(null);
        setSelectedEdgeId(selectedChange.id);
      }
    },
    [onEdgesChange, selectedEdgeId]
  );

  const insertTemplate = (entry: LibraryEntry, screenPosition?: { x: number; y: number }) => {
    const bounds = canvasRef.current?.getBoundingClientRect();
    const point = screenPosition || (bounds && { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 });
    if (!flow || !point) return;
    const position = flow.screenToFlowPosition(point);
    const id = makeId(entry.config.type);
    const workflowNode = { ...structuredClone(entry.config), id, position };
    insertedTemplateIds.current.add(id);
    setNodes((current) => [...current, { id, type: "tool", position, data: { workflowNode } }]);
    setSelectedNodeId(id);
    setSelectedEdgeId(null);
  };

  const addTool = () => {
    const workflowNode = newToolNode(nodes.length + 1);
    setNodes((current) => [
      ...current,
      {
        id: workflowNode.id,
        type: "tool",
        position: workflowNode.position,
        data: { workflowNode }
      }
    ]);
    setSelectedNodeId(workflowNode.id);
    setSelectedEdgeId(null);
  };

  const addFileInput = () => {
    const workflowNode = newFileInputNode(nodes.length + 1);
    setNodes((current) => [
      ...current,
      {
        id: workflowNode.id,
        type: "tool",
        position: workflowNode.position,
        data: { workflowNode }
      }
    ]);
    setSelectedNodeId(workflowNode.id);
    setSelectedEdgeId(null);
  };

  const updateSelectedNode = (updated: WorkflowNodeConfig) => {
    const previous = nodes.find((node) => node.id === updated.id)?.data.workflowNode;
    if (previous) {
      setEdges((current) => remapEdgesForNodeUpdate(previous, updated, current));
    }

    setNodes((current) =>
      current.map((node) =>
        node.id === updated.id
          ? {
              ...node,
              data: {
                workflowNode: {
                  ...updated,
                  position: node.position
                }
              }
            }
          : node
      )
    );
  };

  const deleteNode = (nodeId: string) => {
    setNodes((current) => current.filter((node) => node.id !== nodeId));
    setEdges((current) => current.filter((edge) => edge.source !== nodeId && edge.target !== nodeId));
    setSelectedNodeId(null);
    setSelectedEdgeId(null);
  };

  const deleteSelectedEdge = () => {
    if (!selectedEdgeId) return;
    setEdges((current) => current.filter((edge) => edge.id !== selectedEdgeId));
    setSelectedEdgeId(null);
    setDeleteEdgeDialogOpen(false);
  };

  if (!workflowQuery.data) {
    return <Typography>Loading workflow...</Typography>;
  }

  const workingWorkflow: Workflow = {
    ...workflowQuery.data, ...draftGraph, name, description, defaultExportRoot: defaultExportRoot.trim()
  };

  return (
    <Stack spacing={2}>
      <Paper sx={{ p: 2 }} elevation={1}>
        <Stack direction={{ xs: "column", lg: "row" }} spacing={1.5} useFlexGap flexWrap={{ lg: "wrap" }} alignItems={{ lg: "center" }}>
          <TextField
            label="Workflow name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            size="small"
            sx={{ minWidth: { lg: 180, xl: 260 } }}
          />
          <TextField
            label="Description"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            size="small"
            sx={{ flex: { lg: "1 1 120px" }, minWidth: { lg: 120 } }}
          />
          <TextField
            label="Default auto download root folder"
            placeholder="/home/user/Downloads/workflow-output"
            value={defaultExportRoot}
            onChange={(event) => setDefaultExportRoot(event.target.value)}
            size="small"
            sx={{ flex: { lg: "1.4 1 240px" }, minWidth: { lg: 210 } }}
          />
          <Button startIcon={<AddIcon />} variant="outlined" onClick={addTool}>
            Tool
          </Button>
          <Button startIcon={<AddIcon />} variant="outlined" onClick={addFileInput}>
            Input
          </Button>
          <Button
            startIcon={<LinkOffIcon />}
            variant="outlined"
            color="error"
            disabled={!selectedEdge}
            onClick={() => setDeleteEdgeDialogOpen(true)}
          >
            Delete Wire
          </Button>
          <Button startIcon={<SaveIcon />} variant="contained" onClick={() => saveWorkflow.mutate(draftPayload)}
            disabled={saveWorkflow.isPending || !!preview.error}
            title={hasUnsavedChanges ? "Unsaved changes" : undefined}
            sx={{
              border: "2px solid",
              borderColor: hasUnsavedChanges ? "success.main" : "transparent",
              "&.Mui-disabled": { borderColor: hasUnsavedChanges ? "success.main" : "transparent" },
              ...(hasUnsavedChanges && {
                animation: "workflow-save-pulse 1.6s ease-out infinite",
                "@keyframes workflow-save-pulse": {
                  "0%": { outline: "2px solid", outlineColor: theme.palette.success.main, outlineOffset: 0 },
                  "100%": { outline: "2px solid transparent", outlineOffset: 7 }
                },
                "@media (prefers-reduced-motion: reduce)": { animation: "none" }
              })
            }}>
            {saveWorkflow.isPending ? "Saving..." : "Save"}
          </Button>
          <Button startIcon={<PlayArrowIcon />} variant="contained" color="secondary" disabled={!!preview.error || orderNeedsSave || saveWorkflow.isPending} onClick={() => setRunDialogOpen(true)}>
            Run
          </Button>
          <Button component={RouterLink} to="/" variant="text">
            Workflows
          </Button>
        </Stack>
      </Paper>

      {preview.error && <Alert severity="error">{preview.error}</Alert>}
      <Paper
        sx={{
          height: "calc(100vh - 210px)",
          minHeight: 560,
          overflow: "hidden",
          "& .react-flow": {
            bgcolor: "background.default"
          },
          "& .react-flow__controls": {
            boxShadow: 2
          },
          "& .react-flow__controls-button": {
            bgcolor: "background.paper",
            color: "text.primary",
            borderBottom: "1px solid",
            borderColor: "divider",
            "&:hover": {
              bgcolor: "action.hover"
            },
            "& svg": {
              fill: "currentColor"
            }
          },
          "& .react-flow__minimap": {
            bgcolor: "background.paper",
            border: "1px solid",
            borderColor: "divider",
            borderRadius: 1,
            overflow: "hidden"
          },
          "& .react-flow__attribution": {
            bgcolor: "background.paper",
            color: "text.secondary"
          }
        }}
        elevation={1}
      >
        <Box sx={{ display: "flex", flexDirection: { xs: "column", md: "row" }, height: "100%" }}>
          <Box ref={canvasRef} sx={{ flexGrow: 1, minWidth: 0, minHeight: { xs: "50%", md: 0 } }}>
            <ReactFlow<Node<ToolNodeData>, Edge>
              nodes={nodes}
              edges={displayEdges}
              nodeTypes={nodeTypes}
              onInit={setFlow}
              onDragOver={(event) => {
                if (!event.dataTransfer.types.includes(libraryDragType)) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = "copy";
              }}
              onDrop={(event) => {
                const id = event.dataTransfer.getData(libraryDragType);
                if (!id) return;
                event.preventDefault();
                const entry = library.data?.find((item) => item._id === id);
                if (entry) insertTemplate(entry, { x: event.clientX, y: event.clientY });
              }}
              onNodesChange={onNodesChange}
              onEdgesChange={handleEdgesChange}
              onConnect={onConnect}
              onEdgeClick={(event, edge) => {
                event.stopPropagation();
                setSelectedNodeId(null);
                setSelectedEdgeId(edge.id);
              }}
              onNodeClick={(_event, node) => {
                setSelectedNodeId(node.id);
                setSelectedEdgeId(null);
              }}
              onPaneClick={() => {
                setSelectedNodeId(null);
                setSelectedEdgeId(null);
              }}
              fitView
            >
              <Background color={theme.palette.divider} />
              <Controls />
              <MiniMap
                pannable
                zoomable
                bgColor={theme.palette.background.paper}
                maskColor={theme.palette.mode === "dark" ? "rgba(0,0,0,0.45)" : "rgba(245,247,251,0.72)"}
                nodeColor={theme.palette.mode === "dark" ? "#354052" : "#d9e2ef"}
              />
            </ReactFlow>
          </Box>
          <Divider orientation="vertical" flexItem />
          {selectedNode ? <NodeConfigPanel
            node={selectedNode}
            normalizeOnOpen={!insertedTemplateIds.current.has(selectedNode.id)}
            onClose={() => setSelectedNodeId(null)}
            onChange={updateSelectedNode}
            onDelete={deleteNode}
            onArchive={(node) => setLibraryAction({ kind: "create", node })}
          /> : <WorkflowOrderPanel order={preview.order} edges={draftGraph.edges} error={preview.error}
            custom={preferredOrder !== null} onOrderChange={setPreferredOrder}>
              <Divider />
              {library.isError && <Alert severity="error">Could not load the node library.</Alert>}
              <NodeLibrary entries={library.data || []} loading={library.isLoading} usedCommands={usedCommands} onAdd={insertTemplate}
                onEdit={(entry) => setLibraryAction({ kind: "edit", entry })}
                onDelete={(entry) => setLibraryAction({ kind: "delete", entry })} />
            </WorkflowOrderPanel>}
        </Box>
      </Paper>

      {libraryAction && <NodeLibraryDialog action={libraryAction}
        onClose={() => setLibraryAction(undefined)}
        onSaved={(message) => {
          setLibraryAction(undefined);
          setSaveToast({ open: true, severity: "success", message });
        }} />}
      <RunDialog workflow={workingWorkflow} open={runDialogOpen} onClose={() => setRunDialogOpen(false)} />
      <ConfirmDialog
        open={deleteEdgeDialogOpen}
        title="Delete connection"
        description="Remove this connection from the workflow?"
        confirmLabel="Delete"
        onCancel={() => setDeleteEdgeDialogOpen(false)}
        onConfirm={deleteSelectedEdge}
      />
      <Snackbar
        open={saveToast.open}
        autoHideDuration={saveToast.severity === "info" ? 1600 : 3000}
        onClose={() => setSaveToast((current) => ({ ...current, open: false }))}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
      >
        <Alert
          severity={saveToast.severity}
          variant="filled"
          onClose={() => setSaveToast((current) => ({ ...current, open: false }))}
          sx={{ width: "100%" }}
        >
          {saveToast.message}
        </Alert>
      </Snackbar>
    </Stack>
  );
}
