import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Navigate, Outlet, useParams, RouterProvider, createBrowserRouter } from "react-router-dom";
import { ThemeProvider } from "@mui/material/styles";
import CssBaseline from "@mui/material/CssBaseline";
import { useMemo } from "react";
import { Layout } from "../components/Layout";
import { WorkflowsPage } from "../pages/WorkflowsPage";
import { RunHistoryPage } from "../pages/RunHistoryPage";
import { RunPage } from "../pages/RunPage";
import { WorkflowEditorPage } from "../pages/WorkflowEditorPage";
import { useThemeStore } from "../stores/themeStore";
import { createAppTheme } from "./theme";

const queryClient = new QueryClient();

function LegacyEditorRedirect() {
  const { workflowId } = useParams();
  return <Navigate to={`/workflows/${workflowId}`} replace />;
}

const router = createBrowserRouter([
  { element: <Layout><Outlet /></Layout>, children: [
    { path: "/", element: <WorkflowsPage /> },
    { path: "/dashboard", element: <Navigate to="/" replace /> },
    { path: "/projects/:projectId", element: <Navigate to="/" replace /> },
    { path: "/projects/:projectId/workflows/:workflowId", element: <LegacyEditorRedirect /> },
    { path: "/workflows/:workflowId", element: <WorkflowEditorPage /> },
    { path: "/runs", element: <RunHistoryPage /> },
    { path: "/workflows/:workflowId/runs", element: <Navigate to="/runs" replace /> },
    { path: "/runs/:runId", element: <RunPage /> }
  ] }
]);

export function App() {
  const mode = useThemeStore((state) => state.mode);
  const theme = useMemo(() => createAppTheme(mode), [mode]);

  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider theme={theme}>
        <CssBaseline />
        <RouterProvider router={router} />
      </ThemeProvider>
    </QueryClientProvider>
  );
}
