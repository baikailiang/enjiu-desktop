import { contextBridge, ipcRenderer } from "electron";
export interface WebPromptResult {
  action: "login" | "continue" | "cancel";
  username?: string;
  password?: string;
}
contextBridge.exposeInMainWorld("webPrompt", {
  result: (payload: WebPromptResult) =>
    ipcRenderer.invoke("web-prompt:result", payload),
});