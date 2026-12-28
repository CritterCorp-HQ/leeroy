/** The formatted editor: Milkdown with a toolbar and a popup at links. Loaded on demand. */

import { ActionIcon, Anchor, Button, Group, Menu, Paper, Text, TextInput } from "@mantine/core";
import { editorViewCtx, editorViewOptionsCtx } from "@milkdown/kit/core";
import type { Ctx } from "@milkdown/kit/ctx";
import {
  createCodeBlockCommand,
  imageSchema,
  liftListItemCommand,
  linkSchema,
  listItemSchema,
  sanitizeLinkHref,
  toggleEmphasisCommand,
  toggleInlineCodeCommand,
  toggleStrongCommand,
  turnIntoTextCommand,
  wrapInBlockquoteCommand,
  wrapInBulletListCommand,
  wrapInHeadingCommand,
  wrapInOrderedListCommand,
} from "@milkdown/kit/preset/commonmark";
import { insertTableCommand, toggleStrikethroughCommand } from "@milkdown/kit/preset/gfm";
import { lift } from "@milkdown/kit/prose/commands";
import type { Node } from "@milkdown/kit/prose/model";
import { Plugin } from "@milkdown/kit/prose/state";
import type { EditorView, NodeView } from "@milkdown/kit/prose/view";
import { $prose, $view, callCommand, replaceAll } from "@milkdown/kit/utils";
import {
  IconAt,
  IconBlockquote,
  IconBold,
  IconCode,
  IconExternalLink,
  IconH1,
  IconH2,
  IconH3,
  IconHeading,
  IconItalic,
  IconLink,
  IconLinkOff,
  IconList,
  IconListCheck,
  IconListNumbers,
  IconSourceCode,
  IconStrikethrough,
  IconTable,
  IconTypography,
} from "@tabler/icons-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import classes from "./editor.module.css";
import { createMentionStore, mentionNode, mentionView } from "./mention-node.ts";
import {
  openReference,
  type ReferenceStore,
  referenceAt,
  referencePlugin,
} from "./reference-plugin.ts";
import { createEditor, toMarkdown } from "./setup.ts";
import Suggestions from "./suggestions.tsx";

/** What the toolbar and the popup know about the cursor. */
interface Cursor {
  active: ReadonlySet<string>;
  /** The link the cursor is in, and where to show the popup. */
  link: { href: string; top: number; left: number } | null;
  /** The same for a work item reference. */
  reference: { target: string; top: number; left: number } | null;
}
const nowhere: Cursor = { active: new Set(), link: null, reference: null };

/**
 * What a field of a workspace offers its members: references to work items (suggested and shown)
 * and mentions of members.
 */
export interface References {
  workspaceId: string;
  /** The work item being edited: not suggested. */
  excludeId?: string | undefined;
}

const openLink = (href: string) => {
  const safe = sanitizeLinkHref(href);
  if (safe) window.open(safe, "_blank", "noopener,noreferrer");
};

/** Images are shown as a link with their alt text: nothing is loaded from elsewhere. */
function imageView(node: Node): NodeView {
  const href = sanitizeLinkHref(node.attrs.src);
  const dom = document.createElement(href ? "a" : "span");
  if (href) dom.setAttribute("href", href);
  dom.textContent = node.attrs.alt || node.attrs.src;
  dom.contentEditable = "false";
  return { dom };
}

/** List items of task lists get a checkbox that can be ticked directly. */
function listItemView(
  node: Node,
  view: EditorView,
  getPos: () => number | undefined,
  checkboxLabel: string,
): NodeView {
  const dom = document.createElement("li");
  const isTask = node.attrs.checked != null;
  if (!isTask) return { dom, contentDOM: dom, update: (next) => next.attrs.checked == null };
  dom.className = classes.task ?? "";
  const box = document.createElement("input");
  box.type = "checkbox";
  box.contentEditable = "false";
  box.checked = node.attrs.checked;
  box.setAttribute("aria-label", checkboxLabel);
  let current = node;
  box.addEventListener("change", () => {
    const pos = getPos();
    if (pos === undefined) return;
    view.dispatch(
      view.state.tr.setNodeMarkup(pos, undefined, { ...current.attrs, checked: box.checked }),
    );
    // So that leaving the field saves the tick.
    view.focus();
  });
  const contentDOM = document.createElement("div");
  dom.append(box, contentDOM);
  return {
    dom,
    contentDOM,
    update: (next) => {
      if (next.type !== current.type || next.attrs.checked == null) return false;
      current = next;
      box.checked = next.attrs.checked;
      return true;
    },
    stopEvent: (event) => event.target === box,
    ignoreMutation: (mutation) => mutation.target === box,
  };
}

