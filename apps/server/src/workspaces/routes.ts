/**
 * `/api/workspaces`: workspaces, their members and invitations (docs/platform.md#workspaces).
 *
 * Roles: any member reads; only owners rename/delete the workspace and manage members and
 * invitations. Every workspace keeps at least one owner.
 */

import { MAX_WORKSPACE_NAME_LENGTH, normalizeWorkspaceName } from "@leeroy/core";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { memberActor } from "../activity/actor.ts";
import { itemIdsWhere, trackChanges } from "../activity/record.ts";
import {
  INVITATION_TTL_DAYS,
  newInvitationToken,
  revokeInvitationsOf,
} from "../auth/invitations.ts";
import type { ApiEnv, authMiddleware } from "../auth/middleware.ts";
import type { Database } from "../db/client.ts";
import {
  apiTokens,
  invitations,
  memberRole,
  users,
  workItems,
  workspaceMembers,
  workspaces,
} from "../db/schema.ts";
import { jsonBody } from "../lib/validate.ts";
import { createStarterData } from "./starter-data.ts";

const role = z.enum(memberRole.enumValues);
const name = z
  .string()
  .max(MAX_WORKSPACE_NAME_LENGTH * 2)
  .transform((value, ctx) => {
    const normalized = normalizeWorkspaceName(value);
    if (normalized === null) {
      ctx.addIssue({ code: "custom", message: "name must not be blank" });
      return z.NEVER;
    }
    return normalized;
  });

const createWorkspace = z.object({ name });
const renameWorkspace = z.object({ name });
const changeRole = z.object({ role });
const createInvitation = z.object({
  role: role.default("editor"),
  email: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z.email().optional(),
  ),
});

