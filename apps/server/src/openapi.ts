/**
 * The description of the API for programs (OpenAPI 3.1), served at `/api/v1/openapi.json`.
 *
 * The operations and what each one needs (claim, whole-workspace scope) are not written here: they
 * are read from the routes themselves, from what `requireWorkspaceRole` declares (ADR 0103), so
 * the description can't drift from what the server enforces. Only the summaries are written by
 * hand, and `openapi.test.ts` fails when a reachable route has none. Bodies and responses are
 * described in docs/integrations/api.md.
 */
import { API_CLAIMS } from "@leeroy/core";
import { type ApiAccess, apiAccessOf } from "./auth/middleware.ts";

/** `METHOD /path` as the routes are mounted under `/v1`, to a one-line summary. */
export const SUMMARIES: Record<string, string> = {
  "GET /workspaces/:workspaceId/areas": "List the areas (`archived=true` for the archive)",
  "POST /workspaces/:workspaceId/areas": "Create an area",
  "GET /workspaces/:workspaceId/areas/:areaId": "Read an area",
  "PATCH /workspaces/:workspaceId/areas/:areaId": "Change, archive or restore an area",
  "DELETE /workspaces/:workspaceId/areas/:areaId": "Delete an area with everything in it",
  "GET /workspaces/:workspaceId/areas/:areaId/sub-areas": "List the sub-areas of an area",
  "POST /workspaces/:workspaceId/areas/:areaId/sub-areas": "Create a sub-area",
  "PATCH /workspaces/:workspaceId/areas/:areaId/sub-areas/:subAreaId":
    "Change, archive or restore a sub-area",
  "DELETE /workspaces/:workspaceId/areas/:areaId/sub-areas/:subAreaId": "Delete a sub-area",
  "GET /workspaces/:workspaceId/assignees": "List the members who can be assigned (name only)",
  "GET /workspaces/:workspaceId/members":
    "List the members with their role (no e-mail addresses for tokens)",
  "GET /workspaces/:workspaceId/projects": "List the projects",
  "POST /workspaces/:workspaceId/projects": "Create a project",
  "GET /workspaces/:workspaceId/projects/:projectId": "Read a project with its progress",
  "PATCH /workspaces/:workspaceId/projects/:projectId": "Change, archive or restore a project",
  "DELETE /workspaces/:workspaceId/projects/:projectId": "Delete a project",
  "GET /workspaces/:workspaceId/milestones":
    "List the milestones with their progress (`archived=true` for the archived ones, `all` for both)",
  "POST /workspaces/:workspaceId/milestones": "Create a milestone on an area or sub-area",
  "GET /workspaces/:workspaceId/milestones/:milestoneId": "Read a milestone with its progress",
  "PATCH /workspaces/:workspaceId/milestones/:milestoneId":
    "Change, archive or restore a milestone",
  "DELETE /workspaces/:workspaceId/milestones/:milestoneId": "Delete a milestone",
  "POST /workspaces/:workspaceId/milestones/:milestoneId/open-work-items":
    "Take the open work items out of a milestone or move them to another one",
  "GET /workspaces/:workspaceId/work-items":
    "List, search or filter work items (by area, project, milestone, `filter` or saved `viewId`; `archived=true` for the archived ones)",
  "POST /workspaces/:workspaceId/work-items": "Create a work item",
  "POST /workspaces/:workspaceId/work-item-references":
    "Look up work items by current or former identifier (`identifiers`) or id (`ids`)",
  "GET /workspaces/:workspaceId/work-items/:workItemId":
    "Read a work item with parent, children and relations",
  "PATCH /workspaces/:workspaceId/work-items/:workItemId":
    "Change a work item (status, area, type, parent, …)",
  "DELETE /workspaces/:workspaceId/work-items/:workItemId": "Delete a work item",
  "POST /workspaces/:workspaceId/work-items/:workItemId/archive":
    "Archive a completed or cancelled work item (read-only and hidden until restored)",
  "POST /workspaces/:workspaceId/work-items/:workItemId/restore": "Restore an archived work item",
  "PUT /workspaces/:workspaceId/work-items/:workItemId/relations/:otherWorkItemId":
    "Set the relation between two work items",
  "DELETE /workspaces/:workspaceId/work-items/:workItemId/relations/:otherWorkItemId":
    "Remove the relation between two work items",
  "GET /workspaces/:workspaceId/work-items/:workItemId/timeline":
    "Read the activity (and comments) of a work item, newest first, in pages (`before`, `limit`)",
  "POST /workspaces/:workspaceId/work-items/:workItemId/comments": "Comment on a work item",
  "PATCH /workspaces/:workspaceId/comments/:commentId": "Edit your own comment",
  "DELETE /workspaces/:workspaceId/comments/:commentId":
    "Delete your own comment (owners: any comment)",
  "GET /workspaces/:workspaceId/views": "List the saved views",
  "POST /workspaces/:workspaceId/views": "Save a view (filter and display options)",
  "GET /workspaces/:workspaceId/views/:viewId": "Read a saved view",
  "PATCH /workspaces/:workspaceId/views/:viewId": "Rename a view or change its filter or display",
  "DELETE /workspaces/:workspaceId/views/:viewId": "Delete a saved view",
  "GET /workspaces/:workspaceId/labels": "List the labels",
  "POST /workspaces/:workspaceId/labels": "Create a label",
  "PATCH /workspaces/:workspaceId/labels/:labelId": "Change a label",
  "DELETE /workspaces/:workspaceId/labels/:labelId": "Delete a label",
  "GET /workspaces/:workspaceId/work-item-types": "List the work item types with their statuses",
  "POST /workspaces/:workspaceId/work-item-types": "Create a work item type",
  "GET /workspaces/:workspaceId/work-item-types/:typeId": "Read a work item type",
  "PATCH /workspaces/:workspaceId/work-item-types/:typeId": "Change a work item type",
  "DELETE /workspaces/:workspaceId/work-item-types/:typeId": "Delete a work item type",
  "GET /workspaces/:workspaceId/work-item-types/:typeId/usage":
    "Count the work items per status and area of a type",
  "PUT /workspaces/:workspaceId/work-item-type-order": "Set the order of the work item types",
  "POST /workspaces/:workspaceId/work-item-types/:typeId/statuses": "Add a status to a type",
  "PATCH /workspaces/:workspaceId/work-item-types/:typeId/statuses/:statusId": "Change a status",
  "DELETE /workspaces/:workspaceId/work-item-types/:typeId/statuses/:statusId":
    "Delete a status (its work items move to another one)",
  "PUT /workspaces/:workspaceId/work-item-types/:typeId/status-order":
    "Set the order of a type's statuses",
  "GET /workspaces/:workspaceId/weight-scales": "List the weight scales",
  "GET /workspaces/:workspaceId/weight-scales/:weightScaleId": "Read a weight scale",
  "POST /workspaces/:workspaceId/weight-scales": "Create a weight scale",
  "PATCH /workspaces/:workspaceId/weight-scales/:weightScaleId": "Change a weight scale",
  "DELETE /workspaces/:workspaceId/weight-scales/:weightScaleId": "Delete a weight scale",
};

