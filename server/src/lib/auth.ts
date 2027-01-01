import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import type { Role } from '@prisma/client';
import { config } from '../config.js';
import { db } from '../db.js';
import { AppError, forbidden } from './errors.js';
import { PERMISSIONS, type Permission } from './permissions.js';

export interface AuthUser {
  id: number; name: string; email: string; role: Role;
  allWarehouses: boolean; warehouseIds: number[]; permissions: Set<string>;
}
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express { interface Request { user: AuthUser } }
}

export const COOKIE = 'erp_token';
export const signToken = (u: { id: number; tokenVersion: number }) =>
  jwt.sign({ sub: String(u.id), v: u.tokenVersion }, config.jwtSecret, { expiresIn: config.jwtExpiresIn as any, algorithm: 'HS256' });

export async function loadUser(id: number) {
  const u = await db.user.findUnique({ where: { id }, include: { warehouses: true } });
  if (!u || !u.active) return null;
  const perms = u.role === 'SUPER_ADMIN'
    ? [...PERMISSIONS]
    : (await db.rolePermission.findMany({ where: { role: u.role } })).map((p) => p.permission);
  const user: AuthUser = {
    id: u.id, name: u.name, email: u.email, role: u.role,
    allWarehouses: u.allWarehouses || u.role === 'SUPER_ADMIN',
    warehouseIds: u.warehouses.map((w) => w.warehouseId),
    permissions: new Set(perms),
  };
  return { user, tokenVersion: u.tokenVersion };
}

export async function authenticate(req: Request, _res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  const token = header?.startsWith('Bearer ') ? header.slice(7) : req.cookies?.[COOKIE];
  if (!token) throw new AppError('Please sign in.', 401);
  let payload: jwt.JwtPayload;
  try { payload = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] }) as jwt.JwtPayload; }
  catch { throw new AppError('Your session has expired. Please sign in again.', 401); }
  const found = await loadUser(Number(payload.sub));
  if (!found || found.tokenVersion !== payload.v) throw new AppError('Your session is no longer valid.', 401);
  req.user = found.user;
  next();
}

export const can = (...perms: Permission[]) => (req: Request, _res: Response, next: NextFunction) => {
  if (!perms.some((p) => req.user.permissions.has(p))) throw forbidden();
  next();
};

/** Throws unless the user may act on every one of the given warehouses. */
export function assertWarehouse(user: AuthUser, ...ids: number[]) {
  if (user.allWarehouses) return;
  if (ids.some((id) => !user.warehouseIds.includes(id))) throw forbidden('You do not have access to this warehouse.');
}

/** Prisma filter for a warehouse column, honouring both the request filter and the user's scope. */
export function warehouseFilter(user: AuthUser, requested?: number): number | { in: number[] } | undefined {
  if (requested) { assertWarehouse(user, requested); return requested; }
  return user.allWarehouses ? undefined : { in: user.warehouseIds };
}

export function assertCompanyWide(user: AuthUser) {
  if (!user.allWarehouses) throw forbidden('Company-wide financial data needs access to all warehouses.');
}
