import { Logger, type ArgumentsHost } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { Prisma } from '../generated/prisma/client';
import { AppError } from './app-error';
import { ProblemFilter } from './problem.filter';

// Runs the filter against a hand-made response and returns what it sent.
function run(error: unknown): { status: number; body: Record<string, unknown> } {
  const sent: { status: number; body: string } = { status: 0, body: '' };
  const res = {
    status(code: number) {
      sent.status = code;
      return res;
    },
    set: () => res,
    send(body: string) {
      sent.body = body;
    },
  };
  const host = {
    switchToHttp: () => ({ getRequest: () => ({ originalUrl: '/x' }), getResponse: () => res }),
  } as unknown as ArgumentsHost;
  new ProblemFilter().catch(error, host);
  return { status: sent.status, body: JSON.parse(sent.body) as Record<string, unknown> };
}

describe('ProblemFilter', () => {
  it('maps Prisma P2002 (unique violation) to 409', () => {
    const error = new Prisma.PrismaClientKnownRequestError('dup', {
      code: 'P2002',
      clientVersion: 'test',
    });
    const { status, body } = run(error);
    expect(status).toBe(409);
    expect(body).toMatchObject({ title: 'Conflict', status: 409, instance: '/x' });
  });

  it('maps an AppError to its own status and extension members', () => {
    const { status, body } = run(new AppError(422, 'bad', { errors: [{ field: 'a' }] }));
    expect(status).toBe(422);
    expect(body).toMatchObject({ detail: 'bad', errors: [{ field: 'a' }] });
  });

  it('hides the details of unexpected errors', () => {
    vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    const { status, body } = run(new Error('secret connection string'));
    expect(status).toBe(500);
    expect(JSON.stringify(body)).not.toContain('secret');
  });
});
