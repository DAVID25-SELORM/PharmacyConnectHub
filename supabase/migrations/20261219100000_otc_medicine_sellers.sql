-- OTC medicine sellers (OTCMS).
--
-- An OTC medicine seller buys from wholesalers like a pharmacy, so it keeps businesses.type =
-- 'pharmacy' and is marked facility_kind = 'otc_medicine_seller' (the same pattern as hospitals and
-- clinics). Unlike a hospital or clinic it is RESTRICTED. The database, not the screen, enforces:
--
--   1. It can order only products a platform admin has approved for OTC medicine sellers. The list
--      starts EMPTY: until an admin approves products, an OTC seller can order nothing.
--   2. An approval is withdrawn automatically if the wholesaler changes what the product is
--      (name, brand, form, pack size, category or supplier).
--   3. It can order only while the business is approved AND an admin has recorded an unexpired
--      licence for its current licence number.
--   4. The same checks run again when its order is accepted, packed or dispatched, so a withdrawn
--      approval or an expired licence stops goods that have not left yet. Cancelling always works.
--   5. It sees only approved products in the catalogue, and cannot send quote requests (RFQs) yet.
--   6. Only an admin can change an OTC seller's business type or kind.
--
-- This file ships no list of medicines. Which medicines are permitted is a regulatory decision for
-- a qualified person, recorded product by product with the basis for it.

-- ---------------------------------------------------------------------------
-- 1. The account kind
-- ---------------------------------------------------------------------------
ALTER TABLE public.businesses DROP CONSTRAINT IF EXISTS businesses_facility_kind_check;
ALTER TABLE public.businesses ADD CONSTRAINT businesses_facility_kind_check
  CHECK (facility_kind IS NULL OR (facility_kind IN ('hospital_clinic', 'otc_medicine_seller') AND type = 'pharmacy'));

CREATE OR REPLACE FUNCTION public.guard_business_facility_kind()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Checked first, against what the caller asked for: without this, switching to wholesaler and
  -- back would return an OTC seller as an unrestricted pharmacy.
  IF TG_OP = 'UPDATE'
    AND OLD.facility_kind = 'otc_medicine_seller'
    AND auth.uid() IS NOT NULL
    AND NOT public.has_role(auth.uid(), 'admin')
    AND (NEW.type IS DISTINCT FROM OLD.type OR NEW.facility_kind IS DISTINCT FROM OLD.facility_kind) THEN
    RAISE EXCEPTION 'Only admins can change the type of an OTC medicine seller account.';
  END IF;

  IF NEW.type <> 'pharmacy' THEN
    NEW.facility_kind := NULL;
  END IF;

  IF TG_OP = 'UPDATE'
    AND NEW.facility_kind IS DISTINCT FROM OLD.facility_kind
    AND auth.uid() IS NOT NULL
    AND NOT public.has_role(auth.uid(), 'admin')
    AND NOT (NEW.type <> 'pharmacy' AND OLD.type = 'pharmacy' AND NEW.facility_kind IS NULL) THEN
    RAISE EXCEPTION 'Only admins can change whether a business is a hospital or clinic.';
  END IF;

  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------
