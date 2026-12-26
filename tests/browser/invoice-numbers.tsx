// Layout fixture for per-wholesaler invoice numbers: settings, pharmacy order cards and the invoice printout.
// Disconnected: the Supabase client is the stub in invoice-supabase.ts. Every name and number is invented.
import React from "react";
import { createRoot } from "react-dom/client";
import { createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { Toaster } from "sonner";
import { OrdersView } from "../../src/routes/pharmacy";
import { InvoiceCodeSettings } from "../../src/components/documents/InvoiceCodeSettings";
import { OrderPrintActions, type PrintableOrder } from "../../src/components/order-print";
import "../../src/styles.css";

const base = {
  pharmacy_id: "fixture",
  total_ghs: 450,
  payment_method: "cod",
  payment_status: "unpaid",
  is_credit_order: false,
  item_count: 2,
  unit_count: 8,
  wholesaler: { name: "Sample Wholesale" },
  order_items: [],
};
const orders = [
  {
    ...base,
    id: "pending",
    order_number: "ORD-1000214",
    status: "pending",
    created_at: "2026-12-14",
  },
  {
    ...base,
    id: "accepted",
    order_number: "ORD-1000207",
    invoice_number: "SMW-INV-000003",
    status: "accepted",
    created_at: "2026-12-13",
  },
  {
    ...base,
    id: "older",
    order_number: "ORD-482913",
    status: "delivered",
    created_at: "2026-11-02",
  },
];

const printable = (overrides: Partial<PrintableOrder>): PrintableOrder => ({
  id: "print",
  order_number: "ORD-1000207",
  created_at: "2026-12-13",
  status: "accepted",
  payment_status: "unpaid",
  payment_method: "cod",
  total_ghs: 62.5,
  subtotal_ghs: 62.5,
  delivery_fee_ghs: 0,
  pharmacy: { name: "Sample Pharmacy", city: "Sampletown", region: "Sample Region" },
  wholesaler: { name: "Sample Wholesale", city: "Sampletown", region: "Sample Region" },
  order_items: [
    { product_name: "Sample Tablet 500mg", quantity: 3, unit_price_ghs: 12.5 },
    { product_name: "Sample Syrup 100ml", quantity: 1, unit_price_ghs: 25 },
  ],
  ...overrides,
});

function Fixture() {
  return (
    <main className="mx-auto max-w-5xl space-y-6 p-4">
      <h1 className="text-2xl">Invoice numbering fixture</h1>
      <div data-testid="settings-new">
        <InvoiceCodeSettings businessId="new-wholesaler" />
      </div>
      <div data-testid="settings-locked">
        <InvoiceCodeSettings businessId="busy-wholesaler" />
      </div>
      <OrdersView
        {...({
          orders,
          totalCount: 3,
          counts: { active: 2, awaiting: 1, transit: 0, delivered: 1 },
          loading: false,
          error: null,
          loadOrders: async () => {},
          loadOrderDetail: async () => null,
          wholesalers: [],
          onReorder: async () => {},
          onRecall: async () => true,
          onEditCancelled: async () => true,
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
        } as any)}
      />
      <section data-testid="print-accepted">
        <h2 className="font-semibold">Accepted order (has an invoice number)</h2>
        <OrderPrintActions wholesaler order={printable({ invoice_number: "SMW-INV-000003" })} />
      </section>
      <section data-testid="print-pending">
        <h2 className="font-semibold">Pending order (no invoice yet)</h2>
        <OrderPrintActions
          wholesaler
          order={printable({ id: "p", order_number: "ORD-1000214", status: "pending" })}
        />
      </section>
      <section data-testid="print-older">
        <h2 className="font-semibold">Order accepted before invoice numbering</h2>
        <OrderPrintActions
          wholesaler
          order={printable({ id: "o", order_number: "ORD-482913", status: "delivered" })}
        />
      </section>
      <Toaster />
    </main>
  );
}
const route = createRootRoute({ component: Fixture });
const router = createRouter({ routeTree: route });
createRoot(document.getElementById("root")!).render(<RouterProvider router={router} />);
