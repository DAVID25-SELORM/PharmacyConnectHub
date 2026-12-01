import { WorkspaceGate } from "@/components/WorkspaceGate";
import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import {
  ArrowRight,
  Building2,
  Hospital,
  Package,
  Pill,
  Receipt,
  Store,
  Users,
  Wallet,
} from "lucide-react";
import { useEffect, useState } from "react";
import { DashboardHeader, VerificationBanner } from "@/components/DashboardShell";
import { OtcOrderingNotice } from "@/components/OtcOrderingNotice";
import { PharmacyOverview } from "@/components/dashboard/PharmacyOverview";
import { WholesalerOverview } from "@/components/dashboard/WholesalerOverview";
import {
  PaymentBadge,
  StatusBadge,
  type OrderStatus,
  type PaymentStatus,
} from "@/components/order-status";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { supabase } from "@/integrations/supabase/client";
import { wholesalerDashboardAccess } from "@/lib/dashboard";
import { formatGHS, timeAgo } from "@/lib/format";
import { shownTotal } from "@/lib/order-supply";
import { useSession, type Business } from "@/hooks/use-session";
import { businessKindLabel, businessKindNoun, isHospitalOrClinic } from "@/lib/business-kind";

export const Route = createFileRoute("/dashboard")({
  component: DashboardRoute,
});

type PharmacyOrderSummary = {
  id: string;
  order_number: string;
  status: OrderStatus;
  payment_method: "cod" | "paystack";
  payment_status: PaymentStatus;
  total_ghs: number;
  effective_total_ghs?: number | null;
  created_at: string;
  receipt_sent_at: string | null;
  wholesaler: { name: string } | null;
};

type WholesalerOrderSummary = {
  id: string;
  order_number: string;
  status: OrderStatus;
  payment_method: "cod" | "paystack";
  payment_status: PaymentStatus;
  total_ghs: number;
  effective_total_ghs?: number | null;
  created_at: string;
  receipt_sent_at: string | null;
  pharmacy: { name: string } | null;
};

type PharmacySnapshot = {
  type: "pharmacy";
  approvedWholesalers: number;
  listedProducts: number;
  categoryCount: number;
  openOrders: number;
  awaitingReceipts: number;
  recentOrders: PharmacyOrderSummary[];
};

type WholesalerSnapshot = {
  type: "wholesaler";
  pendingOrders: number;
  activeSkus: number;
  lowStockSkus: number;
  awaitingPayment: number;
  receiptsSent: number;
  collectedRevenue: number;
  recentOrders: WholesalerOrderSummary[];
};

type DashboardSnapshot = PharmacySnapshot | WholesalerSnapshot;

type QueryLikeError = {
  code?: string | null;
  details?: string | null;
  hint?: string | null;
  message?: string | null;
};

type DashboardOrderQueryResult<T> = {
  legacyReceiptTracking: boolean;
  rows: T[];
};

function workspaceRoute(business: Business) {
  return business.type === "wholesaler" ? "/wholesaler" : "/pharmacy";
}

function isMissingReceiptTrackingError(error: QueryLikeError | null | undefined) {
  if (!error) {
    return false;
  }

  const description =
    `${error.message ?? ""} ${error.details ?? ""} ${error.hint ?? ""}`.toLowerCase();
  return (
    description.includes("receipt_sent_at") &&
    (description.includes("column") ||
      description.includes("schema cache") ||
      description.includes("does not exist"))
  );
}

async function loadPharmacyOrderSummaries(
  businessId: string,
): Promise<DashboardOrderQueryResult<PharmacyOrderSummary>> {
  const primary = await supabase
    .from("orders")
    .select(
      "id,order_number,status,payment_method,payment_status,total_ghs,effective_total_ghs,created_at,receipt_sent_at,wholesaler:businesses!orders_wholesaler_id_fkey(name)",
    )
    .eq("pharmacy_id", businessId)
    .order("created_at", { ascending: false });

  if (!primary.error) {
    return {
      legacyReceiptTracking: false,
      rows: (primary.data ?? []) as unknown as PharmacyOrderSummary[],
    };
  }

  if (!isMissingReceiptTrackingError(primary.error)) {
    throw primary.error;
  }

  const fallback = await supabase
    .from("orders")
    .select(
      "id,order_number,status,payment_method,payment_status,total_ghs,effective_total_ghs,created_at,wholesaler:businesses!orders_wholesaler_id_fkey(name)",
    )
    .eq("pharmacy_id", businessId)
    .order("created_at", { ascending: false });

  if (fallback.error) {
    throw fallback.error;
  }

  return {
    legacyReceiptTracking: true,
    rows: ((fallback.data ?? []) as unknown as Omit<PharmacyOrderSummary, "receipt_sent_at">[]).map(
      (order) => ({
        ...order,
        receipt_sent_at: null,
      }),
    ),
  };
}

