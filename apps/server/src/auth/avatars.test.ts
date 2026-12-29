import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createTestDatabase, TestClient } from "../test/harness.ts";
import { createToken, createWorld, json } from "../test/world.ts";

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
beforeEach(() => database.reset());
afterAll(() => database.close());

const avatar = (name: string) => readFile(new URL(`../demo/avatars/${name}.webp`, import.meta.url));
const payload = (bytes: Buffer) => ({ image: bytes.toString("base64") });

it("validates the JSON base64 payload, image signature and decoded byte limit", async () => {
  const { editor } = await createWorld(database);
  const put = (body: unknown) => editor.put("/account/avatar", body);
  expect((await put({})).status).toBe(400);
  expect((await put({ image: "not base64!" })).status).toBe(400);
  expect((await put(payload(Buffer.from("<svg/>")))).status).toBe(400);
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const limit = Buffer.alloc(256 * 1024);
  png.copy(limit);
  expect((await put(payload(limit))).status).toBe(200);
  expect((await put(payload(Buffer.concat([limit, Buffer.alloc(1)])))).status).toBe(413);
  expect((await put(payload(Buffer.alloc(350 * 1024)))).status).toBe(413);
  expect((await put(payload(Buffer.from([255, 216, 255, 224])))).status).toBe(200);
});

it("serves current pictures to self and shared workspace sessions with versioned caching", async () => {
  const { app, editor, viewer, outsider, home, token } = await createWorld(database);
  const visitor = new TestClient(app);
  const webp = await avatar("fox");
  const upload = await editor.put("/account/avatar", payload(webp));
  expect(upload.status, await upload.clone().text()).toBe(200);
  const { image } = await json<{ image: string }>(upload);
  const { user } = await json<{ user: { id: string; image: string } }>(await editor.get("/me"));
  expect(user.image).toBe(image);
  expect(image).toMatch(new RegExp(`^/api/users/${user.id}/avatar\\?v=\\d+$`));
  const path = image.slice(4);
  expect((await visitor.get(path)).status).toBe(401);
  expect((await outsider.get(path)).status).toBe(404);

  for (const person of [editor, viewer]) {
    const res = await person.get(path);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/webp");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    expect(Buffer.from(await res.arrayBuffer())).toEqual(webp);
  }
  for (const collection of ["members", "assignees"]) {
    expect(await json(await viewer.get(`/workspaces/${home}/${collection}`))).toContainEqual(
      expect.objectContaining({ userId: user.id, image }),
    );
  }
  const minted = await createToken(editor, `/workspaces/${home}`, {
    name: "Automation",
    claims: ["work_items:read"],
    areaIds: null,
    expiresInDays: null,
  });
  expect(minted.status).toBe(201);
  const credentials = await json<{ token: string }>(minted);
  const api = token(credentials.token);
  for (const collection of ["members", "assignees"]) {
    const response = await api.get(`/workspaces/${home}/${collection}`);
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain(image);
  }
  const bearer = new TestClient(app, { headers: { authorization: `Bearer ${credentials.token}` } });
  expect((await bearer.get(path)).status).toBe(401);
  const replacement = await avatar("otter");
  const changed = await json<{ image: string }>(
    await editor.put("/account/avatar", payload(replacement)),
  );
  expect(changed.image).not.toBe(image);
  for (const url of [path, path.split("?")[0] ?? ""]) {
    const response = await viewer.get(url);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-cache");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(replacement);
  }
  expect((await outsider.get(path)).status).toBe(404);
  const current = await viewer.get(changed.image.slice(4));
  expect(current.status).toBe(200);
  expect(current.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
  expect((await editor.delete("/account/avatar")).status).toBe(204);
  expect((await viewer.get(changed.image.slice(4))).status).toBe(404);
  expect(await json(await editor.get("/me"))).toMatchObject({ user: { image: null } });
});
