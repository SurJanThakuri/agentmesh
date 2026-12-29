import type {
  Agent,
  AgentMeshEvent,
  Assignment,
  Conflict,
  ConflictStatus,
  FileOwnership,
  Integration,
  Project,
  Task,
  TaskDependency,
  TaskStatus,
  UtcTimestamp,
  Uuid,
  Workspace,
} from "@agentmesh-dev/protocol";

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
  /** The tasks that `taskId` depends on directly. */
  listPrerequisites(taskId: Uuid): Promise<Task[]>;
}

export interface AssignmentReader {
  getActive(taskId: Uuid): Promise<Assignment | undefined>;
  /** Oldest claim first. */
  listActive(projectId: Uuid): Promise<Assignment[]>;
}

export interface TaskDependencyReader {
  list(projectId: Uuid): Promise<TaskDependency[]>;
}

export interface WorkspaceReader {
  get(id: Uuid): Promise<Workspace | undefined>;
  /** Ordered by name. */
  list(projectId: Uuid): Promise<Workspace[]>;
}

export interface OwnershipReader {
  get(id: Uuid): Promise<FileOwnership | undefined>;
  /** Oldest first. */
  list(projectId: Uuid): Promise<FileOwnership[]>;
}

export interface ConflictReader {
  get(id: Uuid): Promise<Conflict | undefined>;
  /** Newest first. */
  list(projectId: Uuid, filter?: { status?: ConflictStatus }): Promise<Conflict[]>;
  /** Open and ignored conflicts. At most one exists for each key. */
  listUnresolved(projectId: Uuid): Promise<Conflict[]>;
}

export interface IntegrationReader {
  get(id: Uuid): Promise<Integration | undefined>;
  /** Newest first. */
  list(projectId: Uuid): Promise<Integration[]>;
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
export interface TaskRepository extends TaskReader, Inserter<Task>, Updater<Task> {
  /** Also deletes the task's own dependencies, assignment history and file ownership. */
  delete(id: Uuid): Promise<void>;
}
/** Inserting a second active assignment for a task fails with `ALREADY_EXISTS`. */
export interface AssignmentRepository
  extends AssignmentReader, Inserter<Assignment>, Updater<Assignment> {}
export interface TaskDependencyRepository extends TaskDependencyReader, Inserter<TaskDependency> {
  delete(id: Uuid): Promise<void>;
}

export interface WorkspaceRepository
  extends WorkspaceReader, Inserter<Workspace>, Updater<Workspace> {
  delete(id: Uuid): Promise<void>;
}

export interface OwnershipRepository extends OwnershipReader, Inserter<FileOwnership> {
  delete(id: Uuid): Promise<void>;
}
export interface ConflictRepository extends ConflictReader, Inserter<Conflict>, Updater<Conflict> {}

export interface IntegrationRepository
  extends IntegrationReader, Inserter<Integration>, Updater<Integration> {}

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
  assignments: AssignmentReader;
  dependencies: TaskDependencyReader;
  workspaces: WorkspaceReader;
  ownerships: OwnershipReader;
  conflicts: ConflictReader;
  integrations: IntegrationReader;
  events: EventReader;
  outbox: OutboxReader;
}

export interface Repositories extends ReadRepositories {
  projects: ProjectRepository;
  agents: AgentRepository;
  tasks: TaskRepository;
  assignments: AssignmentRepository;
  dependencies: TaskDependencyRepository;
  workspaces: WorkspaceRepository;
  ownerships: OwnershipRepository;
  conflicts: ConflictRepository;
  integrations: IntegrationRepository;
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
