import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { evaluateClientBundle } from "../src/check/bundle.ts";
import { ClientRules, rulesProvenance } from "../src/check/client-rules.ts";
import { paseoHostVersion } from "../src/check/compile.ts";
import { checkClient, clientContract, runChecks } from "../src/check/index.ts";
import { EXAMPLE, scratch } from "./helpers.ts";

const icons = new Set(["FileText"]);
const Component = () => null;
const filePanel = (patch: Record<string, unknown> = {}) => ({ id: "pdf", title: "PDF", icon: "FileText", files: { extensions: ["pdf"] }, Component, ...patch });
const message = { translation: "title" };
const evaluated = (version: string, ...calls: [string, Record<string, unknown>][]) => {
  const rules = new ClientRules(icons, version, (value) => value === message);
  for (const [method, contribution] of calls) rules.register(method, [contribution]);
  return rules;
};
const errors = (version: string, ...calls: [string, Record<string, unknown>][]) => evaluated(version, ...calls).errors;
/** Errors and the warnings of what the app skips or ignores (0.21.0 and later). */
const outcome = (version: string, ...calls: [string, Record<string, unknown>][]) => {
  const { errors, warnings } = evaluated(version, ...calls);
  return { errors, warnings };
};
const fileCall = 'client.addFilePanel({ id: "pdf", title: "PDF", icon: "FileText", files: { extensions: ["pdf"] }, Component: function () {} })';
const bundle = (body: string) => `(function(require) { return { default: function(client) { ${body}; return function() {}; } }; })`;

describe("client contract by Paseo version (evaluate.ts at v0.12.0 and v0.13.0)", () => {
  it.each(["0.13.0", "0.13.0-beta.2", "0.14.0"])("accepts 0.13 panels, labels and icons on %s", (version) => {
    expect(
      errors(
        version,
        ["addFilePanel", filePanel()],
        ["addFilePanel", filePanel({ id: "svg", icon: { svg: '<svg><use href="#a"/></svg>' } })],
        ["addFilePanel", filePanel({ id: "drawn", icon: Component })],
        ["addAgentPanel", { id: "agent", title: "Agent", icon: "FileText", Component }],
        ["addWorkspacePanel", { id: "flat", title: message, icon: "FileText", Component }],
        ["addCommandCenterItem", { id: "open", title: "Open", icon: { svg: "<svg></svg>" }, context: "global", onSelect: Component }],
        ["addTimelineTransformer", { id: "notes", query: { itemType: "notification" }, transform: Component }],
      ),
    ).toEqual([]);
  });

  it("applies the 0.12 rules to the same registrations on 0.12.0", () => {
    expect(
      errors(
        "0.12.0",
        ["addWorkspacePanel", { id: "flat", title: message, icon: { svg: "<svg></svg>" }, Component }],
        ["addTimelineTransformer", { id: "notes", query: { itemType: "notification" }, transform: Component }],
        ["addWorkspacePanel", { id: "named", title: "Named", icon: "Nope", context: "workspace", Component }],
      ),
    ).toEqual([
      "Workspace panel flat has no title",
      "Workspace panel flat has no icon",
      "Workspace panel flat has invalid context",
      "Timeline transformer notes has invalid item type: notification",
      "Unknown Lucide icon: Nope",
    ]);
  });

  it("has file panels, labels and icons but not agent or context-free panels on 0.13.0-beta.1", () => {
    const rules = new ClientRules(icons, "0.13.0-beta.1", (value) => value === message);
    expect([rules.has("addFilePanel"), rules.has("addAgentPanel")]).toEqual([true, false]);
    rules.register("addFilePanel", [filePanel({ title: message, icon: { svg: "<svg></svg>" } })]);
    rules.register("addWorkspacePanel", [{ id: "flat", title: "Flat", icon: "FileText", Component }]);
    expect(rules.errors).toEqual(["Workspace panel flat has invalid context"]);
  });

  it("takes only SDK messages as labels, with the SDK's error for anything else", () => {
    expect(
      errors(
        "0.14.0",
        ["addSettingsScreen", { id: "fn", title: () => "S", icon: "FileText", Component }],
        ["addFilePanel", filePanel({ title: undefined })],
        ["addFilePanel", filePanel({ id: "blank", title: " " })],
        ["addCommandCenterItem", { id: "obj", title: { key: "x" }, icon: "FileText", context: "global", onSelect: Component }],
      ),
    ).toEqual([
      "Plugin label must be a non-empty string or a translation message",
      "Plugin label must be a non-empty string or a translation message",
      "File panel blank has no title",
      "Plugin label must be a non-empty string or a translation message",
    ]);
  });

  it("uses the 0.13 icon messages, and refuses unsafe SVG and component attachment icons", () => {
    expect(
      errors(
        "0.14.0",
        ["addFilePanel", filePanel({ icon: "Nope" })],
        ["addFilePanel", filePanel({ id: "blank", icon: " " })],
        ["addFilePanel", filePanel({ id: "odd", icon: 1 })],
        ["addFilePanel", filePanel({ id: "script", icon: { svg: "<svg><script>x</script></svg>" } })],
        ["addFilePanel", filePanel({ id: "remote", icon: { svg: '<svg><image href="https://x"/></svg>' } })],
        ["addAttachmentSource", { id: "drawn", title: "T", icon: Component, pickerTitle: "P", searchPlaceholder: "S", search: { name: "s" } }],
      ),
    ).toEqual([
      'File panel pdf has an invalid icon: unknown Lucide icon "Nope"',
      "File panel blank has no icon",
      "File panel odd has an invalid icon: expected a Lucide icon name, { svg }, or a component",
      "File panel script has an invalid icon: script elements are not allowed",
      "File panel remote has an invalid icon: external href references are not allowed",
      "Attachment source drawn has an invalid icon: expected a Lucide icon name or { svg }",
    ]);
  });

  it("shares workspace panel ids with agent panels and rejects other contexts", () => {
    expect(
      errors(
        "0.14.0",
        ["addWorkspacePanel", { id: "same", title: "A", icon: "FileText", context: "agent", Component }],
        ["addAgentPanel", { id: "same", title: "B", icon: "FileText", Component }],
        ["addWorkspacePanel", { id: "odd", title: "C", icon: "FileText", context: "global", Component }],
      ),
    ).toEqual(["Duplicate workspace panel: same", "Workspace panel odd has invalid context"]);
  });
});

