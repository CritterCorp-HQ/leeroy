/**
 * Database schema. Conventions (see docs/platform.md#conventions):
 * - Everything a user can see belongs to exactly one workspace.
 * - Platform tables (users, auth, workspaces, invitations) come first, domain tables after them.
 */
import type { Attribute, AttributeRule, ViewDisplay, WorkItemFilter } from "@leeroy/core";
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  customType,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const id = () => uuid().primaryKey().default(sql`gen_random_uuid()`);
const createdAt = () => timestamp({ withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp({ withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

// --- Users & sharing ---------------------------------------------------------

/** `owner` administers the whole installation (system page, updates); there is exactly one. */
export const instanceRole = pgEnum("instance_role", ["owner", "member"]);

/**
 * Matches better-auth's core `user` model (ADR 0007) plus `instanceRole`. The first
 * account created on a fresh installation becomes the instance owner; the partial
 * unique index makes "exactly one owner" race-safe at the database level.
 */
export const users = pgTable(
  "users",
  {
    id: text().primaryKey(),
    name: text().notNull(),
    email: text().notNull().unique(),
    emailVerified: boolean().notNull().default(false),
    image: text(),
    instanceRole: instanceRole().notNull().default("member"),
    /** better-auth's two-factor plugin (ADR 0021): true once a TOTP secret was verified. */
    twoFactorEnabled: boolean().notNull().default(false),
    /**
     * Set when the instance owner disabled the account (ADR 0024): no sign-in, no valid session.
     * Reversible; the data stays. `null` = active.
     */
    disabledAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("users_one_instance_owner")
      .on(t.instanceRole)
      .where(sql`${t.instanceRole} = 'owner'`),
  ],
);

// better-auth's session, account (login methods, incl. the password hash) and verification tables.
const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

export const userAvatars = pgTable("user_avatars", {
  userId: text()
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  contentType: text().notNull(),
  bytes: bytea().notNull(),
  updatedAt: updatedAt(),
});

export const sessions = pgTable(
  "sessions",
  {
    id: text().primaryKey(),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    token: text().notNull().unique(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    ipAddress: text(),
    userAgent: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index().on(t.userId)],
);

/** Login methods of a user (better-auth calls this "account"; ours are money accounts). */
export const authAccounts = pgTable(
  "auth_accounts",
  {
    id: text().primaryKey(),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The user's id at the provider; for email + password this is the user id itself. */
    accountId: text().notNull(),
    /** `credential` for email + password, later the OIDC provider's id. */
    providerId: text().notNull(),
    accessToken: text(),
    refreshToken: text(),
    idToken: text(),
    accessTokenExpiresAt: timestamp({ withTimezone: true }),
    refreshTokenExpiresAt: timestamp({ withTimezone: true }),
    scope: text(),
    /** scrypt hash, never the password. */
    password: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index().on(t.userId)],
);

export const verifications = pgTable(
  "verifications",
  {
    id: text().primaryKey(),
    identifier: text().notNull(),
    value: text().notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index().on(t.identifier)],
);

/**
 * TOTP secret and backup codes of a user (better-auth `twoFactor` plugin, ADR 0021). Both are
 * stored encrypted with `APP_SECRET`. A row with `verified = false` is a setup in progress; sign-in
 * only asks for the second factor once the user's `two_factor_enabled` is true.
 */
export const twoFactors = pgTable(
  "two_factors",
  {
    id: text().primaryKey(),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    secret: text().notNull(),
    backupCodes: text().notNull(),
    verified: boolean().notNull().default(true),
    failedVerificationCount: integer().notNull().default(0),
    lockedUntil: timestamp({ withTimezone: true }),
  },
  (t) => [index().on(t.userId)],
);

/**
 * Wrong-password counter per account (ADR 0023), keyed by the lower-cased sign-in email — also
 * for emails without an account, so unknown and known emails behave the same. Not a foreign key
 * for that reason. Rows are removed on a successful sign-in.
 */
export const signInAttempts = pgTable("sign_in_attempts", {
  email: text().primaryKey(),
  failures: integer().notNull().default(0),
  lockedUntil: timestamp({ withTimezone: true }),
  updatedAt: updatedAt(),
});

export const workspaces = pgTable("workspaces", {
  id: id(),
  name: text().notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const memberRole = pgEnum("member_role", ["owner", "editor", "viewer"]);

export const workspaceMembers = pgTable(
  "workspace_members",
  {
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: memberRole().notNull().default("editor"),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId] })],
);

/** One-time link that lets a person join a workspace (and sign up, once the instance is closed). */
export const invitations = pgTable(
  "invitations",
  {
    id: id(),
    workspaceId: uuid()
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    role: memberRole().notNull(),
    /** If set, only this address (case-insensitive) can accept. */
    email: text(),
    /** SHA-256 of the token in the link; the token itself is never stored. */
    tokenHash: text().notNull().unique(),
    createdBy: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    acceptedAt: timestamp({ withTimezone: true }),
    acceptedBy: text().references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.workspaceId)],
);

// --- Domain ------------------------------------------------------------------
//
// The app's own tables go here; each one belongs to a workspace (`workspaceId`, cascade).
//
// Names are unique per workspace case-insensitively: the unique indexes are on `lower(name)`, and
// the routes store names trimmed with whitespace collapsed (`normalizeName` in `@leeroy/core`).

const workspaceId = () =>
  uuid()
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" });

/** What work is about (ADR 0102, docs/domain/structure.md). Plane: project. */
export const areas = pgTable(
  "areas",
  {
    id: id(),
    workspaceId: workspaceId(),
    name: text().notNull(),
    /** Prefix of work item identifiers (`HL-42`): 2–5 uppercase letters or digits. */
    key: text().notNull(),
    description: text().notNull().default(""),
    emoji: text(),
    /** One of the Mantine color names in `COLOR_NAMES`; null = gray. */
    color: text(),
    /** The type quick create uses; always one of the area's allowed types (`areaTypes`). */
    defaultTypeId: uuid().references((): AnyPgColumn => workItemTypes.id),
    /** Set while the area is archived (read-only, out of the navigation). */
    archivedAt: timestamp({ withTimezone: true }),
    /** Last number given to a work item of this area; only ever goes up, so numbers aren't reused. */
    workItemCounter: integer().notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("areas_workspace_name").on(t.workspaceId, sql`lower(${t.name})`),
    uniqueIndex("areas_workspace_key").on(t.workspaceId, t.key),
  ],
);

/** A lasting part of one area (Backup, Monitoring, …). Plane: module. */
export const subAreas = pgTable(
  "sub_areas",
  {
    id: id(),
    workspaceId: workspaceId(),
    areaId: uuid()
      .notNull()
      .references(() => areas.id, { onDelete: "cascade" }),
    name: text().notNull(),
    description: text().notNull().default(""),
    archivedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("sub_areas_area_name").on(t.areaId, sql`lower(${t.name})`)],
);

/** One member's own position of an area in the navigation. Members without rows see creation order. */
export const areaOrders = pgTable(
  "area_orders",
  {
    workspaceId: workspaceId(),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    areaId: uuid()
      .notNull()
      .references(() => areas.id, { onDelete: "cascade" }),
    position: integer().notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.areaId] }), index().on(t.workspaceId)],
);

