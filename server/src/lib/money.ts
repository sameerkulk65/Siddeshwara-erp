import { Prisma } from '@prisma/client';

export const D = (v: Prisma.Decimal.Value = 0) => new Prisma.Decimal(v);
export type Dec = Prisma.Decimal;
export const r2 = (v: Prisma.Decimal.Value) => D(v).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
export const r3 = (v: Prisma.Decimal.Value) => D(v).toDecimalPlaces(3, Prisma.Decimal.ROUND_HALF_UP);
export const r6 = (v: Prisma.Decimal.Value) => D(v).toDecimalPlaces(6, Prisma.Decimal.ROUND_HALF_UP);
export const sum = (values: Prisma.Decimal.Value[]) => values.reduce<Dec>((a, v) => a.plus(v), D(0));
export const min = (a: Dec, b: Dec) => (a.lt(b) ? a : b);