async function loadWholesalerOrderSummaries(
  businessId: string,
): Promise<DashboardOrderQueryResult<WholesalerOrderSummary>> {
  const primary = await supabase
    .from("orders")
    .select(
      "id,order_number,status,payment_method,payment_status,total_ghs,effective_total_ghs,created_at,receipt_sent_at,pharmacy:businesses!orders_pharmacy_id_fkey(name)",
    )
    .eq("wholesaler_id", businessId)
    .order("created_at", { ascending: false });

  if (!primary.error) {
    return {
      legacyReceiptTracking: false,
      rows: (primary.data ?? []) as unknown as WholesalerOrderSummary[],
    };
  }

  if (!isMissingReceiptTrackingError(primary.error)) {
    throw primary.error;
  }

  const fallback = await supabase
    .from("orders")
    .select(
      "id,order_number,status,payment_method,payment_status,total_ghs,effective_total_ghs,created_at,pharmacy:businesses!orders_pharmacy_id_fkey(name)",
    )
    .eq("wholesaler_id", businessId)
    .order("created_at", { ascending: false });

  if (fallback.error) {
    throw fallback.error;
  }

  return {
    legacyReceiptTracking: true,
    rows: (
      (fallback.data ?? []) as unknown as Omit<WholesalerOrderSummary, "receipt_sent_at">[]
    ).map((order) => ({
      ...order,
      receipt_sent_at: null,
    })),
  };
}