export function workspaceRoutes({
  db,
  appUrl,
  mw: { requireSession, requireUser, requireWorkspaceRole },
}: {
  db: Database;
  appUrl: string;
  mw: ReturnType<typeof authMiddleware>;
}) {
  const lastOwnerError = { error: "last_owner" as const };

  return (
    new Hono<ApiEnv>()
      .use("*", requireUser)
      // Sessions only: no workspace role is involved, so a token must not get here.
      .get("/", requireSession, async (c) => {
        const rows = await db
          .select({
            id: workspaces.id,
            name: workspaces.name,
            role: workspaceMembers.role,
          })
          .from(workspaceMembers)
          .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
          .where(eq(workspaceMembers.userId, c.get("user").id))
          .orderBy(asc(workspaces.createdAt));
        return c.json(rows);
      })
      .post("/", requireSession, jsonBody(createWorkspace), async (c) => {
        const input = c.req.valid("json");
        const userId = c.get("user").id;
        // One transaction: a workspace never exists without its owner.
        const workspace = await db.transaction(async (tx) => {
          const [created] = await tx
            .insert(workspaces)
            .values({ name: input.name })
            .returning({ id: workspaces.id, name: workspaces.name });
          if (!created) throw new Error("workspace insert returned no row");
          await tx
            .insert(workspaceMembers)
            .values({ workspaceId: created.id, userId, role: "owner" });
          await createStarterData(tx, created.id);
          return created;
        });
        return c.json({ ...workspace, role: "owner" as const }, 201);
      })
      .get("/:workspaceId", requireWorkspaceRole("viewer"), (c) =>
        c.json({ ...c.get("workspace"), role: c.get("role") }),
      )
      .patch(
        "/:workspaceId",
        requireWorkspaceRole("owner"),
        jsonBody(renameWorkspace),
        async (c) => {
          const workspace = c.get("workspace");
          const { name } = c.req.valid("json");
          await db.update(workspaces).set({ name }).where(eq(workspaces.id, workspace.id));
          return c.json({ ...workspace, name, role: c.get("role") });
        },
      )
      .delete("/:workspaceId", requireWorkspaceRole("owner"), async (c) => {
        await db.delete(workspaces).where(eq(workspaces.id, c.get("workspace").id));
        return c.body(null, 204);
      })

      // --- Members ---------------------------------------------------------------
      // Tokens read it too (the MCP server's `list_members`, LR-11), without e-mail addresses.
      .get(
        "/:workspaceId/members",
        requireWorkspaceRole("viewer", "work_items:read"),
        async (c) => {
          const rows = await db
            .select({
              userId: users.id,
              name: users.name,
              email: users.email,
              role: workspaceMembers.role,
            })
            .from(workspaceMembers)
            .innerJoin(users, eq(users.id, workspaceMembers.userId))
            .where(eq(workspaceMembers.workspaceId, c.get("workspace").id))
            .orderBy(asc(workspaceMembers.createdAt));
          // E-mail addresses are for the UI only: a token gets the members without them.
          type Member = Omit<(typeof rows)[number], "email"> & { email?: string };
          const viaToken = c.get("token") !== undefined;
          const members: Member[] = viaToken
            ? rows.map(({ email: _email, ...rest }) => rest)
            : rows;
          return c.json(members);
        },
      )
      // Who can be assigned (owners and editors), for tokens too: names only, no email, no role
      // (the MCP server resolves assignee names through it, LR-21).
      .get(
        "/:workspaceId/assignees",
        requireWorkspaceRole("viewer", "work_items:read"),
        async (c) => {
          const rows = await db
            .select({ userId: users.id, name: users.name })
            .from(workspaceMembers)
            .innerJoin(users, eq(users.id, workspaceMembers.userId))
            .where(
              and(
                eq(workspaceMembers.workspaceId, c.get("workspace").id),
                inArray(workspaceMembers.role, ["owner", "editor"]),
              ),
            )
            .orderBy(asc(users.name), asc(users.id));
          return c.json(rows);
        },
      )
      .patch(
        "/:workspaceId/members/:userId",
        requireWorkspaceRole("owner"),
        jsonBody(changeRole),
        async (c) => {
          const workspaceId = c.get("workspace").id;
          const userId = c.req.param("userId");
          const next = c.req.valid("json").role;
          const result = await db.transaction(async (tx) => {
            // Serializes concurrent owner changes of one workspace.
            await tx.execute(sql`select 1 from workspaces where id = ${workspaceId} for update`);
            const [member] = await tx
              .select({ role: workspaceMembers.role })
              .from(workspaceMembers)
              .where(
                and(
                  eq(workspaceMembers.workspaceId, workspaceId),
                  eq(workspaceMembers.userId, userId),
                ),
              );
            if (!member) return "not_found" as const;
            if (
              member.role === "owner" &&
              next !== "owner" &&
              (await ownerCount(tx, workspaceId)) <= 1
            ) {
              return "last_owner" as const;
            }
            await tx
              .update(workspaceMembers)
              .set({ role: next })
              .where(
                and(
                  eq(workspaceMembers.workspaceId, workspaceId),
                  eq(workspaceMembers.userId, userId),
                ),
              );
            // Only owners invite: a demoted owner's open invitations die with the role.
            if (next !== "owner") await revokeInvitationsOf(tx, workspaceId, userId);
            return "ok" as const;
          });
          if (result === "not_found") return c.json({ error: "not_found" as const }, 404);
          if (result === "last_owner") return c.json(lastOwnerError, 409);
          return c.json({ userId, role: next });
        },
      )
      // Owners remove anyone; everyone may remove themselves (leave the workspace).
      .delete("/:workspaceId/members/:userId", requireWorkspaceRole("viewer"), async (c) => {
        const workspaceId = c.get("workspace").id;
        const userId = c.req.param("userId");
        if (userId !== c.get("user").id && c.get("role") !== "owner") {
          return c.json({ error: "forbidden" as const }, 403);
        }
        const result = await db.transaction(async (tx) => {
          await tx.execute(sql`select 1 from workspaces where id = ${workspaceId} for update`);
          const [member] = await tx
            .select({ role: workspaceMembers.role })
            .from(workspaceMembers)
            .where(
              and(
                eq(workspaceMembers.workspaceId, workspaceId),
                eq(workspaceMembers.userId, userId),
              ),
            );
          if (!member) return "not_found" as const;
          if (member.role === "owner" && (await ownerCount(tx, workspaceId)) <= 1) {
            return "last_owner" as const;
          }
          await tx
            .delete(workspaceMembers)
            .where(
              and(
                eq(workspaceMembers.workspaceId, workspaceId),
                eq(workspaceMembers.userId, userId),
              ),
            );
          await tx
            .update(apiTokens)
            .set({ revokedAt: new Date() })
            .where(
              and(
                eq(apiTokens.workspaceId, workspaceId),
                eq(apiTokens.userId, userId),
                isNull(apiTokens.revokedAt),
              ),
            );
          await revokeInvitationsOf(tx, workspaceId, userId);
          // Nobody who left stays assigned to work in this workspace.
          await trackChanges(
            tx,
            workspaceId,
            await memberActor(tx, c.get("user"), c.get("token")),
            await itemIdsWhere(
              tx,
              and(eq(workItems.workspaceId, workspaceId), eq(workItems.assigneeId, userId)),
            ),
            () =>
              tx
                .update(workItems)
                .set({ assigneeId: null })
                .where(
                  and(eq(workItems.workspaceId, workspaceId), eq(workItems.assigneeId, userId)),
                ),
            { cascaded: true, cause: { kind: "member_left", name: null } },
          );
          return "ok" as const;
        });
        if (result === "not_found") return c.json({ error: "not_found" as const }, 404);
        if (result === "last_owner") return c.json(lastOwnerError, 409);
        return c.body(null, 204);
      })

      // --- Invitations (owner only) ----------------------------------------------
      .get("/:workspaceId/invitations", requireWorkspaceRole("owner"), async (c) => {
        const rows = await db
          .select({
            id: invitations.id,
            role: invitations.role,
            email: invitations.email,
            expiresAt: invitations.expiresAt,
            createdAt: invitations.createdAt,
            createdByName: users.name,
          })
          .from(invitations)
          .innerJoin(users, eq(users.id, invitations.createdBy))
          .where(
            and(
              eq(invitations.workspaceId, c.get("workspace").id),
              sql`${invitations.acceptedAt} is null and ${invitations.expiresAt} > now()`,
            ),
          )
          .orderBy(asc(invitations.createdAt));
        return c.json(rows);
      })
      .post(
        "/:workspaceId/invitations",
        requireWorkspaceRole("owner"),
        jsonBody(createInvitation),
        async (c) => {
          const input = c.req.valid("json");
          const { token, tokenHash } = newInvitationToken();
          const expiresAt = new Date(Date.now() + INVITATION_TTL_DAYS * 24 * 60 * 60 * 1000);
          const [created] = await db
            .insert(invitations)
            .values({
              workspaceId: c.get("workspace").id,
              role: input.role,
              email: input.email ?? null,
              tokenHash,
              createdBy: c.get("user").id,
              expiresAt,
            })
            .returning({ id: invitations.id });
          if (!created) throw new Error("invitation insert returned no row");
          // The token is only ever shown here; afterwards just its hash exists.
          const url = `${appUrl.replace(/\/$/, "")}/invite/${token}`;
          return c.json(
            { id: created.id, role: input.role, email: input.email ?? null, expiresAt, url },
            201,
          );
        },
      )
      .delete(
        "/:workspaceId/invitations/:invitationId",
        requireWorkspaceRole("owner"),
        async (c) => {
          const invitationId = c.req.param("invitationId");
          if (!/^[0-9a-f-]{36}$/i.test(invitationId))
            return c.json({ error: "not_found" as const }, 404);
          const deleted = await db
            .delete(invitations)
            .where(
              and(
                eq(invitations.id, invitationId),
                eq(invitations.workspaceId, c.get("workspace").id),
              ),
            )
            .returning({ id: invitations.id });
          if (deleted.length === 0) return c.json({ error: "not_found" as const }, 404);
          return c.body(null, 204);
        },
      )
  );
}

async function ownerCount(tx: Pick<Database, "select">, workspaceId: string) {
  const [row] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.role, "owner")));
  return row?.n ?? 0;
}
