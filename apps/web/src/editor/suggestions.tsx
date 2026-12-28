/**
 * What the workspace adds to the editor: resolves the references and names the mentions in the
 * text, and suggests work items and members while typing.
 */

import { nameMatches } from "@leeroy/core";
import { Group, Text } from "@mantine/core";
import { useDebouncedValue } from "@mantine/hooks";
import type { Ctx } from "@milkdown/kit/ctx";
import type { EditorView } from "@milkdown/kit/prose/view";
import { keepPreviousData, useQueries, useQuery } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { createRoot } from "react-dom/client";
import { useTranslation } from "react-i18next";
import { api } from "../api.ts";
import { MemberOption } from "../mentions/member-option.tsx";
import { type Member as MentionedMember, useMyId } from "../mentions/mention.tsx";
import {
  ok,
  StatusIcon,
  TypeIcon,
  useAreas,
  useMembers,
  useWorkItemTypes,
} from "../structure/shared.tsx";
import { Identifier } from "../work-items/identifier.tsx";
import { referenceQuery } from "../work-items/references.tsx";
import { type MentionStore, mentionType } from "./mention-node.ts";
import { type ReferenceStore, referencesIn, type ShownReference } from "./reference-plugin.ts";
import { SuggestionList } from "./suggestion-list.tsx";
import { findMentionTrigger, findReferenceTrigger, type Trigger } from "./triggers.ts";

const MAX_SUGGESTIONS = 20;

/** The trigger at the cursor, with document positions and where to show the list. */
interface Open extends Trigger {
  kind: "reference" | "mention";
  end: number;
  top: number;
  left: number;
}

type Item = { id: string; hit: Suggestion } | { id: string; member: MentionedMember };

interface Suggestion {
  id: string;
  identifier: string;
  title: string;
  typeId: string;
  statusId: string;
  areaId: string;
}

function triggerAt(view: EditorView, keys: string[], box: HTMLElement): Open | null {
  const { $from, empty, from } = view.state.selection;
  if (!empty || !$from.parent.isTextblock || $from.parent.type.spec.code) return null;
  if ($from.marks().some((m) => m.type.name === "inlineCode" || m.type.name === "link"))
    return null;
  const before = $from.parent.textBetween(0, $from.parentOffset, "\0", "\0");
  const reference = findReferenceTrigger(before, keys);
  const mention = findMentionTrigger(before);
  // The one typed last, so that a name can follow a `#` and the other way around.
  const isMention = !!mention && (!reference || mention.start > reference.start);
  const found = isMention ? mention : reference;
  if (!found) return null;
  const start = $from.start() + found.start;
  let top = 0;
  let left = 0;
  try {
    const at = view.coordsAtPos(start);
    const frame = box.getBoundingClientRect();
    top = at.bottom - frame.top + 4;
    left = Math.max(0, Math.min(at.left - frame.left, frame.width - 360));
  } catch {
    // No layout to measure (tests).
  }
  const kind = isMention ? "mention" : "reference";
  return { kind, query: found.query, start, end: from, top, left };
}

