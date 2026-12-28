import type {
  Agent,
  AgentMeshEvent,
  Project,
  Task,
  TaskDependency,
  TaskStatus,
  UtcTimestamp,
  Uuid,
} from "@agentmesh/protocol";

export interface ProjectReader {
  get(id: Uuid): Promise<Project | undefined>;
  list(): Promise<Project[]>;
}

export interface AgentReader {
  get(id: Uuid): Promise<Agent | undefined>;
  /** Ordered by name. */
  list(projectId: Uuid): Promise<Agent[]>;
}

export interface TaskReader {
  get(id: Uuid): Promise<Task | undefined>;
  /** Most urgent first, then oldest first. */
  list(projectId: Uuid, filter?: { status?: TaskStatus }): Promise<Task[]>;
}

export interface TaskDependencyReader {
  list(projectId: Uuid): Promise<TaskDependency[]>;
}

/** Inserting a duplicate fails with `ALREADY_EXISTS`. */
interface Inserter<T> {
  insert(entity: T): Promise<void>;
}

interface Updater<T> {
  /**
   * Saves an entity whose `revision` was raised by one from the loaded value.
   * Fails with `REVISION_CONFLICT` if the stored revision is not the one before it.
   */
  update(entity: T): Promise<void>;
}

export interface ProjectRepository extends ProjectReader, Inserter<Project>, Updater<Project> {}
export interface AgentRepository extends AgentReader, Inserter<Agent>, Updater<Agent> {}
export interface TaskRepository extends TaskReader, Inserter<Task>, Updater<Task> {}
export interface TaskDependencyRepository extends TaskDependencyReader, Inserter<TaskDependency> {
  delete(id: Uuid): Promise<void>;
}

export interface RecordedEvent {
  /** Position in the local log. This, not a timestamp, defines the order of events. */
  sequence: number;
  event: AgentMeshEvent;
}

export interface EventReader {
  /** Events after `sequence`, oldest first. Start from 0. */
  readAfter(projectId: Uuid, sequence: number, limit: number): Promise<RecordedEvent[]>;
}

export interface EventLog extends EventReader {
  append(event: AgentMeshEvent): Promise<void>;
}

export interface OutboxItem {
  id: Uuid;
  eventId: Uuid;
  idempotencyKey: Uuid;
  createdAt: UtcTimestamp;
}

export interface OutboxReader {
  /** Unsent items in the order they were enqueued. */
  listPending(limit: number): Promise<OutboxItem[]>;
}

export interface Outbox extends OutboxReader {
  enqueue(item: OutboxItem): Promise<void>;
}

export interface ReadRepositories {
  projects: ProjectReader;
  agents: AgentReader;
  tasks: TaskReader;
  dependencies: TaskDependencyReader;
  events: EventReader;
  outbox: OutboxReader;
}

export interface Repositories extends ReadRepositories {
  projects: ProjectRepository;
  agents: AgentRepository;
  tasks: TaskRepository;
  dependencies: TaskDependencyRepository;
  events: EventLog;
  outbox: Outbox;
}

/**
 * Runs work in one transaction. The repositories are valid only until `work` settles.
 *
 * Other work waits for the transaction, so `work` must not perform Git, network or filesystem
 * operations, and must not start another unit of work.
 */
export interface UnitOfWork {
  /** Reads from one consistent snapshot. */
  read<T>(work: (repositories: ReadRepositories) => Promise<T>): Promise<T>;
  /** Commits everything if `work` resolves, and nothing if it rejects. */
  write<T>(work: (repositories: Repositories) => Promise<T>): Promise<T>;
}
