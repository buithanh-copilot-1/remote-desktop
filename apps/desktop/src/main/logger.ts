import { app } from 'electron';
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';

const MAX_BYTES = 1024 * 1024;

function logFile() {
  const dir = join(app.getPath('userData'), 'logs');
  mkdirSync(dir, { recursive: true });
  return join(dir, 'main.log');
}

function write(level: string, message: string) {
  try {
    const file = logFile();
    try {
      if (statSync(file).size > MAX_BYTES) renameSync(file, `${file}.old`);
    } catch {
      /* file chưa tồn tại */
    }
    appendFileSync(file, `${new Date().toISOString()} [${level}] ${message}\n`);
  } catch {
    /* ghi log không bao giờ được làm app lỗi theo */
  }
}

const fmt = (e: unknown) => (e instanceof Error ? (e.stack ?? e.message) : String(e));

export const log = {
  info: (msg: string) => write('info', msg),
  warn: (msg: string) => write('warn', msg),
  error: (msg: string, e?: unknown) => write('error', e === undefined ? msg : `${msg}: ${fmt(e)}`),
};

/** Ghi lỗi không bắt được và lỗi tiến trình con ra file log trong thư mục dữ liệu của app (chỉ trên máy này, không gửi đi đâu). */
export function installCrashLogging() {
  process.on('uncaughtException', (e) => log.error('uncaughtException', e));
  process.on('unhandledRejection', (e) => log.error('unhandledRejection', e));
  app.on('render-process-gone', (_e, wc, details) => log.error(`render-process-gone (${wc.getURL()}) ${details.reason} code=${details.exitCode}`));
  app.on('child-process-gone', (_e, details) => log.error(`child-process-gone ${details.type} ${details.reason} code=${details.exitCode}`));
  log.info(`Khởi động RemoteDesk ${app.getVersion()} (${process.platform} ${process.arch})`);
}
