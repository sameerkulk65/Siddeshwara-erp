import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { config } from '../config.js';
import { db } from '../db.js';
import { authenticate, COOKIE, loadUser, signToken, type AuthUser } from '../lib/auth.js';
import { parse } from '../lib/common.js';
import { AppError, bad } from '../lib/errors.js';

export const auth = Router();
export const passwordRule = z.string().min(8, 'At least 8 characters').max(72)
  .refine((p) => /[a-z]/i.test(p) && /\d/.test(p), 'Use letters and at least one number');

const publicUser = (u: AuthUser) => ({ ...u, permissions: [...u.permissions] });
const limiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: config.env === 'test' ? 1000 : 20, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many sign-in attempts. Try again in 15 minutes.' } });
// Compared against when the email is unknown so response time does not reveal which emails exist.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 12);

auth.post('/login', limiter, async (req, res) => {
  const { email, password } = parse(z.object({ email: z.string().email(), password: z.string().min(1).max(200) }), req.body);
  const user = await db.user.findUnique({ where: { email: email.toLowerCase() } });
  const locked = !!user?.lockedUntil && user.lockedUntil > new Date();
  const ok = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !user.active || locked || !ok) {
    if (user && !locked) {
      const failed = user.failedLogins + 1;
      await db.user.update({ where: { id: user.id }, data: failed >= 5 ? { failedLogins: 0, lockedUntil: new Date(Date.now() + 15 * 60000) } : { failedLogins: failed } });
    }
    await db.auditLog.create({ data: { userId: user?.id, userName: email, action: 'LOGIN_FAILED', entity: 'auth', ip: req.ip } });
    throw new AppError(locked ? 'Account temporarily locked after repeated failures.' : 'Invalid email or password.', 401);
  }
  await db.user.update({ where: { id: user.id }, data: { failedLogins: 0, lockedUntil: null, lastLoginAt: new Date() } });
  await db.auditLog.create({ data: { userId: user.id, userName: user.name, action: 'LOGIN', entity: 'auth', ip: req.ip } });
  const token = signToken(user);
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'strict', secure: config.cookieSecure, maxAge: 8 * 3600 * 1000 });
  res.json({ token, user: publicUser((await loadUser(user.id))!.user) });
});

auth.post('/logout', (_req, res) => { res.clearCookie(COOKIE); res.json({ ok: true }); });
auth.get('/me', authenticate, (req, res) => { res.json(publicUser(req.user)); });

auth.post('/password', authenticate, async (req, res) => {
  const body = parse(z.object({ current: z.string(), next: passwordRule }), req.body);
  const user = await db.user.findUniqueOrThrow({ where: { id: req.user.id } });
  if (!(await bcrypt.compare(body.current, user.passwordHash))) throw bad('Current password is incorrect.');
  const updated = await db.user.update({ where: { id: user.id }, data: { passwordHash: await bcrypt.hash(body.next, 12), tokenVersion: { increment: 1 } } });
  res.cookie(COOKIE, signToken(updated), { httpOnly: true, sameSite: 'strict', secure: config.cookieSecure, maxAge: 8 * 3600 * 1000 });
  res.json({ ok: true });
});
