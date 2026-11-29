-- Bounded marketplace catalogue read path for high-cardinality marketplaces.
-- The legacy list_marketplace_catalogue() remains for compatibility, while new
-- clients can search and page by master product without downloading the market.

CREATE OR REPLACE FUNCTION public.search_marketplace_catalogue(
  p_search TEXT DEFAULT NULL,
  p_category TEXT DEFAULT NULL,
  p_wholesaler_id UUID DEFAULT NULL,
  p_cursor_name TEXT DEFAULT NULL,
  p_cursor_id UUID DEFAULT NULL,
  p_limit INTEGER DEFAULT 50
)
RETURNS JSONB
LANGUAGE SQL
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  WITH matching_masters AS (
    SELECT m.id, m.name, m.generic_name, m.strength, m.brand_name, m.dosage_form,
      m.pack_size, c.name AS category
    FROM public.master_products m
    LEFT JOIN public.product_categories c ON c.id = m.category_id
    WHERE m.active
      AND auth.uid() IS NOT NULL
      AND (NULLIF(BTRIM(p_category), '') IS NULL OR c.name = BTRIM(p_category))
      AND (
        NULLIF(BTRIM(p_search), '') IS NULL
        OR m.name ILIKE '%' || BTRIM(p_search) || '%'
        OR COALESCE(m.generic_name, '') ILIKE '%' || BTRIM(p_search) || '%'
        OR COALESCE(m.brand_name, '') ILIKE '%' || BTRIM(p_search) || '%'
        OR COALESCE(m.product_code, '') ILIKE '%' || BTRIM(p_search) || '%'
      )
      AND (
        p_wholesaler_id IS NULL
        OR EXISTS (
          SELECT 1 FROM public.wholesaler_products wx
          JOIN public.products px ON px.id = wx.id AND px.active
          JOIN public.businesses bx ON bx.id = wx.wholesaler_id AND bx.verification_status = 'approved'
          WHERE wx.product_id = m.id AND wx.active AND wx.wholesaler_id = p_wholesaler_id
        )
      )
      AND (
        p_cursor_name IS NULL OR p_cursor_id IS NULL
        OR (m.name, m.id) > (p_cursor_name, p_cursor_id)
      )
    ORDER BY m.name, m.id
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100) + 1
  ),
  page AS (
    SELECT * FROM matching_masters
    ORDER BY name, id
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100)
  ),
  rows AS (
    SELECT COALESCE(jsonb_agg(
      to_jsonb(p) || jsonb_build_object(
        'master_product_id', m.id,
        'name', m.name,
        'generic_name', m.generic_name,
        'brand', m.brand_name,
        'form', m.dosage_form,
        'pack_size', m.pack_size,
        'category', m.category,
        'wholesaler', jsonb_build_object(
          'id', b.id, 'name', b.name, 'city', b.city,
          'region', b.region, 'verification_status', b.verification_status
        )
      ) ORDER BY m.name, p.price_ghs, p.id
    ), '[]'::JSONB) AS items
    FROM page m
    JOIN public.wholesaler_products w ON w.product_id = m.id AND w.active
    JOIN public.products p ON p.id = w.id AND p.active
    JOIN public.businesses b ON b.id = w.wholesaler_id AND b.verification_status = 'approved'
    WHERE p_wholesaler_id IS NULL OR w.wholesaler_id = p_wholesaler_id
  ),
  last_row AS (
    SELECT name, id FROM page ORDER BY name DESC, id DESC LIMIT 1
  )
  SELECT jsonb_build_object(
    'items', rows.items,
    'has_more', (SELECT count(*) > LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100) FROM matching_masters),
    'next_cursor_name', CASE WHEN (SELECT count(*) FROM matching_masters) > LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100) THEN (SELECT name FROM last_row) END,
    'next_cursor_id', CASE WHEN (SELECT count(*) FROM matching_masters) > LEAST(GREATEST(COALESCE(p_limit, 50), 1), 100) THEN (SELECT id FROM last_row) END
  ) FROM rows;
$$;

CREATE INDEX IF NOT EXISTS master_products_search_name_idx
  ON public.master_products USING gin (name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS master_products_search_generic_idx
  ON public.master_products USING gin (generic_name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS master_products_search_brand_idx
  ON public.master_products USING gin (brand_name gin_trgm_ops);

REVOKE ALL ON FUNCTION public.search_marketplace_catalogue(TEXT, TEXT, UUID, TEXT, UUID, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_marketplace_catalogue(TEXT, TEXT, UUID, TEXT, UUID, INTEGER) TO authenticated;
