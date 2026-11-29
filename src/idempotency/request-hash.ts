import { createHash } from 'node:crypto';

// Sorted keys, so `{a:1,b:2}` and `{b:2,a:1}` are the same request.
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, canonical(v)]),
    );
  }
  return value;
}

// The fingerprint that lets us tell "same request retried" from "same key, different request".
export function hashRequest(route: string, body: unknown): string {
  return createHash('sha256')
    .update(`${route}\n${JSON.stringify(canonical(body ?? {}))}`)
    .digest('hex');
}
