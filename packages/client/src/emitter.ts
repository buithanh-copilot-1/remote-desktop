/** Bộ phát sự kiện nhỏ, có kiểu, dùng được cả trong trình duyệt lẫn Electron renderer. */
export class Emitter<Events extends Record<string, unknown[]>> {
  private listeners: { [K in keyof Events]?: Set<(...args: Events[K]) => void> } = {};

  on<K extends keyof Events>(event: K, fn: (...args: Events[K]) => void): () => void {
    (this.listeners[event] ??= new Set()).add(fn);
    return () => this.listeners[event]?.delete(fn);
  }

  protected emit<K extends keyof Events>(event: K, ...args: Events[K]) {
    this.listeners[event]?.forEach((fn) => {
      try {
        fn(...args);
      } catch (err) {
        console.error(`[remotedesk] lỗi trong listener "${String(event)}"`, err);
      }
    });
  }
}
