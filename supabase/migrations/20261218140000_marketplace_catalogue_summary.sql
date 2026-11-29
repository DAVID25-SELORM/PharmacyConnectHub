-- Exact bounded-catalogue counts for the pharmacy dashboard. The item endpoint
-- remains paginated; this summary prevents the UI from treating the first page
-- as the whole marketplace.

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
    'categories', COUNT(DISTINCT c.name)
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

REVOKE ALL ON FUNCTION public.marketplace_catalogue_summary(TEXT, TEXT, UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.marketplace_catalogue_summary(TEXT, TEXT, UUID) TO authenticated;
