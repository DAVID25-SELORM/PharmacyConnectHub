import { supabase } from "@/integrations/supabase/client";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = () => supabase as any;

/** Invoice codes: 2 to 6 capital letters or digits, starting with a letter. Mirrors the database check. */
export const INVOICE_CODE_PATTERN = /^[A-Z][A-Z0-9]{1,5}$/;

/** Trimmed, upper-case form of what the user typed. */
export function normalizeInvoiceCode(value: string): string {
  return value.trim().toUpperCase();
}

/** Why a typed code cannot be used, or null when it can. */
export function invoiceCodeProblem(value: string): string | null {
  const code = normalizeInvoiceCode(value);
  if (!code) return "Enter a code.";
  if (!INVOICE_CODE_PATTERN.test(code))
    return "Use 2 to 6 letters or digits, starting with a letter (for example ABC).";
  return null;
}

/** The number a code gives the n-th invoice, e.g. ABC-INV-000012. */
export function formatInvoiceNumber(code: string, n: number): string {
  return `${code}-INV-${String(n).padStart(6, "0")}`;
}

export type InvoiceNumbering = {
  invoice_code: string | null;
  issued: number;
  locked: boolean;
  can_change: boolean;
  next_invoice: string | null;
};

/**
 * Invoice numbers for the given orders, by order id. Read separately from the order lists and ignored on
 * any error, so those lists still load before the database change is applied. Orders without an invoice
 * number (not accepted yet, or accepted before per-wholesaler numbering) are left out.
 */
export async function loadInvoiceNumbers(ids: string[]): Promise<Record<string, string>> {
  const unique = [...new Set(ids.filter(Boolean))];
  const result: Record<string, string> = {};
  if (unique.length === 0) return result;
  try {
    for (let start = 0; start < unique.length; start += 200) {
      const { data, error } = await db()
        .from("orders")
        .select("id,invoice_number")
        .in("id", unique.slice(start, start + 200))
        .not("invoice_number", "is", null);
      if (error) return {};
      for (const row of (data ?? []) as Array<{ id: string; invoice_number: string | null }>) {
        if (row.invoice_number) result[row.id] = row.invoice_number;
      }
    }
  } catch {
    return {};
  }
  return result;
}

/** Copies of the rows with invoice_number filled in from the map (rows keep any value they already had). */
export function withInvoiceNumbers<T extends { invoice_number?: string | null }>(
  rows: T[],
  numbers: Record<string, string>,
  idOf: (row: T) => string | null | undefined,
): T[] {
  return rows.map((row) => {
    const id = idOf(row);
    const number = (id && numbers[id]) || row.invoice_number || null;
    return number === (row.invoice_number ?? null) ? row : { ...row, invoice_number: number };
  });
}

/** The wholesaler's code and how many invoices it has issued; null if it cannot be read. */
export async function loadInvoiceNumbering(businessId: string): Promise<InvoiceNumbering | null> {
  try {
    const { data, error } = await db().rpc("get_invoice_numbering", { p_business_id: businessId });
    if (error || !data) return null;
    return data as InvoiceNumbering;
  } catch {
    return null;
  }
}

export async function saveInvoiceCode(businessId: string, code: string): Promise<string> {
  const { data, error } = await db().rpc("set_invoice_code", {
    p_business_id: businessId,
    p_code: normalizeInvoiceCode(code),
  });
  if (error) throw new Error(error.message);
  return data as string;
}
