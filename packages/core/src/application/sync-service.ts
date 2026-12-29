import type { SyncOperation, Uuid } from "@agentmesh-dev/protocol";
import { MAX_SYNC_OPERATIONS } from "@agentmesh-dev/protocol";
import { DomainError } from "../errors.js";
import type { Clock } from "../runtime.js";
import type {
  LocalUnitOfWork,
  QueuedOperation,
  RemoteProject,
  SyncPosition,
  SyncReader,
} from "../sync.js";

/** Keeps requests well below the server's limit. A single operation is always smaller. */
const MAX_PUSH_CHARACTERS = 400_000;
/** Other processes can add operations meanwhile. Whatever is left waits for the next time. */
const MAX_ROUNDS = 10;

export interface SyncServiceDependencies {
  unitOfWork: LocalUnitOfWork;
  clock: Clock;
  projectId: Uuid;
  /** Missing for a project that is not shared. */
  remote: RemoteProject | undefined;
}

export interface SyncStatus {
  /** Missing for a project that is not shared. */
  position?: SyncPosition;
  /** Changes that the server has not confirmed. */
  pending: number;
  /** Why the oldest one could not be sent. */
  lastError?: string;
  /** Changes that the server refused. The local copy no longer contains them. */
  rejected: QueuedOperation[];
}

export interface PushReport {
  acknowledged: number;
  rejected: QueuedOperation[];
}

export interface SyncReport extends PushReport {
  /** Events received that did not come from this copy. */
  received: number;
  /** False if local changes kept arriving. Everything is safe, but another run is needed. */
  upToDate: boolean;
}

/**
 * Sends local changes of a shared project to its server and follows what others do. The server
 * decides: the local copy takes over its state, but only once nothing is waiting to be sent, and
 * changes that it refuses are kept in the outbox for people to see.
 *
 * Several processes may do this at once.
 */
export class SyncService {
  readonly #dependencies: SyncServiceDependencies;

  constructor(dependencies: SyncServiceDependencies) {
    this.#dependencies = dependencies;
  }

  status(): Promise<SyncStatus> {
    const { unitOfWork, projectId } = this.#dependencies;
    return unitOfWork.read(async ({ sync }) => {
      const position = await sync.getPosition(projectId);
      const [oldest] = await sync.listPending(1);
      return {
        ...(position && { position }),
        pending: await sync.countPending(),
        ...(oldest?.lastError !== undefined && { lastError: oldest.lastError }),
        rejected: await sync.listRejected(),
      };
    });
  }

  /** Sends, then receives. */
  async run(signal?: AbortSignal): Promise<SyncReport> {
    const report: SyncReport = { acknowledged: 0, rejected: [], received: 0, upToDate: false };
    for (let round = 0; round < MAX_ROUNDS && !report.upToDate; round += 1) {
      const pushed = await this.push(signal);
      report.acknowledged += pushed.acknowledged;
      report.rejected.push(...pushed.rejected);
      const { received, upToDate } = await this.#pull(signal);
      report.received += received;
      report.upToDate = upToDate;
    }
    return report;
  }

  /** Sends pending changes in order. If the server cannot be reached, they stay pending. */
  async push(signal?: AbortSignal): Promise<PushReport> {
    const { unitOfWork, projectId } = this.#dependencies;
    const remote = this.#remote();
    const report: PushReport = { acknowledged: 0, rejected: [] };
    for (;;) {
      const batch = await unitOfWork.read(async ({ sync }) =>
        firstBatch(await sync.listPending(MAX_SYNC_OPERATIONS)),
      );
      if (batch.length === 0) return report;

      let results;
      try {
        results = await remote.push(
          batch.map(({ key, event }): SyncOperation => ({ key, event })),
          signal,
        );
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        const keys = batch.map(({ key }) => key);
        await unitOfWork.write(({ sync }) => sync.recordFailure(keys, reason));
        throw error;
      }

      const byKey = new Map(results.map((result) => [result.key, result]));
      await unitOfWork.write(async ({ sync }) => {
        for (const operation of batch) {
          const result = byKey.get(operation.key);
          if (!result) throw new Error("The server did not answer every operation");
          if (result.status === "acknowledged") {
            await sync.acknowledge(operation.key);
            report.acknowledged += 1;
            continue;
          }
          const lastError = `${result.code}: ${result.message}`;
          await sync.reject(operation.key, lastError);
          report.rejected.push({ ...operation, lastError });
          const position = await requirePosition(sync, projectId);
          await sync.savePosition({ ...position, needsCompleteState: true });
        }
      });
    }
  }

