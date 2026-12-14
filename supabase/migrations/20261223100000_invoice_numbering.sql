-- Per-wholesaler invoice numbering, and order numbers that count upward.
--
-- Until now an order's invoice used its order number: 'ORD-' plus 6 random digits. A wholesaler's
-- invoices were therefore out of order with large gaps, and a random pick could clash with a number
-- already used.
--
-- From this migration on:
--   * every wholesaler has a short invoice code (businesses.invoice_code), e.g. ABC;
--   * when the wholesaler accepts an order (its first move out of pending other than cancelling) the
--     order gets the next number in that wholesaler's own series: ABC-INV-000001, ABC-INV-000002, ...
--     The number is taken in the same transaction as the acceptance, so a failed acceptance uses no
--     number and two acceptances at the same moment get consecutive numbers;
--   * orders that are called back or rejected while pending never take a number;
--   * an invoice cancelled after acceptance keeps its number;
--   * orders already accepted before this migration keep their ORD number as their invoice reference;
--   * new order numbers count upward from ORD-1000001 and cannot clash with the old 6-digit ones.
--
-- Nobody can write the invoice columns directly. The code can be changed by the wholesaler's owner or
-- manager until the first invoice is issued, and after that only by a platform admin, with a reason.

-- ---------------------------------------------------------------------------------------------
-- 1. Order numbers count upward.
-- ---------------------------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS public.order_number_seq START WITH 1000001 MINVALUE 1000001;
GRANT USAGE ON SEQUENCE public.order_number_seq TO authenticated, service_role;
ALTER TABLE public.orders ALTER COLUMN order_number SET DEFAULT ('ORD-' || nextval('public.order_number_seq')::TEXT);

-- ---------------------------------------------------------------------------------------------
-- 2. Invoice code per wholesaler.
-- ---------------------------------------------------------------------------------------------
ALTER TABLE public.businesses ADD COLUMN IF NOT EXISTS invoice_code TEXT;
DO $$ BEGIN
  ALTER TABLE public.businesses ADD CONSTRAINT businesses_invoice_code_format
    CHECK (invoice_code IS NULL OR invoice_code ~ '^[A-Z][A-Z0-9]{1,5}$');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE UNIQUE INDEX IF NOT EXISTS businesses_invoice_code_uniq ON public.businesses(invoice_code) WHERE invoice_code IS NOT NULL;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS invoice_number TEXT,
  ADD COLUMN IF NOT EXISTS invoice_seq BIGINT,
  ADD COLUMN IF NOT EXISTS invoice_issued_at TIMESTAMPTZ;
