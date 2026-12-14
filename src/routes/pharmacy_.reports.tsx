import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, FileText, ShieldCheck, Wallet } from "lucide-react";
import { WorkspaceGate } from "@/components/WorkspaceGate";
import { DashboardHeader } from "@/components/DashboardShell";
import { PriceHistoryTab } from "@/components/reports/PriceHistoryTab";
import { ProductAnalyticsPanel } from "@/components/reports/ProductAnalyticsPanel";
import { ReportKpis, type ReportKpi } from "@/components/reports/ReportKpis";
import { ReportsHeader } from "@/components/reports/ReportsHeader";
import { ReportTable, type ReportColumn } from "@/components/reports/ReportTable";
import { ReportTrendChart, type TrendPoint } from "@/components/reports/ReportTrendChart";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useKeysetPager, type KeysetCursor } from "@/hooks/use-keyset-pager";
import { useReportRange } from "@/hooks/use-report-range";
import { useSession } from "@/hooks/use-session";
import { supabase } from "@/integrations/supabase/client";
import { loadInvoiceNumbers, withInvoiceNumbers } from "@/lib/invoice-numbers";
import {
  exportReportPayload,
  formatGHSCell,
  formatReportDate,
  formatReportDateTime,
  rangeToRpcArgs,
  type ReportExportPayload,
  type ReportRangeState,
} from "@/lib/reports";
import { purchaseCategoryLabel, type PurchaseCategory } from "@/lib/purchase-category";

export const Route = createFileRoute("/pharmacy_/reports")({
  head: () => ({ meta: [{ title: "Reports - Drugxone" }] }),
  component: () => (
    <WorkspaceGate>
      <PharmacyReportsPage />
    </WorkspaceGate>
  ),
});

type Overview = {
  kpis: {
    total_purchases_ghs: number;
    total_orders: number;
    delivered_orders: number;
    outstanding_orders: number;
    total_discount_ghs: number;
    avg_order_value_ghs: number;
  };
  series: Array<{ bucket: string; orders: number; spend_ghs: number }>;
};

type OrderRow = {
  id: string;
  order_number: string;
  /** The wholesaler's invoice number, added after loading (absent for older orders). */
  invoice_number?: string | null;
  created_at: string;
  wholesaler_id: string;
  wholesaler_name: string;
  item_count: number;
  subtotal_ghs: number;
  discount_amount_ghs: number;
  total_ghs: number;
  status: string;
  payment_status: string;
  payment_method: string;
};

type SupplierRow = {
  wholesaler_id: string;
  wholesaler_name: string;
  orders: number;
  spend_ghs: number;
  avg_order_value_ghs: number;
  discount_ghs: number;
  last_order_at: string | null;
};

type ProductRow = {
  product_id: string;
  product_name: string;
  units_purchased: number;
  orders: number;
  spend_ghs: number;
  suppliers: number;
  avg_unit_price_ghs: number;
  last_purchased_at: string | null;
};

type PurchaseLineRow = {
  id: string;
  created_at: string;
  order_id: string;
  order_number: string;
  procurement_reference: string | null;
  wholesaler_id: string;
  wholesaler_name: string;
  product_name: string;
  quantity: number;
  unit_price_ghs: number;
  line_total_ghs: number;
  purchase_category: PurchaseCategory | null;
  status: string;
  payment_status: string;
  receipt_sent_at: string | null;
};

type PurchaseSummary = {
  total_value_ghs: number;
  nhis_value_ghs: number;
  cash_private_value_ghs: number;
  other_value_ghs: number;
  unclassified_value_ghs: number;
  order_count: number;
  item_quantity: number;
  line_count: number;
};

type ExportRef = React.MutableRefObject<() => ReportExportPayload>;

