import { randomUUID } from "node:crypto";
import { DomainError } from "@agentmesh-dev/core";
import {
  acceptInvitationInputSchema,
  createInvitationInputSchema,
  createOrganizationInputSchema,
  createTokenInputSchema,
  organizationRoleSchema,
  type Uuid,
} from "@agentmesh-dev/protocol";
import { and, asc, desc, eq, gt, inArray, isNull, lt, or } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  audit,
  createSecret,
  createToken,
  createUser,
  hashSecret,
  requireOrganizationRole,
} from "../access.js";
import type { Transaction } from "../database/database.js";
import {
  accessTokens,
  auditLog,
  invitations,
  organizationMembers,
  organizations,
  projectMembers,
  projects,
  users,
} from "../database/schema.js";
import { ServerError } from "../errors.js";
import { idFrom, parse, userOf, type Requests } from "../requests.js";

const strict = { usesSecrets: true } as const;
const roleInput = z.strictObject({ role: organizationRoleSchema });

/** Users, access tokens, organizations and their members. */
export function addOrganizationRoutes(app: FastifyInstance, requests: Requests): void {
  app.get("/auth/me", (request) => ({ user: userOf(request) }));

  app.get("/auth/tokens", async (request) => {
    const { id: userId } = userOf(request);
    const tokens = await requests.read((tx) =>
      tx
        .select({
          id: accessTokens.id,
          name: accessTokens.name,
          createdAt: accessTokens.createdAt,
          expiresAt: accessTokens.expiresAt,
        })
        .from(accessTokens)
        .where(and(eq(accessTokens.userId, userId), isNull(accessTokens.revokedAt)))
        .orderBy(asc(accessTokens.createdAt)),
    );
    return { tokens };
  });

  app.post("/auth/tokens", { config: strict }, async (request, reply) => {
    const { id: userId } = userOf(request);
    const input = parse(createTokenInputSchema, request.body);
    const created = await requests.writeSecret(request, async (tx) => {
      const token = await createToken(tx, userId, input);
      await audit(tx, {
        actorId: userId,
        action: "token.created",
        details: { tokenId: token.id, expiresAt: token.expiresAt },
      });
      return token;
    });
    return reply.status(201).send(created);
  });

  app.delete("/auth/tokens/:id", (request, reply) => {
    const { id: userId } = userOf(request);
    const tokenId = idFrom(request);
    return requests.write(
      request,
      reply,
      () => Promise.resolve(),
      async (_, tx) => {
        const [revoked] = await tx
          .update(accessTokens)
          .set({ revokedAt: new Date().toISOString() })
          .where(
            and(
              eq(accessTokens.id, tokenId),
              eq(accessTokens.userId, userId),
              isNull(accessTokens.revokedAt),
            ),
          )
          .returning({ id: accessTokens.id });
        if (!revoked) throw new DomainError("NOT_FOUND", `Token ${tokenId} was not found`);
        await audit(tx, { actorId: userId, action: "token.revoked", details: { tokenId } });
      },
    );
  });

  app.post(
    "/auth/invitations/accept",
    { config: { ...strict, authentication: "optional" } },
    async (request, reply) => {
      const { code, name } = parse(acceptInvitationInputSchema, request.body);
      if ((request.user === null) !== (name !== undefined)) {
        throw new DomainError(
          "VALIDATION_FAILED",
          "name: Give a name to create a user, or use an access token to join as yourself",
        );
      }
      const result = await requests.writeSecret(request, async (tx) => {
        // The lock makes sure that only one of several simultaneous requests can use the code.
        const [invitation] = await tx
          .select()
          .from(invitations)
          .where(eq(invitations.hash, hashSecret(code)))
          .for("update");
        const now = new Date().toISOString();
        if (invitation?.acceptedBy !== null || invitation.expiresAt <= now) {
          throw new ServerError("INVITATION_INVALID", "This invitation is not valid any more");
        }
        const { id: invitationId, organizationId, role } = invitation;
        const user = request.user ?? (await createUser(tx, name ?? ""));
        const [joined] = await tx
          .insert(organizationMembers)
          .values({ organizationId, userId: user.id, role })
          .onConflictDoNothing()
          .returning({ userId: organizationMembers.userId });
        if (!joined) throw new DomainError("ALREADY_EXISTS", "You already belong to it");
        await tx
          .update(invitations)
          .set({ acceptedBy: user.id })
          .where(eq(invitations.id, invitationId));
        await audit(tx, {
          organizationId,
          actorId: user.id,
          action: "member.joined",
          details: { invitationId, role },
        });
        return {
          user,
          organizationId,
          role,
          ...(request.user === null && {
            accessToken: await createToken(tx, user.id, { name: "first", expiresInDays: 90 }),
          }),
        };
      });
      return reply.status(201).send(result);
    },
  );

  app.post("/organizations", (request, reply) => {
    const { id: userId } = userOf(request);
    const { name } = parse(createOrganizationInputSchema, request.body);
    return requests.write(
      request,
      reply,
      () => Promise.resolve(),
      async (_, tx) => {
        const organization = { id: randomUUID(), name, createdAt: new Date().toISOString() };
        await tx.insert(organizations).values(organization);
        await tx
          .insert(organizationMembers)
          .values({ organizationId: organization.id, userId, role: "owner" });
        await audit(tx, {
          organizationId: organization.id,
          actorId: userId,
          action: "organization.created",
          details: { name },
        });
        return { ...organization, role: "owner" };
      },
      201,
    );
  });

  app.get("/organizations", async (request) => {
    const { id: userId } = userOf(request);
    const found = await requests.read((tx) =>
      tx
        .select({
          id: organizations.id,
          name: organizations.name,
          createdAt: organizations.createdAt,
          role: organizationMembers.role,
        })
        .from(organizations)
        .innerJoin(organizationMembers, eq(organizationMembers.organizationId, organizations.id))
        .where(eq(organizationMembers.userId, userId))
        .orderBy(asc(organizations.name), asc(organizations.id)),
    );
    return { organizations: found };
  });

  app.get("/organizations/:id/members", async (request) => {
    const { id: userId } = userOf(request);
    const organizationId = idFrom(request);
    const members = await requests.read(async (tx) => {
      await requireOrganizationRole(tx, userId, organizationId, "member");
      return tx
        .select({ userId: users.id, name: users.name, role: organizationMembers.role })
        .from(organizationMembers)
        .innerJoin(users, eq(users.id, organizationMembers.userId))
        .where(eq(organizationMembers.organizationId, organizationId))
        .orderBy(asc(users.name), asc(users.id));
    });
    return { members };
  });

  app.post("/organizations/:id/invitations", { config: strict }, async (request, reply) => {
    const { id: userId } = userOf(request);
    const organizationId = idFrom(request);
    const { role, expiresInHours } = parse(createInvitationInputSchema, request.body ?? {});
    const invitation = await requests.writeSecret(request, async (tx) => {
      await lockAsOwner(tx, userId, organizationId);
      const code = createSecret("ami");
      const id = randomUUID();
      const now = Date.now();
      const expiresAt = new Date(now + expiresInHours * 60 * 60_000).toISOString();
      await tx.insert(invitations).values({
        id,
        organizationId,
        role,
        hash: hashSecret(code),
        createdAt: new Date(now).toISOString(),
        expiresAt,
        createdBy: userId,
      });
      await audit(tx, {
        organizationId,
        actorId: userId,
        action: "invitation.created",
        details: { invitationId: id, role, expiresAt },
      });
      return { id, code, role, expiresAt };
    });
    return reply.status(201).send(invitation);
  });

  app.get("/organizations/:id/invitations", async (request) => {
    const { id: userId } = userOf(request);
    const organizationId = idFrom(request);
    const open = await requests.read(async (tx) => {
      await requireOrganizationRole(tx, userId, organizationId, "owner");
      return tx
        .select({
          id: invitations.id,
          role: invitations.role,
          createdBy: invitations.createdBy,
          createdAt: invitations.createdAt,
          expiresAt: invitations.expiresAt,
        })
        .from(invitations)
        .where(and(unused(organizationId), gt(invitations.expiresAt, new Date().toISOString())))
        .orderBy(asc(invitations.createdAt), asc(invitations.id));
    });
    return { invitations: open };
  });

  app.delete("/organizations/:id/invitations/:invitationId", (request, reply) => {
    const { id: actorId } = userOf(request);
    const organizationId = idFrom(request);
    const invitationId = idFrom(request, "invitationId");
    return requests.write(
      request,
      reply,
      (tx) => lockAsOwner(tx, actorId, organizationId),
      async (_, tx) => {
        const [revoked] = await tx
          .delete(invitations)
          .where(and(unused(organizationId), eq(invitations.id, invitationId)))
          .returning({ id: invitations.id });
        if (!revoked) {
          throw new DomainError("NOT_FOUND", `Invitation ${invitationId} was not found`);
        }
        await audit(tx, {
          organizationId,
          actorId,
          action: "invitation.revoked",
          details: { invitationId },
        });
      },
    );
  });

  app.put("/organizations/:id/members/:userId", (request, reply) => {
    const { id: actorId } = userOf(request);
    const organizationId = idFrom(request);
    const userId = idFrom(request, "userId");
    const { role } = parse(roleInput, request.body);
    return requests.write(
      request,
      reply,
      (tx) => lockAsOwner(tx, actorId, organizationId),
      async (_, tx) => {
        const [changed] = await tx
          .update(organizationMembers)
          .set({ role })
          .where(member(organizationId, userId))
          .returning({ userId: organizationMembers.userId });
        if (!changed) throw new DomainError("NOT_FOUND", `Member ${userId} was not found`);
        await assertHasOwner(tx, organizationId);
        if (role !== "owner") await revokeInvitationsBy(tx, { organizationId, userId, actorId });
        await audit(tx, {
          organizationId,
          actorId,
          action: "member.role_changed",
          details: { userId, role },
        });
        return { userId, role };
      },
    );
  });

  app.delete("/organizations/:id/members/:userId", (request, reply) => {
    const { id: actorId } = userOf(request);
    const organizationId = idFrom(request);
    const userId = idFrom(request, "userId");
    return requests.write(
      request,
      reply,
      // Everyone may leave.
      async (tx) => {
        await lock(tx, organizationId);
        const required = actorId === userId ? "member" : "owner";
        await requireOrganizationRole(tx, actorId, organizationId, required);
      },
      async (_, tx) => {
        const [removed] = await tx
          .delete(organizationMembers)
          .where(member(organizationId, userId))
          .returning({ userId: organizationMembers.userId });
        if (!removed) throw new DomainError("NOT_FOUND", `Member ${userId} was not found`);
        await assertHasOwner(tx, organizationId);
        await revokeInvitationsBy(tx, { organizationId, userId, actorId });
        const own = tx
          .select({ id: projects.id })
          .from(projects)
          .where(eq(projects.organizationId, organizationId));
        await tx
          .delete(projectMembers)
          .where(and(eq(projectMembers.userId, userId), inArray(projectMembers.projectId, own)));
        await audit(tx, {
          organizationId,
          actorId,
          action: "member.removed",
          details: { userId },
        });
      },
    );
  });

  app.get("/organizations/:id/audit", async (request) => {
    const { id: userId } = userOf(request);
    const organizationId = idFrom(request);
    const { before, limit } = parse(
      z.object({
        before: z.coerce.number().int().min(1).optional(),
        limit: z.coerce.number().int().min(1).max(200).default(50),
      }),
      request.query,
    );
    const entries = await requests.read(async (tx) => {
      await requireOrganizationRole(tx, userId, organizationId, "owner");
      return tx
        .select()
        .from(auditLog)
        .where(
          and(
            eq(auditLog.organizationId, organizationId),
            before === undefined ? undefined : lt(auditLog.sequence, before),
          ),
        )
        .orderBy(desc(auditLog.sequence))
        .limit(limit);
    });
    return { entries };
  });
}

