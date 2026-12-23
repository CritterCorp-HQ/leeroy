import { createAiClient } from "../ai/client.ts";
import { githubConnections } from "../db/schema.ts";
import { JobWorker } from "../jobs/worker.ts";
import { SecretBox } from "../lib/secret-box.ts";
import { createFakeGitHub } from "../test/fake-github.ts";
import type { createTestDatabase } from "../test/harness.ts";
import { createWorld, json } from "../test/world.ts";
import { GITHUB_EVALUATE_JOB, githubEvaluationJobHandler } from "./evaluation.ts";
import { GITHUB_SYNC_JOB, githubSyncJobHandler, scheduleGitHubSyncs } from "./sync.ts";

export interface TypeInfo {
  id: string;
  name: string;
  statuses: { id: string; name: string; group: string; isDefault: boolean }[];
}
export interface Item {
  id: string;
  identifier: string;
  title: string;
  description: string;
  areaId: string;
  subAreaId: string | null;
  typeId: string;
  statusId: string;
  githubRepoId: string | null;
  github: {
    repository: string;
    number: number;
    url: string;
    authorLogin: string;
    state: string;
    gone: string | null;
  } | null;
}
export interface Entry {
  kind: string;
  actor: { kind: string; name: string };
  body?: string;
  sourceUrl?: string;
  system?: { key: string; params: Record<string, unknown> };
  field?: string;
  to?: unknown;
}
export interface Connection {
  id: string;
  repository: string;
  repoId: string;
  paused: boolean;
  lastSyncAt: string | null;
  lastErrorCode: string | null;
}

const silent = { info() {}, warn() {}, error() {} };

export async function setupGitHub(
  database: Awaited<ReturnType<typeof createTestDatabase>>,
  /** Answers requests that don't go to GitHub (the AI). */
  other?: typeof globalThis.fetch,
) {
  const github = createFakeGitHub();
  const fetch: typeof globalThis.fetch = (input, init) =>
    other && !String(input).startsWith("https://api.github.com/")
      ? other(input, init)
      : github.fetch(input, init);
  const world = await createWorld(database, { fetch });
  const home = `/workspaces/${world.home}`;
  const types = await json<TypeInfo[]>(await world.owner.get(`${home}/work-item-types`));
  const task = types.find((t) => t.name === "Task") as TypeInfo;
  const status = (name: string, type = task) =>
    type.statuses.find((s) => s.name === name) as TypeInfo["statuses"][number];
  const defaultStatus = task.statuses.find((s) => s.isDefault) as TypeInfo["statuses"][number];
  const area = await json<{ id: string }>(
    await world.owner.post(`${home}/areas`, { name: "Homelab", key: "HL" }),
  );
  const repo = github.repository("acme/widgets", 4711);
  const access = await json<{ id: string }>(
    await world.owner.post(`${home}/github/accesses`, { name: "Acme", token: "good-token" }),
  );
  const body = (extra: Record<string, unknown> = {}) => ({
    accessId: access.id,
    repository: "acme/widgets",
    areaId: area.id,
    typeId: task.id,
    statusId: defaultStatus.id,
    completedStatusId: status("Done").id,
    cancelledStatusId: status("Cancelled").id,
    ...extra,
  });
  const connect = async (extra: Record<string, unknown> = {}) => {
    const res = await world.owner.post(`${home}/github/connections`, body(extra));
    if (res.status !== 201) throw new Error(`connect: ${res.status} ${await res.text()}`);
    return json<Connection>(res);
  };

  /** The clock of the worker; syncs are due again after `advance`. */
  let offset = 0;
  const now = () => new Date(Date.now() + offset);
  const secrets = new SecretBox("test-secret-test-secret-test-secret-00");
  const worker = () => {
    const w = new JobWorker({ db: database.db, log: silent, now });
    w.register(
      GITHUB_SYNC_JOB,
      githubSyncJobHandler({ db: database.db, secrets, fetch: github.fetch }),
    );
    w.register(
      GITHUB_EVALUATE_JOB,
      githubEvaluationJobHandler({
        db: database.db,
        ai: createAiClient({ db: database.db, secrets, fetch }),
      }),
    );
    w.every((at) => scheduleGitHubSyncs(database.db, at));
    return w;
  };
  /** Makes every connection due and runs the worker until it is idle. */
  const sync = async () => {
    offset += 1000;
    await database.db.update(githubConnections).set({ nextSyncAt: now() });
    await worker().drain();
  };

  const items = async (query = `areaId=${area.id}`) =>
    json<Item[]>(await world.owner.get(`${home}/work-items?${query}`));
  const item = async (id: string) => json<Item>(await world.owner.get(`${home}/work-items/${id}`));
  const onlyItem = async () => {
    const all = await items();
    if (all.length !== 1) throw new Error(`expected one work item, got ${all.length}`);
    return item((all[0] as Item).id);
  };
  const timeline = async (id: string) =>
    (await json<{ entries: Entry[] }>(await world.owner.get(`${home}/work-items/${id}/timeline`)))
      .entries;
  const connections = async (who = world.owner) =>
    json<Connection[]>(await who.get(`${home}/github/connections`));

  return {
    github,
    repo,
    world,
    home,
    task,
    types,
    status,
    defaultStatus,
    area,
    access,
    body,
    connect,
    sync,
    worker,
    now,
    items,
    item,
    onlyItem,
    timeline,
    connections,
  };
}
export type GitHubWorld = Awaited<ReturnType<typeof setupGitHub>>;
