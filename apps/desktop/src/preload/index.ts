import { contextBridge, ipcRenderer } from 'electron';
import type { InputEvent } from '@remotedesk/protocol';

/**
 * API tối thiểu mà giao diện được dùng. Renderer không có quyền Node.js
 * (contextIsolation bật, nodeIntegration tắt).
 */
const api = {
  appInfo: () => ipcRenderer.invoke('app:info') as Promise<{ hostName: string; version: string }>,
  getData: () => ipcRenderer.invoke('store:get'),
  updateData: (patch: Record<string, unknown>) => ipcRenderer.invoke('store:update', patch),
  addLog: (entry: Record<string, unknown>) => ipcRenderer.invoke('store:log', entry),

  screenInfo: () => ipcRenderer.invoke('screen:info') as Promise<{ width: number; height: number; scale: number }>,
  sendInput: (evt: InputEvent) => ipcRenderer.send('input', evt),
  releaseAllInput: () => ipcRenderer.send('input:release-all'),

  focusMain: () => ipcRenderer.send('host:focus'),
  showBanner: (info: { peerName: string; startedAt: number }) => ipcRenderer.send('banner:show', info),
  hideBanner: () => ipcRenderer.send('banner:hide'),
  bannerAction: (action: 'pause' | 'resume' | 'disconnect' | 'chat') => ipcRenderer.send('banner:action', action),
  onBannerAction: (fn: (action: string) => void) => {
    const listener = (_e: unknown, action: string) => fn(action);
    ipcRenderer.on('banner:action', listener);
    return () => ipcRenderer.off('banner:action', listener);
  },
  onBannerInfo: (fn: (info: { peerName: string; startedAt: number }) => void) => {
    ipcRenderer.on('banner:info', (_e: unknown, info: { peerName: string; startedAt: number }) => fn(info));
  },

  openSession: (params: { deviceId: string; password: string; viewOnly: boolean }) =>
    ipcRenderer.send('session:open', params),
  sessionParams: () =>
    ipcRenderer.invoke('session:params') as Promise<{ deviceId: string; password: string; viewOnly: boolean } | null>,
};

export type RemoteDeskApi = typeof api;

contextBridge.exposeInMainWorld('remotedesk', api);
