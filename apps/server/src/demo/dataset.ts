/**
 * The demo data set (docs/development.md#demo-instance). Pure and deterministic: the same `today`
 * gives the same data, and every date is relative to it, so a fresh seed always looks current.
 * `seed.ts` loads it through the API.
 *
 * An app adds its domain data per workspace here (and loads it in `seed.ts`) instead of clicking
 * data together for screenshots or reviews.
 */
import { ME, type StatusGroup, type ViewDisplay, type WorkItemFilter } from "@leeroy/core";

export interface DemoLabel {
  name: string;
  color?: string;
}

export interface DemoScale {
  name: string;
  unit?: string;
  steps: { label: string; value?: number }[];
}

/** A custom type; its statuses are the standard set renamed and regrouped, in this order. */
export interface DemoType {
  name: string;
  icon: string;
  color: string;
  description?: string;
  statuses: {
    name: string;
    group: "backlog" | "unstarted" | "started" | "completed" | "cancelled";
  }[];
  /** Attribute rules; weight is forbidden because the type has no scale. */
  attributes?: Record<string, "required" | "allowed" | "forbidden">;
}

export interface DemoArea {
  name: string;
  key: string;
  emoji: string;
  color?: string;
  description?: string;
  /** Archived after its work items were created. */
  archived?: boolean;
  subAreas: string[];
  /** Names of the types the area allows; default all. */
  allowedTypes?: string[];
  /** Type name → name of the scale the area uses for it. */
  scaleOverrides?: Record<string, string>;
}

export interface DemoProject {
  name: string;
  status: "backlog" | "planned" | "in_progress" | "paused" | "completed" | "cancelled";
  emoji?: string;
  color?: string;
  description?: string;
  start?: string;
  target?: string;
  /** Archived after its work items were put in. */
  archived?: boolean;
}

export interface DemoMilestone {
  /** Key of its area. */
  area: string;
  /** Without one the milestone is the whole area's. */
  subArea?: string;
  name: string;
  status?: "backlog" | "planned" | "in_progress" | "paused" | "completed" | "cancelled";
  description?: string;
  start?: string;
  target?: string;
}

export interface DemoWorkItem {
  /** Key of its area. */
  area: string;
  title: string;
  /** Name of a type; default task. */
  type?: string;
  /** Name of a status of that type; default its first. */
  status?: string;
  subArea?: string;
  /** Name of a project of the workspace. */
  project?: string;
  /** Name of a milestone of its area. */
  milestone?: string;
  assignee?: "owner" | "partner";
  priority?: "urgent" | "high" | "medium" | "low" | "none";
  /** Step label of the scale the type has in the area (Small, Medium, Large, 5, 16, …). */
  weight?: string;
  labels?: string[];
  description?: string;
  start?: string;
  due?: string;
  /** Title of its parent work item. */
  parent?: string;
  /** Archived after everything else is set (needs a completed or cancelled status). */
  archived?: boolean;
  /** Relations to other work items (by title), set after all work items exist. */
  relations?: { kind: "blocks" | "relates_to" | "duplicate_of"; to: string }[];
}

export interface DemoWorkspace {
  name: string;
  scales?: DemoScale[];
  types?: DemoType[];
  /** Attribute rules of existing types (by name). */
  typeRules?: { type: string; attributes: Record<string, "required" | "allowed" | "forbidden"> }[];
  labels?: DemoLabel[];
  areas?: DemoArea[];
  projects?: DemoProject[];
  milestones?: DemoMilestone[];
  workItems?: DemoWorkItem[];
  views?: DemoView[];
}

/** A saved view; the filter names areas by key and labels by name, `me` is whoever looks. */
export interface DemoView {
  name: string;
  filter: Omit<WorkItemFilter, "areaIds" | "labelIds"> & { areas?: string[]; labels?: string[] };
  display?: Partial<ViewDisplay>;
}

export interface DemoPerson {
  name: string;
  email: string;
  password: string;
}

export interface DemoDataset {
  /** Owner of the instance and of both workspaces. */
  owner: DemoPerson;
  /** Joins the main workspace as an editor (not in single-person mode). */
  partner: DemoPerson;
  /** An open invitation to the main workspace (not in single-person mode). */
  invitation: { email: string; role: "viewer" };
  /** In single-person mode: the owner's only workspace. */
  main: DemoWorkspace;
  /** Not in single-person mode. */
  second: DemoWorkspace;
}

const OPEN: StatusGroup[] = ["backlog", "unstarted", "started"];

export const DEMO_LOGIN = { email: "demo@example.com", password: "demo-demo-demo" } as const;

// --- Dates ("YYYY-MM-DD", UTC calendar arithmetic) ------------------------------------------

