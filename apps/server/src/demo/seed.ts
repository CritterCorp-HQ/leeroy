/**
 * Loads the demo data set (dataset.ts) into an empty instance. Everything goes through the API,
 * so the data obeys the same rules as data a person enters. Only what the API cannot do (e.g.
 * state an import or a background job would leave) is written directly through `db`.
 */
import { readFile } from "node:fs/promises";
import { DEFAULT_DISPLAY, SINGLE_PERSON_MODE, STATUS_GROUP_COLORS } from "@leeroy/core";
import { and, eq, sql } from "drizzle-orm";
import type { Database } from "../db/client.ts";
import { activityEntries, comments, labels, statuses, workItems } from "../db/schema.ts";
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
      {
        method,
        headers,
        ...(body !== undefined && { body: JSON.stringify(body) }),
      },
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
  return (res.status === 204 ? undefined : await res.json()) as T;
}

export interface SeedSummary {
  workspaces: number;
}

export async function seedDemo({
  db,
  client,
  dataset,
  log = () => {},
  singlePerson = SINGLE_PERSON_MODE,
}: {
  db: Database;
  /** A fresh, logged-out client per call (owner, partner). */
  client: () => ApiClient;
  dataset: DemoDataset;
  log?: (message: string) => void;
  /** Single-person mode: only the owner and the main workspace (docs/platform.md). */
  singlePerson?: boolean;
}): Promise<SeedSummary> {
  const owner = client();
  const userId = async (who: ApiClient) =>
    (await call<{ user: { id: string } }>(who, "GET", "/me")).user.id;
  await call(owner, "POST", "/auth/sign-up/email", dataset.owner);

  const setAvatar = async (person: ApiClient, filename: string) => {
    const bytes = await readFile(new URL(`./avatars/${filename}.webp`, import.meta.url));
    await call(person, "PUT", "/account/avatar", { image: bytes.toString("base64") });
  };
  await setAvatar(owner, "fox");

  if (singlePerson) {
    // The account's workspace exists as soon as the app asks for it; the demo names it.
    const me = await call<{ workspaces: { id: string }[] }>(owner, "GET", "/me");
    const own = me.workspaces[0];
    if (!own) throw new Error("demo seed: no workspace in single-person mode");
    await call(owner, "PATCH", `/workspaces/${own.id}`, { name: dataset.main.name });
    log(`workspace ${dataset.main.name}`);
    await seedStructure({
      client: owner,
      workspaceId: own.id,
      workspace: dataset.main,
      users: { owner: await userId(owner) },
      log,
    });
    await seedActivity({ db, owner, partner: owner, workspaceId: own.id, dataset });
    await seedIntake({ owner, workspaceId: own.id });
    return { workspaces: 1 };
  }

  const main = await createWorkspace(owner, dataset.main, log);
  const second = await createWorkspace(owner, dataset.second, log);

  const invite = await call<{ url: string }>(owner, "POST", `/workspaces/${main.id}/invitations`, {
    role: "editor",
  });
  const partner = client();
  await call(partner, "POST", `/invitations/${invite.url.split("/").pop()}/sign-up`, {
    ...dataset.partner,
  });
  await setAvatar(partner, "otter");
  for (const person of [
    { name: "Mika", email: "mika@example.com", avatar: "rabbit" },
    { name: "Jules", email: "jules@example.com" },
  ]) {
    const link = await call<{ url: string }>(owner, "POST", `/workspaces/${main.id}/invitations`, {
      role: "viewer",
    });
    const member = client();
    await call(member, "POST", `/invitations/${link.url.split("/").pop()}/sign-up`, {
      name: person.name,
      email: person.email,
      password: dataset.partner.password,
    });
    if (person.avatar) await setAvatar(member, person.avatar);
  }
  // The structure comes last: its work items are assigned to both members.
  await seedStructure({
    client: owner,
    workspaceId: main.id,
    workspace: dataset.main,
    users: { owner: await userId(owner), partner: await userId(partner) },
    log,
  });
  await call(owner, "POST", `/workspaces/${main.id}/invitations`, dataset.invitation);
  await seedActivity({ db, owner, partner, workspaceId: main.id, dataset });
  await seedIntake({ owner, workspaceId: main.id });
  await seedTokens({ db, owner, mainId: main.id, secondId: second.id, dataset });

  return { workspaces: 2 };
}

