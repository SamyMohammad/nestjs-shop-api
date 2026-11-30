import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { createHash, timingSafeEqual } from 'node:crypto';
import { CONFIG, type Config } from '../config/config';

const digest = (value: string) => createHash('sha256').update(value).digest();

// `Authorization: Bearer <CRON_SECRET>`, the header Vercel Cron sends. Without a configured secret
// the endpoint does not exist.
@Injectable()
export class CronSecretGuard implements CanActivate {
  constructor(@Inject(CONFIG) private readonly config: Config) {}

  canActivate(context: ExecutionContext): boolean {
    const secret = this.config.cronSecret;
    if (!secret) throw new NotFoundException();
    const given = context.switchToHttp().getRequest<Request>().headers.authorization ?? '';
    // Constant time: how long the comparison takes says nothing about the secret. Digests always
    // have the same length, which `timingSafeEqual` requires.
    if (!timingSafeEqual(digest(given), digest(`Bearer ${secret}`))) {
      throw new UnauthorizedException();
    }
    return true;
  }
}
