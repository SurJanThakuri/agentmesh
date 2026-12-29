import { z } from "zod";
import { uuidSchema, utcTimestampSchema } from "./primitives.js";

const nameSchema = z.string().trim().min(1).max(200);

/** An owner manages members and can do everything in every project of the organization. */
export const organizationRoleSchema = z.enum(["owner", "member"]);
export type OrganizationRole = z.infer<typeof organizationRoleSchema>;

/** Each role includes the ones after it. */
export const projectRoleSchema = z.enum(["maintainer", "contributor", "viewer"]);
export type ProjectRole = z.infer<typeof projectRoleSchema>;

export const createTokenInputSchema = z.strictObject({
  name: nameSchema,
  expiresInDays: z.int().min(1).max(366).default(90),
});

export const createOrganizationInputSchema = z.strictObject({ name: nameSchema });

export const createInvitationInputSchema = z.strictObject({
  role: organizationRoleSchema.default("member"),
  expiresInHours: z
    .int()
    .min(1)
    .max(30 * 24)
    .default(72),
});

export const acceptInvitationInputSchema = z.strictObject({
  code: z.string().min(1).max(200),
  /** The new user's name. Left out by someone who already has a token. */
  name: nameSchema.optional(),
});

export const createSharedProjectInputSchema = z.strictObject({
  organizationId: uuidSchema,
  name: nameSchema,
  defaultBranch: nameSchema,
});

/** A project as the server knows it. Paths exist only on each member's machine. */
export const sharedProjectSchema = z.strictObject({
  id: uuidSchema,
  organizationId: uuidSchema,
  name: nameSchema,
  defaultBranch: nameSchema,
  /** What the caller may do. */
  role: projectRoleSchema,
  revision: z.int().positive(),
  createdAt: utcTimestampSchema,
  updatedAt: utcTimestampSchema,
});
export type SharedProject = z.infer<typeof sharedProjectSchema>;
