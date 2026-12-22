import { describe, expect, it } from "vitest";
import {
  noWorkspaceNote,
  pluginEvaluationFailure,
  isCompactViewport,
  parseViewport,
  pickPanel,
  pickWorkspace,
  ONBOARDING_STORAGE_KEY,
  PLUGIN_EXECUTION_BYPASS_STORAGE_KEY,
  seedPluginExecutionBypass,
  seedOnboardingCompleted,
} from "../src/web.ts";

describe("web helpers", () => {
  it("reads the app's plugin evaluation warning (packages/app/src/plugins/registry.ts)", () => {
    const text = "[Plugins] Failed to evaluate srv_CzB_YUiq_IOy/bad-icon Error: Unknown Lucide icon: HandWave\n    at _e.resolvePluginIcon (http://x/index.js:1:2)";
    expect(pluginEvaluationFailure(text)).toBe("bad-icon: Error: Unknown Lucide icon: HandWave");
    expect(pluginEvaluationFailure("[Plugins] API cleanup failed for srv/x")).toBeNull();
  });

  it("parses viewports", () => {
    expect(parseViewport("390x844")).toEqual({ width: 390, height: 844 });
    expect(() => parseViewport("390*844")).toThrow(/390x844/);
    expect(isCompactViewport({ width: 390, height: 844 })).toBe(true);
    expect(isCompactViewport({ width: 1400, height: 900 })).toBe(false);
  });

  it("picks a workspace by id, name or path, or the only one", () => {
    const entries = [
      { workspaceId: "wks_1", name: "docs", cwd: "/w/docs" },
      { workspaceId: "wks_2", name: "app", cwd: "/w/app" },
    ];
    expect(pickWorkspace(entries, "wks_2")?.name).toBe("app");
    expect(pickWorkspace(entries, "docs")?.workspaceId).toBe("wks_1");
    expect(pickWorkspace(entries, "/w/app")?.workspaceId).toBe("wks_2");
    expect(pickWorkspace(entries)).toBeNull();
    expect(pickWorkspace([entries[0]!])?.workspaceId).toBe("wks_1");
    // `paseo run --cwd` makes a second workspace for a directory: say so instead of opening nothing silently.
    expect(noWorkspaceNote(entries)).toBe("2 workspaces on the dev daemon, none opened: pass --workspace <id, name or dir> (ids: wks_1, wks_2)");
    expect(noWorkspaceNote([])).toMatch(/^no workspace on the dev daemon/);
  });

  it("picks a panel by unique title or full label, and lists the options when a title is ambiguous", () => {
    const offered = ["Source", "Viewer \u2014 doc-viewer", "Viewer \u2014 csv-viewer", "Chart \u2014 csv-viewer"];
    expect(pickPanel("Source", offered)).toBe("Source");
    expect(pickPanel("Chart", offered)).toBe("Chart \u2014 csv-viewer");
    expect(pickPanel("Viewer \u2014 csv-viewer", offered)).toBe("Viewer \u2014 csv-viewer");
    expect(() => pickPanel("Viewer", offered)).toThrow(
      'the panel picker offers 2 panels titled "Viewer": Viewer \u2014 doc-viewer, Viewer \u2014 csv-viewer. Pass the full label, such as "Viewer \u2014 doc-viewer"',
    );
    expect(() => pickPanel("View", offered)).toThrow(/offers no panel named "View"; it offers: Source, Viewer/);
    expect(() => pickPanel("Viewer \u2014 csv", offered)).toThrow(/no panel named/);
    expect(() => pickPanel("Viewer", offered, 'the "Open with" menu')).toThrow(/^the "Open with" menu offers 2 panels titled "Viewer"/);
    const twins = ["Viewer \u2014 doc-viewer", "Viewer \u2014 doc-viewer", "Source \u2014 Paseo"];
    for (const name of ["Viewer", "Viewer \u2014 doc-viewer"]) {
      expect(() => pickPanel(name, twins)).toThrow('the panel picker offers 2 panels labelled "Viewer \u2014 doc-viewer", which ppd cannot tell apart; give the panels distinct titles');
    }
  });

  it("seeds the app's plugin approval bypass from its serialized source, as Playwright runs it", () => {
    // Playwright sends the function's source to the page, so it must not close over anything in this module.
    const run = (storage: unknown) =>
      new Function("localStorage", "key", `(${seedPluginExecutionBypass.toString()})(key)`)(storage, PLUGIN_EXECUTION_BYPASS_STORAGE_KEY);
    const stored = new Map<string, string>();
    run({ setItem: (key: string, value: string) => stored.set(key, value) });
    expect(PLUGIN_EXECUTION_BYPASS_STORAGE_KEY).toBe("@paseo:plugin-execution-approval-bypass");
    expect(JSON.parse(stored.get(PLUGIN_EXECUTION_BYPASS_STORAGE_KEY)!)).toBe(true);
    expect(() =>
      run({
        setItem: () => {
          throw new Error("SecurityError");
        },
      }),
    ).not.toThrow();
  });

  it("marks the app's first-run setup done from its serialized source, keeping an existing record", () => {
    const run = (storage: unknown) =>
      new Function("localStorage", "key", `(${seedOnboardingCompleted.toString()})(key)`)(storage, ONBOARDING_STORAGE_KEY);
    const stored = new Map<string, string>();
    const storage = { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value) };
    run(storage);
    expect(ONBOARDING_STORAGE_KEY).toBe("@paseo:onboarding");
    expect(JSON.parse(stored.get(ONBOARDING_STORAGE_KEY)!)).toEqual({ completedAt: "1970-01-01T00:00:00.000Z" });
    stored.set(ONBOARDING_STORAGE_KEY, '{"completedAt":"2026-12-01T00:00:00.000Z"}');
    run(storage);
    expect(stored.get(ONBOARDING_STORAGE_KEY)).toBe('{"completedAt":"2026-12-01T00:00:00.000Z"}');
    expect(() => run({ getItem: () => { throw new Error("SecurityError"); } })).not.toThrow();
  });
});
