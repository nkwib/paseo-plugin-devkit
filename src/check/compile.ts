// Portions adapted from Paseo (https://github.com/getpaseo/paseo) at commit 9e2f43e3f0a61fbfe9745934d6b805b0875ccd9b:
//   packages/server/src/server/plugins/compiler-build.ts (compileTarget build options, fixHermesInteropLoopBinding,
//   minifyClientBundle, wrapCommonJsBundle)
// That is tag v0.22.2. The pre-0.18.0 interop rewrite (makeHermesInteropEager) is from commit
// 9bd58f66b2dfc195898bf1178e84f02933c0d41e, packages/server/src/server/plugins/compiler.ts.
// Copyright (c) 2025-present Mohamed Boudra. Licensed under the Apache License, Version 2.0; see THIRD_PARTY_NOTICES.
// Modified: the build runs on the devkit's own esbuild without Paseo's import-boundary plugin, metafile dependency
// check or type walk, esbuild errors are reported with file:line:column, and the steps a release added (the .svg
// loader, the client minify, the lazy interop rewrite) apply only when compiling as that release or later.
//
// Compiling a plugin the way Paseo does. The host is, in order: a Paseo source checkout (PASEO_SOURCE), the
// installed Paseo app (its app.asar ships the server's manifest reader, compilePlugin and bundle evaluator), or,
// as a last resort, an esbuild approximation of the same build options that misses Paseo's import-boundary and
// type-walk checks.
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, transform } from "esbuild";
import { CLIENT_HOST_MODULES, SDK_SPECIFIERS, SERVER_HOST_MODULES } from "./host.ts";
import { describeNoResult, runChild } from "./isolate.ts";
import { layoutMismatch, VERIFIED_PASEO } from "../compat.ts";
import { atLeast, ClientRules } from "./client-rules.ts";
import { which } from "../proc.ts";

export type Target = "client" | "server";

export interface Entries {
  client: string | null;
  server: string | null;
}

export function findEntries(pluginDir: string): Entries {
  const pick = (names: string[]) => names.map((name) => join(pluginDir, name)).find(existsSync) ?? null;
  return {
    client: pick(["index.client.tsx", "index.client.ts"]),
    server: pick(["index.server.ts", "index.server.tsx"]),
  };
}

export const PASEO_COMPILER = "packages/server/src/server/plugins/compiler.ts";

export function isPaseoSource(dir: string | undefined): dir is string {
  return Boolean(dir) && existsSync(join(dir!, PASEO_COMPILER)) && existsSync(join(dir!, "node_modules/.bin/tsx"));
}

/** PASEO_SOURCE when it points at a usable checkout (with node_modules), else null. */
export function findPaseoSource(explicit?: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const candidate = explicit ?? env.PASEO_SOURCE;
  return isPaseoSource(candidate) ? resolve(candidate) : null;
}

export const PASEO_SOURCE_MISSING =
  "no Paseo app or PASEO_SOURCE found: install Paseo, or set PASEO_APP to Paseo.app or PASEO_SOURCE to a getpaseo/paseo checkout with node_modules";

/** An installed Paseo desktop app whose bundled server modules can compile plugins (macOS). */
export interface PaseoApp {
  app: string;
  resources: string;
  /** The Electron helper; with ELECTRON_RUN_AS_NODE=1 it is a Node that reads app.asar. */
  helper: string;
  version: string | null;
}

/** Where the app bundle keeps the server's plugin modules (Paseo 0.11.4). */
export const APP_PLUGINS = "app.asar/node_modules/@getpaseo/server/dist/server/server/plugins";
/** The functions scripts/host-compile.mjs needs from those modules. */
export const HOST_COMPILE_EXPORTS = ["readPluginManifest", "compilePlugin", "evaluateBundle"] as const;

/**
 * The Electron helpers, preferred first. Since 0.20.0 (#11958) plugin runtimes run under "Paseo Helper (Plugin)",
 * the only helper signed to load third-party native .node addons (packages/desktop/bin/paseo).
 */
const APP_HELPERS = ["Paseo Helper (Plugin)", "Paseo Helper"].map((name) => `Contents/Frameworks/${name}.app/Contents/MacOS/${name}`);

