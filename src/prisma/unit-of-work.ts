import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from './prisma.service';

export type Tx = Prisma.TransactionClient;

// Unit of Work: everything inside `run` commits together or not at all.
// Under SERIALIZABLE (or on a deadlock) Postgres may abort a transaction and expects us to retry
// it (Prisma P2034), so `run` retries a bounded number of times. That means `fn` must be safe to
// run again from scratch: do not send emails or call payment APIs inside it.
@Injectable()
export class UnitOfWork {
  constructor(private readonly prisma: PrismaService) {}

  async run<T>(
    fn: (tx: Tx) => Promise<T>,
    options: { isolationLevel?: Prisma.TransactionIsolationLevel; maxAttempts?: number } = {},
  ): Promise<T> {
    const { isolationLevel, maxAttempts = 3 } = options;
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.prisma.$transaction(fn, { isolationLevel });
      } catch (error) {
        const retriable =
          error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034';
        if (!retriable || attempt >= maxAttempts) throw error;
      }
    }
  }
}