function WorkspaceDashboardContent() {
  const { loading, user, roles, business, businesses, setActiveBusiness } = useSession();
  const navigate = useNavigate();
  const businessId = business?.id ?? null;
  const businessType = business?.type ?? null;
  const [snapshot, setSnapshot] = useState<DashboardSnapshot | null>(null);
  const [loadingSnapshot, setLoadingSnapshot] = useState(false);
  const [snapshotError, setSnapshotError] = useState<string | null>(null);
  const [snapshotNotice, setSnapshotNotice] = useState<string | null>(null);

  useEffect(() => {
    if (loading) return;
    if (!user) {
      navigate({ to: "/login" });
      return;
    }
    if (!business) {
      if (businesses.length === 0) {
        if (roles.includes("admin")) {
          navigate({ to: "/admin" });
          return;
        }
        navigate({ to: "/onboarding" });
      }
      return;
    }
    if (business.verification_status === "rejected") {
      navigate({ to: "/onboarding" });
    }
  }, [loading, user, roles, business, businesses, navigate]);

  useEffect(() => {
    if (!businessId || !businessType) {
      setSnapshot(null);
      setSnapshotError(null);
      setSnapshotNotice(null);
      setLoadingSnapshot(false);
      return;
    }

    let cancelled = false;

    const loadSnapshot = async () => {
      setLoadingSnapshot(true);
      setSnapshotError(null);
      setSnapshotNotice(null);

      try {
        if (businessType === "pharmacy") {
          const [{ data: productRows, error: productErr }, ordersResult] = await Promise.all([
            supabase
              .from("products")
              .select(
                "id, category, wholesaler_id, wholesaler:businesses!products_wholesaler_id_fkey(verification_status)",
              )
              .eq("active", true),
            loadPharmacyOrderSummaries(businessId),
          ]);

          if (productErr) {
            throw productErr;
          }

          const orderRows = ordersResult.rows;
          const approvedProducts = (
            (productRows ?? []) as {
              id: string;
              category: string | null;
              wholesaler_id: string;
              wholesaler: { verification_status: string } | null;
            }[]
          ).filter((product) => product.wholesaler?.verification_status === "approved");

          const nextSnapshot: PharmacySnapshot = {
            type: "pharmacy",
            approvedWholesalers: new Set(approvedProducts.map((product) => product.wholesaler_id))
              .size,
            listedProducts: approvedProducts.length,
            categoryCount: new Set(
              approvedProducts.map((product) => product.category).filter(Boolean),
            ).size,
            openOrders: orderRows.filter(
              (order) => order.status !== "delivered" && order.status !== "cancelled",
            ).length,
            awaitingReceipts: orderRows.filter(
              (order) => order.status === "delivered" && !order.receipt_sent_at,
            ).length,
            recentOrders: orderRows.slice(0, 5),
          };

          if (cancelled) {
            return;
          }

          setSnapshot(nextSnapshot);
          setSnapshotNotice(
            ordersResult.legacyReceiptTracking
              ? "Receipt metrics are limited until the latest order receipt migration is applied in Supabase."
              : null,
          );
          return;
        }

        const [{ data: productRows, error: productErr }, ordersResult] = await Promise.all([
          supabase.from("products").select("id, active, stock").eq("wholesaler_id", businessId),
          loadWholesalerOrderSummaries(businessId),
        ]);

        if (productErr) {
          throw productErr;
        }

        const wholesalerProducts = (productRows ?? []) as {
          id: string;
          active: boolean;
          stock: number;
        }[];
        const wholesalerOrders = ordersResult.rows;

        const nextSnapshot: WholesalerSnapshot = {
          type: "wholesaler",
          pendingOrders: wholesalerOrders.filter((order) => order.status === "pending").length,
          activeSkus: wholesalerProducts.filter((product) => product.active).length,
          lowStockSkus: wholesalerProducts.filter(
            (product) => product.active && product.stock < 100,
          ).length,
          awaitingPayment: wholesalerOrders.filter(
            (order) => order.status === "delivered" && order.payment_status !== "paid",
          ).length,
          receiptsSent: wholesalerOrders.filter((order) => Boolean(order.receipt_sent_at)).length,
          collectedRevenue: wholesalerOrders
            .filter((order) => order.payment_status === "paid")
            .reduce((sum, order) => sum + shownTotal(order), 0),
          recentOrders: wholesalerOrders.slice(0, 5),
        };

        if (cancelled) {
          return;
        }

        setSnapshot(nextSnapshot);
        setSnapshotNotice(
          ordersResult.legacyReceiptTracking
            ? "Receipt metrics are limited until the latest order receipt migration is applied in Supabase."
            : null,
        );
      } catch (error) {
        if (cancelled) {
          return;
        }

        setSnapshot(null);
        const message =
          error &&
          typeof error === "object" &&
          "message" in error &&
          typeof error.message === "string"
            ? error.message
            : "Dashboard data could not be loaded.";
        setSnapshotError(message);
      } finally {
        if (!cancelled) {
          setLoadingSnapshot(false);
        }
      }
    };

    void loadSnapshot();

    return () => {
      cancelled = true;
    };
  }, [businessId, businessType]);

  const openWorkspace = (workspace: Business) => {
    setActiveBusiness(workspace.id);
    navigate({ to: "/dashboard" });
  };

  if (loading || !user) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="flex items-center gap-3 text-muted-foreground">
          <Pill className="h-5 w-5 animate-pulse" />
          <span>Loading your workspace…</span>
        </div>
      </div>
    );
  }

  if (!business && businesses.length > 1) {
    return (
      <div className="min-h-screen bg-background">
        <main className="mx-auto max-w-5xl px-4 py-12 sm:px-6 lg:px-8">
          <div className="mx-auto max-w-3xl text-center">
            <h1 className="font-display text-3xl font-bold">Choose a workspace</h1>
            <p className="mt-3 text-muted-foreground">
              This account can access more than one business. Pick the dashboard you want to open
              now.
            </p>
          </div>

          <div className="mt-8 grid gap-4 md:grid-cols-2">
            {businesses.map((workspace) => {
              const Icon =
                workspace.type === "wholesaler"
                  ? Building2
                  : isHospitalOrClinic(workspace)
                    ? Hospital
                    : Store;

              return (
                <Card key={workspace.id} className="p-6">
                  <div className="flex items-start justify-between gap-4">
                    <div className="flex items-start gap-3">
                      <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-muted">
                        <Icon className="h-5 w-5 text-primary" />
                      </div>
                      <div>
                        <h2 className="font-display text-xl font-bold">{workspace.name}</h2>
                        <p className="mt-1 text-sm text-muted-foreground">
                          {workspace.city ?? "Location pending"}
                          {workspace.region ? `, ${workspace.region}` : ""}
                        </p>
                      </div>
                    </div>
                    <Badge variant="secondary" className="capitalize">
                      {workspace.type}
                    </Badge>
                  </div>

                  <div className="mt-4 flex flex-wrap gap-2">
                    <Badge variant="outline" className="capitalize">
                      {workspace.staff_role}
                    </Badge>
                    <Badge variant="outline" className="capitalize">
                      {workspace.verification_status}
                    </Badge>
                  </div>

                  <div className="mt-6 flex gap-2">
                    <Button variant="hero" onClick={() => openWorkspace(workspace)}>
                      Open dashboard
                    </Button>
                    {roles.includes("admin") && (
                      <Button variant="outline" onClick={() => navigate({ to: "/admin" })}>
                        Admin console
                      </Button>
                    )}
                  </div>
                </Card>
              );
            })}
          </div>
          <div className="mt-8 text-center">
            <Button variant="outline" onClick={() => navigate({ to: "/add-business" })}>
              Add another business
            </Button>
          </div>
        </main>
      </div>
    );
  }

  if (!business) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="flex items-center gap-3 text-muted-foreground">
          <Pill className="h-5 w-5 animate-pulse" />
          <span>Loading your workspace…</span>
        </div>
      </div>
    );
  }

  const workspaceLink = workspaceRoute(business);
  const workspaceLabel = business.type === "pharmacy" ? "Browse catalog" : "Open workspace";

  return (
    <div className="min-h-screen bg-background">
      <DashboardHeader
        subtitle={`${businessKindLabel(business)} workspace`}
        showNav={true}
        isAdmin={roles.includes("admin")}
      />
      <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
        <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="font-display text-3xl font-bold">{business.name}</h1>
            <p className="mt-1 text-muted-foreground">
              {business.type === "pharmacy"
                ? `Overview of your ${businessKindNoun(business)} workspace, orders, and marketplace access.`
                : "Overview of your wholesaler workspace, fulfilment, and catalog health."}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="hero">
              <Link to={workspaceLink}>
                {workspaceLabel} <ArrowRight className="h-4 w-4" />
              </Link>
            </Button>
            <Button asChild variant="outline">
              <Link to="/staff">
                Team <Users className="h-4 w-4" />
              </Link>
            </Button>
          </div>
        </div>

        <VerificationBanner business={business} />
        <OtcOrderingNotice business={business} />

        {snapshotNotice && (
          <Card className="mb-6 border-warning/30 bg-warning/5 p-4 text-sm text-muted-foreground">
            {snapshotNotice}
          </Card>
        )}

        {loadingSnapshot ? (
          <Card className="p-8 text-center text-muted-foreground">Loading dashboard…</Card>
        ) : snapshotError ? (
          <Card className="p-8 text-center">
            <div className="font-medium">Dashboard unavailable</div>
            <p className="mt-2 text-sm text-muted-foreground">{snapshotError}</p>
            <div className="mt-4 flex justify-center">
              <Button asChild variant="outline">
                <Link to={workspaceLink}>Open workspace instead</Link>
              </Button>
            </div>
          </Card>
        ) : !snapshot ? (
          <Card className="p-8 text-center text-muted-foreground">
            Dashboard data is not available right now.
          </Card>
        ) : snapshot.type === "pharmacy" ? (
          <PharmacyOverview
            business={business}
            openOrders={snapshot.openOrders}
            awaitingReceipts={snapshot.awaitingReceipts}
            recentOrders={<RecentPharmacyOrdersCard orders={snapshot.recentOrders} />}
          />
        ) : (
          <WholesalerOverview
            business={business}
            pendingOrders={snapshot.pendingOrders}
            lowStockSkus={snapshot.lowStockSkus}
            awaitingPayment={snapshot.awaitingPayment}
            summaryCards={
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <StatCard
                  label="Active SKUs"
                  value={String(snapshot.activeSkus)}
                  helper="Products currently visible to pharmacies."
                  icon={<Package className="h-5 w-5" />}
                />
                <StatCard
                  label="Low Stock"
                  value={String(snapshot.lowStockSkus)}
                  helper="Active items below 100 units."
                  icon={<Store className="h-5 w-5" />}
                />
                <StatCard
                  label="Awaiting Payment"
                  value={String(snapshot.awaitingPayment)}
                  helper="Delivered COD orders still waiting for confirmation."
                  icon={<Wallet className="h-5 w-5" />}
                />
                {wholesalerDashboardAccess(business.staff_role).finance && (
                  <StatCard
                    label="Collected Revenue"
                    value={formatGHS(snapshot.collectedRevenue)}
                    helper={`${snapshot.receiptsSent} receipt email${snapshot.receiptsSent === 1 ? "" : "s"} sent`}
                    icon={<Receipt className="h-5 w-5" />}
                  />
                )}
              </div>
            }
            recentOrders={<RecentWholesalerOrdersCard orders={snapshot.recentOrders} />}
          />
        )}
      </main>
    </div>
  );
}

