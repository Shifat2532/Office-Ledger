import type { ZodTypeAny, z } from "zod";
import { AppError } from "./errors";

/** Parses input with a zod schema, converting failures to a VALIDATION AppError. */
export function parse<S extends ZodTypeAny>(schema: S, input: unknown): z.output<S> {
  const r = schema.safeParse(input);
  if (!r.success) {
    const fields: Record<string, string> = {};
    for (const issue of r.error.issues) {
      const key = issue.path.join(".") || "_";
      fields[key] ??= issue.message;
    }
    const first = r.error.issues[0]?.message ?? "অবৈধ তথ্য";
    throw new AppError("VALIDATION", first, { fields });
  }
  return r.data;
}