function cursorOf(
  ctx: Ctx,
  view: EditorView,
  box: HTMLElement | null,
  store: ReferenceStore | null,
): Cursor {
  const { $from, empty, from, to } = view.state.selection;
  const marks = empty ? (view.state.storedMarks ?? $from.marks()) : view.state.schema.marks;
  const active = new Set<string>();
  if (Array.isArray(marks)) for (const mark of marks) active.add(mark.type.name);
  else
    for (const [name, type] of Object.entries(marks))
      if (view.state.doc.rangeHasMark(from, to, type)) active.add(name);
  for (let depth = $from.depth; depth > 0; depth--) active.add($from.node(depth).type.name);
  const mark = [...$from.marks(), ...($from.nodeAfter?.marks ?? [])].find(
    (m) => m.type === linkSchema.type(ctx),
  );
  const reference = store && !mark && referenceAt(view.state.doc, from, store.workspaceId);
  if (!(mark || reference) || !box) return { ...nowhere, active };
  let top = 0;
  let left = 0;
  try {
    const at = view.coordsAtPos(from);
    const frame = box.getBoundingClientRect();
    top = at.bottom - frame.top + 4;
    left = Math.max(0, Math.min(at.left - frame.left, frame.width - 280));
  } catch {
    // No layout to measure (tests).
  }
  return {
    active,
    link: mark ? { href: mark.attrs.href, top, left } : null,
    reference: reference ? { target: reference.target, top, left } : null,
  };
}