const parse = (date: string) => new Date(`${date}T00:00:00Z`);
const format = (date: Date) => date.toISOString().slice(0, 10);

export function addDays(date: string, days: number): string {
  const d = parse(date);
  d.setUTCDate(d.getUTCDate() + days);
  return format(d);
}

/** The whole data set for `today`. */
export function demoDataset({ today }: { today: string }): DemoDataset {
  const day = (offset: number) => addDays(today, offset);
  return {
    owner: { name: "Alex", ...DEMO_LOGIN },
    partner: { name: "Sam", email: "sam@example.com", password: DEMO_LOGIN.password },
    invitation: { email: "oma.ilse@example.com", role: "viewer" },
    main: {
      name: "Zuhause",
      scales: [
        {
          name: "Fibonacci",
          unit: "SP",
          steps: [1, 2, 3, 5, 8, 13, 21].map((value) => ({ label: String(value), value })),
        },
        {
          name: "Stunden",
          unit: "h",
          steps: [1, 2, 4, 8, 16].map((value) => ({ label: String(value), value })),
        },
      ],
      types: [
        {
          name: "Anschaffung",
          icon: "IconShoppingCart",
          color: "teal",
          description: "Etwas, das erst verglichen und gekauft werden muss.",
          statuses: [
            { name: "Idee", group: "backlog" },
            { name: "Vergleichen", group: "started" },
            { name: "Bestellt", group: "started" },
            { name: "Angekommen", group: "completed" },
            { name: "Verworfen", group: "cancelled" },
          ],
          attributes: { weight: "forbidden", dueDate: "allowed" },
        },
      ],
      typeRules: [{ type: "Issue", attributes: { description: "required" } }],
      labels: [
        { name: "Hardware", color: "teal" },
        { name: "Software", color: "indigo" },
        { name: "Sicherheit", color: "red" },
        { name: "Einkauf", color: "yellow" },
        { name: "Familie" },
      ],
      areas: [
        {
          name: "Digitale Infrastruktur",
          key: "DI",
          emoji: "🌐",
          color: "blue",
          description:
            "Alles, was **online** läuft: Mail, DNS und die Webserver.\n\n- Domains und Zertifikate\n- Backups der Server",
          subAreas: ["Mail", "DNS", "Webserver"],
          allowedTypes: ["Task", "Issue", "Epic"],
          scaleOverrides: { Task: "Fibonacci", Epic: "Fibonacci" },
        },
        {
          name: "Homelab",
          key: "HL",
          emoji: "🖥️",
          color: "teal",
          description: "Server im Keller, Netzwerk und alles, was darauf läuft.",
          subAreas: ["Backup", "Monitoring"],
          allowedTypes: ["Task", "Issue", "Epic"],
          scaleOverrides: { Task: "Stunden" },
        },
        {
          name: "Hausautomatisierung",
          key: "HA",
          emoji: "💡",
          color: "yellow",
          subAreas: ["Licht", "Heizung", "Sensoren"],
          allowedTypes: ["Task", "Issue", "Anschaffung"],
        },
        {
          name: "Haus",
          key: "HAUS",
          emoji: "🏠",
          color: "orange",
          subAreas: ["Garten", "Küche", "Werkstatt"],
          allowedTypes: ["Task", "Issue", "Anschaffung"],
        },
        { name: "Umzug", key: "UMZ", emoji: "📦", archived: true, subAreas: [] },
      ],
      projects: [
        {
          name: "Digitaler Familienplaner",
          status: "in_progress",
          emoji: "📅",
          color: "violet",
          description:
            "Ein gemeinsamer **Familienkalender** auf einem Tablet in der Küche.\n\n- Termine aus dem eigenen Kalenderserver\n- Anzeige, wer gerade zu Hause ist",
          start: day(-20),
          target: day(25),
        },
        {
          name: "Photovoltaik-Erweiterung",
          status: "completed",
          emoji: "☀️",
          color: "yellow",
          start: day(-120),
          target: day(-60),
          archived: true,
        },
      ],
      milestones: [
        {
          area: "HL",
          name: "Homelab 2.0",
          status: "in_progress",
          description: "Alles, was vor dem Sommerurlaub **stabil laufen** soll.",
          start: day(-14),
          target: day(30),
        },
        {
          area: "HL",
          subArea: "Backup",
          name: "Backups stehen",
          status: "planned",
          target: day(12),
        },
        { area: "HL", name: "Homelab 1.0", status: "completed", target: day(-90) },
      ],
      views: [
        {
          name: "Diese Woche fällig",
          filter: { dueDate: { preset: "this_week" }, statusGroups: OPEN },
          display: { groupBy: "area", orderBy: "due_date", showEmptyGroups: false },
        },
        {
          name: "Meine offenen Work Items",
          filter: { assigneeIds: [ME], statusGroups: OPEN },
          display: { groupBy: "priority", showEmptyGroups: false },
        },
        {
          name: "Homelab-Board",
          filter: { areas: ["HL"] },
          display: { layout: "board", groupBy: "status" },
        },
        {
          name: "Hausautomatisierung offen",
          filter: { areas: ["HA"], statusGroups: OPEN },
          display: { layout: "board", groupBy: "status_group" },
        },
        { name: "Blockiert", filter: { blocked: true }, display: { subItems: "nested" } },
      ],
      workItems: [
        {
          area: "HL",
          title: "Backup-Server einrichten",
          milestone: "Backups stehen",
          status: "In Progress",
          subArea: "Backup",
          assignee: "owner",
          priority: "high",
          weight: "16",
          labels: ["Hardware", "Software"],
          description:
            "Ein zweiter Rechner nimmt nächtlich die Backups an.\n\n- [x] Festplatten bestellen\n- [ ] Borg einrichten\n- [ ] Wiederherstellung testen",
          start: day(-5),
          due: day(9),
        },
        {
          area: "HL",
          title: "WashData konfigurieren",
          milestone: "Homelab 2.0",
          status: "Todo",
          subArea: "Monitoring",
          assignee: "partner",
          priority: "medium",
          weight: "2",
          labels: ["Software"],
          due: day(-2),
        },
        {
          area: "HL",
          title: "Alarm bei vollem Datenträger",
          milestone: "Homelab 2.0",
          subArea: "Monitoring",
          priority: "low",
          weight: "1",
        },
        {
          area: "HL",
          title: "Netzwerkschrank neu verkabeln",
          type: "Epic",
          status: "Backlog",
          weight: "Large",
          labels: ["Hardware"],
        },
        {
          area: "HL",
          title: "Altes NAS aussortieren",
          milestone: "Homelab 2.0",
          status: "Done",
          subArea: "Backup",
          assignee: "owner",
          labels: ["Hardware"],
        },
        {
          area: "HL",
          title: "Router-Firmware aktualisieren",
          status: "Cancelled",
          archived: true,
          labels: ["Sicherheit"],
        },
        {
          area: "HAUS",
          title: "Zweites Solarmodul",
          type: "Anschaffung",
          project: "Photovoltaik-Erweiterung",
          status: "Bestellt",
          assignee: "partner",
          priority: "high",
          labels: ["Hardware", "Einkauf", "Familie"],
          due: day(14),
        },
        {
          area: "HAUS",
          title: "Werkbankleuchte",
          type: "Anschaffung",
          status: "Vergleichen",
          subArea: "Werkstatt",
          priority: "low",
          labels: ["Einkauf"],
        },
        {
          area: "HA",
          title: "Licht im Vorgarten ist nicht angegangen",
          type: "Issue",
          status: "Investigating",
          subArea: "Licht",
          assignee: "owner",
          priority: "urgent",
          description: "Gestern Abend blieb das Licht dunkel, obwohl der Bewegungsmelder auslöste.",
          labels: ["Hardware"],
        },
        {
          area: "HA",
          title: "Heizungssteuerung zeigt falsche Temperatur",
          description:
            "Das Display im Flur zeigt 3 Grad mehr als das Thermometer daneben. Vielleicht wie bei HA-1.",
          type: "Issue",
          subArea: "Heizung",
          priority: "medium",
        },
        {
          area: "HA",
          title: "Szenen für den Abend anlegen",
          status: "Backlog",
          subArea: "Licht",
          weight: "Medium",
          labels: ["Familie"],
        },
        {
          area: "HA",
          title: "Zigbee-Stick umziehen",
          status: "Done",
          subArea: "Sensoren",
          assignee: "owner",
        },
        {
          area: "HAUS",
          title: "Hochbeet bauen",
          status: "Todo",
          subArea: "Garten",
          assignee: "partner",
          weight: "Large",
          labels: ["Familie", "Einkauf"],
          start: day(3),
          due: day(21),
        },
        {
          area: "HAUS",
          title: "Werkstatt aufräumen",
          subArea: "Werkstatt",
          priority: "low",
          weight: "Medium",
        },
        {
          area: "HAUS",
          title: "Wasserhahn in der Küche tropft",
          description: "Der Hahn tropft auch bei geschlossenem Hebel, vor allem nachts.",
          type: "Issue",
          status: "New",
          subArea: "Küche",
          priority: "high",
        },
        {
          area: "HAUS",
          title: "Regal in der Werkstatt montieren",
          status: "In Progress",
          subArea: "Werkstatt",
          assignee: "owner",
          weight: "Small",
          due: day(2),
        },
        {
          area: "DI",
          title: "Zertifikate erneuern",
          status: "Todo",
          subArea: "Webserver",
          assignee: "owner",
          priority: "high",
          weight: "2",
          labels: ["Sicherheit"],
          due: day(6),
        },
        {
          area: "DI",
          title: "SPF- und DKIM-Einträge prüfen",
          subArea: "Mail",
          priority: "medium",
          labels: ["Sicherheit"],
        },
        {
          area: "DI",
          title: "Mails kommen verspätet an",
          description: "Mails von einem Anbieter brauchen teils über eine Stunde.",
          type: "Issue",
          status: "Resolved",
          subArea: "Mail",
          assignee: "partner",
        },
        {
          area: "DI",
          title: "DNS zu einem anderen Anbieter umziehen",
          type: "Epic",
          status: "In Progress",
          subArea: "DNS",
          assignee: "owner",
          weight: "13",
          labels: ["Software"],
        },
        {
          area: "HAUS",
          title: "Tablet-Halterung in der Küche montieren",
          project: "Digitaler Familienplaner",
          status: "Todo",
          subArea: "Küche",
          assignee: "owner",
          priority: "medium",
          weight: "Small",
          due: day(10),
        },
        {
          area: "HAUS",
          title: "Tablet für den Familienplaner kaufen",
          project: "Digitaler Familienplaner",
          status: "Done",
          assignee: "partner",
          labels: ["Einkauf"],
        },
        {
          area: "HA",
          title: "Anwesenheitserkennung einrichten",
          project: "Digitaler Familienplaner",
          status: "In Progress",
          subArea: "Sensoren",
          assignee: "owner",
          priority: "high",
          weight: "Medium",
        },
        {
          area: "HA",
          title: "Kalenderanzeige auf dem Tablet",
          project: "Digitaler Familienplaner",
          status: "Todo",
          weight: "Medium",
          due: day(18),
        },
        {
          area: "HA",
          title: "Terminerinnerungen als Benachrichtigung",
          project: "Digitaler Familienplaner",
          status: "Backlog",
          priority: "low",
        },
        {
          area: "HL",
          title: "Kalenderserver (CalDAV) aufsetzen",
          project: "Digitaler Familienplaner",
          status: "Done",
          assignee: "owner",
          weight: "4",
          labels: ["Software"],
        },
        {
          area: "HL",
          title: "CalDAV-Konten für die Familie anlegen",
          project: "Digitaler Familienplaner",
          status: "In Progress",
          assignee: "partner",
          weight: "2",
        },
        {
          area: "HL",
          title: "Kalenderserver ins Backup aufnehmen",
          project: "Digitaler Familienplaner",
          status: "Backlog",
          subArea: "Backup",
          priority: "medium",
        },
        {
          area: "HL",
          title: "Backup-Konzept umsetzen",
          type: "Epic",
          status: "In Progress",
          subArea: "Backup",
          assignee: "owner",
          priority: "high",
        },
        {
          area: "HL",
          title: "Restic auf dem NAS einrichten",
          status: "Done",
          subArea: "Backup",
          parent: "Backup-Konzept umsetzen",
        },
        {
          area: "DI",
          title: "Mailserver ins Backup aufnehmen",
          subArea: "Mail",
          parent: "Backup-Konzept umsetzen",
        },
        {
          area: "HL",
          title: "Backup-Überwachung einrichten",
          subArea: "Monitoring",
          parent: "Backup-Konzept umsetzen",
        },
        {
          area: "HAUS",
          title: "Wechselrichter-Firmware aktualisieren",
          status: "In Progress",
          assignee: "owner",
          relations: [{ kind: "blocks", to: "Zweites Solarmodul" }],
        },
        {
          area: "HA",
          title: "Bewegungsmelder im Vorgarten tauschen",
          status: "Todo",
          subArea: "Sensoren",
          relations: [{ kind: "relates_to", to: "Licht im Vorgarten ist nicht angegangen" }],
        },
        {
          area: "HA",
          title: "Lampe im Vorgarten bleibt aus",
          description: "Gleicher Fehler wie beim Licht im Vorgarten, vermutlich dasselbe Problem.",
          type: "Issue",
          status: "Not a problem",
          subArea: "Licht",
          relations: [{ kind: "duplicate_of", to: "Licht im Vorgarten ist nicht angegangen" }],
        },
        { area: "UMZ", title: "Kartons beschriften", status: "Done" },
        { area: "UMZ", title: "Nachsendeauftrag stellen", status: "Cancelled" },
      ],
    },
    second: { name: "Verein" },
  };
}
