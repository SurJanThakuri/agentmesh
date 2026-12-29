import { createHash, randomBytes, randomUUID } from "node:crypto";
import { DomainError } from "@agentmesh-dev/core";
import type { OrganizationRole, ProjectRole, SharedProject, Uuid } from "@agentmesh-dev/protocol";
import { and, eq, gt, isNull, type InferSelectModel } from "drizzle-orm";
import type { Transaction } from "./database/database.js";
import {
  accessTokens,
  auditLog,
  organizationMembers,
  projectMembers,
  projects,
  users,
} from "./database/schema.js";
import { ServerError } from "./errors.js";

export interface User {
  id: Uuid;
  name: string;
}

/** Prefixes make leaked secrets easy to recognize. */
export const createSecret = (kind: "amt" | "ami"): string =>
  `${kind}_${randomBytes(32).toString("base64url")}`;

/** Secrets have 256 random bits, so they need no slow hash or salt. */
export const hashSecret = (secret: string): string =>
  createHash("sha256").update(secret).digest("hex");

export async function createUser(tx: Transaction, name: string): Promise<User> {
  const user = { id: randomUUID(), name };
  await tx.insert(users).values({ ...user, createdAt: new Date().toISOString() });
  return user;
}

/** Returns the token, which cannot be shown again. */
export async function createToken(
  tx: Transaction,
  userId: Uuid,
  { name, expiresInDays }: { name: string; expiresInDays: number },
): Promise<{ id: Uuid; token: string; name: string; expiresAt: string }> {
  const token = createSecret("amt");
  const id = randomUUID();
  const now = Date.now();
  const expiresAt = new Date(now + expiresInDays * 24 * 60 * 60_000).toISOString();
  await tx.insert(accessTokens).values({
    id,
    userId,
    name,
    hash: hashSecret(token),
    createdAt: new Date(now).toISOString(),
    expiresAt,
  });
  return { id, token, name, expiresAt };
}

export async function findUserByToken(tx: Transaction, token: string): Promise<User | undefined> {
  const [user] = await tx
    .select({ id: users.id, name: users.name })
    .from(accessTokens)
    .innerJoin(users, eq(users.id, accessTokens.userId))
    .where(
      and(
        eq(accessTokens.hash, hashSecret(token)),
        isNull(accessTokens.revokedAt),
        gt(accessTokens.expiresAt, new Date().toISOString()),
      ),
    );
  return user;
}

/** Fails as if the organization did not exist when the user does not belong to it. */
export async function requireOrganizationRole(
  tx: Transaction,
  userId: Uuid,
  organizationId: Uuid,
  required: OrganizationRole,
): Promise<OrganizationRole> {
  const [member] = await tx
    .select({ role: organizationMembers.role })
    .from(organizationMembers)
    .where(
      and(
        eq(organizationMembers.organizationId, organizationId),
        eq(organizationMembers.userId, userId),
      ),
    );
  if (!member) throw new DomainError("NOT_FOUND", `Organization ${organizationId} was not found`);
  if (required === "owner" && member.role !== "owner") {
    throw new ServerError("FORBIDDEN", "Only an owner of the organization can do this");
  }
  return member.role;
}

const RANK: Record<ProjectRole, number> = { viewer: 0, contributor: 1, maintainer: 2 };
export const includesRole = (role: ProjectRole, required: ProjectRole): boolean =>
  RANK[role] >= RANK[required];

/** Projects a user can see. Owners of the organization are maintainers of all its projects. */
export async function listProjects(
  tx: Transaction,
  userId: Uuid,
  projectId?: Uuid,
): Promise<SharedProject[]> {
  const rows = await tx
    .select({
      project: projects,
      organizationRole: organizationMembers.role,
      projectRole: projectMembers.role,
    })
    .from(projects)
    .innerJoin(
      organizationMembers,
      and(
        eq(organizationMembers.organizationId, projects.organizationId),
        eq(organizationMembers.userId, userId),
      ),
    )
    .leftJoin(
      projectMembers,
      and(eq(projectMembers.projectId, projects.id), eq(projectMembers.userId, userId)),
    )
    .where(projectId === undefined ? undefined : eq(projects.id, projectId))
    .orderBy(projects.name, projects.id);
  return rows.flatMap(({ project, organizationRole, projectRole }) => {
    const role = organizationRole === "owner" ? "maintainer" : projectRole;
    return role === null ? [] : [{ ...project, role }];
  });
}

type AuditEntry = InferSelectModel<typeof auditLog>;

/** Records a change to access. Details must never contain a token or an invitation code. */
export async function audit(
  tx: Transaction,
  entry: { action: string; details: Record<string, unknown> } & Partial<
    Pick<AuditEntry, "organizationId" | "actorId">
  >,
): Promise<void> {
  await tx.insert(auditLog).values({ ...entry, recordedAt: new Date().toISOString() });
}
