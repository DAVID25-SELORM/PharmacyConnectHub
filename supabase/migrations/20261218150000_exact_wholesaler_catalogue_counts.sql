-- Return exact wholesaler offer counts for the paginated pharmacy catalogue.
-- Counts are computed over the filtered marketplace, not over the first page.

CREATE OR REPLACE FUNCTION public.marketplace_catalogue_summary(
  p_search TEXT DEFAULT NULL,
  p_category TEXT DEFAULT NULL,
  p_wholesaler_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE SQL
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'medicines', COUNT(DISTINCT m.id),
    'wholesalers', COUNT(DISTINCT w.wholesaler_id),
    'categories', COUNT(DISTINCT c.name),
    'wholesaler_details', COALESCE((
      SELECT jsonb_agg(to_jsonb(x) ORDER BY x.name)
      FROM (
        SELECT b.id, b.name, b.city, b.region,
          COUNT(DISTINCT p.id)::BIGINT AS product_count,
          COUNT(DISTINCT c2.name)::BIGINT AS category_count,
          COALESCE(SUM(p.stock), 0)::BIGINT AS stock_total,
          MIN(p.price_ghs) AS lowest_price
        FROM public.wholesaler_products w2
        JOIN public.products p ON p.id = w2.id AND p.active
        JOIN public.businesses b ON b.id = w2.wholesaler_id AND b.verification_status = 'approved'
        JOIN public.master_products m2 ON m2.id = w2.product_id AND m2.active
        LEFT JOIN public.product_categories c2 ON c2.id = m2.category_id
        WHERE w2.active
          AND (NULLIF(BTRIM(p_category), '') IS NULL OR c2.name = BTRIM(p_category))
          AND (
            NULLIF(BTRIM(p_search), '') IS NULL
            OR m2.name ILIKE '%' || BTRIM(p_search) || '%'
            OR COALESCE(m2.generic_name, '') ILIKE '%' || BTRIM(p_search) || '%'
            OR COALESCE(m2.brand_name, '') ILIKE '%' || BTRIM(p_search) || '%'
            OR COALESCE(m2.product_code, '') ILIKE '%' || BTRIM(p_search) || '%'
          )
          AND (p_wholesaler_id IS NULL OR w2.wholesaler_id = p_wholesaler_id)
        GROUP BY b.id, b.name, b.city, b.region
      ) x
    ), '[]'::JSONB)
  )
  FROM public.master_products m
  LEFT JOIN public.product_categories c ON c.id = m.category_id
  JOIN public.wholesaler_products w ON w.product_id = m.id AND w.active
  JOIN public.products p ON p.id = w.id AND p.active
  JOIN public.businesses b ON b.id = w.wholesaler_id AND b.verification_status = 'approved'
  WHERE m.active AND auth.uid() IS NOT NULL
    AND (NULLIF(BTRIM(p_category), '') IS NULL OR c.name = BTRIM(p_category))
    AND (
      NULLIF(BTRIM(p_search), '') IS NULL
      OR m.name ILIKE '%' || BTRIM(p_search) || '%'
      OR COALESCE(m.generic_name, '') ILIKE '%' || BTRIM(p_search) || '%'
      OR COALESCE(m.brand_name, '') ILIKE '%' || BTRIM(p_search) || '%'
      OR COALESCE(m.product_code, '') ILIKE '%' || BTRIM(p_search) || '%'
    )
    AND (p_wholesaler_id IS NULL OR w.wholesaler_id = p_wholesaler_id);
$$;
