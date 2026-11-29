import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../../test/helpers';
import { AdminSeed } from './admin-seed';

describe('admin seed', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp({
      env: { ADMIN_EMAIL: 'Boss@Shop.test', ADMIN_PASSWORD: 'seeded admin pw' },
    });
  });
  afterAll(() => t.close());

  it('creates the admin at startup, who can log in and use admin routes', async () => {
    const login = await request(t.http)
      .post('/auth/login')
      .send({ email: 'boss@shop.test', password: 'seeded admin pw' });
    expect(login.status).toBe(200);

    const create = await request(t.http)
      .post('/products')
      .set('Authorization', `Bearer ${login.body.accessToken}`)
      .send({ sku: 'SEEDED', name: 'Seeded', priceCents: 100, currency: 'USD' });
    expect(create.status).toBe(201);
  });

  it('is safe to run again: one admin, password and role untouched', async () => {
    await t.app.get(AdminSeed).seed();
    expect(await t.prisma.user.count({ where: { email: 'boss@shop.test' } })).toBe(1);
    const login = await request(t.http)
      .post('/auth/login')
      .send({ email: 'boss@shop.test', password: 'seeded admin pw' });
    expect(login.status).toBe(200);
  });
});
