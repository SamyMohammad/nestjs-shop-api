import { describe, expect, it } from 'vitest';
import { signPayload, verifySignature } from './webhook-signature';

const secret = 'dev-only-unit-test-secret';
const body = Buffer.from('{"id":"evt_1"}');
const now = 1_800_000_000;
const verify = (header: string | undefined, b = body) =>
  verifySignature(b, header, secret, now, 300);

describe('webhook signature', () => {
  it('accepts a header made by signPayload', () => {
    expect(verify(signPayload(body, secret, now))).toBe('ok');
  });

  it('rejects a changed body, even by one byte of whitespace', () => {
    const header = signPayload(body, secret, now);
    expect(verify(header, Buffer.from('{"id": "evt_1"}'))).toBe('mismatch');
  });

  it('rejects another secret', () => {
    expect(verify(signPayload(body, 'dev-only-other-secret-value', now))).toBe('mismatch');
  });

  it('rejects timestamps outside the tolerance, in both directions, and accepts the edge', () => {
    expect(verify(signPayload(body, secret, now - 301))).toBe('stale');
    expect(verify(signPayload(body, secret, now + 301))).toBe('stale');
    expect(verify(signPayload(body, secret, now - 300))).toBe('ok');
  });

  it('cannot move the timestamp: it is part of the signed text', () => {
    const v1 = signPayload(body, secret, now - 1000).split('v1=')[1];
    expect(verify(`t=${now},v1=${v1}`)).toBe('mismatch');
  });

  it('accepts when any one of several v1 entries matches', () => {
    const good = signPayload(body, secret, now);
    const [t, v1] = good.split(',');
    expect(verify(`${t},v1=${'0'.repeat(64)},${v1}`)).toBe('ok');
  });

  it('ignores other schemes: v0 alone is malformed', () => {
    const v1 = signPayload(body, secret, now).split('v1=')[1];
    expect(verify(`t=${now},v0=${v1}`)).toBe('malformed');
  });

  it('does not throw on signatures of the wrong length (timingSafeEqual would)', () => {
    expect(verify(`t=${now},v1=abc`)).toBe('mismatch');
    expect(verify(`t=${now},v1=${'a'.repeat(200)}`)).toBe('mismatch');
  });

  it.each([undefined, '', 'garbage', 't=abc,v1=ff', `t=${now}`, 'v1=ff'])(
    'treats %j as malformed',
    (header) => {
      expect(verify(header)).toBe('malformed');
    },
  );
});