const member = (organizationId: Uuid, userId: Uuid) =>
  and(
    eq(organizationMembers.organizationId, organizationId),
    eq(organizationMembers.userId, userId),
  );

const unused = (organizationId: Uuid) =>
  and(eq(invitations.organizationId, organizationId), isNull(invitations.acceptedBy));

/** Someone who may not invite people any more must not come back with a code they kept. */
async function revokeInvitationsBy(
  tx: Transaction,
  { organizationId, userId, actorId }: { organizationId: Uuid; userId: Uuid; actorId: Uuid },
): Promise<void> {
  const revoked = await tx
    .delete(invitations)
    .where(
      and(
        unused(organizationId),
        // Without a known creator, it could be theirs.
        or(eq(invitations.createdBy, userId), isNull(invitations.createdBy)),
      ),
    )
    .returning({ id: invitations.id });
  for (const { id: invitationId } of revoked) {
    await audit(tx, {
      organizationId,
      actorId,
      action: "invitation.revoked",
      details: { invitationId },
    });
  }
}

/** Changes to an organization's members run one at a time, so that one owner always remains. */
async function lock(tx: Transaction, organizationId: Uuid): Promise<void> {
  await tx
    .select({ id: organizations.id })
    .from(organizations)
    .where(eq(organizations.id, organizationId))
    .for("no key update");
}

async function lockAsOwner(tx: Transaction, userId: Uuid, organizationId: Uuid): Promise<void> {
  await lock(tx, organizationId);
  await requireOrganizationRole(tx, userId, organizationId, "owner");
}

async function assertHasOwner(tx: Transaction, organizationId: Uuid): Promise<void> {
  const [owner] = await tx
    .select({ userId: organizationMembers.userId })
    .from(organizationMembers)
    .where(
      and(
        eq(organizationMembers.organizationId, organizationId),
        eq(organizationMembers.role, "owner"),
      ),
    )
    .limit(1);
  if (!owner) throw new ServerError("LAST_OWNER", "An organization needs at least one owner");
}