describe("file panel selectors", () => {
  it.each([{ extensions: ["PDF"] }, { extensions: [], filenames: ["Dockerfile"] }, { extensions: ["md"], filenames: ["README"] }])("accepts %j", (files) => {
    expect(errors("0.14.0", ["addFilePanel", filePanel({ files })])).toEqual([]);
  });

  it.each([
    undefined, null, {}, { filenames: ["Makefile"] }, { extensions: [] }, { extensions: [], filenames: [] },
    { extensions: [".pdf"] }, { extensions: ["tar.gz"] }, { extensions: [""] }, { extensions: [" pdf"] }, { extensions: [1] },
    { extensions: ["*"] }, { extensions: [], filenames: ["docs/README"] }, { extensions: [], filenames: ["docs\\README"] },
    { extensions: [], filenames: ["READ?E"] }, { extensions: ["pdf"], filenames: "README" }, { extensions: ["pdf"], globs: ["*.pdf"] },
  ])("rejects %j with the app's message", (files) => {
    expect(errors("0.14.0", ["addFilePanel", filePanel({ files })])).toEqual(["File panel pdf has invalid selector"]);
  });

  it("checks duplicate ids, titles and components", () => {
    const memo = { $$typeof: Symbol.for("react.memo"), type: Component };
    expect(errors("0.14.0", ["addFilePanel", filePanel()], ["addFilePanel", filePanel({ title: " ", Component: memo })], ["addFilePanel", filePanel({ id: "Bad_Id" })])).toEqual([
      "Duplicate file panel: pdf",
      "File panel pdf has no title",
      "File panel pdf is not a component",
      "Invalid file panel id: Bad_Id",
    ]);
  });
});

describe("methods an older app lacks", () => {
  it("is undefined there, so an unguarded call is a contract error and a guarded one passes", async () => {
    const unguarded = await evaluateClientBundle(bundle(fileCall), EXAMPLE, { paseoVersion: "0.12.0", icons });
    expect(unguarded.setupError).toBeNull();
    expect(unguarded.contractErrors).toEqual([expect.stringMatching(/^Paseo 0\.12\.0 has no client\.addFilePanel \(added in 0\.13\.0\), and the contribution threw: /)]);
    const guarded = await evaluateClientBundle(bundle(`if (typeof client.addFilePanel === "function") ${fileCall}`), EXAMPLE, { paseoVersion: "0.12.0", icons });
    expect(guarded).toMatchObject({ setupError: null, contractErrors: [], contributions: [] });
    const inGuard = await evaluateClientBundle(bundle(`if ("addFilePanel" in client) ${fileCall}`), EXAMPLE, { paseoVersion: "0.13.0", icons });
    expect(inGuard).toMatchObject({ setupError: null, contractErrors: [], contributions: [{ method: "addFilePanel" }] });
    const modern = await evaluateClientBundle(bundle(fileCall), EXAMPLE, { paseoVersion: "0.13.0", icons });
    expect(modern).toMatchObject({ setupError: null, contractErrors: [], contributions: [{ method: "addFilePanel" }] });
  });
});

describe("a guarded read of a missing method", () => {
  it("does not take the blame for an unrelated throw", async () => {
    const evaluation = await evaluateClientBundle(bundle(`if (typeof client.addFilePanel === "function") ${fileCall}; JSON.parse("{")`), EXAMPLE, { paseoVersion: "0.12.0", icons });
    expect(evaluation.contractErrors).toEqual([]);
    expect(evaluation.setupError).toMatch(/JSON/);
  });

  it("accepts an SDK message stub as a label", async () => {
    const withMessage = `const { message } = require("@getpaseo/plugin/client"); client.addFilePanel({ id: "pdf", title: message("title"), icon: "FileText", files: { extensions: ["pdf"] }, Component: function () {} })`;
    expect((await evaluateClientBundle(bundle(withMessage), EXAMPLE, { paseoVersion: "0.14.0", icons })).contractErrors).toEqual([]);
  });
});