function PharmacyReportsPage() {
  const { business } = useSession();
  const { draft, setDraft, applied, apply, reset } = useReportRange();
  const [tab, setTab] = useState("overview");
  const exportRef = useRef<() => ReportExportPayload>(() => null);

  if (!business) return null;

  return (
    <div className="min-h-screen bg-background">
      <DashboardHeader subtitle="Reports" showNav={true} />
      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
        <ReportsHeader
          title="Reports"
          subtitle="Analyze performance, transactions and operational activity."
          draft={draft}
          onDraftChange={setDraft}
          onApply={apply}
          onReset={reset}
          onExportCsv={() => exportReportPayload(exportRef.current(), "csv")}
          getExportPayload={() => exportRef.current()}
          onExportXlsx={() => exportReportPayload(exportRef.current(), "xlsx")}
        />

        <Tabs value={tab} onValueChange={setTab} className="mt-6">
          <Button asChild variant="outline" className="mb-4">
            <Link to="/pharmacy/procurement" search={{ view: "history" }}>
              Product purchases across marketplace & external channels
            </Link>
          </Button>
          <TabsList className="mb-4 flex-wrap">
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="orders">Orders &amp; Payments</TabsTrigger>
            <TabsTrigger value="purchases">Purchases (NHIS &amp; Cash)</TabsTrigger>
            <TabsTrigger value="products">Products</TabsTrigger>
            <TabsTrigger value="product-analytics">Product analytics</TabsTrigger>
            <TabsTrigger value="suppliers">Suppliers</TabsTrigger>
            <TabsTrigger value="prices">Price history</TabsTrigger>
          </TabsList>

          <TabsContent value="overview">
            <OverviewTab businessId={business.id} range={applied} exportRef={exportRef} />
          </TabsContent>
          <TabsContent value="orders">
            <OrdersTab businessId={business.id} range={applied} exportRef={exportRef} />
          </TabsContent>
          <TabsContent value="purchases">
            <PurchasesTab businessId={business.id} range={applied} exportRef={exportRef} />
          </TabsContent>
          <TabsContent value="products">
            <ProductsTab businessId={business.id} range={applied} exportRef={exportRef} />
          </TabsContent>
          <TabsContent value="product-analytics">
            <ProductAnalyticsPanel
              mode="buyer"
              businessId={business.id}
              range={applied}
              exportRef={exportRef}
            />
          </TabsContent>
          <TabsContent value="suppliers">
            <SuppliersTab businessId={business.id} range={applied} exportRef={exportRef} />
          </TabsContent>
          <TabsContent value="prices">
            <PriceHistoryTab businessId={business.id} range={applied} exportRef={exportRef} />
          </TabsContent>
        </Tabs>
      </main>
    </div>
  );
}

function OverviewTab({
  businessId,
  range,
  exportRef,
}: {
  businessId: string;
  range: ReportRangeState;
  exportRef: ExportRef;
}) {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    setData(null);
    setError(false);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    void (supabase as any)
      .rpc("pharmacy_report_overview", { p_business_id: businessId, ...rangeToRpcArgs(range) })
      .then(({ data: result, error: rpcError }: { data: Overview; error: unknown }) => {
        if (rpcError) return setError(true);
        setData(result);
      });
  }, [businessId, range.range, range.from, range.to]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    exportRef.current = () => {
      if (!data) return null;
      return {
        filenamePrefix: "pharmacy-overview",
        headers: ["Metric", "Value"],
        rows: [
          ["Total purchases (GHS)", data.kpis.total_purchases_ghs],
          ["Total orders", data.kpis.total_orders],
          ["Delivered orders", data.kpis.delivered_orders],
          ["Outstanding orders", data.kpis.outstanding_orders],
          ["Total discounts (GHS)", data.kpis.total_discount_ghs],
          ["Avg order value (GHS)", data.kpis.avg_order_value_ghs],
        ],
      };
    };
  }, [data, exportRef]);

  const kpis: ReportKpi[] = [
    {
      label: "Total Purchases",
      value: data ? formatGHSCell(data.kpis.total_purchases_ghs) : "—",
      icon: <Wallet className="h-4 w-4 text-primary" />,
    },
    {
      label: "Total Orders",
      value: data ? String(data.kpis.total_orders) : "—",
      icon: <FileText className="h-4 w-4 text-muted-foreground" />,
    },
    { label: "Delivered Orders", value: data ? String(data.kpis.delivered_orders) : "—" },
    { label: "Outstanding Orders", value: data ? String(data.kpis.outstanding_orders) : "—" },
    {
      label: "Total Savings",
      value: data ? formatGHSCell(data.kpis.total_discount_ghs) : "—",
      icon: <ShieldCheck className="h-4 w-4 text-success" />,
    },
    { label: "Avg Order Value", value: data ? formatGHSCell(data.kpis.avg_order_value_ghs) : "—" },
  ];

  const points: TrendPoint[] = (data?.series ?? []).map((p) => ({
    bucket: p.bucket,
    orders: p.orders,
    value: Number(p.spend_ghs),
  }));

  if (error) {
    return (
      <p role="alert" className="text-sm text-muted-foreground">
        We couldn&apos;t load this report.
      </p>
    );
  }

  return (
    <div className="space-y-6">
      <ReportKpis items={kpis} loading={!data} />
      <ReportTrendChart
        title="Purchases over time"
        valueLabel="Spend"
        points={points}
        loading={!data}
      />
    </div>
  );
}

