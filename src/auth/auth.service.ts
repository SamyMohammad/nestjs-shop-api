import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { CLOCK, type Clock } from '../common/clock';
import { CONFIG, type Config } from '../config/config';
import { PrismaService } from '../prisma/prisma.service';
import { hashPassword, verifyPassword } from './password';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async register(email: string, password: string) {
    const passwordHash = await hashPassword(password, this.config.scryptN);
    // A duplicate email is a P2002 from the unique index; the problem filter turns it into 409.
    const user = await this.prisma.user.create({ data: { email, passwordHash } });
    return { id: user.id, email: user.email, role: user.role };
  }

  async login(email: string, password: string): Promise<{ accessToken: string }> {
    const user = await this.prisma.user.findUnique({ where: { email } });
    // Unknown email and wrong password look the same (message and, roughly, timing).
    const ok = user
      ? await verifyPassword(password, user.passwordHash)
      : (await hashPassword(password, this.config.scryptN), false);
    if (!user || !ok) throw new UnauthorizedException('Wrong email or password');

    const { jwt } = this.config;
    const accessToken = await this.jwt.signAsync(
      // `iat` comes from our Clock so expiry is testable; `exp` is iat + expiresIn.
      { sub: user.id, role: user.role, iat: Math.floor(this.clock.now().getTime() / 1000) },
      {
        algorithm: 'HS256',
        issuer: jwt.issuer,
        audience: jwt.audience,
        expiresIn: jwt.ttlSeconds,
      },
    );
    return { accessToken };
  }
}
