import axios from "axios";

export const API_URL = import.meta.env.VITE_API_URL || "http://localhost:4000";

export const api = axios.create({
  baseURL: `${API_URL}/api`
});

export async function downloadRelativeFile(runId: string, relativePath: string) {
  const response = await api.get(`/runs/${runId}/files/download`, {
    params: { path: relativePath },
    responseType: "blob"
  });
  const url = URL.createObjectURL(response.data);
  const link = document.createElement("a");
  link.href = url;
  link.download = relativePath.split("/").pop() || "download";
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
