import type { PluginHookEvents } from "@getpaseo/plugin/server";
import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import type { TurnSummary } from "../shared/turn-summary";

type TurnEndedEvent = PluginHookEvents["agent.turn.after"];
/** The fields of an `agent.turn.after` event that a summary reads. */
export type TurnEnd = Pick<TurnEndedEvent, "turnId" | "outcome"> & { agent: Pick<TurnEndedEvent["agent"], "id"> };

/** The fields of a timeline page entry that `turnItems` reads. */
export interface TimelineEntry {
  turnId?: string;
  item: AgentTimelineItem;
}

/**
 * A whole-turn page holds the latest turn, which is a newer one when a turn started before the read (a follow-up
 * another plugin sent). Only the entries of the turn that ended count: none when it was replaced or has no id.
 */
export function turnItems(entries: readonly TimelineEntry[], turnId: string | null): AgentTimelineItem[] {
  if (turnId === null) return [];
  return entries.filter((entry) => entry.turnId === turnId).map((entry) => entry.item);
}

/**
 * Files come from write and edit tool calls (`detail.filePath`). Files a shell command writes are not
 * attributed by the host; only the command is known.
 */
export function summarizeTurn(event: TurnEnd, items: readonly AgentTimelineItem[], endedAt: Date = new Date()): TurnSummary {
  const files = new Set<string>();
  const commands: string[] = [];
  let toolCalls = 0;
  for (const item of items) {
    if (item.type !== "tool_call") continue;
    toolCalls += 1;
    const detail = item.detail;
    if (detail.type === "write" || detail.type === "edit") files.add(detail.filePath);
    else if (detail.type === "shell") commands.push(detail.command);
  }
  return {
    agentId: event.agent.id,
    turnId: event.turnId,
    outcome: event.outcome.kind,
    files: [...files],
    commands,
    toolCalls,
    endedAt: endedAt.toISOString(),
  };
}
