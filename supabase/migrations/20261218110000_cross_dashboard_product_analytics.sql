-- Product analytics for buyer workspaces and platform administrators.
-- The wholesaler-specific RPC remains responsible for catalogue ownership and stock.
-- These views expose only aggregate product demand; no private customer or competitor
-- identity is returned.

CREATE OR REPLACE FUNCTION public.buyer_product_analytics(
  p_business_id UUID,
  p_range TEXT DEFAULT '30d',
  p_from TIMESTAMPTZ DEFAULT NULL,
  p_to TIMESTAMPTZ DEFAULT NULL,
  p_segment TEXT DEFAULT 'top_purchases',
  p_limit INTEGER DEFAULT 100
)
RETURNS TABLE (
  segment TEXT,
  product_id UUID,
  product_name TEXT,
  generic_name TEXT,
  brand_name TEXT,
  category TEXT,
  own_units BIGINT,
  own_orders BIGINT,
  own_spend_ghs NUMERIC,
  own_suppliers BIGINT,
  platform_units BIGINT,
  platform_orders BIGINT,
  platform_customers BIGINT,
  platform_wholesalers BIGINT,
  platform_spend_ghs NUMERIC,
  weekly_velocity NUMERIC,
  last_purchased_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_from TIMESTAMPTZ;
  v_to TIMESTAMPTZ;
  v_limit INTEGER := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 500);
BEGIN
  IF NOT (
    EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = p_business_id AND b.owner_id = auth.uid())
    OR public.is_business_staff(auth.uid(), p_business_id)
  ) THEN
    RAISE EXCEPTION 'You do not have access to this buyer product analytics.';
  END IF;
  IF p_segment NOT IN ('top_purchases', 'demand_opportunities') THEN
    RAISE EXCEPTION 'Unknown buyer product analytics segment.';
  END IF;

  SELECT range_from, range_to INTO v_from, v_to
  FROM public.resolve_report_range(p_range, p_from, p_to);

  RETURN QUERY
  WITH counted_orders AS (
    SELECT o.id, o.pharmacy_id, o.wholesaler_id, o.created_at
    FROM public.orders o
    WHERE o.created_at >= v_from AND o.created_at < v_to
      AND o.status <> 'cancelled' AND o.payment_status <> 'refunded'
  ),
  platform_demand AS (
    SELECT wp.product_id AS master_id,
      SUM(oi.quantity)::BIGINT AS units,
      COUNT(DISTINCT o.id)::BIGINT AS orders,
      COUNT(DISTINCT o.pharmacy_id)::BIGINT AS customers,
      COUNT(DISTINCT o.wholesaler_id)::BIGINT AS wholesalers,
      SUM(oi.quantity * oi.unit_price_ghs) AS spend,
      MAX(o.created_at) AS last_purchased
    FROM counted_orders o
    JOIN public.order_items oi ON oi.order_id = o.id
    JOIN public.wholesaler_products wp ON wp.id = oi.product_id
    GROUP BY wp.product_id
  ),
  own_demand AS (
    SELECT wp.product_id AS master_id,
      SUM(oi.quantity)::BIGINT AS units,
      COUNT(DISTINCT o.id)::BIGINT AS orders,
      SUM(oi.quantity * oi.unit_price_ghs) AS spend,
      COUNT(DISTINCT o.wholesaler_id)::BIGINT AS suppliers,
      MAX(o.created_at) AS last_purchased
    FROM counted_orders o
    JOIN public.order_items oi ON oi.order_id = o.id
    JOIN public.wholesaler_products wp ON wp.id = oi.product_id
    WHERE o.pharmacy_id = p_business_id
    GROUP BY wp.product_id
  )
  SELECT
    CASE WHEN p_segment = 'top_purchases' THEN 'top_purchases' ELSE 'demand_opportunities' END::TEXT,
    m.id, m.name, m.generic_name, m.brand_name, pc.name,
    COALESCE(od.units, 0)::BIGINT, COALESCE(od.orders, 0)::BIGINT,
    COALESCE(od.spend, 0), COALESCE(od.suppliers, 0)::BIGINT,
    COALESCE(pd.units, 0)::BIGINT, COALESCE(pd.orders, 0)::BIGINT,
    COALESCE(pd.customers, 0)::BIGINT, COALESCE(pd.wholesalers, 0)::BIGINT,
    COALESCE(pd.spend, 0),
    COALESCE(pd.units, 0)::NUMERIC / GREATEST(EXTRACT(EPOCH FROM (v_to - v_from)) / 604800, 1),
    COALESCE(od.last_purchased, pd.last_purchased)
  FROM public.master_products m
  LEFT JOIN public.product_categories pc ON pc.id = m.category_id
  LEFT JOIN own_demand od ON od.master_id = m.id
  LEFT JOIN platform_demand pd ON pd.master_id = m.id
  WHERE m.active
    AND ((p_segment = 'top_purchases' AND od.master_id IS NOT NULL)
      OR (p_segment = 'demand_opportunities' AND od.master_id IS NULL AND pd.master_id IS NOT NULL))
  ORDER BY CASE WHEN p_segment = 'top_purchases' THEN COALESCE(od.spend, 0) ELSE COALESCE(pd.units, 0) END DESC,
    m.name ASC
  LIMIT v_limit;
