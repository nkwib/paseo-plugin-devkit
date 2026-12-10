import { describe, expect, it } from "vitest";
import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import { summarizeTurn, turnItems, type TimelineEntry, type TurnEnd } from "../server/summarize";

const end: TurnEnd = { agent: { id: "agent-1" }, turnId: "turn-2", outcome: { kind: "completed" } };
const items = (list: unknown[]) => list as AgentTimelineItem[];
const entries = (turnId: string, list: unknown[]): TimelineEntry[] => items(list).map((item) => ({ turnId, item }));

const toolCall = (id: string, detail: object) => ({ type: "tool_call", id, callId: id, name: "tool", status: "completed", error: null, detail });

describe("turnItems", () => {
  const page = [
    ...entries("turn-2", [{ type: "user_message", text: "second" }, toolCall("w", { type: "write", filePath: "/tmp/ws/a.txt" })]),
    { item: items([{ type: "assistant_message", text: "no turn id" }])[0]! },
  ];

  it("keeps the entries of the turn that ended", () => {
    expect(turnItems(page, "turn-2").map((item) => item.type)).toEqual(["user_message", "tool_call"]);
  });

  it("is empty when a newer turn replaced it as the latest, or the event has no turn id", () => {
    expect(turnItems(entries("turn-3", [{ type: "user_message", text: "follow-up" }]), "turn-2")).toEqual([]);
    expect(turnItems(page, null)).toEqual([]);
  });
});

describe("summarizeTurn", () => {
  it("counts tool calls, written files and shell commands", () => {
    const summary = summarizeTurn(
      end,
      items([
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
});
