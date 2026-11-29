import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from './password';

const N = 1024; // small cost for tests

describe('password hashing', () => {
  it('verifies the right password and rejects a wrong one', async () => {
    const stored = await hashPassword('s3cret-pass', N);
    expect(await verifyPassword('s3cret-pass', stored)).toBe(true);
    expect(await verifyPassword('s3cret-pasS', stored)).toBe(false);
  });

  it('salts: the same password gives different hashes', async () => {
    expect(await hashPassword('same', N)).not.toBe(await hashPassword('same', N));
  });

  it('keeps its parameters in the stored string, so the cost can be raised later', async () => {
    const stored = await hashPassword('x', N);
    expect(stored.split('$').slice(0, 4)).toEqual(['scrypt', String(N), '8', '1']);
  });

  it('treats garbage as "does not match" instead of throwing', async () => {
    expect(await verifyPassword('x', 'not-a-hash')).toBe(false);
    expect(await verifyPassword('x', 'scrypt$1024$8$1$AAAA$AAAA')).toBe(false);
  });
});
