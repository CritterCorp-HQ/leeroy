/**
 * The MCP endpoint, `POST /api/v1/mcp` (ADR 0106): Streamable HTTP, stateless, authenticated with an
 * API token or an OAuth access token (ADR 0119). A token may reach several workspaces (ADR 0117): each tool takes a `workspace`, or the
 * address `…/mcp/:workspaceId` fixes it for the connection. Every tool call becomes calls to the app's own `/api/v1` routes with the caller's
 * `Authorization` header, so claims, scope and role are decided there and nowhere in this file.
 */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
} from "@modelcontextprotocol/sdk/types.js";
import { type Context, Hono } from "hono";
import { z } from "zod";
import type { ApiAccess } from "../auth/middleware.ts";
import { resolveToken, tokenWorkspaces } from "../auth/tokens.ts";
import type { Database } from "../db/client.ts";
import { bearerToken } from "../lib/bearer.ts";
import { appOrigin, type CsrfLog } from "../lib/csrf.ts";
import { isUuid } from "../lib/uuid.ts";
import { bearerChallenge } from "../oauth/routes.ts";
import { InternalFailure, internalClient, ToolError } from "./client.ts";
import { Lookup, matches } from "./lookup.ts";
import { TOOLS, type Tool } from "./tools.ts";

export const MCP_PATH = "/mcp";

const INSTRUCTIONS = `Leeroy is a task management app. Work is organized in areas (each has a short key, like HL), optionally split into sub-areas, and projects that span areas. A milestone is a goal within one area or sub-area; a work item is in at most one (list_milestones). A work item has a type (which decides its statuses), a status that belongs to a status group (backlog, unstarted, started, completed, cancelled), and an identifier made of its area's key and a number (HL-42).
The token may reach several workspaces, each with its own areas, types and identifiers: list_workspaces names them, and the other tools take a "workspace" (needed when there are several).
Call list_structure and list_types first to learn the areas, projects, types and statuses; list_labels shows the labels (create_label adds one). Names are matched case-insensitively; an unknown name is an error that lists the allowed values. list_members shows the members (assignees are given by name); comment on a work item with add_comment, read comments with list_comments and the history with get_activity.`;

/** `METHOD path` to what the route declares for tokens, as `apiOperations` reads it. */
export type Declarations = () => ReadonlyMap<string, ApiAccess>;

const claimOf = (access: ApiAccess) => (typeof access === "string" ? access : access.claim);

/** The tools whose routes' claims the token has. A convenience for the model, not enforcement. */
export function visibleTools(
  claims: ReadonlySet<string>,
  declarations: ReadonlyMap<string, ApiAccess>,
) {
  return TOOLS.filter((tool) =>
    tool.routes.every((route) => {
      const access = declarations.get(route);
      // A tool whose route declares nothing for tokens could never work: keep it hidden.
      return access !== undefined && claims.has(claimOf(access));
    }),
  );
}

const LIST_WORKSPACES = {
  name: "list_workspaces",
  description:
    "The workspaces this connection reaches, with what the token may do in each (`claims`) and where (`areaIds`; null is the whole workspace).",
  inputSchema: { type: "object" as const, properties: {} },
  annotations: { readOnlyHint: true, openWorldHint: false },
};

const WORKSPACE_PARAMETER = {
  type: "string",
  description:
    "Workspace name or id (see list_workspaces). Optional when the connection reaches only one.",
};

type Reached = Awaited<ReturnType<typeof tokenWorkspaces>>[number];

/** The workspace a tool call is for: named, fixed by the address, or the only one. Never a guess. */
function chooseWorkspace(value: unknown, reached: Reached[], fixed: boolean): Reached {
  const names = reached.map((w) => `${w.name} (${w.id})`).join(", ") || "(none)";
  if (value === undefined) {
    const [only] = reached;
    if (only && reached.length === 1) return only;
    if (!only) throw new ToolError("no_workspace: the token reaches no workspace.");
    throw new ToolError(`workspace_required: name the workspace, one of: ${names}`);
  }
  const found = typeof value === "string" ? matches(value, reached) : [];
  const [match] = found;
  if (match && found.length === 1) return match;
  if (match) throw new ToolError(`Ambiguous workspace, use an id. Allowed: ${names}`);
  throw new ToolError(
    fixed
      ? `not_found: this connection only reaches ${names}.`
      : `not_found: no such workspace for this token. Allowed: ${names}`,
  );
}

const toolSchema = (tool: Tool) => {
  const { $schema: _ignored, ...schema } = z.toJSONSchema(tool.input, { io: "input" }) as Record<
    string,
    unknown
  >;
  return {
    ...schema,
    type: "object" as const,
    properties: { ...(schema.properties as object), workspace: WORKSPACE_PARAMETER },
  };
};

