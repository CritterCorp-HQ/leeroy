/**
 * Loads the demo data set (dataset.ts) into an empty instance. Everything goes through the API,
 * so the data obeys the same rules as data a person enters. Only what the API cannot do (e.g.
 * state an import or a background job would leave) is written directly through `db`.
 */
import type { Database } from "../db/client.ts";
import type { DemoDataset, DemoWorkspace } from "./dataset.ts";

/** What the seed needs from a client: requests to `/api/…` with a session. */
export interface ApiClient {
  request(method: string, path: string, body?: unknown): Promise<Response>;
}

interface FetchApp {
  request(
    input: string,
    init: RequestInit,
    env: { incoming: { socket: { remoteAddress: string } } },
  ): Response | Promise<Response>;
}

/** A browser-like client with a cookie jar that talks to the app in-process (no HTTP server). */
export class InProcessClient implements ApiClient {
  readonly #app: FetchApp;
  readonly #origin: string;
  readonly #cookies = new Map<string, string>();

  constructor(app: FetchApp, appUrl: string) {
    this.#app = app;
    this.#origin = new URL(appUrl).origin;
  }

  async request(method: string, path: string, body?: unknown): Promise<Response> {
    const headers: Record<string, string> = { origin: this.#origin };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (this.#cookies.size > 0) {
      headers.cookie = [...this.#cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    }
    const res = await this.#app.request(
      `/api${path}`,
      { method, headers, ...(body !== undefined && { body: JSON.stringify(body) }) },
      { incoming: { socket: { remoteAddress: "127.0.0.1" } } },
    );
    for (const line of res.headers.getSetCookie()) {
      const [pair = ""] = line.split(";");
      const eq = pair.indexOf("=");
      const value = pair.slice(eq + 1);
      if (value === "") this.#cookies.delete(pair.slice(0, eq));
      else this.#cookies.set(pair.slice(0, eq), value);
    }
    return res;
  }
}

async function call<T = Record<string, unknown>>(
  client: ApiClient,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const res = await client.request(method, path, body);
  if (!res.ok) {
    throw new Error(
      `demo seed: ${method} ${path} → ${res.status} ${await res.text()}\n${JSON.stringify(body)}`,
    );
  }
  return (await res.json()) as T;
}

export interface SeedSummary {
  workspaces: number;
}

export async function seedDemo({
  db,
  client,
  dataset,
  today,
  log = () => {},
}: {
  db: Database;
  /** A fresh, logged-out client per call (owner, partner). */
  client: () => ApiClient;
  dataset: DemoDataset;
  today: string;
  log?: (message: string) => void;
}): Promise<SeedSummary> {
  const owner = client();
  await call(owner, "POST", "/auth/sign-up/email", dataset.owner);

  const main = await seedWorkspace({ db, client: owner, workspace: dataset.main, today, log });
  await seedWorkspace({ db, client: owner, workspace: dataset.second, today, log });

  const invite = await call<{ url: string }>(owner, "POST", `/workspaces/${main.id}/invitations`, {
    role: "editor",
  });
  const partner = client();
  await call(partner, "POST", `/invitations/${invite.url.split("/").pop()}/sign-up`, {
    ...dataset.partner,
  });
  // The structure comes last: its work items are assigned to both members.
  const userId = async (who: ApiClient) =>
    (await call<{ user: { id: string } }>(who, "GET", "/me")).user.id;
  await seedStructure({
    client: owner,
    workspaceId: main.id,
    workspace: dataset.main,
    users: { owner: await userId(owner), partner: await userId(partner) },
    log,
  });
  await call(owner, "POST", `/workspaces/${main.id}/invitations`, dataset.invitation);

  return { workspaces: 2 };
}

interface TypeInfo {
  id: string;
  name: string;
  statuses: { id: string; name: string }[];
  weightScale: { steps: { id: string; label: string }[] } | null;
}

/** Creates one workspace; the app's domain data for it is loaded here. */
async function seedWorkspace({
  client,
  workspace,
  log,
}: {
  db: Database;
  client: ApiClient;
  workspace: DemoWorkspace;
  today: string;
  log: (message: string) => void;
}): Promise<{ id: string }> {
  log(`workspace ${workspace.name}`);
  return call<{ id: string }>(client, "POST", "/workspaces", { name: workspace.name });
}

/** Areas, labels and work items of a workspace (everything except the assignees). */
export async function seedStructure({
  client,
  workspaceId,
  workspace,
  users,
  log = () => {},
}: {
  client: ApiClient;
  workspaceId: string;
  workspace: DemoWorkspace;
  users: { owner: string; partner: string };
  log?: (message: string) => void;
}) {
  const base = `/workspaces/${workspaceId}`;
  const types = await call<TypeInfo[]>(client, "GET", `${base}/work-item-types`);

  const labelIds = new Map<string, string>();
  for (const label of workspace.labels ?? []) {
    const made = await call<{ id: string }>(client, "POST", `${base}/labels`, label);
    labelIds.set(label.name, made.id);
  }

  const projectIds = new Map<string, string>();
  for (const project of workspace.projects ?? []) {
    const { start, target, archived: _archived, ...fields } = project;
    const made = await call<{ id: string }>(client, "POST", `${base}/projects`, {
      ...fields,
      ...(start && { startDate: start }),
      ...(target && { targetDate: target }),
    });
    projectIds.set(project.name, made.id);
  }

  const areaIds = new Map<string, string>();
  const subAreaIds = new Map<string, string>();
  for (const area of workspace.areas ?? []) {
    const { subAreas, archived: _archived, ...fields } = area;
    const made = await call<{ id: string }>(client, "POST", `${base}/areas`, fields);
    areaIds.set(area.key, made.id);
    for (const name of subAreas) {
      const sub = await call<{ id: string }>(client, "POST", `${base}/areas/${made.id}/sub-areas`, {
        name,
      });
      subAreaIds.set(`${area.key}/${name}`, sub.id);
    }
  }
  log(`${areaIds.size} areas`);

  const itemIds = new Map<string, string>();
  for (const item of workspace.workItems ?? []) {
    const type = types.find((t) => t.name === (item.type ?? "Task"));
    if (!type) throw new Error(`demo seed: no type ${item.type}`);
    const status = item.status ? type.statuses.find((s) => s.name === item.status) : undefined;
    if (item.status && !status) throw new Error(`demo seed: no status ${item.status}`);
    const weight = item.weight
      ? type.weightScale?.steps.find((s) => s.label === item.weight)
      : undefined;
    const made = await call<{ id: string }>(client, "POST", `${base}/work-items`, {
      areaId: areaIds.get(item.area),
      title: item.title,
      typeId: type.id,
      ...(status && { statusId: status.id }),
      ...(item.subArea && { subAreaId: subAreaIds.get(`${item.area}/${item.subArea}`) }),
      ...(item.project && { projectId: projectIds.get(item.project) }),
      ...(item.assignee && { assigneeId: users[item.assignee] }),
      ...(item.priority && { priority: item.priority }),
      ...(weight && { weightStepId: weight.id }),
      ...(item.labels && { labelIds: item.labels.map((name) => labelIds.get(name)) }),
      ...(item.description && { description: item.description }),
      ...(item.start && { startDate: item.start }),
      ...(item.due && { dueDate: item.due }),
    });
    itemIds.set(item.title, made.id);
  }
  const idOf = (title: string) => {
    const found = itemIds.get(title);
    if (!found) throw new Error(`demo seed: no work item ${title}`);
    return found;
  };
  for (const item of workspace.workItems ?? []) {
    if (item.parent) {
      await call(client, "PATCH", `${base}/work-items/${idOf(item.title)}`, {
        parentId: idOf(item.parent),
      });
    }
    for (const relation of item.relations ?? []) {
      await call(
        client,
        "PUT",
        `${base}/work-items/${idOf(item.title)}/relations/${idOf(relation.to)}`,
        { kind: relation.kind },
      );
    }
  }
  log(`${workspace.workItems?.length ?? 0} work items`);

  // Archived last: an archived area is read-only.
  for (const project of workspace.projects ?? []) {
    if (project.archived) {
      await call(client, "PATCH", `${base}/projects/${projectIds.get(project.name)}`, {
        archived: true,
      });
    }
  }
  for (const area of workspace.areas ?? []) {
    if (area.archived) {
      await call(client, "PATCH", `${base}/areas/${areaIds.get(area.key)}`, { archived: true });
    }
  }
}
