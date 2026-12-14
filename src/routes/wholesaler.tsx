import { loadOrderRevisions, OrderRevisionNote, type OrderRevisionInfo } from "@/components/orders/OrderRevisionNote";
import { loadInvoiceNumbers } from "@/lib/invoice-numbers";
import { WorkspaceGate } from "@/components/WorkspaceGate";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import {
  Package,
  ShoppingBag,
  TrendingUp,
  Wallet,
  Plus,
  Search,
  Pill,
  Loader2,
  Edit,
  Trash2,
  Upload,
  Download,
  Percent,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { validWorkspaceTab } from "@/lib/app-nav";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { useSession } from "@/hooks/use-session";
import { supabase } from "@/integrations/supabase/client";
import { formatGHS, timeAgo, PRODUCT_CATEGORIES } from "@/lib/format";
import { effectiveSettlementMethod, settlementSummary } from "@/lib/settlement";
import {
  parseProductImportFile,
  parseProductImportText,
  type ProductImportResult,
} from "@/lib/product-import";
import { confirmOrderPayment, sendOrderReceipt } from "@/lib/order-actions";
import { isAwaitingOnlinePayment } from "@/lib/payments";
import { OnlinePaymentPanel } from "@/components/orders/OnlinePaymentPanel";
import { OnlinePaymentsPanel } from "@/components/wholesaler/OnlinePaymentsPanel";
import { BillingPanel } from "@/components/billing/BillingPanel";
import { expiredNote } from "@/lib/expiry-guard";
import { loadDocumentIdentity } from "@/lib/document-identity";
import type { DocumentBusiness } from "@/lib/document-branding";
import { DashboardHeader, VerificationBanner } from "@/components/DashboardShell";
import {
  StatusBadge,
  PaymentBadge,
  OrderTimeline,
  type OrderStatus,
} from "@/components/order-status";
import { OrderPrintActions, PrintableOrderDocument } from "@/components/order-print";
import { OrderActivityTimeline } from "@/components/orders/OrderActivityTimeline";
import { SupplyChangePanel } from "@/components/orders/SupplyChangePanel";
import { DeliveryCheckPanel } from "@/components/orders/DeliveryCheckPanel";
import { forDocument, loadOrderSupply, shownTotal, withSupply } from "@/lib/order-supply";
import { backorderBadge } from "@/lib/order-backorder";
import type { BackorderState } from "@/lib/order-backorder";
import type { PartyDetails } from "@/lib/order-documents";
import type { PurchaseCategory } from "@/lib/purchase-category";
import { CustomersView } from "@/components/wholesaler/CustomersView";
import { announceNotificationsChanged, linkedOrderId } from "@/lib/notifications";
import { OrderTermsCard } from "@/components/wholesaler/OrderTermsCard";
import { ProductDiscountsCard } from "@/components/wholesaler/ProductDiscountsCard";
import { CreditTermsCard } from "@/components/wholesaler/CreditTermsCard";
import { CreditPaymentsPanel } from "@/components/wholesaler/CreditPaymentsPanel";
import { BatchesPanel } from "@/components/batches/BatchesPanel";
import { PickPanel } from "@/components/batches/PickPanel";
import { DeliveryPanel } from "@/components/delivery/DeliveryPanel";
import { ReturnsPanel } from "@/components/returns/ReturnsPanel";
import { InventoryInsights } from "@/components/wholesaler/InventoryInsights";
import { ExportProductsButton } from "@/components/wholesaler/ExportProductsButton";

export const Route = createFileRoute("/wholesaler")({
  head: () => ({
    meta: [
      { title: "Wholesaler Dashboard — Drugxone" },
      { name: "description", content: "Manage inventory, receive orders, update fulfilment." },
    ],
  }),
  component: WholesalerRoute,
});

type Product = {
  id: string;
  name: string;
  brand: string | null;
  category: string | null;
  form: string | null;
  pack_size: string | null;
  price_ghs: number;
  stock: number;
  /** Units in batches past their expiry date; only the product's own staff are told. Absent until the database update is applied. */
  expired_stock?: number | null;
  warehouse: string | null;
  zone: string | null;
  rack: string | null;
  shelf: string | null;
  bin: string | null;
  active: boolean;
};

type OrderRow = {
  id: string;
  order_number: string;
  /** This wholesaler's invoice number, given on acceptance (absent for older orders). */
  invoice_number?: string | null;
  status: OrderStatus;
  total_ghs: number;
  effective_total_ghs?: number | null;
  has_open_amendment?: boolean;
  main_total_ghs?: number;
  backorder_state?: BackorderState;
  created_at: string;
  payment_method: "cod" | "paystack";
  payment_status: "unpaid" | "paid" | "refunded" | "failed";
  settlement_method?: string | null;
  is_credit_order?: boolean | null;
  subtotal_ghs?: number | null;
  discount_amount_ghs?: number | null;
  delivery_fee_ghs?: number | null;
  credit_due_date?: string | null;
  credit_due_basis?: string | null;
  credit_terms_days?: number | null;
  accepted_at: string | null;
  picking_started_at: string | null;
  packed_at: string | null;
  ready_for_dispatch_at: string | null;
  dispatched_at: string | null;
  delivered_at: string | null;
  paid_at: string | null;
  payment_confirmed_at: string | null;
  receipt_sent_at: string | null;
  receipt_sent_to: string | null;
  cancelled_at: string | null;
  cancellation_reason: string | null;
  purchase_category?: PurchaseCategory | null;
  pharmacy: {
    name: string;
    city: string | null;
    address?: string | null;
    region?: string | null;
    phone?: string | null;
  } | null;
  order_items: {
    product_id?: string | null;
    product_name: string;
    quantity: number;
    supplied_quantity?: number | null;
    unit_price_ghs: number;
    base_unit_price_ghs?: number | null;
    purchase_category?: PurchaseCategory | null;
  }[];
  /** Called back by the buyer, or a revised order replacing an earlier one. */
  revision?: OrderRevisionInfo;
};

function WholesalerDashboardContent() {
  const navigate = useNavigate();
  const { loading, user, business, businesses, roles } = useSession();
  const businessId = business?.id ?? null;
  const [products, setProducts] = useState<Product[]>([]);
  const [orders, setOrders] = useState<OrderRow[]>([]);
  const [confirmingPaymentOrderId, setConfirmingPaymentOrderId] = useState<string | null>(null);
  const [sendingReceiptOrderId, setSendingReceiptOrderId] = useState<string | null>(null);

  useEffect(() => {
    if (loading) return;
    if (!user) {
      navigate({ to: "/login" });
      return;
    }
    if (!business) {
      if (businesses.length > 1) {
        navigate({ to: "/dashboard" });
        return;
      }
      if (roles.includes("admin")) {
        navigate({ to: "/admin" });
        return;
      }
      navigate({ to: "/onboarding" });
      return;
    }
    if (business && business.type !== "wholesaler") {
      navigate({ to: business.type === "pharmacy" ? "/pharmacy" : "/dashboard" });
      return;
    }
    if (business && business.verification_status === "rejected") {
      navigate({ to: "/onboarding" });
      return;
    }
  }, [loading, user, business, businesses, roles, navigate]);

  const loadProducts = useEffectEvent(async () => {
    if (!business) return;
    // Ask for the expired-units figure too; if the database does not have it yet, fall back to the plain list.
    const withExpiry = await supabase
      .from("products")
      .select("*, expired_stock" as "*")
      .eq("wholesaler_id", business.id)
      .order("created_at", { ascending: false });
    if (!withExpiry.error) {
      setProducts((withExpiry.data as unknown as Product[]) ?? []);
      return;
    }
    const { data } = await supabase
      .from("products")
      .select("*")
      .eq("wholesaler_id", business.id)
      .order("created_at", { ascending: false });
    setProducts((data as Product[]) ?? []);
  });

  const loadOrders = useEffectEvent(async () => {
    if (!business) return;
    const { data } = await supabase
      .from("orders")
      .select(
        "id,order_number,status,total_ghs,created_at,payment_method,payment_status,settlement_method,is_credit_order,subtotal_ghs,discount_amount_ghs,delivery_fee_ghs,credit_due_date,credit_due_basis,credit_terms_days,accepted_at,picking_started_at,packed_at,ready_for_dispatch_at,dispatched_at,delivered_at,paid_at,payment_confirmed_at,receipt_sent_at,receipt_sent_to,cancelled_at,cancellation_reason,purchase_category,pharmacy:businesses!orders_pharmacy_id_fkey(name,city,address,region,phone),order_items(product_id,product_name,quantity,unit_price_ghs,base_unit_price_ghs,purchase_category,products(form,pack_size,warehouse,zone,rack,shelf,bin))",
      )
      .eq("wholesaler_id", business.id)
      .order("created_at", { ascending: false });
    const rows = (data as unknown as OrderRow[]) ?? [];
    const [supply, revisions, invoiceNumbers] = await Promise.all([
      loadOrderSupply(rows.map((row) => row.id)),
      loadOrderRevisions(
        rows.map((row) => ({
          id: row.id,
          order_items: row.order_items.map((item) => ({
            product_id: item.product_id ?? item.product_name,
            product_name: item.product_name,
            quantity: Number(item.quantity),
          })),
        })),
      ),
      loadInvoiceNumbers(rows.map((row) => row.id)),
    ]);
    setOrders(
      rows.map((row) => ({
        ...withSupply(row, supply),
        invoice_number: invoiceNumbers[row.id] ?? null,
        revision: revisions[row.id],
      })),
    );
  });

  useEffect(() => {
    if (businessId) {
      void loadProducts();
      void loadOrders();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [businessId]);

  const updateOrderStatus = async (id: string, status: OrderStatus) => {
    const { error } = await supabase.from("orders").update({ status }).eq("id", id);
    if (error) {
      toast.error(error.message);
      return;
    }
    toast.success(`Marked ${status}`);
    void loadOrders();
  };

  const cancelOrder = async (id: string, reason: string) => {
    const { error } = await supabase
      .from("orders")
      .update({ status: "cancelled", cancellation_reason: reason })
      .eq("id", id);
    if (error) {
      toast.error(error.message);
      return;
    }
    toast.success("Order cancelled");
    void loadOrders();
  };

  const confirmPaymentReceived = async (id: string) => {
    setConfirmingPaymentOrderId(id);
    try {
      const result = await confirmOrderPayment({ orderId: id });
      toast.success(
        result.receiptSent
          ? "Payment confirmed and receipt emailed."
          : "Payment confirmed. Receipt email still needs to be sent.",
      );
      if (result.warning) {
        toast.error(result.warning);
      }
      void loadOrders();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to confirm payment.";
      toast.error(message);
    } finally {
      setConfirmingPaymentOrderId(null);
    }
  };

  const sendReceiptEmail = async (id: string) => {
    setSendingReceiptOrderId(id);
    try {
      const result = await sendOrderReceipt({ orderId: id });
      if (result.sent) {
        toast.success("Receipt email sent.");
        void loadOrders();
      } else {
        toast.error(result.warning || "Receipt email could not be sent.");
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to send receipt email.";
      toast.error(message);
    } finally {
      setSendingReceiptOrderId(null);
    }
  };

  const expiryBusinessId = business?.verification_status === "approved" && (business.staff_role === "owner" || business.staff_role === "manager") ? business.id : null;
  useEffect(() => {
    // Generates expiry alerts for this business (server-side, at most once every 6 hours).
    if (!expiryBusinessId) return;
    void (supabase as any)
      .rpc("refresh_my_expiry_alerts", { p_business_id: expiryBusinessId })
      .then(({ data }: { data: string | null }) => {
        if (typeof data === "string" && data.startsWith("ran:") && data !== "ran:0") announceNotificationsChanged();
      });
  }, [expiryBusinessId]);

  // The open tab follows the address (?tab=), which the side navigation and the phone More sheet change.
  const [activeTab, setActiveTab] = useState(() =>
    validWorkspaceTab(
      "wholesaler",
      typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("tab"),
    ),
  );
  useEffect(() => {
    const restore = () =>
      setActiveTab(
        validWorkspaceTab("wholesaler", new URLSearchParams(window.location.search).get("tab")),
      );
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);

  // Only the very first load shows the loading screen. A background session refresh (the browser re-announcing the
  // sign-in when you come back to the tab) must not unmount the page: open dialogs and half-typed forms would be lost.
  if (!business) {
    return (
      <div className="flex min-h-screen items-center justify-center text-muted-foreground">
        <Pill className="h-5 w-5 animate-pulse" />
        <span className="ml-2">Loading…</span>
      </div>
    );
  }

  if (business.verification_status === "pending") {
    return (
      <div className="min-h-screen bg-background">
        <DashboardHeader
          subtitle="Wholesaler workspace"
          showNav={false}
          isAdmin={roles.includes("admin")}
        />
        <main className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8 py-16">
          <Card className="p-8 text-center">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-warning/10">
              <Package className="h-8 w-8 text-warning" />
            </div>
            <h2 className="mt-6 font-display text-2xl font-bold">Verification Pending</h2>
            <p className="mt-2 text-muted-foreground">
              Your wholesaler registration is being reviewed by our admin team. You'll receive
              access once your license and details are verified.
            </p>
            <p className="mt-4 text-sm text-muted-foreground">
              This usually takes 1-2 business days. We'll notify you once approved.
            </p>
          </Card>
        </main>
      </div>
    );
  }

  const canManageProducts = business.staff_role === "owner" || business.staff_role === "manager";
  const canProcessOrders = business.staff_role !== "assistant";
  // Warehouse staff handle fulfilment (status/delivery/picking) but never payment. Finance staff
  // handle payment/receipts but never fulfilment status. Everyone else with process access (owner/
  // manager/cashier) keeps doing both, unchanged.
  const canUpdateStatus = business.staff_role !== "assistant" && business.staff_role !== "finance";
  const canConfirmPayment = business.staff_role !== "assistant" && business.staff_role !== "warehouse";
  // Matches record_credit_payment's own permission check exactly (owner/manager/finance/
  // accountant) -- cashier/warehouse/assistant never see the tab that would let them try.
  const canRecordCreditPayment =
    business.staff_role === "owner" ||
    business.staff_role === "manager" ||
    business.staff_role === "finance" ||
    business.staff_role === "accountant";
  const canDisputeCreditInvoice = canRecordCreditPayment && business.staff_role !== "finance";
  const pending = orders.filter((o) => o.status === "pending").length;
  const revenue = orders
    .filter((o) => o.status === "delivered")
    .reduce((s, o) => s + shownTotal(o), 0);

  const stats = [
    { label: "Pending orders", value: pending, icon: ShoppingBag, color: "text-warning" },
    {
      label: "Active SKUs",
      value: products.filter((p) => p.active).length,
      icon: Package,
      color: "text-primary",
    },
    {
      label: "Revenue (delivered)",
      value: formatGHS(revenue),
      icon: Wallet,
      color: "text-success",
    },
    { label: "Total orders", value: orders.length, icon: TrendingUp, color: "text-accent" },
  ];

  return (
    <div className="min-h-screen bg-background">
      <DashboardHeader
        subtitle="Wholesaler workspace"
        showNav={true}
        isAdmin={roles.includes("admin")}
      />
      <main className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-8">
        <div className="mb-6">
          <h1 className="font-display text-3xl font-bold">{business.name}</h1>
          <p className="mt-1 text-muted-foreground">
            Manage incoming orders, inventory, and fulfilment.
          </p>
        </div>

        <VerificationBanner business={business} />

        <div className="grid gap-4 mb-8 sm:grid-cols-2 lg:grid-cols-4">
          {stats.map((s) => (
            <Card key={s.label} className="p-5">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-xs uppercase tracking-wider text-muted-foreground">
                    {s.label}
                  </div>
                  <div className="mt-2 font-display text-2xl font-bold">{s.value}</div>
                </div>
                <div
                  className={`flex h-10 w-10 items-center justify-center rounded-xl bg-muted ${s.color}`}
                >
                  <s.icon className="h-5 w-5" />
                </div>
              </div>
            </Card>
          ))}
        </div>

        <Tabs
          value={activeTab}
          onValueChange={(value) => {
            setActiveTab(value);
            const url = new URL(window.location.href);
            url.searchParams.set("tab", value);
            window.history.pushState(window.history.state, "", url);
          }}
          className="w-full"
        >
          {/* The side navigation and the phone More sheet now switch between these screens. */}
          <TabsList className="hidden">
            <TabsTrigger value="orders">Incoming orders ({orders.length})</TabsTrigger>
            <TabsTrigger value="products">My products ({products.length})</TabsTrigger>
            {canManageProducts && <TabsTrigger value="insights">Stock insights</TabsTrigger>}
            {canUpdateStatus && <TabsTrigger value="batches">Batches</TabsTrigger>}
            {canProcessOrders && <TabsTrigger value="returns">Returns</TabsTrigger>}
            {canProcessOrders && <TabsTrigger value="customers">Customers</TabsTrigger>}
            {canRecordCreditPayment && <TabsTrigger value="credit">Credit</TabsTrigger>}
            {canRecordCreditPayment && <TabsTrigger value="online-payments">Online payments</TabsTrigger>}
            {canRecordCreditPayment && <TabsTrigger value="billing">Billing</TabsTrigger>}
            {canManageProducts && <TabsTrigger value="discounts">Customer discounts</TabsTrigger>}
          </TabsList>

          <TabsContent value="orders">
            <OrdersInbox
              orders={orders}
              updateStatus={updateOrderStatus}
              cancelOrder={cancelOrder}
              canUpdateStatus={canUpdateStatus}
              canDecideDeliveries={canManageProducts}
              canConfirmPayment={canConfirmPayment}
              confirmPaymentReceived={confirmPaymentReceived}
              confirmingPaymentOrderId={confirmingPaymentOrderId}
              sendReceiptEmail={sendReceiptEmail}
              sendingReceiptOrderId={sendingReceiptOrderId}
              wholesaler={business}
              onOrderChanged={() => void loadOrders()}
            />
          </TabsContent>
          <TabsContent value="products">
            <ProductsManager
              products={products}
              businessId={business.id}
              reload={loadProducts}
              canManageProducts={canManageProducts}
            />
          </TabsContent>
          {canManageProducts && <TabsContent value="insights"><InventoryInsights businessId={business.id} /></TabsContent>}
          {canUpdateStatus && <TabsContent value="batches"><BatchesPanel businessId={business.id} canManage={canManageProducts} products={products.map((p) => ({ id: p.id, name: p.name }))} /></TabsContent>}
          {canProcessOrders && <TabsContent value="returns"><ReturnsPanel businessId={business.id} side="wholesaler" canProcess={canUpdateStatus} canManage={canManageProducts} /></TabsContent>}
          {canProcessOrders && <TabsContent value="customers"><CustomersView wholesalerId={business.id} /></TabsContent>}
          {canRecordCreditPayment && (
            <TabsContent value="credit" className="space-y-6">
              {canManageProducts && <CreditTermsCard wholesalerId={business.id} />}
              <CreditPaymentsPanel
                wholesalerId={business.id}
                canManage={canManageProducts}
                canDispute={canDisputeCreditInvoice}
              />
            </TabsContent>
          )}
          {canRecordCreditPayment && (
            <TabsContent value="billing">
              <BillingPanel businessId={business.id} />
            </TabsContent>
          )}
          {canRecordCreditPayment && (
            <TabsContent value="online-payments">
              <OnlinePaymentsPanel wholesalerId={business.id} />
            </TabsContent>
          )}
          {canManageProducts && <TabsContent value="discounts"><div className="space-y-6"><OrderTermsCard wholesalerId={business.id} /><ProductDiscountsCard wholesalerId={business.id} products={products.map((p) => ({ id: p.id, name: p.name }))} /><CustomerDiscounts wholesalerId={business.id} /></div></TabsContent>}
        </Tabs>
      </main>
    </div>
  );
}

function OrdersInbox({
  orders,
  updateStatus,
  cancelOrder,
  canUpdateStatus,
  canDecideDeliveries,
  canConfirmPayment,
  confirmPaymentReceived,
  confirmingPaymentOrderId,
  sendReceiptEmail,
  sendingReceiptOrderId,
  wholesaler,
  onOrderChanged,
}: {
  onOrderChanged: () => void;
  canDecideDeliveries: boolean;
  orders: OrderRow[];
  updateStatus: (id: string, status: OrderStatus) => void;
  cancelOrder: (id: string, reason: string) => Promise<void>;
  canUpdateStatus: boolean;
  canConfirmPayment: boolean;
  confirmPaymentReceived: (id: string) => Promise<void>;
  confirmingPaymentOrderId: string | null;
  sendReceiptEmail: (id: string) => Promise<void>;
  sendingReceiptOrderId: string | null;
  wholesaler: PartyDetails;
}) {
  // A notification can link straight to an order (?order=<id>): open it once the list has loaded.
  const [openOrderId, setOpenOrderId] = useState<string | null>(null);
  const linkedOrder = useRef<string | null>(
    typeof window !== "undefined" ? linkedOrderId(window.location.search) : null,
  );
  useEffect(() => {
    const id = linkedOrder.current;
    if (!id || !orders.some((order) => order.id === id)) return;
    linkedOrder.current = null;
    setOpenOrderId(id);
    window.setTimeout(
      () => document.getElementById(`order-${id}`)?.scrollIntoView({ block: "start", behavior: "smooth" }),
      200,
    );
  }, [orders]);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | OrderStatus>("all");
  const [sort, setSort] = useState<"oldest" | "newest" | "highest" | "lowest" | "pharmacy">("newest");
  const [page, setPage] = useState(1);
  const [selectedOrderIds, setSelectedOrderIds] = useState<string[]>([]);
  const [bulkPrint, setBulkPrint] = useState(false);
  const [bulkIssuer, setBulkIssuer] = useState<DocumentBusiness | null>(null);
  const pageSize = 20;
  const nextStatus: Record<OrderStatus, OrderStatus | null> = {
    pending: "accepted",
    accepted: "picking",
    picking: "packed",
    packed: "ready_for_dispatch",
    ready_for_dispatch: "dispatched",
    dispatched: "delivered",
    delivered: null,
    cancelled: null,
  };
  const nextLabel: Record<OrderStatus, string> = {
    pending: "Accept order",
    accepted: "Start picking",
    picking: "Mark packed",
    packed: "Ready for dispatch",
    ready_for_dispatch: "Mark dispatched",
    dispatched: "Mark delivered",
    delivered: "Completed",
    cancelled: "Cancelled",
  };

  const counts = useMemo(() => ({
    all: orders.length,
    pending: orders.filter((o) => o.status === "pending").length,
    accepted: orders.filter((o) => o.status === "accepted").length,
    picking: orders.filter((o) => o.status === "picking").length,
    packed: orders.filter((o) => o.status === "packed").length,
    ready_for_dispatch: orders.filter((o) => o.status === "ready_for_dispatch").length,
    dispatched: orders.filter((o) => o.status === "dispatched").length,
    delivered: orders.filter((o) => o.status === "delivered").length,
    cancelled: orders.filter((o) => o.status === "cancelled").length,
  }), [orders]);
  const visibleOrders = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return orders
      .filter((o) => statusFilter === "all" || o.status === statusFilter)
      .filter((o) => !normalized || `${o.order_number} ${o.invoice_number ?? ""} ${o.pharmacy?.name ?? ""} ${o.pharmacy?.city ?? ""} ${o.order_items.map((i) => i.product_name).join(" ")}`.toLowerCase().includes(normalized))
      .sort((a, b) => {
        if (sort === "highest") return shownTotal(b) - shownTotal(a);
        if (sort === "lowest") return shownTotal(a) - shownTotal(b);
        if (sort === "pharmacy") return (a.pharmacy?.name ?? "").localeCompare(b.pharmacy?.name ?? "");
        const result = new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
        return sort === "newest" ? -result : result;
      });
  }, [orders, query, sort, statusFilter]);
  const pageCount = Math.max(1, Math.ceil(visibleOrders.length / pageSize));
  const pagedOrders = visibleOrders.slice((page - 1) * pageSize, page * pageSize);
  const selectedOrders = orders.filter((order) => selectedOrderIds.includes(order.id));

  useEffect(() => {
    if (page > pageCount) setPage(pageCount);
  }, [page, pageCount]);

  useEffect(() => {
    if (!bulkPrint) return;
    const cleanup = () => setBulkPrint(false);
    window.addEventListener("afterprint", cleanup, { once: true });
    let active = true;
    // Print only once the supplier logo on every sheet has loaded.
    void Promise.all(
      Array.from(document.querySelectorAll<HTMLImageElement>(".print-documents img")).map((img) =>
        img.decode(),
      ),
    ).then(
      () => {
        if (active) window.print();
      },
      () => {
        if (!active) return;
        toast.error("Document logo could not be loaded. Retry printing.");
        setBulkPrint(false);
      },
    );
    return () => {
      active = false;
      window.removeEventListener("afterprint", cleanup);
    };
  }, [bulkPrint]);

  if (orders.length === 0) {
    return <Card className="p-12 text-center text-muted-foreground">No orders yet.</Card>;
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 rounded-xl border border-border bg-card p-3 sm:flex-row sm:items-center">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input aria-label="Search incoming orders" value={query} onChange={(e) => { setQuery(e.target.value); setPage(1); }} placeholder="Search order, pharmacy or product" className="pl-9" />
        </div>
        <Select value={sort} onValueChange={(value) => { setSort(value as typeof sort); setPage(1); }}>
          <SelectTrigger className="w-full sm:w-44"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="oldest">Oldest first</SelectItem>
            <SelectItem value="newest">Newest first</SelectItem>
            <SelectItem value="highest">Highest value</SelectItem>
            <SelectItem value="lowest">Lowest value</SelectItem>
            <SelectItem value="pharmacy">Pharmacy A–Z</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <div className="flex flex-wrap items-center gap-2 overflow-x-auto pb-1" role="tablist" aria-label="Order status">
        {(["all", "pending", "accepted", "picking", "packed", "ready_for_dispatch", "dispatched", "delivered", "cancelled"] as const).map((status) => (
          <Button key={status} type="button" size="sm" variant={statusFilter === status ? "secondary" : "ghost"} onClick={() => { setStatusFilter(status); setPage(1); }}>
            {status === "all" ? "All" : status.split("_").map((w) => w[0].toUpperCase() + w.slice(1)).join(" ")} ({counts[status]})
          </Button>
        ))}
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={selectedOrders.length === 0}
          onClick={async () => {
            try {
              if (!wholesaler.id) throw new Error("Supplier identity unavailable.");
              setBulkIssuer(await loadDocumentIdentity(wholesaler.id));
              setBulkPrint(true);
            } catch {
              toast.error("Supplier identity could not be loaded. Retry printing.");
            }
          }}
        >
          Print selected pick sheets ({selectedOrders.length})
        </Button>
      </div>
      {pagedOrders.length === 0 ? <Card className="p-10 text-center text-muted-foreground">No orders match your filters.</Card> : null}
      {pagedOrders.map((o) => {
        const next = nextStatus[o.status];
        const open = openOrderId === o.id;
        const totalUnits = o.order_items.reduce((sum, item) => sum + (item.supplied_quantity ?? item.quantity), 0);
        return (
          <Card key={o.id} id={`order-${o.id}`} className={`p-4 ${open ? "ring-2 ring-primary/20" : ""}`}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="checkbox"
                    aria-label={`Select ${o.order_number}`}
                    checked={selectedOrderIds.includes(o.id)}
                    onChange={(event) => {
                      setSelectedOrderIds((current) =>
                        event.target.checked
                          ? [...current, o.id]
                          : current.filter((id) => id !== o.id),
                      );
                    }}
                    className="h-4 w-4"
                  />
                  <span className="font-display text-lg font-bold">{o.order_number}</span>
                  {o.invoice_number && (
                    <span className="text-sm text-muted-foreground" data-testid="invoice-number">
                      Invoice {o.invoice_number}
                    </span>
                  )}
                  <StatusBadge status={o.status} />
                  <PaymentBadge method={o.payment_method} status={o.payment_status} cancelled={o.status === "cancelled"} />
                </div>
                <div className="mt-1 text-xs text-muted-foreground">
                  Payment: {settlementSummary(effectiveSettlementMethod(o), o.payment_status)}
                </div>
                <div className="mt-1 text-sm">
                  <span className="text-muted-foreground">From</span>{" "}
                  <span className="font-medium">{o.pharmacy?.name ?? "—"}</span>
                  <span className="text-muted-foreground">
                    {" "}
                    · {o.pharmacy?.city ?? ""} · {timeAgo(o.created_at)}
                  </span>
                </div>
                <OrderRevisionNote info={o.revision} />
              </div>
              <div className="text-right">
                <div className="font-display text-xl font-bold">{formatGHS(shownTotal(o))}</div>
                {o.effective_total_ghs != null && <div className="text-xs text-muted-foreground">placed as {formatGHS(o.total_ghs)}</div>}
                {o.has_open_amendment && <div className="text-xs font-medium text-amber-600">A change awaiting the pharmacy</div>}
                {backorderBadge(o.backorder_state) && <div className="text-xs font-medium text-primary">{backorderBadge(o.backorder_state)}</div>}
                <div className="text-xs text-muted-foreground">{o.order_items.length} line(s) · {totalUnits} unit(s)</div>
              </div>
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
              {canUpdateStatus && next && isAwaitingOnlinePayment(o) && <span className="text-xs text-muted-foreground" data-testid="awaiting-online-payment">Waiting for the pharmacy&apos;s online payment</span>}
              {canUpdateStatus && next && !isAwaitingOnlinePayment(o) && <Button variant="hero" size="sm" disabled={Boolean(o.has_open_amendment) && (next === "dispatched" || next === "delivered")} title={o.has_open_amendment && (next === "dispatched" || next === "delivered") ? "A proposed change is waiting for the pharmacy's decision" : undefined} onClick={() => updateStatus(o.id, next)}>{nextLabel[o.status]}</Button>}
              {o.status === "pending" || o.status === "accepted" || o.status === "picking" || o.status === "packed" || o.status === "ready_for_dispatch" ? <span className="text-xs text-muted-foreground">Print Pick &amp; Pack below after opening</span> : null}
              <Button type="button" variant="outline" size="sm" onClick={() => setOpenOrderId(open ? null : o.id)} aria-expanded={open}>{open ? "Hide Order" : "View Order"}</Button>
            </div>

            {open && <>
            <OrderTimeline o={o} />
            <SupplyChangePanel
              orderId={o.id}
              orderStatus={o.status}
              paymentStatus={o.payment_status}
              side="wholesaler"
              canAct={canUpdateStatus}
              canProposePrices={canDecideDeliveries}
              canCollectCash={canConfirmPayment}
              printable={forDocument({ ...o, wholesaler })}
              onChanged={onOrderChanged}
            />
            <DeliveryCheckPanel orderId={o.id} orderStatus={o.status} side="wholesaler" canAct={canDecideDeliveries} onChanged={onOrderChanged} />
            <OrderActivityTimeline orderId={o.id} />
            <OnlinePaymentPanel orderId={o.id} paymentMethod={o.payment_method} />

            <ReceiptStatusPanel order={o} />

            <DeliveryPanel orderId={o.id} status={o.status} side="wholesaler" canEdit={canUpdateStatus} />

            {canUpdateStatus && o.status !== "pending" && o.status !== "cancelled" && <PickPanel orderId={o.id} status={o.status} canEdit={canUpdateStatus} />}

            <OrderPrintActions
              wholesaler
              order={forDocument({ ...o, wholesaler })}
            />

            <div className="mt-4 divide-y divide-border rounded-xl border border-border">
              {o.order_items.map((it, i) => (
                <div key={i} className="flex items-center justify-between p-3 text-sm">
                  <div>
                    <div className="font-medium">{it.product_name}</div>
                    <div className="text-xs text-muted-foreground">
                      {formatGHS(it.unit_price_ghs)} × {it.supplied_quantity ?? it.quantity}
                      {it.supplied_quantity != null && it.supplied_quantity !== it.quantity ? ` (ordered ${it.quantity})` : ""}
                    </div>
                  </div>
                  <div className="font-medium">
                    {formatGHS(Number(it.unit_price_ghs) * (it.supplied_quantity ?? it.quantity))}
                  </div>
                </div>
              ))}
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
              {canUpdateStatus && (o.status === "pending" || o.status === "accepted") && (
                <CancelOrderDialog
                  orderNumber={o.order_number}
                  onConfirm={(reason) => cancelOrder(o.id, reason)}
                />
              )}
              {canUpdateStatus && next && isAwaitingOnlinePayment(o) && (
                <span className="text-xs text-muted-foreground" data-testid="awaiting-online-payment">
                  Waiting for the pharmacy&apos;s online payment. You can accept this order once it is paid.
                </span>
              )}
              {canUpdateStatus && next && !isAwaitingOnlinePayment(o) && (
                <Button variant="hero" size="sm" onClick={() => updateStatus(o.id, next)}>
                  {nextLabel[o.status]}
                </Button>
              )}
              {canConfirmPayment && o.status === "delivered" && (o.backorder_state?.cash_portions ? !o.backorder_state.main_collected : o.payment_status !== "paid") && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void confirmPaymentReceived(o.id)}
                  disabled={confirmingPaymentOrderId === o.id}
                >
                  {confirmingPaymentOrderId === o.id ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" /> Confirming...
                    </>
                  ) : (
                    o.backorder_state?.cash_portions ? "Confirm payment for the main delivery" : "Confirm payment received"
                  )}
                </Button>
              )}
              {canConfirmPayment && o.status === "delivered" && (o.backorder_state?.cash_portions ? Boolean(o.backorder_state.main_collected) : o.payment_status === "paid") && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void sendReceiptEmail(o.id)}
                  disabled={sendingReceiptOrderId === o.id}
                >
                  {sendingReceiptOrderId === o.id ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" /> Sending...
                    </>
                  ) : o.receipt_sent_at ? (
                    "Resend receipt"
                  ) : (
                    "Send receipt"
                  )}
                </Button>
              )}
            </div>
            </>}
          </Card>
        );
      })}
      <div className="flex items-center justify-between text-sm text-muted-foreground">
        <span>Showing {pagedOrders.length} of {visibleOrders.length} orders</span>
        <div className="flex gap-2"><Button type="button" size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>Previous</Button><Button type="button" size="sm" variant="outline" disabled={page >= pageCount} onClick={() => setPage((value) => value + 1)}>Next</Button></div>
      </div>
      {bulkPrint && bulkIssuer && (
        <div className="print-documents">
          {selectedOrders.map((order) => (
            <PrintableOrderDocument
              key={order.id}
              mode="pick-pack"
              order={forDocument({ ...order, wholesaler: bulkIssuer })}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function CustomerDiscounts({ wholesalerId }: { wholesalerId: string }) {
  const [pharmacies, setPharmacies] = useState<{ id: string; name: string }[]>([]);
  const [rows, setRows] = useState<any[]>([]);
  const [pharmacyId, setPharmacyId] = useState("");
  const [type, setType] = useState("percentage");
  const [value, setValue] = useState("");
  const [minimum, setMinimum] = useState("0");
  const [startsAt, setStartsAt] = useState("");
  const [endsAt, setEndsAt] = useState("");
  const [saving, setSaving] = useState(false);

  const load = async () => {
    const [{ data: pharmacyData }, { data: discountData, error }] = await Promise.all([
      supabase.from("businesses").select("id,name").eq("type", "pharmacy").eq("verification_status", "approved").order("name"),
      (supabase as any).rpc("list_wholesaler_customer_discounts", { p_wholesaler_id: wholesalerId }),
    ]);
    if (error) toast.error(error.message);
    setPharmacies((pharmacyData as { id: string; name: string }[]) ?? []);
    setRows(Array.isArray(discountData) ? discountData : []);
  };
  useEffect(() => { void load(); }, [wholesalerId]);

  const save = async () => {
    if (!pharmacyId || !value || Number(value) <= 0) { toast.error("Choose a pharmacy and enter a valid discount."); return; }
    setSaving(true);
    const { error } = await (supabase as any).rpc("upsert_customer_discount", {
      p_wholesaler_id: wholesalerId, p_pharmacy_id: pharmacyId, p_discount_type: type,
      p_discount_percent: type === "percentage" ? Number(value) : null,
      p_discount_amount: type === "fixed" ? Number(value) : null,
      p_minimum_order_value: Number(minimum) || 0,
      p_starts_at: startsAt ? new Date(`${startsAt}T00:00:00`).toISOString() : new Date().toISOString(),
      p_ends_at: endsAt ? new Date(`${endsAt}T23:59:59`).toISOString() : null,
    });
    setSaving(false);
    if (error) toast.error(error.message); else { toast.success("Customer discount saved."); setValue(""); void load(); }
  };

  const deactivate = async (id: string) => {
    const { error } = await (supabase as any).rpc("deactivate_customer_discount", { p_discount_id: id });
    if (error) toast.error(error.message); else { toast.success("Discount deactivated."); void load(); }
  };

  return <div className="space-y-6">
    <Card className="p-5"><div className="flex items-center gap-2"><Percent className="h-5 w-5 text-primary" /><h2 className="font-display text-xl font-bold">Customer discounts</h2></div>
      <p className="mt-1 text-sm text-muted-foreground">Set a private percentage or fixed discount for an approved pharmacy. Discounts are applied securely at checkout.</p>
      <div className="mt-4 grid gap-3 md:grid-cols-7">
        <Select value={pharmacyId} onValueChange={setPharmacyId}><SelectTrigger><SelectValue placeholder="Pharmacy" /></SelectTrigger><SelectContent>{pharmacies.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}</SelectContent></Select>
        <Select value={type} onValueChange={setType}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="percentage">Percentage</SelectItem><SelectItem value="fixed">Fixed GHS</SelectItem></SelectContent></Select>
        <Input type="number" min="0.01" step="0.01" value={value} onChange={(e) => setValue(e.target.value)} placeholder={type === "percentage" ? "Discount %" : "Discount GHS"} />
        <Input type="number" min="0" step="0.01" value={minimum} onChange={(e) => setMinimum(e.target.value)} placeholder="Minimum order GHS" />
        <Input type="date" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} aria-label="Discount start date" />
        <Input type="date" value={endsAt} onChange={(e) => setEndsAt(e.target.value)} aria-label="Discount expiry date" />
        <Button onClick={() => void save()} disabled={saving}>{saving ? "Saving..." : "Save discount"}</Button>
      </div>
    </Card>
    <Card className="overflow-hidden"><div className="border-b p-4 font-semibold">Active and previous discounts</div><div className="divide-y">{rows.length === 0 ? <p className="p-4 text-sm text-muted-foreground">No discounts configured.</p> : rows.map((row) => <div key={row.id} className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm"><div><div className="font-medium">{pharmacies.find((p) => p.id === row.pharmacy_id)?.name ?? row.pharmacy_id}</div><div className="text-muted-foreground">{row.discount_type === "percentage" ? `${row.discount_percent}%` : `GHS ${row.discount_amount}`} · minimum GHS {row.minimum_order_value}</div><div className="text-xs text-muted-foreground">{new Date(row.starts_at).toLocaleDateString()} – {row.ends_at ? new Date(row.ends_at).toLocaleDateString() : "No expiry"}</div></div>{row.active && <Button size="sm" variant="outline" onClick={() => void deactivate(row.id)}>Deactivate</Button>}</div>)}</div></Card>
  </div>;
}

function ReceiptStatusPanel({ order }: { order: OrderRow }) {
  let title = "Receipt locked";
  let body = "Deliver the order first, then confirm payment when the money has been received.";

  if (order.status === "delivered" && order.payment_status !== "paid") {
    title = "Awaiting payment confirmation";
    body =
      "Once you receive the money, confirm payment to email the pharmacy receipt automatically.";
  } else if (order.payment_status === "paid" && order.receipt_sent_at) {
    title = "Receipt emailed";
    body = `The receipt was emailed ${timeAgo(order.receipt_sent_at)}${order.receipt_sent_to ? ` to ${order.receipt_sent_to}` : ""}.`;
  } else if (order.payment_status === "paid") {
    title = "Payment confirmed";
    body = "Payment is confirmed. Send the receipt email now if the pharmacy still needs it.";
  }

  return (
    <div className="mt-4 rounded-xl border border-border bg-muted/40 p-3 text-sm">
      <div className="font-medium">{title}</div>
      <div className="mt-1 text-muted-foreground">{body}</div>
    </div>
  );
}

function CancelOrderDialog({
  orderNumber,
  onConfirm,
}: {
  orderNumber: string;
  onConfirm: (reason: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const submit = async () => {
    const trimmed = reason.trim();
    if (trimmed.length < 5) {
      toast.error("Please provide a brief reason (min 5 characters)");
      return;
    }
    setSubmitting(true);
    await onConfirm(trimmed);
    setSubmitting(false);
    setOpen(false);
    setReason("");
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          Decline
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Decline order {orderNumber}</DialogTitle>
          <DialogDescription>
            The buyer will see this reason. Be clear so they can re-order if appropriate.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="cancel-reason">Reason for declining</Label>
          <Textarea
            id="cancel-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Out of stock, item discontinued, delivery area not served…"
            rows={4}
            maxLength={500}
          />
          <div className="text-right text-xs text-muted-foreground">{reason.length}/500</div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setOpen(false)}>
            Keep order
          </Button>
          <Button type="button" variant="destructive" onClick={submit} disabled={submitting}>
            {submitting && <Loader2 className="h-4 w-4 animate-spin" />} Decline order
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ProductsManager({
  products,
  businessId,
  reload,
  canManageProducts,
}: {
  products: Product[];
  businessId: string;
  reload: () => Promise<void>;
  canManageProducts: boolean;
}) {
  const [query, setQuery] = useState("");
  const list = products.filter((p) => !query || p.name.toLowerCase().includes(query.toLowerCase()));

  return (
    <div>
      <Card className="p-4 mb-6 shadow-soft">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              placeholder="Search your products…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="pl-9"
            />
          </div>
          {canManageProducts ? (
            <div className="flex flex-wrap gap-2">
              <BulkUploadDialog businessId={businessId} reload={reload} />
              <ExportProductsButton businessId={businessId} />
              <AddProductDialog businessId={businessId} reload={reload} />
            </div>
          ) : (
            <div className="text-sm text-muted-foreground">
              View-only access. Ask the business owner for manager access to edit products.
            </div>
          )}
        </div>
      </Card>

      {list.length === 0 ? (
        <Card className="p-12 text-center text-muted-foreground">
          {products.length === 0
            ? "Add your first product to start receiving orders."
            : "No products match."}
        </Card>
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-surface-muted text-left text-xs uppercase tracking-wider text-muted-foreground">
                <tr>
                  <th className="px-4 py-3 font-medium">Product</th>
                  <th className="px-4 py-3 font-medium">Category</th>
                  <th className="px-4 py-3 font-medium">Pack</th>
                  <th className="px-4 py-3 font-medium text-right">Price</th>
                  <th className="px-4 py-3 font-medium text-right">Stock</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  {canManageProducts && <th className="px-4 py-3 font-medium">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {list.map((p) => (
                  <tr key={p.id} className="hover:bg-muted/40">
                    <td className="px-4 py-3">
                      <div className="font-medium">{p.name}</div>
                      <div className="text-xs text-muted-foreground">{p.brand ?? "—"}</div>
                    </td>
                    <td className="px-4 py-3 text-muted-foreground">{p.category ?? "—"}</td>
                    <td className="px-4 py-3 text-muted-foreground">{p.pack_size ?? "—"}</td>
                    <td className="px-4 py-3 text-right font-medium">{formatGHS(p.price_ghs)}</td>
                    <td className="px-4 py-3 text-right">
                      {p.stock}
                      {expiredNote(p.stock, p.expired_stock) && (
                        <div
                          className="text-xs font-normal text-destructive"
                          data-testid="expired-note"
                        >
                          {expiredNote(p.stock, p.expired_stock)}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {p.stock < 100 ? (
                        <Badge
                          variant="secondary"
                          className="bg-warning/15 text-warning-foreground border border-warning/30"
                        >
                          Low stock
                        </Badge>
                      ) : (
                        <Badge
                          variant="secondary"
                          className="bg-success/15 text-success border border-success/25"
                        >
                          Active
                        </Badge>
                      )}
                    </td>
                    {canManageProducts && (
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          <EditProductDialog product={p} reload={reload} />
                          <DeleteProductDialog product={p} reload={reload} />
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}

function AddProductDialog({
  businessId,
  reload,
}: {
  businessId: string;
  reload: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    name: "",
    brand: "",
    category: "Antibiotics",
    form: "Tablet",
    pack_size: "",
    price_ghs: "",
    stock: "",
  });

  const update = (k: keyof typeof form, v: string) => setForm((s) => ({ ...s, [k]: v }));

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim() || !form.price_ghs) {
      toast.error("Name and price are required");
      return;
    }
    setSaving(true);
    const { error } = await supabase.from("products").insert({
      wholesaler_id: businessId,
      name: form.name.trim(),
      brand: form.brand.trim() || null,
      category: form.category,
      form: form.form,
      pack_size: form.pack_size.trim() || null,
      price_ghs: Number(form.price_ghs),
      stock: Number(form.stock || 0),
    });
    setSaving(false);
    if (error) {
      toast.error(error.message);
      return;
    }
    toast.success("Product added");
    setForm({
      name: "",
      brand: "",
      category: "Antibiotics",
      form: "Tablet",
      pack_size: "",
      price_ghs: "",
      stock: "",
    });
    setOpen(false);
    void reload();
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="hero">
          <Plus className="h-4 w-4" /> Add product
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add a product</DialogTitle>
        </DialogHeader>
        <form onSubmit={onSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="p-name">Name *</Label>
            <Input
              id="p-name"
              value={form.name}
              onChange={(e) => update("name", e.target.value)}
              placeholder="e.g. Amoxicillin 500mg"
              required
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="p-brand">Brand</Label>
              <Input
                id="p-brand"
                value={form.brand}
                onChange={(e) => update("brand", e.target.value)}
                placeholder="GSK"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="p-cat">Category</Label>
              <Select value={form.category} onValueChange={(v) => update("category", v)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PRODUCT_CATEGORIES.map((c) => (
                    <SelectItem key={c} value={c}>
                      {c}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="p-form">Form</Label>
              <Select value={form.form} onValueChange={(v) => update("form", v)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {["Tablet", "Capsule", "Syrup", "Injection", "Cream", "Drops", "Sachet"].map(
                    (f) => (
                      <SelectItem key={f} value={f}>
                        {f}
                      </SelectItem>
                    ),
                  )}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="p-pack">Pack size</Label>
              <Input
                id="p-pack"
                value={form.pack_size}
                onChange={(e) => update("pack_size", e.target.value)}
                placeholder="100s"
              />
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="space-y-2">
              <Label htmlFor="p-price">Price (GH₵) *</Label>
              <Input
                id="p-price"
                type="number"
                step="0.01"
                min="0"
                value={form.price_ghs}
                onChange={(e) => update("price_ghs", e.target.value)}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="p-stock">Stock</Label>
              <Input
                id="p-stock"
                type="number"
                min="0"
                value={form.stock}
                onChange={(e) => update("stock", e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="hero" disabled={saving}>
              {saving && <Loader2 className="h-4 w-4 animate-spin" />} Add product
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function EditProductDialog({ product, reload }: { product: Product; reload: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    name: product.name,
    brand: product.brand ?? "",
    category: product.category ?? "Antibiotics",
    form: product.form ?? "Tablet",
    pack_size: product.pack_size ?? "",
    price_ghs: product.price_ghs.toString(),
    stock: product.stock.toString(),
    warehouse: product.warehouse ?? "",
    zone: product.zone ?? "",
    rack: product.rack ?? "",
    shelf: product.shelf ?? "",
    bin: product.bin ?? "",
  });

  const update = (k: keyof typeof form, v: string) => setForm((s) => ({ ...s, [k]: v }));

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim() || !form.price_ghs) {
      toast.error("Name and price are required");
      return;
    }
    setSaving(true);
    const { error } = await supabase
      .from("products")
      .update({
        name: form.name.trim(),
        brand: form.brand.trim() || null,
        category: form.category,
        form: form.form,
        pack_size: form.pack_size.trim() || null,
        price_ghs: Number(form.price_ghs),
        stock: Number(form.stock || 0),
        warehouse: form.warehouse.trim() || null,
        zone: form.zone.trim() || null,
        rack: form.rack.trim() || null,
        shelf: form.shelf.trim() || null,
        bin: form.bin.trim() || null,
      })
      .eq("id", product.id);
    setSaving(false);
    if (error) {
      toast.error(error.message);
      return;
    }
    toast.success("Product updated");
    setOpen(false);
    void reload();
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm">
          <Edit className="h-4 w-4" />
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Edit product</DialogTitle>
        </DialogHeader>
        <form onSubmit={onSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="e-name">Name *</Label>
            <Input
              id="e-name"
              value={form.name}
              onChange={(e) => update("name", e.target.value)}
              placeholder="e.g. Amoxicillin 500mg"
              required
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="e-brand">Brand</Label>
              <Input
                id="e-brand"
                value={form.brand}
                onChange={(e) => update("brand", e.target.value)}
                placeholder="GSK"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="e-cat">Category</Label>
              <Select value={form.category} onValueChange={(v) => update("category", v)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PRODUCT_CATEGORIES.map((c) => (
                    <SelectItem key={c} value={c}>
                      {c}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="e-form">Form</Label>
              <Select value={form.form} onValueChange={(v) => update("form", v)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {["Tablet", "Capsule", "Syrup", "Injection", "Cream", "Drops", "Sachet"].map(
                    (f) => (
                      <SelectItem key={f} value={f}>
                        {f}
                      </SelectItem>
                    ),
                  )}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label htmlFor="e-pack">Pack size</Label>
              <Input
                id="e-pack"
                value={form.pack_size}
                onChange={(e) => update("pack_size", e.target.value)}
                placeholder="100s"
              />
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="space-y-2">
              <Label htmlFor="e-price">Price (GH₵) *</Label>
              <Input
                id="e-price"
                type="number"
                step="0.01"
                min="0"
                value={form.price_ghs}
                onChange={(e) => update("price_ghs", e.target.value)}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="e-stock">Stock</Label>
              <Input
                id="e-stock"
                type="number"
                min="0"
                value={form.stock}
                onChange={(e) => update("stock", e.target.value)}
              />
            </div>
          </div>
          <div className="space-y-2">
            <Label>Warehouse location (optional)</Label>
            <div className="grid gap-2 sm:grid-cols-5">
              {(["warehouse", "zone", "rack", "shelf", "bin"] as const).map((key) => (
                <Input key={key} aria-label={key} placeholder={key} value={form[key]} onChange={(e) => update(key, e.target.value)} />
              ))}
            </div>
            <p className="text-xs text-muted-foreground">Pick sheets display zone-rack-shelf-bin, for example A-03-02-B.</p>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="hero" disabled={saving}>
              {saving && <Loader2 className="h-4 w-4 animate-spin" />} Save changes
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function DeleteProductDialog({
  product,
  reload,
}: {
  product: Product;
  reload: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const onDelete = async () => {
    setDeleting(true);
    const { error } = await supabase.from("products").delete().eq("id", product.id);
    setDeleting(false);
    if (error) {
      toast.error(error.message);
      return;
    }
    toast.success("Product deleted");
    setOpen(false);
    void reload();
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm">
          <Trash2 className="h-4 w-4 text-destructive" />
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Delete product</DialogTitle>
          <DialogDescription>
            Are you sure you want to delete <strong>{product.name}</strong>? This action cannot be
            undone.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button type="button" variant="destructive" onClick={onDelete} disabled={deleting}>
            {deleting && <Loader2 className="h-4 w-4 animate-spin" />} Delete
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type ImportPreview = {
  token: string;
  rows: {
    row: number;
    name: string;
    kind: "new" | "existing";
    price_before: number | null;
    price_after: number;
    stock_before: number | null;
    stock_after: number;
  }[];
  issues: { row: number; message: string }[];
  inserted_count?: number;
  updated_count?: number;
};

function BulkUploadDialog({
  businessId,
  reload,
}: {
  businessId: string;
  reload: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [pasteText, setPasteText] = useState("");
  const [sourceMode, setSourceMode] = useState<"file" | "paste">("file");

  const [mode, setMode] = useState<"replace" | "add" | "details">("replace");
  const [parsed, setParsed] = useState<ProductImportResult | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [requestId, setRequestId] = useState<string | null>(null);
  const invalidatePreview = () => {
    setPreview(null);
    setParsed(null);
    setRequestId(null);
  };

  const downloadTemplate = () => {
    const csvContent = `name,brand,category,form,pack_size,price_ghs,stock
Paracetamol 500mg,GSK,Analgesics & Pain Relief,Tablet,1000s,42.00,500
Amoxicillin 500mg,Aurobindo,Antibiotics,Capsule,100s,28.50,240
Ibuprofen 400mg,Reckitt,Analgesics & Pain Relief,Tablet,100s,24.50,470`;

    const blob = new Blob([csvContent], { type: "text/csv" });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "product-upload-template.csv";
    a.click();
    window.URL.revokeObjectURL(url);
  };

  const resetForm = () => {
    invalidatePreview();
    setMode("replace");
    setFile(null);
    setPasteText("");
    setSourceMode("file");
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (uploading) return;
    setOpen(nextOpen);
    if (!nextOpen && !uploading) {
      resetForm();
    }
  };

  const onUpload = async () => {
    if (sourceMode === "file" && !file) {
      toast.error("Select a file to import.");
      return;
    }

    if (sourceMode === "paste" && !pasteText.trim()) {
      toast.error("Paste a product table before importing.");
      return;
    }

    setUploading(true);
    try {
      const result =
        sourceMode === "file" && file
          ? await parseProductImportFile(file)
          : parseProductImportText(pasteText);

      setParsed(result);
      setRequestId(crypto.randomUUID());
      if (result.products.length === 0) {
        setPreview({ token: "", rows: [], issues: [] });
        return;
      }
      const { data, error } = await supabase.rpc("preview_wholesaler_import", {
        _business_id: businessId,
        _products: result.products,
        _mode: mode,
      });
      if (error) throw error;
      setPreview(data as unknown as ImportPreview);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to import products.");
    } finally {
      setUploading(false);
    }
  };

  const confirmImport = async () => {
    if (!preview || !parsed || !requestId || uploading) return;
    setUploading(true);
    try {
      const { data, error } = await supabase.rpc("preview_wholesaler_import", {
        _business_id: businessId,
        _products: parsed.products,
        _mode: mode,
        _confirm_token: preview.token,
        _request_id: requestId,
      });
      if (error) throw error;
      const result = data as unknown as ImportPreview;
      toast.success(
        `Imported: ${result.inserted_count ?? 0} new, ${result.updated_count ?? 0} updated.`,
      );
      setOpen(false);
      resetForm();
      void reload();
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : ((error as { message?: string }).message ??
              "Import failed. You can retry confirmation safely."),
      );
    } finally {
      setUploading(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button variant="outline">
          <Upload className="h-4 w-4" /> Bulk upload
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Bulk upload products</DialogTitle>
          <DialogDescription>
            Import products from CSV, Excel, PDF, or a pasted table. Manual product entry is also
            available from the inventory screen.
          </DialogDescription>
        </DialogHeader>
        <fieldset disabled={uploading} className="space-y-4 disabled:opacity-70">
          <div className="space-y-2">
            <Label>Stock import mode</Label>
            <Select
              value={mode}
              disabled={uploading}
              onValueChange={(value) => {
                setMode(value as typeof mode);
                invalidatePreview();
              }}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="replace">Replace stock</SelectItem>
                <SelectItem value="add">Add to stock</SelectItem>
                <SelectItem value="details">Update product details only</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              {mode === "replace"
                ? "Entered quantities replace available stock. Blank quantities preserve existing stock; new products start at zero."
                : mode === "add"
                  ? "Entered quantities are added to available stock. Blank quantities leave stock unchanged."
                  : "Prices and product details are updated. Existing stock is preserved; new products start at zero regardless of the supplied quantity."}{" "}
              Existing inactive products remain inactive. Maximum 5,000 products per import.
            </p>
          </div>
          <div className="rounded-xl border border-border bg-muted/30 p-4">
            <h4 className="mb-2 text-sm font-medium">Step 1: Download template</h4>
            <p className="mb-3 text-xs text-muted-foreground">
              Start from our template if you want the safest format for CSV, Excel, and pasted
              tables.
            </p>
            <Button variant="outline" size="sm" onClick={downloadTemplate}>
              <Download className="h-4 w-4" /> Download template
            </Button>
          </div>

          <div className="rounded-xl border border-border bg-muted/30 p-4">
            <h4 className="mb-2 text-sm font-medium">Step 2: Choose an import method</h4>
            <div className="space-y-2 text-xs text-muted-foreground">
              <p>Best results come from CSV or Excel using the template headers.</p>
              <p>
                PDF import works for selectable text tables with clear headers such as{" "}
                <span className="font-medium">name</span> and{" "}
                <span className="font-medium">price_ghs</span>.
              </p>
              <p>Other supported options: paste a table from Excel, Google Sheets, or WhatsApp.</p>
            </div>
          </div>

          <div className="rounded-xl border border-border bg-muted/30 p-4">
            <h4 className="mb-3 text-sm font-medium">Step 3: Import products</h4>
            <Tabs
              value={sourceMode}
              onValueChange={(value) => {
                setSourceMode(value as "file" | "paste");
                invalidatePreview();
              }}
            >
              <TabsList className="mb-4 grid w-full grid-cols-2">
                <TabsTrigger value="file">Upload file</TabsTrigger>
                <TabsTrigger value="paste">Paste table</TabsTrigger>
              </TabsList>
              <TabsContent value="file" className="space-y-3">
                <Input
                  type="file"
                  accept=".csv,.tsv,.txt,.xlsx,.xls,.pdf"
                  onChange={(e) => {
                    setFile(e.target.files?.[0] || null);
                    invalidatePreview();
                  }}
                />
                <p className="text-xs text-muted-foreground">
                  Accepted: CSV, TSV, TXT, XLSX, XLS, PDF
                </p>
                {file && (
                  <p className="text-xs text-muted-foreground">
                    Selected: {file.name} ({(file.size / 1024).toFixed(1)} KB)
                  </p>
                )}
              </TabsContent>
              <TabsContent value="paste" className="space-y-3">
                <Textarea
                  rows={8}
                  value={pasteText}
                  onChange={(e) => {
                    setPasteText(e.target.value);
                    invalidatePreview();
                  }}
                  placeholder={`name,brand,category,form,pack_size,price_ghs,stock
Paracetamol 500mg,GSK,Analgesics & Pain Relief,Tablet,1000s,42.00,500`}
                />
                <p className="text-xs text-muted-foreground">
                  Paste rows copied from Excel, Google Sheets, or any table with headers.
                </p>
              </TabsContent>
            </Tabs>
          </div>
        </fieldset>
        {preview && parsed && (
          <section className="space-y-3" aria-label="Import preview">
            <h3 className="font-semibold">Import preview</h3>
            <p className="text-sm">
              {preview.rows.filter((row) => row.kind === "new").length} new products;{" "}
              {preview.rows.filter((row) => row.kind === "existing").length} existing products;{" "}
              {
                preview.rows.filter(
                  (row) => row.kind === "existing" && row.price_before !== row.price_after,
                ).length
              }{" "}
              price changes;{" "}
              {preview.rows.filter((row) => (row.stock_before ?? 0) !== row.stock_after).length}{" "}
              stock changes.
            </p>
            {parsed.invalidRows.length > 0 && (
              <p role="alert" className="text-sm text-destructive">
                Invalid rows: {parsed.invalidRows.join(", ")}. Each row needs a name, positive price
                and a blank or non-negative whole stock quantity.
              </p>
            )}
            {preview.issues.map((issue, index) => (
              <p role="alert" className="text-sm text-destructive" key={index}>
                Row {issue.row}: {issue.message}
              </p>
            ))}
            {parsed.warnings.map((warning) => (
              <p className="text-sm text-amber-700" key={warning}>
                {warning}
              </p>
            ))}
            {preview.rows.length === 0 && (
              <p>No valid products detected. Check the template headers and values.</p>
            )}
            <div className="max-h-64 overflow-auto rounded border">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr>
                    <th className="p-2">Row / product</th>
                    <th className="p-2">Match</th>
                    <th className="p-2">Price (GHS)</th>
                    <th className="p-2">Available stock</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.rows.map((row) => (
                    <tr key={row.row} className="border-t">
                      <td className="p-2">
                        {row.row}. {row.name}
                      </td>
                      <td className="p-2">{row.kind}</td>
                      <td className="p-2">
                        {row.price_before === null ? "New" : formatGHS(row.price_before)} to{" "}
                        {formatGHS(row.price_after)}
                      </td>
                      <td className="p-2">
                        {row.stock_before ?? "New"} to {row.stock_after}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-muted-foreground">
              Nothing has been saved. Fix invalid or duplicate rows before confirming. If inventory
              changes, refresh the preview.
            </p>
          </section>
        )}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={uploading}
            onClick={() => handleOpenChange(false)}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="hero"
            onClick={() => {
              invalidatePreview();
              void onUpload();
            }}
            disabled={uploading || (sourceMode === "file" ? !file : !pasteText.trim())}
          >
            {uploading && <Loader2 className="h-4 w-4 animate-spin" />}{" "}
            {preview ? "Refresh preview" : "Preview import"}
          </Button>
          {preview && (
            <Button
              type="button"
              onClick={confirmImport}
              disabled={
                uploading ||
                !preview.token ||
                preview.rows.length === 0 ||
                preview.issues.length > 0 ||
                !!parsed?.invalidRows.length
              }
            >
              Confirm Import
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function WholesalerRoute() {
  return (
    <WorkspaceGate>
      <WholesalerDashboardContent />
    </WorkspaceGate>
  );
}
