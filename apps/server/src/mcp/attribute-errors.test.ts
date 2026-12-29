import { API_CLAIMS } from "@leeroy/core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDatabase } from "../test/harness.ts";
import { createToken, createWorld, json } from "../test/world.ts";
import { describeFailure } from "./client.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.close());
beforeEach(() => database.reset());

/** "Issue" has no weight scale (weight forbidden) and, here, also forbids the due date. */
async function setup() {
  const world = await createWorld(database);
  const home = `/workspaces/${world.home}`;
  const patch = async (path: string, body: unknown) => {
    const res = await world.owner.patch(`${home}${path}`, body);
    expect(res.status, await res.clone().text()).toBe(200);
  };
  const types = await json<{ id: string; name: string }[]>(
    await world.owner.get(`${home}/work-item-types`),
  );
  const issue = types.find((t) => t.name === "Issue") as { id: string };
  await patch(`/work-item-types/${issue.id}`, { attributes: { dueDate: "forbidden" } });
  const area = await world.owner.post(`${home}/areas`, { name: "Homelab", key: "HL" });
  expect(area.status).toBe(201);
  const minted = await createToken(world.owner, home, {
    name: "AI",
    claims: [...API_CLAIMS],
    areaIds: null,
    expiresInDays: null,
  });
  const { token } = await json<{ token: string }>(minted);
  const call = async (name: string, args: Record<string, unknown>) => {
    const res = await world.app.request("/api/v1/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    const body = await json<{
      result?: { isError?: boolean; content?: { text: string }[] };
      error?: unknown;
    }>(res);
    expect(body.error).toBeUndefined();
    return { isError: body.result?.isError === true, text: body.result?.content?.[0]?.text ?? "" };
  };
  return { patch, issue, call };
}

const ALLOWED = "description, assignee, startDate, priority, labels";

describe("attribute errors through MCP", () => {
  it("names the type, every forbidden attribute and the allowed ones on create", async () => {
    const { call } = await setup();
    const res = await call("create_work_item", {
      area: "HL",
      type: "Issue",
      title: "Many",
      priority: "high",
      dueDate: "2026-12-24",
      weight: "Large",
    });
    expect(res).toEqual({
      isError: true,
      text: `attribute_forbidden: type "Issue" does not allow: dueDate, weight (it allows: ${ALLOWED}).`,
    });
  });

  it("names the type, every forbidden attribute and the allowed ones on update", async () => {
    const { call } = await setup();
    const created = await call("create_work_item", { area: "HL", type: "Issue", title: "T" });
    expect(created.isError).toBe(false);
    const res = await call("update_work_item", {
      item: "HL-1",
      priority: "high",
      dueDate: "2026-12-24",
      weight: "Large",
    });
    expect(res).toEqual({
      isError: true,
      text: `attribute_forbidden: type "Issue" does not allow: dueDate, weight (it allows: ${ALLOWED}).`,
    });
    const single = await call("update_work_item", { item: "HL-1", dueDate: "2026-12-24" });
    expect(single.text).toBe(
      `attribute_forbidden: type "Issue" does not allow: dueDate (it allows: ${ALLOWED}).`,
    );
  });

  it("names the type and the missing attributes", async () => {
    const { call, patch, issue } = await setup();
    await patch(`/work-item-types/${issue.id}`, {
      attributes: { description: "required", labels: "required" },
    });
    const res = await call("create_work_item", { area: "HL", type: "Issue", title: "Bare" });
    expect(res).toEqual({
      isError: true,
      text: 'missing_required: type "Issue" requires: description, labels.',
    });
  });
});

describe("describeFailure", () => {
  it("falls back gracefully when the body lacks the details", () => {
    expect(describeFailure(422, null, { error: "attribute_forbidden", message: "No." })).toBe(
      "attribute_forbidden: No.",
    );
    expect(describeFailure(422, null, { error: "missing_required" })).toBe("missing_required");
    expect(
      describeFailure(422, null, { error: "attribute_forbidden", forbidden: ["a", "b"] }),
    ).toBe("attribute_forbidden: the type does not allow: a, b.");
  });
});