export function paseoAppAt(app: string): PaseoApp | null {
  const resources = join(app, "Contents/Resources");
  const helper = APP_HELPERS.map((path) => join(app, path)).find(existsSync);
  if (!existsSync(join(resources, "app.asar")) || !helper) return null;
  const plist = existsSync(join(app, "Contents/Info.plist")) ? readFileSync(join(app, "Contents/Info.plist"), "utf8") : "";
  const version = /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1] ?? null;
  return { app: resolve(app), resources, helper, version };
}

/** The `paseo` on PATH, when it is the launcher inside an app bundle (…/Paseo.app/Contents/Resources/bin/paseo). */
function appFromPath(env: NodeJS.ProcessEnv): string | null {
  const bin = which("paseo", env);
  if (!bin) return null;
  try {
    return /^(.*\.app)\/Contents\/Resources\/bin\/paseo$/.exec(realpathSync(bin))?.[1] ?? null;
  } catch {
    return null;
  }
}

/** PASEO_APP, the app behind `paseo` on PATH, then /Applications and ~/Applications. An explicit path must be valid. */
export function findPaseoApp(explicit?: string, env: NodeJS.ProcessEnv = process.env): PaseoApp | null {
  const wanted = explicit ?? env.PASEO_APP;
  if (wanted) return paseoAppAt(wanted);
  for (const candidate of [appFromPath(env), "/Applications/Paseo.app", join(homedir(), "Applications/Paseo.app")]) {
    const app = candidate ? paseoAppAt(candidate) : null;
    if (app) return app;
  }
  return null;
}

/** Where the real compiler comes from. Null means the esbuild approximation. */
export type PaseoHost = { kind: "source"; root: string } | ({ kind: "app" } & PaseoApp);

/**
 * The app version whose client contract the host has. A source checkout's package version lags main until the next
 * release is cut, so it is raised to the release of any newer client method its evaluator already defines.
 */
export function paseoHostVersion(host: PaseoHost | null): string | undefined {
  if (!host) return undefined;
  if (host.kind === "app") return host.version ?? undefined;
  let version: string | undefined;
  try {
    const declared = JSON.parse(readFileSync(join(host.root, "packages/app/package.json"), "utf8")).version;
    if (typeof declared === "string") version = declared;
  } catch {}
  let evaluator = "";
  try {
    evaluator = readFileSync(join(host.root, "packages/app/src/plugins/evaluate.ts"), "utf8");
  } catch {}
  // Only registrations: evaluate.ts defines them, while capabilities live in client-runtime.ts.
  for (const [name, member] of ClientRules.members) {
    const since = "check" in member ? member.since : undefined;
    if (since && evaluator.includes(`${name}(`) && (!version || !atLeast(version, since))) version = since;
  }
  return version;
}

export interface HostSelection {
  /** A checkout path, null to skip, undefined for PASEO_SOURCE. */
  paseoSource?: string | null;
  /** A Paseo.app path, null to skip, undefined to discover. */
  paseoApp?: string | null;
}

export function findPaseoHost(selection: HostSelection = {}, env: NodeJS.ProcessEnv = process.env): PaseoHost | null {
  const root = selection.paseoSource === undefined ? findPaseoSource(undefined, env) : selection.paseoSource;
  if (root) return { kind: "source", root };
  if (selection.paseoApp === null) return null;
  const app = selection.paseoApp === undefined ? findPaseoApp(undefined, env) : paseoAppAt(selection.paseoApp);
  return app ? { kind: "app", ...app } : null;
}

export function describeHost(host: PaseoHost): string {
  return host.kind === "app" ? `Paseo ${host.version ?? "?"} app (${host.app})` : `Paseo source checkout (${host.root})`;
}

// The release that added each step, read in compiler.ts and compiler-build.ts from v0.11.2 to v0.22.2.
/** `import icon from "./icon.svg"` yields the markup, for an inline `{ svg }` icon. */
const SVG_LOADER_0_13 = "0.13.0-beta.1";
/** Client bundles are minified (whitespace and syntax, not identifiers). Not in 0.14.0. */
const CLIENT_MINIFY_0_15 = "0.15.0-beta.1";
/** Host module getters stay lazy, bound per key; before, they were made eager. */
const LAZY_INTEROP_0_18 = "0.18.0";
/**
 * The rewrite matches only esbuild's own helper, once, with the suffixed names esbuild gives it when a plugin global
 * collides (`__defProp2(to2, key2, ...`). Not in 0.22.0 or 0.22.1; on main from 0.22.2-nightly.20261220.2.
 */
