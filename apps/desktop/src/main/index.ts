import { BrowserWindow, Menu, app, desktopCapturer, ipcMain, screen, session, shell } from 'electron';
import { hostname } from 'node:os';
import { join } from 'node:path';
import type { InputEvent } from '@remotedesk/protocol';
import { watchClipboard, writeClipboard } from './clipboard';
import { currentDisplay, listDisplays, resetDisplay, selectDisplay } from './displays';
import { abortAll, abortFile, beginFile, endFile, showInFolder, writeFile } from './files';
import { getScreenInfo, handleInput, releaseAllInput } from './input';
import { installCrashLogging, log } from './logger';
import { store, type AppData, type SessionLogEntry } from './store';
import { installUpdateNow, startAutoUpdate } from './updater';

let mainWindow: BrowserWindow | null = null;
let bannerWindow: BrowserWindow | null = null;
const sessionWindows = new Set<BrowserWindow>();
/** Thông tin kết nối chờ cửa sổ phiên lấy qua IPC (không đưa mật khẩu vào URL). */
const pendingSessions = new Map<number, { deviceId: string; password: string; viewOnly: boolean }>();

function loadPage(win: BrowserWindow, page: 'index' | 'session' | 'banner') {
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (devUrl) return win.loadURL(`${devUrl}/${page}.html`);
  return win.loadFile(join(__dirname, `../renderer/${page}.html`));
}

function baseWebPreferences() {
  return {
    preload: join(__dirname, '../preload/index.js'),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: false,
    // Host phải chụp và gửi video liên tục kể cả khi cửa sổ bị che hoặc thu nhỏ.
    backgroundThrottling: false,
  };
}

/** Cửa sổ chuẩn Windows 11: nền Mica, nút thu nhỏ/phóng to/đóng của hệ thống. */
function win11WindowOptions(width: number, height: number): Electron.BrowserWindowConstructorOptions {
  return {
    width,
    height,
    minWidth: 760,
    minHeight: 520,
    show: false,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#f3f3f3', symbolColor: '#1a1a1a', height: 32 },
    // Nền đặc: Mica trong suốt làm lộ màn hình phía sau, chữ khó đọc.
    backgroundColor: '#f3f3f3',
    webPreferences: baseWebPreferences(),
  };
}

function createMainWindow() {
  mainWindow = new BrowserWindow(win11WindowOptions(900, 600));
  mainWindow.once('ready-to-show', () => mainWindow?.show());
  mainWindow.on('closed', () => {
    mainWindow = null;
    app.quit();
  });
  // Liên kết ngoài mở bằng trình duyệt mặc định, không mở trong app.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  loadPage(mainWindow, 'index');
}

function openSessionWindow(params: { deviceId: string; password: string; viewOnly: boolean }) {
  const win = new BrowserWindow(win11WindowOptions(1280, 800));
  pendingSessions.set(win.webContents.id, params);
  sessionWindows.add(win);
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => sessionWindows.delete(win));
  loadPage(win, 'session');
}

function showBanner(info: { peerName: string; startedAt: number }) {
  const { workArea } = screen.getPrimaryDisplay();
  const width = 720;
  const height = 80;
  if (!bannerWindow) {
    bannerWindow = new BrowserWindow({
      width,
      height,
      x: Math.round(workArea.x + (workArea.width - width) / 2),
      y: workArea.y + 12,
      frame: false,
      resizable: false,
      movable: true,
      minimizable: false,
      maximizable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      transparent: true,
      show: false,
      webPreferences: baseWebPreferences(),
    });
    bannerWindow.setAlwaysOnTop(true, 'screen-saver');
    bannerWindow.on('closed', () => (bannerWindow = null));
    loadPage(bannerWindow, 'banner');
    bannerWindow.once('ready-to-show', () => bannerWindow?.showInactive());
  } else {
    bannerWindow.showInactive();
  }
  const send = () => bannerWindow?.webContents.send('banner:info', info);
  if (bannerWindow.webContents.isLoading()) bannerWindow.webContents.once('did-finish-load', send);
  else send();
}

function hideBanner() {
  bannerWindow?.close();
  bannerWindow = null;
}

