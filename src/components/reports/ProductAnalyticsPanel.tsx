import { useEffect, useState } from "react";
import { BarChart3, PackageSearch, ShoppingCart, Store } from "lucide-react";
import { ReportKpis } from "@/components/reports/ReportKpis";
import { ReportTable, type ReportColumn } from "@/components/reports/ReportTable";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import {
  formatGHSCell,
  rangeToRpcArgs,
  type ReportExportPayload,
  type ReportRangeState,
} from "@/lib/reports";

type PanelMode = "buyer" | "platform";
type BuyerSegment = "top_purchases" | "demand_opportunities";
type PlatformSegment = "fast_movers" | "coverage_gaps";

type BuyerRow = {
  product_id: string;
  product_name: string;
  own_units: number;
  own_orders: number;
  own_spend_ghs: number;
  own_suppliers: number;
  platform_units: number;
  platform_customers: number;
  platform_wholesalers: number;
  weekly_velocity: number;
};

type PlatformRow = {
  product_id: string;
  product_name: string;
  units_sold: number;
  orders: number;
  customers: number;
  wholesalers_selling: number;
  active_offers: number;
  revenue_ghs: number;
  weekly_velocity: number;
};

type Props = {
  mode: PanelMode;
  businessId?: string;
  range: ReportRangeState;
  exportRef: React.MutableRefObject<() => ReportExportPayload>;
};

