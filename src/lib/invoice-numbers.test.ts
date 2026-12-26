import { describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));

import {
  formatInvoiceNumber,
  invoiceCodeProblem,
  normalizeInvoiceCode,
  withInvoiceNumbers,
} from "./invoice-numbers";

describe("invoice codes", () => {
  it("accepts 2 to 6 letters or digits starting with a letter", () => {
    expect(invoiceCodeProblem("AB")).toBeNull();
    expect(invoiceCodeProblem("ABC123")).toBeNull();
    expect(invoiceCodeProblem(" kmw ")).toBeNull();
  });
  it("refuses codes the database would refuse", () => {
    expect(invoiceCodeProblem("")).toBe("Enter a code.");
    expect(invoiceCodeProblem("A")).toMatch(/2 to 6/);
    expect(invoiceCodeProblem("1AB")).toMatch(/starting with a letter/);
    expect(invoiceCodeProblem("ABCDEFG")).toMatch(/2 to 6/);
    expect(invoiceCodeProblem("AB-C")).toMatch(/2 to 6/);
  });
  it("normalizes to trimmed upper case", () => {
    expect(normalizeInvoiceCode("  kmw2 ")).toBe("KMW2");
  });
  it("formats invoice numbers with six digits", () => {
    expect(formatInvoiceNumber("KMW", 1)).toBe("KMW-INV-000001");
    expect(formatInvoiceNumber("KMW", 1234567)).toBe("KMW-INV-1234567");
  });
});

describe("withInvoiceNumbers", () => {
  const rows = [
    { id: "a", order_number: "ORD-1000001" },
    { id: "b", order_number: "ORD-482913", invoice_number: null },
    { id: "c", order_number: "ORD-1000003", invoice_number: "KMW-INV-000002" },
  ];
  it("fills numbers it has and leaves the rest", () => {
    const out = withInvoiceNumbers(rows, { a: "KMW-INV-000001" }, (r) => r.id);
    expect(out.map((r) => r.invoice_number ?? null)).toEqual([
      "KMW-INV-000001",
      null,
      "KMW-INV-000002",
    ]);
  });
  it("returns the same row object when nothing changes", () => {
    const out = withInvoiceNumbers(rows, {}, (r) => r.id);
    expect(out[1]).toBe(rows[1]);
    expect(out[2]).toBe(rows[2]);
  });
});