function OrdersTab({
  businessId,
  range,
  exportRef,
}: {
  businessId: string;
  range: ReportRangeState;
  exportRef: ExportRef;
}) {
  const [status, setStatus] = useState("");
  const [paymentStatus, setPaymentStatus] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("");
  const key = `${businessId}|${range.range}|${range.from}|${range.to}|${status}|${paymentStatus}|${paymentMethod}`;

  const pager = useKeysetPager<OrderRow>(
    async (cursor: KeysetCursor, limit) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data, error } = await (supabase as any).rpc("pharmacy_report_orders", {
        p_business_id: businessId,
        ...rangeToRpcArgs(range),
        p_status: status || null,
        p_payment_status: paymentStatus || null,
        p_payment_method: paymentMethod || null,
        p_cursor_created_at: cursor?.created_at ?? null,
        p_cursor_id: cursor?.id ?? null,
        p_limit: limit,
      });
      if (error) throw error;
      const rows = (data ?? []) as OrderRow[];
      return withInvoiceNumbers(rows, await loadInvoiceNumbers(rows.map((r) => r.id)), (r) => r.id);
    },
    key,
    50,
  );

  useEffect(() => {
    exportRef.current = () => ({
      filenamePrefix: "pharmacy-orders",
      headers: [
        "Order",
        "Invoice",
        "Date",
        "Supplier",
        "Items",
        "Subtotal GHS",
        "Discount GHS",
        "Total GHS",
        "Status",
        "Payment status",
        "Payment method",
      ],
      rows: pager.rows.map((r) => [
        r.order_number,
        r.invoice_number ?? "",
        r.created_at,
        r.wholesaler_name,
        r.item_count,
        r.subtotal_ghs,
        r.discount_amount_ghs,
        r.total_ghs,
        r.status,
        r.payment_status,
        r.payment_method,
      ]),
    });
  }, [pager.rows, exportRef]);

  const columns: ReportColumn<OrderRow>[] = [
    { key: "order", header: "Order", render: (r) => r.order_number },
    { key: "invoice", header: "Invoice", render: (r) => r.invoice_number ?? "" },
    { key: "supplier", header: "Supplier", render: (r) => r.wholesaler_name },
    { key: "date", header: "Date", render: (r) => formatReportDate(r.created_at) },
    {
      key: "items",
      header: "Items",
      align: "right",
      hideOnMobile: true,
      render: (r) => r.item_count,
    },
    {
      key: "subtotal",
      header: "Subtotal",
      align: "right",
      hideOnMobile: true,
      render: (r) => formatGHSCell(r.subtotal_ghs),
    },
    {
      key: "discount",
      header: "Discount",
      align: "right",
      hideOnMobile: true,
      render: (r) => formatGHSCell(r.discount_amount_ghs),
    },
    { key: "total", header: "Total", align: "right", render: (r) => formatGHSCell(r.total_ghs) },
    {
      key: "payment",
      header: "Payment",
      render: (r) => `${r.payment_status} · ${r.payment_method}`,
    },
    { key: "status", header: "Status", render: (r) => r.status },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <select
          className="h-9 rounded-md border border-input bg-background px-2 text-sm"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="">All statuses</option>
          {[
            "pending",
            "accepted",
            "picking",
            "packed",
            "ready_for_dispatch",
            "dispatched",
            "delivered",
            "cancelled",
          ].map((s) => (
            <option key={s} value={s}>
              {s.replace(/_/g, " ")}
            </option>
          ))}
        </select>
        <select
          className="h-9 rounded-md border border-input bg-background px-2 text-sm"
          value={paymentStatus}
          onChange={(e) => setPaymentStatus(e.target.value)}
        >
          <option value="">All payment statuses</option>
          {["unpaid", "paid", "refunded", "failed"].map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <select
          className="h-9 rounded-md border border-input bg-background px-2 text-sm"
          value={paymentMethod}
          onChange={(e) => setPaymentMethod(e.target.value)}
        >
          <option value="">All payment methods</option>
          <option value="cod">Cash on delivery</option>
          <option value="paystack">Paystack</option>
        </select>
      </div>

      <ReportTable
        columns={columns}
        rows={pager.rows}
        rowKey={(r) => r.id}
        loading={pager.loading}
        error={pager.error}
        onRetry={pager.retry}
        emptyMessage="No orders match this range and these filters."
      />

      {(pager.rows.length > 0 || pager.canGoBack) && (
        <nav aria-label="Order pages" className="flex items-center justify-between">
          <Button
            variant="outline"
            size="sm"
            disabled={!pager.canGoBack || pager.loading}
            onClick={pager.previous}
          >
            <ChevronLeft className="mr-1 h-4 w-4" aria-hidden="true" />
            Previous
          </Button>
          <span className="text-sm text-muted-foreground">
            Page {pager.pageNumber} · newest first
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={!pager.hasMore || pager.loading}
            onClick={pager.next}
          >
            Next
            <ChevronRight className="ml-1 h-4 w-4" aria-hidden="true" />
          </Button>
        </nav>
      )}
    </div>
  );
}

