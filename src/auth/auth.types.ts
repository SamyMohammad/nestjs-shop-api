import type { Role } from '../generated/prisma/enums';

// What the guard puts on `req.user` after the token checks out.
export type AuthUser = { id: string; role: Role };
