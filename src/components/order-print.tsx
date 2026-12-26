import { buildBusinessDocumentPdf, loadDocumentLogo } from "@/lib/business-document-pdf";
import { useEffect, useState } from "react";
import { rfqCall } from "@/lib/enterprise-rfq";
import { toast } from "sonner";
import { Download, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { formatGHS } from "@/lib/format";
import {
  canPrintInvoice,
  documentTotals,
  invoiceReference,
  isAmended,
  lineAmount,
  lineDiscount,
  partyLines,
  paymentTermsLine,
  suppliedQuantity,
  type PartyDetails,
} from "@/lib/order-documents";
import { purchaseCategoryLabel, type PurchaseCategory } from "@/lib/purchase-category";
import { formatReportDate } from "@/lib/reports";
import { BusinessIdentityHeader } from "@/components/documents/BusinessDocument";

import { CommercialDocument } from "./documents/CommercialDocument";
import { orderDocumentModel } from "@/lib/order-document-model";
import { documentFileName } from "@/lib/document-branding";
import { supabase } from "@/integrations/supabase/client";

export type OrderPrintMode = "pharmacy" | "pick-pack" | "delivery" | "invoice";

export type PrintableOrder = {
  id?: string;
  order_number: string;
  /** The wholesaler's invoice number, given on acceptance. Absent for older orders. */
  invoice_number?: string | null;
  created_at: string;
  total_ghs: number;
  amount_paid_ghs?: number | null;
  balance_due_ghs?: number | null;
  /** Set once a partial supply has been accepted; the total to charge and collect. */
  effective_total_ghs?: number | null;
  subtotal_ghs?: number | null;
  discount_amount_ghs?: number | null;
  delivery_fee_ghs?: number | null;
  status: string;
  payment_status: string;
  payment_method?: string;
  settlement_method?: string | null;
  is_credit_order?: boolean | null;
  credit_due_date?: string | null;
  credit_due_basis?: string | null;
  credit_terms_days?: number | null;
  paystack_reference?: string | null;
  purchase_category?: PurchaseCategory | null;
  procurement_reference?: string | null;
  pharmacy?: PartyDetails | null;
  wholesaler?: PartyDetails | null;
  order_items: Array<{
    product_name: string;
    catalog_details?: string | null;
    quantity: number;
    /** What the wholesaler is committed to supply once the order has been amended. Absent = as ordered. */
    supplied_quantity?: number | null;
    unit_price_ghs?: number;
    base_unit_price_ghs?: number | null;
    strength?: string | null;
    form?: string | null;
    pack_size?: string | null;
    sku?: string | null;
    location?: string | null;
    batch_number?: string | null;
    expiry_date?: string | null;
    purchase_category?: PurchaseCategory | null;
    product?: {
      form?: string | null;
      pack_size?: string | null;
      warehouse?: string | null;
      zone?: string | null;
      rack?: string | null;
      shelf?: string | null;
      bin?: string | null;
    } | null;
  }>;
};

/** Invoices carry the invoice number; every other document carries the order number. */
function documentReference(order: PrintableOrder, mode: OrderPrintMode): string {
  return mode === "invoice" ? invoiceReference(order) : order.order_number;
}

const modeLabels: Record<OrderPrintMode, string> = {
  pharmacy: "Pharmacy Order Copy",
  "pick-pack": "Pick & Pack Sheet",
  delivery: "Delivery Note",
  invoice: "Invoice",
};

export function OrderPrintActions({
  order,
  wholesaler = false,
}: {
  order: PrintableOrder;
  wholesaler?: boolean;
}) {
  const [pdfPreview, setPdfPreview] = useState<{ url: string; pages: number } | null>(null);
  useEffect(
    () => () => {
      if (pdfPreview) URL.revokeObjectURL(pdfPreview.url);
    },
    [pdfPreview],
  );
  const [exporting, setExporting] = useState(false);
  const [mode, setMode] = useState<OrderPrintMode | null>(null);
  const [identity, setIdentity] = useState<{
    key: string;
    issuer: PartyDetails;
    historical: boolean;
  } | null>(null);
  const [identityError, setIdentityError] = useState(false);
  const identityKey = `${order.id}:${mode}`;
  useEffect(() => {
    setIdentity(null);
    setIdentityError(false);
    setPdfPreview(null);
    if (!mode || !order.id) return;
    let active = true;
    void rfqCall<{ issuer: PartyDetails; historical: boolean }>("get_order_document_identity", {
      p_order_id: order.id,
      p_kind: mode,
    }).then(
      (result) => {
        if (active) setIdentity({ ...result, key: identityKey });
      },
      () => {
        if (active) setIdentityError(true);
      },
    );
    return () => {
      active = false;
    };
  }, [identityKey, order.id, mode]);
  const ready = !order.id || identity?.key === identityKey;
  const printable =
    identity?.key === identityKey
      ? { ...order, [mode === "pharmacy" ? "pharmacy" : "wholesaler"]: identity.issuer }
      : order;
  const download = async (preview = false) => {
    if (!mode || !ready || exporting || mode === "pick-pack") return;
    setExporting(true);
    try {
      const model = orderDocumentModel(printable, mode);
      const branding = model.issuer?.branding;
      const url = branding?.logo_path
        ? supabase.storage.from("business-document-logos").getPublicUrl(branding.logo_path).data
            .publicUrl
        : branding?.logo_url;
      const logo = await loadDocumentLogo(url);
      const pdf = buildBusinessDocumentPdf(model, logo);
      if (preview)
        setPdfPreview({
          url: URL.createObjectURL(pdf.output("blob")),
          pages: pdf.getNumberOfPages(),
        });
      else pdf.save(documentFileName(model.title, model.reference));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "PDF could not be created.");
    } finally {
      setExporting(false);
    }
  };
  const print = async () => {
    if (!mode || !ready || exporting) return;
    // Commercial documents print from their actual A4 PDF, never the portalled
    // dashboard DOM. Modal sizing and scroll position must not affect paper output.
    if (mode !== "pick-pack") {
      await download(true);
      return;
    }
    try {
      await Promise.all(
        Array.from(document.querySelectorAll<HTMLImageElement>(".print-document img")).map((img) =>
          img.decode(),
        ),
      );
    } catch {
      toast.error("The document logo could not be loaded. Retry before printing.");
      return;
    }
    const previousTitle = document.title;
    document.title = `${modeLabels[mode]} - ${documentReference(order, mode)}`;
    window.print();
    window.setTimeout(() => {
      document.title = previousTitle;
    }, 0);
  };
  return (
    <div className="mt-4">
      <div className="flex flex-wrap justify-end gap-2 print:hidden">
        <Button type="button" variant="outline" size="sm" onClick={() => setMode("pharmacy")}>
          <Printer className="mr-2 h-4 w-4" /> Pharmacy Order Copy
        </Button>
        {canPrintInvoice(order) && (
          <Button type="button" variant="outline" size="sm" onClick={() => setMode("invoice")}>
            <Printer className="mr-2 h-4 w-4" /> {wholesaler ? "Invoice" : "Invoice copy"}
          </Button>
        )}
        {wholesaler && (
          <>
            <Button type="button" variant="outline" size="sm" onClick={() => setMode("pick-pack")}>
              Pick &amp; Pack Sheet
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => setMode("delivery")}>
              Delivery Note
            </Button>
          </>
        )}
      </div>
      {mode && (
        <Dialog open onOpenChange={(open) => !open && setMode(null)}>
          <DialogContent className="max-h-[94dvh] max-w-5xl overflow-y-auto">
            <DialogHeader>
              <DialogTitle>
                {modeLabels[mode]} · {documentReference(order, mode)}
              </DialogTitle>
              <DialogDescription>
                {mode === "pick-pack"
                  ? "Select A4 portrait and turn off browser headers and footers."
                  : "Print opens the A4 PDF. Use its printer button, or download it and print at actual size."}{" "}
                Printing does not confirm payment.
              </DialogDescription>
            </DialogHeader>
            <div className="flex flex-wrap justify-end gap-2 print:hidden">
              {mode !== "pick-pack" && (
                <Button variant="outline" onClick={() => download()} disabled={!ready || exporting}>
                  <Download className="mr-2 h-4 w-4" />
                  {exporting ? "Preparing PDF..." : "Download PDF"}
                </Button>
              )}
              {mode !== "pick-pack" && (
                <Button
                  variant="outline"
                  onClick={() => download(true)}
                  disabled={!ready || exporting}
                >
                  Preview PDF pages
                </Button>
              )}
              <Button onClick={print} disabled={!ready || exporting}>
                <Printer className="mr-2 h-4 w-4" />
                Print
              </Button>
            </div>
            {identityError ? (
              <p role="alert">
                Document identity could not be loaded. Close and reopen this preview to retry.
              </p>
            ) : !ready ? (
              <p role="status">Loading document identity…</p>
            ) : (
              <>
                {identity?.historical === false && (
                  <p className="text-xs text-muted-foreground">
                    Legacy document: original branding was not recorded; current business identity
                    is displayed.
                  </p>
                )}
                {pdfPreview && (
                  <div className="no-print">
                    <p>
                      {pdfPreview.pages} A4 {pdfPreview.pages === 1 ? "page" : "pages"} - Use the
                      PDF viewer to print this exact paginated layout.
                    </p>
                    <a
                      href={pdfPreview.url}
                      download={documentFileName(
                        modeLabels[mode!],
                        documentReference(order, mode!),
                      )}
                      className="inline-block my-2 underline"
                    >
                      Download this PDF to print
                    </a>
                    <iframe
                      title="A4 PDF preview"
                      src={pdfPreview.url}
                      className="h-[70vh] w-full border"
                    />
                    <Button variant="ghost" onClick={() => setPdfPreview(null)}>
                      Close PDF preview
                    </Button>
                  </div>
                )}
                <div className={pdfPreview ? "hidden" : "overflow-x-auto"}>
                  <PrintableOrderDocument order={printable} mode={mode} preview />
                </div>
              </>
            )}
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

function PartyBlock({ title, party }: { title: string; party: PartyDetails | null | undefined }) {
  return (
    <div>
      <div className="text-xs font-semibold uppercase tracking-wider">{title}</div>
      <div className="font-bold">{party?.name ?? "—"}</div>
      {partyLines(party).map((line) => (
        <div key={line} className="text-xs">
          {line}
        </div>
      ))}
    </div>
  );
}

export function PrintableOrderDocument({
  order,
  mode,
  preview = false,
}: {
  order: PrintableOrder;
  mode: OrderPrintMode;
  preview?: boolean;
}) {
  if (["invoice", "pharmacy", "delivery"].includes(mode))
    return <CommercialDocument model={orderDocumentModel(order, mode)} preview={preview} />;
  const operational = mode === "pick-pack" || mode === "delivery";
  const priced = mode === "pharmacy" || mode === "invoice";
  const items = mode === "pick-pack" ? sortPrintableItems(order.order_items) : order.order_items;
  const showLineCategory = priced && order.purchase_category === "mixed";
  const totals = documentTotals(order);
  const amended = isAmended(order, items);
  const terms = paymentTermsLine(order, formatReportDate);
  return (
    <article className={`print-document ${preview ? "block" : "hidden print:block"}`}>
      <header className="mb-6 border-b-2 border-black pb-3">
        <div className="flex items-start justify-between gap-6">
          <BusinessIdentityHeader
            business={mode === "pharmacy" ? order.pharmacy : order.wholesaler}
          />
          <div className="text-right text-xs">
            {mode === "invoice" ? "Invoice no." : "Order reference"}:{" "}
            <b>{documentReference(order, mode)}</b>
            <br />
            Issued: <b>{formatReportDate(order.created_at)}</b>
          </div>
        </div>
        <h2 className="mt-2 text-xl font-bold uppercase">{modeLabels[mode]}</h2>
        {mode === "invoice" ? (
          <>
            <div className="mt-3 grid grid-cols-2 gap-4 text-sm">
              <PartyBlock title="From (supplier)" party={order.wholesaler} />
              <PartyBlock title="Bill to" party={order.pharmacy} />
            </div>
            <div className="mt-3 grid grid-cols-2 gap-1 text-sm">
              <span>
                Invoice no.: <b>{invoiceReference(order)}</b>
              </span>
              {order.invoice_number && (
                <span>
                  Order reference: <b>{order.order_number}</b>
                </span>
              )}
              <span>
                Invoice date: <b>{formatReportDate(order.created_at)}</b>
              </span>
              <span>
                Payment terms: <b>{terms}</b>
              </span>
              {order.credit_due_date ? (
                <span>
                  Due date: <b>{formatReportDate(order.credit_due_date)}</b>
                </span>
              ) : order.credit_due_basis === "delivery_date" ? (
                <span>
                  Due date:{" "}
                  <b>{order.credit_terms_days ?? "—"} days after delivery (set on delivery)</b>
                </span>
              ) : null}
              {order.procurement_reference && (
                <span>
                  Procurement ref: <b>{order.procurement_reference}</b>
                </span>
              )}
              {order.purchase_category && (
                <span>
                  Purchase category: <b>{purchaseCategoryLabel(order.purchase_category)}</b>
                </span>
              )}
            </div>
          </>
        ) : (
          <div className="mt-2 grid grid-cols-2 gap-1 text-sm">
            <span>
              Order: <b>{order.order_number}</b>
            </span>
            <span>
              Date: <b>{new Date(order.created_at).toLocaleString()}</b>
            </span>
            <span>
              Pharmacy: <b>{order.pharmacy?.name ?? "—"}</b>
            </span>
            <span>
              Wholesaler: <b>{order.wholesaler?.name ?? "—"}</b>
            </span>
            {order.procurement_reference && (
              <span>
                Procurement ref: <b>{order.procurement_reference}</b>
              </span>
            )}
            {mode === "pharmacy" && order.purchase_category && (
              <span>
                Purchase Category: <b>{purchaseCategoryLabel(order.purchase_category)}</b>
              </span>
            )}
            {mode === "pharmacy" && (
              <span className="col-span-2">
                Payment terms: <b>{terms}</b>
              </span>
            )}
            {mode === "pick-pack" && (
              <>
                <span>Picker: __________________</span>
                <span>Packer/Checker: __________________</span>
              </>
            )}
          </div>
        )}
      </header>
      {amended && operational && (
        <p className="mb-3 border-2 border-black p-2 text-sm font-bold">
          SUPPLY AMENDED: pick and dispatch the Supply quantity, not the Ordered quantity. The
          remaining quantity was cancelled by agreement with the pharmacy.
        </p>
      )}
      <table className="w-full border-collapse text-sm">
        <thead className="[&]:table-header-group">
          <tr className="border-b-2 border-black text-left">
            {mode === "pick-pack" && <th className="p-2">[ ]</th>}
            {mode === "pick-pack" && <th className="p-2">Location</th>}
            <th className="p-2">Product</th>
            <th className="p-2">Details</th>
            <th className="p-2">{amended || mode !== "invoice" ? "Ordered" : "Qty"}</th>
            {amended && <th className="p-2">{mode === "invoice" ? "Qty supplied" : "Supply"}</th>}
            {priced && (
              <>
                <th className="p-2">Unit</th>
                <th className="p-2">{mode === "invoice" ? "Amount" : "Total"}</th>
                {showLineCategory && <th className="p-2">Category</th>}
              </>
            )}
            {mode === "pick-pack" && <th className="p-2">Picked</th>}
            {mode === "delivery" && (
              <>
                <th className="p-2">Dispatched</th>
                <th className="p-2">Batch</th>
                <th className="p-2">Expiry</th>
              </>
            )}
          </tr>
        </thead>
        <tbody>
          {items.map((item, index) => {
            const discount = lineDiscount(item);
            return (
              <tr key={`${item.product_name}-${index}`} className="border-b border-gray-400">
                {mode === "pick-pack" && <td className="p-3 text-lg">[ ]</td>}
                {mode === "pick-pack" && (
                  <td className="p-3 font-medium">{locationFor(item) || "UNASSIGNED"}</td>
                )}
                <td className="p-3 font-semibold">
                  {item.product_name}
                  {item.sku && <div className="text-xs">SKU: {item.sku}</div>}
                </td>
                <td className="p-3">
                  {item.catalog_details && (
                    <div className="text-xs">Current catalogue: {item.catalog_details}</div>
                  )}
                  {[
                    item.strength,
                    item.form ?? item.product?.form,
                    item.pack_size ?? item.product?.pack_size,
                  ]
                    .filter(Boolean)
                    .join(" / ") || "—"}
                </td>
                {amended ? (
                  <>
                    <td className="p-3 text-lg">{item.quantity}</td>
                    <td className="p-3 text-lg font-bold">{suppliedQuantity(item)}</td>
                  </>
                ) : (
                  <td className="p-3 text-lg font-bold">{item.quantity}</td>
                )}
                {priced && (
                  <>
                    <td className="p-3">
                      {formatGHS(item.unit_price_ghs ?? 0)}
                      {mode === "invoice" && discount && (
                        <div className="text-xs">
                          List {formatGHS(discount.listPrice)}, less {formatGHS(discount.saving)}
                        </div>
                      )}
                    </td>
                    <td className="p-3">{formatGHS(lineAmount(item))}</td>
                    {showLineCategory && (
                      <td className="p-3">{purchaseCategoryLabel(item.purchase_category)}</td>
                    )}
                  </>
                )}
                {mode === "pick-pack" && <td className="p-3">________</td>}
                {mode === "delivery" && (
                  <>
                    <td className="p-3">________</td>
                    <td className="p-3">________</td>
                    <td className="p-3">________</td>
                  </>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
      {priced && (
        <div className="mt-6 ml-auto w-72 space-y-1 text-right text-sm">
          {totals.subtotal !== null && (
            <div>
              {totals.amended ? "Goods as supplied" : "Subtotal"}: {formatGHS(totals.subtotal)}
            </div>
          )}
          {totals.subtotal !== null && !totals.amended && (
            <div>Discounts: {formatGHS(totals.discount)}</div>
          )}
          {totals.delivery !== null && <div>Delivery fee: {formatGHS(totals.delivery)}</div>}
          <div className="border-t border-black pt-2 text-lg font-bold">
            {mode === "invoice" ? "Invoice total" : "Grand total"}: {formatGHS(totals.total)}
          </div>
          {totals.amended && (
            <div className="text-xs">
              Order total as first placed: {formatGHS(totals.originalTotal)}
              <br />
              {totals.total < totals.originalTotal
                ? "Reduced by agreement after the order was placed"
                : totals.total > totals.originalTotal
                  ? "Increased by agreement after the order was placed"
                  : "Prices changed by agreement after the order was placed"}
            </div>
          )}
          {mode === "pharmacy" && <div>Payment: {order.payment_status}</div>}
          {order.paystack_reference && <div>Reference: {order.paystack_reference}</div>}
        </div>
      )}
      {mode === "invoice" && (
        <p className="mt-6 text-xs">
          Amounts are in Ghana cedis (GHS). Prices are those charged on the order, after any
          discounts.
          {amended &&
            " Quantities supplied differ from those ordered because a reduced supply was agreed with the pharmacy; the remaining quantity was cancelled."}
        </p>
      )}
      {operational && (
        <div className="mt-8 grid grid-cols-2 gap-6 text-sm">
          <div>
            Picked by: __________________
            <br />
            Date: __________ Time: __________
          </div>
          <div>
            Checked/Packed by: __________________
            <br />
            Date: __________ Time: __________
          </div>
          <div>
            Received by: __________________
            <br />
            Signature: __________________
          </div>
          <div>Notes / shortages: __________________</div>
        </div>
      )}
      {mode === "pharmacy" && (
        <div className="mt-10 grid grid-cols-3 gap-4 text-sm">
          Receiving name: __________________
          <br />
          Signature: __________________
          <br />
          Date: __________
        </div>
      )}
      <footer className="mt-8 break-inside-avoid border-t border-black pt-2 text-center text-xs">
        <p className="break-words">
          {(mode === "pharmacy" ? order.pharmacy : order.wholesaler)?.branding?.footer_note}
        </p>
        Issued by{" "}
        {(mode === "pharmacy" ? order.pharmacy : order.wholesaler)?.name ?? "the issuing business"}{" "}
        via Drugxone.
      </footer>
    </article>
  );
}

export function locationFor(item: PrintableOrder["order_items"][number]) {
  if (item.location) return item.location;
  const p = item.product;
  return p ? [p.warehouse, p.zone, p.rack, p.shelf, p.bin].filter(Boolean).join("-") : "";
}

export function sortPrintableItems<T extends PrintableOrder["order_items"][number]>(items: T[]) {
  return [...items].sort((a, b) => {
    const left = locationFor(a);
    const right = locationFor(b);
    return (left ? 0 : 1) - (right ? 0 : 1) || left.localeCompare(right);
  });
}
