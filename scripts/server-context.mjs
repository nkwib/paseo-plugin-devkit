// Portions adapted from Paseo (https://github.com/getpaseo/paseo) at commit 9e2f43e3f0a61fbfe9745934d6b805b0875ccd9b:
//   packages/server/src/server/plugins/plugin-process.ts (the context createPluginWorker passes to the contribution)
//   packages/plugin/src/server/contracts.ts, packages/plugin/src/server/notifications.ts
// That is tag v0.22.2. Copyright (c) 2025-present Mohamed Boudra. Licensed under the Apache License, Version 2.0;
// see THIRD_PARTY_NOTICES.
// Modified: each member carries the first release whose daemon passes it, read tag by tag from v0.8.0, and the
// members record their calls instead of reaching a daemon.
//
// The plugin server context, as the daemon at a given version builds it. Shared by ppd's replica evaluator
// (src/check/bundle.ts) and scripts/host-compile.mjs, which runs under Paseo's own runtime, so it is plain JS.
import coerce from "semver/functions/coerce.js";
import compareVersions from "semver/functions/compare.js";
import parse from "semver/functions/parse.js";

const unregister = () => () => {};

/**
 * Every member of PluginServerContext, by the first release whose daemon passes it, read from the `contribute({...})`
 * call in plugin-process.ts at every tag from v0.5.0-beta.1 to v0.22.2 (no `since`: every one of them). A registrar is
 * a function; a namespace is an object of methods. Older daemons leave a member out, so it reads as undefined there.
 *
 * The call is the same from v0.20.3 to v0.22.2. Main already passes four more that no release has yet, so they are
 * left out until one does, and the drift tests against main fail on them until then: registerAuthenticationSource
 * and authentication (#13418, from v0.22.2-nightly.20261219.1), paseo and registerAccessAuthenticator (#14203,
 * #14224, from v0.22.2-nightly.20261220.2). Nightlies keep the previous release in package.json, so a `since` cannot
 * tell them from the release before or after.
 */
export const SERVER_MEMBERS = new Map([
  ["handle", { kind: "registrar", returns: () => undefined }],
  ["registerProvider", { kind: "registrar", since: "0.8.0-beta.1", returns: () => undefined }],
  ["registerSettings", { kind: "registrar", since: "0.8.0-beta.1", returns: settingsHandle }],
  // Deprecated by addHook in 0.15.0-beta.1 and still passed at 0.22.2.
  ["on", { kind: "registrar", since: "0.8.0-beta.1", returns: unregister }],
  ["before", { kind: "registrar", since: "0.8.0-beta.1", returns: unregister }],
  ["registerUsageSource", { kind: "registrar", since: "0.11.0-beta.1", returns: () => undefined }],
  ["addHook", { kind: "registrar", since: "0.15.0-beta.1", returns: unregister }],
  // Not in 0.17.0-beta.1.
  ["registerWorktreeManager", { kind: "registrar", since: "0.17.0", returns: unregister }],
  // #10888. PluginNotificationSendResult; nothing is delivered during a check.
  ["notifications", { kind: "namespace", since: "0.18.0", methods: { send: async () => ({ status: "sent", notificationId: "ppd-check" }) } }],
  // In 0.18.2 and 0.19.0-beta.1, not in 0.18.1.
  ["registerTunnelProvider", { kind: "registrar", since: "0.18.2", returns: unregister }],
]);

/** Whether `version` (a prerelease sorts below its release) is at least `since`. An unknown version has everything. */
export function atLeast(version, since) {
  if (since === undefined || version === undefined) return true;
  const parsed = parse(version) ?? coerce(version);
  return parsed !== null && compareVersions(parsed, since) >= 0;
}

/** Whether the daemon at `version` passes `server.<name>`. */
export function hasServerMember(version, name) {
  const member = SERVER_MEMBERS.get(name);
  return member !== undefined && atLeast(version, member.since);
}

/**
 * What `server.registerSettings` returns in the host (PluginSettings): a document that reads as its schema
 * defaults, and a subscription that never fires because nothing is saved during a check.
 */
export function settingsHandle(definition) {
  let values = {};
  try {
    const parsed = definition?.schema?.parse?.({});
    if (parsed && typeof parsed === "object") values = parsed;
  } catch {
    // Schemas without defaults for every field: the check still runs, with an empty document.
  }
  return { read: async () => ({ status: "ready", revision: "ppd-check", values }), subscribe: () => () => {} };
}

/**
 * A plain object with the members the daemon at `version` passes, like the daemon's own. Each call is reported to
 * `record` as "handle" or "notifications.send", with its arguments.
 */
export function createServerContext(version, record) {
  const server = {};
  for (const [name, member] of SERVER_MEMBERS) {
    if (!atLeast(version, member.since)) continue;
    if (member.kind === "registrar") {
      server[name] = (...args) => {
        record(name, args);
        return member.returns(args[0]);
      };
    } else {
      server[name] = Object.fromEntries(
        Object.entries(member.methods).map(([method, result]) => [
          method,
          (...args) => {
            record(`${name}.${method}`, args);
            return result(...args);
          },
        ]),
      );
    }
  }
  return server;
}