  /** Receives changes. Fails while local changes are pending, because it would undo them. */
  async pull(signal?: AbortSignal): Promise<{ received: number }> {
    const { received, upToDate } = await this.#pull(signal);
    if (!upToDate) {
      throw new DomainError("CHANGES_PENDING", "Send the local changes first, with a full sync");
    }
    return { received };
  }

  /** Stops reporting rejected changes. Returns how many. */
  dismissRejected(): Promise<number> {
    const { unitOfWork, clock } = this.#dependencies;
    return unitOfWork.write(async ({ sync }) => {
      const rejected = await sync.listRejected();
      for (const { key } of rejected) await sync.dismiss(key, clock.now());
      return rejected.length;
    });
  }

  async #pull(signal?: AbortSignal): Promise<{ received: number; upToDate: boolean }> {
    const { unitOfWork, clock, projectId } = this.#dependencies;
    const remote = this.#remote();
    let received = 0;
    for (;;) {
      const before = await unitOfWork.read(async ({ sync }) => ({
        ...(await requirePosition(sync, projectId)),
        queued: await sync.lastQueued(),
        pending: await sync.countPending(),
      }));
      if (before.pending > 0) return { received, upToDate: false };

      const page = await remote.pull(
        { cursor: before.cursor, complete: before.needsCompleteState },
        signal,
      );
      const applied = await unitOfWork.write(async ({ sync, events }) => {
        const position = await requirePosition(sync, projectId);
        // Someone changed the local copy after the request, so the answer may be out of date.
        if (position.cursor !== before.cursor || (await sync.lastQueued()) !== before.queued) {
          return false;
        }
        for (const { event } of page.events) {
          const { id, correlationId } = event;
          if (await sync.hasEvent(id)) continue;
          // The server refers to the local event if the change came from here. Others choose their
          // own references, so only events that were really sent count.
          if (correlationId !== undefined && (await sync.hasQueued(correlationId))) continue;
          await events.append(event);
          received += 1;
        }
        const { lastSyncedAt, ...rest } = position;
        if (page.state) {
          await sync.applyState(projectId, page.state);
          await sync.savePosition({
            ...rest,
            cursor: page.cursor,
            needsCompleteState: rest.needsCompleteState && !page.state.complete,
            lastSyncedAt: clock.now(),
          });
        } else {
          await sync.savePosition({
            ...rest,
            cursor: page.cursor,
            needsCompleteState: true,
            ...(lastSyncedAt !== undefined && { lastSyncedAt }),
          });
        }
        return true;
      });
      if (!applied) return { received, upToDate: false };
      if (!page.hasMore) return { received, upToDate: true };
    }
  }

  #remote(): RemoteProject {
    const { remote } = this.#dependencies;
    if (!remote) throw new DomainError("NOT_SHARED", "This project is not connected to a server");
    return remote;
  }
}

async function requirePosition(sync: SyncReader, projectId: Uuid): Promise<SyncPosition> {
  const position = await sync.getPosition(projectId);
  if (!position) throw new DomainError("NOT_SHARED", "This project is not connected to a server");
  return position;
}

function firstBatch(pending: QueuedOperation[]): QueuedOperation[] {
  let size = 0;
  const end = pending.findIndex(({ event }, index) => {
    size += JSON.stringify(event).length;
    return index > 0 && size > MAX_PUSH_CHARACTERS;
  });
  return end === -1 ? pending : pending.slice(0, end);
}
