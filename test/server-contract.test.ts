import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createServerContext, SERVER_MEMBERS } from "../scripts/server-context.mjs";
import { evaluateServerBundle } from "../src/check/bundle.ts";
import { compileWithHost, findPaseoApp } from "../src/check/compile.ts";
import { runChecks } from "../src/check/index.ts";
import { serverContract } from "../src/check/server-rules.ts";
import { VERIFIED_PASEO } from "../src/compat.ts";
import { EXAMPLE, scratch } from "./helpers.ts";

const PASEO_APP = findPaseoApp();
const members = (version: string) => Object.keys(createServerContext(version, () => {})).sort();
/** A compiled server bundle, in the shape Paseo's compiler emits, around a contribution body. */
const bundle = (body: string) => `(function(require) { return { default: function contribute(server) {\n${body}\n} }; })`;
const evaluate = (body: string, paseoVersion: string) => evaluateServerBundle(bundle(body), EXAMPLE, {}, { paseoVersion });

function plugin(range: string | Record<string, string>, body: string): string {
  const dir = scratch("ppd-server-contract-");
  writeFileSync(join(dir, "paseo-plugin.json"), JSON.stringify({ id: "server-contract", requirements: typeof range === "string" ? { paseo: range } : range }));
  writeFileSync(join(dir, "index.server.ts"), `export default function contribute(server: any) {\n${body}\n}\n`);
  return dir;
}

const hook = 'const stop = server.addHook("agent.turn.after", () => {});\nserver.handle({ name: "probe.ping" }, () => "pong");\nreturn () => stop();';
const guardedHook = 'const stop = typeof server.addHook === "function" ? server.addHook("agent.turn.after", () => {}) : () => {};\nserver.handle({ name: "probe.ping" }, () => "pong");\nreturn () => stop();';

/** The member names in the object createPluginWorker passes to `contribute(...)` in plugin-process.(ts|js). */
function contributedMembers(processSource: string): string[] {
  const body = /contribute\(\{([^}]*)\}\)/.exec(processSource)?.[1] ?? "";
  return body
    .split(",")
    .map((entry) => entry.trim().split(":")[0]!.trim())
    .filter(Boolean)
    .sort();
}

describe("the server context by daemon version", () => {
  it("passes each member from the release that added it", () => {
    expect(members("0.7.2")).toEqual(["handle"]);
    const base = ["before", "handle", "on", "registerProvider", "registerSettings"];
    expect(members("0.8.0-beta.1")).toEqual(base);
    expect(members("0.11.2")).toEqual([...base, "registerUsageSource"].sort());
    expect(members("0.14.0")).toEqual(members("0.11.2"));
    expect(members("0.15.0-beta.1")).toEqual([...members("0.14.0"), "addHook"].sort());
    expect(members("0.17.0-beta.1")).toEqual(members("0.16.2"));
    expect(members("0.17.0")).toEqual([...members("0.16.2"), "registerWorktreeManager"].sort());
    expect(members("0.18.0")).toEqual([...members("0.17.6"), "notifications"].sort());
    expect(members("0.18.2")).toEqual([...members("0.18.1"), "registerTunnelProvider"].sort());
    expect(members(VERIFIED_PASEO)).toEqual([...SERVER_MEMBERS.keys()].sort());
  });

  it("gives notifications as an object and the registrars their host return values", async () => {
    const calls: string[] = [];
    const server = createServerContext("0.20.3", (call) => calls.push(call)) as Record<string, any>;
    expect(typeof server.notifications).toBe("object");
    expect(await server.notifications.send({ title: "t", body: "b" })).toEqual({ status: "sent", notificationId: "ppd-check" });
    expect(server.handle({ name: "x" }, () => 1)).toBeUndefined();
    expect(server.registerProvider({})).toBeUndefined();
    expect(typeof server.addHook("agent.turn.after", () => {})).toBe("function");
    expect(typeof server.registerTunnelProvider({})).toBe("function");
    expect(calls).toEqual(["notifications.send", "handle", "registerProvider", "addHook", "registerTunnelProvider"]);
  });

  it.skipIf(!PASEO_APP)("matches what the installed app's daemon passes", () => {
    const file = join(PASEO_APP!.resources, "app.asar/node_modules/@getpaseo/server/dist/server/server/plugins/plugin-process.js");
    const source = execFileSync(PASEO_APP!.helper, ["-e", `process.stdout.write(require("fs").readFileSync(${JSON.stringify(file)}, "utf8"))`], {
      env: { PATH: process.env.PATH, ELECTRON_RUN_AS_NODE: "1" },
      encoding: "utf8",
    });
    expect(contributedMembers(source)).toEqual(members(PASEO_APP!.version ?? VERIFIED_PASEO));
  });

  it.skipIf(!process.env.PASEO_SOURCE)("matches what the Paseo checkout's daemon passes", () => {
    const root = process.env.PASEO_SOURCE!;
    const source = readFileSync(join(root, "packages/server/src/server/plugins/plugin-process.ts"), "utf8");
    const version = JSON.parse(readFileSync(join(root, "packages/server/package.json"), "utf8")).version;
    expect(contributedMembers(source)).toEqual(members(version));
  });
});