describe("which version ppd check applies", () => {
  const plugin = (range: string | Record<string, string>, body: string) => {
    const dir = scratch("ppd-contract-");
    const requirements = typeof range === "string" ? { paseo: range } : range;
    writeFileSync(join(dir, "paseo-plugin.json"), JSON.stringify({ id: "contract", requirements }));
    writeFileSync(join(dir, "index.client.ts"), `export default function contribute(client: any) {\n  ${body};\n  return () => {};\n}\n`);
    return dir;
  };
  const source = (version: string, evaluator: string) => {
    const root = scratch("ppd-paseo-source-");
    mkdirSync(join(root, "packages/app/src/plugins"), { recursive: true });
    writeFileSync(join(root, "packages/app/package.json"), JSON.stringify({ version }));
    writeFileSync(join(root, "packages/app/src/plugins/evaluate.ts"), evaluator);
    return root;
  };

  const sourceHost = (version: string, evaluator: string) => ({ kind: "source" as const, root: source(version, evaluator) });

  it("uses the oldest app requirements.paseo admits when there is no host", async () => {
    const clientEval = async (dir: string) => (await runChecks(dir, { paseoSource: null, paseoApp: null })).find((r) => r.id === "client-eval");
    expect(await clientEval(plugin(">=0.13.0", fileCall))).toMatchObject({ status: "pass", message: "contributions: addFilePanel (checked as Paseo 0.13.0, rules copied from 0.13.0 and confirmed through 0.15.4)" });
    expect(await clientEval(plugin(">=0.12.0", fileCall))).toMatchObject({ status: "fail", details: [expect.stringContaining("Paseo 0.12.0 has no client.addFilePanel"), "contributions: none (checked as Paseo 0.12.0, rules copied from the 0.11.2 and 0.12.0 release)"] });
  });

  it("warns when the host accepts the client but an older app the range admits rejects it", async () => {
    const host = source("0.14.0", "");
    const notes = (await checkClient(plugin(">=0.12.0", fileCall), { paseoSource: host }))?.notes ?? [];
    expect(notes[0]).toMatch(/^Paseo 0\.12\.0, which requirements\.paseo ">=0\.12\.0" admits, would reject this client .*: Paseo 0\.12\.0 has no client\.addFilePanel/);
    expect((await checkClient(plugin(">=0.13.0", fileCall), { paseoSource: host }))?.notes.filter((note) => note.includes("would reject"))).toEqual([]);
  });

  it("warns when an admitted app is older than any newer rule the host has, not only the 0.13 one", async () => {
    const footer = 'client.addChatFooterItem({ id: "footer", Component: function () {} })';
    const host = source("0.20.3", "");
    const notes = (await checkClient(plugin(">=0.20.0", footer), { paseoSource: host }))?.notes ?? [];
    expect(notes[0]).toMatch(/^Paseo 0\.20\.0, which requirements\.paseo ">=0\.20\.0" admits, would reject this client .*: Paseo 0\.20\.0 has no client\.addChatFooterItem \(added in 0\.20\.3\)/);
    const guarded = (await checkClient(plugin(">=0.20.0", `if (typeof client.addChatFooterItem === "function") ${footer}`), { paseoSource: host }))?.notes ?? [];
    expect(guarded.filter((note) => note.includes("would reject"))).toEqual([]);
  });

  it("evaluates the oldest admitted app only when a rule changed between it and the checked version", () => {
    const host = sourceHost("0.20.3", "");
    expect(clientContract(host, plugin(">=0.20.0", "")).oldest).toEqual({ version: "0.20.0", key: "paseo", range: ">=0.20.0" });
    expect(clientContract(host, plugin(">=0.20.3", "")).oldest).toBeNull();
    expect(clientContract(sourceHost("0.17.6", ""), plugin(">=0.17.0", "")).oldest).toBeNull();
    expect(clientContract(sourceHost("0.16.0", ""), plugin(">=0.16.0-beta.2", "")).oldest).toEqual({ version: "0.16.0-beta.2", key: "paseo", range: ">=0.16.0-beta.2" });
    expect(clientContract(sourceHost("0.13.0", ""), plugin(">=0.12.0", "")).oldest).toEqual({ version: "0.12.0", key: "paseo", range: ">=0.12.0" });
  });

  it("checks against requirements.app, which the app reads instead of requirements.paseo from 0.19.0", async () => {
    const footer = 'client.addChatFooterItem({ id: "footer", Component: function () {} })';
    const contract = (requirements: Record<string, string>, host: ReturnType<typeof sourceHost> | null = null) => clientContract(host, plugin(requirements, ""));
    expect(contract({ paseo: ">=0.13.0", app: ">=0.20.0" }).version).toBe("0.20.0");
    // Older daemons refuse the key, so no app below 0.19.0 loads the plugin whatever the range says.
    expect(contract({ paseo: ">=0.13.0", app: ">=0.15.0" }).version).toBe("0.19.0");
    expect(contract({ paseo: ">=0.13.0", app: ">=0.10.0 <0.12.0 || >=0.20.1" }).version).toBe("0.20.1");
    expect(contract({ paseo: ">=0.13.0", app: "nonsense" }).version).toBe("0.13.0");
    expect(contract({ paseo: ">=0.13.0", app: ">=0.20.0" }, sourceHost("0.20.3", "")).oldest).toEqual({ version: "0.20.0", key: "app", range: ">=0.20.0" });

    const clientEval = (await runChecks(plugin({ paseo: ">=0.13.0", app: ">=0.20.0" }, footer), { paseoSource: null, paseoApp: null })).find((r) => r.id === "client-eval");
    expect(clientEval).toMatchObject({ status: "fail", details: [expect.stringContaining("Paseo 0.20.0 has no client.addChatFooterItem"), expect.stringContaining("(checked as Paseo 0.20.0, ")] });
    const older = (await checkClient(plugin({ paseo: ">=0.13.0", app: ">=0.20.0" }, footer), { paseoSource: source("0.20.3", "") }))?.notes ?? [];
    expect(older[0]).toMatch(/^Paseo 0\.20\.0, which requirements\.app ">=0\.20\.0" admits, would reject this client .* Raise requirements\.app or use only what that release accepts: /);
  });

  it("names requirements.app when it excludes the installed app", async () => {
    const outside = await checkClient(plugin({ paseo: ">=0.13.0", app: ">=0.20.3" }, ""), { paseoSource: source("0.20.0", "") });
    expect(outside?.notes[0]).toBe("the installed Paseo 0.20.0 is outside requirements.app, so it would not load this plugin; checked with Paseo 0.20.3 rules instead");
    const older = await checkClient(plugin({ paseo: ">=0.13.0", app: ">=0.10.0" }, ""), { paseoSource: source("0.18.0", "") });
    expect(older?.notes[0]).toBe("the installed Paseo 0.18.0 predates requirements.app (Paseo 0.19.0), so it would not load this plugin; checked with Paseo 0.19.0 rules instead");
  });

  it("checks against the range's lower bound when the range excludes the installed app", async () => {
    const result = await checkClient(plugin(">=0.13.0", 'client.addAgentPanel({ id: "agent", title: "A", icon: "FileText", Component: function () {} })'), { paseoSource: source("0.12.0", "") });
    expect(result?.errors).toEqual([]);
    expect(result?.notes[0]).toBe("the installed Paseo 0.12.0 is outside requirements.paseo, so it would not load this plugin; checked with Paseo 0.13.0 rules instead");
  });

  it("reads a source checkout's version, raised to the release of the newer methods its evaluator defines", () => {
    expect(paseoHostVersion(sourceHost("0.12.0", "addAgentPanel(contribution) {}\naddFilePanel(contribution) {}"))).toBe("0.13.0-beta.2");
    expect(paseoHostVersion(sourceHost("0.12.0", "addFilePanel(contribution) {}"))).toBe("0.13.0-beta.1");
    expect(paseoHostVersion(sourceHost("0.12.0", "addWorkspacePanel(contribution) {}"))).toBe("0.12.0");
    expect(paseoHostVersion(sourceHost("0.14.0", "addFilePanel(contribution) {}"))).toBe("0.14.0");
    expect(paseoHostVersion(sourceHost("0.15.4", "addSidebarView(contribution) {}\naddComposerPill(contribution) {}"))).toBe("0.16.0-beta.1");
    expect(paseoHostVersion(sourceHost("0.15.4", "onNotificationOpen(handler) {}\naddChatFooterItem(contribution) {}"))).toBe("0.20.3");
    expect(paseoHostVersion(sourceHost("0.19.3", "addComposerPill(contribution) {}"))).toBe("0.19.3");
    expect(paseoHostVersion(null)).toBeUndefined();
  });
});