/** How one member's page of one project shows its work items. Members without a row see the default. */
export const projectDisplays = pgTable(
  "project_displays",
  {
    workspaceId: workspaceId(),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    projectId: uuid()
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    display: jsonb().$type<ViewDisplay>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.projectId] }), index().on(t.workspaceId)],
);

/** One member's own position of a sub-area within its area. */
export const subAreaOrders = pgTable(
  "sub_area_orders",
  {
    workspaceId: workspaceId(),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    subAreaId: uuid()
      .notNull()
      .references(() => subAreas.id, { onDelete: "cascade" }),
    position: integer().notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.subAreaId] }), index().on(t.workspaceId)],
);

// --- Projects across areas (ADR 0102, docs/domain/structure.md) ----------------------------------

export const projectStatus = pgEnum("project_status", [
  "backlog",
  "planned",
  "in_progress",
  "paused",
  "completed",
  "cancelled",
]);

/** A goal that groups work items of several areas; owns no work items. Plane: module. */
export const projects = pgTable(
  "projects",
  {
    id: id(),
    workspaceId: workspaceId(),
    name: text().notNull(),
    description: text().notNull().default(""),
    emoji: text(),
    /** One of the Mantine color names in `COLOR_NAMES`; null = gray. */
    color: text(),
    status: projectStatus().notNull().default("backlog"),
    startDate: date({ mode: "string" }),
    targetDate: date({ mode: "string" }),
    /** Set while the project is archived; its name stays reserved. */
    archivedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("projects_workspace_name").on(t.workspaceId, sql`lower(${t.name})`)],
);

/**
 * A goal inside one area or sub-area that groups work items (ADR 0113); `subAreaId` null = the
 * whole area. Area and sub-area are fixed; deleting the sub-area makes it an area milestone.
 */