describe("evaluating a server bundle at a daemon version", () => {
  it("lets the contribution copy the context, like the daemon's plain object", () => {
    const copy = evaluate('const ctx = { ...server };\nctx.registerTunnelProvider({ id: "t" });\nvoid ctx.notifications.send({ title: "t", body: "b" });\nctx.handle({ name: "p.ping" }, () => 1);\nreturn () => {};', "0.19.0");
    expect(copy).toMatchObject({ contractErrors: [], registrations: ["registerTunnelProvider", "notifications.send", "handle"], absent: [] });
    expect([...copy.handlers.keys()]).toEqual(["p.ping"]);
    expect(evaluate('return "addHook" in server ? () => {} : null;', "0.14.0").contractErrors).toEqual(["Plugin contribution must return a cleanup function"]);
  });

  it("leaves out members the daemon lacks: an unguarded use is a contract error, a guarded read is recorded", () => {
    expect(evaluate(hook, "0.14.0")).toMatchObject({
      contractErrors: [expect.stringMatching(/^Paseo 0\.14\.0 has no server\.addHook \(added in 0\.15\.0\), and the contribution threw: .*addHook is not a function/)],
      absent: ["addHook"],
      cleanup: null,
    });
    expect(evaluate('void server.notifications.send({ title: "t", body: "b" });\nreturn () => {};', "0.17.6").contractErrors).toEqual([expect.stringMatching(/^Paseo 0\.17\.6 has no server\.notifications \(added in 0\.18\.0\)/)]);
    expect(evaluate(guardedHook, "0.14.0")).toMatchObject({ contractErrors: [], absent: ["addHook"], registrations: ["handle"] });
    expect(evaluate(hook, "0.15.0")).toMatchObject({ contractErrors: [], absent: [], registrations: ["addHook", "handle"] });
  });

  it("names a member no daemon has, and leaves unrelated throws to the caller", () => {
    expect(evaluate("server.registerAgentTool({});\nreturn () => {};", "0.20.3").contractErrors).toEqual([expect.stringMatching(/^server\.registerAgentTool is not part of Paseo's plugin server context/)]);
    expect(() => evaluate('typeof server.addHook; JSON.parse("{");\nreturn () => {};', "0.14.0")).toThrow(/JSON/);
  });
});

describe("which daemon ppd check applies", () => {
  it("takes the oldest daemon requirements.paseo admits, ignoring requirements.app, and the host when it is admitted", () => {
    expect(serverContract(undefined, plugin(">=0.15.0 <1 || ^0.11.4", ""))).toEqual({ version: "0.11.4", oldest: { version: "0.11.4", range: ">=0.15.0 <1 || ^0.11.4" } });
    expect(serverContract(undefined, plugin({ paseo: ">=0.14.0", app: ">=0.20.0" }, "")).version).toBe("0.14.0");
    expect(serverContract("0.20.3", plugin(">=0.14.0", "")).version).toBe("0.20.3");
    expect(serverContract("0.20.3", plugin(">=0.21.0", "")).version).toBe("0.21.0");
    expect(serverContract(undefined, scratch("ppd-no-manifest-"))).toEqual({ version: VERIFIED_PASEO, oldest: null });
  });

  const serverEval = async (dir: string, approx = true) =>
    (await runChecks(dir, approx ? { paseoSource: null, paseoApp: null } : { paseoSource: null })).find((result) => result.id === "server-eval");

  it("fails an unguarded member the oldest admitted daemon lacks, and warns about a guarded one", async () => {
    expect(await serverEval(plugin(">=0.11.4", hook))).toMatchObject({ status: "fail", message: expect.stringMatching(/^Paseo would stop this plugin: Paseo 0\.11\.4 has no server\.addHook \(added in 0\.15\.0\)/) });
    expect(await serverEval(plugin(">=0.11.4", guardedHook))).toMatchObject({
      status: "warn",
      message: 'Paseo 0.11.4, which requirements.paseo ">=0.11.4" admits, lacks server members this plugin reads, so it runs there without them. Raise requirements.paseo if the plugin needs them',
      details: ["Paseo 0.11.4 has no server.addHook (added in 0.15.0)", expect.stringMatching(/RPCs: probe\.ping \(server context of Paseo 0\.11\.4\)$/)],
    });
    expect(await serverEval(plugin(">=0.15.0", hook))).toMatchObject({ status: "pass", message: expect.stringMatching(/RPCs: probe\.ping \(server context of Paseo 0\.15\.0\)$/) });
  });

  it.skipIf(!PASEO_APP)("warns when the installed daemon runs the contribution but an older admitted one would stop it", async () => {
    expect(await serverEval(plugin(">=0.11.4", hook), false)).toMatchObject({
      status: "warn",
      message: `Paseo 0.11.4, which requirements.paseo ">=0.11.4" admits, would stop this plugin's server. Raise requirements.paseo or use only what that release has`,
      details: [expect.stringMatching(/^Paseo 0\.11\.4 has no server\.addHook \(added in 0\.15\.0\), and the contribution threw/), expect.stringMatching(/^Paseo's evaluator ran the contribution/)],
    });
    expect(await serverEval(plugin(">=0.15.0", hook), false)).toMatchObject({ status: "pass" });
  }, 120_000);
});

describe("the host compile script", () => {
  /** A checkout whose plugin modules are stand-ins, with `tsx` as plain node, at daemon `version`. */
  function fakeCheckout(version: string, body: string): string {
    const root = scratch("ppd-fake-paseo-");
    const plugins = join(root, "packages/server/src/server/plugins");
    mkdirSync(plugins, { recursive: true });
    mkdirSync(join(root, "node_modules/.bin"), { recursive: true });
    writeFileSync(join(root, "packages/server/package.json"), JSON.stringify({ name: "@getpaseo/server", version }));
    writeFileSync(join(plugins, "manifest.ts"), 'export async function readPluginManifest() { return { id: "fake" }; }\n');
    writeFileSync(join(plugins, "compiler.ts"), `export async function compilePlugin() { return { clientBundle: null, serverBundle: ${JSON.stringify(bundle(body))} }; }\n`);
    writeFileSync(join(plugins, "bundle-evaluator.ts"), "export function evaluateBundle(code) { return (0, eval)(code)(() => {}).default; }\n");
    const tsx = join(root, "node_modules/.bin/tsx");
    writeFileSync(tsx, `#!/bin/sh\nexec "${process.execPath}" "$@"\n`);
    chmodSync(tsx, 0o755);
    return root;
  }

  it("gives the contribution the context of the daemon its modules belong to", async () => {
    const at = async (version: string) => compileWithHost(EXAMPLE, { kind: "source", root: fakeCheckout(version, guardedHook) });
    expect(await at("0.14.0")).toMatchObject({ registrations: ["handle"], handlers: ["probe.ping"], returnsCleanup: true });
    expect(await at("0.15.0")).toMatchObject({ registrations: ["addHook", "handle"], handlers: ["probe.ping"], returnsCleanup: true });
  }, 60_000);
});
