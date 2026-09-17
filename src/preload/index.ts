/**
 * Electron preload：通过 contextBridge 向渲染进程暴露 kbBridge。
 * 仅暴露最小化、白名单 API；contextIsolation 开启，隔离主/渲染环境。
 */
import { contextBridge, ipcRenderer } from 'electron';
import { KB_IPC, type KbBridgeApi } from '../shared/ipc';

/** 从 additionalArguments（--kb-port=NNN）解析后端端口 */
function readPort(): number {
  const arg = process.argv.find((a) => a.startsWith('--kb-port='));
  const port = arg ? Number(arg.split('=')[1]) : 3800;
  return Number.isFinite(port) ? port : 3800;
}

const port = readPort();
const apiBaseUrl = `http://127.0.0.1:${port}/api/v1`;
const bootstrapUrl = `http://127.0.0.1:${port}/internal/bootstrap`;

const kbBridge: KbBridgeApi = {
  apiBaseUrl,
  bootstrapUrl,
  platform: process.platform,
  openPathDialog: () => ipcRenderer.invoke(KB_IPC.openPathDialog) as Promise<string | null>,
  openLogFolder: () => ipcRenderer.invoke(KB_IPC.openLogFolder) as Promise<void>,
  getAppVersion: () => ipcRenderer.invoke(KB_IPC.getAppVersion) as Promise<string>,
  ping: () => ipcRenderer.invoke(KB_IPC.ping) as Promise<boolean>,
  showItemInFolder: (absPath: string) =>
    ipcRenderer.invoke(KB_IPC.showItemInFolder, absPath) as Promise<string | null>,
  openPath: (absPath: string) =>
    ipcRenderer.invoke(KB_IPC.openPath, absPath) as Promise<string | null>,
  revealKbPath: (kbName: string, relPath: string) =>
    ipcRenderer.invoke(KB_IPC.revealKbPath, kbName, relPath) as Promise<string | null>,
  openKbPath: (kbName: string, relPath: string) =>
    ipcRenderer.invoke(KB_IPC.openKbPath, kbName, relPath) as Promise<string | null>,
  importExternalFolder: (kbName: string, sourceAbsPath: string) =>
    ipcRenderer.invoke(KB_IPC.importExternalFolder, kbName, sourceAbsPath) as Promise<string | null>,
};

contextBridge.exposeInMainWorld('kbBridge', kbBridge);
