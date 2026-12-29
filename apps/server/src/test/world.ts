/**
 * Test fixture: an owner with a workspace "Home" and a second workspace "Other", plus people with
 * every role in "Home" and an outsider who only belongs to "Other" (for cross-workspace checks).
 */
import { expect } from "vitest";
import type { createTestDatabase, TestClient } from "./harness.ts";
import { createTestApp } from "./harness.ts";

export const json = async <T = Record<string, unknown>>(res: Response) => (await res.json()) as T;

export async function createWorld(
  database: Awaited<ReturnType<typeof createTestDatabase>>,
  {
    today,
    tokenRateLimit,
    fetch,
    proxies,
  }: {
    proxies?: readonly string[] | undefined;
    fetch?: typeof globalThis.fetch | undefined;
    today?: (() => string) | undefined;
    tokenRateLimit?: { limit: number; windowMs: number } | undefined;
  } = {},
) {
  const { app, client, token } = createTestApp(database.db, {
    today,
    tokenRateLimit,
    ...(fetch && { fetch }),
    ...(proxies && { proxies }),
  });
  const owner = client();
  await owner.signUp("owner@example.com", "Olga");
  const home = await json<{ id: string }>(await owner.post("/workspaces", { name: "Home" }));
  const other = await json<{ id: string }>(await owner.post("/workspaces", { name: "Other" }));

  async function join(workspaceId: string, role: "editor" | "viewer", email: string) {
    const invite = await json<{ url: string }>(
      await owner.post(`/workspaces/${workspaceId}/invitations`, { role }),
    );
    const person = client();
    const res = await person.post(`/invitations/${invite.url.split("/").pop()}/sign-up`, {
      name: email.split("@")[0],
      email,
      password: "correct horse battery",
    });
    expect(res.status).toBe(201);
    return person;
  }

  return {
    app,
    token,
    owner,
    home: home.id,
    other: other.id,
    editor: await join(home.id, "editor", "editor@example.com"),
    viewer: await join(home.id, "viewer", "viewer@example.com"),
    /** Member of "Other" only. */
    outsider: (await join(other.id, "viewer", "outsider@example.com")) as TestClient,
  };
}

export type World = Awaited<ReturnType<typeof createWorld>>;

/** Creates an API token with one grant for the workspace at `path` (`/workspaces/<id>`). */
export const createToken = (
  who: TestClient,
  path: string,
  {
    name,
    claims,
    areaIds,
    expiresInDays,
  }: {
    name: string;
    claims: readonly string[];
    areaIds: string[] | null;
    expiresInDays: number | null;
  },
) =>
  who.post("/account/api-tokens", {
    name,
    grants: [{ workspaceId: path.split("/")[2], claims, areaIds }],
    expiresInDays,
  });