export const milestones = pgTable(
  "milestones",
  {
    id: id(),
    workspaceId: workspaceId(),
    areaId: uuid()
      .notNull()
      .references(() => areas.id, { onDelete: "cascade" }),
    subAreaId: uuid().references(() => subAreas.id, { onDelete: "set null" }),
    name: text().notNull(),
    description: text().notNull().default(""),
    status: projectStatus().notNull().default("backlog"),
    startDate: date({ mode: "string" }),
    targetDate: date({ mode: "string" }),
    /** Set while the milestone is archived; its name stays reserved. */
    archivedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    // Unique within the whole area, sub-area and archived milestones included.
    uniqueIndex("milestones_area_name").on(t.areaId, sql`lower(${t.name})`),
    index().on(t.workspaceId),
    index().on(t.subAreaId),
  ],
);

// --- Work items (ADR 0102, docs/domain/work-items.md) ------------------------------------------

export const statusGroup = pgEnum("status_group", [
  "backlog",
  "unstarted",
  "started",
  "completed",
  "cancelled",
]);
export const priority = pgEnum("priority", ["urgent", "high", "medium", "low", "none"]);

/** Steps of a weight scale (S/M/L, Fibonacci, …) are in `weightSteps`. */
export const weightScales = pgTable(
  "weight_scales",
  {
    id: id(),
    workspaceId: workspaceId(),
    name: text().notNull(),
    /** Shown after numbers (`h`, `SP`); empty = none. */
    unit: text().notNull().default(""),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("weight_scales_workspace_name").on(t.workspaceId, sql`lower(${t.name})`)],
);

export const weightSteps = pgTable(
  "weight_steps",
  {
    id: id(),
    workspaceId: workspaceId(),
    scaleId: uuid()
      .notNull()
      .references(() => weightScales.id, { onDelete: "cascade" }),
    label: text().notNull(),
    /** For sums: every step of a scale has one or none does; up to two decimals. */
    value: numeric({ precision: 10, scale: 2, mode: "number" }),
    position: integer().notNull(),
  },
  (t) => [
    index().on(t.scaleId),
    uniqueIndex("weight_steps_scale_label").on(t.scaleId, sql`lower(${t.label})`),
  ],
);

export const workItemTypes = pgTable(
  "work_item_types",
  {
    id: id(),
    workspaceId: workspaceId(),
    name: text().notNull(),
    /** Name of a Tabler icon (`IconCircleCheck`). */
    icon: text().notNull(),
    /** Mantine color name. */
    color: text().notNull(),
    description: text().notNull().default(""),
    /** Rule per attribute (`required`/`allowed`/`forbidden`); missing = allowed (`resolveAttributeRules`). */
    attributeRules: jsonb()
      .$type<Partial<Record<Attribute, AttributeRule>>>()
      .notNull()
      .default({}),
    /** The scale weights of this type are chosen from; null = the type has no weight. */
    weightScaleId: uuid().references(() => weightScales.id, { onDelete: "set null" }),
    /** Workspace-wide order (pickers, filters, default type of new areas). */
    position: integer().notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("work_item_types_workspace_name").on(t.workspaceId, sql`lower(${t.name})`)],
);

export const statuses = pgTable(
  "statuses",
  {
    id: id(),
    workspaceId: workspaceId(),
    typeId: uuid()
      .notNull()
      .references(() => workItemTypes.id, { onDelete: "cascade" }),
    name: text().notNull(),
    group: statusGroup().notNull(),
    /** Mantine color name. */
    color: text().notNull(),
    position: integer().notNull(),
    /** The status new work items of the type start in; exactly one per type. */
    isDefault: boolean().notNull().default(false),
  },
  (t) => [
    index().on(t.typeId),
    uniqueIndex("statuses_type_name").on(t.typeId, sql`lower(${t.name})`),
    uniqueIndex("statuses_one_default_per_type").on(t.typeId).where(sql`${t.isDefault}`),
  ],
);

/** A type allowed in an area, with the area's optional weight scale override (LR-16, LR-17). */
export const areaTypes = pgTable(
  "area_types",
  {
    workspaceId: workspaceId(),
    areaId: uuid()
      .notNull()
      .references(() => areas.id, { onDelete: "cascade" }),
    typeId: uuid()
      .notNull()
      .references(() => workItemTypes.id, { onDelete: "cascade" }),
    /** Replaces the type's scale in this area; null = as the type. */
    weightScaleId: uuid().references(() => weightScales.id),
  },
  (t) => [
    primaryKey({ columns: [t.areaId, t.typeId] }),
    index().on(t.typeId),
    index().on(t.workspaceId),
  ],
);

export const labels = pgTable(
  "labels",
  {
    id: id(),
    workspaceId: workspaceId(),
    name: text().notNull(),
    color: text(),
    /** Shown as a tooltip and given to the AI of intakes (≤ 255 characters). */
    description: text().notNull().default(""),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("labels_workspace_name").on(t.workspaceId, sql`lower(${t.name})`)],
);

