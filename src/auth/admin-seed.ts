import { Inject, Injectable, OnApplicationBootstrap } from '@nestjs/common';
import { CONFIG, type Config } from '../config/config';
import { PrismaService } from '../prisma/prisma.service';
import { hashPassword } from './password';

// The first admin comes from the environment (ADMIN_EMAIL + ADMIN_PASSWORD) because no API
// endpoint may create admins. It only creates: an existing user keeps their password and role.
@Injectable()
export class AdminSeed implements OnApplicationBootstrap {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.seed();
  }

  async seed(): Promise<void> {
    const { admin, scryptN } = this.config;
    if (!admin) return;
    const email = admin.email.toLowerCase();
    // upsert with an empty update: safe on every start, and when two instances boot together.
    await this.prisma.user.upsert({
      where: { email },
      update: {},
      create: { email, passwordHash: await hashPassword(admin.password, scryptN), role: 'ADMIN' },
    });
  }
}
