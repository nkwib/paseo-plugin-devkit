// Portions adapted from Paseo (https://github.com/getpaseo/paseo) at commit 9bd58f66b2dfc195898bf1178e84f02933c0d41e:
//   packages/server/src/server/plugins/bundle-evaluator.ts (evaluateBundle, runtimeRequire)
//   packages/app/src/plugins/evaluate.ts (client require errors)
// Copyright (c) 2025-present Mohamed Boudra. Licensed under the Apache License, Version 2.0; see THIRD_PARTY_NOTICES.
// Modified: host modules resolve from the plugin's own node_modules or a recording stub, and the contribution runs
// against a recording context (scripts/server-context.mjs) instead of the real host.
//
// Evaluating compiled plugin bundles outside Paseo: what they require, what they register, and how big they are.
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { createServerContext, SERVER_MEMBERS } from "../../scripts/server-context.mjs";
import { VERIFIED_PASEO } from "../compat.ts";
import { ClientRules } from "./client-rules.ts";
import { CLIENT_HOST_MODULES, isHostClientModule, isHostServerModule, isNodeBuiltin, SDK_CLIENT_ONLY } from "./host.ts";
import { missingMemberError } from "./server-rules.ts";

/** Runtime `require("x")` calls left in a compiled bundle, i.e. modules the host must supply. */
export function bundleRequires(bundle: string): string[] {
  const found = new Set<string>();
  for (const match of bundle.matchAll(/\brequire\(\s*(["'])([^"'\n]+)\1\s*\)/g)) found.add(match[2]!);
  return [...found].sort();
}

export function disallowedClientRequires(bundle: string): string[] {
  return bundleRequires(bundle).filter((name) => !isHostClientModule(name));
}

/** Server bundles may require host modules and Node built-ins; other bare names resolve from Paseo's install. */
export function disallowedServerRequires(bundle: string): string[] {
  return bundleRequires(bundle).filter((name) => !isHostServerModule(name) && !isNodeBuiltin(name));
}

/**
 * A callable, chainable stand-in for host APIs. Any property or call returns another stub, and awaiting a stub
 * resolves to a non-thenable stub, so `await client.paseo.workspaces.list()` and `.then(...)` both work.
 */
export function chainStub(): unknown {
  return makeStub(true);
}

const stubs = new WeakSet<object>();

/** Whether `value` came from a stub host module, like the translation messages an SDK stub returns. */
export function isStub(value: unknown): boolean {
  return typeof value === "function" && stubs.has(value);
}

function makeStub(thenable: boolean): unknown {
  const target = function () {};
  let settled: unknown;
  const proxy: unknown = new Proxy(target, {
    get: (_, key) => {
      if (key === "then") {
        if (!thenable) return undefined;
        return (resolve?: (value: unknown) => unknown) => {
          settled ??= makeStub(false);
          return Promise.resolve(resolve ? resolve(settled) : settled);
        };
      }
      if (key === "__esModule") return true;
      if (typeof key === "string" && /^define[A-Z]/.test(key)) return (value: unknown) => value;
      if (key === Symbol.toPrimitive) return () => "";
      if (key === Symbol.iterator) return function* () {};
      if (key === "OS") return "ios";
      if (key === "length") return 0;
      return makeStub(true);
    },
    apply: () => makeStub(true),
    construct: () => makeStub(true) as object,
  });
  stubs.add(proxy as object);
  return proxy;
}

function pluginRequire(pluginDir: string): NodeJS.Require {
  const anchor = existsSync(join(pluginDir, "package.json")) ? join(pluginDir, "package.json") : join(pluginDir, "noop.js");
  return createRequire(anchor);
}

function tryRequire(req: NodeJS.Require, name: string): unknown {
  try {
    return req(name);
  } catch {
    return undefined;
  }
}

export function evaluateFactory<T>(bundle: string, requireModule: (name: string) => unknown): T {
  const evaluate: (source: string) => unknown = globalThis.eval;
  const factory = evaluate(bundle);
  if (typeof factory !== "function") throw new Error("bundle is not executable");
  const exports = factory(requireModule) as { default?: unknown } | null;
  const setup = exports && typeof exports === "object" ? exports.default : undefined;
  if (typeof setup !== "function") throw new Error("bundle must default export a function");
  return setup as T;
}

export type Handler = (input: unknown, context: unknown) => unknown;

export interface ServerEvaluationOptions {
  /** The daemon version whose server context the contribution gets (default: the verified release). */
  paseoVersion?: string;
}

export interface ServerEvaluation {
  handlers: Map<string, Handler>;
  /** Every call into the server context, as "handle" or "notifications.send". */
  registrations: string[];
  evalMs: number;
  /** Host rules the contribution broke (plugin-process.ts): it must return a cleanup function. */
  contractErrors: string[];
  /** The cleanup the contribution returned. Paseo calls it on reload, disable and shutdown. */
  cleanup: (() => unknown) | null;
  /** The daemon version whose server context the contribution ran against. */
  paseoVersion: string;
  /** Members the contribution read that the daemon at `paseoVersion` lacks. */
  absent: string[];
}

/**
 * Evaluates a server bundle like Paseo's bundle evaluator and runs its contribution against a recording server
 * context with the members the daemon at `paseoVersion` passes. Host modules come from the plugin's own
 * node_modules (its devDependencies), like a typecheck.
 */
export function evaluateServerBundle(bundle: string, pluginDir: string, overrides: Record<string, unknown> = {}, options: ServerEvaluationOptions = {}): ServerEvaluation {
  const req = pluginRequire(pluginDir);
  const requireModule = (name: string) => {
    if (name in overrides) return overrides[name];
    if ((SDK_CLIENT_ONLY as readonly string[]).includes(name)) throw new Error(`${name} is available only in plugin client code`);
    if (name === "@getpaseo/plugin/client/host") throw new Error(`${name} is private to the app host`);
    if (isHostServerModule(name)) return tryRequire(req, name) ?? chainStub();
    return req(name);
  };
  const started = performance.now();
  const setup = evaluateFactory<(server: unknown) => unknown>(bundle, requireModule);
  const evalMs = Math.round(performance.now() - started);
  const paseoVersion = options.paseoVersion ?? VERIFIED_PASEO;
  const handlers = new Map<string, Handler>();
  const registrations: string[] = [];
  const context = createServerContext(paseoVersion, (call, args) => {
    registrations.push(call);
    const [first, handler] = args as [{ name?: string } | string, Handler];
    if (call === "handle") handlers.set(typeof first === "string" ? first : String(first?.name), handler);
  });
  const absent = new Set<string>();
  const unknown = new Set<string>();
  // The target is a plain object like the daemon's, so spreads, `in` and Object.keys see what they would there.
  const server = new Proxy(context, {
    get: (target, key, receiver) => {
      if (typeof key === "string" && !(key in target)) (SERVER_MEMBERS.has(key) ? absent : unknown).add(key);
      return Reflect.get(target, key, receiver);
    },
  });
  const evaluation = { handlers, registrations, evalMs, paseoVersion };
  let cleanup: unknown;
  try {
    cleanup = setup(server);
  } catch (error) {
    const missing = missingMemberError(error, paseoVersion, absent, unknown);
    if (!missing) throw error;
    return { ...evaluation, contractErrors: [missing], cleanup: null, absent: [...absent] };
  }
  const contractErrors = typeof cleanup === "function" ? [] : ["Plugin contribution must return a cleanup function"];
  return { ...evaluation, contractErrors, cleanup: typeof cleanup === "function" ? (cleanup as () => unknown) : null, absent: [...absent] };
}

export interface ClientContribution {
  method: string;
  contribution: unknown;
}

export interface ClientEvaluation {
  contributions: ClientContribution[];
  icons: string[];
  /** The contribution threw: under stub host modules this may be a stub limit rather than a plugin bug. */
  setupError: string | null;
  /** Registrations the app rejects (client-rules.ts). Any one of them hides the plugin's whole client. */
  contractErrors: string[];
  /** What the app (0.21.0 and later) skips or ignores with a console warning while it loads the rest of the client. */
  contractWarnings: string[];
  /** The cleanup the contribution returned. The app calls it when the plugin unloads. */
  cleanup: (() => unknown) | null;
}

export interface ClientEvaluationOptions {
  /** The app version whose client contract applies (default: the verified release). */
  paseoVersion?: string;
  /** Time to let async work in the contribution fail (default 50 ms). */
  settleMs?: number;
  /** The app's Lucide names. When given, unknown contribution icons are contract errors, like in the app. */
  icons?: ReadonlySet<string> | null;
}

/** Icon names in a contribution: `icon` fields up to two levels deep (header buttons nest them). */
export function contributionIcons(value: unknown, depth = 0): string[] {
  if (!value || typeof value !== "object" || depth > 2) return [];
  const icons: string[] = [];
  for (const [key, child] of Object.entries(value)) {
    if (key === "icon" && typeof child === "string") icons.push(child);
    else if (child && typeof child === "object" && !Array.isArray(child)) icons.push(...contributionIcons(child, depth + 1));
  }
  return icons;
}

/**
 * Evaluates a client bundle in Node with the host's module list enforced, records every registration call of the
 * contribution and checks it against the app's registration rules. React Native and SDK client modules are
 * stubs; react and zod are real when installed. A module outside the host list throws the same error the app shows.
 */
export async function evaluateClientBundle(bundle: string, pluginDir: string, options: ClientEvaluationOptions = {}): Promise<ClientEvaluation> {
  const req = pluginRequire(pluginDir);
  const real = new Set(["react", "react/jsx-runtime", "zod", "@getpaseo/plugin"]);
  const requireModule = (name: string) => {
    if (!(CLIENT_HOST_MODULES as readonly string[]).includes(name)) {
      throw new Error(`Module "${name}" is not available in plugin client code`);
    }
    return (real.has(name) ? tryRequire(req, name) : undefined) ?? chainStub();
  };
  const setup = evaluateFactory<(client: unknown) => unknown>(bundle, requireModule);
  const rules = new ClientRules(options.icons ?? null, options.paseoVersion, isStub);
  const contributions: ClientContribution[] = [];
  const record = (method: string, handle: boolean | undefined) => (...args: unknown[]) => {
    rules.register(method, args);
    contributions.push({ method, contribution: args[0] });
    return handle ? chainStub() : () => {};
  };
  // The app's context is a plain object: names outside it read as undefined, Object.prototype's as usual.
  const client = new Proxy(
    {},
    {
      get: (target, key) => {
        if (typeof key !== "string" || key in target) return Reflect.get(target, key);
        const member = rules.member(key);
        if (member) return "check" in member ? record(key, member.handle) : chainStub();
        // An unknown add* name records a call too, so the report names it instead of a TypeError.
        return !ClientRules.members.has(key) && /^add[A-Z]/.test(key) ? record(key, false) : undefined;
      },
      // `"addFilePanel" in client` is a guard too: true only for members the app at this version defines.
      has: (target, key) => (typeof key === "string" && rules.has(key)) || Reflect.has(target, key),
    },
  );
  let setupError: string | null = null;
  let returned: unknown;
  const asyncErrors: string[] = [];
  const onRejection = (reason: unknown) => {
    if (!rules.threw(reason)) asyncErrors.push(String((reason as Error)?.message ?? reason));
  };
  process.on("unhandledRejection", onRejection);
  try {
    returned = setup(client);
    rules.finish(returned);
    await new Promise((resolve) => setTimeout(resolve, options.settleMs ?? 50));
  } catch (error) {
    if (!rules.threw(error)) setupError = (error as Error).message;
  } finally {
    process.off("unhandledRejection", onRejection);
  }
  setupError ??= asyncErrors[0] ? `async: ${asyncErrors[0]}` : null;
  return {
    contributions,
    icons: [...new Set(contributions.flatMap((entry) => contributionIcons(entry.contribution)))],
    setupError,
    contractErrors: rules.errors,
    contractWarnings: rules.warnings,
    cleanup: typeof returned === "function" ? (returned as () => unknown) : null,
  };
}

export interface SizeReport {
  bytes: number;
  gzipBytes: number;
}

export function sizeReport(bundle: string): SizeReport {
  const buffer = Buffer.from(bundle);
  return { bytes: buffer.byteLength, gzipBytes: gzipSync(buffer).byteLength };
}

export function formatKb(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MiB` : `${(bytes / 1024).toFixed(0)} KiB`;
}
