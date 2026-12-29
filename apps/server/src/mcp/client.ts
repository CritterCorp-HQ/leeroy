/**
 * How the MCP tools reach the data (ADR 0106): by calling the app's own `/api/v1` routes
 * in-process with the caller's `Authorization` header. Claims, scope, role and 404 semantics are
 * those of REST; nothing here (or in the tools) decides what a token may do.
 */

/** An error the model should read: shown as a tool result with `isError`. */
export class ToolError extends Error {}

/** Something went wrong inside (5xx, unexpected response): a JSON-RPC error without details. */
export class InternalFailure extends Error {}

interface ErrorBody {
  error?: string;
  message?: string;
  claim?: string;
  field?: string;
  type?: { name?: string };
  forbidden?: string[];
  allowed?: string[];
  missing?: string[];
  issues?: { path?: (string | number)[]; message?: string }[];
}

const typeLabel = (body: ErrorBody) => (body.type?.name ? `type "${body.type.name}"` : "the type");

/** The readable message of a refused internal call. */
export function describeFailure(status: number, retryAfter: string | null, body: ErrorBody) {
  const code = body.error ?? `http_${status}`;
  switch (code) {
    case "missing_claim":
      return `missing_claim: the token lacks the claim "${body.claim ?? "?"}" this needs.`;
    case "claim_not_allowed":
      return `claim_not_allowed: this workspace doesn't allow the claim "${body.claim ?? "?"}" for API tokens.`;
    case "scope_too_narrow":
      return "scope_too_narrow: this needs a token for the whole workspace, not one limited to areas.";
    case "not_found":
      return "not_found: not found or outside the token's scope.";
    case "unauthorized":
      return "unauthorized: the token is no longer valid.";
    case "rate_limited":
      return `rate_limited: too many requests for this token, retry in ${retryAfter ?? "a few"} seconds.`;
    case "forbidden":
      return "forbidden: the token's member role doesn't allow this.";
    case "invalid_request": {
      const issues = (body.issues ?? [])
        .map(
          (issue) => `${(issue.path ?? []).join(".") || "request"}: ${issue.message ?? "invalid"}`,
        )
        .join("; ");
      return `invalid_request: ${issues || "the request was not accepted."}`;
    }
    case "invalid_reference":
      return `invalid_reference: ${body.field ?? "a field"}: ${body.message ?? "unknown or not allowed here."}`;
    case "attribute_forbidden": {
      const attributes = body.forbidden?.join(", ");
      if (!attributes) return body.message ? `${code}: ${body.message}` : code;
      const allowed = body.allowed?.length ? ` (it allows: ${body.allowed.join(", ")})` : "";
      return `attribute_forbidden: ${typeLabel(body)} does not allow: ${attributes}${allowed}.`;
    }
    case "missing_required": {
      const attributes = body.missing?.join(", ");
      if (!attributes) return body.message ? `${code}: ${body.message}` : code;
      return `missing_required: ${typeLabel(body)} requires: ${attributes}.`;
    }
    default:
      return body.message ? `${code}: ${body.message}` : code;
  }
}

export interface CallOptions {
  query?: Record<string, string>;
  body?: unknown;
}

/** Calls one internal route; the result is the parsed JSON (`undefined` for 204). */
export type InternalCall = <T = unknown>(
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  path: string,
  options?: CallOptions,
) => Promise<T>;

export function internalClient({
  request,
  workspaceId,
  authorization,
}: {
  request: (path: string, init: RequestInit) => Response | Promise<Response>;
  workspaceId: string;
  authorization: string;
}): InternalCall {
  return async <T>(method: string, path: string, { query, body }: CallOptions = {}) => {
    const search = query ? `?${new URLSearchParams(query)}` : "";
    const headers: Record<string, string> = { authorization };
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await request(`/api/v1/workspaces/${workspaceId}${path}${search}`, {
      method,
      headers,
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    let parsed: unknown;
    try {
      parsed = text === "" ? undefined : JSON.parse(text);
    } catch {
      throw new InternalFailure(`${method} ${path}: not JSON (${res.status})`);
    }
    if (res.ok) return parsed as T;
    if (res.status >= 500) throw new InternalFailure(`${method} ${path}: ${res.status}`);
    throw new ToolError(
      describeFailure(res.status, res.headers.get("retry-after"), (parsed ?? {}) as ErrorBody),
    );
  };
}
