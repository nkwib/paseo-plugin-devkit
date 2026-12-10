import { randomUUID } from "node:crypto";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import { summarizeTurn } from "./server/summarize";
import { listSummariesRpc, SUMMARY_KIND, SUMMARY_VERSION, type TurnSummary } from "./shared/turn-summary";

const KEEP_PER_AGENT = 50;
/** Rows read back per turn. A turn longer than this is summarized from its last rows. */
const TIMELINE_TAIL = 200;

/**
 * The event carries no history: Paseo 0.14 and later send an empty `timeline`, and SDK 0.16 removed the field.
 * The turn is read back from the agent's own timeline; `currentTurn` cuts it at the last user message.
 */
async function turnTimeline(paseo: PluginHandlerContext["paseo"], agentId: string): Promise<AgentTimelineItem[]> {
  const page = await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: TIMELINE_TAIL, projection: "projected" });
  return page.entries.map((entry) => entry.item);
}

export default function contribute(server: PluginServerContext) {
  const byAgent = new Map<string, TurnSummary[]>();

  const stopListening = server.addHook("agent.turn.after", async (event, { paseo }) => {
    const summary = summarizeTurn(event, await turnTimeline(paseo, event.agent.id));
    if (summary.toolCalls === 0) return; // plain chat turns get no card
    const kept = [...(byAgent.get(summary.agentId) ?? []), summary].slice(-KEEP_PER_AGENT);
    byAgent.set(summary.agentId, kept);
    await paseo.agents.ref(summary.agentId).timeline.append({
      type: "plugin",
      id: `turn-summary-${randomUUID()}`,
      kind: SUMMARY_KIND,
      version: SUMMARY_VERSION,
      data: summary,
    });
    console.log(`turn summary appended for ${summary.agentId}: ${summary.files.length} file(s), ${summary.commands.length} command(s)`);
  });

  server.handle(listSummariesRpc, ({ agentId }) => ({ summaries: byAgent.get(agentId) ?? [] }));

  return () => {
    stopListening();
  };
}
