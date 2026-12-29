import { eq } from "drizzle-orm";
import type { SessionUser } from "../auth/middleware.ts";
import type { ResolvedToken } from "../auth/tokens.ts";
import type { Database } from "../db/client.ts";
import { apiTokens } from "../db/schema.ts";

export const ACTOR_KINDS = ["member", "intake", "ai", "system", "github"] as const;
export type ActorKind = (typeof ACTOR_KINDS)[number];

/** Who made a change; names are snapshots (ADR 0108). */
export interface Actor {
  kind: ActorKind;
  userId: string | null;
  apiTokenId: string | null;
  intakeId: string | null;
  name: string;
  apiTokenName: string | null;
  /** The identity the token acted under (ADR 0118), snapshot of its name. */
  identityName: string | null;
}

/** Shown for changes without an acting workspace member. */
export const SYSTEM_ACTOR_NAME = "Leeroy";

export const systemActor = (): Actor => ({
  kind: "system",
  userId: null,
  apiTokenId: null,
  intakeId: null,
  name: SYSTEM_ACTOR_NAME,
  apiTokenName: null,
  identityName: null,
});

/** The AI as an actor: its field changes are ordinary activity of "AI" (ADR 0108). */
export const aiActor = (): Actor => ({
  kind: "ai",
  userId: null,
  apiTokenId: null,
  intakeId: null,
  name: "AI",
  apiTokenName: null,
  identityName: null,
});

export const githubActor = (): Actor => ({
  kind: "github",
  userId: null,
  apiTokenId: null,
  intakeId: null,
  name: "GitHub",
  apiTokenName: null,
  identityName: null,
});

/** The member of a request, and the API token it came through, if any. */
export async function memberActor(
  db: Pick<Database, "select">,
  user: Pick<SessionUser, "id" | "name">,
  token?: Pick<ResolvedToken, "id">,
): Promise<Actor> {
  let apiTokenName: string | null = null;
  let identityName: string | null = null;
  if (token) {
    const [row] = await db
      .select({ name: apiTokens.name, identityName: apiTokens.identityName })
      .from(apiTokens)
      .where(eq(apiTokens.id, token.id));
    apiTokenName = row?.name ?? null;
    identityName = row?.identityName ?? null;
  }
  return {
    kind: "member",
    userId: user.id,
    apiTokenId: token?.id ?? null,
    intakeId: null,
    name: user.name,
    apiTokenName,
    identityName,
  };
}