export const workItems = pgTable(
  "work_items",
  {
    id: id(),
    workspaceId: workspaceId(),
    /** Deleting an area deletes its work items. */
    areaId: uuid()
      .notNull()
      .references(() => areas.id, { onDelete: "cascade" }),
    /** Deleting a sub-area keeps the work item in its area. */
    subAreaId: uuid().references(() => subAreas.id, { onDelete: "set null" }),
    /** Per area, from `areas.workItemCounter`; identifier = area key + number. */
    number: integer().notNull(),
    typeId: uuid()
      .notNull()
      .references(() => workItemTypes.id),
    statusId: uuid()
      .notNull()
      .references(() => statuses.id),
    title: text().notNull(),
    description: text().notNull().default(""),
    /** An owner or editor of the workspace when assigned; unassigned when they leave it. */
    assigneeId: text().references(() => users.id, { onDelete: "set null" }),
    startDate: date({ mode: "string" }),
    dueDate: date({ mode: "string" }),
    priority: priority().notNull().default("none"),
    weightStepId: uuid().references(() => weightSteps.id, { onDelete: "set null" }),
    /** At most one project; deleting the project keeps the work item. */
    projectId: uuid().references(() => projects.id, { onDelete: "set null" }),
    /** At most one milestone, of this area (and sub-area); deleting it keeps the work item. */
    milestoneId: uuid().references(() => milestones.id, { onDelete: "set null" }),
    /** Deleting a parent keeps its children; they lose their parent. */
    parentId: uuid().references((): AnyPgColumn => workItems.id, { onDelete: "set null" }),
    createdBy: text().references(() => users.id, { onDelete: "set null" }),
    /** Set for work items an intake created (ADR 0110); not editable, goes with the work item. */
    originIntakeId: uuid().references((): AnyPgColumn => intakes.id, { onDelete: "set null" }),
    /** The intake's name at the time; also what is left when the intake was deleted. */
    originIntakeName: text(),
    originSubmitterName: text(),
    originSubmitterEmail: text(),
    originSubmittedAt: timestamp({ withTimezone: true }),
    /** Archived (completed or cancelled work items only): hidden from lists, read-only; null = not. */
    archivedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("work_items_area_number").on(t.areaId, t.number),
    index().on(t.originIntakeId),
    index().on(t.parentId),
    index().on(t.workspaceId),
    index().on(t.subAreaId),
    index().on(t.assigneeId),
    index().on(t.projectId),
    index().on(t.milestoneId),
  ],
);

/**
 * Identifiers a work item had before it moved to another area or its area's key changed (ADR
 * 0114). Several work items can have had the same one, after a key was used again.
 */
export const workItemFormerIdentifiers = pgTable(
  "work_item_former_identifiers",
  {
    workspaceId: workspaceId(),
    workItemId: uuid()
      .notNull()
      .references(() => workItems.id, { onDelete: "cascade" }),
    key: text().notNull(),
    number: integer().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.workItemId, t.key, t.number] }),
    index().on(t.workspaceId, t.key, t.number),
  ],
);

export const workItemLabels = pgTable(
  "work_item_labels",
  {
    workspaceId: workspaceId(),
    workItemId: uuid()
      .notNull()
      .references(() => workItems.id, { onDelete: "cascade" }),
    labelId: uuid()
      .notNull()
      .references(() => labels.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.workItemId, t.labelId] }), index().on(t.labelId)],
);

export const relationKind = pgEnum("work_item_relation_kind", [
  "blocks",
  "relates_to",
  "duplicate_of",
]);

/**
 * Between two work items there is at most one relation, in either direction (the unique index on
 * the unordered pair). `relates_to` is stored once with the smaller id as source.
 */
export const workItemRelations = pgTable(
  "work_item_relations",
  {
    workspaceId: workspaceId(),
    sourceId: uuid()
      .notNull()
      .references(() => workItems.id, { onDelete: "cascade" }),
    targetId: uuid()
      .notNull()
      .references(() => workItems.id, { onDelete: "cascade" }),
    kind: relationKind().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.sourceId, t.targetId] }),
    uniqueIndex("work_item_relations_pair").on(
      sql`least(${t.sourceId}, ${t.targetId})`,
      sql`greatest(${t.sourceId}, ${t.targetId})`,
    ),
    index().on(t.targetId),
    index().on(t.workspaceId),
  ],
);

// --- API tokens (ADR 0103) ---------------------------------------------------

/**
 * A client that registered itself (ADR 0119). Registering gives no access. Never authorized
 * ones are forgotten after a day.
 */
