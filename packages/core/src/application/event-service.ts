import type { Uuid } from "@agentmesh-dev/protocol";
import { DomainError } from "../errors.js";
import type { RecordedEvent, UnitOfWork } from "../repositories.js";

const MAX_LIMIT = 1_000;

/** Reads the project's history. Services write it; nothing else can. */
export class EventService {
  readonly #unitOfWork: UnitOfWork;

  constructor({ unitOfWork }: { unitOfWork: UnitOfWork }) {
    this.#unitOfWork = unitOfWork;
  }

  /**
   * Events after a sequence number, oldest first. For the next page, pass the sequence number of
   * the last event received.
   */
  async list(
    projectId: Uuid,
    { after = 0, limit = 100 }: { after?: number; limit?: number } = {},
  ): Promise<RecordedEvent[]> {
    if (!Number.isInteger(after) || after < 0) {
      throw new DomainError("VALIDATION_FAILED", "after: Must be zero or a positive integer");
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
      throw new DomainError("VALIDATION_FAILED", `limit: Must be from 1 to ${String(MAX_LIMIT)}`);
    }
    return this.#unitOfWork.read(({ events }) => events.readAfter(projectId, after, limit));
  }
}
