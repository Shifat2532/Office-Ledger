import { describe, expect, it } from "vitest";
import { obedienceRate } from "@/lib/obedience";
import { formatBnDate, formatDMY } from "@/lib/dates";

describe("আনুগত্যের হার", () => {
  it("present and on-leave both count; only absence without leave counts against", () => {
    expect(obedienceRate({ present: 2, leave: 0, absent: 0 })).toBe(100);
    expect(obedienceRate({ present: 1, leave: 1, absent: 0 })).toBe(100);
    expect(obedienceRate({ present: 0, leave: 2, absent: 0 })).toBe(100);
    expect(obedienceRate({ present: 1, leave: 0, absent: 1 })).toBe(50);
    expect(obedienceRate({ present: 1, leave: 1, absent: 1 })).toBe(67);
    expect(obedienceRate({ present: 0, leave: 0, absent: 4 })).toBe(0);
  });
  it("nothing recorded in the period (no programme, or not yet marked): no rate", () => {
    expect(obedienceRate({ present: 0, leave: 0, absent: 0 })).toBeNull();
  });
});

describe("dates are shown day first", () => {
  it("DD/MM/YYYY", () => {
    expect(formatDMY("2026-12-05")).toBe("05/12/2026");
    expect(formatBnDate("2026-12-05")).toBe("০৫/১২/২০২৬");
    expect(formatBnDate(null)).toBe("—");
  });
});