export const oauthClients = pgTable("oauth_clients", {
  id: id(),
  name: text().notNull(),
  redirectUris: text().array().notNull(),
  lastAuthorizedAt: timestamp({ withTimezone: true }),
  createdAt: createdAt(),
});

/**
 * A token for other software or AI (ADR 0117). It belongs to an account, like a session, and reaches
 * only the workspaces it has a grant for. Only the SHA-256 of the secret is stored; `prefix` (the
 * first characters) lets the member recognize it in the list. `lifetimeDays` is what was chosen
 * when the secret was made, so renewing can offer it again.
 */
export const apiTokens = pgTable(
  "api_tokens",
  {
    id: id(),
    userId: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text().notNull(),
    /** `null`, like `prefix`: an OAuth authorization (ADR 0119), which has no static secret. */
    tokenHash: text().unique(),
    prefix: text(),
    /** The client an OAuth authorization was last connected to. */
    oauthClientId: uuid().references(() => oauthClients.id, { onDelete: "set null" }),
    lifetimeDays: integer(),
    /** The identity the token acts under (ADR 0118); `null`: as the member. */
    identityName: text(),
    /** A built-in picture; kept, like an uploaded one, while the identity is switched off. */
    identityIcon: text(),
    expiresAt: timestamp({ withTimezone: true }),
    lastUsedAt: timestamp({ withTimezone: true }),
    revokedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.userId)],
);

/** An authorization code (ADR 0119), single use. Only its SHA-256 is stored. */
export const oauthCodes = pgTable(
  "oauth_codes",
  {
    codeHash: text().primaryKey(),
    tokenId: uuid()
      .notNull()
      .references(() => apiTokens.id, { onDelete: "cascade" }),
    clientId: uuid()
      .notNull()
      .references(() => oauthClients.id, { onDelete: "cascade" }),
    redirectUri: text().notNull(),
    codeChallenge: text().notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    usedAt: timestamp({ withTimezone: true }),
  },
  (t) => [index().on(t.tokenId)],
);

/** Access and refresh tokens of an authorization (ADR 0119). Only their SHA-256 is stored. */
export const oauthTokens = pgTable(
  "oauth_tokens",
  {
    tokenHash: text().primaryKey(),
    tokenId: uuid()
      .notNull()
      .references(() => apiTokens.id, { onDelete: "cascade" }),
    clientId: uuid()
      .notNull()
      .references(() => oauthClients.id, { onDelete: "cascade" }),
    kind: text({ enum: ["access", "refresh"] }).notNull(),
    expiresAt: timestamp({ withTimezone: true }).notNull(),
    /** When a refresh token was replaced. */
    usedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.tokenId)],
);

/** The uploaded picture of a token's identity (ADR 0118); account data, like `user_avatars`. */
export const apiTokenPictures = pgTable("api_token_pictures", {
  tokenId: uuid()
    .primaryKey()
    .references(() => apiTokens.id, { onDelete: "cascade" }),
  contentType: text().notNull(),
  bytes: bytea().notNull(),
  updatedAt: updatedAt(),
});

/**
 * What a token may do in one workspace. It dies with the member's membership (the foreign key),
 * so rejoining never restores it. `allAreas` means the whole workspace, otherwise the areas in
 * `api_token_areas` are the scope.
 */
export const apiTokenGrants = pgTable(
  "api_token_grants",
  {
    workspaceId: workspaceId(),
    tokenId: uuid()
      .notNull()
      .references(() => apiTokens.id, { onDelete: "cascade" }),
    userId: text().notNull(),
    claims: text().array().notNull(),
    allAreas: boolean().notNull(),
    lastUsedAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.tokenId, t.workspaceId] }),
    foreignKey({
      name: "api_token_grants_membership_fk",
      columns: [t.workspaceId, t.userId],
      foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId],
    }).onDelete("cascade"),
    index().on(t.workspaceId, t.userId),
  ],
);

/** The areas of a grant that is not for the whole workspace. */
export const apiTokenAreas = pgTable(
  "api_token_areas",
  {
    workspaceId: workspaceId(),
    tokenId: uuid().notNull(),
    areaId: uuid()
      .notNull()
      .references(() => areas.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.tokenId, t.areaId] }),
    foreignKey({
      name: "api_token_areas_grant_fk",
      columns: [t.tokenId, t.workspaceId],
      foreignColumns: [apiTokenGrants.tokenId, apiTokenGrants.workspaceId],
    }).onDelete("cascade"),
    index().on(t.workspaceId),
  ],
);

/**
 * The most that tokens may do in a workspace, set by its owners. No row: everything. An empty
 * list: nothing.
 */
export const apiTokenCeilings = pgTable("api_token_ceilings", {
  workspaceId: workspaceId().primaryKey(),
  claims: text().array().notNull(),
  updatedAt: updatedAt(),
});