function registerIpc() {
  ipcMain.handle('app:info', () => ({ hostName: hostname(), version: app.getVersion() }));
  ipcMain.on('log:write', (_e, message: unknown) => {
    if (typeof message === 'string') log.info(message.slice(0, 500));
  });
  ipcMain.on('update:install', (e) => {
    if (e.sender === mainWindow?.webContents) installUpdateNow();
  });
  ipcMain.handle('store:get', () => store.get());
  ipcMain.handle('store:update', (_e, patch: Partial<AppData>) => {
    // Chỉ cho renderer sửa các trường an toàn.
    const allowed: Partial<AppData> = {};
    if (typeof patch.serverUrl === 'string' && /^wss?:\/\//.test(patch.serverUrl)) allowed.serverUrl = patch.serverUrl;
    if (typeof patch.allowIncoming === 'boolean') allowed.allowIncoming = patch.allowIncoming;
    if (typeof patch.deviceId === 'string' && /^\d{9}$/.test(patch.deviceId)) allowed.deviceId = patch.deviceId;
    if (typeof patch.deviceSecret === 'string' && /^[a-f0-9]{64}$/.test(patch.deviceSecret)) {
      allowed.deviceSecret = patch.deviceSecret;
    }
    return store.update(allowed);
  });
  ipcMain.handle('store:log', (_e, entry: SessionLogEntry) => store.addLog(entry));

  ipcMain.handle('screen:info', () => getScreenInfo());
  ipcMain.handle('screen:list', () => listDisplays());
  ipcMain.handle('screen:select', (e, id: string) => (e.sender === mainWindow?.webContents ? selectDisplay(String(id)) : false));
  ipcMain.on('screen:reset', () => resetDisplay());

  // Clipboard: cả cửa sổ chính (Host) lẫn cửa sổ phiên (Viewer) đều dùng.
  ipcMain.on('clipboard:watch', (e, on: boolean) => watchClipboard(e.sender, Boolean(on)));
  ipcMain.on('clipboard:write', (_e, text: string) => {
    if (typeof text === 'string') writeClipboard(text.slice(0, 100_000));
  });

  // Nhận file: chỉ cửa sổ chính (phía Host) được ghi file xuống đĩa.
  const fromMain = (e: Electron.IpcMainInvokeEvent) => e.sender === mainWindow?.webContents;
  ipcMain.handle('file:begin', (e, id: string, name: string, size: number) =>
    fromMain(e) ? beginFile(String(id), String(name), Number(size)) : { ok: false, message: 'Không được phép' },
  );
  ipcMain.handle('file:write', (e, id: string, data: Uint8Array) => (fromMain(e) ? writeFile(String(id), data) : undefined));
  ipcMain.handle('file:end', (e, id: string) => (fromMain(e) ? endFile(String(id)) : undefined));
  ipcMain.handle('file:abort', (e, id: string) => (fromMain(e) ? abortFile(String(id)) : undefined));
  ipcMain.on('file:show', (_e, path: string) => showInFolder(String(path)));

  // Chỉ cửa sổ chính (phía Host) được phép điều khiển chuột/phím của máy.
  ipcMain.on('input', (e, evt: InputEvent) => {
    if (e.sender === mainWindow?.webContents) handleInput(evt);
  });
  ipcMain.on('input:release-all', () => releaseAllInput());

  ipcMain.on('host:focus', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  ipcMain.on('banner:show', (_e, info: { peerName: string; startedAt: number }) => showBanner(info));
  ipcMain.on('banner:hide', () => hideBanner());
  ipcMain.on('banner:action', (_e, action: 'pause' | 'resume' | 'disconnect' | 'chat') => {
    mainWindow?.webContents.send('banner:action', action);
  });

  ipcMain.on('session:open', (_e, params: { deviceId: string; password: string; viewOnly: boolean }) => {
    openSessionWindow(params);
  });
  ipcMain.handle('session:params', (e) => {
    const params = pendingSessions.get(e.sender.id) ?? null;
    pendingSessions.delete(e.sender.id);
    return params;
  });
}

/** getDisplayMedia() trong renderer tự chọn màn hình đang chia sẻ (mặc định màn hình chính), không hiện hộp chọn. */
function registerDisplayMedia() {
  session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
    const wantedId = String(currentDisplay().id);
    const sources = await desktopCapturer.getSources({ types: ['screen'] });
    const source = sources.find((s) => s.display_id === wantedId) ?? sources[0];
    callback(source ? { video: source } : {});
  });
}

app.setAppUserModelId('com.remotedesk.app');
installCrashLogging();
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

// Chỉ chạy một bản: mở lần hai thì đưa cửa sổ cũ lên trước.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    mainWindow?.show();
    mainWindow?.focus();
  });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    store.load();
    registerIpc();
    registerDisplayMedia();
    createMainWindow();
    startAutoUpdate((version) => mainWindow?.webContents.send('update:ready', version));
  });

  app.on('before-quit', () => {
    releaseAllInput();
    abortAll();
  });
}
