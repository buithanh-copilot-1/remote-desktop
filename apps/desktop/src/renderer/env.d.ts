import type { RemoteDeskApi } from '../preload';

declare global {
  interface Window {
    remotedesk: RemoteDeskApi;
  }
}

export {};
