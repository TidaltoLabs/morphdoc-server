/**
 * 并发与排队门控：
 * 限制 Chromium 同时渲染实例数量，防止高并发导致内存 OOM；
 * 排队满时快速失败（QueueFullError -> HTTP 429），支持排队位次查询与取消时即时回收。
 */

export class QueueFullError extends Error {
  readonly statusCode = 429;
  constructor(message = "PDF 渲染队列已满，请稍后重试") {
    super(message);
    this.name = "QueueFullError";
  }
}

export interface GateStats {
  active: number;
  queued: number;
  maxConcurrent: number;
  maxQueue: number;
}

interface Waiter {
  id: string;
  resolve: () => void;
  reject: (reason?: unknown) => void;
  cleanup?: (() => void) | undefined;
}

export class ConcurrencyGate {
  private active = 0;
  private readonly waiters: Waiter[] = [];
  private seq = 0;

  constructor(
    private readonly maxConcurrent: number,
    private readonly maxQueue: number
  ) {
    if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1) {
      throw new RangeError("maxConcurrent 必须是大于等于 1 的整数");
    }
    if (!Number.isInteger(maxQueue) || maxQueue < 0) {
      throw new RangeError("maxQueue 不能为负数");
    }
  }

  getStats(): GateStats {
    return {
      active: this.active,
      queued: this.waiters.length,
      maxConcurrent: this.maxConcurrent,
      maxQueue: this.maxQueue
    };
  }

  /** 查询指定等待编号在队列中的实时位次（1 起，不在队列则返回 undefined） */
  getQueuePosition(waiterId: string): number | undefined {
    const idx = this.waiters.findIndex((item) => item.id === waiterId);
    return idx >= 0 ? idx + 1 : undefined;
  }

  async acquire(
    signal?: AbortSignal,
    onQueued?: (waiterId: string, position: number) => void
  ): Promise<() => void> {
    signal?.throwIfAborted();

    if (this.active < this.maxConcurrent) {
      this.active += 1;
      return this.createReleaseHandle();
    }

    if (this.waiters.length >= this.maxQueue) {
      throw new QueueFullError();
    }

    const waiterId = `w_${++this.seq}`;
    await new Promise<void>((resolve, reject) => {
      const waiter: Waiter = { id: waiterId, resolve, reject };
      if (signal) {
        const onAbort = () => {
          const idx = this.waiters.indexOf(waiter);
          if (idx !== -1) {
            this.waiters.splice(idx, 1);
          }
          waiter.cleanup?.();
          reject(
            signal.reason instanceof Error
              ? signal.reason
              : new DOMException("排队等待已被取消", "AbortError")
          );
        };
        signal.addEventListener("abort", onAbort, { once: true });
        waiter.cleanup = () => signal.removeEventListener("abort", onAbort);
      }
      this.waiters.push(waiter);
      onQueued?.(waiterId, this.waiters.length);
    });

    return this.createReleaseHandle();
  }

  private createReleaseHandle(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;

      const next = this.waiters.shift();
      if (next) {
        next.cleanup?.();
        // 保持 active 计数不变，将当前名额无缝移交队头等待者
        next.resolve();
        return;
      }

      if (this.active > 0) {
        this.active -= 1;
      }
    };
  }
}
