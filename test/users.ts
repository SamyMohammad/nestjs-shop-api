import request from 'supertest';
import type { Role } from '../src/generated/prisma/enums';
import type { TestApp } from './helpers';

export type TestUser = { id: string; email: string; password: string; token: string };

// Registers and logs in through the real HTTP API. Admins are promoted straight in the database,
// because there is (on purpose) no endpoint that makes an admin.
export async function signUp(t: TestApp, name: string, role: Role = 'USER'): Promise<TestUser> {
  const email = `${name}@shop.test`;
  const password = 'correct horse battery';
  const registered = await request(t.http).post('/auth/register').send({ email, password });
  if (registered.status !== 201) throw new Error(`register failed: ${registered.text}`);
  const id = (registered.body as { id: string }).id;
  if (role !== 'USER') await t.prisma.user.update({ where: { id }, data: { role } });
  const login = await request(t.http).post('/auth/login').send({ email, password });
  return { id, email, password, token: (login.body as { accessToken: string }).accessToken };
}

export const bearer = (user: TestUser) => ({ Authorization: `Bearer ${user.token}` });
