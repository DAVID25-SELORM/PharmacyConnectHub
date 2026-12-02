-- OTC medicine sellers: let a platform admin edit the exclusion word list from the admin screen.
--
-- Migration 20261220100000 added otc_excluded_terms (words that mark a product as an antibiotic or a
-- prescription-only medicine, so it cannot be approved for OTC medicine sellers). Changing the list
-- needed SQL. This adds three admin-only functions, so the admin OTC medicines page can do it:
--
--   admin_preview_otc_exclusion_term  how many products a word would match, and how many of those are
--                                     approved today (they would be withdrawn). Changes nothing.
--   admin_add_otc_excluded_term       adds a word. The existing trigger withdraws matching approvals.
--   admin_remove_otc_excluded_term    removes a word. A reason is required, because it loosens the rule.
--
-- Every change is written to the activity log. The table stays closed to direct writes.

CREATE OR REPLACE FUNCTION public.admin_preview_otc_exclusion_term(p_term TEXT)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_term TEXT := lower(regexp_replace(btrim(COALESCE(p_term, '')), '\s+', ' ', 'g'));
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Only platform admins can change the OTC exclusion words.';
  END IF;
  IF char_length(v_term) < 4 THEN
    RAISE EXCEPTION 'Use at least 4 letters.';
  END IF;

  RETURN jsonb_build_object(
    'term', v_term,
    'products', (
      SELECT count(*) FROM public.products p
      WHERE position(v_term IN lower(concat_ws(' ', p.name, p.brand, p.category))) > 0),
    'approved', (
      SELECT count(*) FROM public.otc_permitted_products a
      JOIN public.products p ON p.id = a.product_id
      WHERE position(v_term IN lower(concat_ws(' ', p.name, p.brand, p.category))) > 0),
    'already_listed', EXISTS (SELECT 1 FROM public.otc_excluded_terms t WHERE t.term = v_term)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_add_otc_excluded_term(p_term TEXT, p_reason TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_term TEXT := lower(regexp_replace(btrim(COALESCE(p_term, '')), '\s+', ' ', 'g'));
  v_before BIGINT;
  v_after BIGINT;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Only platform admins can change the OTC exclusion words.';
  END IF;
  IF char_length(v_term) < 4 THEN
    RAISE EXCEPTION 'Use at least 4 letters.';
  END IF;
  IF char_length(v_term) > 60 OR v_term !~ '^[a-z0-9][a-z0-9 -]*[a-z0-9]$' THEN
    RAISE EXCEPTION 'Use letters, numbers, spaces and hyphens only (up to 60 characters).';
  END IF;
  IF p_reason IS NULL OR p_reason NOT IN ('antibiotic', 'prescription_only') THEN
    RAISE EXCEPTION 'Choose antibiotic or prescription-only.';
  END IF;
  IF EXISTS (SELECT 1 FROM public.otc_excluded_terms t WHERE t.term = v_term) THEN
    RAISE EXCEPTION 'This word is already on the list.';
  END IF;

  SELECT count(*) INTO v_before FROM public.otc_permitted_products;
  -- The AFTER INSERT trigger withdraws every approval the new word matches.
  INSERT INTO public.otc_excluded_terms (term, reason) VALUES (v_term, p_reason);
  SELECT count(*) INTO v_after FROM public.otc_permitted_products;

  PERFORM public.write_audit_log(
    'OTC exclusion word added',
    'Platform',
    'otc_exclusion_term',
    md5('otc_exclusion_term:' || v_term)::UUID,
    v_term,
    jsonb_build_object('reason', p_reason, 'approvals_withdrawn', v_before - v_after)
  );

  RETURN jsonb_build_object('term', v_term, 'withdrawn', v_before - v_after);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_remove_otc_excluded_term(p_term TEXT, p_note TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_term TEXT := lower(regexp_replace(btrim(COALESCE(p_term, '')), '\s+', ' ', 'g'));
  v_note TEXT := btrim(COALESCE(p_note, ''));
  v_reason TEXT;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Only platform admins can change the OTC exclusion words.';
  END IF;
  IF char_length(v_note) NOT BETWEEN 5 AND 500 THEN
    RAISE EXCEPTION 'Say why this word is being removed (5 to 500 characters).';
  END IF;

  DELETE FROM public.otc_excluded_terms WHERE term = v_term RETURNING reason INTO v_reason;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'That word is not on the list.';
  END IF;

  PERFORM public.write_audit_log(
    'OTC exclusion word removed',
    'Platform',
    'otc_exclusion_term',
    md5('otc_exclusion_term:' || v_term)::UUID,
    v_term,
    jsonb_build_object('reason', v_reason, 'note', v_note)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_preview_otc_exclusion_term(TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_add_otc_excluded_term(TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_remove_otc_excluded_term(TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_preview_otc_exclusion_term(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_add_otc_excluded_term(TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_remove_otc_excluded_term(TEXT, TEXT) TO authenticated;
