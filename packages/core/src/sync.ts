import type {
  AgentMeshEvent,
  SyncOperation,
  SyncPage,
  SyncResult,
  SyncState,
  UtcTimestamp,
  Uuid,
} from "@agentmesh-dev/protocol";
import type { ReadRepositories, Repositories, UnitOfWork } from "./repositories.js";

/** Reaches the shared project on its server. IDs of the project itself are the local ones. */
export interface RemoteProject {
  /** Repeating an operation with the same key has no further effect. */
  push(operations: SyncOperation[], signal?: AbortSignal): Promise<SyncResult[]>;
  /** The state on the last page describes everything if `complete`, or else what has changed. */
  pull(request: { cursor: number; complete: boolean }, signal?: AbortSignal): Promise<SyncPage>;
}

/** How far the local copy of a shared project has followed the server. */
export interface SyncPosition {
  projectId: Uuid;
  serverUrl: string;
  /** Issued by the server. */
  cursor: number;
  /** The local copy may differ from the server in ways that the next events do not describe. */
  needsCompleteState: boolean;
  lastSyncedAt?: UtcTimestamp;
}

export interface QueuedOperation {
  key: Uuid;
  event: AgentMeshEvent;
  /** How often sending it has failed. */
  attempts: number;
  /** Why the last attempt failed, or why the server rejected it. */
  lastError?: string;
}

export interface SyncReader {
  getPosition(projectId: Uuid): Promise<SyncPosition | undefined>;
  /** Not answered by the server yet, in the order they were made. */
  listPending(limit: number): Promise<QueuedOperation[]>;
  countPending(): Promise<number>;
  /** Rejected by the server and not dismissed. */
  listRejected(): Promise<QueuedOperation[]>;
  /** Rises with every operation that is queued. */
  lastQueued(): Promise<number>;
  hasEvent(id: string): Promise<boolean>;
  /** Whether an event was made here and queued for the server. */
  hasQueued(eventId: string): Promise<boolean>;
}

export interface SyncStore extends SyncReader {
  savePosition(position: SyncPosition): Promise<void>;
  acknowledge(key: Uuid): Promise<void>;
  reject(key: Uuid, reason: string): Promise<void>;
  recordFailure(keys: readonly Uuid[], reason: string): Promise<void>;
  /** Hides a rejected operation. It stays in the database. */
  dismiss(key: Uuid, now: UtcTimestamp): Promise<void>;
  /**
   * Makes the local copy equal to what the server has. Workspaces and other local data are kept:
   * a deleted task that still has a workspace becomes `cancelled` instead.
   */
  applyState(projectId: Uuid, state: SyncState): Promise<void>;
}

/** Local storage, which can also follow a server. */
export interface LocalUnitOfWork extends UnitOfWork {
  read<T>(work: (repositories: ReadRepositories & { sync: SyncReader }) => Promise<T>): Promise<T>;
  write<T>(work: (repositories: Repositories & { sync: SyncStore }) => Promise<T>): Promise<T>;
}
