import { describe, expect, it, vi } from 'vitest';
import { Prisma } from '../generated/prisma/client';
import type { PrismaService } from './prisma.service';
import { UnitOfWork } from './unit-of-work';

const conflict = () =>
  new Prisma.PrismaClientKnownRequestError('write conflict', {
    code: 'P2034',
    clientVersion: 'test',
  });

// A fake PrismaService whose $transaction fails `failures` times, then runs the callback.
function uowFailing(failures: number, error: Error = conflict()) {
  let calls = 0;
  const transaction = vi.fn((fn: (tx: unknown) => Promise<unknown>) => {
    calls++;
    return calls <= failures ? Promise.reject(error) : fn('tx');
  });
  return {
    uow: new UnitOfWork({ $transaction: transaction } as unknown as PrismaService),
    transaction,
  };
}

describe('UnitOfWork', () => {
  it('passes the transaction client to the callback and returns its result', async () => {
    const { uow } = uowFailing(0);
    expect(await uow.run(async (tx) => `got ${String(tx)}`)).toBe('got tx');
  });

  it('retries a write conflict (P2034) and then succeeds', async () => {
    const { uow, transaction } = uowFailing(2);
    expect(await uow.run(async () => 'ok')).toBe('ok');
    expect(transaction).toHaveBeenCalledTimes(3);
  });

  it('gives up after maxAttempts', async () => {
    const { uow, transaction } = uowFailing(10);
    await expect(uow.run(async () => 'ok', { maxAttempts: 2 })).rejects.toMatchObject({
      code: 'P2034',
    });
    expect(transaction).toHaveBeenCalledTimes(2);
  });

  it('does not retry other errors', async () => {
    const { uow, transaction } = uowFailing(1, new Error('boom'));
    await expect(uow.run(async () => 'ok')).rejects.toThrow('boom');
    expect(transaction).toHaveBeenCalledTimes(1);
  });
});