/**
 * A saved view (docs/domain/views.md, ADR 0105): a named filter with display options, shared by
 * the workspace. `filter` and `display` hold the shapes `parseFilter` and `parseDisplay` of
 * `@leeroy/core` read; ids in the filter that were deleted since simply match nothing.
 */
export const views = pgTable(
  "views",
  {
    id: id(),
    workspaceId: workspaceId(),
    name: text().notNull(),
    filter: jsonb().$type<WorkItemFilter>().notNull(),
    display: jsonb().$type<ViewDisplay>().notNull(),
    createdBy: text().references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("views_workspace_name").on(t.workspaceId, sql`lower(${t.name})`)],
);

// --- Background jobs ------------------------------------------------------------

export const jobStatus = pgEnum("job_status", ["pending", "running", "done", "failed"]);

/**
 * The durable job queue (ADR 0107). Generic: `kind` selects the handler, `payload` is its input.
 * A running job holds a lease (`leaseUntil`) the worker renews; when it expires the job is taken up
 * again. `attempts` counts started runs.
 */
export const jobs = pgTable(
  "jobs",
  {
    id: id(),
    workspaceId: workspaceId(),
    kind: text().notNull(),
    payload: jsonb().$type<unknown>().notNull().default({}),
    status: jobStatus().notNull().default("pending"),
    attempts: integer().notNull().default(0),
    runAfter: timestamp({ withTimezone: true }).notNull().defaultNow(),
    leaseUntil: timestamp({ withTimezone: true }),
    lastError: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    finishedAt: timestamp({ withTimezone: true }),
  },
  (t) => [index().on(t.workspaceId), index().on(t.status, t.kind, t.runAfter)],
);

// --- Activity (ADR 0108, docs/domain/activity.md) ----------------------------------------------

/** Who acted: a workspace member (UI or token), an intake, the AI, the system or GitHub. */
export const actorKind = pgEnum("actor_kind", ["member", "intake", "ai", "system", "github"]);

/**
 * One entry of a work item's activity: a field change (`from`/`to` hold ids plus snapshots of the
 * names at the time), "created", or a comment deleted after its first hour. Belongs to the work
 * item: it goes with it. Consecutive changes by the same actor are merged by the recorder.
 */
export const activityEntries = pgTable(
  "activity_entries",
  {
    id: id(),
    workspaceId: workspaceId(),
    workItemId: uuid()
      .notNull()
      .references(() => workItems.id, { onDelete: "cascade" }),
    /** `created`, `change`, `comment_deleted`, `archived` or `restored`. */
    kind: text().notNull(),
    /** What `change` entries changed (`status`, `labels`, `relation`, …). */
    field: text(),
    /** The other work item of a relation or child change; set to null when it is deleted. */
    refItemId: uuid().references(() => workItems.id, { onDelete: "set null" }),
    fromValue: jsonb().$type<unknown>(),
    toValue: jsonb().$type<unknown>(),
    /** A consequence of another change (deleted status, label, …), not aimed at this work item. */
    cascaded: boolean().notNull().default(false),
    /** What caused a cascaded change, with a snapshot of its name, where known for free. */
    cause: jsonb().$type<{ kind: string; name: string | null }>(),
    actorKind: actorKind().notNull(),
    userId: text().references(() => users.id, { onDelete: "set null" }),
    apiTokenId: uuid().references(() => apiTokens.id, { onDelete: "set null" }),
    intakeId: uuid().references((): AnyPgColumn => intakes.id, { onDelete: "set null" }),
    /** The actor's name when the entry was made. */
    actorName: text().notNull(),
    apiTokenName: text(),
    /** The token identity's name when the entry was made (ADR 0118). */
    identityName: text(),
    createdAt: createdAt(),
    /** The last time the entry was extended by a merge; the merge window runs from here. */
    touchedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index().on(t.workItemId, t.createdAt, t.id),
    index().on(t.workspaceId),
    index().on(t.refItemId),
  ],
);

/**
 * A comment on a work item (ADR 0108). Written by members; a system comment (intake, AI, system)
 * has no `body` but a translatable `messageKey` with `params`. Deleting removes the row: after the
 * first hour an activity entry stays, without the content.
 */