const HELPER_INTEROP_0_22_2 = "0.22.2-nightly.20261220.2";
const ESBUILD_INTEROP_GETTER = /^([ \t]+__defProp\d*\(to\d*, (key\d*), \{ get: )\(\) => (from\d*)\[\2\](?=, enumerable:)/m;

function wrapCommonJs(code: string): string {
  return `(function(require) {\nconst module = { exports: {} };\nconst exports = module.exports;\n${code}\nreturn module.exports;\n})`;
}

/** Hermes reads esbuild's interop getters with the final loop binding, so every named import would be the last export. */
export function fixHermesInterop(code: string, paseoVersion: string): string {
  if (atLeast(paseoVersion, HELPER_INTEROP_0_22_2)) return code.replace(ESBUILD_INTEROP_GETTER, "$1((k) => () => $3[k])($2)");
  return atLeast(paseoVersion, LAZY_INTEROP_0_18)
    ? code.replaceAll("get: () => from[key]", "get: ((k) => () => from[k])(key)")
    : code.replaceAll("get: () => from[key]", "value: from[key]");
}

/** minifyClientBundle: after the interop rewrite, which whitespace minify would stop matching. */
async function minifyClient(code: string): Promise<string> {
  const result = await transform(code, {
    minifyWhitespace: true,
    minifySyntax: true,
    minifyIdentifiers: false,
    target: "es2020",
    supported: { "async-await": false },
    charset: "ascii",
    legalComments: "inline",
  });
  return result.code;
}

/**
 * esbuild with the options of Paseo's compileTarget at `paseoVersion` (default: the verified release). Returns the
 * wrapped `(function(require) {...})` bundle.
 */
export async function compileLikePaseo(entry: string, target: Target, paseoVersion: string = VERIFIED_PASEO): Promise<string> {
  return (await compileApprox(entry, target, paseoVersion)).bundle;
}

/** Thrown for esbuild errors, one `file:line:column: text` line per error, paths relative to the plugin. */
export class CompileError extends Error {
  override name = "CompileError";
  readonly locations: string[];
  constructor(locations: string[]) {
    super(locations[0] ?? "compile failed");
    this.locations = locations;
  }
}

export interface ApproxCompile {
  bundle: string;
}

/** compileLikePaseo with esbuild errors as a CompileError. The entry sits at the plugin root. */
export async function compileApprox(entry: string, target: Target, paseoVersion: string = VERIFIED_PASEO): Promise<ApproxCompile> {
  let result;
  try {
    result = await build({
      entryPoints: [entry],
      absWorkingDir: dirname(resolve(entry)),
      bundle: true,
      format: "cjs",
      jsx: "automatic",
      ...(atLeast(paseoVersion, SVG_LOADER_0_13) ? { loader: { ".svg": "text" as const } } : {}),
      platform: target === "server" ? "node" : "neutral",
      target: target === "server" ? "node20" : "es2020",
      ...(target === "client" ? { mainFields: ["module", "main"], supported: { "async-await": false } } : {}),
      external: target === "client" ? [...CLIENT_HOST_MODULES] : [...SERVER_HOST_MODULES, ...SDK_SPECIFIERS],
      logLevel: "silent",
      treeShaking: true,
      write: false,
    });
  } catch (error) {
    const messages = (error as { errors?: { text: string; location?: { file: string; line: number; column: number } | null }[] }).errors;
    if (!messages?.length) throw error;
    throw new CompileError(messages.map((m) => (m.location ? `${m.location.file}:${m.location.line}:${m.location.column + 1}: ${m.text}` : m.text)));
  }
  const output = result.outputFiles[0]?.text;
  if (!output) throw new Error(`${target} compilation produced no output`);
  const hermesSafe = fixHermesInterop(output, paseoVersion);
  const minify = target === "client" && atLeast(paseoVersion, CLIENT_MINIFY_0_15);
  return { bundle: wrapCommonJs(minify ? await minifyClient(hermesSafe) : hermesSafe) };
}

export interface PaseoCompileResult {
  error?: string;
  /** Where Paseo stopped: load (modules), manifest, compile, evaluate (server bundle). */
  stage?: "load" | "manifest" | "compile" | "evaluate";
  clientBundle: string | null;
  serverBundle: string | null;
  handlers: string[];
  registrations: string[];
  evalMs: number | null;
  /** False when the server contribution did not return a cleanup function. Null when not evaluated. */
  returnsCleanup: boolean | null;
  /** The server cleanup threw. */
  cleanupError: string | null;
  /** Handles the server contribution left open after its cleanup ran. */
  leaks: string[];
}

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), "../../scripts/host-compile.mjs");