/**
 * A single line-item report table, filterable to "all", NHIS, or Cash/Private. This is the whole
 * NHIS-audit / Cash-purchase-report requirement: an order that's entirely NHIS has every item tag
 * 'nhis', so the NHIS filter naturally includes it; a Mixed order only contributes its NHIS-tagged
 * lines, never its Cash-tagged ones (and vice versa) - no special-casing needed beyond filtering
 * order_items.purchase_category. The summary cards above the table always show the full NHIS vs
 * Cash breakdown regardless of which category is selected in the table filter, so a pharmacy can
 * see "how much was NHIS this period" even while looking at the unfiltered line-item list.
 */
function PurchasesTab({
  businessId,
  range,
  exportRef,
}: {
  businessId: string;
  range: ReportRangeState;
  exportRef: ExportRef;
}) {
  const [wholesalerId, setWholesalerId] = useState("");
  const [purchaseCategory, setPurchaseCategory] = useState("");
  const [status, setStatus] = useState("");
  const [paymentStatus, setPaymentStatus] = useState("");
  const [suppliers, setSuppliers] = useState<SupplierRow[]>([]);
  const [summary, setSummary] = useState<PurchaseSummary | null>(null);
  const key = `${businessId}|${range.range}|${range.from}|${range.to}|${wholesalerId}|${purchaseCategory}|${status}|${paymentStatus}`;

  useEffect(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    void (supabase as any)
      .rpc("pharmacy_report_supplier_spend", {
        p_business_id: businessId,
        ...rangeToRpcArgs(range),
      })
      .then(({ data }: { data: SupplierRow[] | null }) => setSuppliers(data ?? []));
  }, [businessId, range.range, range.from, range.to]);

  useEffect(() => {
    setSummary(null);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    void (supabase as any)
      .rpc("pharmacy_report_purchases_summary", {
        p_business_id: businessId,
        ...rangeToRpcArgs(range),
        p_wholesaler_id: wholesalerId || null,
        p_status: status || null,
        p_payment_status: paymentStatus || null,
      })
      .then(({ data }: { data: PurchaseSummary[] | null }) => setSummary(data?.[0] ?? null));
  }, [businessId, range.range, range.from, range.to, wholesalerId, status, paymentStatus]);

  const pager = useKeysetPager<PurchaseLineRow>(
    async (cursor: KeysetCursor, limit) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const { data, error } = await (supabase as any).rpc("pharmacy_report_purchases", {
        p_business_id: businessId,
        ...rangeToRpcArgs(range),
        p_wholesaler_id: wholesalerId || null,
        p_purchase_category: purchaseCategory || null,
        p_status: status || null,
        p_payment_status: paymentStatus || null,
        p_cursor_created_at: cursor?.created_at ?? null,
        p_cursor_id: cursor?.id ?? null,
        p_limit: limit,
      });
      if (error) throw error;
      return (data ?? []) as PurchaseLineRow[];
    },
    key,
    50,
  );

  useEffect(() => {
    exportRef.current = () => ({
      filenamePrefix: "pharmacy-purchases",
      headers: [
        "Date",
        "Procurement ref",
        "Order ref",
        "Supplier",
        "Product",
        "Quantity",
        "Unit price GHS",
        "Line total GHS",
        "Category",
        "Status",
        "Payment status",
        "Receipt sent",
      ],
      rows: pager.rows.map((r) => [
        r.created_at,
        r.procurement_reference ?? "",
        r.order_number,
        r.wholesaler_name,
        r.product_name,
        r.quantity,
        r.unit_price_ghs,
        r.line_total_ghs,
        purchaseCategoryLabel(r.purchase_category),
        r.status,
        r.payment_status,
        r.receipt_sent_at ?? "",
      ]),
    });
  }, [pager.rows, exportRef]);

  const kpis: ReportKpi[] = [
    {
      label: "Total Purchases",
      value: summary ? formatGHSCell(summary.total_value_ghs) : "—",
      icon: <Wallet className="h-4 w-4 text-primary" />,
    },
    { label: "NHIS Value", value: summary ? formatGHSCell(summary.nhis_value_ghs) : "—" },
    {
      label: "Cash Value",
      value: summary ? formatGHSCell(summary.cash_private_value_ghs) : "—",
    },
    { label: "Orders", value: summary ? String(summary.order_count) : "—" },
    { label: "Items Purchased", value: summary ? String(summary.item_quantity) : "—" },
  ];

  const columns: ReportColumn<PurchaseLineRow>[] = [
    { key: "date", header: "Date", render: (r) => formatReportDate(r.created_at) },
    { key: "order", header: "Order", render: (r) => r.order_number },
    {
      key: "procurement",
      header: "Procurement",
      hideOnMobile: true,
      render: (r) => r.procurement_reference ?? "—",
    },
    { key: "supplier", header: "Supplier", render: (r) => r.wholesaler_name },
    { key: "product", header: "Product", render: (r) => r.product_name },
    { key: "qty", header: "Qty", align: "right", render: (r) => r.quantity },
    {
      key: "unit",
      header: "Unit price",
      align: "right",
      hideOnMobile: true,
      render: (r) => formatGHSCell(r.unit_price_ghs),
    },
    {
      key: "total",
      header: "Line total",
      align: "right",
      render: (r) => formatGHSCell(r.line_total_ghs),
    },
    {
      key: "category",
      header: "Category",
      render: (r) => purchaseCategoryLabel(r.purchase_category),
    },
    { key: "status", header: "Status", hideOnMobile: true, render: (r) => r.status },
    { key: "payment", header: "Payment", hideOnMobile: true, render: (r) => r.payment_status },
  ];

  return (
    <div className="space-y-4">
      <ReportKpis items={kpis} loading={!summary} />
      <div className="flex flex-wrap gap-2">
        <select
          className="h-9 rounded-md border border-input bg-background px-2 text-sm"
          value={purchaseCategory}
          onChange={(e) => setPurchaseCategory(e.target.value)}
          aria-label="Purchase category"
        >
          <option value="">All categories</option>
          <option value="nhis">NHIS</option>
          <option value="cash_private">Cash</option>
          <option value="other">Other</option>
          <option value="unclassified">Not classified</option>
        </select>
        <select
          className="h-9 rounded-md border border-input bg-background px-2 text-sm"
          value={wholesalerId}
          onChange={(e) => setWholesalerId(e.target.value)}
          aria-label="Supplier"
        >
          <option value="">All suppliers</option>
          {suppliers.map((s) => (
            <option key={s.wholesaler_id} value={s.wholesaler_id}>
              {s.wholesaler_name}
            </option>
          ))}
        </select>
        <select
          className="h-9 rounded-md border border-input bg-background px-2 text-sm"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          aria-label="Fulfilment status"
        >
          <option value="">All statuses</option>
          {[
            "pending",
            "accepted",
            "picking",
            "packed",
            "ready_for_dispatch",
            "dispatched",
            "delivered",
            "cancelled",
          ].map((s) => (
            <option key={s} value={s}>
              {s.replace(/_/g, " ")}
            </option>
          ))}
        </select>
        <select
          className="h-9 rounded-md border border-input bg-background px-2 text-sm"
          value={paymentStatus}
          onChange={(e) => setPaymentStatus(e.target.value)}
          aria-label="Payment status"
        >
          <option value="">All payment statuses</option>
          {["unpaid", "paid", "refunded", "failed"].map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </div>

      <ReportTable
        columns={columns}
        rows={pager.rows}
        rowKey={(r) => r.id}
        loading={pager.loading}
        error={pager.error}
        onRetry={pager.retry}
        emptyMessage="No purchases match this range and these filters."
      />

      {(pager.rows.length > 0 || pager.canGoBack) && (
        <nav aria-label="Purchase pages" className="flex items-center justify-between">
          <Button
            variant="outline"
            size="sm"
            disabled={!pager.canGoBack || pager.loading}
            onClick={pager.previous}
          >
            <ChevronLeft className="mr-1 h-4 w-4" aria-hidden="true" />
            Previous
          </Button>
          <span className="text-sm text-muted-foreground">
            Page {pager.pageNumber} · newest first
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={!pager.hasMore || pager.loading}
            onClick={pager.next}
          >
            Next
            <ChevronRight className="ml-1 h-4 w-4" aria-hidden="true" />
          </Button>
        </nav>
      )}
    </div>
  );
}