export default function Suggestions({
  ctx,
  view,
  box,
  store,
  mentions,
  workspaceId,
  excludeId,
}: {
  ctx: Ctx;
  view: EditorView;
  /** Around the text: keys are taken here before the editor sees them. */
  box: HTMLElement;
  store: ReferenceStore;
  mentions: MentionStore;
  workspaceId: string;
  excludeId: string | undefined;
}) {
  const { t } = useTranslation();
  const listId = useId();
  const types = useWorkItemTypes();
  const areas = useAreas();
  const members = useMembers();
  const myId = useMyId();
  const notAMember = t("mentions.notAMember");
  useEffect(() => {
    Object.assign(mentions, { members: members.data, myId, notAMember });
    for (const redraw of mentions.redraw) redraw();
  }, [mentions, members.data, myId, notAMember]);
  const [targets, setTargets] = useState<string[]>([]);
  const [open, setOpen] = useState<Open | null>(null);
  const [active, setActive] = useState(0);
  // Where the list was closed for good: by Escape or by picking.
  const [dismissed] = useState<{ at: number | null }>({ at: null });

  const keys = (areas.data ?? []).map((a) => a.key);

  store.listener = (current, previous) => {
    const changed = !previous?.doc.eq(current.state.doc);
    if (changed) {
      const next = [...new Set(referencesIn(current.state.doc, workspaceId).map((r) => r.target))];
      setTargets((old) => (old.join() === next.join() ? old : next));
    }
    if (!previous || (!changed && previous.selection.eq(current.state.selection))) return;
    const found = current.hasFocus() ? triggerAt(current, keys, box) : null;
    if (!found) {
      dismissed.at = null;
      setOpen(null);
    } else if (found.start !== dismissed.at) {
      // Only typing opens the list, not moving the cursor into an identifier.
      setOpen((old) => (changed || old?.start === found.start ? found : null));
      if (changed) setActive(0);
    }
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, for the text as it is
  useEffect(() => {
    store.listener?.(view, null);
    return () => {
      store.listener = null;
    };
  }, []);

  const resolved = useQueries({
    queries: targets.map((target) => referenceQuery(workspaceId, target, t)),
  });
  const shown = new Map<string, ShownReference>();
  targets.forEach((target, index) => {
    const item = resolved[index]?.data;
    if (!item) return;
    const type = types.data?.find((x) => x.id === item.typeId);
    const status = type?.statuses.find((s) => s.id === item.statusId);
    shown.set(target, {
      identifier: item.identifier,
      href: `/workspaces/${workspaceId}/work-items/${item.id}`,
      title: item.title,
      details: [status?.name, type?.name, item.archived && t("references.archived")]
        .filter(Boolean)
        .join(" · "),
      iconKey: status ? `${status.group}-${status.color}` : "",
      renderIcon: (into) => {
        if (!status) return () => {};
        const root = createRoot(into);
        root.render(<StatusIcon status={status} />);
        // Not while React may be rendering.
        return () => queueMicrotask(() => root.unmount());
      },
    });
  });
  const signature = JSON.stringify(
    [...shown].map(([k, v]) => [k, v.identifier, v.title, v.details, v.iconKey]),
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: redraw when what is shown changed
  useEffect(() => {
    store.resolved = shown;
    view.dispatch(view.state.tr.setMeta("references", true));
  }, [signature]);

  const [query] = useDebouncedValue(open?.kind === "reference" ? open.query : "", 150);
  // `LR-` and `LR-4` list the area's work items; anything else is searched by the server.
  const prefix = /^([A-Za-z][A-Za-z0-9]{1,4})-\d*$/.exec(query)?.[1]?.toUpperCase();
  const area = areas.data?.find((a) => a.key === prefix);
  const found = useQuery({
    queryKey: [
      "workspaces",
      workspaceId,
      "work-items",
      "suggest",
      area ? area.id : query,
      excludeId ?? null,
    ],
    enabled: open?.kind === "reference" && query !== "",
    staleTime: 30_000,
    placeholderData: keepPreviousData,
    queryFn: async () =>
      ok(
        await api.workspaces[":workspaceId"]["work-items"].$get({
          param: { workspaceId },
          query: {
            ...(area ? { areaId: area.id } : { q: query }),
            ...(excludeId && { excludeId }),
          },
        }),
        t,
      ) as Promise<Suggestion[]>,
  });
  const hits =
    open?.kind === "reference" && query !== ""
      ? (found.data ?? [])
          .filter((x) => !area || x.identifier.startsWith(query.toUpperCase()))
          .slice(0, MAX_SUGGESTIONS)
      : [];
  // Members are here already, so they filter with every key.
  const people =
    open?.kind === "mention"
      ? (members.data ?? []).filter((m) => nameMatches(m.name, open.query))
      : [];
  const items: Item[] = [
    ...hits.map((hit) => ({ id: hit.id, hit })),
    ...people.map((member) => ({ id: member.userId, member })),
  ];
  const listed = open !== null && items.length > 0;
  const index = Math.min(active, items.length - 1);

  const close = () => {
    dismissed.at = open?.start ?? null;
    setOpen(null);
  };
  const pick = (item: Item) => {
    if (!open) return;
    dismissed.at = open.start;
    setOpen(null);
    const tr = view.state.tr;
    if ("hit" in item) tr.insertText(item.hit.identifier, open.start, open.end);
    else
      tr.replaceWith(
        open.start,
        open.end,
        mentionType(ctx).create({ userId: item.member.userId, label: `@${item.member.name}` }),
      );
    view.dispatch(tr.scrollIntoView());
    view.focus();
  };

  useEffect(() => {
    if (!listed) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing) return;
      const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
      const item = items[index];
      if (step) setActive((index + step + items.length) % items.length);
      else if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey && item)
        pick(item);
      else if (event.key === "Escape") close();
      else return;
      event.preventDefault();
      event.stopPropagation();
    };
    box.addEventListener("keydown", onKey, true);
    return () => box.removeEventListener("keydown", onKey, true);
  });
  useEffect(() => {
    if (!listed) return;
    const text = view.dom;
    // The last one keeps Escape from closing a surrounding dialog.
    text.setAttribute("aria-controls", listId);
    text.setAttribute("aria-activedescendant", `${listId}-${index}`);
    text.setAttribute("data-mantine-stop-propagation", "true");
    return () => {
      for (const name of [
        "aria-controls",
        "aria-activedescendant",
        "data-mantine-stop-propagation",
      ])
        text.removeAttribute(name);
    };
  }, [listed, index, listId, view]);

  if (!listed) return null;
  return (
    <SuggestionList
      id={listId}
      label={t(open.kind === "mention" ? "mentions.suggestions" : "references.suggestions")}
      items={items}
      active={index}
      position={{ top: open.top, left: open.left }}
      onPick={pick}
    >
      {(item) => {
        if (!("hit" in item)) return <MemberOption member={item.member} />;
        const type = types.data?.find((x) => x.id === item.hit.typeId);
        const status = type?.statuses.find((s) => s.id === item.hit.statusId);
        return (
          <Group gap="xs" wrap="nowrap">
            {type && <TypeIcon type={type} />}
            <Text size="xs" style={{ flexShrink: 0 }}>
              <Identifier value={item.hit.identifier} />
            </Text>
            <Text size="sm" truncate style={{ flex: 1, minWidth: 0 }}>
              {item.hit.title}
            </Text>
            {status && <StatusIcon status={status} />}
          </Group>
        );
      }}
    </SuggestionList>
  );
}
