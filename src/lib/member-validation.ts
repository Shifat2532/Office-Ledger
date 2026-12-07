import { z } from "zod";
import { cleanName, NAME_MAX } from "./validation";
import { isValidISODate, monthStartISO, todayISO } from "./dates";
import { isPlausibleMobile, normalizeMobile } from "./normalize";
import { LEDGER_TYPES } from "./org-levels";

export const ledgerParam = z.enum(LEDGER_TYPES);

export const isoDate = (msg = "সঠিক তারিখ দিন") =>
  z.string({ required_error: msg }).trim().refine(isValidISODate, msg);

const optionalText = (max: number, label: string) =>
  z
    .string()
    .nullish()
    .transform((s) => (s == null ? null : cleanName(s) || null))
    .refine((s) => s == null || s.length <= max, `${label} সর্বোচ্চ ${max} অক্ষরের হতে পারে`);

export const personName = z
  .string({ required_error: "নাম আবশ্যক" })
  .transform(cleanName)
  .pipe(z.string().min(1, "নাম আবশ্যক").max(NAME_MAX, `নাম সর্বোচ্চ ${NAME_MAX} অক্ষরের হতে পারে`));

export const mobile = z
  .string()
  .nullish()
  .transform((s) => (s == null || !s.trim() ? null : s.trim()))
  .refine((s) => s == null || isPlausibleMobile(normalizeMobile(s) ?? ""), "সঠিক মোবাইল নম্বর দিন");

export const personFields = {
  name: personName,
  mobile,
  department: optionalText(100, "Department"),
  series: optionalText(100, "Series"),
};

/** A person is counted from the first day of the month they are added in. */
export const defaultJoiningDate = () => monthStartISO(todayISO());

export const createMemberSchema = z.object({
  orgUnitId: z.string({ required_error: "ইউনিট নির্বাচন করুন" }).uuid("ইউনিট নির্বাচন করুন"),
  ...personFields,
  // Optional: without a date the person counts from the 1st of the current month.
  joiningDate: z.preprocess((v) => (v == null || (typeof v === "string" && !v.trim()) ? undefined : v), isoDate("যোগদানের তারিখ দিন").default(defaultJoiningDate)),
  allowDuplicate: z.boolean().optional().default(false),
});
export type CreateMemberInput = z.input<typeof createMemberSchema>;

export const updateMemberSchema = z.object({
  ...personFields,
  joiningDate: isoDate("যোগদানের তারিখ দিন").optional(),
  allowDuplicate: z.boolean().optional().default(false),
});

export const transferSchema = z.object({
  orgUnitId: z.string().uuid("সাংগঠনিক ইউনিট নির্বাচন করুন"),
  effectiveDate: isoDate("কার্যকর তারিখ দিন"),
});

export const deactivateSchema = z.object({
  effectiveDate: isoDate("কার্যকর তারিখ দিন"),
  reason: optionalText(300, "কারণ"),
});

export const reactivateSchema = z.object({
  orgUnitId: z.string().uuid("সাংগঠনিক ইউনিট নির্বাচন করুন"),
  joiningDate: isoDate("পুনরায় যোগদানের তারিখ দিন"),
});

export const changeLedgerSchema = z.object({
  toLedger: ledgerParam,
  effectiveDate: isoDate("কার্যকর তারিখ দিন"),
  orgUnitId: z.string().uuid().optional(),
  reason: optionalText(300, "কারণ"),
});

export const bulkIds = z.array(z.string().uuid()).min(1, "অন্তত একজন নির্বাচন করুন").max(1000);

export const bulkUpdateSchema = z.object({
  memberIds: bulkIds,
  set: z
    .object({
      department: optionalText(100, "Department").optional(),
      series: optionalText(100, "Series").optional(),
    })
    .refine((s) => s.department !== undefined || s.series !== undefined, "অন্তত একটি ঘর পরিবর্তন করুন"),
});

export const bulkTransferSchema = transferSchema.extend({ memberIds: bulkIds });
export const bulkDeactivateSchema = deactivateSchema.extend({ memberIds: bulkIds });

export const bulkCreateSchema = z.object({
  rows: z.array(z.unknown()).min(1, "অন্তত একটি সারি দিন").max(500, "একসাথে সর্বোচ্চ ৫০০ জন যুক্ত করা যায়"),
  allowDuplicateRows: z.array(z.number().int()).optional().default([]),
});

export const listQuerySchema = z.object({
  unitId: z.string().uuid().optional(),
  level: z.enum(["SHAKHA", "THANA", "WARD", "UPOSHAKHA"]).optional(),
  direct: z.enum(["1", "0"]).optional(),
  q: z.string().trim().max(100).optional(),
  status: z.enum(["ACTIVE", "INACTIVE", "PROMOTED", "ALL"]).optional().default("ACTIVE"),
  sort: z.enum(["name", "code", "joiningDate", "unit"]).optional().default("unit"),
  page: z.coerce.number().int().min(1).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(200).optional().default(25),
});

/** New display order: member ids, top to bottom. */
export const reorderSchema = z.object({ ids: z.array(z.string().uuid("অবৈধ আইডি")).min(1, "তালিকা খালি").max(20000) });
