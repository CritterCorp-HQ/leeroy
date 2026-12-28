/**
 * References to work items in Markdown text (ADR 0114): the remark plugin that finds them and the
 * link they are shown as. Only the plain identifier is stored; it is resolved here.
 */
import { findReferences, workItemIdFromUrl } from "@leeroy/core";
import { Anchor, Text, Tooltip } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { useWorkspaceId } from "../routes/workspaces.tsx";
import { ok, StatusIcon, useWorkItemTypes } from "../structure/shared.tsx";
import { Identifier } from "./identifier.tsx";
import { useOpenItem } from "./relations.tsx";

/** As much of mdast as the plugin touches. */
interface Node {
  type: string;
  value?: string;
  url?: string;
  children?: Node[];
  data?: { hName: string; hProperties: Record<string, string> };
}

/** Text in these is never replaced. */
const SKIPPED = new Set(["link", "linkReference", "inlineCode", "code", "html", "definition"]);

const reference = (ref: string, text: string): Node => ({
  type: "workItemReference",
  data: { hName: "span", hProperties: { "data-work-item": ref } },
  children: [{ type: "text", value: text }],
});

function split(value: string): Node[] {
  const nodes: Node[] = [];
  let end = 0;
  for (const match of findReferences(value)) {
    if (match.start > end) nodes.push({ type: "text", value: value.slice(end, match.start) });
    nodes.push(reference(match.identifier, match.identifier));
    end = match.end;
  }
  if (end < value.length) nodes.push({ type: "text", value: value.slice(end) });
  return nodes;
}

/** Marks identifiers, and bare URLs of work items of this workspace, as references. */
export function remarkWorkItemReferences(options: { origin: string; workspaceId: string }) {
  const visit = (node: Node) => {
    if (!node.children) return;
    node.children = node.children.flatMap((child) => {
      if (child.type === "text") return split(child.value ?? "");
      const [only] = child.children ?? [];
      // A bare URL is a link whose text is its address.
      if (child.type === "link" && child.children?.length === 1 && only?.value === child.url) {
        const id = workItemIdFromUrl(child.url ?? "", options.origin, options.workspaceId);
        return id ? [reference(id, child.url ?? "")] : [child];
      }
      if (!SKIPPED.has(child.type)) visit(child);
      return [child];
    });
  };
  return (tree: unknown) => visit(tree as Node);
}

interface Resolved {
  ref: string;
  id: string;
  identifier: string;
  title: string;
  typeId: string;
  statusId: string;
  archived: boolean;
}

const BATCH = 500;
const isIdentifier = (ref: string) => ref.length <= 20;

type Waiting = { ref: string; done: (item: Resolved | null) => void; fail: (e: unknown) => void };
const queues = new Map<string, Waiting[]>();

/** Collects the references asked for in one tick, so that a text needs one request. */
function load(workspaceId: string, ref: string, fetch: (refs: string[]) => Promise<Resolved[]>) {
  return new Promise<Resolved | null>((done, fail) => {
    let queue = queues.get(workspaceId);
    if (!queue) {
      const waiting: Waiting[] = [];
      queue = waiting;
      queues.set(workspaceId, waiting);
      setTimeout(async () => {
        queues.delete(workspaceId);
        for (let from = 0; from < waiting.length; from += BATCH) {
          const part = waiting.slice(from, from + BATCH);
          try {
            const found = await fetch(part.map((w) => w.ref));
            for (const w of part) w.done(found.find((f) => f.ref === w.ref) ?? null);
          } catch (error) {
            for (const w of part) w.fail(error);
          }
        }
      });
    }
    queue.push({ ref, done, fail });
  });
}

/** Resolves one reference; those asked for together share a request. */
export function referenceQuery(workspaceId: string, target: string, t: TFunction) {
  return {
    queryKey: ["workspaces", workspaceId, "work-items", "reference", target],
    staleTime: 30_000,
    queryFn: () =>
      load(workspaceId, target, async (refs) =>
        ok(
          await api.workspaces[":workspaceId"]["work-item-references"].$post({
            param: { workspaceId },
            json: {
              identifiers: refs.filter(isIdentifier),
              ids: refs.filter((ref) => !isIdentifier(ref)),
            },
          }),
          t,
        ),
      ),
  };
}

/** A reference as a link: status and identifier, the rest on hover. Unknown ones stay text. */
export function WorkItemReference({
  target,
  children,
}: {
  /** An identifier or, from a URL, an id. */
  target: string;
  children: React.ReactNode;
}) {
  const { t } = useTranslation();
  const workspaceId = useWorkspaceId();
  const types = useWorkItemTypes();
  const open = useOpenItem();
  const found = useQuery(referenceQuery(workspaceId, target, t));
  const item = found.data;
  if (!item) return <>{children}</>;
  const type = types.data?.find((x) => x.id === item.typeId);
  const status = type?.statuses.find((s) => s.id === item.statusId);
  const details = [status?.name, type?.name, item.archived && t("references.archived")]
    .filter(Boolean)
    .join(" · ");
  return (
    <Tooltip
      multiline
      maw={320}
      events={{ hover: true, focus: true, touch: false }}
      label={
        <>
          <Text size="xs" fw={600}>
            {item.title}
          </Text>
          <Text size="xs">{details}</Text>
        </>
      }
    >
      <Anchor
        href={`/workspaces/${workspaceId}/work-items/${item.id}`}
        fz="inherit"
        style={{ whiteSpace: "nowrap" }}
        onClick={(event) => {
          // Modified clicks are the browser's: a new tab or window.
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          open(item.id);
        }}
      >
        {status && (
          <span style={{ display: "inline-block", marginRight: 4, verticalAlign: "-1px" }}>
            <StatusIcon status={status} />
          </span>
        )}
        <Identifier value={item.identifier} />
      </Anchor>
    </Tooltip>
  );
}
