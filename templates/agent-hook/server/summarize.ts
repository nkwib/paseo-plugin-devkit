import type { PluginLifecycleEvents } from "@getpaseo/plugin/server";
import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import type { TurnSummary } from "../shared/turn-summary";

type TurnEndedEvent = PluginLifecycleEvents["agent.turn_ended"];
/** The fields of an `agent.turn_ended` event that a summary reads. */
export type TurnEnd = Pick<TurnEndedEvent, "turnId" | "outcome"> & { agent: Pick<TurnEndedEvent["agent"], "id"> };

/** The timeline tail spans earlier turns: the turn that just ended starts after the last user message. */
export function currentTurn(timeline: readonly AgentTimelineItem[]): readonly AgentTimelineItem[] {
  let start = 0;
  timeline.forEach((item, index) => {
    if (item.type === "user_message") start = index + 1;
  });
  return timeline.slice(start);
}

/**
 * Files come from write and edit tool calls (`detail.filePath`). Files a shell command writes are not
 * attributed by the host; only the command is known.
 */
export function summarizeTurn(event: TurnEnd, timeline: readonly AgentTimelineItem[], endedAt: Date = new Date()): TurnSummary {
  const files = new Set<string>();
  const commands: string[] = [];
  let toolCalls = 0;
  for (const item of currentTurn(timeline)) {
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
