import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../../test/helpers';
import { bearer, signUp, type TestUser } from '../../test/users';

const mug = { sku: 'MUG-1', name: 'Mug', priceCents: 1200, currency: 'USD', stock: 10 };

describe('catalog', () => {
  let t: TestApp;
  let admin: TestUser;
  let user: TestUser;
  beforeAll(async () => {
    t = await createTestApp();
    admin = await signUp(t, 'admin', 'ADMIN');
    user = await signUp(t, 'user');
  });
  afterAll(() => t.close());

  const create = (body: object, as: TestUser | null = admin) => {
    const req = request(t.http).post('/products');
    return (as ? req.set(bearer(as)) : req).send(body);
  };

  describe('POST /products (admin)', () => {
    it('creates a product: 201 with Location', async () => {
      const res = await create(mug);
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ ...mug, active: true });
      expect(res.headers.location).toBe(`/products/${res.body.id}`);
    });

    it('401 without a token, 403 for a plain user', async () => {
      expect((await create({ ...mug, sku: 'A' }, null)).status).toBe(401);
      expect((await create({ ...mug, sku: 'A' }, user)).status).toBe(403);
    });

    it('a duplicate sku is a 409 (the unique index, P2002)', async () => {
      await create({ ...mug, sku: 'DUP' });
      const res = await create({ ...mug, sku: 'DUP' });
      expect(res.status).toBe(409);
      expect(res.headers['content-type']).toMatch(/problem\+json/);
    });

    it.each([
      ['fractional price (money is whole cents)', { priceCents: 12.5 }, 'priceCents'],
      ['negative price', { priceCents: -1 }, 'priceCents'],
      ['negative stock', { stock: -1 }, 'stock'],
      ['lowercase currency', { currency: 'usd' }, 'currency'],
      ['empty name', { name: '' }, 'name'],
      ['missing sku', { sku: undefined }, 'sku'],
    ])('422 for %s', async (_name, change, field) => {
      const res = await create({ ...mug, sku: 'V', ...change });
      expect(res.status).toBe(422);
      expect(res.body.errors.map((e: { field: string }) => e.field)).toContain(field);
    });
  });

  describe('reading', () => {
    it('GET /products is public and lists active products only', async () => {
      await create({ ...mug, sku: 'LIST-ON' });
      const off = await create({ ...mug, sku: 'LIST-OFF' });
      await request(t.http)
        .patch(`/products/${off.body.id}`)
        .set(bearer(admin))
        .send({ active: false });

      const res = await request(t.http).get('/products');
      expect(res.status).toBe(200);
      const skus = res.body.map((p: { sku: string }) => p.sku);
      expect(skus).toContain('LIST-ON');
      expect(skus).not.toContain('LIST-OFF');
    });

    it('GET /products/:id returns it, or 404 for unknown and inactive ones', async () => {
      const made = await create({ ...mug, sku: 'ONE' });
      expect((await request(t.http).get(`/products/${made.body.id}`)).body.sku).toBe('ONE');
      expect((await request(t.http).get('/products/nope')).status).toBe(404);

      await request(t.http)
        .patch(`/products/${made.body.id}`)
        .set(bearer(admin))
        .send({ active: false });
      expect((await request(t.http).get(`/products/${made.body.id}`)).status).toBe(404);
    });
  });

  describe('PATCH /products/:id (admin)', () => {
    it('updates the given fields only', async () => {
      const made = await create({ ...mug, sku: 'PATCH' });
      const res = await request(t.http)
        .patch(`/products/${made.body.id}`)
        .set(bearer(admin))
        .send({ priceCents: 999, stock: 4 });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ sku: 'PATCH', name: 'Mug', priceCents: 999, stock: 4 });
    });

    it('422 for an empty body or a field that cannot change (sku)', async () => {
      const made = await create({ ...mug, sku: 'PATCH2' });
      const patch = (body: object) =>
        request(t.http).patch(`/products/${made.body.id}`).set(bearer(admin)).send(body);
      expect((await patch({})).status).toBe(422);
      expect((await patch({ sku: 'NEW' })).status).toBe(422);
    });

    it('404 for an unknown product, 403 for a plain user', async () => {
      const patch = (id: string, as: TestUser) =>
        request(t.http).patch(`/products/${id}`).set(bearer(as)).send({ stock: 1 });
      expect((await patch('missing', admin)).status).toBe(404);
      expect((await patch('missing', user)).status).toBe(403);
    });
  });
});
