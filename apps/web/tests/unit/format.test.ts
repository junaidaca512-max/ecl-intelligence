import { describe, expect, it } from "vitest";
import { fmtBytes, fmtDate, monthName, titleCase } from "@/lib/format";

describe("format", () => {
  it("formats date-only values without a time-zone shift", () => {
    expect(fmtDate("2026-12-31")).toBe("31 Dec 2026");
    expect(fmtDate("2026-01-01")).toBe("1 Jan 2026");
    expect(fmtDate(null)).toBe("—");
  });
  it("formats sizes", () => {
    expect(fmtBytes(512)).toBe("512 B");
    expect(fmtBytes(2048)).toBe("2.0 KB");
    expect(fmtBytes(5 * 1024 * 1024)).toBe("5.0 MB");
  });
  it("names months and title-cases identifiers", () => {
    expect(monthName(12)).toBe("December");
    expect(titleCase("reporting_periods")).toBe("Reporting Periods");
  });
});
