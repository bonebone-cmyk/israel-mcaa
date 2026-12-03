/** Environment access that works on Node and inside a Cloudflare Worker (where values are injected). */
const injected: Record<string, string | undefined> = {};

export function setEnv(values: Record<string, unknown>) {
  for (const [k, v] of Object.entries(values)) if (typeof v === 'string') injected[k] = v;
}

export function env(name: string): string | undefined {
  if (injected[name] !== undefined) return injected[name];
  const p = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  return p?.env?.[name];
}
