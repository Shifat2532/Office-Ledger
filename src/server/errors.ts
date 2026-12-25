export type ErrorCode =
  | "VALIDATION"
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "DUPLICATE"
  | "LOCKED"
  | "RATE_LIMITED"
  | "BAD_ORIGIN";

const STATUS: Record<ErrorCode, number> = {
  VALIDATION: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  DUPLICATE: 409,
  LOCKED: 423,
  RATE_LIMITED: 429,
  BAD_ORIGIN: 403,
};

export class AppError extends Error {
  readonly status: number;
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.status = STATUS[code];
  }
}

export const notFound = (what = "তথ্য") => new AppError("NOT_FOUND", `${what} পাওয়া যায়নি`);
export const forbidden = () => new AppError("FORBIDDEN", "এই কাজের অনুমতি আপনার নেই");
