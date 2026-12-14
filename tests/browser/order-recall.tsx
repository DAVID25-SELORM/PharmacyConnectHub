// Layout fixture for calling back an order, order drafts and the wholesaler's revision note.
// Disconnected: the Supabase client is the stub in orders-supabase.ts. Every name and number is invented.
import React from "react";
import { createRoot } from "react-dom/client";
import { createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { Toaster } from "sonner";
import { OrdersView } from "../../src/routes/pharmacy";
import { OrderDraftsPanel } from "../../src/components/pharmacy/OrderDraftsPanel";
import { OrderRevisionNote } from "../../src/components/orders/OrderRevisionNote";
import { diffOrderLines } from "../../src/lib/order-revision";
import { DashboardHeader } from "../../src/components/DashboardShell";
import { Button } from "../../src/components/ui/button";
import { Card } from "../../src/components/ui/card";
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
    order_number: "ORD-100201",
    status: "pending",
    created_at: "2026-12-14",
  },
  {
    ...base,
    id: "cancelled",
    order_number: "ORD-100190",
    status: "cancelled",
    created_at: "2026-12-12",
    cancellation_reason: "Out of stock on one line",
  },
];
const drafts = [
  {
    id: "d1",
    wholesaler_id: "w1",
    wholesaler_name: "Sample Wholesale",
    source_order_id: "o1",
    source_order_number: "ORD-100188",
    origin: "recalled" as const,
    cancellation_reason: "Called back by the buyer to make changes.",
    created_at: "2026-12-14",
    items: [
      {
        product_id: "a",
        product_name: "Sample Tablet 500mg",
        quantity: 5,
        purchase_category: "cash_private",
      },
      {
        product_id: "b",
        product_name: "Sample Syrup 100ml",
        quantity: 3,
        purchase_category: "nhis",
      },
    ],
  },
];
const previous = [
  { product_id: "a", product_name: "Sample Tablet 500mg", quantity: 5 },
  { product_id: "b", product_name: "Sample Syrup 100ml", quantity: 3 },
];
const current = [
  { product_id: "a", product_name: "Sample Tablet 500mg", quantity: 4 },
  { product_id: "c", product_name: "Sample Gel 30g", quantity: 2 },
];

function Fixture() {
  return (
    <>
      <DashboardHeader subtitle="Pharmacy workspace" showNav rightSlot={<Button>Cart</Button>} />
      <main className="mx-auto max-w-7xl p-4">
        <h1 className="mb-4 text-2xl">Fixture pharmacy</h1>
        <OrderDraftsPanel
          drafts={drafts}
          canEdit
          onOpen={async () => {}}
          onDiscard={async () => true}
        />
        <OrdersView
          {...({
            orders,
            totalCount: 2,
            counts: { active: 1, awaiting: 1, transit: 0, delivered: 0 },
            loading: false,
            error: null,
            loadOrders: async () => {},
            loadOrderDetail: async () => null,
            wholesalers: [],
            onReorder: async () => {},
            onRecall: async () => true,
            onEditCancelled: async () => true,
          } as any)}
        />
        <h2 className="mb-2 mt-8 text-lg font-semibold">Wholesaler order cards</h2>
        <Card className="mb-3 p-4" data-testid="revised">
          <span className="font-display text-lg font-bold">ORD-100215</span>
          <OrderRevisionNote
            info={{
              recalled: false,
              replaces: { orderNumber: "ORD-100188", changes: diffOrderLines(previous, current) },
            }}
          />
        </Card>
        <Card className="p-4" data-testid="recalled">
          <span className="font-display text-lg font-bold">ORD-100188</span>
          <OrderRevisionNote info={{ recalled: true, replaces: null }} />
        </Card>
      </main>
      <Toaster />
    </>
  );
}
const route = createRootRoute({ component: Fixture });
const router = createRouter({ routeTree: route });
createRoot(document.getElementById("root")!).render(<RouterProvider router={router} />);