export default function RichText({
  value,
  onChange,
  labelId,
  minRows,
  autoFocus,
  compact,
  placeholder,
  references,
}: {
  value: string;
  onChange: (value: string) => void;
  labelId: string;
  minRows: number;
  autoFocus: boolean;
  compact: boolean;
  placeholder: string;
  references: References | undefined;
}) {
  const { t } = useTranslation();
  const root = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const editor = useRef<ReturnType<typeof createEditor> | null>(null);
  const [ready, setReady] = useState(false);
  const [cursor, setCursor] = useState(nowhere);
  // The address being entered for the link at the cursor or the selection.
  const [address, setAddress] = useState<string | null>(null);

  const latest = useRef({ value, onChange });
  latest.current = { value, onChange };
  /** The value the document stands for, and how it is written when nothing was edited. */
  const known = useRef({ value, original: value, baseline: "" });
  const syncing = useRef(true);
  const editLink = useRef(() => {});
  // Fixed for the life of the editor, like its plugins.
  const store = useRef<ReferenceStore | null>(null);
  if (references && !store.current)
    store.current = {
      workspaceId: references.workspaceId,
      resolved: new Map(),
      focused: false,
      listener: null,
    };
  const [view, setView] = useState<{ view: EditorView; ctx: Ctx } | null>(null);
  const [mentions] = useState(createMentionStore);

  const run = (action: (ctx: Ctx) => void) => editor.current?.action(action);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the editor is created once
  useEffect(() => {
    const element = root.current;
    if (!element) return;
    let gone = false;
    const watch = $prose(
      (ctx) =>
        new Plugin({
          view: () => ({
            update: (view, previous) => {
              setCursor(cursorOf(ctx, view, box.current, store.current));
              if (syncing.current || view.state.doc.eq(previous.doc)) return;
              const written = toMarkdown(ctx, view.state.doc);
              const { original, baseline } = known.current;
              // Back where it started: the text as it was, not as the editor would write it.
              const next = written === baseline ? original : written;
              if (next === known.current.value) return;
              known.current.value = next;
              latest.current.onChange(next);
            },
          }),
          props: {
            handleClick: (view, pos, event) => {
              if (!event.metaKey && !event.ctrlKey) return false;
              const link = view.state.doc
                .nodeAt(pos)
                ?.marks.find((m) => m.type === linkSchema.type(ctx));
              if (!link) return false;
              openLink(link.attrs.href);
              return true;
            },
            handleKeyDown: (_view, event) => {
              if (event.key.toLowerCase() !== "k" || !(event.metaKey || event.ctrlKey))
                return false;
              event.preventDefault();
              editLink.current();
              return true;
            },
          },
        }),
    );
    const created = createEditor(element, latest.current.value, (ctx) => {
      ctx.update(editorViewOptionsCtx, (options) => ({
        ...options,
        attributes: {
          role: "textbox",
          "aria-multiline": "true",
          "aria-labelledby": labelId,
        },
      }));
    })
      .use($view(imageSchema.node, () => imageView))
      .use($view(mentionNode, () => (node) => mentionView(node, mentions)))
      .use(
        $view(
          listItemSchema.node,
          () => (node, view, getPos) =>
            listItemView(node, view, getPos, t("markdown.toolbar.done")),
        ),
      )
      .use(watch);
    if (store.current) {
      const plugin = referencePlugin(store.current);
      created.use($prose(() => plugin));
    }
    const done = created.create().then((instance) => {
      if (gone) return;
      editor.current = created;
      instance.action((ctx) => {
        known.current.baseline = toMarkdown(ctx);
        if (autoFocus) ctx.get(editorViewCtx).focus();
        setView({ view: ctx.get(editorViewCtx), ctx });
      });
      syncing.current = false;
      setReady(true);
    });
    return () => {
      gone = true;
      syncing.current = true;
      editor.current = null;
      void done.then(() => created.destroy());
    };
  }, []);

  // A value from outside (saved elsewhere, form cleared) replaces the document.
  useEffect(() => {
    if (!ready || value === known.current.value) return;
    syncing.current = true;
    run((ctx) => {
      replaceAll(value, true)(ctx);
      known.current = { value, original: value, baseline: toMarkdown(ctx) };
    });
    syncing.current = false;
  });

  editLink.current = () => setAddress(cursor.link?.href ?? "");

  const applyLink = (href: string | null) => {
    run((ctx) => {
      const view = ctx.get(editorViewCtx);
      const type = linkSchema.type(ctx);
      const { from, to, empty, $from } = view.state.selection;
      let start = from;
      let end = to;
      // Without a selection, the whole link around the cursor.
      if (empty) {
        const parent = $from.parent;
        let offset = $from.start();
        for (let i = 0; i < parent.childCount; i++) {
          const child = parent.child(i);
          const next = offset + child.nodeSize;
          if (type.isInSet(child.marks) && from >= offset && from <= next) {
            start = offset;
            end = next;
            break;
          }
          offset = next;
        }
      }
      let tr = view.state.tr;
      const safe = href === null ? null : sanitizeLinkHref(href.trim());
      if (start === end) {
        if (safe)
          tr = tr
            .insertText(safe, start)
            .addMark(start, start + safe.length, type.create({ href: safe }));
      } else {
        tr = tr.removeMark(start, end, type);
        if (safe) tr = tr.addMark(start, end, type.create({ href: safe }));
      }
      view.dispatch(tr);
      view.focus();
    });
    setAddress(null);
  };

  const command = (key: Parameters<typeof callCommand>[0], payload?: unknown) => () =>
    run((ctx) => {
      callCommand(key, payload as never)(ctx);
      ctx.get(editorViewCtx).focus();
    });
  const inside = (name: string) => cursor.active.has(name);
  const leave = () =>
    run((ctx) => {
      const view = ctx.get(editorViewCtx);
      lift(view.state, view.dispatch);
      view.focus();
    });
  const list = (kind: "bullet_list" | "ordered_list") => () => {
    if (inside(kind)) command(liftListItemCommand.key)();
    else
      command(
        kind === "bullet_list" ? wrapInBulletListCommand.key : wrapInOrderedListCommand.key,
      )();
  };
  /** Turns the list items of the selection into tasks and back, making a list first if needed. */
  const taskList = () => {
    if (!inside("list_item")) command(wrapInBulletListCommand.key)();
    run((ctx) => {
      const view = ctx.get(editorViewCtx);
      const type = listItemSchema.type(ctx);
      const { from, to, $from } = view.state.selection;
      const items: { node: Node; pos: number }[] = [];
      view.state.doc.nodesBetween(from, to, (node, pos) => {
        // Only the items holding the selected text, not the ones they are nested in.
        if (node.type === type && node.firstChild) {
          const start = pos + 2;
          const end = start + node.firstChild.content.size;
          if (from <= end && to >= start) items.push({ node, pos });
        }
      });
      if (items.length === 0 && $from.depth > 1) return;
      const all = items.every((item) => item.node.attrs.checked != null);
      let tr = view.state.tr;
      for (const { node, pos } of items)
        tr = tr.setNodeMarkup(pos, undefined, {
          ...node.attrs,
          checked: all ? null : (node.attrs.checked ?? false),
        });
      view.dispatch(tr);
      view.focus();
    });
  };

  /** Types the `@` that opens the list, mainly for phones. */
  const mention = () =>
    run((ctx) => {
      const view = ctx.get(editorViewCtx);
      view.focus();
      const { $from } = view.state.selection;
      const before = $from.parent.textBetween(0, $from.parentOffset, "\0", "\0");
      view.dispatch(view.state.tr.insertText(/(^|\s)$/.test(before) ? "@" : " @"));
    });

  const button = (label: string, icon: ReactNode, onClick: () => void, pressed?: boolean) => (
    <ActionIcon
      key={label}
      variant={pressed ? "light" : "subtle"}
      size="md"
      aria-label={label}
      title={label}
      {...(pressed !== undefined && { "aria-pressed": pressed })}
      onClick={onClick}
    >
      {icon}
    </ActionIcon>
  );

  const referred = cursor.reference && store.current?.resolved.get(cursor.reference.target);

  return (
    <div ref={box} className={classes.rich}>
      <Group
        className={classes.header}
        wrap="nowrap"
        gap="xs"
        onMouseDown={(event) => event.preventDefault()}
      >
        <div className={classes.toolbar} role="toolbar" aria-label={t("markdown.toolbar.label")}>
          {!compact && (
            <Menu withinPortal={false} position="bottom-start">
              <Menu.Target>
                <ActionIcon
                  variant={inside("heading") ? "light" : "subtle"}
                  size="md"
                  aria-label={t("markdown.toolbar.heading")}
                  title={t("markdown.toolbar.heading")}
                >
                  <IconHeading size={16} />
                </ActionIcon>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Item
                  data-mantine-stop-propagation
                  leftSection={<IconTypography size={14} />}
                  onClick={command(turnIntoTextCommand.key)}
                >
                  {t("markdown.toolbar.text")}
                </Menu.Item>
                {(
                  [
                    [1, IconH1],
                    [2, IconH2],
                    [3, IconH3],
                  ] as const
                ).map(([level, Icon]) => (
                  <Menu.Item
                    data-mantine-stop-propagation
                    key={level}
                    leftSection={<Icon size={14} />}
                    onClick={command(wrapInHeadingCommand.key, level)}
                  >
                    {t("markdown.toolbar.headingLevel", { level })}
                  </Menu.Item>
                ))}
              </Menu.Dropdown>
            </Menu>
          )}
          {button(
            t("markdown.toolbar.bold"),
            <IconBold size={16} />,
            command(toggleStrongCommand.key),
            inside("strong"),
          )}
          {button(
            t("markdown.toolbar.italic"),
            <IconItalic size={16} />,
            command(toggleEmphasisCommand.key),
            inside("emphasis"),
          )}
          {!compact &&
            button(
              t("markdown.toolbar.strikethrough"),
              <IconStrikethrough size={16} />,
              command(toggleStrikethroughCommand.key),
              inside("strike_through"),
            )}
          {button(
            t("markdown.toolbar.code"),
            <IconCode size={16} />,
            command(toggleInlineCodeCommand.key),
            inside("inlineCode"),
          )}
          {button(t("markdown.toolbar.link"), <IconLink size={16} />, () => editLink.current())}
          {button(
            t("markdown.toolbar.bulletList"),
            <IconList size={16} />,
            list("bullet_list"),
            inside("bullet_list"),
          )}
          {button(
            t("markdown.toolbar.orderedList"),
            <IconListNumbers size={16} />,
            list("ordered_list"),
            inside("ordered_list"),
          )}
          {button(t("markdown.toolbar.taskList"), <IconListCheck size={16} />, taskList)}
          {button(
            t("markdown.toolbar.quote"),
            <IconBlockquote size={16} />,
            () => (inside("blockquote") ? leave() : command(wrapInBlockquoteCommand.key)()),
            inside("blockquote"),
          )}
          {button(
            t("markdown.toolbar.codeBlock"),
            <IconSourceCode size={16} />,
            command(createCodeBlockCommand.key),
          )}
          {references && button(t("markdown.toolbar.mention"), <IconAt size={16} />, mention)}
          {!compact &&
            button(
              t("markdown.toolbar.table"),
              <IconTable size={16} />,
              command(insertTableCommand.key),
            )}
        </div>
      </Group>
      <div
        ref={root}
        className={classes.content}
        style={{ minHeight: minRows * 24 }}
        data-placeholder={value === "" ? placeholder : undefined}
      />
      {view && box.current && store.current && references && (
        <Suggestions
          ctx={view.ctx}
          view={view.view}
          mentions={mentions}
          box={box.current}
          store={store.current}
          workspaceId={references.workspaceId}
          excludeId={references.excludeId}
        />
      )}
      {address === null && cursor.reference && referred && (
        <Paper
          withBorder
          shadow="sm"
          p={6}
          className={classes.linkPopup}
          style={{ top: cursor.reference.top, left: cursor.reference.left }}
          onMouseDown={(event) => event.preventDefault()}
        >
          <Group gap="xs" wrap="nowrap">
            <div>
              <Text size="xs" fw={600} maw={220} truncate>
                {referred.title}
              </Text>
              <Text size="xs">{referred.details}</Text>
            </div>
            {button(t("references.open"), <IconExternalLink size={14} />, () =>
              openReference(store.current as ReferenceStore, cursor.reference?.target ?? ""),
            )}
          </Group>
        </Paper>
      )}
      {(address !== null || cursor.link) && (
        <Paper
          withBorder
          shadow="sm"
          p={6}
          className={address === null ? classes.linkPopup : classes.linkForm}
          style={{ top: cursor.link?.top ?? 40, left: cursor.link?.left ?? 0 }}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            setAddress(null);
            run((ctx) => ctx.get(editorViewCtx).focus());
          }}
        >
          {address === null && cursor.link ? (
            <Group gap="xs" wrap="nowrap">
              <Anchor
                href={sanitizeLinkHref(cursor.link.href) ?? undefined}
                target="_blank"
                rel="noopener noreferrer nofollow"
                size="xs"
                truncate
                maw={180}
              >
                {cursor.link.href}
              </Anchor>
              {button(t("markdown.link.open"), <IconExternalLink size={14} />, () =>
                openLink(cursor.link?.href ?? ""),
              )}
              {button(t("markdown.link.edit"), <IconLink size={14} />, () => editLink.current())}
              {button(t("markdown.link.remove"), <IconLinkOff size={14} />, () => applyLink(null))}
            </Group>
          ) : (
            <Group gap="xs" wrap="nowrap">
              <TextInput
                size="xs"
                autoFocus
                data-mantine-stop-propagation
                aria-label={t("markdown.link.address")}
                placeholder="https://"
                value={address ?? ""}
                onChange={(e) => setAddress(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter") return;
                  e.preventDefault();
                  e.stopPropagation();
                  applyLink(address || null);
                }}
              />
              <Button size="compact-xs" onClick={() => applyLink(address || null)}>
                {t("markdown.link.apply")}
              </Button>
              <Button size="compact-xs" variant="default" onClick={() => setAddress(null)}>
                {t("common.cancel")}
              </Button>
            </Group>
          )}
        </Paper>
      )}
    </div>
  );
}
