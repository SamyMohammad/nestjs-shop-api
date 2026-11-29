import { Inject, Injectable } from '@nestjs/common';
import { AppError } from '../common/app-error';
import { CLOCK, type Clock } from '../common/clock';
import { toProblem } from '../common/problem.filter';
import { CONFIG, type Config } from '../config/config';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export type Scope = { userId: string; key: string; requestHash: string; instance: string };
export type Outcome = { status: number; body: unknown };
export type IdempotentResponse = Outcome & { replayed: boolean };

// Idempotency-Key (IETF draft): a retry with the same key must not do the work twice.
//   claim the key first (unique index, so only one request wins) -> run -> store the response.
//   same key + same request, done      -> replay the stored status and body
//   same key, still running            -> 409
//   same key, different request        -> 422
//   missing key                        -> 400 (checked by the controller)
//   old key (past its TTL)             -> treated as new
@Injectable()
export class IdempotencyService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async run(scope: Scope, handler: () => Promise<Outcome>): Promise<IdempotentResponse> {
    const claim = await this.claim(scope);
    if ('replay' in claim) return claim.replay;

    let outcome: Outcome;
    try {
      outcome = await handler();
    } catch (error) {
      const problem = toProblem(error, scope.instance);
      if (problem.status >= 500) {
        // Our failure, and the client should be able to retry: free the key.
        await this.prisma.idempotencyKey.deleteMany({ where: { id: claim.id } });
        throw error;
      }
      // A 4xx is a real answer ("out of stock"): it is stored and replayed like a success.
      outcome = problem;
    }

    // Through JSON, so the first response and every replay are the same bytes (dates become
    // strings once, not on the first call only).
    const body = JSON.parse(JSON.stringify(outcome.body)) as Prisma.InputJsonValue;
    // If this write fails the row stays IN_PROGRESS until its TTL passes (the crash case).
    await this.prisma.idempotencyKey.update({
      where: { id: claim.id },
      data: { status: 'DONE', responseStatus: outcome.status, responseBody: body },
    });
    return { status: outcome.status, body, replayed: false };
  }

  private async claim(s: Scope): Promise<{ id: string } | { replay: IdempotentResponse }> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const now = this.clock.now();
      try {
        const row = await this.prisma.idempotencyKey.create({
          data: {
            key: s.key,
            userId: s.userId,
            requestHash: s.requestHash,
            createdAt: now,
            expiresAt: new Date(now.getTime() + this.config.idempotencyTtlSeconds * 1000),
          },
        });
        return { id: row.id };
      } catch (error) {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') {
          throw error;
        }
      }

      const existing = await this.prisma.idempotencyKey.findUnique({
        where: { key_userId: { key: s.key, userId: s.userId } },
      });
      if (!existing) continue; // it was released between our insert and our read: try again
      if (existing.expiresAt <= now) {
        // Past its TTL (this also clears a claim whose request crashed): forget it, claim anew.
        await this.prisma.idempotencyKey.deleteMany({
          where: { id: existing.id, expiresAt: { lte: now } },
        });
        continue;
      }
      if (existing.requestHash !== s.requestHash) {
        throw new AppError(422, 'This Idempotency-Key was already used with a different request');
      }
      if (existing.status === 'IN_PROGRESS') {
        throw new AppError(409, 'A request with this Idempotency-Key is still in progress');
      }
      return {
        replay: {
          status: existing.responseStatus ?? 500,
          body: existing.responseBody,
          replayed: true,
        },
      };
    }
    throw new AppError(409, 'Could not claim the Idempotency-Key, retry');
  }
}
