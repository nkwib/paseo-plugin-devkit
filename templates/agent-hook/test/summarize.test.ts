import { describe, expect, it } from "vitest";
import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import { currentTurn, summarizeTurn, type TurnEnd } from "../server/summarize";

const end: TurnEnd = { agent: { id: "agent-1" }, turnId: "turn-2", outcome: { kind: "completed" } };
const timeline = (items: unknown[]) => items as AgentTimelineItem[];

const toolCall = (id: string, detail: object) => ({ type: "tool_call", id, callId: id, name: "tool", status: "completed", error: null, detail });

describe("summarizeTurn", () => {
  it("summarizes only the turn after the last user message", () => {
    const summary = summarizeTurn(
      end,
      timeline([
        { type: "user_message", text: "first" },
        toolCall("old", { type: "write", filePath: "/tmp/ws/old.txt" }),
        { type: "user_message", text: "second" },
        toolCall("w", { type: "write", filePath: "/tmp/ws/a.txt" }),
        toolCall("e", { type: "edit", filePath: "/tmp/ws/a.txt" }),
        toolCall("s", { type: "shell", command: "npm test" }),
        { type: "assistant_message", text: "done" },
      ]),
      new Date("2026-01-01T00:00:00Z"),
    );
    expect(summary).toEqual({
      agentId: "agent-1",
      turnId: "turn-2",
      outcome: "completed",
      files: ["/tmp/ws/a.txt"],
      commands: ["npm test"],
      toolCalls: 3,
      endedAt: "2026-01-01T00:00:00.000Z",
    });
  });

  it("returns the whole timeline when there is no user message", () => {
    expect(currentTurn(timeline([{ type: "assistant_message", text: "hi" }]))).toHaveLength(1);
  });
});