interface ScriptResult {
  stage: "load" | "manifest" | "compiled" | "compile" | "evaluate" | "done";
  error?: string;
  handlers: string[];
  registrations: string[];
  evalMs: number | null;
  returnsCleanup: boolean | null;
  cleanupError?: string | null;
  leaks?: string[];
}

/**
 * Runs scripts/host-compile.mjs in a child with a timeout, so Paseo's own modules do the work and plugin code
 * (the server contribution) cannot hang or exit ppd. With a Paseo checkout the runtime is its tsx.
 */
export async function compileWithPaseo(pluginDir: string, paseoSource: string, timeoutMs = DEFAULT_COMPILE_TIMEOUT_MS): Promise<PaseoCompileResult> {
  return compileWithHost(pluginDir, { kind: "source", root: paseoSource }, timeoutMs);
}

/** The host's own compile and server evaluation, in a child process (tsx for a checkout, the app's Electron Node for the app). */
export async function compileWithHost(pluginDir: string, host: PaseoHost, timeoutMs = DEFAULT_COMPILE_TIMEOUT_MS): Promise<PaseoCompileResult> {
  let result: PaseoCompileResult;
  if (host.kind === "source") {
    const plugins = join(host.root, "packages/server/src/server/plugins");
    result = await runHostCompile(join(host.root, "node_modules/.bin/tsx"), [SCRIPT, plugins, ".ts", resolve(pluginDir)], { cwd: host.root, timeoutMs });
  } else {
    const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
    result = await runHostCompile(host.helper, [SCRIPT, join(host.resources, APP_PLUGINS), ".js", resolve(pluginDir)], { env, timeoutMs });
  }
  return result.stage === "load" && result.error ? { ...result, error: `${hostLoadFailure(host)}\n${result.error}` } : result;
}

/** The first line of a load-stage failure: Paseo's modules are not where ppd looks, so this is not the plugin's fault. */
export function hostLoadFailure(host: PaseoHost): string {
  const modules = `compiler, bundle-evaluator and manifest modules exporting ${HOST_COMPILE_EXPORTS.join(", ")}`;
  if (host.kind === "source") {
    return `could not load Paseo's plugin compiler from the checkout ${host.root}: expected ${modules} in packages/server/src/server/plugins and installed node_modules. Run npm install in the checkout, or run \`ppd check --approx\` for the esbuild replica`;
  }
  return layoutMismatch(
    `could not load Paseo's plugin compiler from the ${describeHost(host)}`,
    `${modules} in Contents/Resources/${APP_PLUGINS}`,
    host.version,
    "Run `ppd check --approx` for the esbuild replica, or set PASEO_SOURCE to a getpaseo/paseo checkout",
  );
}

/** Compiling a large plugin takes seconds. The server evaluation runs in the same child, under this limit. */
export const DEFAULT_COMPILE_TIMEOUT_MS = 120_000;

async function runHostCompile(command: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs: number }): Promise<PaseoCompileResult> {
  const out = mkdtempSync(join(tmpdir(), "ppd-compile-"));
  try {
    const outcome = await runChild(command, [...args, out], { cwd: options.cwd ?? out, ...(options.env ? { env: options.env } : {}), timeoutMs: options.timeoutMs });
    const read = (name: string) => (existsSync(join(out, name)) ? readFileSync(join(out, name), "utf8") : null);
    const raw = read("result.json");
    const result: ScriptResult = raw ? JSON.parse(raw) : { stage: "load", handlers: [], registrations: [], evalMs: null, returnsCleanup: null };
    const base = { clientBundle: read("client.js"), serverBundle: read("server.js"), handlers: result.handlers, registrations: result.registrations, evalMs: result.evalMs, returnsCleanup: result.returnsCleanup, cleanupError: result.cleanupError ?? null, leaks: result.leaks ?? [] };
    if (result.stage === "done") return base;
    if (result.error) return { ...base, stage: result.stage as NonNullable<PaseoCompileResult["stage"]>, error: result.error };
    // No error recorded: the process was killed or exited mid-stage.
    const stage = result.stage === "compiled" ? "evaluate" : result.stage === "load" ? "load" : "compile";
    const what = stage === "evaluate" ? "the server contribution" : `Paseo's ${stage} step`;
    return { ...base, stage, error: describeNoResult(outcome, options.timeoutMs, what) };
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}