END;
$$;

CREATE OR REPLACE FUNCTION public.platform_product_analytics(
  p_range TEXT DEFAULT '30d',
  p_from TIMESTAMPTZ DEFAULT NULL,
  p_to TIMESTAMPTZ DEFAULT NULL,
  p_segment TEXT DEFAULT 'fast_movers',
  p_limit INTEGER DEFAULT 100
)
RETURNS TABLE (
  segment TEXT,
  product_id UUID,
  product_name TEXT,
  generic_name TEXT,
  brand_name TEXT,
  category TEXT,
  units_sold BIGINT,
  orders BIGINT,
  customers BIGINT,
  wholesalers_selling BIGINT,
  active_offers BIGINT,
  revenue_ghs NUMERIC,
  weekly_velocity NUMERIC,
  last_sold_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_from TIMESTAMPTZ;
  v_to TIMESTAMPTZ;
  v_limit INTEGER := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 500);
BEGIN
  IF NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Only platform admins can view platform product analytics.';
  END IF;
  IF p_segment NOT IN ('fast_movers', 'coverage_gaps') THEN
    RAISE EXCEPTION 'Unknown platform product analytics segment.';
  END IF;

  SELECT range_from, range_to INTO v_from, v_to
  FROM public.resolve_report_range(p_range, p_from, p_to);

  RETURN QUERY
  WITH demand AS (
    SELECT wp.product_id AS master_id,
      SUM(oi.quantity)::BIGINT AS units,
      COUNT(DISTINCT o.id)::BIGINT AS order_count,
      COUNT(DISTINCT o.pharmacy_id)::BIGINT AS customer_count,
      COUNT(DISTINCT o.wholesaler_id)::BIGINT AS seller_count,
      SUM(oi.quantity * oi.unit_price_ghs) AS revenue,
      MAX(o.created_at) AS last_sold
    FROM public.orders o
    JOIN public.order_items oi ON oi.order_id = o.id
    JOIN public.wholesaler_products wp ON wp.id = oi.product_id
    WHERE o.created_at >= v_from AND o.created_at < v_to
      AND o.status <> 'cancelled' AND o.payment_status <> 'refunded'
    GROUP BY wp.product_id
  ),
  offers AS (
    SELECT wp.product_id AS master_id,
      COUNT(*) FILTER (WHERE wp.active AND p.active)::BIGINT AS active_offer_count
    FROM public.wholesaler_products wp
    JOIN public.products p ON p.id = wp.id
    GROUP BY wp.product_id
  )
  SELECT
    p_segment::TEXT, m.id, m.name, m.generic_name, m.brand_name, pc.name,
    d.units, d.order_count, d.customer_count, d.seller_count,
    COALESCE(o.active_offer_count, 0), d.revenue,
    d.units::NUMERIC / GREATEST(EXTRACT(EPOCH FROM (v_to - v_from)) / 604800, 1),
    d.last_sold
  FROM demand d
  JOIN public.master_products m ON m.id = d.master_id AND m.active
  LEFT JOIN public.product_categories pc ON pc.id = m.category_id
  LEFT JOIN offers o ON o.master_id = m.id
  WHERE p_segment = 'fast_movers'
    OR (p_segment = 'coverage_gaps' AND COALESCE(o.active_offer_count, 0) = 0)
  ORDER BY CASE WHEN p_segment = 'fast_movers' THEN d.units ELSE d.customer_count END DESC,
    m.name ASC
  LIMIT v_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.buyer_product_analytics(UUID, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.platform_product_analytics(TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.buyer_product_analytics(UUID, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.platform_product_analytics(TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, INTEGER) TO authenticated;
