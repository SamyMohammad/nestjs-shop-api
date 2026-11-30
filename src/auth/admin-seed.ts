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
    // Almost every start finds the user, and then must not pay for a password hash.
    if (await this.prisma.user.findUnique({ where: { email }, select: { id: true } })) return;
    // Instances that boot together all get here. `skipDuplicates` is ON CONFLICT DO NOTHING, so
    // the database lets one win. (`upsert` with an empty update reads and then inserts, and the
    // losers crash on the unique index.)
    await this.prisma.user.createMany({
      data: [{ email, passwordHash: await hashPassword(admin.password, scryptN), role: 'ADMIN' }],
      skipDuplicates: true,
    });
  }
}
