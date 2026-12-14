import { useOrderFilter } from "@/hooks/use-order-filter";
import {
  mergeOrderSummary,
  hasOrderDetails,
  LatestOrderRequest,
  orderDateRange,
  orderDate,
  ORDER_STAGES,
  stageLabel,
} from "@/lib/order-history";
import { lineAmount } from "@/lib/order-documents";
import { CartQuantityInput } from "@/components/pharmacy/CartQuantityInput";
import { PharmacyCreditRequest } from "@/components/credit/CreditAccountRequests";
import { WorkspaceGate } from "@/components/WorkspaceGate";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import {
  Search,
  ShoppingCart,
  Plus,
  Minus,
  Trash2,
  Package,
  ShieldCheck,
  Building2,
  MapPin,
  Pill,
  Printer,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
  SheetFooter,
} from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import { useSession } from "@/hooks/use-session";
import { businessKindLabel, businessKindNoun } from "@/lib/business-kind";
import { supabase } from "@/integrations/supabase/client";
import { canViewAccounting } from "@/lib/accounting";
import { formatGHS, timeAgo } from "@/lib/format";
import { createMarketplaceOrders } from "@/lib/order-actions";
import {
  isAwaitingOnlinePayment,
  onlinePaymentBlockedReason,
  payForOrder,
  useOnlinePayments,
  useReadySuppliers,
} from "@/lib/payments";
import { OnlinePaymentPanel } from "@/components/orders/OnlinePaymentPanel";
import { BillingPanel } from "@/components/billing/BillingPanel";
import { DashboardHeader, VerificationBanner } from "@/components/DashboardShell";
import { OtcOrderingNotice } from "@/components/OtcOrderingNotice";
import { StatusBadge, PaymentBadge, OrderTimeline } from "@/components/order-status";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { OrderPrintActions } from "@/components/order-print";
import { loadInvoiceNumbers } from "@/lib/invoice-numbers";
import { OrderActivityTimeline } from "@/components/orders/OrderActivityTimeline";
import { linkedOrderId } from "@/lib/notifications";
import { SupplyChangePanel } from "@/components/orders/SupplyChangePanel";
import { DeliveryCheckPanel } from "@/components/orders/DeliveryCheckPanel";
import {
  forDocument,
  loadOrderSupply,
  shownTotal,
  withSupply,
  type SupplyMap,
} from "@/lib/order-supply";
import { backorderBadge, type BackorderState } from "@/lib/order-backorder";
import type { PartyDetails } from "@/lib/order-documents";
import { SupplierComparison } from "@/components/pharmacy/SupplierComparison";
import { estimateGroup, type OrderTerms } from "@/lib/order-terms";
import { makePriceOf, type ProductRule } from "@/lib/product-discounts";
import {
  activeOverride,
  canUseCredit,
  dueInText,
  usesOverride,
  type CreditTerms,
} from "@/lib/credit-terms";
import {
  SETTLEMENT_LABELS,
  canChangeSettlement,
  effectiveSettlementMethod,
  settlementOptions,
  settlementSummary,
  type CreditAvailability,
  type SettlementMethod,
} from "@/lib/settlement";
import {
  CHECKOUT_CATEGORIES,
  ITEM_PURCHASE_CATEGORIES,
  purchaseCategoryBadgeClass,
  purchaseCategoryLabel,
  purchaseCategoryLabels,
  summarizeClassification,
  unclassifiedMessage,
  type ItemPurchaseCategory,
  type PurchaseCategory,
} from "@/lib/purchase-category";
import {
  ClassificationChangeDialog,
  type ClassificationTarget,
} from "@/components/pharmacy/ClassificationChangeDialog";
import {
  SettlementChangeDialog,
  type SettlementTarget,
} from "@/components/pharmacy/SettlementChangeDialog";
import { SavedCartsMenu } from "@/components/pharmacy/SavedCartsMenu";
import { useSavedCarts, type SavedCartsApi } from "@/hooks/use-saved-carts";
import { useOrderDrafts, type OrderDraft } from "@/hooks/use-order-drafts";
import { OrderDraftsPanel, RecallOrderButton } from "@/components/pharmacy/OrderDraftsPanel";
import {
  readCartRevisions,
  revisedOrderIdsFor,
  revisionStorageKey,
  type CartRevisions,
} from "@/lib/order-revision";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { AddToListMenu } from "@/components/pharmacy/AddToListMenu";
import { ReorderListsView } from "@/components/pharmacy/ReorderListsView";
import { DeliveryPanel } from "@/components/delivery/DeliveryPanel";
import { RequestReturnDialog } from "@/components/returns/RequestReturnDialog";
import { ReturnsPanel } from "@/components/returns/ReturnsPanel";
import { PharmacyStatements } from "@/components/statements/PharmacyStatements";
import { CreditPayablesPanel } from "@/components/pharmacy/CreditPayablesPanel";
import { ReorderReviewDialog } from "@/components/pharmacy/ReorderReviewDialog";
import { useReorderLists, type ReorderListsApi } from "@/hooks/use-reorder-lists";
import {
  groupOffersByMaster,
  mergeIntoCart,
  resolveLine,
  type CatalogueOffer,
  type ResolvedLine,
} from "@/lib/reorder";

export const Route = createFileRoute("/pharmacy")({
  head: () => ({
    meta: [
      { title: "Catalogue and orders — Drugxone" },
      { name: "description", content: "Browse medicines, compare prices, place orders." },
    ],
  }),
  component: PharmacyRoute,
});

type Product = {
  master_product_id: string;
  generic_name: string | null;
  strength: string | null;
  id: string;
  name: string;
  brand: string | null;
  category: string | null;
  form: string | null;
  pack_size: string | null;
  price_ghs: number;
  stock: number;
  minimum_order_quantity?: number | null;
  lead_time_days?: number | null;
  image_hue: number | null;
  wholesaler_id: string;
  wholesaler: {
    id: string;
    name: string;
    city: string | null;
    region: string | null;
    verification_status: string;
  } | null;
  customer_price_ghs?: number | null;
  customer_discount_percent?: number | null;
};

type MasterCatalogueEntry = {
  id: string;
  name: string;
  generic_name: string | null;
  strength: string | null;
  brand_name: string | null;
  dosage_form: string | null;
  pack_size: string | null;
  category: string | null;
  offers: Product[];
};

type CartItem = { productId: string; quantity: number };

type WholesalerSummary = {
  id: string;
  name: string;
  city: string | null;
  region: string | null;
  productCount: number;
  categoryCount: number;
  stockTotal: number;
  lowestPrice: number | null;
};

type OrderRow = {
  pharmacy_id: string;
  pharmacy?: PartyDetails;
  detailLoaded?: boolean;
  return_eligible?: boolean;
  return_deadline?: string;
  id: string;
  order_number: string;
  /** The wholesaler's invoice number, given on acceptance (absent for older orders). */
  invoice_number?: string | null;
  status:
    | "pending"
    | "accepted"
    | "picking"
    | "packed"
    | "ready_for_dispatch"
    | "dispatched"
    | "delivered"
    | "cancelled";
  total_ghs: number;
  effective_total_ghs?: number | null;
  has_open_amendment?: boolean;
  main_total_ghs?: number;
  backorder_state?: BackorderState;
  created_at: string;
  payment_method: "cod" | "paystack";
  payment_status: "unpaid" | "paid" | "refunded" | "failed";
  paystack_reference: string | null;
  accepted_at: string | null;
  picking_started_at: string | null;
  packed_at: string | null;
  ready_for_dispatch_at: string | null;
  dispatched_at: string | null;
  delivered_at: string | null;
  cancelled_at: string | null;
  paid_at: string | null;
  payment_confirmed_at: string | null;
  receipt_sent_at: string | null;
  receipt_sent_to: string | null;
  wholesaler: { name: string; city?: string | null; region?: string | null } | null;
  order_items: {
    id?: string;
    product_id?: string | null;
    product_name: string;
    catalog_details?: string | null;
    quantity: number;
    supplied_quantity?: number | null;
    unit_price_ghs: number;
    base_unit_price_ghs?: number | null;
    purchase_category?: PurchaseCategory | null;
  }[];
  item_count?: number;
  unit_count?: number;
  settlement_method?: string | null;
  is_credit_order?: boolean | null;
  subtotal_ghs?: number | null;
  discount_amount_ghs?: number | null;
  delivery_fee_ghs?: number | null;
  credit_due_date?: string | null;
  credit_due_basis?: string | null;
  credit_terms_days?: number | null;
  purchase_category?: PurchaseCategory | null;
  procurement_id?: string | null;
  procurement_reference?: string | null;
};

type OrderHistoryQuery = {
  page: number;
  search: string;
  status: string;
  payment: string;
  sort: string;
  range: string;
  from?: string;
  to?: string;
  wholesalerId: string;
  purchaseCategory: string;
};

