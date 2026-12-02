-- OTC medicine sellers: antibiotics and prescription-only medicines are excluded.
--
-- Migration 20261219100000 lets an OTC medicine seller order only products an admin has approved,
-- one by one. Nothing stopped an admin approving an antibiotic by mistake. This migration makes the
-- database refuse that:
--
--   1. otc_excluded_terms holds words that mark a product as an antibiotic or a prescription-only
--      medicine. A product is excluded when its name, brand or category contains any of them.
--   2. A trigger on otc_permitted_products refuses to approve an excluded product, whichever way the
--      approval is attempted (admin screen, API, SQL).
--   3. Adding a term later withdraws any existing approval that the new term matches, and records it
--      in the activity log.
--   4. The admin list shows which products are excluded and why, so the screen can say so.
--
-- This is a safety net, not a classification. The product data has no prescription flag and most
-- products sit in the category "Other", so the list can only catch what the words reveal. A
-- pharmacist must still check every product before it is approved. The starting list below is for
-- that pharmacist to extend (insert a row) or relax (delete a row).

-- ---------------------------------------------------------------------------
-- 1. The exclusion list
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.otc_excluded_terms (
  term TEXT PRIMARY KEY CHECK (term = lower(btrim(term)) AND char_length(term) >= 4),
  reason TEXT NOT NULL CHECK (reason IN ('antibiotic', 'prescription_only')),
  added_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.otc_excluded_terms ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.otc_excluded_terms FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.otc_excluded_terms TO authenticated;
DROP POLICY IF EXISTS "Admins read OTC exclusions" ON public.otc_excluded_terms;
CREATE POLICY "Admins read OTC exclusions" ON public.otc_excluded_terms
  FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'));

-- Antibiotics: class words and common active ingredients.
INSERT INTO public.otc_excluded_terms (term, reason)
SELECT t, 'antibiotic' FROM unnest(ARRAY[
  'antibiotic', 'antibacterial',
  'amoxicillin', 'amoxycillin', 'ampicillin', 'augmentin', 'clavulan', 'flucloxacillin', 'cloxacillin', 'penicillin',
  'azithromycin', 'erythromycin', 'clarithromycin',
  'ciprofloxacin', 'levofloxacin', 'ofloxacin', 'norfloxacin', 'moxifloxacin',
  'cefuroxime', 'cefixime', 'cefpodoxime', 'ceftriaxone', 'cefotaxime', 'ceftazidime', 'cefalexin', 'cephalexin', 'cefadroxil',
  'doxycycline', 'tetracycline', 'oxytetracycline', 'minocycline',
  'metronidazole', 'tinidazole', 'secnidazole', 'ornidazole',
  'clindamycin', 'gentamicin', 'gentamycin', 'amikacin', 'streptomycin',
  'cotrimoxazole', 'co-trimoxazole', 'sulfamethoxazole', 'trimethoprim',
  'nitrofurantoin', 'chloramphenicol', 'vancomycin', 'meropenem', 'imipenem', 'linezolid',
  'rifampicin', 'rifampin', 'isoniazid', 'fusidic'
]) AS t
ON CONFLICT (term) DO NOTHING;

-- Prescription-only medicines: class words, injectables and common active ingredients.
INSERT INTO public.otc_excluded_terms (term, reason)
SELECT t, 'prescription_only' FROM unnest(ARRAY[
  'antihypertensive', 'antidiabetic', 'antiviral', 'antiretroviral', 'insulin',
  'injection', 'injectable', 'infusion', 'iv fluid', 'steroid', 'cardiovascular',
  'anticonvulsant', 'antiepileptic', 'antipsychotic', 'antidepressant', 'anticoagulant',
  'chemotherapy', 'cytotoxic', 'controlled drug',
  'amlodipine', 'atenolol', 'bisoprolol', 'captopril', 'enalapril', 'lisinopril', 'losartan', 'valsartan', 'telmisartan',
  'nifedipine', 'hydrochlorothiazide', 'furosemide', 'spironolactone',
  'metformin', 'glibenclamide', 'gliclazide', 'glimepiride',
  'atorvastatin', 'simvastatin', 'rosuvastatin', 'warfarin', 'clopidogrel',
  'diazepam', 'lorazepam', 'alprazolam', 'tramadol', 'codeine', 'morphine', 'pethidine',
  'prednisolone', 'prednisone', 'dexamethasone', 'betamethasone', 'hydrocortisone', 'methylprednisolone',
  'carbamazepine', 'phenytoin', 'phenobarbital', 'misoprostol', 'oxytocin'
]) AS t
ON CONFLICT (term) DO NOTHING;

-- Why a product is excluded, or NULL when no listed word matches. Internal: only the functions
-- below call it.
CREATE OR REPLACE FUNCTION public.otc_exclusion_reason(p_name TEXT, p_brand TEXT, p_category TEXT)
RETURNS TEXT
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT CASE t.reason WHEN 'antibiotic' THEN 'an antibiotic' ELSE 'a prescription-only medicine' END
  FROM public.otc_excluded_terms t
  WHERE position(t.term IN lower(concat_ws(' ', p_name, p_brand, p_category))) > 0
  ORDER BY (t.reason = 'antibiotic') DESC, t.term
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.otc_exclusion_reason(TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Refuse to approve an excluded product
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.block_excluded_otc_approval()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_product public.products%ROWTYPE;
  v_reason TEXT;
BEGIN
  SELECT * INTO v_product FROM public.products WHERE id = NEW.product_id;
  v_reason := public.otc_exclusion_reason(v_product.name, v_product.brand, v_product.category);
  IF v_reason IS NOT NULL THEN
    RAISE EXCEPTION '% cannot be approved for OTC medicine sellers: it looks like %.', v_product.name, v_reason;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_block_excluded_otc_approval ON public.otc_permitted_products;
CREATE TRIGGER trg_block_excluded_otc_approval
  BEFORE INSERT ON public.otc_permitted_products
  FOR EACH ROW
  EXECUTE FUNCTION public.block_excluded_otc_approval();

-- ---------------------------------------------------------------------------
-- 3. A new term withdraws approvals it matches
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.withdraw_excluded_otc_approvals()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row RECORD;
BEGIN
  FOR v_row IN
    SELECT p.id, p.name, p.wholesaler_id,
      public.otc_exclusion_reason(p.name, p.brand, p.category) AS reason
    FROM public.otc_permitted_products a
    JOIN public.products p ON p.id = a.product_id
  LOOP
    IF v_row.reason IS NOT NULL THEN
      DELETE FROM public.otc_permitted_products WHERE product_id = v_row.id;
      PERFORM public.write_audit_log(
        'OTC approval withdrawn automatically',
        COALESCE((SELECT b.name FROM public.businesses b WHERE b.id = v_row.wholesaler_id), 'Wholesaler'),
        'product',
        v_row.id,
        v_row.name,
        jsonb_build_object('reason', 'Added to the OTC exclusion list: ' || v_row.reason),
        _business_id => v_row.wholesaler_id
      );
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_withdraw_excluded_otc_approvals ON public.otc_excluded_terms;
CREATE TRIGGER trg_withdraw_excluded_otc_approvals
  AFTER INSERT ON public.otc_excluded_terms
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.withdraw_excluded_otc_approvals();

-- ---------------------------------------------------------------------------
-- 4. The admin list says which products are excluded
-- ---------------------------------------------------------------------------
-- Same function as 20261219100000, with one extra field on each row: excluded_reason.
CREATE OR REPLACE FUNCTION public.admin_list_otc_products(
  p_search TEXT DEFAULT NULL,
  p_filter TEXT DEFAULT 'all',
  p_limit INTEGER DEFAULT 25,
  p_offset INTEGER DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_search TEXT := NULLIF(btrim(COALESCE(p_search, '')), '');
  v_filter TEXT := COALESCE(NULLIF(btrim(COALESCE(p_filter, '')), ''), 'all');
  v_result JSONB;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Only platform admins can see the OTC medicine list.';
  END IF;
  IF v_filter NOT IN ('all', 'approved', 'not_approved') THEN
    RAISE EXCEPTION 'Unknown filter.';
  END IF;

  WITH matching AS (
    SELECT p.id, p.name, p.brand, p.category, p.form, p.pack_size, p.active,
      b.name AS wholesaler_name, a.basis, a.approved_at
    FROM public.products p
    JOIN public.businesses b ON b.id = p.wholesaler_id
    LEFT JOIN public.otc_permitted_products a ON a.product_id = p.id
    WHERE (v_search IS NULL
        OR p.name ILIKE '%' || v_search || '%'
        OR COALESCE(p.brand, '') ILIKE '%' || v_search || '%'
        OR b.name ILIKE '%' || v_search || '%')
      AND (v_filter = 'all' OR (v_filter = 'approved') = (a.product_id IS NOT NULL))
  ),
  page AS (
    SELECT * FROM matching ORDER BY name, id
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 25), 1), 100)
    OFFSET GREATEST(COALESCE(p_offset, 0), 0)
  )
  SELECT jsonb_build_object(
    'total', (SELECT count(*) FROM matching),
    'approved_total', (SELECT count(*) FROM public.otc_permitted_products),
    'rows', COALESCE((
      SELECT jsonb_agg(
        to_jsonb(page) || jsonb_build_object('excluded_reason', public.otc_exclusion_reason(page.name, page.brand, page.category))
        ORDER BY page.name, page.id)
      FROM page), '[]'::JSONB)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_list_otc_products(TEXT, TEXT, INTEGER, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_list_otc_products(TEXT, TEXT, INTEGER, INTEGER) TO authenticated;
