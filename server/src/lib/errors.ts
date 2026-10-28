export class AppError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export const badRequest = (message: string, details?: unknown) => new AppError(400, 'bad_request', message, details);
export const unauthorized = (message = 'Authentication required') => new AppError(401, 'unauthenticated', message);
export const forbidden = (message = 'You do not have permission to perform this action') =>
  new AppError(403, 'forbidden', message);
export const notFound = (what = 'Resource') => new AppError(404, 'not_found', `${what} not found`);
export const conflict = (message: string, details?: unknown) => new AppError(409, 'conflict', message, details);
export const deadlinePassed = (message: string) => new AppError(422, 'deadline_passed', message);
export const tooLarge = (message: string) => new AppError(413, 'file_too_large', message);
export const storageUnavailable = (message = 'File storage is unavailable; nothing was saved. Please retry.') =>
  new AppError(503, 'storage_unavailable', message);

export function assert(cond: unknown, err: AppError): asserts cond {
  if (!cond) throw err;
}
