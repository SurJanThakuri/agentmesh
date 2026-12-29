import type { QueuedOperation, SyncService } from "@agentmesh-dev/core";
import { retryDelay } from "./connection.js";

export interface SyncWorkerOptions {
  sync: SyncService;
  intervalMs: number;
  /** Called when synchronizing starts to fail, but not for every retry. */
  onError: (error: Error) => void;
  onRejected: (operations: QueuedOperation[]) => void;
  /** The first delay after a failure. It doubles up to five minutes. */
  retryBaseMs?: number;
}

export interface SyncWorker {
  /** Synchronizes soon, for example after a change. Does nothing while the server is failing. */
  wake(): void;
  /** Stops after interrupting a request that is running. Unsent changes stay in the outbox. */
  stop(): Promise<void>;
}

/** Synchronizes now and then regularly, until stopped. */
export function startSyncWorker(options: SyncWorkerOptions): SyncWorker {
  const { sync, intervalMs, onError, onRejected, retryBaseMs = 1_000 } = options;
  const controller = new AbortController();
  const { signal } = controller;
  let failures = 0;
  let requests = 0;
  let endPause: (() => void) | undefined;

  const pause = (delayMs: number) =>
    new Promise<void>((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      const timer = setTimeout(resolve, delayMs);
      endPause = () => {
        clearTimeout(timer);
        resolve();
      };
    });

  /** A function, because the answer changes while something is awaited. */
  const isStopped = () => signal.aborted;
  const run = async () => {
    while (!isStopped()) {
      const answered = requests;
      try {
        const { rejected } = await sync.run(signal);
        failures = 0;
        if (rejected.length > 0) onRejected(rejected);
      } catch (error) {
        if (isStopped()) return;
        failures += 1;
        if (failures === 1) {
          onError(error instanceof Error ? error : new Error(String(error)));
        }
      }
      if (failures > 0) {
        await pause(retryDelay(failures, { baseMs: retryBaseMs, maxMs: 5 * 60_000 }));
      } else if (requests === answered) {
        await pause(intervalMs);
      }
    }
  };
  signal.addEventListener("abort", () => endPause?.());
  const finished = run();
  return {
    wake: () => {
      if (failures > 0) return;
      requests += 1;
      endPause?.();
    },
    stop: () => {
      controller.abort();
      return finished;
    },
  };
}
