-- Ordering performance improvements.
-- These changes preserve the existing response contracts while removing the
-- pharmacy catalogue N+1 request pattern and matching indexes to order/search
-- filters used by the storefront and order history.

CREATE INDEX IF NOT EXISTS orders_pharmacy_created_idx
  ON public.orders (pharmacy_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS orders_pharmacy_wholesaler_created_idx
  ON public.orders (pharmacy_id, wholesaler_id, created_at DESC);
CREATE INDEX IF NOT EXISTS order_items_order_product_name_idx
  ON public.order_items (order_id, product_name);
CREATE INDEX IF NOT EXISTS order_items_product_name_trgm_idx
  ON public.order_items USING gin (product_name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS wholesaler_products_product_active_idx
  ON public.wholesaler_products (product_id, active, wholesaler_id);
CREATE INDEX IF NOT EXISTS businesses_approved_type_idx
  ON public.businesses (type, verification_status, id);

CREATE OR REPLACE FUNCTION public.list_marketplace_catalogue()
RETURNS JSONB
LANGUAGE SQL
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  WITH offer_groups AS (
    SELECT
      w.product_id,
      jsonb_agg(
        to_jsonb(p) || jsonb_build_object(
          'minimum_order_quantity', w.minimum_order_quantity,
          'lead_time_days', w.lead_time_days,
          'wholesaler', jsonb_build_object(
            'id', b.id,
            'name', b.name,
            'city', b.city,
            'region', b.region,
            'verification_status', b.verification_status
          )
        )
        ORDER BY p.price_ghs, p.id
      ) AS offers
    FROM public.wholesaler_products w
    JOIN public.products p ON p.id = w.id AND p.active
    JOIN public.businesses b ON b.id = w.wholesaler_id
      AND b.verification_status = 'approved'
    WHERE w.active
    GROUP BY w.product_id
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', m.id,
        'name', m.name,
        'generic_name', m.generic_name,
        'strength', m.strength,
        'brand_name', m.brand_name,
        'dosage_form', m.dosage_form,
        'pack_size', m.pack_size,
        'category', c.name,
        'offers', g.offers
      )
      ORDER BY m.name
    ),
    '[]'::JSONB
  )
  FROM public.master_products m
  LEFT JOIN public.product_categories c ON c.id = m.category_id
  JOIN offer_groups g ON g.product_id = m.id
  WHERE m.active AND auth.uid() IS NOT NULL;
$$;

CREATE OR REPLACE FUNCTION public.get_my_customer_discounts(p_wholesaler_ids UUID[] DEFAULT NULL)
RETURNS TABLE (
  id UUID,
  wholesaler_id UUID,
  pharmacy_id UUID,
  discount_type TEXT,
  discount_percent NUMERIC,
  discount_amount NUMERIC,
  minimum_order_value NUMERIC,
  starts_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  active BOOLEAN
)
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT d.id, d.wholesaler_id, d.pharmacy_id, d.discount_type,
    d.discount_percent, d.discount_amount, d.minimum_order_value,
    d.starts_at, d.ends_at, d.active
  FROM public.customer_discounts d
  WHERE d.active
    AND (p_wholesaler_ids IS NULL OR d.wholesaler_id = ANY (p_wholesaler_ids))
    AND EXISTS (
      SELECT 1 FROM public.businesses b
      WHERE b.id = d.pharmacy_id
        AND b.owner_id = auth.uid()
        AND b.type = 'pharmacy'
    );
$$;

REVOKE ALL ON FUNCTION public.list_marketplace_catalogue() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_my_customer_discounts(UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_marketplace_catalogue() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_customer_discounts(UUID[]) TO authenticated;
