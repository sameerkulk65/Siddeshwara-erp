import { Prisma, PrismaClient } from '@prisma/client';

export const db = new PrismaClient();
export type Tx = Prisma.TransactionClient;

/** Serializable transaction, retried when PostgreSQL reports a write conflict or deadlock. */
export async function tx<T>(fn: (t: Tx) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await db.$transaction(fn, { isolationLevel: 'Serializable', maxWait: 15000, timeout: 30000 });
    } catch (e: any) {
      const retry = e?.code === 'P2034' || /could not serialize|deadlock detected/i.test(e?.message ?? '');
      if (!retry || attempt >= 6) throw e;
      await new Promise((r) => setTimeout(r, 20 * attempt + Math.random() * 40));
    }
  }
}