/** API tokens (ADR 0117): one reaching both workspaces, limited by the second one's ceiling. */
async function seedTokens({
  db,
  owner,
  mainId,
  secondId,
  dataset,
}: {
  db: Database;
  owner: ApiClient;
  mainId: string;
  secondId: string;
  dataset: DemoDataset;
}) {
  const read = ["work_items:read", "structure:read", "config:read"];
  const write = [...read, "work_items:write"];
  const claude = await call<{ id: string }>(owner, "POST", "/account/api-tokens", {
    name: "Claude Code",
    expiresInDays: 90,
    grants: [
      { workspaceId: mainId, claims: write, areaIds: null },
      { workspaceId: secondId, claims: write, areaIds: null },
    ],
  });
  await call(owner, "POST", "/account/api-tokens", {
    name: "Home Assistant",
    expiresInDays: null,
    grants: [{ workspaceId: mainId, claims: ["work_items:write"], areaIds: null }],
  });
  await call(owner, "PUT", `/workspaces/${secondId}/api-tokens/ceiling`, { claims: read });
  // It acts as "Claude" (ADR 0118) and has asked a question.
  await call(owner, "PUT", `/account/api-tokens/${claude.id}/identity`, {
    identity: { name: "Claude", picture: { kind: "icon", icon: "robot" } },
  });
  const me = await call<{ user: { id: string } }>(owner, "GET", "/me");
  const [item] = await db
    .select({ id: workItems.id })
    .from(workItems)
    .where(eq(workItems.workspaceId, mainId))
    .orderBy(workItems.createdAt, workItems.number)
    .limit(1);
  if (!item) return;
  await db.insert(comments).values({
    workspaceId: mainId,
    workItemId: item.id,
    actorKind: "member",
    userId: me.user.id,
    apiTokenId: claude.id,
    actorName: dataset.owner.name,
    apiTokenName: "Claude Code",
    identityName: "Claude",
    body: "Soll das Backup auch die Fotos vom alten NAS übernehmen?",
  });
}

interface Step {
  id: string;
  label: string;
}
interface TypeInfo {
  id: string;
  name: string;
  statuses: { id: string; name: string }[];
  weightScale: { id: string; steps: Step[] } | null;
}
interface ScaleInfo {
  id: string;
  name: string;
  steps: Step[];
}