describe("theme shape (themes/index.ts at v0.13.0, and the optional colors of v0.16.0)", () => {
  const theme = (patch: Record<string, unknown> = {}) => ({
    id: "midnight",
    name: "Midnight",
    appearance: "dark",
    colors: { background: "#101010", foreground: "#fff", raised: "#1a1a1a", control: "#222222", border: "#333333", mutedForeground: "#888888", ring: "#44445566" },
    ...patch,
  });

  it.each(["0.12.0", "0.14.0"])("accepts a complete theme, with or without accent, on %s", (version) => {
    expect(
      errors(
        version,
        ["addTheme", theme()],
        ["addTheme", theme({ id: "daylight", appearance: "light", colors: { ...theme().colors, accent: "#0a84ff" } })],
      ),
    ).toEqual([]);
  });

  it("takes a translation message as the name from 0.13 only", () => {
    expect(errors("0.14.0", ["addTheme", theme({ name: message })])).toEqual([]);
    expect(errors("0.12.0", ["addTheme", theme({ name: message })])).toEqual([
      "Theme midnight has no name: expected a string of 1 to 60 characters",
    ]);
  });

  it("reports an empty name and one over 60 characters", () => {
    expect(errors("0.14.0", ["addTheme", theme({ name: "  " })])).toEqual(["Theme midnight has no name"]);
    expect(errors("0.14.0", ["addTheme", theme({ name: "x".repeat(61) })])).toEqual([
      "Theme midnight has a name of 61 characters: the app allows 60",
    ]);
  });

  it("reports a missing appearance and one the app does not define", () => {
    expect(errors("0.14.0", ["addTheme", theme({ appearance: "auto" })])).toEqual([
      'Theme midnight has an invalid appearance: expected "light" or "dark"',
    ]);
    expect(errors("0.14.0", ["addTheme", { id: "midnight", name: "Midnight", colors: theme().colors }])).toEqual([
      'Theme midnight has an invalid appearance: expected "light" or "dark"',
    ]);
  });

  it("reports missing, unknown and non-hex colors", () => {
    const { background: _dropped, ...rest } = theme().colors;
    expect(errors("0.14.0", ["addTheme", theme({ colors: rest })])).toEqual(["Theme midnight is missing colors: background"]);
    expect(errors("0.14.0", ["addTheme", theme({ colors: { ...theme().colors, surface: "#000000" } })])).toEqual([
      "Theme midnight has colors the app does not accept: surface",
    ]);
    expect(errors("0.14.0", ["addTheme", theme({ colors: { ...theme().colors, border: "red", ring: "#4442" } })])).toEqual([
      "Theme midnight has colors that are not hex colors (#rgb, #rrggbb or #rrggbbaa): border, ring",
    ]);
    expect(errors("0.14.0", ["addTheme", theme({ colors: undefined })])).toEqual([
      "Theme midnight has no colors: expected background, foreground, raised, control, border, mutedForeground, ring and the optional accent",
    ]);
  });

  it("takes accent left undefined, as the optional field does", () => {
    expect(errors("0.14.0", ["addTheme", theme({ colors: { ...theme().colors, accent: undefined } })])).toEqual([]);
  });

  it("takes the sidebar and surface colors from 0.16.0, not in its betas", () => {
    const colors = { ...theme().colors, sidebar: "#111", sidebarHover: "#222222", sidebarSelected: "#33333380", surface3: "#444", surface4: "#555", foregroundExtraMuted: undefined };
    expect(errors("0.16.0", ["addTheme", theme({ colors })])).toEqual([]);
    expect(errors("0.16.0-beta.2", ["addTheme", theme({ colors })])).toEqual([
      "Theme midnight has colors the app does not accept: sidebar, sidebarHover, sidebarSelected, surface3, surface4, foregroundExtraMuted",
    ]);
    expect(errors("0.20.3", ["addTheme", theme({ colors: { ...theme().colors, sidebar: "grey", surface4: null } })])).toEqual([
      "Theme midnight has colors that are not hex colors (#rgb, #rrggbb or #rrggbbaa): sidebar, surface4",
    ]);
    expect(errors("0.20.3", ["addTheme", theme({ colors: undefined })])).toEqual([
      "Theme midnight has no colors: expected background, foreground, raised, control, border, mutedForeground, ring and the optional accent, sidebar, sidebarHover, sidebarSelected, surface3, surface4, foregroundExtraMuted",
    ]);
  });

  it("reports a key the strict schema refuses, and still reports duplicate ids", () => {
    expect(errors("0.14.0", ["addTheme", theme({ swatch: "#000000" })])).toEqual([
      "Theme midnight has keys the app does not accept: swatch",
    ]);
    expect(errors("0.14.0", ["addTheme", theme()], ["addTheme", theme()])).toEqual(["Duplicate theme: midnight"]);
  });
});

describe("rules provenance", () => {
  it("names the release each band of rules was read from", () => {
    expect(rulesProvenance("0.12.0")).toBe("checked as Paseo 0.12.0, rules copied from the 0.11.2 and 0.12.0 release");
    expect(rulesProvenance("0.15.4")).toBe("checked as Paseo 0.15.4, rules copied from 0.13.0 and confirmed through 0.15.4");
    expect(rulesProvenance("0.16.0-beta.1")).toBe("checked as Paseo 0.16.0-beta.1, rules read from 0.22.3");
    expect(rulesProvenance("0.22.2-nightly.20261220.2")).toBe("checked as Paseo 0.22.2-nightly.20261220.2, rules read from 0.22.3");
    expect(rulesProvenance("0.22.2")).toBe("checked as Paseo 0.22.2, rules read from 0.22.3");
    expect(rulesProvenance("0.23.0")).toBe("checked as Paseo 0.23.0, rules read from 0.22.3; newer rules unchecked");
  });
});

