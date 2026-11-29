import { createHmac, timingSafeEqual } from 'node:crypto';

// Stripe-style header: `t=<unix seconds>,v1=<hex>[,v1=<hex>...]`.
// The signed text is `${t}.${rawBody}`: the timestamp is signed too, so it can't be replayed
// with a fresh `t`. Pure functions, no clock inside: the caller passes "now".
const mac = (secret: string, t: number, body: Buffer | string) =>
  createHmac('sha256', secret).update(`${t}.`).update(body).digest('hex');

export function signPayload(body: Buffer | string, secret: string, timestampSec: number): string {
  return `t=${timestampSec},v1=${mac(secret, timestampSec, body)}`;
}

export type SignatureCheck = 'ok' | 'malformed' | 'mismatch' | 'stale';

export function verifySignature(
  body: Buffer,
  header: string | undefined,
  secret: string,
  nowSec: number,
  toleranceSec: number,
): SignatureCheck {
  const pairs = (header ?? '')
    .split(',')
    .map((part) => part.trim().split('=') as [string, string?]);
  const t = Number(pairs.find(([k]) => k === 't')?.[1]);
  // Only v1 counts. Other schemes (v0, ...) are ignored, so a downgrade can't sneak in.
  const candidates = pairs.filter(([k, v]) => k === 'v1' && v).map(([, v]) => v as string);
  if (!Number.isInteger(t) || candidates.length === 0) return 'malformed';

  const expected = Buffer.from(mac(secret, t, body));
  // timingSafeEqual throws RangeError on different lengths, so compare lengths first.
  // Several v1 entries are allowed (the provider signs with old and new secret during rotation).
  const matches = candidates.map((c) => {
    const given = Buffer.from(c);
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
  if (!matches.some(Boolean)) return 'mismatch';
  return Math.abs(nowSec - t) > toleranceSec ? 'stale' : 'ok';
}
