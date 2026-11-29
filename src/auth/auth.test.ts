import { Controller, Get, Module, UseGuards } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../../test/helpers';
import { bearer, signUp, type TestUser } from '../../test/users';
import { AuthModule } from './auth.module';
import { JwtAuthGuard } from './jwt-auth.guard';
import { Roles, RolesGuard } from './roles';

// Test-only admin route: the real admin routes arrive with the catalog.
@Controller('test')
class AdminOnlyController {
  @Get('admin')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('ADMIN')
  admin(): { ok: true } {
    return { ok: true };
  }
}
@Module({ imports: [AuthModule], controllers: [AdminOnlyController] })
class AdminOnlyModule {}

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');

describe('auth', () => {
  let t: TestApp;
  let alice: TestUser;
  beforeAll(async () => {
    t = await createTestApp({ extraImports: [AdminOnlyModule] });
    alice = await signUp(t, 'alice');
  });
  afterAll(() => t.close());

  describe('register', () => {
    it('creates a USER, never returns the hash, and stores a scrypt hash', async () => {
      const res = await request(t.http)
        .post('/auth/register')
        .send({ email: 'Bob@Shop.test', password: 'long enough pw' });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ email: 'bob@shop.test', role: 'USER' });
      expect(JSON.stringify(res.body)).not.toMatch(/hash|scrypt/i);
      const row = await t.prisma.user.findUniqueOrThrow({ where: { email: 'bob@shop.test' } });
      expect(row.passwordHash).toMatch(/^scrypt\$/);
    });

    it('rejects a duplicate email with 409', async () => {
      const res = await request(t.http)
        .post('/auth/register')
        .send({ email: alice.email, password: 'another password' });
      expect(res.status).toBe(409);
    });

    it('rejects a bad email and a short password with 422 and field errors', async () => {
      const res = await request(t.http)
        .post('/auth/register')
        .send({ email: 'nope', password: 'short' });
      expect(res.status).toBe(422);
      expect(res.body.errors.map((e: { field: string }) => e.field).sort()).toEqual([
        'email',
        'password',
      ]);
    });
  });

  describe('login', () => {
    it('returns a token with iss, aud, sub and exp', async () => {
      const claims = await t.app.get(JwtService).verifyAsync(alice.token, {
        clockTimestamp: Math.floor(t.clock.now().getTime() / 1000),
      });
      expect(claims).toMatchObject({
        sub: alice.id,
        role: 'USER',
        iss: t.config.jwt.issuer,
        aud: t.config.jwt.audience,
      });
      expect(claims.exp - claims.iat).toBe(t.config.jwt.ttlSeconds);
    });

    it('answers 401 for a wrong password and for an unknown email alike', async () => {
      const wrong = await request(t.http)
        .post('/auth/login')
        .send({ email: alice.email, password: 'wrong password' });
      const unknown = await request(t.http)
        .post('/auth/login')
        .send({ email: 'ghost@shop.test', password: 'whatever' });
      expect(wrong.status).toBe(401);
      expect(unknown.status).toBe(401);
      expect(wrong.body.detail).toBe(unknown.body.detail);
    });
  });

  describe('JwtAuthGuard', () => {
    const me = (headers: Record<string, string> = {}) =>
      request(t.http).get('/auth/me').set(headers);
    const sign = (claims: object, options: object = {}) =>
      t.app.get(JwtService).signAsync(claims, {
        algorithm: 'HS256',
        issuer: t.config.jwt.issuer,
        audience: t.config.jwt.audience,
        expiresIn: 60,
        ...options,
      });
    const nowSec = () => Math.floor(t.clock.now().getTime() / 1000);

    it('accepts a valid token', async () => {
      const res = await me(bearer(alice));
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ id: alice.id, role: 'USER' });
    });

    it('401 without a token, with a malformed header, or with garbage', async () => {
      expect((await me()).status).toBe(401);
      expect((await me({ Authorization: 'Basic abc' })).status).toBe(401);
      expect((await me({ Authorization: 'Bearer not.a.jwt' })).status).toBe(401);
    });

    it('401 once the token has expired (the fake clock moves, nothing sleeps)', async () => {
      const user = await signUp(t, 'expiring');
      expect((await me(bearer(user))).status).toBe(200);
      t.clock.advance((t.config.jwt.ttlSeconds + 1) * 1000);
      expect((await me(bearer(user))).status).toBe(401);
    });

    it('401 for the wrong audience, the wrong issuer, and the wrong secret', async () => {
      const claims = { sub: alice.id, role: 'USER', iat: nowSec() };
      for (const token of [
        await sign(claims, { audience: 'some-other-api' }),
        await sign(claims, { issuer: 'someone-else' }),
        await sign(claims, { secret: 'a-different-secret-a-different-secret' }),
      ]) {
        expect((await me({ Authorization: `Bearer ${token}` })).status).toBe(401);
      }
    });

    it('401 for an unsigned alg:none token', async () => {
      const header = b64({ alg: 'none', typ: 'JWT' });
      const payload = b64({
        sub: alice.id,
        role: 'ADMIN',
        iss: t.config.jwt.issuer,
        aud: t.config.jwt.audience,
        exp: nowSec() + 600,
      });
      const res = await me({ Authorization: `Bearer ${header}.${payload}.` });
      expect(res.status).toBe(401);
    });

    it('401 for another HMAC algorithm (algorithms are pinned to HS256)', async () => {
      const token = await sign(
        { sub: alice.id, role: 'USER', iat: nowSec() },
        { algorithm: 'HS512' },
      );
      expect((await me({ Authorization: `Bearer ${token}` })).status).toBe(401);
    });

    it('401 for a token with an unknown role claim', async () => {
      const token = await sign({ sub: alice.id, role: 'ROOT', iat: nowSec() });
      expect((await me({ Authorization: `Bearer ${token}` })).status).toBe(401);
    });
  });

  describe('RolesGuard', () => {
    it('401 without a token, 403 for a USER, 200 for an ADMIN', async () => {
      // Fresh users: an earlier test moved the clock past alice's token.
      const admin = await signUp(t, 'root', 'ADMIN');
      const user = await signUp(t, 'plain');
      expect((await request(t.http).get('/test/admin')).status).toBe(401);
      expect((await request(t.http).get('/test/admin').set(bearer(user))).status).toBe(403);
      expect((await request(t.http).get('/test/admin').set(bearer(admin))).status).toBe(200);
    });
  });
});