describe("client capabilities by release (client-runtime.ts and actions.ts, v0.11.2 to v0.20.3)", () => {
  const subscribe = "client.subscribe({ name: 'events' }, {}, function () {})";

  it.each([
    ["i18n", "0.12.0", "0.13.0-beta.1", "0.13.0", "client.i18n.locale"],
    ["composers", "0.15.4", "0.16.0-beta.1", "0.16.0", "client.composers({ scope: 'workspace' })"],
    ["subscribe", "0.15.4", "0.16.0-beta.1", "0.16.0", subscribe],
    ["workspaceLayout", "0.18.2", "0.19.0-beta.1", "0.19.0", "client.workspaceLayout('w').open({ panelId: 'p' })"],
    ["sidebarView", "0.20.3", "0.21.0", "0.21.0", "client.sidebarView.toggle()"],
    ["lifetimeSignal", "0.20.3", "0.21.0", "0.21.0", "client.lifetimeSignal.aborted"],
    ["sidebarViewStore", "0.20.3", "0.21.0", "0.21.0", "client.sidebarViewStore.get()"],
  ])("%s reads as undefined on %s and is there from %s", async (member, below, since, added, use) => {
    expect([new ClientRules(icons, below).has(member), new ClientRules(icons, since).has(member)]).toEqual([false, true]);
    const unguarded = await evaluateClientBundle(bundle(use), EXAMPLE, { paseoVersion: below, icons });
    expect(unguarded).toMatchObject({ setupError: null, contributions: [] });
    expect(unguarded.contractErrors).toEqual([expect.stringContaining(`Paseo ${below} has no client.${member} (added in ${added}), and the contribution threw: `)]);
    const guarded = `if (client.${member} !== undefined) ${use}; if ("${member}" in client) ${use}`;
    expect(await evaluateClientBundle(bundle(guarded), EXAMPLE, { paseoVersion: below, icons })).toMatchObject({ setupError: null, contractErrors: [] });
    expect(await evaluateClientBundle(bundle(guarded), EXAMPLE, { paseoVersion: since, icons })).toMatchObject({ setupError: null, contractErrors: [] });
  });

  it("has the 0.11.2 capabilities on every release, hosts included", () => {
    for (const member of ["paseo", "rpc", "openSettings", "openScreen", "openSurface", "openPanel", "playAudio", "hosts"]) {
      expect([member, new ClientRules(icons, "0.11.2").has(member)]).toEqual([member, true]);
    }
  });

  it("blames a missing member used after setup, in a promise", async () => {
    const later = await evaluateClientBundle(bundle(`Promise.resolve().then(function () { ${subscribe} })`), EXAMPLE, { paseoVersion: "0.15.4", icons });
    expect(later).toMatchObject({ setupError: null, contractErrors: [expect.stringContaining("Paseo 0.15.4 has no client.subscribe (added in 0.16.0)")] });
  });

  it("reads a name outside the context as undefined, like the app's plain object", async () => {
    const probe = await evaluateClientBundle(
      bundle('if (client.notifications !== undefined || "navigation" in client || typeof client.toString !== "function" || !("rpc" in client)) throw new Error("not like the app")'),
      EXAMPLE,
      { icons },
    );
    expect(probe).toMatchObject({ setupError: null, contractErrors: [] });
    const called = await evaluateClientBundle(bundle("client.navigate('/')"), EXAMPLE, { icons });
    expect(called.contractErrors).toEqual([expect.stringMatching(/^client\.navigate is not part of the app's plugin client context, and the contribution threw: /)]);
  });

  it("warns when the range admits an app that predates a capability the client uses", async () => {
    const dir = scratch("ppd-capability-");
    writeFileSync(join(dir, "paseo-plugin.json"), JSON.stringify({ id: "capability", requirements: { paseo: ">=0.18.0" } }));
    expect(clientContract({ kind: "app", app: "", resources: "", helper: "", version: "0.19.0" }, dir).oldest).toEqual({ version: "0.18.0", key: "paseo", range: ">=0.18.0" });
    const evaluation = await evaluateClientBundle(bundle("client.workspaceLayout('w')"), EXAMPLE, { paseoVersion: "0.18.0", icons });
    expect(evaluation.contractErrors).toEqual([expect.stringContaining("Paseo 0.18.0 has no client.workspaceLayout (added in 0.19.0)")]);
  });
});

describe("client methods added after 0.15.4 (evaluate.ts at v0.20.3)", () => {
  const action = (patch: Record<string, unknown> = {}) => ({ id: "list.next", title: "Next", context: "workspace", run: Component, ...patch });
  const keybinding = (patch: Record<string, unknown> = {}) => ({ action: "list.next", combo: "Cmd+J", ...patch });

  it.each([
    ["addComposerItem", "0.15.4", "0.16.0-beta.1", "0.16.0", "{ id: 'item', Component: function () {} }"],
    ["addNewWorkspaceItem", "0.15.4", "0.16.0-beta.1", "0.16.0", "{ id: 'item', Component: function () {} }"],
    ["addSidebarView", "0.15.4", "0.16.0-beta.1", "0.16.0", "{ id: 'view', title: 'View', Component: function () {} }"],
    ["addWorkspaceRowBadgeItem", "0.16.0-beta.2", "0.16.0", "0.16.0", "{ id: 'badge', title: 'Badge', icon: 'FileText', Component: function () {} }"],
    ["onNotificationOpen", "0.17.6", "0.18.0", "0.18.0", "function () {}"],
    ["addComposerPillItem", "0.19.3", "0.20.0", "0.20.0", "{ id: 'pill', title: 'Pill', Component: function () {} }"],
    ["addAction", "0.19.3", "0.20.0", "0.20.0", "{ id: 'list.next', title: 'Next', context: 'global' }"],
    ["addKeybinding", "0.19.3", "0.20.0", "0.20.0", "{ action: 'list.next', combo: 'Cmd+J' }"],
    ["addChatFooterItem", "0.20.2", "0.20.3", "0.20.3", "{ id: 'footer', Component: function () {} }"],
    ["addSidebarFooterIcon", "0.22.1", "0.22.2-nightly.20261219.1", "0.22.2", "{ id: 'icon', title: 'Icon', icon: 'FileText', Component: function () {} }"],
  ])("%s is absent on %s and present from %s", async (method, below, since, added, arg) => {
    expect([new ClientRules(icons, below).has(method), new ClientRules(icons, since).has(method)]).toEqual([false, true]);
    const call = `client.${method}(${arg})`;
    const unguarded = await evaluateClientBundle(bundle(call), EXAMPLE, { paseoVersion: below, icons });
    expect(unguarded).toMatchObject({ setupError: null, contributions: [] });
    expect(unguarded.contractErrors).toEqual([expect.stringContaining(`Paseo ${below} has no client.${method} (added in ${added}), and the contribution threw: `)]);
    const guards = `if (typeof client.${method} === "function") ${call}; if ("${method}" in client) ${call}`;
    expect(await evaluateClientBundle(bundle(guards), EXAMPLE, { paseoVersion: below, icons })).toMatchObject({ setupError: null, contractErrors: [], contributions: [] });
    const setup = method === "addKeybinding" ? "client.addAction({ id: 'list.next', title: 'Next', context: 'global' }); " : "";
    const present = await evaluateClientBundle(bundle(`${setup}if ("${method}" in client) ${call}`), EXAMPLE, { paseoVersion: since, icons });
    expect(present).toMatchObject({ setupError: null, contractErrors: [] });
    expect(present.contributions.map((entry) => entry.method).at(-1)).toBe(method);
  });

  it("still reports an add* name the app does not define", () => {
    expect(errors("0.20.3", ["addSidebarWidget", { id: "w" }])).toEqual(["client.addSidebarWidget is not part of the app's plugin client context (calling it throws)"]);
  });

  it("checks composer items, New workspace items and chat footer items", () => {
    expect(errors("0.20.3", ["addComposerItem", { id: "c", Component }], ["addNewWorkspaceItem", { id: "n", Component }], ["addChatFooterItem", { id: "f", Component }])).toEqual([]);
    expect(
      errors(
        "0.20.3",
        ["addComposerItem", { id: "Bad", Component }],
        ["addComposerItem", { id: "c", Component: "x" }],
        ["addComposerItem", { id: "c", Component }],
        ["addNewWorkspaceItem", { id: "Bad", Component }],
        ["addNewWorkspaceItem", { id: "n", Component: {} }],
        ["addNewWorkspaceItem", { id: "n", Component }],
        ["addChatFooterItem", { id: "Bad", Component }],
        ["addChatFooterItem", { id: "f" }],
        ["addChatFooterItem", { id: "f", Component }],
      ),
    ).toEqual([
      "Invalid composer item id: Bad",
      "Composer item c is not a component",
      "Duplicate composer item: c",
      "Invalid New workspace item id: Bad",
      "New workspace item n is not a component",
      "Duplicate New workspace item: n",
      "Invalid chat footer item id: Bad",
      "Chat footer item f is not a component",
      "Duplicate chat footer item: f",
    ]);
  });

  it("checks sidebar views, with the SDK's message for a blank title", () => {
    expect(errors("0.16.0-beta.1", ["addSidebarView", { id: "v", title: message, description: 1, Component }])).toEqual([]);
    expect(
      errors(
        "0.20.3",
        ["addSidebarView", { id: "Bad", title: "V", Component }],
        ["addSidebarView", { id: "v", title: " ", Component: null }],
        ["addSidebarView", { id: "v", title: "V", Component }],
      ),
    ).toEqual([
      "Invalid sidebar view id: Bad",
      "Sidebar view v is not a component",
      "Plugin label must be a non-empty string or a translation message",
      "Duplicate sidebar view: v",
    ]);
  });

  it("checks workspace row badge items", () => {
    expect(errors("0.16.0", ["addWorkspaceRowBadgeItem", { id: "b", title: "B", icon: { svg: "<svg></svg>" }, Component }])).toEqual([]);
    expect(
      errors(
        "0.20.3",
        ["addWorkspaceRowBadgeItem", { id: "Bad", title: "B", icon: "FileText", Component }],
        ["addWorkspaceRowBadgeItem", { id: "b", title: " ", icon: "Nope", Component: 1 }],
        ["addWorkspaceRowBadgeItem", { id: "b", title: 1, icon: undefined, Component }],
      ),
    ).toEqual([
      "Invalid workspace row badge item id: Bad",
      "Workspace row badge item b has no title",
      'Workspace row badge item b has an invalid icon: unknown Lucide icon "Nope"',
      "Workspace row badge item b is not a component",
      "Duplicate workspace row badge item: b",
      "Plugin label must be a non-empty string or a translation message",
      "Workspace row badge item b has an invalid icon: expected a Lucide icon name, { svg }, or a component",
    ]);
  });

  it("takes only a function for onNotificationOpen", () => {
    const rules = new ClientRules(icons, "0.18.0");
    rules.register("onNotificationOpen", [Component]);
    rules.register("onNotificationOpen", [{ handler: Component }]);
    expect(rules.errors).toEqual(["onNotificationOpen takes a callback function"]);
  });

  it("checks composer pill items", () => {
    expect(errors("0.20.0", ["addComposerPillItem", { id: "p", title: message, Component }])).toEqual([]);
    expect(
      errors(
        "0.20.0",
        ["addComposerPillItem", { id: "Bad", title: "P", Component }],
        ["addComposerPillItem", { id: "p", title: "", Component: "x" }],
        ["addComposerPillItem", { id: "p", title: null, Component }],
      ),
    ).toEqual([
      "Invalid composer pill item id: Bad",
      "Composer pill item p has no title",
      "Composer pill item p is not a component",
      "Duplicate composer pill item: p",
      "Plugin label must be a non-empty string or a translation message",
    ]);
  });

  it("checks actions, with dotted ids, an optional run and an optional icon", () => {
    expect(
      errors(
        "0.20.0",
        ["addAction", action()],
        ["addAction", { id: "open-1.a.-", title: message, context: "global", icon: Component }],
        ["addAction", { id: " a.1 ", title: "A", context: "agent", icon: "FileText" }],
      ),
    ).toEqual([]);
    expect(
      errors(
        "0.20.0",
        ["addAction", action({ id: "List.next" })],
        ["addAction", action({ id: "list." })],
        ["addAction", action({ id: "a..b" })],
        ["addAction", action({ id: 7 })],
        ["addAction", action()],
        ["addAction", action()],
        ["addAction", action({ id: "b", title: " ", context: "panel", run: "go", icon: "Nope" })],
        ["addAction", action({ id: "c", title: {} })],
      ),
    ).toEqual([
      'Invalid action id: List.next (expected a lowercase id like "list.next")',
      'Invalid action id: list. (expected a lowercase id like "list.next")',
      'Invalid action id: a..b (expected a lowercase id like "list.next")',
      'Invalid action id: 7 (expected a lowercase id like "list.next")',
      "Duplicate action: list.next",
      "Action b has no title",
      "Action b has invalid context",
      "Action b run must be a function",
      'Action b has an invalid icon: unknown Lucide icon "Nope"',
      "Plugin label must be a non-empty string or a translation message",
    ]);
  });

  it("binds only actions added earlier, each binding with its own id", () => {
    expect(errors("0.20.0", ["addAction", action()], ["addKeybinding", keybinding()], ["addKeybinding", keybinding({ id: "list.next-alt", combo: " Cmd+Shift+J " })])).toEqual([]);
    expect(
      errors(
        "0.20.0",
        ["addKeybinding", keybinding()],
        ["addAction", action()],
        ["addKeybinding", keybinding({ action: "list.prev" })],
        ["addKeybinding", keybinding({ action: 1 })],
        ["addKeybinding", keybinding({ action: " list.next " })],
        ["addKeybinding", keybinding()],
        ["addKeybinding", keybinding({ id: "alt" })],
        ["addKeybinding", keybinding({ id: "alt" })],
        ["addKeybinding", keybinding({ id: "Alt" })],
      ),
    ).toEqual([
      'Unknown action "list.next": add it with client.addAction first',
      'Unknown action "list.prev": add it with client.addAction first',
      'Unknown action "1": add it with client.addAction first',
      `Keybinding for list.next needs its own id: the action's first keybinding already uses "list.next"`,
      "Duplicate keybinding: alt",
      'Invalid keybinding id: Alt (expected a lowercase id like "list.next")',
    ]);
  });

  it("gives an explicit keybinding id and an action's default binding one namespace", () => {
    expect(
      errors(
        "0.20.0",
        ["addAction", action({ id: "x" })],
        ["addAction", action()],
        ["addKeybinding", keybinding({ id: "x" })],
        ["addKeybinding", keybinding({ action: "x" })],
      ),
    ).toEqual([`Keybinding for x needs its own id: the action's first keybinding already uses "x"`]);
  });

  it.each(["Cmd+J", "Mod+Shift+?", "Ctrl+Alt+F12", "Cmd+K Cmd+S", "Escape", "Shift+Shift+Space", "Digit", "Cmd+\\", "Cmd+toString", "constructor"])(
    "accepts the combo %j, as the app's parseChordString does",
    (combo) => {
      expect(errors("0.20.0", ["addAction", action()], ["addKeybinding", keybinding({ combo })])).toEqual([]);
    },
  );

  it.each(["", " ", "Cmd+j", "Cmd", "Cmd+", "Cmd++", "Cmd+J+K", "Cmd+K  Cmd+S", "Command+J", "cmd+J", "F13", "Plus", 5, undefined])(
    "rejects the combo %j with the app's message",
    (combo) => {
      expect(errors("0.20.0", ["addAction", action()], ["addKeybinding", keybinding({ combo })])).toEqual([`Invalid combo for keybinding list.next: ${String(combo)}`]);
    },
  );

  it("takes only a scope in when", () => {
    expect(
      errors(
        "0.20.0",
        ["addAction", action()],
        ["addKeybinding", keybinding({ id: "a", when: {} })],
        ["addKeybinding", keybinding({ id: "b", when: [] })],
        ["addKeybinding", keybinding({ id: "c", when: { scope: "list.view" } })],
      ),
    ).toEqual([]);
    expect(
      errors(
        "0.20.0",
        ["addAction", action()],
        ["addKeybinding", keybinding({ id: "a", when: { scope: "list", focus: true } })],
        ["addKeybinding", keybinding({ id: "b", when: "list" })],
        ["addKeybinding", keybinding({ id: "c", when: null })],
        ["addKeybinding", keybinding({ id: "d", when: { scope: "List" } })],
      ),
    ).toEqual([
      "Keybinding a: when supports only scope",
      "Keybinding b: when supports only scope",
      "Keybinding c: when supports only scope",
      'Invalid keybinding d scope: List (expected a lowercase id like "list.next")',
    ]);
  });

  it("runs Command Center action items from 0.20.0, which take nothing else", () => {
    expect(errors("0.20.0", ["addAction", action()], ["addCommandCenterItem", { id: "next", action: "list.next", keywords: ["n"] }])).toEqual([]);
    expect(
      errors(
        "0.20.0",
        ["addCommandCenterItem", { id: "early", action: "list.next" }],
        ["addAction", action()],
        ["addCommandCenterItem", { id: "loose", action: undefined }],
        ["addCommandCenterItem", { id: "titled", action: "list.next", title: undefined }],
        ["addCommandCenterItem", { id: "select", action: "list.next", onSelect: Component }],
      ),
    ).toEqual([
      'Unknown action "list.next": add it with client.addAction first',
      'Unknown action "undefined": add it with client.addAction first',
      "Command Center item titled runs an action, so it takes its title, icon and context from the action and has no onSelect",
      "Command Center item select runs an action, so it takes its title, icon and context from the action and has no onSelect",
    ]);
    expect(errors("0.19.3", ["addCommandCenterItem", { id: "next", action: "list.next" }])).toEqual([
      "Plugin label must be a non-empty string or a translation message",
      "Command Center item next has an invalid icon: expected a Lucide icon name, { svg }, or a component",
      "Command Center item next has invalid context",
      "Command Center item next has no callback",
    ]);
  });

  it("checks panel minWidth, params and identity from 0.20.0", () => {
    const panel = (id: string, patch: Record<string, unknown> = {}) => ({ id, title: "P", icon: "FileText", Component, ...patch });
    const fields = { minWidth: 320, params: { safeParse: Component }, identity: Component };
    expect(errors("0.20.0", ["addWorkspacePanel", panel("w", fields)], ["addAgentPanel", panel("a", fields)], ["addFilePanel", filePanel({ minWidth: 0.5 })])).toEqual([]);
    const calls: [string, Record<string, unknown>][] = [
      ["addWorkspacePanel", panel("zero", { minWidth: 0 })],
      ["addWorkspacePanel", panel("inf", { minWidth: Infinity })],
      ["addAgentPanel", panel("text", { minWidth: "320" })],
      ["addWorkspacePanel", panel("nil", { params: null, identity: null })],
      ["addAgentPanel", panel("shape", { params: { parse: Component }, identity: "id", minWidth: -1 })],
      ["addFilePanel", filePanel({ minWidth: Number.NaN })],
    ];
    expect(errors("0.20.0", ...calls)).toEqual([
      "Workspace panel zero minWidth must be a positive finite number",
      "Workspace panel inf minWidth must be a positive finite number",
      "Workspace panel text minWidth must be a positive finite number",
      "Workspace panel nil has invalid params schema",
      "Workspace panel nil has invalid identity function",
      "Workspace panel shape has invalid params schema",
      "Workspace panel shape has invalid identity function",
      "Workspace panel shape minWidth must be a positive finite number",
      "File panel pdf minWidth must be a positive finite number",
    ]);
    expect(errors("0.19.3", ...calls)).toEqual([]);
  });
});

describe("addSidebarFooterIcon (evaluate.ts at v0.22.2)", () => {
  it("checks a footer icon like a footer item, in the footer items' id namespace", () => {
    const item = (patch: Record<string, unknown> = {}) => ({ id: "inbox", title: "Inbox", icon: "FileText", Component, ...patch });
    expect(errors("0.22.2", ["addSidebarFooterIcon", item()], ["addSidebarFooterItem", item({ id: "other" })])).toEqual([]);
    expect(errors("0.22.2", ["addSidebarFooterItem", item()], ["addSidebarFooterIcon", item()], ["addSidebarFooterIcon", item({ id: "blank", title: " " })])).toEqual([
      "Duplicate sidebar footer item: inbox",
      "Sidebar item blank has no title",
    ]);
  });
});

describe("what the app skips instead of rejecting the client (evaluate.ts at v0.21.0 to v0.22.2)", () => {
  const panel = (id: string, patch: Record<string, unknown> = {}) => ({ id, title: "P", icon: "FileText", Component, ...patch });
  const action = (patch: Record<string, unknown> = {}) => ({ id: "list.next", title: "Next", context: "workspace", ...patch });
  const theme = (patch: Record<string, unknown> = {}) => ({
    id: "midnight",
    name: "Midnight",
    appearance: "dark",
    colors: { background: "#101010", foreground: "#fff", raised: "#1a1a1a", control: "#222222", border: "#333333", mutedForeground: "#888888", ring: "#444444" },
    ...patch,
  });

  it("warns about panel locations it does not support and skips a panel with none, freeing its id", () => {
    expect(
      outcome(
        "0.21.0",
        ["addWorkspacePanel", panel("w", { locations: ["workspace", "dock"] })],
        ["addWorkspacePanel", panel("x", { locations: ["dock"], minWidth: 0 })],
        ["addWorkspacePanel", panel("x")],
        ["addAgentPanel", panel("n", { locations: ["workspace", 5] })],
        ["addAgentPanel", panel("d", { locations: ["dock", "dock"] })],
        ["addWorkspacePanel", panel("e", { locations: [] })],
      ),
    ).toEqual({
      errors: ["Workspace panel n has invalid location", "Workspace panel d has duplicate locations", "Workspace panel e must support at least one location"],
      warnings: ["Workspace panel w ignored unsupported locations: dock", "Workspace panel x ignored unsupported locations: dock", "Skipping workspace panel x: no supported locations"],
    });
    expect(errors("0.20.3", ["addWorkspacePanel", panel("w", { locations: ["workspace", "dock"] })])).toEqual(["Workspace panel w has invalid location: dock"]);
  });

  it("skips a workspace panel with a context string it does not know, before reading anything else", () => {
    expect(outcome("0.21.0", ["addWorkspacePanel", { id: "Bad_Id", context: "dock" }], ["addWorkspacePanel", panel("p", { context: 3 })])).toEqual({
      errors: ["Workspace panel p has invalid context"],
      warnings: ['Skipping workspace panel Bad_Id: unsupported context "dock"'],
    });
    expect(errors("0.20.3", ["addWorkspacePanel", panel("p", { context: "dock" })])).toEqual(["Workspace panel p has invalid context"]);
  });

  it("ignores file matcher keys it does not know and skips a file panel left with no matchers", () => {
    expect(
      outcome(
        "0.21.0",
        ["addFilePanel", filePanel({ files: { extensions: ["pdf"], globs: ["*.pdf"] } })],
        ["addFilePanel", filePanel({ id: "glob", files: { globs: ["*.pdf"] }, Component: null })],
        ["addFilePanel", filePanel({ id: "glob" })],
        ["addFilePanel", filePanel({ id: "bad", files: { extensions: [".pdf"], globs: ["*.pdf"] } })],
        ["addFilePanel", filePanel({ id: "empty", files: {} })],
        ["addFilePanel", filePanel({ id: "none", files: { extensions: [] } })],
      ),
    ).toEqual({
      errors: ["File panel bad has invalid selector", "File panel empty has invalid selector", "File panel none has invalid selector"],
      warnings: [
        "File panel pdf ignored unknown matcher keys: globs",
        "File panel glob ignored unknown matcher keys: globs",
        "Skipping file panel glob: no supported file matchers",
        "File panel bad ignored unknown matcher keys: globs",
      ],
    });
  });

  it("skips an action with a context string it does not know, and the keybindings and Command Center items that run it", () => {
    expect(
      outcome(
        "0.21.0",
        ["addAction", action({ context: "terminal" })],
        ["addKeybinding", { action: "list.next", combo: "not a combo" }],
        ["addCommandCenterItem", { id: "next", action: "list.next" }],
        ["addCommandCenterItem", { id: "next", title: "Next", icon: "FileText", context: "global", onSelect: Component }],
        ["addCommandCenterItem", { id: "titled", action: "list.next", title: "Next" }],
        ["addAction", action()],
        ["addAction", action({ id: "n", context: 1 })],
      ),
    ).toEqual({
      errors: [
        "Command Center item titled runs an action, so it takes its title, icon and context from the action and has no onSelect",
        "Duplicate action: list.next",
        "Action n has invalid context",
      ],
      warnings: [
        'Skipping action list.next: unsupported context "terminal"',
        'Skipping keybinding for skipped action "list.next"',
        'Skipping Command Center item next for skipped action "list.next"',
      ],
    });
  });

  it("skips a keybinding whose when has keys it does not know, and takes only an object", () => {
    expect(
      outcome(
        "0.21.0",
        ["addAction", action()],
        ["addKeybinding", { id: "a", action: "list.next", combo: "Cmd+J", when: { scope: "list", focus: true } }],
        ["addKeybinding", { id: "a", action: "list.next", combo: "Cmd+J" }],
        ["addKeybinding", { id: "b", action: "list.next", combo: "Cmd+J", when: [] }],
      ),
    ).toEqual({ errors: ["Keybinding b: when supports only scope"], warnings: ["Skipping keybinding a: unsupported when predicate keys (focus)"] });
  });

  it("skips Command Center items, slash commands and timeline transformers it cannot place, freeing their ids", () => {
    const item = (patch: Record<string, unknown> = {}) => ({ id: "open", title: "Open", icon: "FileText", context: "global", onSelect: Component, ...patch });
    const command = (patch: Record<string, unknown> = {}) => ({ name: "note", description: "Note", argumentHint: "", context: "agent", onSubmit: Component, ...patch });
    const transformer = (patch: Record<string, unknown> = {}) => ({ id: "t", query: { itemType: "tool_call" }, transform: Component, ...patch });
    expect(
      outcome(
        "0.21.0",
        ["addCommandCenterItem", item({ context: "terminal", onSelect: undefined })],
        ["addCommandCenterItem", item()],
        ["addSlashCommand", command({ context: "terminal" })],
        ["addSlashCommand", command()],
        ["addTimelineTransformer", transformer({ query: { itemType: "attachment" }, transform: undefined })],
        ["addTimelineTransformer", transformer()],
        ["addCommandCenterItem", item({ id: "n", context: null })],
      ),
    ).toEqual({
      errors: ["Command Center item n has invalid context"],
      warnings: [
        'Skipping Command Center item open: unsupported context "terminal"',
        'Skipping client slash command note: unsupported context "terminal"',
        'Skipping timeline transformer t: unsupported item type "attachment"',
      ],
    });
  });

  it("ignores unknown theme keys and skips a theme its schema refuses, freeing its id", () => {
    expect(
      outcome(
        "0.21.0",
        ["addTheme", theme({ swatch: "#000000", colors: { ...theme().colors, surface: "#000000" } })],
        ["addTheme", theme({ id: "dusk", appearance: "auto" })],
        ["addTheme", theme({ id: "dusk" })],
        ["addTheme", theme({ id: "dusk" })],
      ),
    ).toEqual({
      errors: ["Duplicate theme: dusk"],
      warnings: [
        "Theme midnight ignored unknown fields: swatch",
        "Theme midnight colors ignored unknown fields: surface",
        'Skipping unsupported theme dusk: Theme dusk has an invalid appearance: expected "light" or "dark"',
      ],
    });
    expect(errors("0.20.3", ["addTheme", theme({ swatch: "#000000" })])).toEqual(["Theme midnight has keys the app does not accept: swatch"]);
  });

  it("evaluates the oldest admitted app when the range reaches below 0.21.0, which still rejects what 0.21.0 skips", async () => {
    const dir = scratch("ppd-skips-");
    writeFileSync(join(dir, "paseo-plugin.json"), JSON.stringify({ id: "skips", requirements: { paseo: ">=0.20.3" } }));
    expect(clientContract({ kind: "app", app: "", resources: "", helper: "", version: "0.22.2" }, dir).oldest).toEqual({ version: "0.20.3", key: "paseo", range: ">=0.20.3" });
    const call = "client.addTheme({ id: 'midnight', name: 'Midnight', appearance: 'auto', colors: {} })";
    expect((await evaluateClientBundle(bundle(call), EXAMPLE, { paseoVersion: "0.22.2", icons })).contractErrors).toEqual([]);
    expect((await evaluateClientBundle(bundle(call), EXAMPLE, { paseoVersion: "0.20.3", icons })).contractErrors).toContain(
      'Theme midnight has an invalid appearance: expected "light" or "dark"',
    );
  });
});
