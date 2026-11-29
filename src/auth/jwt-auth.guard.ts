import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { CLOCK, type Clock } from '../common/clock';
import { CONFIG, type Config } from '../config/config';
import { Role } from '../generated/prisma/enums';
import type { AuthUser } from './auth.types';

// Like a route guard in Flutter: runs before the handler and can stop the request.
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request & { user?: AuthUser }>();
    const [scheme, token] = (req.headers.authorization ?? '').split(' ');
    if (scheme !== 'Bearer' || !token) throw new UnauthorizedException('Missing bearer token');

    try {
      // RFC 8725: the caller decides the algorithm, never the token header (so `alg: none` and
      // algorithm swaps fail), and iss/aud must match. `clockTimestamp` is our Clock, not Date.now().
      const claims = await this.jwt.verifyAsync<{ sub: string; role: string }>(token, {
        algorithms: ['HS256'],
        issuer: this.config.jwt.issuer,
        audience: this.config.jwt.audience,
        clockTimestamp: Math.floor(this.clock.now().getTime() / 1000),
      });
      if (!Object.values<string>(Role).includes(claims.role)) throw new Error('unknown role');
      req.user = { id: claims.sub, role: claims.role as Role };
    } catch {
      throw new UnauthorizedException('Invalid or expired token');
    }
    return true;
  }
}
