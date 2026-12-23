/** Whether the AI options of an intake or a GitHub connection may be switched on as they are. */
import { type ClassifyOptions, DUPLICATE_MODES, hasAiOptions } from "@leeroy/core";
import type { Database } from "../db/client.ts";
import { effectiveScale, findType, loadConfig } from "../types/config.ts";
import type { AiClient } from "./client.ts";

const invalid = (field: string, message: string) => ({
  error: "invalid_reference" as const,
  field,
  message,
});

/**
 * Only while the workspace has an enabled AI connection, and only what the type allows (what it
 * forbids can't be switched on) and the target offers (a sub-area target doesn't classify the
 * sub-area). Returns the response to send, or null.
 */
export async function checkAiOptions(
  { db, ai }: { db: Database; ai: AiClient },
  workspaceId: string,
  options: {
    areaId: string;
    subAreaId: string | null;
    typeId: string;
    aiDuplicateMode: string | null;
    aiClassify: ClassifyOptions;
  },
) {
  const mode = DUPLICATE_MODES.find((m) => m === options.aiDuplicateMode) ?? null;
  if (!hasAiOptions(mode, options.aiClassify)) return null;
  if (!(await ai.available(workspaceId)))
    return {
      status: 409 as const,
      body: {
        error: "ai_unavailable" as const,
        message: "Switch on the AI connection of the workspace first.",
      },
    };
  if (options.aiClassify.subArea && options.subAreaId !== null)
    return {
      status: 400 as const,
      body: invalid("aiClassify", "A sub-area target doesn't classify the sub-area."),
    };
  const config = await loadConfig(db, workspaceId);
  const type = findType(config, options.typeId);
  if (!type)
    return { status: 400 as const, body: invalid("typeId", "Unknown or not allowed here.") };
  const forbidden = [
    ...(options.aiClassify.labels && type.attributes.labels === "forbidden" ? ["labels"] : []),
    ...(options.aiClassify.priority && type.attributes.priority === "forbidden"
      ? ["priority"]
      : []),
    ...(options.aiClassify.dates &&
    (type.attributes.startDate === "forbidden" || type.attributes.dueDate === "forbidden")
      ? ["dates"]
      : []),
    ...(options.aiClassify.weight &&
    (type.attributes.weight === "forbidden" ||
      effectiveScale(config, options.areaId, type.id) === null)
      ? ["weight"]
      : []),
  ];
  if (forbidden.length === 0) return null;
  return {
    status: 422 as const,
    body: {
      error: "attribute_forbidden" as const,
      message: `Type "${type.name}" does not allow: ${forbidden.join(", ")}.`,
      type: { id: type.id, name: type.name },
      forbidden,
    },
  };
}