-- 2. Records: verified licences and approved products
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.otc_seller_licences (
  business_id UUID PRIMARY KEY REFERENCES public.businesses(id) ON DELETE CASCADE,
  licence_number TEXT NOT NULL,
  expires_on DATE NOT NULL,
  verified_by UUID NOT NULL,
  verified_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.otc_permitted_products (
  product_id UUID PRIMARY KEY REFERENCES public.products(id) ON DELETE CASCADE,
  basis TEXT NOT NULL CHECK (char_length(btrim(basis)) BETWEEN 5 AND 500),
  approved_by UUID NOT NULL,
  approved_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Written only by the admin functions below; readable directly only by admins.
ALTER TABLE public.otc_seller_licences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.otc_permitted_products ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.otc_seller_licences, public.otc_permitted_products FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.otc_seller_licences, public.otc_permitted_products TO authenticated;
DROP POLICY IF EXISTS "Admins read OTC licences" ON public.otc_seller_licences;
CREATE POLICY "Admins read OTC licences" ON public.otc_seller_licences
  FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'));
DROP POLICY IF EXISTS "Admins read OTC products" ON public.otc_permitted_products;
CREATE POLICY "Admins read OTC products" ON public.otc_permitted_products
  FOR SELECT TO authenticated USING (public.has_role(auth.uid(), 'admin'));

-- A wholesaler must not be able to turn an approved product into a different one.
CREATE OR REPLACE FUNCTION public.withdraw_otc_approval_on_product_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF ROW(NEW.name, NEW.brand, NEW.form, NEW.pack_size, NEW.category, NEW.wholesaler_id)
     IS NOT DISTINCT FROM ROW(OLD.name, OLD.brand, OLD.form, OLD.pack_size, OLD.category, OLD.wholesaler_id) THEN
    RETURN NEW;
  END IF;

  DELETE FROM public.otc_permitted_products WHERE product_id = NEW.id;
  IF FOUND THEN
    PERFORM public.write_audit_log(
      'OTC approval withdrawn automatically',
      COALESCE((SELECT b.name FROM public.businesses b WHERE b.id = OLD.wholesaler_id), 'Wholesaler'),
      'product',
      NEW.id,
      NEW.name,
      jsonb_build_object(
        'reason', 'Product details changed',
        'before', jsonb_build_object('name', OLD.name, 'brand', OLD.brand, 'form', OLD.form, 'pack_size', OLD.pack_size, 'category', OLD.category),
        'after', jsonb_build_object('name', NEW.name, 'brand', NEW.brand, 'form', NEW.form, 'pack_size', NEW.pack_size, 'category', NEW.category)
      ),
      _business_id => OLD.wholesaler_id
    );
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_withdraw_otc_approval ON public.products;
CREATE TRIGGER trg_withdraw_otc_approval
  AFTER UPDATE ON public.products
  FOR EACH ROW
  EXECUTE FUNCTION public.withdraw_otc_approval_on_product_change();

-- ---------------------------------------------------------------------------
-- 3. The rules
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_otc_seller(p_business_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.businesses b
    WHERE b.id = p_business_id AND b.facility_kind = 'otc_medicine_seller'
  );
$$;

-- NULL when an OTC seller may order; otherwise why it may not.
CREATE OR REPLACE FUNCTION public.otc_ordering_block_reason(p_business_id UUID)
RETURNS TEXT
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT CASE
    WHEN b.verification_status <> 'approved' THEN 'This account is not approved yet.'
    WHEN l.business_id IS NULL THEN 'The licence for this account has not been verified yet.'
    WHEN l.licence_number IS DISTINCT FROM btrim(COALESCE(b.license_number, ''))
      THEN 'The licence number has changed since it was verified.'
    WHEN l.expires_on < current_date THEN 'The verified licence has expired.'
  END
  FROM public.businesses b
  LEFT JOIN public.otc_seller_licences l ON l.business_id = b.id
  WHERE b.id = p_business_id;
$$;

REVOKE ALL ON FUNCTION public.is_otc_seller(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.otc_ordering_block_reason(UUID) FROM PUBLIC, anon, authenticated;

-- Every route that puts a product on an order ends here: checkout, quote awards, direct inserts and
-- anything added later.
CREATE OR REPLACE FUNCTION public.enforce_otc_order_item()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_buyer UUID;
  v_reason TEXT;
BEGIN
  IF TG_OP = 'UPDATE'
    AND NEW.order_id = OLD.order_id
    AND NEW.product_id IS NOT DISTINCT FROM OLD.product_id
    AND NEW.quantity <= OLD.quantity THEN
    RETURN NEW;
  END IF;

  SELECT o.pharmacy_id INTO v_buyer FROM public.orders o WHERE o.id = NEW.order_id;
  IF NOT public.is_otc_seller(v_buyer) THEN
    RETURN NEW;
  END IF;

  v_reason := public.otc_ordering_block_reason(v_buyer);
  IF v_reason IS NOT NULL THEN
    RAISE EXCEPTION 'This OTC medicine seller cannot order. %', v_reason;
  END IF;

  -- FOR SHARE: an approval cannot be withdrawn between this check and the end of the checkout.
  PERFORM 1 FROM public.otc_permitted_products p WHERE p.product_id = NEW.product_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION '% is not approved for OTC medicine sellers.', NEW.product_name;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_otc_order_item ON public.order_items;
CREATE TRIGGER trg_enforce_otc_order_item
  BEFORE INSERT OR UPDATE ON public.order_items
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_otc_order_item();

CREATE OR REPLACE FUNCTION public.enforce_otc_order_progress()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_reason TEXT;
  v_product TEXT;
  v_moved_buyer BOOLEAN := NEW.pharmacy_id IS DISTINCT FROM OLD.pharmacy_id;
BEGIN
  IF NOT v_moved_buyer THEN
    IF NEW.status IS NOT DISTINCT FROM OLD.status
      OR NEW.status NOT IN ('accepted', 'picking', 'packed', 'ready_for_dispatch', 'dispatched', 'delivered')
      -- Goods that have already left can still be recorded as delivered.
      OR (NEW.status = 'delivered' AND OLD.status = 'dispatched') THEN
      RETURN NEW;
    END IF;
  END IF;

  IF NOT public.is_otc_seller(NEW.pharmacy_id) THEN
    RETURN NEW;
  END IF;

  v_reason := public.otc_ordering_block_reason(NEW.pharmacy_id);
  IF v_reason IS NOT NULL THEN
    RAISE EXCEPTION 'This order is for an OTC medicine seller and cannot proceed. %', v_reason;
  END IF;

  SELECT i.product_name INTO v_product
  FROM public.order_items i
  WHERE i.order_id = NEW.id
    AND NOT EXISTS (SELECT 1 FROM public.otc_permitted_products p WHERE p.product_id = i.product_id)
  LIMIT 1;
  IF v_product IS NOT NULL THEN
    RAISE EXCEPTION 'This order is for an OTC medicine seller and cannot proceed: % is not approved for OTC medicine sellers. Cancel the order or ask the platform admin to review the product.', v_product;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_otc_order_progress ON public.orders;
CREATE TRIGGER trg_enforce_otc_order_progress
  BEFORE UPDATE ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_otc_order_progress();

-- Back-order shipments leave on their own status, so they need the same check.
CREATE OR REPLACE FUNCTION public.enforce_otc_shipment_progress()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_buyer UUID;
  v_reason TEXT;
  v_product TEXT;
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status OR NEW.status NOT IN ('packed', 'dispatched') THEN
    RETURN NEW;
  END IF;

  SELECT o.pharmacy_id INTO v_buyer FROM public.orders o WHERE o.id = NEW.order_id;
  IF NOT public.is_otc_seller(v_buyer) THEN
    RETURN NEW;
  END IF;

  v_reason := public.otc_ordering_block_reason(v_buyer);
  IF v_reason IS NOT NULL THEN
    RAISE EXCEPTION 'This shipment is for an OTC medicine seller and cannot proceed. %', v_reason;
  END IF;

  SELECT l.product_name INTO v_product
  FROM public.order_shipment_lines l
  WHERE l.shipment_id = NEW.id
    AND NOT EXISTS (SELECT 1 FROM public.otc_permitted_products p WHERE p.product_id = l.product_id)
  LIMIT 1;
  IF v_product IS NOT NULL THEN
    RAISE EXCEPTION 'This shipment is for an OTC medicine seller and cannot proceed: % is not approved for OTC medicine sellers.', v_product;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_otc_shipment_progress ON public.order_shipments;
CREATE TRIGGER trg_enforce_otc_shipment_progress
  BEFORE UPDATE ON public.order_shipments
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_otc_shipment_progress();

-- Quote requests are free text and reach wholesalers before any product is chosen, so they stay off
-- for OTC sellers until they can be limited to approved products.
CREATE OR REPLACE FUNCTION public.block_otc_rfq()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF public.is_otc_seller(NEW.pharmacy_id) THEN
    RAISE EXCEPTION 'Quote requests are not available to OTC medicine seller accounts.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_block_otc_rfq ON public.rfqs;
CREATE TRIGGER trg_block_otc_rfq
  BEFORE INSERT ON public.rfqs
  FOR EACH ROW
  EXECUTE FUNCTION public.block_otc_rfq();

-- ---------------------------------------------------------------------------
-- 4. Catalogue: an OTC seller sees approved products only
-- ---------------------------------------------------------------------------
-- True only for a signed-in user whose businesses are all OTC sellers (and who is not an admin).
-- Someone who also works for a pharmacy or wholesaler keeps that catalogue; ordering for the OTC
-- business is still blocked by the triggers above.
CREATE OR REPLACE FUNCTION public.current_user_sees_otc_catalogue_only()
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  WITH mine AS (
    SELECT b.facility_kind FROM public.business_staff s
    JOIN public.businesses b ON b.id = s.business_id
    WHERE s.user_id = auth.uid() AND s.status = 'active'
    UNION ALL
    SELECT b.facility_kind FROM public.businesses b WHERE b.owner_id = auth.uid()
  )
  SELECT auth.uid() IS NOT NULL
    AND NOT public.has_role(auth.uid(), 'admin')
    AND EXISTS (SELECT 1 FROM mine WHERE facility_kind = 'otc_medicine_seller')
    AND NOT EXISTS (SELECT 1 FROM mine WHERE facility_kind IS DISTINCT FROM 'otc_medicine_seller');
$$;

CREATE OR REPLACE FUNCTION public.is_otc_permitted_product(p_product_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT EXISTS (SELECT 1 FROM public.otc_permitted_products p WHERE p.product_id = p_product_id);
$$;

REVOKE ALL ON FUNCTION public.current_user_sees_otc_catalogue_only() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_otc_permitted_product(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_user_sees_otc_catalogue_only() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_otc_permitted_product(UUID) TO authenticated;

-- RESTRICTIVE: narrows what the existing policies allow and never widens it. The (SELECT ...) makes
-- the user check run once per query, so other buyers pay no per-product cost.
DROP POLICY IF EXISTS "OTC sellers see approved products only" ON public.products;
CREATE POLICY "OTC sellers see approved products only" ON public.products
  AS RESTRICTIVE FOR SELECT TO authenticated
  USING (
    NOT (SELECT public.current_user_sees_otc_catalogue_only())
    OR public.is_otc_permitted_product(id)
  );

-- ---------------------------------------------------------------------------
-- 5. Admin and buyer functions
-- ---------------------------------------------------------------------------
-- Same function as before, now also accepting the OTC kind.
CREATE OR REPLACE FUNCTION public.admin_set_facility_kind(p_business_id UUID, p_kind TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_biz public.businesses%ROWTYPE;
  v_kind TEXT := NULLIF(btrim(COALESCE(p_kind, '')), '');
  v_status public.verification_status;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Only platform admins can change this.';
  END IF;

  IF v_kind IS NOT NULL AND v_kind NOT IN ('hospital_clinic', 'otc_medicine_seller') THEN
    RAISE EXCEPTION 'Unknown facility kind.';
  END IF;

  SELECT * INTO v_biz FROM public.businesses WHERE id = p_business_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Business not found.';
  END IF;

  IF v_kind IS NOT NULL AND v_biz.type <> 'pharmacy' THEN
    RAISE EXCEPTION 'Only a pharmacy-type business can be a hospital, clinic or OTC medicine seller. Change its type first.';
  END IF;

  IF v_biz.facility_kind IS NOT DISTINCT FROM v_kind THEN
    RETURN jsonb_build_object('business_id', v_biz.id, 'facility_kind', v_kind, 'verification_status', v_biz.verification_status);
  END IF;

  -- Leaving the OTC kind lifts restrictions, and the licence that was checked belongs to the OTC
  -- kind, so an approved business goes back to review.
  v_status := v_biz.verification_status;
  IF v_biz.facility_kind = 'otc_medicine_seller' THEN
    DELETE FROM public.otc_seller_licences WHERE business_id = p_business_id;
    IF v_status = 'approved' THEN
      v_status := 'pending';
    END IF;
  END IF;

  UPDATE public.businesses SET facility_kind = v_kind, verification_status = v_status WHERE id = p_business_id;

  PERFORM public.write_audit_log(
    'Facility kind changed',
    v_biz.name,
    'business',
    v_biz.id,
    COALESCE(v_biz.license_number, v_biz.id::TEXT),
    jsonb_build_object('from_kind', v_biz.facility_kind, 'to_kind', v_kind,
      'from_status', v_biz.verification_status, 'to_status', v_status)
  );

  RETURN jsonb_build_object('business_id', v_biz.id, 'facility_kind', v_kind, 'verification_status', v_status);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_set_otc_licence(p_business_id UUID, p_expires_on DATE)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_biz public.businesses%ROWTYPE;
  v_number TEXT;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Only platform admins can verify a licence.';
  END IF;

  SELECT * INTO v_biz FROM public.businesses WHERE id = p_business_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Business not found.';
  END IF;
  IF v_biz.facility_kind IS DISTINCT FROM 'otc_medicine_seller' THEN
    RAISE EXCEPTION 'This business is not an OTC medicine seller.';
  END IF;

  v_number := btrim(COALESCE(v_biz.license_number, ''));
  IF v_number = '' THEN
    RAISE EXCEPTION 'This business has no licence number on record.';
  END IF;
  IF p_expires_on IS NULL OR p_expires_on < current_date THEN
    RAISE EXCEPTION 'Enter a licence expiry date that has not passed.';
  END IF;
  IF p_expires_on > current_date + INTERVAL '5 years' THEN
    RAISE EXCEPTION 'The expiry date is more than five years away. Check it against the licence.';
  END IF;

  INSERT INTO public.otc_seller_licences (business_id, licence_number, expires_on, verified_by, verified_at)
  VALUES (p_business_id, v_number, p_expires_on, auth.uid(), now())
  ON CONFLICT (business_id) DO UPDATE
    SET licence_number = EXCLUDED.licence_number, expires_on = EXCLUDED.expires_on,
        verified_by = EXCLUDED.verified_by, verified_at = EXCLUDED.verified_at;

  PERFORM public.write_audit_log(
    'OTC licence verified', v_biz.name, 'business', v_biz.id, v_number,
    jsonb_build_object('expires_on', p_expires_on), _business_id => v_biz.id);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_set_otc_products(p_product_ids UUID[], p_approved BOOLEAN, p_basis TEXT DEFAULT NULL)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_basis TEXT := btrim(COALESCE(p_basis, ''));
  v_product RECORD;
  v_changed INTEGER := 0;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN
    RAISE EXCEPTION 'Only platform admins can change the OTC medicine list.';
  END IF;
  IF p_approved IS NULL OR COALESCE(cardinality(p_product_ids), 0) = 0 THEN
    RAISE EXCEPTION 'Choose at least one product.';
  END IF;
  IF cardinality(p_product_ids) > 100 THEN
    RAISE EXCEPTION 'Change at most 100 products at a time.';
  END IF;
  IF p_approved AND char_length(v_basis) NOT BETWEEN 5 AND 500 THEN
    RAISE EXCEPTION 'Say what the approval is based on (5 to 500 characters).';
  END IF;

  FOR v_product IN
    SELECT p.id, p.name, p.brand, p.form, p.pack_size, p.wholesaler_id, b.name AS wholesaler_name
    FROM public.products p JOIN public.businesses b ON b.id = p.wholesaler_id
    WHERE p.id = ANY (p_product_ids)
    FOR UPDATE OF p
  LOOP
    IF p_approved THEN
      INSERT INTO public.otc_permitted_products (product_id, basis, approved_by)
      VALUES (v_product.id, v_basis, auth.uid())
      ON CONFLICT (product_id) DO NOTHING;
    ELSE
      DELETE FROM public.otc_permitted_products WHERE product_id = v_product.id;
    END IF;

    IF FOUND THEN
      v_changed := v_changed + 1;
      PERFORM public.write_audit_log(
        CASE WHEN p_approved THEN 'OTC approval given' ELSE 'OTC approval withdrawn' END,
        v_product.wholesaler_name, 'product', v_product.id, v_product.name,
        jsonb_build_object('basis', NULLIF(v_basis, ''), 'brand', v_product.brand, 'form', v_product.form, 'pack_size', v_product.pack_size),
        _business_id => v_product.wholesaler_id);
    END IF;
  END LOOP;

  RETURN v_changed;
END;
$$;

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
    'rows', COALESCE((SELECT jsonb_agg(to_jsonb(page) ORDER BY page.name, page.id) FROM page), '[]'::JSONB)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

-- What the buyer's screens need: whether this business is an OTC seller and whether it can order.
CREATE OR REPLACE FUNCTION public.otc_ordering_status(p_business_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT (
    public.has_role(auth.uid(), 'admin')
    OR EXISTS (SELECT 1 FROM public.businesses b WHERE b.id = p_business_id AND b.owner_id = auth.uid())
    OR EXISTS (SELECT 1 FROM public.business_staff s WHERE s.business_id = p_business_id AND s.user_id = auth.uid() AND s.status = 'active')
  ) THEN
    RAISE EXCEPTION 'You do not have access to this business.';
  END IF;

  IF NOT public.is_otc_seller(p_business_id) THEN
    RETURN jsonb_build_object('is_otc_seller', false);
  END IF;

  RETURN jsonb_build_object(
    'is_otc_seller', true,
    'block_reason', public.otc_ordering_block_reason(p_business_id),
    'licence_expires_on', (SELECT l.expires_on FROM public.otc_seller_licences l WHERE l.business_id = p_business_id),
    'approved_product_count', (
      SELECT count(*) FROM public.otc_permitted_products a
      JOIN public.products p ON p.id = a.product_id AND p.active
      JOIN public.businesses w ON w.id = p.wholesaler_id AND w.verification_status = 'approved')
  );
END;
$$;

-- The sign-up screens offer "OTC medicine seller" only when this exists. Without it, an older
-- sign-up function would quietly register such an account as an unrestricted pharmacy.
CREATE OR REPLACE FUNCTION public.otc_seller_signup_available()
RETURNS BOOLEAN
LANGUAGE sql STABLE SET search_path = public
AS $$ SELECT true; $$;

REVOKE ALL ON FUNCTION public.admin_set_otc_licence(UUID, DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_set_otc_products(UUID[], BOOLEAN, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_list_otc_products(TEXT, TEXT, INTEGER, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.otc_ordering_status(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_set_otc_licence(UUID, DATE) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_set_otc_products(UUID[], BOOLEAN, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_list_otc_products(TEXT, TEXT, INTEGER, INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.otc_ordering_status(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.otc_seller_signup_available() TO anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6. Registration: the two functions below are the 20261214100000 versions with the OTC kind added
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  signup_role public.app_role;
  signup_business_name TEXT;
  signup_owner_is_superintendent BOOLEAN;
  signup_superintendent_name TEXT;
  signup_owner_full_name TEXT;
  signup_owner_phone TEXT;
  signup_public_phone TEXT;
  signup_public_email TEXT;
  signup_gps_address TEXT;
  signup_location_description TEXT;
  signup_working_hours TEXT;
  signup_superintendent_phone TEXT;
  signup_superintendent_email TEXT;
  created_business_id UUID;
  signup_facility_kind TEXT;
BEGIN
  signup_owner_full_name := NULLIF(BTRIM(COALESCE(NEW.raw_user_meta_data->>'full_name', '')), '');
  signup_owner_phone := NULLIF(BTRIM(COALESCE(NEW.raw_user_meta_data->>'phone', '')), '');

  INSERT INTO public.profiles (id, full_name, phone)
  VALUES (
    NEW.id,
    signup_owner_full_name,
    signup_owner_phone
  )
  ON CONFLICT (id) DO UPDATE
    SET full_name = COALESCE(EXCLUDED.full_name, public.profiles.full_name),
        phone = COALESCE(EXCLUDED.phone, public.profiles.phone),
        updated_at = now();

  IF COALESCE(NEW.raw_user_meta_data->>'is_staff_invite', '') = 'true' THEN
    RETURN NEW;
  END IF;

  signup_role := CASE
    WHEN COALESCE(NULLIF(BTRIM(NEW.raw_user_meta_data->>'role'), ''), 'pharmacy') IN ('admin', 'pharmacy', 'wholesaler')
      THEN COALESCE(NULLIF(BTRIM(NEW.raw_user_meta_data->>'role'), ''), 'pharmacy')::public.app_role
    ELSE 'pharmacy'::public.app_role
  END;

  INSERT INTO public.user_roles (user_id, role)
  VALUES (NEW.id, signup_role)
  ON CONFLICT (user_id, role) DO NOTHING;

  IF (SELECT COUNT(*) FROM auth.users) = 1 THEN
    INSERT INTO public.user_roles (user_id, role)
    VALUES (NEW.id, 'admin')
    ON CONFLICT (user_id, role) DO NOTHING;
  END IF;

  signup_business_name := NULLIF(BTRIM(COALESCE(NEW.raw_user_meta_data->>'business_name', '')), '');
  signup_owner_is_superintendent := CASE
    WHEN signup_role = 'pharmacy'::public.app_role
      THEN COALESCE((NEW.raw_user_meta_data->>'owner_is_superintendent')::BOOLEAN, true)
    ELSE true
  END;
  signup_superintendent_name := NULLIF(
    BTRIM(COALESCE(NEW.raw_user_meta_data->>'superintendent_name', '')),
    ''
  );
  signup_public_phone := NULLIF(
    BTRIM(
      COALESCE(
        NEW.raw_user_meta_data->>'public_phone',
        NEW.raw_user_meta_data->>'phone',
        ''
      )
    ),
    ''
  );
  signup_public_email := NULLIF(BTRIM(COALESCE(NEW.raw_user_meta_data->>'public_email', '')), '');
  signup_gps_address := NULLIF(
    BTRIM(
      COALESCE(
        NEW.raw_user_meta_data->>'gps_address',
        NEW.raw_user_meta_data->>'address',
        ''
      )
    ),
    ''
  );
  signup_location_description := NULLIF(
    BTRIM(COALESCE(NEW.raw_user_meta_data->>'location_description', '')),
    ''
  );
  signup_facility_kind := CASE
    WHEN signup_role = 'pharmacy'::public.app_role
      AND BTRIM(COALESCE(NEW.raw_user_meta_data->>'facility_kind', '')) IN ('hospital_clinic', 'otc_medicine_seller')
      THEN BTRIM(NEW.raw_user_meta_data->>'facility_kind')
    ELSE NULL
  END;
  IF signup_facility_kind = 'otc_medicine_seller' THEN
    signup_owner_is_superintendent := true;
    signup_superintendent_name := NULL;
  END IF;
  signup_working_hours := NULLIF(BTRIM(COALESCE(NEW.raw_user_meta_data->>'working_hours', '')), '');
  signup_superintendent_phone := NULLIF(
    BTRIM(COALESCE(NEW.raw_user_meta_data->>'superintendent_phone', '')),
    ''
  );
  signup_superintendent_email := NULLIF(
    BTRIM(COALESCE(NEW.raw_user_meta_data->>'superintendent_email', '')),
    ''
  );

  IF signup_role IN ('pharmacy'::public.app_role, 'wholesaler'::public.app_role)
    AND signup_business_name IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM public.businesses b
      WHERE b.owner_id = NEW.id
    ) THEN
    INSERT INTO public.businesses (
      owner_id,
      type,
      name,
      license_number,
      city,
      region,
      phone,
      address,
      public_email,
      working_hours,
      location_description,
      owner_is_superintendent,
      superintendent_name,
      facility_kind
    )
    VALUES (
      NEW.id,
      signup_role::TEXT::public.business_type,
      signup_business_name,
      NULLIF(BTRIM(COALESCE(NEW.raw_user_meta_data->>'license_number', '')), ''),
      NULLIF(BTRIM(COALESCE(NEW.raw_user_meta_data->>'city', '')), ''),
      NULLIF(BTRIM(COALESCE(NEW.raw_user_meta_data->>'region', '')), ''),
      signup_public_phone,
      signup_gps_address,
      signup_public_email,
      signup_working_hours,
      signup_location_description,
      signup_owner_is_superintendent,
      CASE
        WHEN signup_role = 'pharmacy'::public.app_role AND NOT signup_owner_is_superintendent
          THEN signup_superintendent_name
        ELSE NULL
      END,
      signup_facility_kind
    )
    RETURNING id INTO created_business_id;

    INSERT INTO public.business_private_contacts (
      business_id,
      owner_full_name,
      owner_phone,
      owner_email,
      superintendent_full_name,
      superintendent_phone,
      superintendent_email
    )
    VALUES (
      created_business_id,
      signup_owner_full_name,
      signup_owner_phone,
      NULLIF(BTRIM(COALESCE(NEW.email, '')), ''),
      CASE
        WHEN signup_role <> 'pharmacy'::public.app_role THEN NULL
        WHEN signup_owner_is_superintendent THEN signup_owner_full_name
        ELSE signup_superintendent_name
      END,
      CASE
        WHEN signup_role <> 'pharmacy'::public.app_role THEN NULL
        WHEN signup_owner_is_superintendent THEN signup_owner_phone
        ELSE signup_superintendent_phone
      END,
      CASE
        WHEN signup_role <> 'pharmacy'::public.app_role THEN NULL
        WHEN signup_owner_is_superintendent THEN NULLIF(BTRIM(COALESCE(NEW.email, '')), '')
        ELSE signup_superintendent_email
      END
    )
    ON CONFLICT (business_id) DO UPDATE
      SET owner_full_name = COALESCE(EXCLUDED.owner_full_name, public.business_private_contacts.owner_full_name),
          owner_phone = COALESCE(EXCLUDED.owner_phone, public.business_private_contacts.owner_phone),
          owner_email = COALESCE(EXCLUDED.owner_email, public.business_private_contacts.owner_email),
          superintendent_full_name = COALESCE(
            EXCLUDED.superintendent_full_name,
            public.business_private_contacts.superintendent_full_name
          ),
          superintendent_phone = COALESCE(
            EXCLUDED.superintendent_phone,
            public.business_private_contacts.superintendent_phone
          ),
          superintendent_email = COALESCE(
            EXCLUDED.superintendent_email,
            public.business_private_contacts.superintendent_email
          ),
          updated_at = now();
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_additional_business(
  _type TEXT,
  _name TEXT,
  _license_number TEXT,
  _city TEXT,
  _region TEXT,
  _phone TEXT,
  _public_email TEXT,
  _address TEXT DEFAULT NULL,
  _working_hours TEXT DEFAULT NULL,
  _location_description TEXT DEFAULT NULL,
  _owner_is_superintendent BOOLEAN DEFAULT TRUE,
  _superintendent_name TEXT DEFAULT NULL,
  _superintendent_phone TEXT DEFAULT NULL,
  _superintendent_email TEXT DEFAULT NULL,
  _facility_kind TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_type public.business_type;
  v_is_pharmacy BOOLEAN;
  v_owner_is_superintendent BOOLEAN;
  v_business_id UUID;
  v_owner_name TEXT;
  v_owner_phone TEXT;
  v_facility_kind TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'You must be signed in to add a business.';
  END IF;

  IF _type IS NULL OR _type NOT IN ('pharmacy', 'wholesaler') THEN
    RAISE EXCEPTION 'Choose Pharmacy or Wholesaler.';
  END IF;
  v_type := _type::public.business_type;
  v_is_pharmacy := (_type = 'pharmacy');

  IF length(btrim(COALESCE(_name, ''))) < 2 THEN RAISE EXCEPTION 'Business name is required.'; END IF;
  IF length(btrim(COALESCE(_license_number, ''))) < 3 THEN RAISE EXCEPTION 'License number is required.'; END IF;
  IF length(btrim(COALESCE(_city, ''))) < 2 THEN RAISE EXCEPTION 'City is required.'; END IF;
  IF length(btrim(COALESCE(_region, ''))) < 2 THEN RAISE EXCEPTION 'Region is required.'; END IF;
  IF length(btrim(COALESCE(_phone, ''))) < 7 THEN RAISE EXCEPTION 'Business phone is required.'; END IF;
  IF COALESCE(_public_email, '') !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
    RAISE EXCEPTION 'Enter a valid public business email.';
  END IF;

  -- Guard against runaway creation from a single login.
  IF (SELECT COUNT(*) FROM public.businesses b WHERE b.owner_id = v_uid) >= 10 THEN
    RAISE EXCEPTION 'This account already owns the maximum number of businesses.';
  END IF;

  -- Older accounts may have complete business contacts but an incomplete login profile.
  -- Reuse only contacts of a business owned by this caller; auth email still comes from auth.users.
  SELECT NULLIF(btrim(p.full_name), ''), NULLIF(btrim(p.phone), '')
  INTO v_owner_name, v_owner_phone FROM public.profiles p WHERE p.id = v_uid;
  SELECT COALESCE(v_owner_name, c.owner_full_name), COALESCE(v_owner_phone, c.owner_phone)
  INTO v_owner_name, v_owner_phone
  FROM (SELECT 1) seed
  LEFT JOIN LATERAL (
    SELECT pc.owner_full_name, pc.owner_phone
    FROM public.business_private_contacts pc JOIN public.businesses b ON b.id = pc.business_id
    WHERE b.owner_id = v_uid
    ORDER BY pc.updated_at DESC, pc.business_id LIMIT 1
  ) c ON true;
  IF NULLIF(btrim(v_owner_name), '') IS NULL OR NULLIF(btrim(v_owner_phone), '') IS NULL THEN
    RAISE EXCEPTION 'Your owner name and phone are incomplete. Ask an administrator to update your existing business owner details before adding another business.';
  END IF;

  v_facility_kind := CASE WHEN v_is_pharmacy AND btrim(COALESCE(_facility_kind, '')) IN ('hospital_clinic', 'otc_medicine_seller') THEN btrim(_facility_kind) END;
  -- An OTC seller has no superintendent pharmacist.
  v_owner_is_superintendent := CASE WHEN v_is_pharmacy AND v_facility_kind IS DISTINCT FROM 'otc_medicine_seller' THEN COALESCE(_owner_is_superintendent, TRUE) ELSE TRUE END;

  INSERT INTO public.businesses (
    owner_id, type, name, license_number, city, region, phone, address, public_email,
    working_hours, location_description, owner_is_superintendent, superintendent_name, facility_kind
  )
  VALUES (
    v_uid,
    v_type,
    btrim(_name),
    btrim(_license_number),
    btrim(_city),
    btrim(_region),
    btrim(_phone),
    NULLIF(btrim(COALESCE(_address, '')), ''),
    lower(btrim(_public_email)),
    NULLIF(btrim(COALESCE(_working_hours, '')), ''),
    NULLIF(btrim(COALESCE(_location_description, '')), ''),
    v_owner_is_superintendent,
    CASE WHEN v_is_pharmacy AND NOT v_owner_is_superintendent THEN NULLIF(btrim(COALESCE(_superintendent_name, '')), '') END,
    v_facility_kind
  )
  RETURNING id INTO v_business_id;

  -- Owner details were resolved from the caller's profile/owned contacts above.
  -- Superintendent details are only used for a pharmacy whose owner is not the
  -- superintendent, and that trigger validates them.
  INSERT INTO public.business_private_contacts (
    business_id, owner_full_name, owner_phone, superintendent_full_name, superintendent_phone, superintendent_email
  )
  VALUES (
    v_business_id, v_owner_name, v_owner_phone,
    CASE WHEN v_is_pharmacy AND NOT v_owner_is_superintendent THEN NULLIF(btrim(COALESCE(_superintendent_name, '')), '') END,
    CASE WHEN v_is_pharmacy AND NOT v_owner_is_superintendent THEN NULLIF(btrim(COALESCE(_superintendent_phone, '')), '') END,
    CASE WHEN v_is_pharmacy AND NOT v_owner_is_superintendent THEN NULLIF(btrim(COALESCE(_superintendent_email, '')), '') END
  );

  RETURN v_business_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.create_additional_business(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_additional_business(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN, TEXT, TEXT, TEXT, TEXT) TO authenticated;
