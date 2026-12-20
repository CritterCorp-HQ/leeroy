import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createTestApp, createTestDatabase } from "../test/harness.ts";
import { demoDataset } from "./dataset.ts";
import { seedDemo } from "./seed.ts";

const TODAY = "2026-08-12";

describe("demo data set", () => {
  it("is the same every time for the same day", () => {
    expect(demoDataset({ today: TODAY })).toEqual(demoDataset({ today: TODAY }));
  });
});

describe("seedDemo", () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;

  beforeEach(async () => {
    database ??= await createTestDatabase();
    await database.reset();
  });
  afterAll(() => database?.close());

  it("loads the data set through the API", async () => {
    const { client } = createTestApp(database.db, { today: () => TODAY });
    const dataset = demoDataset({ today: TODAY });
    // Explicit: the test app shares workspaces, whatever mode the app is in.
    expect(await seedDemo({ db: database.db, client, dataset, singlePerson: false })).toEqual({
      workspaces: 2,
    });

    const owner = client();
    await owner.post("/auth/sign-in/email", dataset.owner);
    const workspaces = (await (await owner.get("/workspaces")).json()) as {
      id: string;
      name: string;
    }[];
    expect(workspaces.map((w) => w.name)).toEqual([dataset.main.name, dataset.second.name]);
    const main = workspaces[0];
    if (!main) throw new Error("no main workspace");

    const members = (await (await owner.get(`/workspaces/${main.id}/members`)).json()) as {
      name: string;
      image: string | null;
    }[];
    expect(members).toHaveLength(4);
    expect(members.filter(({ image }) => image?.includes("/avatar?v="))).toHaveLength(3);
    expect(members).toContainEqual(expect.objectContaining({ name: "Jules", image: null }));
    const invitations = (await (
      await owner.get(`/workspaces/${main.id}/invitations`)
    ).json()) as unknown[];
    expect(invitations).toHaveLength(1);

    // The structure and the work items: archived areas aside, the four areas of the demo.
    const areas = (await (await owner.get(`/workspaces/${main.id}/areas`)).json()) as {
      name: string;
      id: string;
      key: string;
      workItemCount: number;
      subAreas: unknown[];
    }[];
    expect(areas.map((a) => a.key)).toEqual(["DI", "HL", "HA", "HAUS"]);
    expect(areas.every((a) => a.subAreas.length >= 2 && a.workItemCount > 0)).toBe(true);
    const archived = (await (
      await owner.get(`/workspaces/${main.id}/areas?archived=true`)
    ).json()) as { key: string }[];
    expect(archived.map((a) => a.key)).toEqual(["UMZ"]);

    const projects = (await (await owner.get(`/workspaces/${main.id}/projects`)).json()) as {
      name: string;
      status: string;
      counts: { completed: number };
    }[];
    expect(projects.map((p) => [p.name, p.status])).toEqual([
      ["Digitaler Familienplaner", "in_progress"],
    ]);
    expect(projects[0]?.counts.completed).toBeGreaterThan(0);
    const archivedProjects = (await (
      await owner.get(`/workspaces/${main.id}/projects?archived=true`)
    ).json()) as { name: string; status: string }[];
    expect(archivedProjects.map((p) => [p.name, p.status])).toEqual([
      ["Photovoltaik-Erweiterung", "completed"],
    ]);
    // Every relation kind shows up in the demo.
    const hl = areas.find((a) => a.key === "HL") as unknown as { id: string };
    const items = (await (
      await owner.get(`/workspaces/${main.id}/work-items?areaId=${hl.id}`)
    ).json()) as { title: string; childCount: number; childCompletedCount: number }[];
    expect(items.find((i) => i.title === "Backup-Konzept umsetzen")).toMatchObject({
      childCount: 3,
      childCompletedCount: 1,
    });
    const all = (await (
      await owner.get(`/workspaces/${main.id}/work-items?q=Vorgarten`)
    ).json()) as { id: string; title: string }[];
    const issue = all.find((i) => i.title.startsWith("Licht im Vorgarten"));
    const detail = (await (
      await owner.get(`/workspaces/${main.id}/work-items/${issue?.id}`)
    ).json()) as { relations: { kind: string }[] };
    expect(detail.relations.map((r) => r.kind).sort()).toEqual(["duplicated_by", "relates_to"]);

    const views = (await (await owner.get(`/workspaces/${main.id}/views`)).json()) as {
      name: string;
    }[];
    expect(views.map((v) => v.name)).toContain("Homelab-Board");

    // The demo seeds a stream on a work item: several actors, a token, a cascaded change.
    const homelabItems = (await (
      await owner.get(
        `/workspaces/${main.id}/work-items?areaId=${areas.find((a) => a.key === "HL")?.id}`,
      )
    ).json()) as { id: string; title: string }[];
    const washData = homelabItems.find((item) => item.title === "WashData konfigurieren");
    const timeline = (await (
      await owner.get(`/workspaces/${main.id}/work-items/${washData?.id}/timeline`)
    ).json()) as { entries: { actor: { viaToken: string | null }; cascaded: boolean }[] };
    expect(timeline.entries.some((e) => e.actor.viaToken === "Home Assistant")).toBe(true);
    expect(timeline.entries.some((e) => e.cascaded)).toBe(true);
    const first = homelabItems.find((item) => item.title === "Backup-Server einrichten");
    const kinds = (
      (await (
        await owner.get(`/workspaces/${main.id}/work-items/${first?.id}/timeline`)
      ).json()) as { entries: { kind: string }[] }
    ).entries.map((e) => e.kind);
    expect(kinds).toContain("comment");
    expect(kinds).toContain("comment_deleted");

    // An intake with a submission waiting for the worker.
    const intakeList = (await (await owner.get(`/workspaces/${main.id}/intakes`)).json()) as {
      name: string;
      pendingCount: number;
    }[];
    expect(intakeList).toMatchObject([{ name: "Probleme im Homelab", pendingCount: 1 }]);
  }, 30_000);

  it("loads only the owner and the main workspace in single-person mode", async () => {
    const { client } = createTestApp(database.db, { today: () => TODAY, singlePerson: true });
    const dataset = demoDataset({ today: TODAY });
    expect(await seedDemo({ db: database.db, client, dataset, singlePerson: true })).toEqual({
      workspaces: 1,
    });

    const owner = client();
    await owner.post("/auth/sign-in/email", dataset.owner);
    const me = (await (await owner.get("/me")).json()) as {
      workspaces: { id: string; name: string }[];
    };
    expect(me.workspaces.map((w) => w.name)).toEqual([dataset.main.name]);
    const [main] = me.workspaces;
    expect(await (await owner.get(`/workspaces/${main?.id}/areas`)).json()).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: "HL" })]),
    );
  });
});