function PharmacyDashboardContent() {
  const navigate = useNavigate();
  const { loading, user, business, businesses, roles } = useSession();
  const businessId = business?.id ?? null;
  const [cart, setCart] = useState<CartItem[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [productCache, setProductCache] = useState<Record<string, Product>>({});
  const [catalogueSearch, setCatalogueSearch] = useState("");
  const [catalogueCategory, setCatalogueCategory] = useState("all");
  const [catalogueSort, setCatalogueSort] = useState("relevance");
  const [catalogueWholesalerId, setCatalogueWholesalerId] = useState("all");
  const [catalogueLoading, setCatalogueLoading] = useState(false);
  const [catalogueHasMore, setCatalogueHasMore] = useState(false);
  const [catalogueCursor, setCatalogueCursor] = useState<{ name: string; id: string } | null>(null);
  const [catalogueTotals, setCatalogueTotals] = useState({
    medicines: 0,
    wholesalers: 0,
    categories: 0,
  });
  const [catalogueWholesalers, setCatalogueWholesalers] = useState<WholesalerSummary[]>([]);
  const catalogueRequest = useRef(0);
  const [discounts, setDiscounts] = useState<
    Record<
      string,
      {
        discount_type: string;
        discount_percent?: number;
        discount_amount?: number;
        minimum_order_value: number;
      }
    >
  >({});
  const [terms, setTerms] = useState<Record<string, OrderTerms>>({});
  const [productRules, setProductRules] = useState<ProductRule[]>([]);
  const [creditTerms, setCreditTerms] = useState<Record<string, CreditTerms>>({});
  const [orders, setOrders] = useState<OrderRow[]>([]);
  const [totalOrderCount, setTotalOrderCount] = useState(0);
  const [workspaceTotal, setWorkspaceTotal] = useState(0);
  const [orderCounts, setOrderCounts] = useState({
    active: 0,
    awaiting: 0,
    transit: 0,
    delivered: 0,
  });
  const [historySuppliers, setHistorySuppliers] = useState<Array<{ id: string; name: string }>>([]);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [ordersError, setOrdersError] = useState<string | null>(null);
  const orderRequests = useRef(new LatestOrderRequest());
  const currentBusiness = useRef(businessId);
  currentBusiness.current = businessId;
  const detailCache = useRef(new Map<string, OrderRow>());
  useEffect(() => {
    detailCache.current.clear();
    setOrders([]);
    setWorkspaceTotal(0);
    setTotalOrderCount(0);
    setOrderCounts({ active: 0, awaiting: 0, transit: 0, delivered: 0 });
  }, [businessId]);
  const validTab = (value: string | null) =>
    ["catalog", "lists", "orders", "returns", "statements", "credit", "billing"].includes(
      value ?? "",
    )
      ? value!
      : "catalog";
  const [activeTab, setActiveTab] = useState(() =>
    typeof window === "undefined"
      ? "catalog"
      : validTab(new URLSearchParams(window.location.search).get("tab")),
  );
  useEffect(() => {
    const restore = () =>
      setActiveTab(validTab(new URLSearchParams(window.location.search).get("tab")));
    window.addEventListener("popstate", restore);
    return () => window.removeEventListener("popstate", restore);
  }, []);
  const [placing, setPlacing] = useState(false);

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
    if (business && business.type !== "pharmacy") {
      navigate({ to: business.type === "wholesaler" ? "/wholesaler" : "/dashboard" });
      return;
    }
    if (business && business.verification_status === "rejected") {
      navigate({ to: "/onboarding" });
      return;
    }
  }, [loading, user, business, businesses, roles, navigate]);

  const debouncedCatalogueSearch = useDebouncedValue(catalogueSearch, 250);
  const loadCataloguePage = useCallback(
    async (cursor: { name: string; id: string } | null, append: boolean) => {
      if (loading || !user) return;
      const requestId = ++catalogueRequest.current;
      setCatalogueLoading(true);
      const { data, error } = await (supabase as any).rpc("search_marketplace_catalogue", {
        p_search: debouncedCatalogueSearch || null,
        p_category: catalogueCategory === "all" ? null : catalogueCategory,
        p_wholesaler_id: catalogueWholesalerId === "all" ? null : catalogueWholesalerId,
        p_cursor_name: cursor?.name ?? null,
        p_cursor_id: cursor?.id ?? null,
        p_limit: 50,
      });
      if (requestId !== catalogueRequest.current) return;
      if (error) {
        setCatalogueLoading(false);
        toast.error("Could not load the medicine catalogue. Please try again.");
        return;
      }
      if (!append) {
        const summaryResult = await (supabase as any).rpc("marketplace_catalogue_summary", {
          p_search: debouncedCatalogueSearch || null,
          p_category: catalogueCategory === "all" ? null : catalogueCategory,
          p_wholesaler_id: catalogueWholesalerId === "all" ? null : catalogueWholesalerId,
        });
        if (requestId !== catalogueRequest.current) return;
        if (!summaryResult.error && summaryResult.data) {
          setCatalogueTotals({
            medicines: Number(summaryResult.data.medicines ?? 0),
            wholesalers: Number(summaryResult.data.wholesalers ?? 0),
            categories: Number(summaryResult.data.categories ?? 0),
          });
          const details = Array.isArray(summaryResult.data.wholesaler_details)
            ? summaryResult.data.wholesaler_details
            : [];
          setCatalogueWholesalers(
            details.map((row: Record<string, unknown>) => ({
              id: String(row.id),
              name: String(row.name ?? "Wholesaler"),
              city: (row.city as string | null) ?? null,
              region: (row.region as string | null) ?? null,
              productCount: Number(row.product_count ?? 0),
              categoryCount: Number(row.category_count ?? 0),
              stockTotal: Number(row.stock_total ?? 0),
              lowestPrice: row.lowest_price == null ? null : Number(row.lowest_price),
            })),
          );
        }
      }
      const loadedProducts = (Array.isArray(data?.items) ? data.items : []) as Product[];
      setProducts((previous) => (append ? [...previous, ...loadedProducts] : loadedProducts));
      setProductCache((previous) => {
        const next = { ...previous };
        for (const product of loadedProducts) next[product.id] = product;
        return next;
      });
      const nextCursor =
        data?.next_cursor_name && data?.next_cursor_id
          ? { name: String(data.next_cursor_name), id: String(data.next_cursor_id) }
          : null;
      setCatalogueCursor(nextCursor);
      setCatalogueHasMore(Boolean(data?.has_more));
      const wholesalerIds = [...new Set(loadedProducts.map((p) => p.wholesaler_id))];
      if (wholesalerIds.length > 0) {
        const [discountsResult, termsResult] = await Promise.all([
          (supabase as any).rpc("get_my_customer_discounts", { p_wholesaler_ids: wholesalerIds }),
          (supabase as any).rpc("list_order_terms", { p_wholesaler_ids: wholesalerIds }),
        ]);
        if (requestId !== catalogueRequest.current) return;
        const discountRows = (
          Array.isArray(discountsResult.data) ? discountsResult.data : []
        ) as Array<{
          wholesaler_id: string;
          discount_type: string;
          discount_percent?: number;
          discount_amount?: number;
          minimum_order_value: number;
        }>;
        setDiscounts((previous) => ({
          ...previous,
          ...Object.fromEntries(discountRows.map((row) => [row.wholesaler_id, row])),
        }));
        setTerms((previous) => ({
          ...previous,
          ...Object.fromEntries(
            (Array.isArray(termsResult.data) ? (termsResult.data as OrderTerms[]) : []).map(
              (row) => [row.wholesaler_id, row],
            ),
          ),
        }));
      }
      setCatalogueLoading(false);
    },
    [catalogueCategory, catalogueWholesalerId, debouncedCatalogueSearch, loading, user],
  );

  useEffect(() => {
    setCatalogueCursor(null);
    void loadCataloguePage(null, false);
  }, [loadCataloguePage]);

  useEffect(() => {
    if (!businessId) return;
    let cancelled = false;
    void (supabase as any)
      .rpc("list_my_product_discounts", { p_pharmacy_id: businessId })
      .then(({ data }: { data: ProductRule[] | null }) => {
        if (!cancelled) setProductRules(Array.isArray(data) ? data : []);
      });
    void (supabase as any)
      .rpc("get_my_credit_terms", { p_pharmacy_id: businessId })
      .then(({ data }: { data: CreditTerms[] | null }) => {
        if (!cancelled)
          setCreditTerms(
            Object.fromEntries(
              (Array.isArray(data) ? data : []).map((row) => [row.wholesaler_id, row]),
            ),
          );
      });
    return () => {
      cancelled = true;
    };
  }, [businessId]);

  const loadOrders = useCallback(
    async (
      query: OrderHistoryQuery = {
        page: 1,
        search: "",
        status: "all",
        payment: "all",
        sort: "newest",
        range: "all",
        wholesalerId: "all",
        purchaseCategory: "all",
      },
    ) => {
      if (!businessId) return;
      const request = orderRequests.current.start();
      setOrdersLoading(true);
      setOrdersError(null);
      const { data, error } = await (supabase as any).rpc("list_pharmacy_orders_scoped", {
        p_pharmacy_id: businessId,
        p_page: query.page,
        p_page_size: 20,
        p_search: query.search || null,
        p_status: query.status === "all" ? null : query.status,
        p_payment_status: query.payment === "all" ? null : query.payment,
        p_sort: query.sort,
        p_range: query.range === "all" ? null : query.range,
        p_from: query.range === "custom" ? query.from : null,
        p_to: query.range === "custom" ? query.to : null,
        p_wholesaler_id: query.wholesalerId === "all" ? null : query.wholesalerId,
        p_purchase_category: query.purchaseCategory === "all" ? null : query.purchaseCategory,
      });
      if (!orderRequests.current.current(request) || currentBusiness.current !== businessId) return;
      setOrdersLoading(false);
      if (error) {
        setOrdersError(
          "We couldn't load your orders. Please retry. Your previous results are hidden.",
        );
        setOrders([]);
        toast.error("We couldn't load your orders. Please try again.");
        return;
      }
      let rows: Array<Record<string, unknown>> = Array.isArray(data?.orders) ? data.orders : [];
      // The order list returns invoice numbers once the database change is applied; before that
      // (or if its patch was skipped) read them separately.
      if (rows.length > 0 && !rows.some((row) => "invoice_number" in row)) {
        const numbers = await loadInvoiceNumbers(rows.map((row) => String(row.id)));
        if (currentBusiness.current !== businessId) return;
        rows = rows.map((row) => ({ ...row, invoice_number: numbers[String(row.id)] ?? null }));
      }
      setTotalOrderCount(Number(data?.total_count ?? 0));
      setWorkspaceTotal(Number(data?.workspace_total ?? 0));
      setOrderCounts(data?.counts ?? { active: 0, awaiting: 0, transit: 0, delivered: 0 });
      setHistorySuppliers(data?.suppliers ?? []);
      setOrders(
        rows.map((row: Record<string, unknown>) =>
          mergeOrderSummary<OrderRow>(row, detailCache.current.get(String(row.id))),
        ),
      );
    },
    [businessId],
  );

  const loadOrderDetail = useCallback(
    async (orderId: string, expectedItemCount?: number) => {
      const scope = businessId;
      const { data, error } = await (supabase as any).rpc("get_pharmacy_order_scoped", {
        p_pharmacy_id: scope,
        p_order_id: orderId,
      });
      if (currentBusiness.current !== scope) return null;
      if (error || !data?.order || data.order.pharmacy_id !== scope) {
        console.error("[Drugxone] get_pharmacy_order_detail failed", {
          orderId,
          error,
          response: data,
        });
        toast.error("We couldn't load this order. Please try again.");
        return null;
      }
      const detail = data.order as OrderRow & { items?: OrderRow["order_items"] };
      const items = Array.isArray(detail.items) ? detail.items : [];
      const hydrated = {
        ...detail,
        pharmacy: data.pharmacy,
        detailLoaded: true,
        order_items: items,
      };
      if (
        (expectedItemCount ?? hydrated.item_count ?? 0) > 0 &&
        hydrated.order_items.length === 0
      ) {
        console.error("[Drugxone] order detail returned no items", {
          orderId,
          expectedItemCount: expectedItemCount ?? hydrated.item_count,
          response: data,
        });
        toast.error(
          "Order details are incomplete. Please retry or contact support with the order reference.",
        );
        return null;
      }
      if (currentBusiness.current !== scope) return null;
      detailCache.current.set(orderId, hydrated);
      setOrders((current) =>
        current.some((order) => order.id === orderId)
          ? current.map((order) => (order.id === orderId ? { ...order, ...hydrated } : order))
          : [...current, hydrated],
      );
      return hydrated;
    },
    [businessId],
  );
  useEffect(() => {
    if (businessId && activeTab !== "orders") {
      void loadOrders();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [businessId]);

  const cachedProducts = useMemo(() => Object.values(productCache), [productCache]);
  const productMap = useMemo(
    () => Object.fromEntries(cachedProducts.map((p) => [p.id, p])),
    [cachedProducts],
  );
  const reorderLists = useReorderLists(businessId);
  const [returnOrder, setReturnOrder] = useState<{ id: string; order_number: string } | null>(null);
  const [returnsVersion, setReturnsVersion] = useState(0);
  const [reviewLines, setReviewLines] = useState<{ title: string; lines: ResolvedLine[] } | null>(
    null,
  );
  const offersByMaster = useMemo(
    () => groupOffersByMaster(cachedProducts as unknown as Array<CatalogueOffer>),
    [cachedProducts],
  );

  const addLinesToCart = (lines: Array<{ offer: { id: string }; quantity: number }>) => {
    const { cart: nextCart, added } = mergeIntoCart(
      cart,
      lines.map((line) => ({
        productId: line.offer.id,
        quantity: line.quantity,
        stock: productMap[line.offer.id]?.stock ?? 0,
      })),
    );
    setCart(nextCart);
    return added;
  };

  const reorderFromOrder = async (orderId: string, orderLabel: string) => {
    const { data, error } = await (supabase as any).rpc("get_order_reorder_lines", {
      p_order_id: orderId,
    });
    if (error || !Array.isArray(data)) {
      toast.error("We couldn't load this order to reorder it. Please try again.");
      return;
    }
    const lines = (
      data as Array<{
        master_product_id: string | null;
        product_name: string;
        quantity: number;
        wholesaler_id: string;
      }>
    ).map((row) =>
      resolveLine(
        {
          masterProductId: row.master_product_id,
          name: row.product_name,
          quantity: Number(row.quantity),
          preferredWholesalerId: row.wholesaler_id,
        },
        offersByMaster,
        discounts,
        makePriceOf(discounts, productRules),
      ),
    );
    setReviewLines({ title: `Reorder ${orderLabel}`, lines });
  };
  const approvedWholesalers = catalogueWholesalers;

  const addToCart = (productId: string) => {
    const product = productMap[productId];
    if (!product) {
      return;
    }

    if (product.stock <= 0) {
      toast.error(`${product.name} is currently out of stock.`);
      return;
    }

    let added = false;
    setCart((prev) => {
      const existing = prev.find((c) => c.productId === productId);
      if (existing) {
        if (existing.quantity >= product.stock) {
          return prev;
        }

        added = true;
        return prev.map((c) =>
          c.productId === productId ? { ...c, quantity: c.quantity + 1 } : c,
        );
      }

      added = true;
      return [
        ...prev,
        {
          productId,
          quantity: Math.min(
            Math.max(1, Number(product.minimum_order_quantity ?? 1)),
            product.stock,
          ),
        },
      ];
    });

    if (added) {
      toast.success("Added to cart");
      return;
    }

    toast.error(`Only ${product.stock} unit(s) of ${product.name} are available right now.`);
  };

  const updateQty = (productId: string, qty: number) => {
    const product = productMap[productId];
    if (qty <= 0) {
      setCart((prev) => prev.filter((c) => c.productId !== productId));
      return;
    }

    if (!product) {
      setCart((prev) => prev.filter((c) => c.productId !== productId));
      return;
    }

    const clampedQty = Math.min(qty, product.stock);
    if (clampedQty !== qty) {
      toast.error(`Only ${product.stock} unit(s) of ${product.name} are available right now.`);
    }

    setCart((prev) =>
      prev.map((c) => (c.productId === productId ? { ...c, quantity: clampedQty } : c)),
    );
  };

  const placeOrder = async (
    creditWholesalerIds: string[] = [],
    itemCategories: Record<string, ItemPurchaseCategory> = {},
    settlementMethods: Record<string, string> = {},
  ) => {
    if (!business) return false;
    if (business.staff_role === "assistant") {
      toast.error("Your role is view-only and cannot place orders.");
      return false;
    }
    if (business.verification_status !== "approved") {
      toast.error("Your business must be verified to place orders");
      return false;
    }
    if (cart.length === 0) {
      toast.error("Your cart is empty.");
      return false;
    }
    setPlacing(true);
    try {
      const wholesalersInCart = [
        ...new Set(
          cart
            .map((item) => productMap[item.productId]?.wholesaler_id)
            .filter((id): id is string => Boolean(id)),
        ),
      ];
      const revisedOrderIds = revisedOrderIdsFor(revisions, wholesalersInCart);
      const result = await createMarketplaceOrders({
        pharmacyId: business.id,
        items: cart.map((item) => ({
          productId: item.productId,
          quantity: item.quantity,
          category: itemCategories[item.productId],
        })),
        creditWholesalerIds,
        settlementMethods,
        ...(revisedOrderIds.length > 0 ? { revisedOrderIds } : {}),
      });
      if (Object.keys(revisions).length > 0) {
        setRevisions({});
        setRevisionCategories({});
        void orderDrafts.reload();
      }

      let procurementNote = "";
      if (result.orderCount > 1) {
        // Multiple wholesalers were involved: surface the shared procurement reference so the
        // pharmacy can see these orders are one purchasing action, not unrelated ones.
        const { data: procurement } = await (supabase as any)
          .from("procurements")
          .select("reference")
          .eq("pharmacy_id", business.id)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        if (procurement?.reference) procurementNote = ` · ${procurement.reference}`;
      }
      const orderWord = `${result.orderCount} order${result.orderCount > 1 ? "s" : ""}`;
      const methods = Object.values(settlementMethods);
      const allSame = methods.length > 0 && methods.every((method) => method === methods[0]);
      const paymentNote = allSame
        ? methods[0] === "credit"
          ? "on approved credit"
          : methods[0] === "pay_now"
            ? "awaiting online payment"
            : `${SETTLEMENT_LABELS[methods[0] as SettlementMethod] ?? "payment pending"}, payment pending`
        : "payment methods as chosen";
      toast.success(`Placed ${orderWord} (${paymentNote})${procurementNote}`);
      setCart([]);
      void loadOrders();
      // Online orders are placed but not paid: take the customer to pay (nothing is marked paid until the provider confirms it).
      if (result.awaitingPayment.length === 1) {
        toast.info("Taking you to the payment page…");
        const started = await payForOrder(result.awaitingPayment[0].orderId);
        if (!started.ok) toast.error(`${started.error} You can pay from your orders.`);
      } else if (result.awaitingPayment.length > 1) {
        toast.info(
          `${result.awaitingPayment.length} orders are waiting for online payment. Pay each one from your orders.`,
        );
      }
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to place order.";
      toast.error(message);
      return false;
    } finally {
      setPlacing(false);
    }
  };

  const cartCount = cart.reduce((sum, c) => sum + c.quantity, 0);
  const subtotal = cart.reduce((s, c) => {
    const p = productMap[c.productId];
    return s + (p ? Number(p.price_ghs) * c.quantity : 0);
  }, 0);
  const canPlaceOrders = business?.staff_role !== "assistant";
  const canOrder = business?.verification_status === "approved" && canPlaceOrders;
  const canEditLists = canOrder;

  // The pharmacy's single shared "in progress" cart, persisted so it survives a refresh, a closed
  // tab or a different device. Loaded once when the catalogue is ready; synced back (debounced)
  // whenever the cart changes. An empty cart clears the stored draft (see save_draft_cart).
  const savedCarts = useSavedCarts(businessId);
  const orderDrafts = useOrderDrafts(businessId);
  // Orders being changed in the cart (wholesaler id -> the order the new one replaces), kept in this browser.
  const [revisions, setRevisionsState] = useState<CartRevisions>({});
  const [revisionCategories, setRevisionCategories] = useState<
    Record<string, ItemPurchaseCategory>
  >({});
  useEffect(() => {
    if (!businessId || typeof window === "undefined") return;
    setRevisionsState(
      readCartRevisions(window.localStorage.getItem(revisionStorageKey(businessId))),
    );
  }, [businessId]);
  const setRevisions = (next: CartRevisions) => {
    setRevisionsState(next);
    if (!businessId || typeof window === "undefined") return;
    if (Object.keys(next).length === 0)
      window.localStorage.removeItem(revisionStorageKey(businessId));
    else window.localStorage.setItem(revisionStorageKey(businessId), JSON.stringify(next));
  };

  const openDraftInCart = async (draft: OrderDraft) => {
    const current = revisions[draft.wholesaler_id];
    if (current && current.orderId !== draft.source_order_id) {
      toast.error(
        `You are already changing order ${current.orderNumber} from ${draft.wholesaler_name}. Place it or remove its items from the cart first.`,
      );
      return;
    }
    const productIds = draft.items.map((item) => item.product_id);
    const client = supabase as unknown as LooseRpcClient;
    const { data, error } = await client.rpc("marketplace_offers_by_ids", {
      p_product_ids: productIds,
    });
    if (error) {
      toast.error("We couldn't load this draft's medicines. Please try again.");
      return;
    }
    const offers = (Array.isArray(data) ? data : []) as Product[];
    const loaded = Object.fromEntries(offers.map((offer) => [offer.id, offer]));
    setProductCache((previous) => ({ ...previous, ...loaded }));
    const [discountsResult, termsResult] = await Promise.all([
      client.rpc("get_my_customer_discounts", { p_wholesaler_ids: [draft.wholesaler_id] }),
      client.rpc("list_order_terms", { p_wholesaler_ids: [draft.wholesaler_id] }),
    ]);
    if (Array.isArray(discountsResult.data)) {
      setDiscounts((previous) => ({
        ...previous,
        ...Object.fromEntries(
          (
            discountsResult.data as Array<{
              wholesaler_id: string;
              discount_type: string;
              discount_percent?: number;
              discount_amount?: number;
              minimum_order_value: number;
            }>
          ).map((row) => [row.wholesaler_id, row]),
        ),
      }));
    }
    if (Array.isArray(termsResult.data)) {
      setTerms((previous) => ({
        ...previous,
        ...Object.fromEntries(
          (termsResult.data as OrderTerms[]).map((row) => [row.wholesaler_id, row]),
        ),
      }));
    }
    const { cart: nextCart, added } = mergeIntoCart(
      cart,
      draft.items.map((item) => ({
        productId: item.product_id,
        quantity: item.quantity,
        stock: loaded[item.product_id]?.stock ?? 0,
      })),
    );
    if (added === 0) {
      toast.error(
        `None of the medicines in order ${draft.source_order_number} can be ordered right now (out of stock or no longer listed).`,
      );
      return;
    }
    setCart(nextCart);
    setRevisions({
      ...revisions,
      [draft.wholesaler_id]: {
        orderId: draft.source_order_id,
        orderNumber: draft.source_order_number,
      },
    });
    setRevisionCategories((previous) => ({
      ...previous,
      ...Object.fromEntries(
        draft.items
          .filter((item) =>
            ITEM_PURCHASE_CATEGORIES.includes(item.purchase_category as ItemPurchaseCategory),
          )
          .map((item) => [item.product_id, item.purchase_category as ItemPurchaseCategory]),
      ),
    }));
    const short = draft.items.length - added;
    toast.success(
      `Order ${draft.source_order_number} is in your cart${short > 0 ? ` (${short} item${short === 1 ? "" : "s"} no longer available)` : ""}. Change it there, then place the order to send it again.`,
    );
  };
  const [draftReady, setDraftReady] = useState(false);
  const draftHydrated = useRef(false);
  const debouncedCart = useDebouncedValue(cart, 800);

  useEffect(() => {
    if (!businessId || products.length === 0 || draftHydrated.current) return;
    draftHydrated.current = true;
    void (supabase as any)
      .from("pharmacy_saved_carts")
      .select("pharmacy_saved_cart_items(product_id,quantity)")
      .eq("pharmacy_id", businessId)
      .is("name", null)
      .maybeSingle()
      .then(
        ({
          data,
        }: {
          data: {
            pharmacy_saved_cart_items: Array<{ product_id: string; quantity: number }>;
          } | null;
        }) => {
          const items = data?.pharmacy_saved_cart_items ?? [];
          if (items.length > 0) {
            const added = addLinesToCart(
              items.map((item) => ({ offer: { id: item.product_id }, quantity: item.quantity })),
            );
            if (added < items.length) {
              toast.info(
                `${items.length - added} item${items.length - added === 1 ? "" : "s"} from your saved cart ${items.length - added === 1 ? "is" : "are"} no longer available.`,
              );
            }
          }
          setDraftReady(true);
        },
      );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [businessId, products.length]);

  useEffect(() => {
    if (!businessId || !draftReady || !canPlaceOrders) return;
    const items = debouncedCart.map((item) => ({
      productId: item.productId,
      quantity: item.quantity,
      name: productMap[item.productId]?.name ?? "",
    }));
    void (supabase as any)
      .rpc("save_draft_cart", { p_pharmacy_id: businessId, p_items: items })
      .then(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedCart, businessId, draftReady, canPlaceOrders]);

  const resumeSavedCart = (
    items: Array<{ productId: string; quantity: number }>,
    label: string,
  ) => {
    const added = addLinesToCart(
      items.map((item) => ({ offer: { id: item.productId }, quantity: item.quantity })),
    );
    toast.success(
      added < items.length
        ? `Added ${added} of ${items.length} item${items.length === 1 ? "" : "s"} from "${label}". ${items.length - added} unavailable.`
        : `Added ${added} item${added === 1 ? "" : "s"} from "${label}".`,
    );
  };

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
          subtitle={`${businessKindLabel(business)} workspace`}
          showNav={false}
          isAdmin={roles.includes("admin")}
        />
        <main className="mx-auto max-w-3xl px-4 sm:px-6 lg:px-8 py-16">
          <Card className="p-8 text-center">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-warning/10">
              <Pill className="h-8 w-8 text-warning" />
            </div>
            <h2 className="mt-6 font-display text-2xl font-bold">Verification Pending</h2>
            <p className="mt-2 text-muted-foreground">
              Your {businessKindNoun(business)} registration is being reviewed by our admin team.
              You'll receive access once your license and details are verified.
            </p>
            <p className="mt-4 text-sm text-muted-foreground">
              This usually takes 1-2 business days. We'll notify you once approved.
            </p>
          </Card>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      <DashboardHeader
        subtitle={`${businessKindLabel(business)} workspace`}
        showNav={true}
        isAdmin={roles.includes("admin")}
        rightSlot={
          <CartSheet
            cart={cart}
            cartCount={cartCount}
            subtotal={subtotal}
            discounts={discounts}
            terms={terms}
            productRules={productRules}
            pharmacyId={business.id}
            canRequestCredit={business.staff_role === "owner" || business.staff_role === "manager"}
            onRefreshCredit={async () => {
              const { data, error } = await (supabase as any).rpc("get_my_credit_terms", {
                p_pharmacy_id: business.id,
              });
              if (error) {
                toast.error("Could not refresh credit terms.");
                return;
              }
              setCreditTerms(
                Object.fromEntries(
                  (data ?? []).map((term: CreditTerms) => [term.wholesaler_id, term]),
                ),
              );
            }}
            creditTerms={creditTerms}
            productMap={productMap}
            updateQty={updateQty}
            placeOrder={placeOrder}
            placing={placing}
            canPlaceOrders={canPlaceOrders}
            savedCarts={savedCarts}
            onResumeSavedCart={resumeSavedCart}
            revisions={revisions}
            presetCategories={revisionCategories}
          />
        }
      />
      <main className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-8">
        <div className="mb-6">
          <h1 className="font-display text-3xl font-bold">{business.name}</h1>
          <p className="mt-1 text-muted-foreground">
            {activeTab === "orders"
              ? "Track orders, review deliveries and view order documents."
              : activeTab === "returns"
                ? "Track return requests and supplier decisions."
                : "Browse the catalog and order from verified wholesalers across Ghana."}
          </p>
          <p className="mt-2 text-sm text-muted-foreground">
            {approvedWholesalers.length > 0
              ? `${approvedWholesalers.length} approved wholesaler${approvedWholesalers.length > 1 ? "s are" : " is"} available for comparison right now.`
              : "Approved wholesalers will appear here as soon as they finish onboarding."}
          </p>
        </div>

        <VerificationBanner business={business} />
        <OtcOrderingNotice business={business} />

        <RequestReturnDialog
          order={returnOrder}
          onClose={() => setReturnOrder(null)}
          onDone={() => setReturnsVersion((value) => value + 1)}
        />

        <ReorderReviewDialog
          title={reviewLines?.title ?? ""}
          lines={reviewLines?.lines ?? null}
          canOrder={canOrder}
          onClose={() => setReviewLines(null)}
          onConfirm={(lines) => {
            const added = addLinesToCart(
              lines
                .filter((line) => line.status !== "unavailable" && line.offer)
                .map((line) => ({ offer: line.offer!, quantity: line.quantity })),
            );
            const unavailable = lines.filter((line) => line.status === "unavailable").length;
            toast.success(
              unavailable > 0
                ? `Added ${added} of ${lines.length} products to your cart. ${unavailable} unavailable.`
                : `Added ${added} product${added === 1 ? "" : "s"} to your cart.`,
            );
            setReviewLines(null);
          }}
        />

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
            <TabsTrigger value="catalog">
              Catalog ({approvedWholesalers.length} wholesaler
              {approvedWholesalers.length === 1 ? "" : "s"})
            </TabsTrigger>
            <TabsTrigger value="lists">Reorder lists ({reorderLists.lists.length})</TabsTrigger>
            <TabsTrigger value="orders">My orders ({workspaceTotal})</TabsTrigger>
            <TabsTrigger value="returns">Returns</TabsTrigger>
            <TabsTrigger value="statements">Statements</TabsTrigger>
            {canViewAccounting("pharmacy", business.staff_role) && (
              <TabsTrigger value="credit">Credit</TabsTrigger>
            )}
            {["owner", "manager", "finance", "accountant"].includes(business.staff_role ?? "") && (
              <TabsTrigger value="billing">Billing</TabsTrigger>
            )}
          </TabsList>

          <TabsContent value="catalog">
            <CatalogView
              products={products}
              discounts={discounts}
              wholesalers={approvedWholesalers}
              query={catalogueSearch}
              category={catalogueCategory}
              sort={catalogueSort}
              wholesalerId={catalogueWholesalerId}
              loading={catalogueLoading}
              hasMore={catalogueHasMore}
              totalMedicines={catalogueTotals.medicines}
              totalWholesalers={catalogueTotals.wholesalers}
              totalCategories={catalogueTotals.categories}
              onQueryChange={setCatalogueSearch}
              onCategoryChange={setCatalogueCategory}
              onSortChange={setCatalogueSort}
              onWholesalerChange={setCatalogueWholesalerId}
              onLoadMore={() => {
                if (catalogueCursor) void loadCataloguePage(catalogueCursor, true);
              }}
              addToCart={addToCart}
              canOrder={canOrder}
              canEditLists={canEditLists}
              reorderLists={reorderLists}
              terms={terms}
              productRules={productRules}
            />
          </TabsContent>
          <TabsContent value="lists">
            <ReorderListsView
              api={reorderLists}
              products={cachedProducts as unknown as Array<CatalogueOffer>}
              discounts={discounts}
              productRules={productRules}
              canEdit={canEditLists}
              canOrder={canOrder}
              onAddLines={addLinesToCart}
            />
          </TabsContent>
          <TabsContent value="returns">
            <ReturnsPanel
              businessId={business.id}
              side="pharmacy"
              canProcess={canOrder}
              canManage={false}
              refreshKey={returnsVersion}
            />
          </TabsContent>
          <TabsContent value="statements">
            <PharmacyStatements pharmacyId={business.id} wholesalers={approvedWholesalers} />
          </TabsContent>
          {canViewAccounting("pharmacy", business.staff_role) && (
            <TabsContent value="credit">
              <CreditPayablesPanel pharmacyId={business.id} />
            </TabsContent>
          )}
          {["owner", "manager", "finance", "accountant"].includes(business.staff_role ?? "") && (
            <TabsContent value="billing">
              <BillingPanel businessId={business.id} />
            </TabsContent>
          )}
          <TabsContent value="orders">
            <OrderDraftsPanel
              drafts={orderDrafts.drafts}
              canEdit={canOrder}
              onOpen={openDraftInCart}
              onDiscard={orderDrafts.discard}
            />
            <OrdersView
              key={businessId}
              orders={orders.filter((order) => order.pharmacy_id === businessId)}
              counts={orderCounts}
              loading={ordersLoading}
              error={ordersError}
              totalCount={totalOrderCount}
              loadOrders={loadOrders}
              loadOrderDetail={loadOrderDetail}
              wholesalers={historySuppliers}
              onReorder={canOrder ? reorderFromOrder : undefined}
              onRecall={canOrder ? orderDrafts.recall : undefined}
              onEditCancelled={canOrder ? orderDrafts.draftFromCancelled : undefined}
              onRequestReturn={
                canOrder ? (id, label) => setReturnOrder({ id, order_number: label }) : undefined
              }
              canReclassify={["owner", "manager", "accountant"].includes(
                business?.staff_role ?? "",
              )}
              canChangePayment={["owner", "manager", "cashier", "accountant"].includes(
                business?.staff_role ?? "",
              )}
              canRespondToSupply={["owner", "manager", "cashier"].includes(
                business?.staff_role ?? "",
              )}
            />
          </TabsContent>
        </Tabs>
      </main>
    </div>
  );
}

/** The few untyped RPCs the draft loader calls (they are not in the generated database types). */
type LooseRpcClient = {
  rpc: (
    fn: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
};

/**
 * An order the buyer may call back: not accepted yet and with no online payment made. The database checks this
 * again (and also refuses quotation orders and payments still in progress), so this only hides the button.
 */
function canCallBack(order: OrderRow) {
  return order.status === "pending" && order.payment_status === "unpaid";
}

/** Sends the customer to the provider's page to pay for an online order that is still unpaid. */
function PayNowButton({ orderId }: { orderId: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      type="button"
      size="sm"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        const result = await payForOrder(orderId);
        if (!result.ok) {
          toast.error(result.error);
          setBusy(false);
        }
      }}
    >
      {busy ? "Opening payment page…" : "Pay now"}
    </Button>
  );
}

function CartSheet({
  cart,
  cartCount,
  subtotal,
  discounts,
  terms,
  productRules,
  creditTerms,
  pharmacyId,
  canRequestCredit,
  onRefreshCredit,
  productMap,
  updateQty,
  placeOrder,
  placing,
  canPlaceOrders,
  savedCarts,
  onResumeSavedCart,
  revisions = {},
  presetCategories = {},
}: {
  cart: CartItem[];
  cartCount: number;
  subtotal: number;
  discounts: Record<
    string,
    {
      discount_type: string;
      discount_percent?: number;
      discount_amount?: number;
      minimum_order_value: number;
    }
  >;
  terms: Record<string, OrderTerms>;
  productRules: ProductRule[];
  creditTerms: Record<string, CreditTerms>;
  pharmacyId: string;
  canRequestCredit: boolean;
  onRefreshCredit: () => void;
  productMap: Record<string, Product>;
  updateQty: (id: string, qty: number) => void;
  placeOrder: (
    creditWholesalerIds?: string[],
    itemCategories?: Record<string, ItemPurchaseCategory>,
    settlementMethods?: Record<string, string>,
  ) => Promise<boolean>;
  placing: boolean;
  canPlaceOrders: boolean;
  savedCarts: SavedCartsApi;
  onResumeSavedCart: (items: Array<{ productId: string; quantity: number }>, label: string) => void;
  /** Wholesaler id -> the order being changed and sent again. */
  revisions?: CartRevisions;
  /** NHIS / cash classification carried over from a draft, used until the user picks another. */
  presetCategories?: Record<string, ItemPurchaseCategory>;
}) {
  const onlinePayments = useOnlinePayments();
  const [open, setOpen] = useState(false);
  const [settlementChoice, setSettlementChoice] = useState<Record<string, SettlementMethod>>({});
  const [itemCategories, setItemCategories] = useState<Record<string, ItemPurchaseCategory>>({});
  useEffect(() => {
    if (Object.keys(presetCategories).length === 0) return;
    setItemCategories((previous) => ({ ...presetCategories, ...previous }));
  }, [presetCategories]);
  const items = cart
    .map((c) => ({ p: productMap[c.productId], qty: c.quantity }))
    .filter((x) => x.p);

  const grouped = items.reduce<Record<string, typeof items>>((acc, it) => {
    const key = it.p!.wholesaler_id;
    (acc[key] ??= []).push(it);
    return acc;
  }, {});

  const readySuppliers = useReadySuppliers(Object.keys(grouped));

  const estimates = Object.fromEntries(
    Object.entries(grouped).map(([wid, group]) => [
      wid,
      estimateGroup(
        group.map((it) => ({ price_ghs: it.p!.price_ghs, quantity: it.qty, product_id: it.p!.id })),
        discounts[wid],
        terms[wid],
        productRules,
      ),
    ]),
  );
  const cartTotal = Object.values(estimates).reduce((sum, estimate) => sum + estimate.total, 0);
  const cartDelivery = Object.values(estimates).reduce(
    (sum, estimate) => sum + estimate.deliveryFee,
    0,
  );
  const belowMinimum = Object.entries(estimates).filter(([, estimate]) => !estimate.minimumMet);

  // Each line's estimated value after discounts: the supplier's discounted goods total, shared out
  // by each line's share of the undiscounted value. Display only; the database computes the real
  // figures and derives the order's category from the lines it saves.
  const classification = summarizeClassification(
    Object.entries(grouped).flatMap(([wid, group]) => {
      const baseTotal = group.reduce((sum, it) => sum + Number(it.p!.price_ghs) * it.qty, 0);
      const factor = baseTotal > 0 ? estimates[wid].goods / baseTotal : 1;
      return group.map((it) => ({
        id: it.p!.id,
        amount: Number(it.p!.price_ghs) * it.qty * factor,
        category: itemCategories[it.p!.id],
      }));
    }),
  );
  // Payment method per supplier (default cash on delivery). Choosing credit is only valid while the
  // order fits the approved line; if the cart grows past it, placing is blocked with a message
  // rather than quietly switching the order to another method.
  const methodFor = (wid: string): SettlementMethod => settlementChoice[wid] ?? "cod";
  const creditStatus = (wid: string) => creditTerms[wid]?.status ?? "active";
  const creditUsable = (wid: string) =>
    creditStatus(wid) === "active" && canUseCredit(creditTerms[wid], estimates[wid].total);
  const creditBlocked = (wid: string) =>
    methodFor(wid) === "credit" && Boolean(creditTerms[wid]) && !creditUsable(wid);
  const creditAvailability = (wid: string): CreditAvailability =>
    !creditTerms[wid]
      ? { state: "none" }
      : creditStatus(wid) === "suspended"
        ? { state: "suspended" }
        : creditStatus(wid) === "scheduled"
          ? {
              state: "scheduled",
              startsLabel: creditTerms[wid].starts_on
                ? new Date(creditTerms[wid].starts_on!).toLocaleDateString("en-GB", {
                    day: "2-digit",
                    month: "short",
                    year: "numeric",
                  })
                : "a later date",
            }
          : creditStatus(wid) === "blocked"
            ? { state: "blocked" }
            : creditUsable(wid)
              ? { state: "available" }
              : {
                  state: "insufficient",
                  availableLabel: formatGHS(creditTerms[wid].available_ghs),
                };
  const anyCreditBlocked = Object.keys(grouped).some(creditBlocked);
  const setAllCategories = (category: ItemPurchaseCategory) =>
    setItemCategories(Object.fromEntries(items.map((it) => [it.p!.id, category])));
  const jumpToUnclassified = () => {
    const target = document.getElementById(`cart-line-class-${classification.unclassified.ids[0]}`);
    target?.scrollIntoView({ block: "center", behavior: "smooth" });
    target?.focus();
  };

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button variant="hero" size="sm" className="relative">
          <ShoppingCart className="h-4 w-4" /> Cart
          {cartCount > 0 && (
            <span className="absolute -right-1.5 -top-1.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-bold text-accent-foreground ring-2 ring-background">
              {cartCount}
            </span>
          )}
        </Button>
      </SheetTrigger>
      <SheetContent className="flex w-full flex-col sm:max-w-md">
        <SheetHeader>
          <SheetTitle>Your cart</SheetTitle>
          <SheetDescription>Review your items before placing your order.</SheetDescription>
        </SheetHeader>
        <div className="flex justify-end">
          <SavedCartsMenu
            savedCarts={savedCarts}
            cartItems={items.map((it) => ({
              productId: it.p!.id,
              quantity: it.qty,
              name: it.p!.name,
            }))}
            canSave={canPlaceOrders}
            onResume={onResumeSavedCart}
          />
        </div>
        {items.length > 0 && (
          <div className="space-y-2 rounded-xl border border-border p-3">
            <div className="text-sm font-medium">Classify each item as NHIS or Cash</div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-muted-foreground">Set all items to:</span>
              {CHECKOUT_CATEGORIES.map((key) => (
                <Button
                  key={key}
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setAllCategories(key)}
                >
                  {purchaseCategoryLabels[key]}
                </Button>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">
              Then change individual items below. One supplier order can mix NHIS and Cash items.
            </p>
          </div>
        )}
        {items.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center text-center">
            <div className="flex h-16 w-16 items-center justify-center rounded-full bg-muted">
              <ShoppingCart className="h-7 w-7 text-muted-foreground" />
            </div>
            <p className="mt-4 font-medium">Your cart is empty</p>
            <p className="mt-1 text-sm text-muted-foreground">Add medicines from the catalog.</p>
          </div>
        ) : (
          <>
            <div className="flex-1 overflow-y-auto py-4 pr-1 space-y-5">
              {Object.entries(grouped).map(([wid, group]) => (
                <div key={wid}>
                  <div className="mb-2 flex items-center gap-2 text-xs font-medium text-muted-foreground">
                    <Package className="h-3.5 w-3.5" />
                    {group[0].p!.wholesaler?.name ?? "Wholesaler"}
                    {revisions[wid] && (
                      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-900/40 dark:text-amber-200">
                        Replaces order {revisions[wid].orderNumber}
                      </span>
                    )}
                  </div>
                  <div className="space-y-2">
                    {group.map((it) => (
                      <div key={it.p!.id} className="space-y-2 rounded-xl border border-border p-3">
                        <div className="flex items-center gap-3">
                          <div
                            className="h-12 w-12 shrink-0 rounded-lg"
                            style={{
                              background: `linear-gradient(135deg, oklch(0.85 0.08 ${it.p!.image_hue ?? 200}), oklch(0.7 0.13 ${it.p!.image_hue ?? 200}))`,
                            }}
                          />
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-sm font-medium">{it.p!.name}</div>
                            <div className="text-xs text-muted-foreground">
                              {formatGHS(it.p!.price_ghs)} · {it.p!.pack_size ?? "—"}
                            </div>
                          </div>
                          <div className="flex items-center gap-1">
                            <Button
                              variant="outline"
                              size="icon"
                              className="h-7 w-7"
                              aria-label={`Decrease quantity for ${it.p!.name}`}
                              onClick={() => updateQty(it.p!.id, it.qty - 1)}
                            >
                              <Minus className="h-3 w-3" />
                            </Button>
                            <CartQuantityInput
                              quantity={it.qty}
                              productName={it.p!.name}
                              onChange={(quantity) => updateQty(it.p!.id, quantity)}
                            />
                            <Button
                              variant="outline"
                              size="icon"
                              className="h-7 w-7"
                              aria-label={`Increase quantity for ${it.p!.name}`}
                              onClick={() => updateQty(it.p!.id, it.qty + 1)}
                            >
                              <Plus className="h-3 w-3" />
                            </Button>
                          </div>
                          <button
                            onClick={() => updateQty(it.p!.id, 0)}
                            className="text-muted-foreground hover:text-destructive"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                        <Select
                          value={itemCategories[it.p!.id] ?? ""}
                          onValueChange={(value) =>
                            setItemCategories((current) => ({
                              ...current,
                              [it.p!.id]: value as ItemPurchaseCategory,
                            }))
                          }
                        >
                          <SelectTrigger
                            id={`cart-line-class-${it.p!.id}`}
                            className={`h-8 text-xs ${itemCategories[it.p!.id] ? "" : "border-destructive"}`}
                            aria-label={`Classification for ${it.p!.name}`}
                            aria-invalid={!itemCategories[it.p!.id]}
                          >
                            <SelectValue placeholder="Required: choose NHIS or Cash" />
                          </SelectTrigger>
                          <SelectContent>
                            {CHECKOUT_CATEGORIES.map((key) => (
                              <SelectItem key={key} value={key}>
                                {purchaseCategoryLabels[key]}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    ))}
                  </div>
                  <div className="mt-2 space-y-1 rounded-lg bg-muted/40 p-2 text-xs">
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">
                        Goods (estimated, after discounts)
                      </span>
                      <span>{formatGHS(estimates[wid].goods)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-muted-foreground">Delivery</span>
                      <span>
                        {estimates[wid].deliveryFee > 0
                          ? formatGHS(estimates[wid].deliveryFee)
                          : terms[wid] && Number(terms[wid].delivery_fee_ghs) > 0
                            ? "Free"
                            : "None"}
                      </span>
                    </div>
                    {!estimates[wid].minimumMet && (
                      <div role="alert" className="font-medium text-destructive">
                        Add {formatGHS(estimates[wid].shortfall)} more to order from{" "}
                        {group[0].p!.wholesaler?.name ?? "this wholesaler"} (minimum{" "}
                        {formatGHS(terms[wid].min_order_value_ghs)}).
                      </div>
                    )}
                    {estimates[wid].freeDeliveryRemaining !== null && estimates[wid].minimumMet && (
                      <div className="text-success">
                        Add {formatGHS(estimates[wid].freeDeliveryRemaining!)} more for free
                        delivery.
                      </div>
                    )}
                    <div className="mt-2 space-y-1.5 border-t border-border pt-2">
                      <label htmlFor={`settlement-${wid}`} className="font-medium">
                        Payment method
                      </label>
                      <Select
                        value={methodFor(wid)}
                        onValueChange={(value) =>
                          setSettlementChoice((current) => ({
                            ...current,
                            [wid]: value as SettlementMethod,
                          }))
                        }
                      >
                        <SelectTrigger id={`settlement-${wid}`} className="h-8 text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {settlementOptions(creditAvailability(wid), {
                            onlinePayments: onlinePayments.enabled,
                            onlineBlockedReason: onlinePaymentBlockedReason({
                              supplierReady: readySuppliers.has(wid),
                              total: estimates[wid].total,
                              maxOrderGhs: onlinePayments.maxOrderGhs,
                            }),
                          }).map((option) => (
                            <SelectItem
                              key={option.value}
                              value={option.value}
                              disabled={option.disabled}
                            >
                              {option.label}
                              {option.reason ? ` (${option.reason})` : ""}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {canRequestCredit && (
                        <PharmacyCreditRequest
                          pharmacyId={pharmacyId}
                          wholesalerId={wid}
                          amount={estimates[wid].total}
                          restricted={creditStatus(wid) !== "active"}
                          onApproved={onRefreshCredit}
                        />
                      )}
                      {methodFor(wid) === "cod" && (
                        <p className="text-muted-foreground">
                          Pay the supplier when the order is delivered.
                        </p>
                      )}
                      {methodFor(wid) === "pay_now" && (
                        <p className="text-muted-foreground">
                          You will pay online right after checkout
                          {onlinePayments.mode === "test"
                            ? " (test mode: no real money moves)"
                            : ""}
                          . The supplier is told once the payment is confirmed, and the order is
                          held for you until then.
                        </p>
                      )}
                      {["bank_transfer", "momo", "cheque", "other"].includes(methodFor(wid)) && (
                        <p className="text-muted-foreground">
                          Choosing this doesn&apos;t pay the supplier. The order stays unpaid until
                          the payment is recorded.
                        </p>
                      )}
                      {methodFor(wid) === "credit" && creditUsable(wid) && (
                        <p className="text-muted-foreground">
                          {dueInText(
                            creditTerms[wid].payment_terms_days,
                            creditTerms[wid].due_basis,
                          )}{" "}
                          · {formatGHS(creditTerms[wid].available_ghs)} available
                        </p>
                      )}
                      {methodFor(wid) === "credit" &&
                        usesOverride(creditTerms[wid], estimates[wid].total) && (
                          <p role="status" className="text-muted-foreground">
                            This order is above your credit limit. It will use the supplier's
                            one-time approval (up to{" "}
                            {formatGHS(activeOverride(creditTerms[wid])?.maxOrderGhs ?? 0)}, valid
                            until{" "}
                            {new Date(
                              activeOverride(creditTerms[wid])?.expiresAt ?? "",
                            ).toLocaleDateString("en-GB")}
                            ). Your next credit order is checked against the normal limit again.
                          </p>
                        )}
                      {creditBlocked(wid) && (
                        <p role="alert" className="text-destructive">
                          {creditStatus(wid) === "active"
                            ? `Only ${formatGHS(creditTerms[wid].available_ghs)} of approved credit is left for this order. Choose another payment method or reduce the order.`
                            : creditStatus(wid) === "scheduled"
                              ? "Credit with this supplier hasn't started yet. Choose another payment method."
                              : `This supplier has ${creditStatus(wid)} your credit. Choose another payment method.`}
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
            <SheetFooter className="border-t border-border pt-4">
              <div className="w-full space-y-4">
                <div className="flex items-center justify-between text-sm">
                  <span className="text-muted-foreground">Estimated delivery</span>
                  <span className="font-medium">
                    {cartDelivery > 0 ? formatGHS(cartDelivery) : "None"}
                  </span>
                </div>
                <div className="flex items-center justify-between text-sm">
                  <span className="text-muted-foreground">Estimated total</span>
                  <span className="font-semibold">{formatGHS(cartTotal || subtotal)}</span>
                </div>
                {!canPlaceOrders && (
                  <div className="text-xs text-muted-foreground">
                    Your access is view-only. Ask the business owner for cashier or manager access
                    to place orders.
                  </div>
                )}
                <div
                  className="space-y-1.5 rounded-lg border border-border p-3 text-sm"
                  aria-label="Purchase classification summary"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">Purchase classification</span>
                    {classification.label && (
                      <Badge variant="outline">{classification.label}</Badge>
                    )}
                  </div>
                  {CHECKOUT_CATEGORIES.map(
                    (key) =>
                      classification.byCategory[key].lines > 0 && (
                        <div key={key} className="flex justify-between text-xs">
                          <span className="text-muted-foreground">
                            {purchaseCategoryLabels[key]} · {classification.byCategory[key].lines}{" "}
                            product line{classification.byCategory[key].lines === 1 ? "" : "s"}
                          </span>
                          <span>{formatGHS(classification.byCategory[key].amount)}</span>
                        </div>
                      ),
                  )}
                  {classification.unclassified.lines > 0 && (
                    <div
                      role="alert"
                      className="flex items-center justify-between gap-2 rounded-md bg-destructive/10 p-2 text-xs"
                    >
                      <span className="font-medium text-destructive">
                        {unclassifiedMessage(classification.unclassified.lines)}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={jumpToUnclassified}
                      >
                        Show me
                      </Button>
                    </div>
                  )}
                  <div className="flex justify-between border-t border-border pt-1.5 text-xs font-medium">
                    <span>Goods (estimated)</span>
                    <span>{formatGHS(classification.total)}</span>
                  </div>
                </div>
                <Button
                  variant="hero"
                  size="lg"
                  className="w-full"
                  disabled={
                    placing ||
                    !canPlaceOrders ||
                    belowMinimum.length > 0 ||
                    classification.unclassified.lines > 0 ||
                    anyCreditBlocked
                  }
                  onClick={async () => {
                    const settlementMethods = Object.fromEntries(
                      Object.keys(grouped).map((wid) => [wid, methodFor(wid)]),
                    ) as Record<string, SettlementMethod>;
                    const creditWholesalerIds = Object.keys(grouped).filter(
                      (wid) => settlementMethods[wid] === "credit",
                    );
                    const resolvedCategories = Object.fromEntries(
                      items
                        .map((it) => [it.p!.id, itemCategories[it.p!.id]])
                        .filter(([, category]) => Boolean(category)),
                    ) as Record<string, ItemPurchaseCategory>;
                    const placed = await placeOrder(
                      creditWholesalerIds,
                      resolvedCategories,
                      settlementMethods,
                    );
                    if (placed) {
                      setOpen(false);
                      setSettlementChoice({});
                      setItemCategories({});
                    }
                  }}
                >
                  {placing
                    ? "Placing…"
                    : belowMinimum.length > 0
                      ? "Minimum order not reached"
                      : `Place order · ${formatGHS(cartTotal || subtotal)}`}
                </Button>
              </div>
            </SheetFooter>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

function CatalogView({
  products,
  discounts,
  wholesalers,
  query,
  category,
  sort,
  wholesalerId,
  loading,
  hasMore,
  totalMedicines,
  totalWholesalers,
  totalCategories,
  onQueryChange,
  onCategoryChange,
  onSortChange,
  onWholesalerChange,
  onLoadMore,
  addToCart,
  canOrder,
  canEditLists,
  reorderLists,
  terms,
  productRules,
}: {
  products: Product[];
  discounts: Record<
    string,
    {
      discount_type: string;
      discount_percent?: number;
      discount_amount?: number;
      minimum_order_value: number;
    }
  >;
  wholesalers: WholesalerSummary[];
  query: string;
  category: string;
  sort: string;
  wholesalerId: string;
  loading: boolean;
  hasMore: boolean;
  totalMedicines: number;
  totalWholesalers: number;
  totalCategories: number;
  onQueryChange: (value: string) => void;
  onCategoryChange: (value: string) => void;
  onSortChange: (value: string) => void;
  onWholesalerChange: (value: string) => void;
  onLoadMore: () => void;
  addToCart: (id: string) => void;
  canOrder: boolean;
  canEditLists: boolean;
  reorderLists: ReorderListsApi;
  terms: Record<string, OrderTerms>;
  productRules: ProductRule[];
}) {
  const availableCategories = useMemo(
    () =>
      [
        ...new Set(
          products
            .map((product) => product.category)
            .filter((value): value is string => Boolean(value)),
        ),
      ].sort((a, b) => a.localeCompare(b)),
    [products],
  );

  const filtered = useMemo(() => {
    return sort === "name" ? [...products].sort((a, b) => a.name.localeCompare(b.name)) : products;
  }, [sort, products]);

  const groupedProducts = useMemo(() => {
    const groups = new Map<string, Product[]>();
    for (const product of filtered) {
      const offers = groups.get(product.master_product_id) ?? [];
      offers.push(product);
      groups.set(product.master_product_id, offers);
    }
    return [...groups.values()];
  }, [filtered]);

  return (
    <div>
      <div className="mb-6 grid gap-4 md:grid-cols-3">
        <Card className="p-5">
          <div className="text-xs uppercase tracking-wider text-muted-foreground">
            Approved Wholesalers
          </div>
          <div className="mt-2 font-display text-3xl font-bold">{totalWholesalers}</div>
          <p className="mt-2 text-sm text-muted-foreground">
            Verified suppliers currently live in the marketplace.
          </p>
        </Card>
        <Card className="p-5">
          <div className="text-xs uppercase tracking-wider text-muted-foreground">Medicines</div>
          <div className="mt-2 font-display text-3xl font-bold">{totalMedicines}</div>
          <p className="mt-2 text-sm text-muted-foreground">
            Medicines grouped across verified suppliers.
          </p>
        </Card>
        <Card className="p-5">
          <div className="text-xs uppercase tracking-wider text-muted-foreground">Categories</div>
          <div className="mt-2 font-display text-3xl font-bold">{totalCategories}</div>
          <p className="mt-2 text-sm text-muted-foreground">
            Therapeutic groups represented in the current catalog.
          </p>
        </Card>
      </div>

      <Card className="p-4 mb-6 shadow-soft">
        <div className="flex flex-col gap-3 lg:flex-row">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              placeholder="Search drug, brand, category…"
              value={query}
              onChange={(e) => onQueryChange(e.target.value)}
              className="pl-9"
            />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:flex">
            <Select value={category} onValueChange={onCategoryChange}>
              <SelectTrigger className="lg:w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All categories</SelectItem>
                {availableCategories.map((c) => (
                  <SelectItem key={c} value={c}>
                    {c}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <SearchableSelect
              options={[
                {
                  value: "all",
                  label: `All wholesalers (${totalWholesalers})`,
                  keywords: ["all", "all wholesalers", "marketplace", "everyone"],
                  searchText: `all wholesalers ${wholesalers.length}`,
                },
                ...wholesalers.map((wholesaler) => {
                  const location =
                    [wholesaler.city, wholesaler.region].filter(Boolean).join(", ") ||
                    "Location pending";

                  return {
                    value: wholesaler.id,
                    label: wholesaler.name,
                    description: `${location} · ${wholesaler.productCount} product${wholesaler.productCount === 1 ? "" : "s"}`,
                    keywords: [
                      wholesaler.name,
                      wholesaler.city ?? "",
                      wholesaler.region ?? "",
                      String(wholesaler.productCount),
                    ],
                    searchText: `${wholesaler.name} ${location}`,
                  };
                }),
              ]}
              value={wholesalerId}
              onValueChange={onWholesalerChange}
              placeholder={`All wholesalers (${totalWholesalers})`}
              searchPlaceholder="Search wholesalers..."
              emptyLabel="No wholesaler found."
            />
            <Select value={sort} onValueChange={onSortChange}>
              <SelectTrigger className="lg:w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="relevance">Relevance</SelectItem>
                <SelectItem value="name">Name A–Z</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="mt-4 text-sm text-muted-foreground">
          Showing {groupedProducts.length} of {totalMedicines} medicine
          {totalMedicines === 1 ? "" : "s"} from {totalWholesalers} wholesaler
          {totalWholesalers === 1 ? "" : "s"}. Use search or Load more to browse the full result
          set.
        </div>
      </Card>

      {filtered.length === 0 ? (
        <Card className="p-12 text-center">
          <p className="text-muted-foreground">
            {products.length === 0
              ? "No products yet — wholesalers are still being onboarded. Check back soon."
              : "No products match your filters."}
          </p>
        </Card>
      ) : (
        <div className="space-y-4">
          {groupedProducts.map((offers) => {
            const medicine = offers[0];
            const supplierCount = new Set(offers.map((offer) => offer.wholesaler_id)).size;
            return (
              <Card key={medicine.master_product_id} className="p-5">
                <div className="flex items-start gap-3">
                  <Pill className="mt-1 h-6 w-6 text-primary" />
                  <div>
                    <h3 className="font-semibold">{medicine.name}</h3>
                    <p className="text-sm text-muted-foreground">
                      {[
                        medicine.form,
                        medicine.pack_size && `Pack: ${medicine.pack_size}`,
                        medicine.category,
                      ]
                        .filter(Boolean)
                        .join(" | ")}
                    </p>
                    {medicine.generic_name && (
                      <p className="text-sm text-muted-foreground">{medicine.generic_name}</p>
                    )}
                    <p className="mt-2 flex items-center gap-1 text-sm">
                      <ShieldCheck className="h-4 w-4 text-success" />
                      {supplierCount} verified supplier{supplierCount === 1 ? "" : "s"}
                    </p>
                  </div>
                  {canEditLists && (
                    <div className="ml-auto">
                      <AddToListMenu
                        masterProductId={medicine.master_product_id}
                        name={medicine.name}
                        lists={reorderLists}
                      />
                    </div>
                  )}
                </div>
                <details className="mt-4">
                  <summary className="cursor-pointer text-sm font-medium text-primary">
                    Compare suppliers - from{" "}
                    {formatGHS(
                      Math.min(
                        ...offers.map((offer) => makePriceOf(discounts, productRules)(offer, 1)),
                      ),
                    )}
                  </summary>
                  <SupplierComparison
                    offers={offers as unknown as CatalogueOffer[]}
                    discounts={discounts}
                    canOrder={canOrder}
                    addToCart={addToCart}
                    terms={terms}
                    productRules={productRules}
                  />
                </details>
              </Card>
            );
          })}
        </div>
      )}
      {hasMore && (
        <div className="flex justify-center pt-2">
          <Button variant="outline" onClick={onLoadMore} disabled={loading}>
            {loading ? "Loading…" : "Load more medicines"}
          </Button>
        </div>
      )}
    </div>
  );
}

export function OrdersView({
  counts,
  loading,
  error,
  orders,
  totalCount,
  loadOrders,
  loadOrderDetail,
  wholesalers,
  onReorder,
  onRecall,
  onEditCancelled,
  onRequestReturn,
  canReclassify = false,
  canChangePayment = false,
  canRespondToSupply = false,
}: {
  counts: { active: number; awaiting: number; transit: number; delivered: number };
  loading: boolean;
  error: string | null;
  canRespondToSupply?: boolean;
  canReclassify?: boolean;
  canChangePayment?: boolean;
  onRequestReturn?: (orderId: string, orderLabel: string) => void;
  onReorder?: (orderId: string, orderLabel: string) => Promise<void>;
  /** Calls back an order the wholesaler has not accepted, keeping it as a draft. */
  onRecall?: (orderId: string, orderLabel: string) => Promise<boolean>;
  /** Turns a cancelled order into a draft to change and send again. */
  onEditCancelled?: (orderId: string, orderLabel: string) => Promise<boolean>;
  orders: OrderRow[];
  totalCount: number;
  loadOrders: (query?: OrderHistoryQuery) => Promise<void>;
  loadOrderDetail: (id: string, expectedItemCount?: number) => Promise<OrderRow | null>;
  wholesalers: Array<{ id: string; name: string }>;
}) {
  const [openOrderId, setOpenOrderId] = useState<string | null>(null);
  const linkedOrder = useRef(
    typeof window !== "undefined" ? linkedOrderId(window.location.search) : null,
  );
  const [linkedDetail, setLinkedDetail] = useState<OrderRow | null>(null);
  const [linkedError, setLinkedError] = useState<string | null>(null);
  useEffect(() => {
    const id = linkedOrder.current;
    if (!id || loading) return;
    linkedOrder.current = null;
    void loadOrderDetail(id).then((detail) => {
      if (detail) {
        setLinkedDetail(detail);
        setOpenOrderId(id);
      } else setLinkedError("This linked order is unavailable in the selected pharmacy.");
    });
  }, [loading, loadOrderDetail]);
  const [supply, setSupply] = useState<SupplyMap>({});
  const [supplyTick, setSupplyTick] = useState(0);
  const [supplyState, setSupplyState] = useState<{ key: string; error: boolean }>({
    key: "",
    error: false,
  });
  const pageOrders =
    linkedDetail && !orders.some((order) => order.id === linkedDetail.id)
      ? [linkedDetail, ...orders]
      : orders;
  const orderIdsKey = pageOrders.map((order) => order.id).join(",");
  useEffect(() => {
    let cancelled = false;
    setSupplyState({ key: "", error: false });
    void loadOrderSupply(orderIdsKey ? orderIdsKey.split(",") : [], true)
      .then((map) => {
        if (!cancelled) {
          setSupply(map);
          setSupplyState({ key: orderIdsKey, error: false });
        }
      })
      .catch(() => {
        if (!cancelled) setSupplyState({ key: orderIdsKey, error: true });
      });
    return () => {
      cancelled = true;
    };
  }, [orderIdsKey, supplyTick]);
  const [classifyTarget, setClassifyTarget] = useState<ClassificationTarget | null>(null);
  const [settlementTarget, setSettlementTarget] = useState<SettlementTarget | null>(null);
  const [query, setQuery] = useOrderFilter("query", "");
  const [status, setStatus] = useOrderFilter("status", "all");
  const [payment, setPayment] = useOrderFilter("payment", "all");
  const [sort, setSort] = useOrderFilter("sort", "newest");
  const [range, setRange] = useOrderFilter("range", "all");
  const [customFrom, setCustomFrom] = useOrderFilter("customFrom", "");
  const [customTo, setCustomTo] = useOrderFilter("customTo", "");
  const [wholesalerId, setWholesalerId] = useOrderFilter("wholesalerId", "all");
  const [purchaseCategory, setPurchaseCategory] = useOrderFilter("purchaseCategory", "all");
  const [pageValue, setPageValue] = useOrderFilter("page", "1");
  const page = Math.max(1, Number(pageValue) || 1);
  const setPage = (next: number | ((current: number) => number)) =>
    setPageValue(String(typeof next === "function" ? next(page) : next));
  const pageSize = 20;
  const hasFilters =
    query.trim() !== "" ||
    status !== "all" ||
    payment !== "all" ||
    range !== "all" ||
    wholesalerId !== "all" ||
    purchaseCategory !== "all";
  const pageCount = Math.max(1, Math.ceil(totalCount / pageSize));

  const dates = orderDateRange(customFrom, customTo);
  const customRangeReady = range !== "custom" || !dates.error;
  const debouncedQuery = useDebouncedValue(query, 300);
  const [retry, setRetry] = useState(0);
  const resetFilters = () => {
    setQuery("");
    setStatus("all");
    setPayment("all");
    setRange("all");
    setCustomFrom("");
    setCustomTo("");
    setWholesalerId("all");
    setPurchaseCategory("all");
    setPage(1);
  };
  useEffect(() => {
    if (!customRangeReady) return;
    void loadOrders({
      page,
      search: debouncedQuery,
      status,
      payment,
      sort,
      range,
      from: dates.from,
      to: dates.to,
      wholesalerId,
      purchaseCategory,
    });
  }, [
    loadOrders,
    page,
    payment,
    debouncedQuery,
    retry,
    sort,
    status,
    range,
    customFrom,
    customTo,
    customRangeReady,
    dates.from,
    dates.to,
    wholesalerId,
    purchaseCategory,
  ]);

  return (
    <div className="space-y-4">
      {linkedDetail && !orders.some((order) => order.id === linkedDetail.id) && (
        <p role="status">
          The linked order is shown above your filtered results.{" "}
          <Button
            variant="ghost"
            onClick={() => {
              setLinkedDetail(null);
              const url = new URL(window.location.href);
              url.searchParams.delete("order");
              window.history.replaceState(window.history.state, "", url);
            }}
          >
            Dismiss linked order
          </Button>
        </p>
      )}
      {linkedError && <p role="alert">{linkedError}</p>}
      <p className="text-xs text-muted-foreground">Totals across all your orders</p>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <SummaryCard label="Active Orders" value={counts.active} />
        <SummaryCard label="Awaiting Payment" value={counts.awaiting} />
        <SummaryCard label="In Transit" value={counts.transit} />
        <SummaryCard label="Delivered" value={counts.delivered} />
      </div>
      <div className="space-y-3 rounded-xl border border-border bg-card p-3">
        <div className="relative">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label="Search orders"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(1);
            }}
            placeholder="Search orders, suppliers, products, procurement ref…"
            className="pl-9"
          />
        </div>
        <div className="grid grid-cols-2 gap-3 sm:flex sm:flex-wrap">
          <Select
            value={status}
            onValueChange={(value) => {
              setStatus(value);
              setPage(1);
            }}
          >
            <SelectTrigger aria-label="Order status" className="w-full sm:w-40">
              <SelectValue placeholder="Status" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All statuses</SelectItem>
              <SelectItem value="active">Active</SelectItem>
              {["pending", "accepted", "picking", "ready_for_dispatch"].map((stage) => (
                <SelectItem key={stage} value={stage}>
                  {stageLabel(stage)}
                </SelectItem>
              ))}
              <SelectItem value="packed">Packed</SelectItem>
              <SelectItem value="dispatched">Dispatched</SelectItem>
              <SelectItem value="delivered">Delivered</SelectItem>
              <SelectItem value="cancelled">Cancelled</SelectItem>
            </SelectContent>
          </Select>
          <Select
            value={payment}
            onValueChange={(value) => {
              setPayment(value);
              setPage(1);
            }}
          >
            <SelectTrigger aria-label="Payment status" className="w-full sm:w-40">
              <SelectValue placeholder="Payment" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All payments</SelectItem>
              <SelectItem value="paid">Paid</SelectItem>
              <SelectItem value="unpaid">Awaiting payment</SelectItem>
              <SelectItem value="failed">Failed</SelectItem>
              <SelectItem value="refunded">Refunded</SelectItem>
            </SelectContent>
          </Select>
          <Select
            value={purchaseCategory}
            onValueChange={(value) => {
              setPurchaseCategory(value);
              setPage(1);
            }}
          >
            <SelectTrigger aria-label="Purchase category" className="w-full sm:w-40">
              <SelectValue placeholder="Purchase category" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All categories</SelectItem>
              <SelectItem value="nhis">{purchaseCategoryLabels.nhis}</SelectItem>
              <SelectItem value="cash_private">{purchaseCategoryLabels.cash_private}</SelectItem>
              <SelectItem value="mixed">{purchaseCategoryLabels.mixed}</SelectItem>
              <SelectItem value="other">{purchaseCategoryLabels.other}</SelectItem>
              <SelectItem value="unclassified">Not classified</SelectItem>
            </SelectContent>
          </Select>
          {wholesalers.length > 0 && (
            <Select
              value={wholesalerId}
              onValueChange={(value) => {
                setWholesalerId(value);
                setPage(1);
              }}
            >
              <SelectTrigger aria-label="Supplier" className="w-full sm:w-44">
                <SelectValue placeholder="Supplier" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All suppliers</SelectItem>
                {wholesalers.map((w) => (
                  <SelectItem key={w.id} value={w.id}>
                    {w.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <Select
            value={range}
            onValueChange={(value) => {
              setRange(value);
              setPage(1);
            }}
          >
            <SelectTrigger aria-label="Date range" className="w-full sm:w-40">
              <SelectValue placeholder="Date range" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All time</SelectItem>
              <SelectItem value="today">Today</SelectItem>
              <SelectItem value="this_week">This week</SelectItem>
              <SelectItem value="this_month">This month</SelectItem>
              <SelectItem value="last_month">Last month</SelectItem>
              <SelectItem value="custom">Custom range</SelectItem>
            </SelectContent>
          </Select>
          <Select value={sort} onValueChange={setSort}>
            <SelectTrigger aria-label="Sort orders" className="w-full sm:w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="newest">Newest first</SelectItem>
              <SelectItem value="oldest">Oldest first</SelectItem>
              <SelectItem value="highest">Highest amount</SelectItem>
              <SelectItem value="lowest">Lowest amount</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {range === "custom" && (
          <div className="flex flex-wrap items-center gap-2">
            <Input
              aria-label="Custom range start"
              type="date"
              value={customFrom}
              onChange={(e) => {
                setCustomFrom(e.target.value);
                setPage(1);
              }}
              className="w-40"
            />
            <span className="text-sm text-muted-foreground">to</span>
            <Input
              aria-label="Custom range end"
              type="date"
              value={customTo}
              onChange={(e) => {
                setCustomTo(e.target.value);
                setPage(1);
              }}
              className="w-40"
            />
            {!customRangeReady && (
              <span className="text-xs text-muted-foreground">{dates.error}</span>
            )}
          </div>
        )}
      </div>
      <div className="flex gap-2 overflow-x-auto pb-1">
        {ORDER_STAGES.map((item) => (
          <Button
            key={item}
            aria-pressed={status === item}
            size="sm"
            variant={status === item ? "secondary" : "ghost"}
            onClick={() => {
              setStatus(item);
              setPage(1);
            }}
          >
            {stageLabel(item)}
          </Button>
        ))}
      </div>
      {hasFilters && (
        <Button variant="outline" onClick={resetFilters}>
          Clear filters
        </Button>
      )}
      {(loading || query !== debouncedQuery) && <p role="status">Loading orders?</p>}
      {error && (
        <p role="alert">
          {error}{" "}
          <Button variant="outline" onClick={() => setRetry((value) => value + 1)}>
            Retry orders
          </Button>
        </p>
      )}
      {!loading && !error && customRangeReady && pageOrders.length === 0 && (
        <Card className="p-10 text-center text-muted-foreground" role="status">
          <p>{hasFilters ? "No orders match your filters." : "No orders yet"}</p>
          <p className="mt-2 text-sm">
            {hasFilters
              ? "Try different filters or clear the filters to see all orders."
              : "Orders you place with approved wholesalers will appear here."}
          </p>
        </Card>
      )}
      {!loading &&
        query === debouncedQuery &&
        !error &&
        customRangeReady &&
        pageOrders.map((raw) => {
          const o =
            supplyState.key === orderIdsKey && !supplyState.error ? withSupply(raw, supply) : raw;
          const open = openOrderId === o.id;
          const detailReady = hasOrderDetails(o);
          const financialReady =
            detailReady && supplyState.key === orderIdsKey && !supplyState.error;
          const units = o.order_items.reduce(
            (total, item) => total + (item.supplied_quantity ?? item.quantity),
            0,
          );
          return (
            <Card
              key={o.id}
              id={`order-${o.id}`}
              className={`p-4 ${open ? "ring-2 ring-primary/20" : ""}`}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-display text-lg font-bold">{o.order_number}</span>
                    {o.invoice_number && (
                      <span className="text-sm text-muted-foreground" data-testid="invoice-number">
                        Invoice {o.invoice_number}
                      </span>
                    )}
                    <StatusBadge status={o.status} />
                    <Badge variant="outline">
                      {settlementSummary(effectiveSettlementMethod(o), o.payment_status)}
                    </Badge>
                    {o.purchase_category && (
                      <Badge className={purchaseCategoryBadgeClass(o.purchase_category)}>
                        {purchaseCategoryLabel(o.purchase_category)}
                      </Badge>
                    )}
                  </div>
                  <div className="mt-1 text-sm text-muted-foreground">
                    From{" "}
                    <span className="font-medium text-foreground">{o.wholesaler?.name ?? "—"}</span>{" "}
                    · {orderDate(o.created_at)}
                    {o.procurement_reference && (
                      <>
                        {" · "}
                        <span title="Part of a multi-supplier purchase">
                          {o.procurement_reference}
                        </span>
                      </>
                    )}
                  </div>
                </div>
                <div className="text-right">
                  <div className="font-display text-xl font-bold">
                    {supplyState.key === orderIdsKey && !supplyState.error
                      ? formatGHS(shownTotal(o))
                      : "Verifying amount..."}
                  </div>
                  {o.effective_total_ghs != null && (
                    <div className="text-xs text-muted-foreground">
                      placed as {formatGHS(o.total_ghs)}
                    </div>
                  )}
                  {o.has_open_amendment && (
                    <div className="text-xs font-medium text-amber-600">
                      A change needs your decision
                    </div>
                  )}
                  {backorderBadge(o.backorder_state) && (
                    <div className="text-xs font-medium text-primary">
                      {backorderBadge(o.backorder_state)}
                    </div>
                  )}
                  <div className="text-xs text-muted-foreground">
                    {o.item_count ?? o.order_items.length} item(s) · {o.unit_count ?? units} unit(s)
                  </div>
                </div>
              </div>

              <div className="mt-3 flex flex-wrap justify-end gap-2 border-t border-border pt-3">
                {canRespondToSupply && isAwaitingOnlinePayment(o) && (
                  <PayNowButton orderId={o.id} />
                )}
                {onRequestReturn && o.status === "delivered" && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={!o.return_eligible}
                    aria-label={`Request return for ${o.order_number}`}
                    title={
                      o.return_eligible
                        ? `Return by ${orderDate(o.return_deadline!)}`
                        : "Return window closed or eligibility unavailable"
                    }
                    onClick={() => onRequestReturn(o.id, o.order_number)}
                  >
                    {o.return_eligible ? "Request return" : "Return unavailable"}
                  </Button>
                )}
                {onRecall && canCallBack(o) && (
                  <RecallOrderButton
                    orderNumber={o.order_number}
                    onConfirm={async () => {
                      const recalled = await onRecall(o.id, o.order_number);
                      if (recalled) setRetry((value) => value + 1);
                      return recalled;
                    }}
                  />
                )}
                {onEditCancelled && o.status === "cancelled" && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    aria-label={`Edit and resend order ${o.order_number}`}
                    onClick={() => void onEditCancelled(o.id, o.order_number)}
                  >
                    Edit and resend
                  </Button>
                )}
                {onReorder && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    aria-label={`Reorder ${o.order_number}`}
                    onClick={() => void onReorder(o.id, o.order_number)}
                  >
                    Reorder
                  </Button>
                )}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={async () => {
                    if (open) {
                      setOpenOrderId(null);
                      return;
                    }
                    if (!hasOrderDetails(o)) {
                      const detail = await loadOrderDetail(o.id, o.item_count);
                      if (!detail) return;
                    }
                    setOpenOrderId(o.id);
                  }}
                  aria-label={`${open ? "Hide" : "View"} order ${o.order_number}`}
                  aria-expanded={open}
                >
                  {open ? "Hide Order" : "View Order"}
                </Button>
              </div>
              {open && !detailReady && (
                <p role="status">
                  Order details are incomplete.{" "}
                  <Button onClick={() => void loadOrderDetail(o.id, o.item_count)}>
                    Reload details
                  </Button>
                </p>
              )}
              {open && detailReady && (
                <>
                  <OrderTimeline o={o} />
                  {!financialReady && (
                    <p role="alert">
                      {supplyState.error
                        ? "Supply details could not be verified. Documents are unavailable."
                        : "Verifying supply details before showing amounts and documents?"}{" "}
                      <Button variant="outline" onClick={() => setSupplyTick((value) => value + 1)}>
                        Retry supply details
                      </Button>
                    </p>
                  )}
                  {financialReady && (
                    <>
                      <SupplyChangePanel
                        orderId={o.id}
                        orderStatus={o.status}
                        paymentStatus={o.payment_status}
                        side="pharmacy"
                        canAct={canRespondToSupply}
                        printable={forDocument({
                          ...o,
                          pharmacy: o.pharmacy,
                          wholesaler: o.wholesaler ?? null,
                        })}
                        onChanged={() => {
                          setSupplyTick((value) => value + 1);
                          void loadOrderDetail(o.id);
                        }}
                      />
                    </>
                  )}
                  <DeliveryCheckPanel
                    orderId={o.id}
                    orderStatus={o.status}
                    side="pharmacy"
                    canAct={canRespondToSupply}
                    refreshKey={supplyTick}
                    onChanged={() => {
                      setSupplyTick((value) => value + 1);
                      void loadOrderDetail(o.id);
                    }}
                  />
                  <OrderActivityTimeline orderId={o.id} />

                  <ReceiptStatusPanel order={o} />

                  <OnlinePaymentPanel orderId={o.id} paymentMethod={o.payment_method} />

                  <DeliveryPanel orderId={o.id} status={o.status} side="pharmacy" canEdit={false} />

                  <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border p-3 text-sm">
                    <div>
                      <div className="text-xs uppercase tracking-wider text-muted-foreground">
                        Payment
                      </div>
                      <div className="font-medium">
                        {settlementSummary(effectiveSettlementMethod(o), o.payment_status)}
                      </div>
                    </div>
                    {canChangePayment && canChangeSettlement(o) && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          setSettlementTarget({
                            orderId: o.id,
                            orderNumber: o.order_number,
                            current: effectiveSettlementMethod(o),
                          })
                        }
                      >
                        Change payment method
                      </Button>
                    )}
                  </div>

                  {financialReady && (
                    <OrderPrintActions
                      order={forDocument({
                        ...o,
                        pharmacy: o.pharmacy,
                        wholesaler: o.wholesaler ?? null,
                      })}
                    />
                  )}

                  <div className="mt-4 divide-y divide-border rounded-xl border border-border">
                    {o.order_items.map((it, i) => (
                      <div key={i} className="flex items-center justify-between gap-3 p-3 text-sm">
                        <div className="min-w-0">
                          <div className="font-medium">{it.product_name}</div>
                          <p className="text-xs text-muted-foreground">
                            {it.catalog_details
                              ? `Current catalogue: ${it.catalog_details}`
                              : "Product specifications were not recorded."}
                          </p>
                          <div className="text-xs text-muted-foreground">
                            {formatGHS(it.unit_price_ghs)} × {it.supplied_quantity ?? it.quantity}
                            {it.supplied_quantity != null && it.supplied_quantity !== it.quantity
                              ? ` (ordered ${it.quantity})`
                              : ""}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-2">
                            <Badge className={purchaseCategoryBadgeClass(it.purchase_category)}>
                              {purchaseCategoryLabel(it.purchase_category)}
                            </Badge>
                            {canReclassify && it.id && o.status !== "cancelled" && (
                              <button
                                type="button"
                                className="text-xs font-medium text-primary hover:underline"
                                onClick={() =>
                                  setClassifyTarget({
                                    itemId: it.id!,
                                    productName: it.product_name,
                                    current: it.purchase_category,
                                    orderNumber: o.order_number,
                                  })
                                }
                              >
                                Change classification
                              </button>
                            )}
                          </div>
                        </div>
                        <div className="font-medium">
                          {financialReady ? formatGHS(lineAmount(it)) : "Amount unavailable"}
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </Card>
          );
        })}
      <div className="flex items-center justify-between text-sm text-muted-foreground">
        <span>
          Showing {orders.length} of {totalCount} matching orders
        </span>
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={page <= 1}
            onClick={() => setPage((value) => value - 1)}
          >
            Previous
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={page >= pageCount}
            onClick={() => setPage((value) => value + 1)}
          >
            Next
          </Button>
        </div>
      </div>
      <ClassificationChangeDialog
        target={classifyTarget}
        onClose={() => setClassifyTarget(null)}
        onChanged={async () => {
          if (openOrderId) await loadOrderDetail(openOrderId);
        }}
      />
      <SettlementChangeDialog
        target={settlementTarget}
        onClose={() => setSettlementTarget(null)}
        onChanged={async () => {
          if (openOrderId) await loadOrderDetail(openOrderId);
        }}
      />
    </div>
  );
}

function SummaryCard({ label, value }: { label: string; value: number }) {
  return (
    <Card className="p-4">
      <div className="text-sm text-muted-foreground">{label}</div>
      <div className="mt-1 font-display text-2xl font-bold">{value}</div>
    </Card>
  );
}

function ReceiptStatusPanel({ order }: { order: OrderRow }) {
  let title = "Receipt pending";
  let body = "Your receipt will be emailed after the wholesaler confirms payment.";

  if (order.payment_status === "paid" && order.receipt_sent_at) {
    title = "Receipt emailed";
    body = `The receipt was emailed ${timeAgo(order.receipt_sent_at)}${order.receipt_sent_to ? ` to ${order.receipt_sent_to}` : ""}.`;
  } else if (order.payment_status === "paid") {
    title = "Payment confirmed";
    body =
      "Payment is confirmed. No receipt email is recorded as sent. Contact the supplier with your order reference for a receipt.";
  } else if (order.status !== "delivered") {
    title = "Receipt locked";
    body = "The receipt will only be issued after the order is delivered and payment is confirmed.";
  }

  return (
    <div className="mt-4 rounded-xl border border-border bg-muted/40 p-3 text-sm">
      <div className="font-medium">{title}</div>
      <div className="mt-1 text-muted-foreground">{body}</div>
    </div>
  );
}

function PharmacyRoute() {
  return (
    <WorkspaceGate>
      <PharmacyDashboardContent />
    </WorkspaceGate>
  );
}
