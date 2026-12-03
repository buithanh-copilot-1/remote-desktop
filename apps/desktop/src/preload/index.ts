import { contextBridge, ipcRenderer } from 'electron';
import type { InputEvent, ScreenDesc } from '@remotedesk/protocol';

/**
 * API tối thiểu mà giao diện được dùng. Renderer không có quyền Node.js
 * (contextIsolation bật, nodeIntegration tắt).
 */
const api = {
  appInfo: () => ipcRenderer.invoke('app:info') as Promise<{ hostName: string; version: string }>,
  onUpdateReady: (fn: (version: string) => void) => {
    ipcRenderer.on('update:ready', (_e: unknown, version: string) => fn(version));
  },
  installUpdate: () => ipcRenderer.send('update:install'),
  log: (message: string) => ipcRenderer.send('log:write', message),
  getData: () => ipcRenderer.invoke('store:get'),
  updateData: (patch: Record<string, unknown>) => ipcRenderer.invoke('store:update', patch),
  addLog: (entry: Record<string, unknown>) => ipcRenderer.invoke('store:log', entry),

  screenInfo: () => ipcRenderer.invoke('screen:info') as Promise<{ width: number; height: number; scale: number }>,
  listScreens: () =>
    ipcRenderer.invoke('screen:list') as Promise<{ screens: ScreenDesc[]; currentId: string }>,
  selectScreen: (id: string) => ipcRenderer.invoke('screen:select', id) as Promise<boolean>,
  resetScreen: () => ipcRenderer.send('screen:reset'),

  watchClipboard: (on: boolean) => ipcRenderer.send('clipboard:watch', on),
  writeClipboard: (text: string) => ipcRenderer.send('clipboard:write', text),
  onClipboardChanged: (fn: (text: string) => void) => {
    const listener = (_e: unknown, text: string) => fn(text);
    ipcRenderer.on('clipboard:changed', listener);
    return () => ipcRenderer.off('clipboard:changed', listener);
  },

  fileBegin: (id: string, name: string, size: number) =>
    ipcRenderer.invoke('file:begin', id, name, size) as Promise<
      { ok: true; savedAs: string } | { ok: false; message: string }
    >,
  fileWrite: (id: string, data: Uint8Array) => ipcRenderer.invoke('file:write', id, data) as Promise<void>,
  fileEnd: (id: string) => ipcRenderer.invoke('file:end', id) as Promise<void>,
  fileAbort: (id: string) => ipcRenderer.invoke('file:abort', id) as Promise<void>,
  showFile: (path: string) => ipcRenderer.send('file:show', path),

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
