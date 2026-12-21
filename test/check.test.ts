import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { assertWithinRpcBudget, measureRpc } from "../src/check/budget.ts";
import { bundleRequires, disallowedClientRequires, disallowedServerRequires, evaluateClientBundle, evaluateFactory, evaluateServerBundle } from "../src/check/bundle.ts";
import { atLeast, SKIPS_UNSUPPORTED_0_21 } from "../src/check/client-rules.ts";
import { compileLikePaseo, compileWithHost, findPaseoApp, findPaseoHost, findPaseoSource, fixHermesInterop, paseoHostVersion } from "../src/check/compile.ts";
import { classSyntaxErrors, findHermes, hermesParse, hermesSmoke } from "../src/check/hermes.ts";
import { runChecks } from "../src/check/index.ts";
import { manifestFindings } from "../src/check/manifest.ts";
import { APP_WEB_BUNDLES, appIconNames, parseBaseNames, parseBundleIconNames, parseLucideNames, SOURCE_ICON_NAMES, sourceIconNames, staticIconNames } from "../src/check/lucide.ts";
import { EXAMPLE, FIXTURES, scratch } from "./helpers.ts";

const GOOD = EXAMPLE;
const BAD = join(FIXTURES, "bad-plugin");
const SETTINGS = join(FIXTURES, "settings-handle");
const PASEO_SOURCE = findPaseoSource();
const PASEO_APP = findPaseoApp();
const HOST = findPaseoHost();
const HERMES = findHermes(GOOD);
/** What a host does with an unknown Lucide name in a contribution: throws before 0.21.0, draws a fallback from it. */
const unknownIconStatus = (host: ReturnType<typeof findPaseoHost>) => (atLeast(paseoHostVersion(host) ?? "0.0.0", SKIPS_UNSUPPORTED_0_21) ? "warn" : "fail");

/** The example plugin with a setup that sends a notification (server.notifications, Paseo 0.18.0). */
function notifyingPlugin(): string {
  const dir = join(scratch("ppd-notify-"), "plugin");
  cpSync(GOOD, dir, { recursive: true });
  const server = join(dir, "index.server.ts");
  writeFileSync(server, readFileSync(server, "utf8").replace("  server.handle(", '  void server.notifications.send({ title: "Hello", body: "loaded" });\n  server.handle('));
  return dir;
}

describe("bundle requires", () => {
  it("lists runtime requires and flags modules outside the host lists", () => {
    const bundle = 'var a = require("react"); var b = require("react-native-gesture-handler"); var c = require("node:fs"); var d = require("zod");';
    expect(bundleRequires(bundle)).toEqual(["node:fs", "react", "react-native-gesture-handler", "zod"]);
    expect(disallowedClientRequires(bundle)).toEqual(["node:fs", "react-native-gesture-handler"]);
    expect(disallowedServerRequires(bundle)).toEqual(["react", "react-native-gesture-handler"]);
  });
});