export function ProductAnalyticsPanel({ mode, businessId, range, exportRef }: Props) {
  const [buyerSegment, setBuyerSegment] = useState<BuyerSegment>("top_purchases");
  const [platformSegment, setPlatformSegment] = useState<PlatformSegment>("fast_movers");
  const [rows, setRows] = useState<(BuyerRow | PlatformRow)[]>([]);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const segment = mode === "buyer" ? buyerSegment : platformSegment;
  const key = `${mode}|${businessId ?? ""}|${range.range}|${range.from}|${range.to}|${segment}|${refresh}`;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(false);
    const params = {
      ...rangeToRpcArgs(range),
      p_segment: segment,
      p_limit: 100,
      ...(mode === "buyer" ? { p_business_id: businessId } : {}),
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    void (supabase as any)
      .rpc(mode === "buyer" ? "buyer_product_analytics" : "platform_product_analytics", params)
      .then(({ data, error: rpcError }: { data: (BuyerRow | PlatformRow)[]; error: unknown }) => {
        if (cancelled) return;
        setError(Boolean(rpcError));
        setRows(rpcError ? [] : (data ?? []));
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    exportRef.current = () => {
      if (mode === "buyer") {
        const buyerRows = rows as BuyerRow[];
        return {
          filenamePrefix: `buyer-${buyerSegment}`,
          headers:
            buyerSegment === "top_purchases"
              ? [
                  "Product",
                  "Units purchased",
                  "Orders",
                  "Spend GHS",
                  "Suppliers",
                  "Weekly platform velocity",
                ]
              : [
                  "Product",
                  "Platform units",
                  "Platform customers",
                  "Wholesalers selling",
                  "Weekly platform velocity",
                ],
          rows: buyerRows.map((row) =>
            buyerSegment === "top_purchases"
              ? [
                  row.product_name,
                  row.own_units,
                  row.own_orders,
                  row.own_spend_ghs,
                  row.own_suppliers,
                  row.weekly_velocity,
                ]
              : [
                  row.product_name,
                  row.platform_units,
                  row.platform_customers,
                  row.platform_wholesalers,
                  row.weekly_velocity,
                ],
          ),
        };
      }
      const platformRows = rows as PlatformRow[];
      return {
        filenamePrefix: `platform-${platformSegment}`,
        headers: [
          "Product",
          "Units sold",
          "Orders",
          "Customers",
          "Wholesalers selling",
          "Active offers",
          "Revenue GHS",
        ],
        rows: platformRows.map((row) => [
          row.product_name,
          row.units_sold,
          row.orders,
          row.customers,
          row.wholesalers_selling,
          row.active_offers,
          row.revenue_ghs,
        ]),
      };
    };
  }, [mode, buyerSegment, platformSegment, rows, exportRef]);

  const isBuyerTop = mode === "buyer" && buyerSegment === "top_purchases";
  const buyerRows = rows as BuyerRow[];
  const platformRows = rows as PlatformRow[];
  const total = rows.reduce(
    (sum, row) =>
      sum +
      Number(
        mode === "buyer"
          ? isBuyerTop
            ? (row as BuyerRow).own_units
            : (row as BuyerRow).platform_units
          : (row as PlatformRow).units_sold,
      ),
    0,
  );

  const columns: ReportColumn<BuyerRow | PlatformRow>[] =
    mode === "buyer"
      ? isBuyerTop
        ? [
            { key: "name", header: "Product", render: (r) => (r as BuyerRow).product_name },
            {
              key: "units",
              header: "Units purchased",
              align: "right",
              render: (r) => (r as BuyerRow).own_units,
            },
            {
              key: "orders",
              header: "Orders",
              align: "right",
              hideOnMobile: true,
              render: (r) => (r as BuyerRow).own_orders,
            },
            {
              key: "spend",
              header: "Spend",
              align: "right",
              render: (r) => formatGHSCell((r as BuyerRow).own_spend_ghs),
            },
            {
              key: "suppliers",
              header: "Suppliers",
              align: "right",
              hideOnMobile: true,
              render: (r) => (r as BuyerRow).own_suppliers,
            },
          ]
        : [
            { key: "name", header: "Product", render: (r) => (r as BuyerRow).product_name },
            {
              key: "units",
              header: "Platform units",
              align: "right",
              render: (r) => (r as BuyerRow).platform_units,
            },
            {
              key: "customers",
              header: "Platform customers",
              align: "right",
              render: (r) => (r as BuyerRow).platform_customers,
            },
            {
              key: "sellers",
              header: "Wholesalers selling",
              align: "right",
              hideOnMobile: true,
              render: (r) => (r as BuyerRow).platform_wholesalers,
            },
            {
              key: "velocity",
              header: "Weekly velocity",
              align: "right",
              render: (r) => Number((r as BuyerRow).weekly_velocity).toFixed(1),
            },
          ]
      : [
          { key: "name", header: "Product", render: (r) => (r as PlatformRow).product_name },
          {
            key: "units",
            header: "Units sold",
            align: "right",
            render: (r) => (r as PlatformRow).units_sold,
          },
          {
            key: "orders",
            header: "Orders",
            align: "right",
            hideOnMobile: true,
            render: (r) => (r as PlatformRow).orders,
          },
          {
            key: "customers",
            header: "Customers",
            align: "right",
            render: (r) => (r as PlatformRow).customers,
          },
          {
            key: "sellers",
            header: "Wholesalers selling",
            align: "right",
            hideOnMobile: true,
            render: (r) => (r as PlatformRow).wholesalers_selling,
          },
          {
            key: "offers",
            header: "Active offers",
            align: "right",
            hideOnMobile: true,
            render: (r) => (r as PlatformRow).active_offers,
          },
        ];

  return (
    <div className="space-y-4">
      <div>
        <h2 className="font-display text-xl font-bold">
          {mode === "buyer" ? "Product demand" : "Platform product analytics"}
        </h2>
        <p className="text-sm text-muted-foreground">
          {mode === "buyer"
            ? "See what this workspace buys most and aggregated platform demand it has not purchased yet."
            : "See platform-wide product movement and products with demand but no active marketplace offer."}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        {mode === "buyer" ? (
          <>
            <Button
              variant={buyerSegment === "top_purchases" ? "default" : "outline"}
              onClick={() => setBuyerSegment("top_purchases")}
            >
              <ShoppingCart className="mr-2 h-4 w-4" /> Top purchases
            </Button>
            <Button
              variant={buyerSegment === "demand_opportunities" ? "default" : "outline"}
              onClick={() => setBuyerSegment("demand_opportunities")}
            >
              <PackageSearch className="mr-2 h-4 w-4" /> Demand opportunities
            </Button>
          </>
        ) : (
          <>
            <Button
              variant={platformSegment === "fast_movers" ? "default" : "outline"}
              onClick={() => setPlatformSegment("fast_movers")}
            >
              <BarChart3 className="mr-2 h-4 w-4" /> Platform fast movers
            </Button>
            <Button
              variant={platformSegment === "coverage_gaps" ? "default" : "outline"}
              onClick={() => setPlatformSegment("coverage_gaps")}
            >
              <PackageSearch className="mr-2 h-4 w-4" /> Coverage gaps
            </Button>
          </>
        )}
      </div>
      <ReportKpis
        loading={loading}
        items={[
          {
            label: "Products shown",
            value: String(rows.length),
            icon: <Store className="h-4 w-4" />,
          },
          {
            label: mode === "buyer" && isBuyerTop ? "Units purchased" : "Units in demand",
            value: String(total),
            icon: <BarChart3 className="h-4 w-4" />,
          },
        ]}
      />
      <ReportTable
        columns={columns}
        rows={mode === "buyer" ? buyerRows : platformRows}
        rowKey={(row) => row.product_id}
        loading={loading}
        error={error}
        onRetry={() => setRefresh((value) => value + 1)}
        emptyMessage={
          mode === "buyer" && isBuyerTop
            ? "No products purchased in this range yet."
            : "No product opportunities found in this range."
        }
      />
    </div>
  );
}
