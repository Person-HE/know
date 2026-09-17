import type { KbBridgeApi } from '../../shared/ipc';

declare global {
  interface Window {
    kbBridge?: KbBridgeApi;
  }
}

export {};