export function mcpRoutes({
  db,
  appUrl,
  version,
  request,
  declarations,
  log,
}: {
  db: Database;
  appUrl: string;
  version: string;
  /** The whole app, called in-process: `request("/api/v1/workspaces/…", init)`. */
  request: (path: string, init: RequestInit) => Response | Promise<Response>;
  declarations: Declarations;
  log?: CsrfLog | undefined;
}) {
  const origin = appOrigin(appUrl);
  // Only a well-formed id is repeated in a header: the path is otherwise the caller's text.
  const ownPath = (c: Context) => {
    const id = c.req.param("workspaceId");
    return `/api/v1${MCP_PATH}${id !== undefined && isUuid(id) ? `/${id}` : ""}`;
  };
  // Names the metadata of this address, where OAuth starts (ADR 0119).
  const unauthorized = (c: Context, presented: boolean) =>
    new Response(JSON.stringify({ error: "unauthorized" }), {
      status: 401,
      headers: {
        "content-type": "application/json",
        "www-authenticate": bearerChallenge(origin, ownPath(c), presented),
      },
    });

  const handle = async (c: Context) => {
    // DNS rebinding and foreign pages: a browser always names its origin, other clients don't.
    const from = c.req.header("origin");
    if (from !== undefined && from !== origin) return c.json({ error: "forbidden_origin" }, 403);
    // Stateless: no sessions and no server-sent stream, so nothing to GET or DELETE.
    if (c.req.method !== "POST") {
      c.header("allow", "POST");
      return c.json({ error: "method_not_allowed" }, 405);
    }

    const authorization = c.req.header("authorization") ?? "";
    const secret = bearerToken(c.req.raw.headers);
    const token = secret === null ? null : await resolveToken(db, secret);
    if (!token) return unauthorized(c, secret !== null);

    // What the connection reaches. Only a convenience for listing tools and picking the
    // workspace: the routes check grant, ceiling and role on every call.
    let reached = await tokenWorkspaces(db, token.id);
    const fixed = c.req.param("workspaceId");
    if (fixed !== undefined) {
      reached = reached.filter((w) => isUuid(fixed) && w.id === fixed.toLowerCase());
      // Like a workspace that doesn't exist.
      if (reached.length === 0) return c.json({ error: "not_found" }, 404);
    }

    const server = new Server(
      { name: "leeroy", version },
      { capabilities: { tools: {} }, instructions: INSTRUCTIONS },
    );
    server.setRequestHandler(ListToolsRequestSchema, () => ({
      tools: [
        LIST_WORKSPACES,
        ...visibleTools(new Set(reached.flatMap((w) => w.claims)), declarations()).map((tool) => ({
          name: tool.name,
          description: tool.description,
          inputSchema: toolSchema(tool),
          annotations: {
            readOnlyHint: tool.readOnly,
            ...(tool.idempotent && { idempotentHint: true }),
            ...(tool.destructive && { destructiveHint: true }),
            openWorldHint: false,
          },
        })),
      ],
    }));
    // Every tool is callable, listed or not: a hidden one is refused by its route, not here.
    server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      if (params.name === LIST_WORKSPACES.name) {
        return { content: [{ type: "text", text: JSON.stringify({ workspaces: reached }) }] };
      }
      const tool = TOOLS.find((t) => t.name === params.name);
      if (!tool) throw new McpError(ErrorCode.InvalidParams, `Unknown tool: ${params.name}`);
      const { workspace, ...rest } = params.arguments ?? {};
      const args = tool.input.safeParse(rest);
      if (!args.success) {
        const issues = args.error.issues
          .map((i) => `${i.path.join(".") || "arguments"}: ${i.message}`)
          .join("; ");
        return { isError: true, content: [{ type: "text", text: `invalid_request: ${issues}` }] };
      }
      try {
        const call = internalClient({
          request: (path, init) => request(path, init),
          workspaceId: chooseWorkspace(workspace, reached, fixed !== undefined).id,
          authorization,
        });
        const result = await tool.run(args.data as never, { call, lookup: new Lookup(call) });
        return { content: [{ type: "text", text: JSON.stringify(result) }] };
      } catch (error) {
        if (error instanceof ToolError)
          return { isError: true, content: [{ type: "text", text: error.message }] };
        log?.warn(
          { tool: tool.name, error: error instanceof Error ? error.message : String(error) },
          error instanceof InternalFailure ? "MCP tool: internal call failed" : "MCP tool failed",
        );
        throw new McpError(ErrorCode.InternalError, "Internal error");
      }
    });

    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
    await server.connect(transport);
    return transport.handleRequest(c.req.raw);
  };

  const methods = ["GET", "POST", "PUT", "PATCH", "DELETE"];
  return new Hono().on(methods, MCP_PATH, handle).on(methods, `${MCP_PATH}/:workspaceId`, handle);
}