describe("compiled fixtures", () => {
  it("evaluates the good server bundle and registers its RPC", async () => {
    const evaluation = evaluateServerBundle(await compileLikePaseo(join(GOOD, "index.server.ts"), "server"), GOOD);
    expect([...evaluation.handlers.keys()]).toEqual(["hello.greet"]);
    expect(await evaluation.handlers.get("hello.greet")!({ name: "you" }, {})).toMatchObject({ text: expect.stringMatching(/^Hello, you!/), count: 1 });
  });

  it("gives the server a notifications object whose send works during setup and is recorded", async () => {
    const dir = notifyingPlugin();
    const evaluation = evaluateServerBundle(await compileLikePaseo(join(dir, "index.server.ts"), "server"), dir);
    expect(evaluation.contractErrors).toEqual([]);
    expect(evaluation.registrations).toEqual(["notifications.send", "handle"]);
  });

  it.skipIf(!PASEO_APP)("gives the server a notifications object under the installed Paseo app too", async () => {
    const result = await compileWithHost(notifyingPlugin(), { kind: "app", ...PASEO_APP! });
    expect(result.error).toBeUndefined();
    expect(result.registrations).toEqual(["notifications.send", "handle"]);
  }, 120_000);

  it("keeps re-exported host module getters lazy, like Paseo 0.18's fixHermesInteropLoopBinding", async () => {
    const dir = scratch("ppd-interop-");
    writeFileSync(join(dir, "index.client.ts"), 'export * from "react-native";\nexport default function contribute() { return () => {}; }\n');
    const bundle = await compileLikePaseo(join(dir, "index.client.ts"), "client");
    expect(bundle).toContain("get:(k=>()=>from[k])(key)");
    expect(bundle).not.toContain("value:from[key]");
    const host = { Platform: { OS: "ios" }, get DevMenu(): never { throw new Error("unrelated getter ran") } };
    expect(typeof evaluateFactory(bundle, () => host)).toBe("function");
    expect(await compileLikePaseo(join(dir, "index.client.ts"), "client", "0.17.6")).toContain("value:from[key]");
  });

  it("compiles like the release it checks: .svg loader from 0.13, client minify from 0.15, lazy interop from 0.18", async () => {
    const dir = scratch("ppd-releases-");
    writeFileSync(join(dir, "icon.svg"), "<svg></svg>");
    writeFileSync(join(dir, "index.client.ts"), 'import icon from "./icon.svg";\nexport * from "react-native";\nexport default function contribute() { return () => icon; }\n');
    writeFileSync(join(dir, "index.server.ts"), 'export * from "@getpaseo/plugin";\nexport default function contribute() { return () => {}; }\n');
    const compile = (version: string, target: "client" | "server" = "client") => compileLikePaseo(join(dir, `index.${target}.ts`), target, version);
    await expect(compile("0.12.0")).rejects.toThrow(/No loader is configured for ".svg" files/);
    expect(await compile("0.14.0")).toContain("value: from[key]");
    expect(await compile("0.15.0-beta.1")).toContain("value:from[key]");
    expect(await compile("0.18.0")).toContain('"<svg></svg>"');
    expect(await compile("0.20.3", "server")).toContain("get: ((k) => () => from[k])(key)");
    expect(await compile("0.22.2", "server")).toContain("get: ((k) => () => from[k])(key)");
  });

  it("rewrites only esbuild's interop helper from 0.22.2, suffixed names included, like compiler-build.ts", () => {
    const helper = "    __defProp2(to2, key2, { get: () => from2[key2], enumerable: !(desc = __getOwnPropDesc(from2, key2)) || desc.enumerable });";
    const own = 'const getter = { get: () => from[key] };';
    const code = `${own}\n${helper}\n${helper}`;
    expect(fixHermesInterop(code, "0.22.2")).toBe(`${own}\n${helper.replace("() => from2[key2]", "((k) => () => from2[k])(key2)")}\n${helper}`);
    expect(fixHermesInterop(code, "0.22.2-nightly.20261220.2")).toBe(fixHermesInterop(code, "0.22.2"));
    // 0.22.1 and earlier rewrite every unsuffixed match, the plugin's own code included, and miss the suffixed helper.
    expect(fixHermesInterop(code, "0.22.1")).toBe(`const getter = { get: ((k) => () => from[k])(key) };\n${helper}\n${helper}`);
  });

  // The approximation's drift alarm: the weekly job runs this against Paseo main through PASEO_SOURCE.
  it.skipIf(!HOST)("compiles the client byte for byte like the real compiler (PASEO_SOURCE or the installed app)", async () => {
    const real = await compileWithHost(GOOD, HOST!);
    expect(await compileLikePaseo(join(GOOD, "index.client.tsx"), "client", paseoHostVersion(HOST))).toBe(real.clientBundle);
  }, 120_000);

  it("records client contributions and their icons under stub host modules", async () => {
    const evaluation = await evaluateClientBundle(await compileLikePaseo(join(GOOD, "index.client.tsx"), "client"), GOOD);
    expect(evaluation.contributions.map((c) => c.method)).toEqual(["addWorkspacePanel", "addCommandCenterItem"]);
    expect(evaluation.icons).toEqual(["Hand", "MessageCircle"]);
    expect(evaluation.setupError).toBeNull();
  });

  it("applies the app's registration rules: unknown icons, ids and missing cleanup are contract errors", async () => {
    const good = await evaluateClientBundle(await compileLikePaseo(join(GOOD, "index.client.tsx"), "client"), GOOD, { icons: new Set(["Hand", "MessageCircle"]) });
    expect(good.contractErrors).toEqual([]);
    const bundle = `(function(require) { const m = { exports: {} }; m.exports.default = function (client) {
      client.addWorkspacePanel({ id: "Bad_Id", title: "x", icon: "HandWave", context: "workspace", Component: function () {} });
      client.addSidebarWidget({ id: "w" });
    }; return m.exports; })`;
    const bad = await evaluateClientBundle(bundle, GOOD, { icons: new Set(["Hand"]) });
    expect(bad.contractErrors).toEqual([
      "Invalid workspace panel id: Bad_Id",
      "client.addSidebarWidget is not part of the app's plugin client context (calling it throws)",
      "Plugin contribution must return a cleanup function",
    ]);
    const icon = await evaluateClientBundle(bundle.replace("Bad_Id", "panel"), GOOD, { icons: new Set(["Hand"]), paseoVersion: "0.20.3" });
    expect(icon.contractErrors).toContain('Workspace panel panel has an invalid icon: unknown Lucide icon "HandWave"');
    // From 0.21.0 the app draws a fallback icon and keeps the panel.
    const fallback = await evaluateClientBundle(bundle.replace("Bad_Id", "panel"), GOOD, { icons: new Set(["Hand"]), paseoVersion: "0.21.0" });
    expect(fallback.contractErrors).not.toContain('Workspace panel panel has an invalid icon: unknown Lucide icon "HandWave"');
    expect(fallback.contractWarnings).toEqual(['Workspace panel panel uses unknown Lucide icon "HandWave"; rendering fallback']);
  });

  it("throws the app's error for a module the host does not provide", async () => {
    const bundle = '(function(require) { const m = { exports: {} }; require("react-native-svg"); m.exports.default = function () {}; return m.exports; })';
    await expect(evaluateClientBundle(bundle, GOOD)).rejects.toThrow('Module "react-native-svg" is not available in plugin client code');
  });

  it("finds class syntax that Hermes rejects", async () => {
    expect(await classSyntaxErrors(await compileLikePaseo(join(GOOD, "index.client.tsx"), "client"))).toEqual([]);
    expect((await classSyntaxErrors(await compileLikePaseo(join(BAD, "index.client.tsx"), "client"))).length).toBeGreaterThan(0);
  });
});