function StatCard({
  label,
  value,
  helper,
  icon,
}: {
  label: string;
  value: string;
  helper: string;
  icon: React.ReactNode;
}) {
  return (
    <Card className="p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="text-xs uppercase tracking-wider text-muted-foreground">{label}</div>
          <div className="mt-2 font-display text-3xl font-bold">{value}</div>
          <p className="mt-2 text-sm text-muted-foreground">{helper}</p>
        </div>
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-muted text-primary">
          {icon}
        </div>
      </div>
    </Card>
  );
}

function RecentPharmacyOrdersCard({ orders }: { orders: PharmacyOrderSummary[] }) {
  return (
    <Card className="p-5">
      <div className="flex items-center justify-between gap-3">
        <div>
          <div className="font-semibold">Recent Orders</div>
          <p className="mt-1 text-sm text-muted-foreground">
            Your latest orders and where they stand.
          </p>
        </div>
        <Button asChild variant="outline" size="sm">
          <Link to="/pharmacy" search={{ tab: "orders" }}>
            View orders
          </Link>
        </Button>
      </div>

      {orders.length === 0 ? (
        <div className="mt-4 rounded-xl border border-dashed border-border p-6 text-sm text-muted-foreground">
          You have not placed any orders yet.
        </div>
      ) : (
        <div className="mt-4 space-y-3">
          {orders.map((order) => (
            <div
              key={order.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border p-4"
            >
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{order.order_number}</span>
                  <StatusBadge status={order.status} />
                  <PaymentBadge
                    method={order.payment_method}
                    status={order.payment_status}
                    cancelled={order.status === "cancelled"}
                  />
                </div>
                <div className="mt-1 text-sm text-muted-foreground">
                  {order.wholesaler?.name ?? "Wholesaler"} · {timeAgo(order.created_at)}
                </div>
              </div>
              <div className="text-right">
                <div className="font-semibold">{formatGHS(shownTotal(order))}</div>
                <div className="text-xs text-muted-foreground">
                  {order.receipt_sent_at ? "Receipt emailed" : "Receipt pending"}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

function RecentWholesalerOrdersCard({ orders }: { orders: WholesalerOrderSummary[] }) {
  return (
    <Card className="p-5">
      <div className="flex items-center justify-between gap-3">
        <div>
          <div className="font-semibold">Recent Orders</div>
          <p className="mt-1 text-sm text-muted-foreground">
            Your latest incoming orders and payment state.
          </p>
        </div>
        <Button asChild variant="outline" size="sm">
          <Link to="/wholesaler">Open workspace</Link>
        </Button>
      </div>

      {orders.length === 0 ? (
        <div className="mt-4 rounded-xl border border-dashed border-border p-6 text-sm text-muted-foreground">
          No orders yet.
        </div>
      ) : (
        <div className="mt-4 space-y-3">
          {orders.map((order) => (
            <div
              key={order.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border p-4"
            >
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{order.order_number}</span>
                  <StatusBadge status={order.status} />
                  <PaymentBadge
                    method={order.payment_method}
                    status={order.payment_status}
                    cancelled={order.status === "cancelled"}
                  />
                </div>
                <div className="mt-1 text-sm text-muted-foreground">
                  {order.pharmacy?.name ?? "Pharmacy"} · {timeAgo(order.created_at)}
                </div>
              </div>
              <div className="text-right">
                <div className="font-semibold">{formatGHS(shownTotal(order))}</div>
                <div className="text-xs text-muted-foreground">
                  {order.receipt_sent_at ? "Receipt sent" : "Receipt not sent"}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

function DashboardRoute() {
  return (
    <WorkspaceGate allowWorkspaceChooser>
      <WorkspaceDashboardContent />
    </WorkspaceGate>
  );
}