const RESPONSES: Record<string, Record<string, { description: string }>> = {
  "PATCH /workspaces/:workspaceId/work-items/:workItemId": {
    "404": {
      description:
        "Unknown or outside scope. Changing parentId requires both the current and new parent in scope, including when clearing the current parent.",
    },
  },
  "POST /workspaces/:workspaceId/work-items/:workItemId/archive": {
    "409": {
      description:
        "not_archivable (the status group is not completed or cancelled), work_item_archived (already archived) or area_archived",
    },
  },
  "POST /workspaces/:workspaceId/work-items/:workItemId/restore": {
    "409": { description: "not_archived (the work item is not archived) or area_archived" },
  },
  "DELETE /workspaces/:workspaceId/work-items/:workItemId": {
    "409": {
      description:
        "Archived area or children_out_of_scope (deleting would detach children outside the token's scope)",
    },
  },
};

/** POST routes that take no body. */
const BODYLESS = new Set([
  "POST /workspaces/:workspaceId/work-items/:workItemId/archive",
  "POST /workspaces/:workspaceId/work-items/:workItemId/restore",
]);

interface RouteLike {
  method: string;
  path: string;
  handler: unknown;
}

const PREFIX = "/v1";

/** What the routes under `/v1` expose to API tokens, in route order. */
export function apiOperations(routes: readonly RouteLike[]) {
  const seen = new Set<string>();
  const operations: { method: string; path: string; access: ApiAccess }[] = [];
  for (const route of routes) {
    if (!route.path.startsWith(`${PREFIX}/`) || route.method === "ALL") continue;
    const access = typeof route.handler === "function" ? apiAccessOf(route.handler) : undefined;
    if (!access) continue;
    const path = route.path.slice(PREFIX.length);
    const key = `${route.method} ${path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    operations.push({ method: route.method, path, access });
  }
  return operations;
}

export function openApiDocument(
  routes: readonly RouteLike[],
  { version, appUrl }: { version: string; appUrl: string },
) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const { method, path, access } of apiOperations(routes)) {
    const { claim, wholeWorkspace } =
      typeof access === "string" ? { claim: access, wholeWorkspace: false } : access;
    const openApiPath = path.replace(/:(\w+)/g, "{$1}");
    const parameters = [...path.matchAll(/:(\w+)/g)].map(([, name]) => ({
      name,
      in: "path",
      required: true,
      schema: { type: "string", format: "uuid" },
    }));
    const key = `${method} ${path}`;
    const hasBody =
      (method === "POST" || method === "PUT" || method === "PATCH") && !BODYLESS.has(key);
    const operationsOfPath = paths[openApiPath] ?? {};
    paths[openApiPath] = operationsOfPath;
    operationsOfPath[method.toLowerCase()] = {
      summary: SUMMARIES[key] ?? key,
      description:
        `Needs the claim \`${claim}\`` +
        (wholeWorkspace ? " and a token for the whole workspace" : "") +
        ". A token limited to areas only reaches those areas.",
      parameters,
      security: [{ bearer: [] }],
      "x-required-claim": claim,
      "x-whole-workspace": wholeWorkspace,
      ...(hasBody && {
        requestBody: {
          required: true,
          content: { "application/json": { schema: { type: "object" } } },
        },
      }),
      responses: {
        "200": { description: "OK" },
        "204": { description: "Done, no content" },
        "400": { description: "Invalid request" },
        "401": { description: "Unknown, revoked or expired token" },
        "403": {
          description:
            "The token lacks the claim (`missing_claim`) or the scope, the workspace doesn't allow the claim for tokens (`claim_not_allowed`), or the member's role is too low",
        },
        "404": { description: "Doesn't exist, no grant for the workspace, or outside its scope" },
        "429": { description: "Too many requests; wait `Retry-After` seconds" },
        ...RESPONSES[key],
      },
    };
  }
  // Not a workspace route, so nothing is declared for it: any token may list what it reaches.
  paths["/workspaces"] = {
    get: {
      summary: "List the workspaces the token has a grant for",
      description: "Needs no claim. The only operation outside a granted workspace.",
      parameters: [],
      security: [{ bearer: [] }],
      responses: {
        "200": { description: "`[{ id, name, role, claims, areaIds }]`" },
        "401": { description: "Unknown, revoked or expired token" },
        "429": { description: "Too many requests; wait `Retry-After` seconds" },
      },
    },
  };
  return {
    openapi: "3.1.0",
    info: {
      title: "Leeroy API",
      version,
      description:
        "Access for other software with an API token (created in your account settings). " +
        "See docs/integrations/api.md.",
    },
    servers: [{ url: `${new URL(appUrl).origin}/api/v1` }],
    components: {
      securitySchemes: { bearer: { type: "http", scheme: "bearer", bearerFormat: "lrt_…" } },
    },
    "x-claims": API_CLAIMS,
    paths,
  };
}