describe("runChecks", () => {
  it("passes the example plugin on the approximation and labels it as such", async () => {
    const results = await runChecks(GOOD, { paseoSource: null, paseoApp: null });
    expect(results.filter((r) => r.status === "fail")).toEqual([]);
    expect(results.find((r) => r.id === "paseo-compile")).toMatchObject({ status: "skip", message: expect.stringMatching(/^APPROXIMATION: .*--approx/) });
    expect(results.find((r) => r.id === "approx-compile")?.message).toMatch(/^approximation:/);
  });

  it.skipIf(!PASEO_APP)("compiles with the installed Paseo app and checks icons against its exact set (macOS with Paseo.app)", async () => {
    const good = await runChecks(GOOD, { paseoSource: null });
    expect(good.filter((r) => r.status === "fail")).toEqual([]);
    expect(good.find((r) => r.id === "paseo-compile")?.message).toMatch(/Paseo [\d.]+ app/);
    expect(good.find((r) => r.id === "approx-compile")).toBeUndefined();
    expect(good.find((r) => r.id === "lucide-icons")).toMatchObject({ status: "pass", message: expect.stringMatching(/\d{4} Lucide icons of the Paseo/) });
    const bad = await runChecks(BAD, { paseoSource: null });
    const app = findPaseoHost({ paseoSource: null });
    expect(bad.find((r) => r.id === "lucide-icons")).toMatchObject({ status: unknownIconStatus(app), message: expect.stringContaining("NotARealIconName") });
    // The message is the installed app's: "Unknown Lucide icon: X" before 0.13, "... has an invalid icon: unknown Lucide icon "X"" from 0.13,
    // "... uses unknown Lucide icon "X"; rendering fallback" from 0.21.0, next to the 0.11.0 error the fixture's range admits.
    expect(bad.find((r) => r.id === "client-eval")?.details?.some((detail) => /unknown Lucide icon:? "?NotARealIconName/i.test(detail))).toBe(true);
  }, 120_000);

  it("fails the bad fixture on boundaries, server evaluation and class syntax", async () => {
    const results = await runChecks(BAD, { paseoSource: null });
    const failed = results.filter((r) => r.status === "fail").map((r) => r.id);
    expect(failed).toEqual(expect.arrayContaining(["imports", "server-eval", "hermes-class"]));
    const imports = results.find((r) => r.id === "imports")!;
    expect(imports.details!.join("\n")).toMatch(/node:fs: Node modules are server-only/);
    expect(imports.details!.join("\n")).toMatch(/react-native-gesture-handler: no gesture-handler/);
    expect(imports.details!.join("\n")).toMatch(/server\/react-leak.ts imports react: React is client-only/);
  });

  it("gives server.registerSettings a handle whose read and subscribe work, like the host", async () => {
    const approx = await runChecks(SETTINGS, { paseoSource: null, paseoApp: null });
    expect(approx.find((r) => r.id === "server-eval")).toMatchObject({ status: "pass" });
  });

  it.skipIf(!PASEO_APP)("gives server.registerSettings a settings handle under the installed Paseo app too", async () => {
    const real = await runChecks(SETTINGS, { paseoSource: null });
    expect(real.find((r) => r.id === "server-eval")).toMatchObject({ status: "pass" });
  }, 120_000);

  it("warns when a bundle is over budget", async () => {
    const results = await runChecks(GOOD, { paseoSource: null, maxClientBytes: 10 });
    expect(results.find((r) => r.id === "bundle-size")?.status).toBe("warn");
  });

  it.skipIf(!PASEO_SOURCE)("compiles with Paseo's real compiler and validates Lucide names (needs PASEO_SOURCE)", async () => {
    const good = await runChecks(GOOD, { paseoSource: PASEO_SOURCE });
    expect(good.find((r) => r.id === "paseo-compile")?.status).toBe("pass");
    expect(good.find((r) => r.id === "lucide-icons")?.status).toBe("pass");
    const bad = await runChecks(BAD, { paseoSource: PASEO_SOURCE });
    const status = unknownIconStatus(findPaseoHost({ paseoSource: PASEO_SOURCE }));
    expect(bad.find((r) => r.id === "lucide-icons")).toMatchObject({ status, message: expect.stringContaining("NotARealIconName") });
  }, 300_000);
});

describe("Hermes", () => {
  it.skipIf(!HERMES.hermesc)("hermesc rejects the class fixture and accepts the good one", async () => {
    expect(hermesParse(HERMES.hermesc!, await compileLikePaseo(join(GOOD, "index.client.tsx"), "client")).ok).toBe(true);
    expect(hermesParse(HERMES.hermesc!, await compileLikePaseo(join(BAD, "index.client.tsx"), "client")).ok).toBe(false);
  });

  it.skipIf(!HERMES.hermes)("the Hermes VM runs the good contribution and reports its icons", async () => {
    const smoke = hermesSmoke(HERMES.hermes!, await compileLikePaseo(join(GOOD, "index.client.tsx"), "client"));
    expect(smoke).toMatchObject({ ok: true, registered: ["addWorkspacePanel", "addCommandCenterItem"], icons: ["Hand", "MessageCircle"] });
  });
});

describe("Lucide names", () => {
  it("parses exported names and aliases from the type declarations", () => {
    const names = parseLucideNames("declare const FileText: LucideIcon;\ndeclare const Hand: LucideIcon;\nexport { FileText, FileText as FileTextIcon, Hand };\n");
    expect([...names].sort()).toEqual(["FileText", "FileTextIcon", "Hand"]);
  });

  it("reads icon names from the app's Metro web bundle, without Icon", () => {
    const bundle = '__d(function(g,r,i,a,m,e,d){Object.defineProperty(f,"AArrowDown",{enumerable:!0,get:function(){return g.default}}),Object.defineProperty(f,"ArrowLeft",{enumerable:!0,get:function(){return $t.default}}),Object.defineProperty(f,"Icon",{enumerable:!0,get:function(){return pne.default}}),Object.defineProperty(f,"LucideProvider",{enumerable:!0,get:function(){return b.LucideProvider}})},1);__d(function(){},2)';
    expect([...parseBundleIconNames(bundle)].sort()).toEqual(["AArrowDown", "ArrowLeft"]);
  });

  it("expands Paseo's LUCIDE_BASE_NAMES list into N, NIcon and LucideN", () => {
    const names = parseBaseNames('export const LUCIDE_BASE_NAMES =\n  "AArrowDown Hand";\n')!;
    expect([...names].sort()).toEqual(["AArrowDown", "AArrowDownIcon", "Hand", "HandIcon", "LucideAArrowDown", "LucideHand"]);
    expect(parseBaseNames('Object.defineProperty(f,"AArrowDown",{enumerable:!0})')).toBeNull();
  });

  it("prefers the app's LUCIDE_BASE_NAMES chunk and falls back to the exports of any chunk", () => {
    const exportsChunk = '__d(function(g,r,i,a,m,e,d){Object.defineProperty(f,"AArrowDown",{enumerable:!0,get:function(){return g.default}}),Object.defineProperty(f,"LucideProvider",{enumerable:!0,get:function(){return b.default}})},1);';
    const before = scratch("ppd-icons-");
    mkdirSync(join(before, APP_WEB_BUNDLES), { recursive: true });
    writeFileSync(join(before, APP_WEB_BUNDLES, "index-1.js"), exportsChunk);
    expect(appIconNames(before)!.names.has("AArrowDown")).toBe(true);
    const after = scratch("ppd-icons-");
    mkdirSync(join(after, APP_WEB_BUNDLES), { recursive: true });
    writeFileSync(join(after, APP_WEB_BUNDLES, "catalog-1.js"), exportsChunk);
    writeFileSync(join(after, APP_WEB_BUNDLES, "index-1.js"), 'Object.defineProperty(e,"LUCIDE_BASE_NAMES",{enumerable:!0,get:function(){return o}});const o="AArrowDown Hand"');
    const icons = appIconNames(after)!;
    expect(icons.source).toMatch(/index-1\.js$/);
    expect(icons.names.has("LucideHand")).toBe(true);
    expect(icons.names.has("LucideProvider")).toBe(false);
  });

  it("reads names.ts from a Paseo checkout at 0.20.0 or later", () => {
    const root = scratch("ppd-src-");
    mkdirSync(join(root, SOURCE_ICON_NAMES, ".."), { recursive: true });
    writeFileSync(join(root, SOURCE_ICON_NAMES), 'export const LUCIDE_BASE_NAMES =\n  "AArrowDown Hand";\n');
    expect(sourceIconNames(root)).toMatchObject({ source: join(root, SOURCE_ICON_NAMES) });
    expect(sourceIconNames(root)!.names.has("HandIcon")).toBe(true);
    expect(sourceIconNames(scratch("ppd-src-"))).toBeNull();
  });

  it.skipIf(!PASEO_APP)("reads the installed app's icon set", () => {
    const icons = appIconNames(PASEO_APP!.resources)!;
    expect(icons.names.size).toBeGreaterThan(5000);
    expect(icons.names.has("Hand")).toBe(true);
    expect(icons.names.has("HandWave")).toBe(false);
    for (const notIcon of ["Icon", "createLucideIcon", "LucideProvider", "useLucideContext"]) expect(icons.names.has(notIcon)).toBe(false);
  });

  it("finds icon literals in client source", () => {
    expect(staticIconNames(`{ icon: "FileText" } <Button icon="Search" /> <Icon name={"ZoomIn"} size={4} />`).sort()).toEqual(["FileText", "Search", "ZoomIn"]);
  });
});

describe("manifest rules (vendored from Paseo's manifest.ts)", () => {
  it("accepts the example, warns on unknown keys, rejects bad shapes", () => {
    const base = { id: "hello", requirements: { paseo: ">=0.11.2" } };
    expect(manifestFindings({ ...base, $comment: "x" })).toEqual({ errors: [], warnings: [] });
    expect(manifestFindings({ ...base, requirement: {} }).warnings).toEqual(['unknown key "requirement" is ignored by Paseo (typo?)']);
    expect(manifestFindings({ ...base, media: "a.png", icon: "icon.svg", build: [["npm", " "]] }).errors).toEqual([
      "icon icon.svg must be a PNG",
      "media must be a list of package paths or https URLs",
      'build must be a non-empty list of argv arrays, e.g. [["npm", "ci", "--omit=dev", "--ignore-scripts"]]; shell strings are rejected',
    ]);
    expect(manifestFindings({ id: "hello" }).errors[0]).toMatch(/missing requirements.paseo/);
  });

  it("accepts requirements.app (0.19.0) and listing translations (0.20.0)", () => {
    const manifest = { id: "hello", requirements: { paseo: ">=0.19.0", app: ">=0.20.0" }, translations: { "zh-CN": { name: "示例" } } };
    expect(manifestFindings(manifest)).toEqual({ errors: [], warnings: [] });
    expect(manifestFindings({ id: "hello", requirements: { paseo: ">=0.19.0", app: "0.20+" } }).errors).toEqual([
      'invalid requirements.app "0.20+": use an npm semver range such as ">=0.11.2"',
    ]);
    expect(manifestFindings({ id: "hello", requirements: { paseo: ">=0.11.2", app: ">=0.20.0" } }).warnings).toEqual([
      'requirements.app needs Paseo 0.19.0 or later: older daemons reject the manifest (requirements is strict), and requirements.paseo ">=0.11.2" admits them',
    ]);
    expect(manifestFindings({ id: "hello", requirements: { paseo: ">=0.11.2", apps: ">=1" } }).errors).toEqual([
      'unknown requirement "apps": requirements is strict and accepts only "paseo" and "app"',
    ]);
  });

  it("warns instead about an unknown requirement when every daemon the range admits strips it (0.21.0)", () => {
    expect(manifestFindings({ id: "hello", requirements: { paseo: ">=0.21.0", apps: ">=1" } })).toEqual({
      errors: [],
      warnings: ['unknown requirement "apps": Paseo 0.21.0 and later ignore it and read only "paseo" and "app"'],
    });
    expect(manifestFindings({ id: "hello", requirements: { paseo: "^0.20.3 || >=0.22.0", apps: ">=1" } }).errors).toEqual([
      'unknown requirement "apps": requirements is strict and accepts only "paseo" and "app"',
    ]);
    expect(manifestFindings({ id: "hello", requirements: { apps: ">=1" } }).errors).toEqual([
      'unknown requirement "apps": requirements is strict and accepts only "paseo" and "app"',
      "missing requirements.paseo",
    ]);
  });
});

describe("RPC budget", () => {
  it("measures time and bytes against the 30 s host timeout", async () => {
    const result = await measureRpc(() => ({ ok: true }), { timeFraction: 0.5 });
    expect(result).toMatchObject({ withinTime: true, withinBytes: true, limitMs: 15_000 });
  });

  it("throws when a response or duration is over budget", async () => {
    await expect(assertWithinRpcBudget(() => "x".repeat(100), { maxBytes: 10 })).rejects.toThrow(/response is 102 bytes/);
    await expect(assertWithinRpcBudget(() => new Promise((resolve) => setTimeout(() => resolve(1), 30)), { timeoutMs: 20, timeFraction: 1 })).rejects.toThrow(/took \d+ ms/);
  });
});
