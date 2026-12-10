import { randomUUID } from "node:crypto";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import { summarizeTurn, turnItems, type TurnEnd } from "./server/summarize";
import { listSummariesRpc, SUMMARY_KIND, SUMMARY_VERSION, type TurnSummary } from "./shared/turn-summary";

const KEEP_PER_AGENT = 50;

/**
 * The event carries no history (SDK 0.16 removed `timeline`). `wholeTurns` extends a one-row tail page back to the
 * start of the latest turn, however long it is.
 */
async function turnTimeline(paseo: PluginHandlerContext["paseo"], event: TurnEnd): Promise<AgentTimelineItem[]> {
  const page = await paseo.agents.ref(event.agent.id).timeline.refetch({ direction: "tail", limit: 1, wholeTurns: true });
  return turnItems(page.entries, event.turnId);
}

export default function contribute(server: PluginServerContext) {
  const byAgent = new Map<string, TurnSummary[]>();

  const stopListening = server.addHook("agent.turn.after", async (event, { paseo }) => {
    const summary = summarizeTurn(event, await turnTimeline(paseo, event));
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