export const comments = pgTable(
  "comments",
  {
    id: id(),
    workspaceId: workspaceId(),
    workItemId: uuid()
      .notNull()
      .references(() => workItems.id, { onDelete: "cascade" }),
    actorKind: actorKind().notNull(),
    userId: text().references(() => users.id, { onDelete: "set null" }),
    apiTokenId: uuid().references(() => apiTokens.id, { onDelete: "set null" }),
    intakeId: uuid().references((): AnyPgColumn => intakes.id, { onDelete: "set null" }),
    actorName: text().notNull(),
    apiTokenName: text(),
    /** The token identity's name when the entry was made (ADR 0118). */
    identityName: text(),
    /** Markdown, ≤ 10,000 characters; null for system comments. */
    body: text(),
    /** System comments: the message and its parameters, rendered in the viewer's language. */
    messageKey: text(),
    params: jsonb().$type<Record<string, unknown>>(),
    createdAt: createdAt(),
    editedAt: timestamp({ withTimezone: true }),
  },
  (t) => [index().on(t.workItemId, t.createdAt, t.id), index().on(t.workspaceId)],
);

// --- AI connection (ADR 0109, docs/domain/ai.md) -----------------------------------------------

/** The workspace's connection to an OpenAI-compatible API; at most one per workspace. */
export const aiConnections = pgTable("ai_connections", {
  workspaceId: uuid()
    .primaryKey()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  baseUrl: text().notNull(),
  /** The API key sealed with `APP_SECRET` (`SecretBox`); never returned. Null: no key. */
  apiKeyCipher: text(),
  model: text().notNull(),
  enabled: boolean().notNull().default(true),
  /** Appended to the fixed prompts of every AI feature. */
  hints: text().notNull().default(""),
  /** The language AI-written texts are written in (`de` or `en`). */
  language: text().notNull().default("de"),
  lastError: text(),
  lastErrorAt: timestamp({ withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

// --- Intake (ADR 0110, docs/domain/intake.md) ----------------------------------------------------

/** `pending` waits for the job, `processed` became a work item (or comment), `failed` needs an owner. */
export const submissionStatus = pgEnum("submission_status", ["pending", "processed", "failed"]);

/**
 * Receives submissions from people without an account and turns each into a work item. Belongs to
 * one area or one sub-area (fixed: another target is a new intake). Only the `form` kind exists.
 */
export const intakes = pgTable(
  "intakes",
  {
    id: id(),
    workspaceId: workspaceId(),
    /** Internal; never shown publicly. */
    name: text().notNull(),
    kind: text().notNull().default("form"),
    areaId: uuid()
      .notNull()
      .references(() => areas.id, { onDelete: "cascade" }),
    /** Set for a sub-area intake. */
    subAreaId: uuid().references(() => subAreas.id, { onDelete: "cascade" }),
    typeId: uuid()
      .notNull()
      .references(() => workItemTypes.id),
    statusId: uuid()
      .notNull()
      .references(() => statuses.id),
    enabled: boolean().notNull().default(true),
    dailyLimit: integer().notNull().default(100),
    /** SHA-256 of the link token (lookup); the token itself is only kept sealed in `tokenCipher`. */
    tokenHash: text().notNull().unique(),
    /** The token sealed with `APP_SECRET` so owners can retrieve the link; null if it can't be read. */
    tokenCipher: text(),
    formTitle: text().notNull(),
    formEmoji: text(),
    formExplanation: text().notNull().default(""),
    nameMode: text().notNull().default("optional"),
    emailMode: text().notNull().default("optional"),
    /** AI evaluation: what happens to a duplicate (`mark`, `comment`, `skip`); null: no check. */
    aiDuplicateMode: text(),
    /** AI evaluation: what the AI may classify (`ClassifyOptions` of `@leeroy/core`). */
    aiClassify: jsonb().$type<Record<string, boolean>>().notNull().default({}),
    /** Hints for the AI of this intake, appended after the workspace's. */
    aiHints: text().notNull().default(""),
    /** A submission came from a private address although no proxy is trusted (a proxy in front?). */
    sawPrivateSourceAt: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("intakes_workspace_name").on(t.workspaceId, sql`lower(${t.name})`)],
);

/**
 * A submission, stored unchanged before it is processed in the background. Processed ones stay in
 * the log for 30 days; failed ones until an owner processes them again or discards them.
 */
export const intakeSubmissions = pgTable(
  "intake_submissions",
  {
    id: id(),
    workspaceId: workspaceId(),
    intakeId: uuid()
      .notNull()
      .references(() => intakes.id, { onDelete: "cascade" }),
    title: text().notNull(),
    text: text().notNull().default(""),
    name: text(),
    email: text(),
    status: submissionStatus().notNull().default("pending"),
    /** The work item it became (or the one it was recorded on as a repeat report). */
    workItemId: uuid().references(() => workItems.id, { onDelete: "set null" }),
    /** `created` or `repeat`. */
    outcome: text(),
    /** Identifier of that work item at the time. */
    workItemIdentifier: text(),
    error: text(),
    createdAt: createdAt(),
    processedAt: timestamp({ withTimezone: true }),
  },
  (t) => [index().on(t.intakeId, t.createdAt), index().on(t.workspaceId, t.status)],
);

// --- GitHub connection (ADR 0112, docs/domain/github.md) ------------------------------------------

/** A named access to GitHub: a personal access token, shared by the connections that use it. */
export const githubAccesses = pgTable(
  "github_accesses",
  {
    id: id(),
    workspaceId: workspaceId(),
    name: text().notNull(),
    /** The token sealed with `APP_SECRET` (`SecretBox`); never returned. */
    tokenCipher: text().notNull(),
    /** Set while GitHub rejects the token; owners see a notice. */
    rejectedAt: timestamp({ withTimezone: true }),
    /** GitHub's rate limit: no requests with this token before this time. */
    waitUntil: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("github_accesses_workspace_name").on(t.workspaceId, sql`lower(${t.name})`)],
);

/** One repository whose issues become work items of one area (or sub-area). */
export const githubConnections = pgTable(
  "github_connections",
  {
    id: id(),
    workspaceId: workspaceId(),
    accessId: uuid()
      .notNull()
      .references(() => githubAccesses.id),
    /** GitHub's id of the repository: it survives renames. */
    repoId: text().notNull(),
    /** `owner/name`, as of the last sync. */
    repository: text().notNull(),
    areaId: uuid()
      .notNull()
      .references(() => areas.id, { onDelete: "cascade" }),
    subAreaId: uuid().references(() => subAreas.id, { onDelete: "cascade" }),
    typeId: uuid()
      .notNull()
      .references(() => workItemTypes.id),
    /** The status of imported and reopened issues. */
    statusId: uuid()
      .notNull()
      .references(() => statuses.id),
    /** Where work items go whose issue is closed as completed, and as not planned or duplicate.
     * Null once the status is deleted: the first status of the group then. */
    completedStatusId: uuid().references(() => statuses.id, { onDelete: "set null" }),
    cancelledStatusId: uuid().references(() => statuses.id, { onDelete: "set null" }),
    paused: boolean().notNull().default(false),
    /** AI evaluation, as for an intake, but without `skip` (`GitHubDuplicateMode`). */
    aiDuplicateMode: text(),
    aiClassify: jsonb().$type<Record<string, boolean>>().notNull().default({}),
    aiHints: text().notNull().default(""),
    nextSyncAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    lastSyncAt: timestamp({ withTimezone: true }),
    /** A `GitHubErrorCode` of `@leeroy/core`; null after a successful sync. */
    lastErrorCode: text(),
    lastError: text(),
    lastErrorAt: timestamp({ withTimezone: true }),
    /** Changes since this time are asked for; null until the first sync succeeded. */
    syncedUntil: timestamp({ withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("github_connections_repository").on(t.workspaceId, t.repoId),
    index().on(t.accessId),
    index().on(t.areaId),
  ],
);

/**
 * The lasting link between an issue and its work item. It does not depend on the connection:
 * connecting a repository again finds it, and a link without work item (deleted) keeps the issue
 * from being imported again.
 */
export const githubIssues = pgTable(
  "github_issues",
  {
    id: id(),
    workspaceId: workspaceId(),
    repoId: text().notNull(),
    number: integer().notNull(),
    workItemId: uuid().references(() => workItems.id, { onDelete: "set null" }),
    /** `owner/name`, as of the last sync. */
    repository: text().notNull(),
    authorLogin: text().notNull(),
    /** `open` or `closed`, as last seen. */
    state: text().notNull(),
    /** GitHub's `state_reason` as last seen. */
    stateReason: text(),
    /** The work item's `IssueState` at the last sync: whether Leeroy changed since. */
    syncedItemState: text().notNull().default("open"),
    /** The AI has yet to evaluate the new work item. */
    aiPending: boolean().notNull().default(false),
    /** All comments still have to be fetched (imported, reconnected or was read-only). */
    commentsPending: boolean().notNull().default(false),
    /** `deleted` or `transferred`: no longer synced. */
    gone: text(),
    /** SHA-256 of title and text as last seen, to notice later edits. */
    contentHash: text().notNull(),
    /** When the issue was last asked for on its own (deleted or transferred?). */
    checkedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("github_issues_issue").on(t.workspaceId, t.repoId, t.number),
    uniqueIndex("github_issues_work_item").on(t.workItemId),
  ],
);

/** The GitHub comments that arrived, so each arrives once, also after it was deleted here. */
export const githubComments = pgTable(
  "github_comments",
  {
    workspaceId: workspaceId(),
    issueId: uuid()
      .notNull()
      .references(() => githubIssues.id, { onDelete: "cascade" }),
    githubId: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.issueId, t.githubId] }), index().on(t.workspaceId)],
);