DO $$ BEGIN
  ALTER TABLE public.orders ADD CONSTRAINT orders_invoice_columns_together CHECK (
    (invoice_number IS NULL) = (invoice_seq IS NULL) AND (invoice_seq IS NULL) = (invoice_issued_at IS NULL));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE public.orders ADD CONSTRAINT orders_invoice_seq_positive CHECK (invoice_seq IS NULL OR invoice_seq > 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE UNIQUE INDEX IF NOT EXISTS orders_invoice_number_uniq ON public.orders(invoice_number) WHERE invoice_number IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS orders_wholesaler_invoice_seq_uniq ON public.orders(wholesaler_id, invoice_seq) WHERE invoice_seq IS NOT NULL;

-- True when the code is held by another business, or appears in another wholesaler's invoice numbers
-- (a code changed by an admin stays reserved for the invoices already issued with it).
CREATE OR REPLACE FUNCTION public._invoice_code_taken(p_code TEXT, p_business_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.businesses b WHERE b.invoice_code = p_code AND b.id IS DISTINCT FROM p_business_id)
      OR EXISTS (SELECT 1 FROM public.orders o
                 WHERE o.invoice_number LIKE p_code || '-INV-%' AND o.wholesaler_id IS DISTINCT FROM p_business_id);
$$;

-- A free code from the business name: initials of up to three words (or the first letters of a
-- one-word name), then a digit added if that is taken.
CREATE OR REPLACE FUNCTION public._suggest_invoice_code(p_name TEXT, p_business_id UUID)
RETURNS TEXT LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_words TEXT[];
  v_base TEXT := '';
  v_try TEXT;
  i INTEGER;
BEGIN
  v_words := ARRAY(SELECT w FROM regexp_split_to_table(upper(coalesce(p_name, '')), '[^A-Z0-9]+') w
                   WHERE w <> '' AND w !~ '^(LTD|LIMITED|CO|COMPANY|AND|THE|OF|ENTERPRISE|ENTERPRISES|GH|GHANA)$');
  IF coalesce(array_length(v_words, 1), 0) >= 2 THEN
    FOR i IN 1 .. least(array_length(v_words, 1), 3) LOOP v_base := v_base || left(v_words[i], 1); END LOOP;
  ELSIF coalesce(array_length(v_words, 1), 0) = 1 THEN
    v_base := left(v_words[1], 3);
  END IF;
  v_base := regexp_replace(v_base, '^[0-9]+', '');
  IF length(v_base) < 2 THEN v_base := 'WS'; END IF;
  IF NOT public._invoice_code_taken(v_base, p_business_id) THEN RETURN v_base; END IF;
  FOR i IN 2 .. 999 LOOP
    v_try := left(v_base, 6 - length(i::TEXT)) || i::TEXT;
    IF NOT public._invoice_code_taken(v_try, p_business_id) THEN RETURN v_try; END IF;
  END LOOP;
  RAISE EXCEPTION 'Could not find a free invoice code for %.', p_name;
END $$;

-- The code is only written through the functions below (they set app.invoice_code for the
-- transaction). New wholesalers get a suggested code automatically.
CREATE OR REPLACE FUNCTION public.guard_business_invoice_code()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF coalesce(current_setting('app.invoice_code', true), '') = 'on' THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.invoice_code := CASE WHEN NEW.type = 'wholesaler' THEN public._suggest_invoice_code(NEW.name, NEW.id) END;
    RETURN NEW;
  END IF;
  IF NEW.invoice_code IS DISTINCT FROM OLD.invoice_code THEN
    RAISE EXCEPTION 'Change the invoice code from the document settings.' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_guard_business_invoice_code ON public.businesses;
CREATE TRIGGER trg_guard_business_invoice_code BEFORE INSERT OR UPDATE OF invoice_code ON public.businesses
  FOR EACH ROW EXECUTE FUNCTION public.guard_business_invoice_code();

-- Fill a suggested code for every existing wholesaler, oldest first.
DO $$
DECLARE r RECORD;
BEGIN
  PERFORM set_config('app.invoice_code', 'on', true);
  FOR r IN SELECT id, name FROM public.businesses WHERE type = 'wholesaler' AND invoice_code IS NULL ORDER BY created_at, id LOOP
    UPDATE public.businesses SET invoice_code = public._suggest_invoice_code(r.name, r.id) WHERE id = r.id;
  END LOOP;
  PERFORM set_config('app.invoice_code', '', true);
END $$;

-- ---------------------------------------------------------------------------------------------
-- 3. One counter per wholesaler.
-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.wholesaler_invoice_counters (
  wholesaler_id UUID PRIMARY KEY REFERENCES public.businesses(id) ON DELETE CASCADE,
  last_number BIGINT NOT NULL DEFAULT 0 CHECK (last_number >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.wholesaler_invoice_counters ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.wholesaler_invoice_counters FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.wholesaler_invoice_counters TO authenticated;
DROP POLICY IF EXISTS "Wholesaler staff read their invoice counter" ON public.wholesaler_invoice_counters;
CREATE POLICY "Wholesaler staff read their invoice counter" ON public.wholesaler_invoice_counters
  FOR SELECT TO authenticated USING (
    EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = wholesaler_invoice_counters.wholesaler_id AND b.owner_id = auth.uid())
    OR public.is_business_staff(auth.uid(), wholesaler_id)
    OR public.has_role(auth.uid(), 'admin'));

-- ---------------------------------------------------------------------------------------------
-- 4. Give the invoice number on acceptance, and keep the invoice columns read-only.
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.assign_order_invoice_number()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_code TEXT;
  v_name TEXT;
  v_n BIGINT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.invoice_number IS NOT NULL OR NEW.invoice_seq IS NOT NULL OR NEW.invoice_issued_at IS NOT NULL THEN
      RAISE EXCEPTION 'Invoice numbers are given by the system.' USING ERRCODE = '42501';
    END IF;
  ELSIF (NEW.invoice_number, NEW.invoice_seq, NEW.invoice_issued_at)
        IS DISTINCT FROM (OLD.invoice_number, OLD.invoice_seq, OLD.invoice_issued_at) THEN
    RAISE EXCEPTION 'Invoice numbers cannot be changed.' USING ERRCODE = '42501';
  END IF;

  IF NEW.invoice_number IS NOT NULL OR NEW.status::TEXT IN ('pending', 'cancelled') THEN RETURN NEW; END IF;
  -- Only the first acceptance numbers an order. Orders already past pending before this migration
  -- (or accepted once before) keep their ORD number as the invoice reference.
  IF TG_OP = 'UPDATE' AND (OLD.status::TEXT NOT IN ('pending', 'cancelled') OR OLD.accepted_at IS NOT NULL) THEN
    RETURN NEW;
  END IF;

  SELECT invoice_code, name INTO v_code, v_name FROM public.businesses WHERE id = NEW.wholesaler_id;
  IF v_code IS NULL THEN
    v_code := public._suggest_invoice_code(v_name, NEW.wholesaler_id);
    PERFORM set_config('app.invoice_code', 'on', true);
    UPDATE public.businesses SET invoice_code = v_code WHERE id = NEW.wholesaler_id;
    PERFORM set_config('app.invoice_code', '', true);
  END IF;

  -- The row lock on the counter makes simultaneous acceptances wait for each other; a rolled-back
  -- acceptance rolls the counter back too, so no number is lost.
  INSERT INTO public.wholesaler_invoice_counters AS c (wholesaler_id, last_number) VALUES (NEW.wholesaler_id, 1)
  ON CONFLICT (wholesaler_id) DO UPDATE SET last_number = c.last_number + 1, updated_at = now()
  RETURNING c.last_number INTO v_n;

  NEW.invoice_seq := v_n;
  NEW.invoice_number := v_code || '-INV-' || lpad(v_n::TEXT, 6, '0');
  NEW.invoice_issued_at := now();
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_assign_order_invoice_number ON public.orders;
CREATE TRIGGER trg_assign_order_invoice_number BEFORE INSERT OR UPDATE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.assign_order_invoice_number();

-- ---------------------------------------------------------------------------------------------
-- 5. Reading and changing the code.
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_invoice_numbering(p_business_id UUID)
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE v_b public.businesses; v_last BIGINT;
BEGIN
  SELECT * INTO v_b FROM public.businesses WHERE id = p_business_id;
  IF v_b.id IS NULL OR auth.uid() IS NULL
     OR NOT (public.can_act_for_business(p_business_id, 'read') OR public.has_role(auth.uid(), 'admin')) THEN
    RAISE EXCEPTION 'Business access required.' USING ERRCODE = '42501';
  END IF;
  SELECT last_number INTO v_last FROM public.wholesaler_invoice_counters WHERE wholesaler_id = p_business_id;
  v_last := coalesce(v_last, 0);
  RETURN jsonb_build_object(
    'invoice_code', v_b.invoice_code,
    'issued', v_last,
    'locked', v_last > 0,
    'can_change', v_last = 0 AND public.can_act_for_business(p_business_id, 'manage'),
    'next_invoice', CASE WHEN v_b.invoice_code IS NULL THEN NULL
                         ELSE v_b.invoice_code || '-INV-' || lpad((v_last + 1)::TEXT, 6, '0') END);
END $$;

CREATE OR REPLACE FUNCTION public._apply_invoice_code(p_business_id UUID, p_code TEXT, p_reason TEXT, p_admin BOOLEAN)
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_b public.businesses; v_code TEXT := upper(btrim(coalesce(p_code, ''))); v_last BIGINT; v_email TEXT;
BEGIN
  SELECT * INTO v_b FROM public.businesses WHERE id = p_business_id FOR UPDATE;
  IF v_b.id IS NULL OR v_b.type <> 'wholesaler' THEN RAISE EXCEPTION 'Only wholesalers have an invoice code.'; END IF;
  IF v_code !~ '^[A-Z][A-Z0-9]{1,5}$' THEN
    RAISE EXCEPTION 'Use 2 to 6 letters or digits, starting with a letter (for example ABC).';
  END IF;
  IF v_code = v_b.invoice_code THEN RETURN v_code; END IF;
  SELECT last_number INTO v_last FROM public.wholesaler_invoice_counters WHERE wholesaler_id = p_business_id FOR UPDATE;
  IF coalesce(v_last, 0) > 0 AND NOT p_admin THEN
    RAISE EXCEPTION 'The invoice code is locked because invoices have already been issued with it. Ask DrugXOne support to change it.';
  END IF;
  IF public._invoice_code_taken(v_code, p_business_id) THEN
    RAISE EXCEPTION 'The code % is already used by another wholesaler.', v_code;
  END IF;
  PERFORM set_config('app.invoice_code', 'on', true);
  UPDATE public.businesses SET invoice_code = v_code WHERE id = p_business_id;
  PERFORM set_config('app.invoice_code', '', true);
  SELECT email INTO v_email FROM auth.users WHERE id = auth.uid();
  PERFORM public.write_audit_log(
    'Invoice code changed', v_b.name, 'business', v_b.id, v_code,
    jsonb_build_object('from', v_b.invoice_code, 'to', v_code, 'invoices_issued', coalesce(v_last, 0),
                       'by_admin', p_admin, 'reason', p_reason),
    auth.uid(), v_email, NULL, v_b.id);
  RETURN v_code;
END $$;

CREATE OR REPLACE FUNCTION public.set_invoice_code(p_business_id UUID, p_code TEXT)
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.can_act_for_business(p_business_id, 'manage') THEN
    RAISE EXCEPTION 'Only the owner or a manager can change the invoice code.' USING ERRCODE = '42501';
  END IF;
  RETURN public._apply_invoice_code(p_business_id, p_code, NULL, FALSE);
END $$;

CREATE OR REPLACE FUNCTION public.admin_set_invoice_code(p_business_id UUID, p_code TEXT, p_reason TEXT)
RETURNS TEXT LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Platform admin access required.' USING ERRCODE = '42501';
  END IF;
  IF length(btrim(coalesce(p_reason, ''))) < 5 THEN RAISE EXCEPTION 'Give a reason for changing the code.'; END IF;
  RETURN public._apply_invoice_code(p_business_id, p_code, left(btrim(p_reason), 500), TRUE);
END $$;

-- Admin check: for each wholesaler the numbered invoices should run 1..counter with no gap.
CREATE OR REPLACE FUNCTION public.invoice_numbering_check()
RETURNS TABLE(wholesaler_id UUID, wholesaler TEXT, invoice_code TEXT, counter BIGINT, invoices BIGINT,
              highest BIGINT, ok BOOLEAN)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Platform admin access required.' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT b.id, b.name, b.invoice_code, coalesce(c.last_number, 0), coalesce(o.n, 0), coalesce(o.hi, 0),
         coalesce(c.last_number, 0) = coalesce(o.n, 0) AND coalesce(o.n, 0) = coalesce(o.hi, 0)
  FROM public.businesses b
  LEFT JOIN public.wholesaler_invoice_counters c ON c.wholesaler_id = b.id
  LEFT JOIN (SELECT x.wholesaler_id, count(*) n, max(x.invoice_seq) hi FROM public.orders x
             WHERE x.invoice_seq IS NOT NULL GROUP BY x.wholesaler_id) o ON o.wholesaler_id = b.id
  WHERE b.type = 'wholesaler'
  ORDER BY 7, 2;
END $$;

REVOKE ALL ON FUNCTION public._invoice_code_taken(TEXT, UUID), public._suggest_invoice_code(TEXT, UUID),
  public.guard_business_invoice_code(), public.assign_order_invoice_number(),
  public._apply_invoice_code(UUID, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.get_invoice_numbering(UUID), public.set_invoice_code(UUID, TEXT),
  public.admin_set_invoice_code(UUID, TEXT, TEXT), public.invoice_numbering_check() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_invoice_numbering(UUID), public.set_invoice_code(UUID, TEXT),
  public.admin_set_invoice_code(UUID, TEXT, TEXT), public.invoice_numbering_check() TO authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 6. Pharmacy order list: return the invoice number and let search find it. Patched in place;
--    skipped with a notice if the function body is not the one expected.
-- ---------------------------------------------------------------------------------------------
DO $$
DECLARE v_def TEXT; v_new TEXT;
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO v_def FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'list_pharmacy_orders_scoped' LIMIT 1;
  IF v_def IS NULL OR position('o.invoice_number' IN v_def) > 0 THEN RETURN; END IF;
  v_new := replace(v_def, 'SELECT o.id, o.order_number,', 'SELECT o.id, o.order_number, o.invoice_number,');
  v_new := replace(v_new, 'OR o.order_number ILIKE ''%'' || btrim(p_search) || ''%''',
                   'OR o.order_number ILIKE ''%'' || btrim(p_search) || ''%'' OR o.invoice_number ILIKE ''%'' || btrim(p_search) || ''%''');
  IF (length(v_new) - length(v_def)) <> length(' o.invoice_number,') + length(' OR o.invoice_number ILIKE ''%'' || btrim(p_search) || ''%''') THEN
    RAISE NOTICE 'list_pharmacy_orders_scoped was not in the expected shape; invoice search not added.';
    RETURN;
  END IF;
  EXECUTE v_new;
END $$;

-- Credit invoice register: let search find invoice numbers too (same in-place patch rules).
DO $$
DECLARE v_def TEXT; v_new TEXT;
  a1 TEXT := 'SELECT o.id AS oid, o.order_number AS onum,';
  b1 TEXT := 'SELECT o.id AS oid, o.order_number AS onum, o.invoice_number AS inum,';
  a2 TEXT := 'position(v_search IN lower(sh.onum)) > 0';
  b2 TEXT := 'position(v_search IN lower(sh.onum)) > 0 OR position(v_search IN lower(coalesce(sh.inum, ''''))) > 0';
BEGIN
  SELECT pg_get_functiondef(p.oid) INTO v_def FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public' AND p.proname = 'credit_invoice_register' LIMIT 1;
  IF v_def IS NULL OR position('o.invoice_number' IN v_def) > 0 THEN RETURN; END IF;
  IF (length(v_def) - length(replace(v_def, a1, ''))) <> length(a1)
     OR (length(v_def) - length(replace(v_def, a2, ''))) <> length(a2) THEN
    RAISE NOTICE 'credit_invoice_register was not in the expected shape; invoice search not added.';
    RETURN;
  END IF;
  v_new := replace(replace(v_def, a1, b1), a2, b2);
  EXECUTE v_new;
END $$;

COMMENT ON COLUMN public.orders.invoice_number IS
  'Wholesaler invoice number (CODE-INV-000123), given when the wholesaler first accepts the order. NULL for orders accepted before per-wholesaler numbering; those use order_number.';
COMMENT ON COLUMN public.businesses.invoice_code IS
  'Short code that starts this wholesaler''s invoice numbers. Changeable by owner/manager until the first invoice, then by platform admins only.';