/**
 * Buyer-side product analytics: which products this pharmacy buys most, and how much it spends
 * on each. Counts every order regardless of status (matches the wholesaler-side Products tab's
 * own convention of a "what do we buy" report rather than a fulfilment report).
 */
function ProductsTab({
  businessId,
  range,
  exportRef,
}: {
  businessId: string;
  range: ReportRangeState;
  exportRef: ExportRef;
}) {
  const [wholesalerId, setWholesalerId] = useState("");
  const [purchaseCategory, setPurchaseCategory] = useState("");
  const [suppliers, setSuppliers] = useState<SupplierRow[]>([]);
  const [rows, setRows] = useState<ProductRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const key = `${businessId}|${range.range}|${range.from}|${range.to}|${wholesalerId}|${purchaseCategory}`;

  useEffect(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    void (supabase as any)
      .rpc("pharmacy_report_supplier_spend", {
        p_business_id: businessId,
        ...rangeToRpcArgs(range),
      })
      .then(({ data }: { data: SupplierRow[] | null }) => setSuppliers(data ?? []));
  }, [businessId, range.range, range.from, range.to]);

  const load = () => {
    setLoading(true);
    setError(false);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    void (supabase as any)
      .rpc("pharmacy_report_products", {
        p_business_id: businessId,
        ...rangeToRpcArgs(range),
        p_wholesaler_id: wholesalerId || null,
        p_purchase_category: purchaseCategory || null,
      })
      .then(({ data, error: rpcError }: { data: ProductRow[]; error: unknown }) => {
        if (rpcError) return setError(true);
        setRows(data ?? []);
        setLoading(false);
      });
  };

  useEffect(load, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    exportRef.current = () => ({
      filenamePrefix: "pharmacy-products",
      headers: [
        "Product",
        "Units Purchased",
        "Orders",
        "Spend GHS",
        "Suppliers",
        "Avg Unit Price GHS",
        "Last Purchased",
      ],
      rows: rows.map((r) => [
        r.product_name,
        r.units_purchased,
        r.orders,
        r.spend_ghs,
        r.suppliers,
        r.avg_unit_price_ghs,
        r.last_purchased_at ?? "",
      ]),
    });
  }, [rows, exportRef]);

  const columns: ReportColumn<ProductRow>[] = [
    { key: "name", header: "Product", render: (r) => r.product_name },
    { key: "units", header: "Units Purchased", align: "right", render: (r) => r.units_purchased },
    {
      key: "orders",
      header: "Orders",
      align: "right",
      hideOnMobile: true,
      render: (r) => r.orders,
    },
    { key: "spend", header: "Spend", align: "right", render: (r) => formatGHSCell(r.spend_ghs) },
    {
      key: "suppliers",
      header: "Suppliers",
      align: "right",
      hideOnMobile: true,
      render: (r) => r.suppliers,
    },
    {
      key: "avg",
      header: "Avg Unit Price",
      align: "right",
      hideOnMobile: true,
      render: (r) => formatGHSCell(r.avg_unit_price_ghs),
    },
    {
      key: "last",
      header: "Last Purchased",
      render: (r) => formatReportDateTime(r.last_purchased_at),
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <select
          className="h-9 rounded-md border border-input bg-background px-2 text-sm"
          value={purchaseCategory}
          onChange={(e) => setPurchaseCategory(e.target.value)}
          aria-label="Purchase category"
        >
          <option value="">All categories</option>
          <option value="nhis">NHIS</option>
          <option value="cash_private">Cash</option>
          <option value="other">Other</option>
          <option value="unclassified">Not classified</option>
        </select>
        <select
          className="h-9 rounded-md border border-input bg-background px-2 text-sm"
          value={wholesalerId}
          onChange={(e) => setWholesalerId(e.target.value)}
          aria-label="Supplier"
        >
          <option value="">All suppliers</option>
          {suppliers.map((s) => (
            <option key={s.wholesaler_id} value={s.wholesaler_id}>
              {s.wholesaler_name}
            </option>
          ))}
        </select>
      </div>

      <ReportTable
        columns={columns}
        rows={rows}
        rowKey={(r) => r.product_id}
        loading={loading}
        error={error}
        onRetry={load}
        emptyMessage="No products purchased in this range yet."
      />
    </div>
  );
}

