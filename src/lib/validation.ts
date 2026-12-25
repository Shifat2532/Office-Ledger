import { LEDGER_TYPES } from "./org-levels";
import { z } from "zod";
import { ORG_LEVELS } from "./org-levels";

export const NAME_MAX = 120;
export const MAX_SIGNUP_UNITS = 5000;

/** Trim and collapse internal whitespace. */
export function cleanName(s: string): string {
  return s.normalize("NFC").replace(/\s+/g, " ").trim();
}

export const unitName = z
  .string({ required_error: "নাম আবশ্যক" })
  .transform(cleanName)
  .pipe(z.string().min(1, "নাম আবশ্যক").max(NAME_MAX, `নাম সর্বোচ্চ ${NAME_MAX} অক্ষরের হতে পারে`));

export const username = z
  .string({ required_error: "ইউজারনেম আবশ্যক" })
  .transform((s) => s.trim().toLowerCase())
  .pipe(
    z
      .string()
      .regex(
        /^[a-z0-9][a-z0-9._-]{2,31}$/,
        "ইউজারনেম ৩–৩২ অক্ষরের হতে হবে এবং শুধু ইংরেজি ছোট হাতের অক্ষর, সংখ্যা, . _ - ব্যবহার করা যাবে",
      ),
  );

export const password = z
  .string({ required_error: "পাসওয়ার্ড আবশ্যক" })
  .min(8, "পাসওয়ার্ড কমপক্ষে ৮ অক্ষরের হতে হবে")
  .max(128, "পাসওয়ার্ড সর্বোচ্চ ১২৮ অক্ষরের হতে পারে")
  .refine((p) => /[A-Za-z]/.test(p) && /[0-9]/.test(p), "পাসওয়ার্ডে অন্তত একটি অক্ষর ও একটি সংখ্যা থাকতে হবে");

export type UnitNodeInput = { name: string; children?: UnitNodeInput[] };

export const unitNode: z.ZodType<{ name: string; children: UnitNodeInput[] }, z.ZodTypeDef, UnitNodeInput> =
  z.lazy(() =>
    z.object({
      name: unitName,
      children: z.array(unitNode).default([]),
    }),
  ) as never;

export const signupSchema = z
  .object({
    level: z.enum(ORG_LEVELS, { errorMap: () => ({ message: "সাংগঠনিক স্তর নির্বাচন করুন" }) }),
    rootName: unitName,
    children: z.array(unitNode).default([]),
    username,
    password,
    confirmPassword: z.string(),
  })
  .refine((v) => v.password === v.confirmPassword, {
    message: "পাসওয়ার্ড ও কনফার্ম পাসওয়ার্ড মেলেনি",
    path: ["confirmPassword"],
  });
export type SignupInput = z.input<typeof signupSchema>;

export const loginSchema = z.object({
  username: z.string().transform((s) => s.trim().toLowerCase()).pipe(z.string().min(1, "ইউজারনেম আবশ্যক").max(64)),
  password: z.string().min(1, "পাসওয়ার্ড আবশ্যক").max(128),
});

const ledgerEnum = z.enum(LEDGER_TYPES, { message: "অবৈধ খাতা" });

export const addUnitsSchema = z.object({
  parentId: z.string().uuid(),
  names: z.array(unitName).min(1, "অন্তত একটি নাম দিন").max(200),
  /** Set: the units belong to this ledger (flat units directly under the root). */
  ledgerType: ledgerEnum.optional(),
});

/** New order of one ledger's units (all active ones, top to bottom). */
export const reorderUnitsSchema = z.object({ ledgerType: ledgerEnum, ids: z.array(z.string().uuid()).min(1).max(500) });

export const renameUnitSchema = z.object({ name: unitName });
