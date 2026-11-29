-- Wholesaler product analytics: catalogue performance and aggregated market gaps.
-- Product demand is aggregated at master-product level. No buyer or competitor
-- identity is returned, so a wholesaler can act on demand without seeing another
-- business's private customer or catalogue data.

CREATE INDEX IF NOT EXISTS wholesaler_product_analytics_orders_idx
  ON public.orders (created_at, status, payment_status, wholesaler_id);
CREATE INDEX IF NOT EXISTS wholesaler_product_analytics_items_product_idx
  ON public.order_items (product_id, order_id);

CREATE OR REPLACE FUNCTION public.wholesaler_product_analytics(
  p_business_id UUID,
  p_range TEXT DEFAULT '30d',
  p_from TIMESTAMPTZ DEFAULT NULL,
  p_to TIMESTAMPTZ DEFAULT NULL,
  p_segment TEXT DEFAULT 'all',
  p_limit INTEGER DEFAULT 100
)
RETURNS TABLE (
  segment TEXT,
  product_id UUID,
  product_name TEXT,
  generic_name TEXT,
  brand_name TEXT,
  category TEXT,
  in_catalogue BOOLEAN,
  catalogue_active BOOLEAN,
  stock_remaining INTEGER,
  own_units_sold BIGINT,
  own_orders BIGINT,
  own_customers BIGINT,
  own_revenue_ghs NUMERIC,
  platform_units_sold BIGINT,
  platform_orders BIGINT,
  platform_customers BIGINT,
  platform_wholesalers BIGINT,
  platform_revenue_ghs NUMERIC,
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
  IF NOT (
    EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = p_business_id AND b.owner_id = auth.uid())
    OR public.is_business_staff(auth.uid(), p_business_id)
  ) THEN
    RAISE EXCEPTION 'You do not have access to this wholesaler''s product analytics.';
  END IF;

  IF p_segment NOT IN ('all', 'fast_movers', 'catalogue_gaps') THEN
    RAISE EXCEPTION 'Unknown product analytics segment.';
  END IF;

  SELECT range_from, range_to INTO v_from, v_to
  FROM public.resolve_report_range(p_range, p_from, p_to);

  RETURN QUERY
  WITH counted_orders AS (
    SELECT o.id, o.wholesaler_id, o.pharmacy_id, o.created_at
    FROM public.orders o
    WHERE o.created_at >= v_from AND o.created_at < v_to
      AND o.status <> 'cancelled'
      AND o.payment_status <> 'refunded'
  ),
  platform_demand AS (
    SELECT
      wp.product_id AS master_id,
      SUM(oi.quantity)::BIGINT AS units,
      COUNT(DISTINCT o.id)::BIGINT AS orders,
      COUNT(DISTINCT o.pharmacy_id)::BIGINT AS customers,
      COUNT(DISTINCT o.wholesaler_id)::BIGINT AS wholesalers,
      SUM(oi.quantity * oi.unit_price_ghs) AS revenue,
      MAX(o.created_at) AS last_sold
    FROM counted_orders o
    JOIN public.order_items oi ON oi.order_id = o.id
    JOIN public.wholesaler_products wp ON wp.id = oi.product_id
    GROUP BY wp.product_id
  ),
  own_demand AS (
    SELECT
      wp.product_id AS master_id,
      SUM(oi.quantity)::BIGINT AS units,
      COUNT(DISTINCT o.id)::BIGINT AS orders,
      COUNT(DISTINCT o.pharmacy_id)::BIGINT AS customers,
      SUM(oi.quantity * oi.unit_price_ghs) AS revenue
    FROM counted_orders o
    JOIN public.order_items oi ON oi.order_id = o.id
    JOIN public.wholesaler_products wp ON wp.id = oi.product_id
    WHERE o.wholesaler_id = p_business_id
    GROUP BY wp.product_id
  ),
  own_catalogue AS (
    SELECT DISTINCT ON (wp.product_id)
      wp.product_id AS master_id,
      (wp.active AND pr.active) AS active,
      pr.stock AS stock
    FROM public.wholesaler_products wp
    JOIN public.products pr ON pr.id = wp.id
    WHERE wp.wholesaler_id = p_business_id
    ORDER BY wp.product_id, wp.active DESC, pr.active DESC, wp.updated_at DESC
  ),
  candidates AS (
    SELECT
      CASE WHEN COALESCE(oc.active, false) THEN 'fast_movers' ELSE 'catalogue_gaps' END::TEXT AS row_segment,
      m.id AS master_id,
      m.name,
      m.generic_name,
      m.brand_name,
      pc.name AS category,
      (oc.master_id IS NOT NULL) AS listed,
      COALESCE(oc.active, false) AS listed_active,
      oc.stock,
      COALESCE(od.units, 0)::BIGINT AS own_units,
      COALESCE(od.orders, 0)::BIGINT AS own_orders,
      COALESCE(od.customers, 0)::BIGINT AS own_customers,
      COALESCE(od.revenue, 0) AS own_revenue,
      COALESCE(pd.units, 0)::BIGINT AS platform_units,
      COALESCE(pd.orders, 0)::BIGINT AS platform_orders,
      COALESCE(pd.customers, 0)::BIGINT AS platform_customers,
      COALESCE(pd.wholesalers, 0)::BIGINT AS platform_wholesalers,
      COALESCE(pd.revenue, 0) AS platform_revenue,
      COALESCE(pd.units, 0)::NUMERIC / GREATEST(EXTRACT(EPOCH FROM (v_to - v_from)) / 604800, 1) AS velocity,
      pd.last_sold
    FROM public.master_products m
    LEFT JOIN public.product_categories pc ON pc.id = m.category_id
    LEFT JOIN own_catalogue oc ON oc.master_id = m.id
    LEFT JOIN own_demand od ON od.master_id = m.id
    LEFT JOIN platform_demand pd ON pd.master_id = m.id
    WHERE m.active
      AND (pd.master_id IS NOT NULL OR od.master_id IS NOT NULL)
  )
  SELECT
    c.row_segment, c.master_id, c.name, c.generic_name, c.brand_name, c.category,
    c.listed, c.listed_active, c.stock,
    c.own_units, c.own_orders, c.own_customers, c.own_revenue,
    c.platform_units, c.platform_orders, c.platform_customers, c.platform_wholesalers,
    c.platform_revenue, c.velocity, c.last_sold
  FROM candidates c
  WHERE (p_segment = 'all'
      OR (p_segment = 'fast_movers' AND c.row_segment = 'fast_movers' AND c.own_units > 0)
      OR (p_segment = 'catalogue_gaps' AND c.row_segment = 'catalogue_gaps'))
  ORDER BY
    CASE WHEN p_segment = 'catalogue_gaps' THEN c.platform_units ELSE c.own_units END DESC,
    c.name ASC
  LIMIT v_limit;
END;
$$;

REVOKE ALL ON FUNCTION public.wholesaler_product_analytics(UUID, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.wholesaler_product_analytics(UUID, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, INTEGER) TO authenticated;
