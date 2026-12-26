import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { confirmAction } from "@/lib/confirm-action";
import {
  formatInvoiceNumber,
  invoiceCodeProblem,
  loadInvoiceNumbering,
  normalizeInvoiceCode,
  saveInvoiceCode,
  type InvoiceNumbering,
} from "@/lib/invoice-numbers";

/**
 * A wholesaler's invoice code: the start of every invoice number it issues. Owners and managers can change
 * it until the first invoice; after that it is locked. Shows nothing if the numbering cannot be read.
 */
export function InvoiceCodeSettings({ businessId }: { businessId: string }) {
  const [numbering, setNumbering] = useState<InvoiceNumbering | null>(null);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    setNumbering(null);
    void loadInvoiceNumbering(businessId).then((result) => {
      if (!active) return;
      setNumbering(result);
      setDraft(result?.invoice_code ?? "");
    });
    return () => {
      active = false;
    };
  }, [businessId]);

  if (!numbering) return null;

  const typed = normalizeInvoiceCode(draft);
  const problem = draft ? invoiceCodeProblem(draft) : null;
  const changed = typed !== (numbering.invoice_code ?? "");
  const preview = !problem && typed ? formatInvoiceNumber(typed, numbering.issued + 1) : null;

  const save = async () => {
    if (problem || !changed) return;
    const ok = await confirmAction(
      `Use ${typed} for your invoices? Your first invoice will be ${formatInvoiceNumber(typed, 1)}. ` +
        "The code is locked once you issue an invoice.",
    );
    if (!ok) return;
    setSaving(true);
    try {
      await saveInvoiceCode(businessId, typed);
      const refreshed = await loadInvoiceNumbering(businessId);
      if (refreshed) {
        setNumbering(refreshed);
        setDraft(refreshed.invoice_code ?? "");
      }
      toast.success(`Invoice code set to ${typed}.`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "The invoice code could not be saved.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="rounded-lg border p-5" aria-labelledby="invoice-code-heading">
      <h2 id="invoice-code-heading" className="font-semibold">
        Invoice numbers
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Each invoice gets the next number in your own series when you accept the order. Orders that
        are called back or rejected before acceptance do not use a number.
      </p>
      {numbering.can_change ? (
        <div className="mt-4 flex flex-wrap items-end gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="invoice-code">Invoice code</Label>
            <Input
              id="invoice-code"
              value={draft}
              maxLength={6}
              autoCapitalize="characters"
              className="w-32 uppercase"
              aria-invalid={Boolean(problem)}
              aria-describedby="invoice-code-help"
              onChange={(event) => setDraft(event.target.value)}
            />
          </div>
          <Button
            type="button"
            onClick={() => void save()}
            disabled={saving || !changed || Boolean(problem)}
          >
            {saving ? "Saving..." : "Save code"}
          </Button>
        </div>
      ) : (
        <p className="mt-4 text-sm">
          Invoice code: <b data-testid="invoice-code">{numbering.invoice_code ?? "Not set"}</b>
        </p>
      )}
      <p id="invoice-code-help" className="mt-2 text-sm" role={problem ? "alert" : undefined}>
        {problem ? (
          <span className="text-destructive">{problem}</span>
        ) : preview ? (
          <>
            Your next invoice: <b data-testid="next-invoice">{preview}</b>
          </>
        ) : null}
      </p>
      <p className="mt-1 text-sm text-muted-foreground">
        {numbering.issued > 0
          ? `${numbering.issued} ${numbering.issued === 1 ? "invoice" : "invoices"} issued. The code is locked; contact DrugXOne support if it must change.`
          : numbering.can_change
            ? "2 to 6 letters or digits, starting with a letter. You can change it until your first invoice."
            : "An owner or manager can change the code until the first invoice."}
      </p>
    </section>
  );
}
