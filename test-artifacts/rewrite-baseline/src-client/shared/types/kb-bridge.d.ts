/**
 * Ambient declaration for `window.kbBridge`.
 * Reuses the Electron IPC contract from src/shared/ipc so main/preload/renderer
 * stay on a single type source.
 */
import type { KbBridgeApi } from '../../../shared/ipc';

declare global {
  interface Window {
    kbBridge?: KbBridgeApi;
  }
}

export {};
