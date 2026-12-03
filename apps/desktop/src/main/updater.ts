import { app } from 'electron';
import { autoUpdater } from 'electron-updater';
import { log } from './logger';

const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

/**
 * Tự cập nhật qua GitHub Releases (cấu hình `publish` trong electron-builder.yml).
 * Chỉ chạy khi app đã đóng gói. Bản mới được tải ngầm và chỉ cài khi người dùng thoát app,
 * nên không bao giờ ngắt một phiên điều khiển đang chạy.
 */
export function startAutoUpdate(onReady: (version: string) => void) {
  if (!app.isPackaged) return;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.logger = { info: log.info, warn: log.warn, error: (m: unknown) => log.error(String(m)), debug: () => {} };

  autoUpdater.on('update-downloaded', (info) => {
    log.info(`Đã tải bản ${info.version}, sẽ cài khi thoát app`);
    onReady(info.version);
  });
  autoUpdater.on('error', (e) => log.error('autoUpdater', e));

  const check = () => autoUpdater.checkForUpdates().catch((e) => log.error('checkForUpdates', e));
  setTimeout(check, 15_000);
  setInterval(check, CHECK_INTERVAL_MS).unref();
}

/** Thoát và cài ngay bản đã tải. Gọi khi người dùng bấm "Khởi động lại để cập nhật". */
export function installUpdateNow() {
  autoUpdater.quitAndInstall(false, true);
}
