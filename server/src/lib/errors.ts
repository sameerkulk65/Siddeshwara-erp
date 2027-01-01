export class AppError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}
export const bad = (m: string) => new AppError(m, 400);
export const forbidden = (m = 'You do not have permission for this action.') => new AppError(m, 403);
export const notFound = (what = 'Record') => new AppError(`${what} not found.`, 404);
export const conflict = (m: string) => new AppError(m, 409);
