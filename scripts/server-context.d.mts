// Types for server-context.mjs, which stays plain JS because scripts/host-compile.mjs imports it under Paseo's runtime.

export type ServerMember =
  | { kind: "registrar"; since?: string; returns: (first: unknown) => unknown }
  | { kind: "namespace"; since?: string; methods: Record<string, (...args: unknown[]) => unknown> };

export const SERVER_MEMBERS: ReadonlyMap<string, ServerMember>;
export function atLeast(version: string | undefined, since: string | undefined): boolean;
export function hasServerMember(version: string | undefined, name: string): boolean;
export function settingsHandle(definition: unknown): {
  read(): Promise<{ status: "ready"; revision: string; values: unknown }>;
  subscribe(listener: unknown): () => void;
};
export function createServerContext(version: string | undefined, record: (call: string, args: unknown[]) => void): Record<string, unknown>;