function SuppliersTab({
  businessId,
  range,
  exportRef,
}: {
  businessId: string;
  range: ReportRangeState;
  exportRef: ExportRef;
}) {
  const [rows, setRows] = useState<SupplierRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const key = `${businessId}|${range.range}|${range.from}|${range.to}`;

  const load = () => {
    setLoading(true);
    setError(false);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    void (supabase as any)
      .rpc("pharmacy_report_supplier_spend", {
        p_business_id: businessId,
        ...rangeToRpcArgs(range),
      })
      .then(({ data, error: rpcError }: { data: SupplierRow[]; error: unknown }) => {
        if (rpcError) return setError(true);
        setRows(data ?? []);
        setLoading(false);
      });
  };

  useEffect(load, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    exportRef.current = () => ({
      filenamePrefix: "supplier-spend",
      headers: ["Supplier", "Orders", "Spend GHS", "Avg Order GHS", "Discounts GHS", "Last Order"],
      rows: rows.map((r) => [
        r.wholesaler_name,
        r.orders,
        r.spend_ghs,
        r.avg_order_value_ghs,
        r.discount_ghs,
        r.last_order_at ?? "",
      ]),
    });
  }, [rows, exportRef]);

  const columns: ReportColumn<SupplierRow>[] = [
    { key: "name", header: "Supplier", render: (r) => r.wholesaler_name },
    { key: "orders", header: "Orders", align: "right", render: (r) => r.orders },
    { key: "spend", header: "Spend", align: "right", render: (r) => formatGHSCell(r.spend_ghs) },
    {
      key: "avg",
      header: "Avg Order",
      align: "right",
      hideOnMobile: true,
      render: (r) => formatGHSCell(r.avg_order_value_ghs),
    },
    {
      key: "discount",
      header: "Discounts",
      align: "right",
      hideOnMobile: true,
      render: (r) => formatGHSCell(r.discount_ghs),
    },
    { key: "last", header: "Last Order", render: (r) => formatReportDateTime(r.last_order_at) },
  ];

  return (
    <ReportTable
      columns={columns}
      rows={rows}
      rowKey={(r) => r.wholesaler_id}
      loading={loading}
      error={error}
      onRetry={load}
      emptyMessage="No supplier purchases in this range yet."
    />
  );
}