/** Creates and logs a demo workspace. */
function createWorkspace(
  client: ApiClient,
  workspace: DemoWorkspace,
  log: (message: string) => void,
): Promise<{ id: string }> {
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
  users: { owner: string; partner?: string };
  log?: (message: string) => void;
}) {
  const base = `/workspaces/${workspaceId}`;

  // Weight scales and custom types first; the areas choose among them.
  for (const scale of workspace.scales ?? []) {
    await call(client, "POST", `${base}/weight-scales`, {
      name: scale.name,
      unit: scale.unit ?? "",
      steps: scale.steps.map((step) => ({ label: step.label, value: step.value ?? null })),
    });
  }
  for (const type of workspace.types ?? []) {
    const made = await call<TypeInfo>(client, "POST", `${base}/work-item-types`, {
      name: type.name,
      icon: type.icon,
      color: type.color,
      ...(type.description && { description: type.description }),
      ...(type.attributes && { attributes: type.attributes }),
    });
    // The standard statuses (Backlog … Cancelled) are renamed and regrouped into the type's own.
    for (const [index, status] of type.statuses.entries()) {
      const standard = made.statuses[index];
      if (!standard) throw new Error(`demo seed: too many statuses for ${type.name}`);
      await call(client, "PATCH", `${base}/work-item-types/${made.id}/statuses/${standard.id}`, {
        ...status,
        color: STATUS_GROUP_COLORS[status.group],
      });
    }
  }
  let types = await call<TypeInfo[]>(client, "GET", `${base}/work-item-types`);
  for (const rule of workspace.typeRules ?? []) {
    const type = types.find((t) => t.name === rule.type);
    if (!type) throw new Error(`demo seed: no type ${rule.type}`);
    await call(client, "PATCH", `${base}/work-item-types/${type.id}`, {
      attributes: rule.attributes,
    });
  }
  const scales = await call<ScaleInfo[]>(client, "GET", `${base}/weight-scales`);
  types = await call<TypeInfo[]>(client, "GET", `${base}/work-item-types`);
  const typeId = (name: string) => {
    const found = types.find((t) => t.name === name);
    if (!found) throw new Error(`demo seed: no type ${name}`);
    return found.id;
  };
  /** The scale a type has in an area, by the area's override and else the type's own. */
  const effectiveScale = new Map<string, ScaleInfo | undefined>();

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
    if (area.allowedTypes || area.scaleOverrides) {
      await call(client, "PATCH", `${base}/areas/${made.id}`, {
        ...(area.allowedTypes && { allowedTypeIds: area.allowedTypes.map(typeId) }),
        ...(area.scaleOverrides && {
          weightScaleOverrides: Object.fromEntries(
            Object.entries(area.scaleOverrides).map(([type, scale]) => [
              typeId(type),
              scales.find((s) => s.name === scale)?.id,
            ]),
          ),
        }),
      });
    }
    for (const type of types) {
      const own = type.weightScale ? scales.find((s) => s.id === type.weightScale?.id) : undefined;
      const override = area.scaleOverrides?.[type.name];
      effectiveScale.set(
        `${area.key}/${type.name}`,
        override ? scales.find((s) => s.name === override) : own,
      );
    }
    for (const name of subAreas) {
      const sub = await call<{ id: string }>(client, "POST", `${base}/areas/${made.id}/sub-areas`, {
        name,
      });
      subAreaIds.set(`${area.key}/${name}`, sub.id);
    }
  }
  log(`${areaIds.size} areas`);

  const milestoneIds = new Map<string, string>();
  for (const { area, subArea, start, target, ...fields } of workspace.milestones ?? []) {
    const made = await call<{ id: string }>(client, "POST", `${base}/milestones`, {
      ...fields,
      areaId: areaIds.get(area),
      ...(subArea && { subAreaId: subAreaIds.get(`${area}/${subArea}`) }),
      ...(start && { startDate: start }),
      ...(target && { targetDate: target }),
    });
    milestoneIds.set(`${area}/${fields.name}`, made.id);
  }

  const itemIds = new Map<string, string>();
  for (const item of workspace.workItems ?? []) {
    const type = types.find((t) => t.name === (item.type ?? "Task"));
    if (!type) throw new Error(`demo seed: no type ${item.type}`);
    const status = item.status ? type.statuses.find((s) => s.name === item.status) : undefined;
    if (item.status && !status) throw new Error(`demo seed: no status ${item.status}`);
    const weight = item.weight
      ? effectiveScale.get(`${item.area}/${type.name}`)?.steps.find((s) => s.label === item.weight)
      : undefined;
    if (item.weight && !weight)
      throw new Error(`demo seed: no weight ${item.weight} for ${item.title}`);
    const made = await call<{ id: string }>(client, "POST", `${base}/work-items`, {
      areaId: areaIds.get(item.area),
      title: item.title,
      typeId: type.id,
      ...(status && { statusId: status.id }),
      ...(item.subArea && { subAreaId: subAreaIds.get(`${item.area}/${item.subArea}`) }),
      ...(item.project && { projectId: projectIds.get(item.project) }),
      ...(item.milestone && { milestoneId: milestoneIds.get(`${item.area}/${item.milestone}`) }),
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
  for (const item of workspace.workItems ?? []) {
    if (item.archived) await call(client, "POST", `${base}/work-items/${idOf(item.title)}/archive`);
  }
  log(`${workspace.workItems?.length ?? 0} work items`);

  for (const view of workspace.views ?? []) {
    const { areas: areaKeys, labels: labelNames, ...filter } = view.filter;
    await call(client, "POST", `${base}/views`, {
      name: view.name,
      filter: {
        ...filter,
        ...(areaKeys && { areaIds: areaKeys.map((key) => areaIds.get(key)) }),
        ...(labelNames && { labelIds: labelNames.map((name) => labelIds.get(name)) }),
      },
      display: { ...DEFAULT_DISPLAY, ...view.display },
    });
  }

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

/**
 * A believable stream on two work items: both members, a change through an API token and a
 * cascaded change. The changes go through the API; time is moved between the steps, so they
 * neither merge nor all happen "now".
 */
async function seedActivity({
  db,
  owner,
  partner,
  workspaceId,
  dataset,
}: {
  db: Database;
  owner: ApiClient;
  partner: ApiClient;
  workspaceId: string;
  dataset: DemoDataset;
}) {
  const base = `/workspaces/${workspaceId}`;
  const idOf = async (title: string) => {
    const [row] = await db
      .select({ id: workItems.id, typeId: workItems.typeId })
      .from(workItems)
      .where(and(eq(workItems.workspaceId, workspaceId), eq(workItems.title, title)));
    if (!row) throw new Error(`demo seed: no work item ${title}`);
    return row;
  };
  const statusId = async (typeId: string, name: string) => {
    const [row] = await db
      .select({ id: statuses.id })
      .from(statuses)
      .where(and(eq(statuses.typeId, typeId), eq(statuses.name, name)));
    if (!row) throw new Error(`demo seed: no status ${name}`);
    return row.id;
  };
  const labelId = async (name: string) => {
    const [row] = await db
      .select({ id: labels.id })
      .from(labels)
      .where(and(eq(labels.workspaceId, workspaceId), eq(labels.name, name)));
    if (!row) throw new Error(`demo seed: no label ${name}`);
    return row.id;
  };
  /** Moves all activity of the workspace back in time. */
  const shift = (hours: number) =>
    db
      .update(activityEntries)
      .set({
        createdAt: sql`${activityEntries.createdAt} - ${`${hours} hours`}::interval`,
        touchedAt: sql`${activityEntries.touchedAt} - ${`${hours} hours`}::interval`,
      })
      .where(eq(activityEntries.workspaceId, workspaceId));

  const first = await idOf("Backup-Server einrichten");
  const second = await idOf("WashData konfigurieren");
  const patch = (who: ApiClient, id: string, body: Record<string, unknown>) =>
    call(who, "PATCH", `${base}/work-items/${id}`, body);

  await shift(72);
  await patch(partner, first.id, { priority: "urgent" });
  await shift(20);
  await patch(owner, second.id, { statusId: await statusId(second.typeId, "In Progress") });
  await shift(5);
  await patch(partner, second.id, {
    labelIds: [await labelId("Software"), await labelId("Hardware")],
  });
  await shift(3);
  await patch(owner, first.id, { priority: "high" });
  await shift(2);
  // A change through an API token, which the seed can't make with a session.
  await db.insert(activityEntries).values({
    workspaceId,
    workItemId: second.id,
    kind: "change",
    field: "priority",
    fromValue: "medium",
    toValue: "high",
    actorKind: "member",
    actorName: dataset.owner.name,
    apiTokenName: "Home Assistant",
  });
  await shift(1);
  // Comments, one of them deleted after its first hour (only the fact stays).
  const comment = (who: ApiClient, id: string, body: string) =>
    call<{ id: string }>(who, "POST", `${base}/work-items/${id}/comments`, { body });
  await comment(owner, first.id, "Die Platten sind bestellt, **Lieferung nächste Woche**.");
  const slip = await comment(partner, first.id, "Wo steht eigentlich das Passwort?");
  await comment(partner, second.id, "Läuft jetzt, ich beobachte es noch ein paar Tage.");
  await db
    .update(comments)
    .set({ createdAt: sql`${comments.createdAt} - interval '3 hours'` })
    .where(eq(comments.workspaceId, workspaceId));
  await call(owner, "DELETE", `${base}/comments/${slip.id}`);
  await comment(partner, first.id, "Borg ist eingerichtet, Wiederherstellung teste ich morgen.");
  await shift(1);
  // A cascaded change: a label that was on both work items is deleted.
  const retired = await call<{ id: string }>(owner, "POST", `${base}/labels`, {
    name: "Veraltet",
  });
  await patch(partner, first.id, {
    labelIds: [await labelId("Hardware"), await labelId("Software"), retired.id],
  });
  await patch(partner, second.id, {
    labelIds: [await labelId("Hardware"), await labelId("Software"), retired.id],
  });
  await shift(1);
  await call(owner, "DELETE", `${base}/labels/${retired.id}`);
}

/**
 * A form intake on the homelab area, with a submission that waits for the job worker (it runs
 * with the demo server), so the first start shows what comes in through an intake.
 */
async function seedIntake({ owner, workspaceId }: { owner: ApiClient; workspaceId: string }) {
  const base = `/workspaces/${workspaceId}`;
  const areas = await call<{ id: string; key: string }[]>(owner, "GET", `${base}/areas`);
  const types = await call<TypeInfo[]>(owner, "GET", `${base}/work-item-types`);
  const issue = types.find((t) => t.name === "Issue") ?? types[0];
  const home = areas.find((a) => a.key === "HL");
  if (!issue || !home) return;
  const made = await call<{ token: string }>(owner, "POST", `${base}/intakes`, {
    name: "Probleme im Homelab",
    areaId: home.id,
    typeId: issue.id,
    statusId: issue.statuses[0]?.id,
    formTitle: "Problem melden",
    formEmoji: "🛠️",
    formExplanation: "Etwas im **Homelab** funktioniert nicht? Beschreibe kurz, was du siehst.",
    nameMode: "optional",
    emailMode: "optional",
  });
  await call(owner, "POST", `/intake/${made.token}`, {
    title: "WLAN im Arbeitszimmer bricht ab",
    text: "Seit gestern Abend, vor allem wenn der Staubsauger läuft.",
    name: "Oma Ilse",
  });
}
