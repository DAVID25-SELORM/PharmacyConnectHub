-- Order recall and order drafts.
--
-- A pharmacy or hospital can now:
--   * CALL BACK an order the wholesaler has not accepted yet (status 'pending'). The order is withdrawn
--     (cancelled with recalled_at set), so every existing cancellation step runs as it does today:
--     reserved stock and batches go back, credit exposure is released, open amendments are withdrawn,
--     the RFQ link and back-orders are closed. Its lines are kept as an ORDER DRAFT.
--   * EDIT AND RESEND an order the wholesaler cancelled. The cancelled order's lines become a draft too.
--
-- A draft is only a list of lines. The pharmacy opens it in the normal cart, changes it there, and places
-- it through the normal checkout, so prices, discounts, minimums, stock, credit and classification are
-- all checked again exactly as for any order. The checkout API then links the new order to the one it
-- replaces (replaces_order_id) and the draft is removed. The wholesaler sees what changed.
--
-- Who may do this: the staff who may place orders (owner, manager, cashier of an approved pharmacy;
-- can_use_reorder_lists(..., TRUE)). Every pharmacy staff member can see the drafts.
--
-- Not allowed (the pharmacy is told why and asked to contact the wholesaler):
--   * an order the wholesaler has accepted (any status after 'pending');
--   * an online-payment order with a payment started, paid or under review;
--   * an order created from a quotation (RFQ), whose quoted prices the cart cannot reproduce.
--
-- Nothing existing is replaced. One existing function (the order status notification) is patched only if
-- its body matches; otherwise the patch is skipped with a notice and the pharmacy just also receives the
-- usual "your order is now cancelled" message when it calls an order back.

-- ---------------------------------------------------------------------------
-- 1. Columns on orders
-- ---------------------------------------------------------------------------
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS recalled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS recalled_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS replaces_order_id UUID REFERENCES public.orders(id) ON DELETE RESTRICT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_recalled_is_cancelled') THEN
    ALTER TABLE public.orders ADD CONSTRAINT orders_recalled_is_cancelled
      CHECK (recalled_at IS NULL OR status = 'cancelled');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_replaces_not_self') THEN
    ALTER TABLE public.orders ADD CONSTRAINT orders_replaces_not_self
      CHECK (replaces_order_id IS NULL OR replaces_order_id <> id);
  END IF;
END $$;

-- An order can be replaced once.
CREATE UNIQUE INDEX IF NOT EXISTS orders_replaces_order_id_uniq
  ON public.orders (replaces_order_id) WHERE replaces_order_id IS NOT NULL;

-- Nobody edits these three columns directly; only the functions below (running as the owner) may.
CREATE OR REPLACE FUNCTION public.protect_order_recall_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF current_setting('app.order_recall', true) = 'on' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.recalled_at IS NOT NULL OR NEW.recalled_by IS NOT NULL OR NEW.replaces_order_id IS NOT NULL THEN
      RAISE EXCEPTION 'Recall details are set by the system only.';
    END IF;
  ELSIF NEW.recalled_at IS DISTINCT FROM OLD.recalled_at
     OR NEW.recalled_by IS DISTINCT FROM OLD.recalled_by
     OR NEW.replaces_order_id IS DISTINCT FROM OLD.replaces_order_id THEN
    RAISE EXCEPTION 'Recall details are set by the system only.';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.protect_order_recall_columns() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_protect_order_recall_columns ON public.orders;
CREATE TRIGGER trg_protect_order_recall_columns
  BEFORE INSERT OR UPDATE OF recalled_at, recalled_by, replaces_order_id ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.protect_order_recall_columns();

-- A called-back order stays cancelled: a wholesaler whose screen still shows it as new must not be able
-- to accept it (its stock and credit have already been released).
CREATE OR REPLACE FUNCTION public.block_reopening_recalled_order()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF OLD.recalled_at IS NOT NULL AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'Order % was called back by the buyer to make changes, so it can no longer be processed. A revised order may follow.', OLD.order_number;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.block_reopening_recalled_order() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_block_reopening_recalled_order ON public.orders;
CREATE TRIGGER trg_block_reopening_recalled_order
  BEFORE UPDATE OF status ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.block_reopening_recalled_order();

-- ---------------------------------------------------------------------------
-- 2. Drafts
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.order_drafts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  pharmacy_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  wholesaler_id UUID NOT NULL REFERENCES public.businesses(id) ON DELETE CASCADE,
  source_order_id UUID NOT NULL UNIQUE REFERENCES public.orders(id) ON DELETE CASCADE,
  source_order_number TEXT NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('recalled', 'cancelled')),
  cancellation_reason TEXT,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS order_drafts_pharmacy_idx ON public.order_drafts (pharmacy_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.order_draft_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  draft_id UUID NOT NULL REFERENCES public.order_drafts(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  product_name TEXT NOT NULL DEFAULT '',
  quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 100000),
  purchase_category TEXT,
  UNIQUE (draft_id, product_id)
);
CREATE INDEX IF NOT EXISTS order_draft_items_draft_idx ON public.order_draft_items (draft_id);

ALTER TABLE public.order_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_draft_items ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Pharmacy members read order drafts" ON public.order_drafts;
CREATE POLICY "Pharmacy members read order drafts" ON public.order_drafts
  FOR SELECT TO authenticated USING (public.can_use_reorder_lists(pharmacy_id, FALSE));
DROP POLICY IF EXISTS "Pharmacy members read order draft items" ON public.order_draft_items;
CREATE POLICY "Pharmacy members read order draft items" ON public.order_draft_items
  FOR SELECT TO authenticated USING (EXISTS (
    SELECT 1 FROM public.order_drafts d WHERE d.id = draft_id AND public.can_use_reorder_lists(d.pharmacy_id, FALSE)));

-- Read only for signed-in users; every change goes through the functions below.
REVOKE ALL ON public.order_drafts, public.order_draft_items FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.order_drafts, public.order_draft_items TO authenticated;

-- Internal: copy an order's lines into a new draft (or return the existing draft).
CREATE OR REPLACE FUNCTION public._order_draft_from_order(p_order public.orders, p_origin TEXT)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_draft UUID;
BEGIN
  SELECT id INTO v_draft FROM public.order_drafts WHERE source_order_id = p_order.id;
  IF v_draft IS NOT NULL THEN
    RETURN v_draft;
  END IF;

  INSERT INTO public.order_drafts (pharmacy_id, wholesaler_id, source_order_id, source_order_number, origin, cancellation_reason, created_by)
  VALUES (p_order.pharmacy_id, p_order.wholesaler_id, p_order.id, p_order.order_number, p_origin,
    left(p_order.cancellation_reason, 500), auth.uid())
  RETURNING id INTO v_draft;

  -- One line per product (an order can hold the same product twice, e.g. split by purchase category).
  INSERT INTO public.order_draft_items (draft_id, product_id, product_name, quantity, purchase_category)
  SELECT v_draft, i.product_id, left(max(i.product_name), 200), LEAST(sum(i.quantity), 100000)::INTEGER,
    CASE WHEN count(DISTINCT i.purchase_category::TEXT) = 1 THEN max(i.purchase_category::TEXT) END
  FROM public.order_items i
  WHERE i.order_id = p_order.id
  GROUP BY i.product_id;

  RETURN v_draft;
END;
$$;
REVOKE ALL ON FUNCTION public._order_draft_from_order(public.orders, TEXT) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Call back an order the wholesaler has not accepted
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.recall_order(p_order_id UUID)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.orders;
  v_pharmacy TEXT;
  v_draft UUID;
  v_actor_email TEXT;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'You must be signed in to call back an order.';
  END IF;

  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND OR NOT public.can_use_reorder_lists(v_order.pharmacy_id, FALSE) THEN
    RAISE EXCEPTION 'Order not found.';
  END IF;
  IF NOT public.can_use_reorder_lists(v_order.pharmacy_id, TRUE) THEN
    RAISE EXCEPTION 'Only staff who can place orders can call an order back.';
  END IF;
  IF v_order.status::TEXT <> 'pending' THEN
    RAISE EXCEPTION 'Order % can no longer be called back: the wholesaler has already %. Contact them to change it.',
      v_order.order_number,
      CASE v_order.status::TEXT WHEN 'cancelled' THEN 'cancelled it' ELSE 'accepted it' END;
  END IF;
  IF v_order.rfq_confirmation_id IS NOT NULL THEN
    RAISE EXCEPTION 'Order % came from a quotation, so it cannot be called back here. Contact the wholesaler to change it.', v_order.order_number;
  END IF;
  IF v_order.payment_status::TEXT <> 'unpaid'
     OR EXISTS (SELECT 1 FROM public.order_payment_attempts a
                WHERE a.order_id = v_order.id AND a.status IN ('initiated', 'pending', 'succeeded', 'flagged')) THEN
    RAISE EXCEPTION 'Order % has an online payment started or made, so it cannot be called back. Contact the wholesaler to change it.', v_order.order_number;
  END IF;

  PERFORM set_config('app.order_recall', 'on', true);
  UPDATE public.orders
  SET status = 'cancelled',
      cancellation_reason = 'Called back by the buyer to make changes.',
      recalled_at = now(),
      recalled_by = auth.uid()
  WHERE id = v_order.id
  RETURNING * INTO v_order;
  PERFORM set_config('app.order_recall', 'off', true);

  v_draft := public._order_draft_from_order(v_order, 'recalled');

  SELECT name INTO v_pharmacy FROM public.businesses WHERE id = v_order.pharmacy_id;
  SELECT email INTO v_actor_email FROM auth.users WHERE id = auth.uid();
  PERFORM public.write_audit_log(
    'Order called back', v_pharmacy, 'order', v_order.id, v_order.order_number,
    jsonb_build_object('wholesaler_id', v_order.wholesaler_id, 'draft_id', v_draft, 'total_ghs', v_order.total_ghs),
    auth.uid(), v_actor_email, NULL, v_order.pharmacy_id);

  BEGIN
    PERFORM public.notify_business(v_order.wholesaler_id, ARRAY['owner', 'manager', 'cashier', 'warehouse'], 'order_recalled',
      'Order called back',
      COALESCE(v_pharmacy, 'The buyer') || ' called back order #' || v_order.order_number
        || ' to make changes. Do not prepare it. A revised order may follow.',
      '/wholesaler?tab=orders', jsonb_build_object('order_id', v_order.id, 'order_number', v_order.order_number));
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'recall_order notification failed: %', SQLERRM;
  END;

  RETURN v_draft;
END;
$$;
REVOKE ALL ON FUNCTION public.recall_order(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.recall_order(UUID) TO authenticated;

-- ---------------------------------------------------------------------------
-- 4. Turn a cancelled order into a draft (wholesaler-cancelled, or a recalled one whose draft was discarded)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_order_draft(p_order_id UUID)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order public.orders;
  v_replacement TEXT;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'You must be signed in.';
  END IF;
  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND OR NOT public.can_use_reorder_lists(v_order.pharmacy_id, FALSE) THEN
    RAISE EXCEPTION 'Order not found.';
  END IF;
  IF NOT public.can_use_reorder_lists(v_order.pharmacy_id, TRUE) THEN
    RAISE EXCEPTION 'Only staff who can place orders can edit and resend an order.';
  END IF;
  IF v_order.status::TEXT <> 'cancelled' THEN
    RAISE EXCEPTION 'Only a cancelled order can be edited and sent again.';
  END IF;
  SELECT order_number INTO v_replacement FROM public.orders WHERE replaces_order_id = v_order.id;
  IF v_replacement IS NOT NULL THEN
    RAISE EXCEPTION 'Order % was already sent again as order %.', v_order.order_number, v_replacement;
  END IF;
  RETURN public._order_draft_from_order(v_order, CASE WHEN v_order.recalled_at IS NOT NULL THEN 'recalled' ELSE 'cancelled' END);
END;
$$;
REVOKE ALL ON FUNCTION public.create_order_draft(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_order_draft(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.discard_order_draft(p_draft_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_pharmacy UUID;
BEGIN
  SELECT pharmacy_id INTO v_pharmacy FROM public.order_drafts WHERE id = p_draft_id;
  IF v_pharmacy IS NULL OR NOT public.can_use_reorder_lists(v_pharmacy, FALSE) THEN
    RAISE EXCEPTION 'Draft not found.';
  END IF;
  IF NOT public.can_use_reorder_lists(v_pharmacy, TRUE) THEN
    RAISE EXCEPTION 'Only staff who can place orders can discard a draft.';
  END IF;
  DELETE FROM public.order_drafts WHERE id = p_draft_id;
END;
$$;
REVOKE ALL ON FUNCTION public.discard_order_draft(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.discard_order_draft(UUID) TO authenticated;

-- ---------------------------------------------------------------------------
-- 5. Link the orders a checkout just placed to the orders they replace (called by the checkout API)
-- ---------------------------------------------------------------------------
-- Every order of one checkout is created in one transaction, so it carries the same created_at as the
-- checkout request row. A source order is linked only to the new order from the SAME wholesaler, and only
-- if it belongs to the same pharmacy, is cancelled and has not been replaced yet. Returns how many links
-- were made; a source that does not qualify is skipped, never an error (the order itself is already placed).
CREATE OR REPLACE FUNCTION public.link_revised_orders(
  _caller_id UUID, _pharmacy_id UUID, _request_id UUID, _source_order_ids UUID[]
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_request public.marketplace_checkout_requests;
  v_source public.orders;
  v_new public.orders;
  v_pharmacy TEXT;
  v_links INTEGER := 0;
BEGIN
  IF COALESCE(cardinality(_source_order_ids), 0) = 0 THEN
    RETURN 0;
  END IF;
  IF cardinality(_source_order_ids) > 50 THEN
    RAISE EXCEPTION 'Too many revised orders in one checkout.';
  END IF;
  SELECT * INTO v_request FROM public.marketplace_checkout_requests
  WHERE pharmacy_id = _pharmacy_id AND request_id = _request_id;
  IF NOT FOUND OR v_request.caller_id <> _caller_id OR v_request.order_count IS NULL THEN
    RETURN 0;
  END IF;
  SELECT name INTO v_pharmacy FROM public.businesses WHERE id = _pharmacy_id;

  FOR v_source IN
    SELECT * FROM public.orders
    WHERE id = ANY (_source_order_ids) AND pharmacy_id = _pharmacy_id AND status = 'cancelled'
    ORDER BY created_at
    FOR UPDATE
  LOOP
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.orders r WHERE r.replaces_order_id = v_source.id);

    SELECT * INTO v_new FROM public.orders o
    WHERE o.pharmacy_id = _pharmacy_id AND o.wholesaler_id = v_source.wholesaler_id
      AND o.created_at = v_request.created_at AND o.replaces_order_id IS NULL AND o.id <> v_source.id
    ORDER BY o.id
    LIMIT 1
    FOR UPDATE;
    CONTINUE WHEN NOT FOUND;

    PERFORM set_config('app.order_recall', 'on', true);
    UPDATE public.orders SET replaces_order_id = v_source.id WHERE id = v_new.id;
    PERFORM set_config('app.order_recall', 'off', true);
    DELETE FROM public.order_drafts WHERE source_order_id = v_source.id;
    v_links := v_links + 1;

    PERFORM public.write_audit_log(
      'Revised order sent', v_pharmacy, 'order', v_new.id, v_new.order_number,
      jsonb_build_object('replaces_order_id', v_source.id, 'replaces_order_number', v_source.order_number,
        'previous_total_ghs', v_source.total_ghs, 'new_total_ghs', v_new.total_ghs),
      _caller_id, (SELECT email FROM auth.users WHERE id = _caller_id), NULL, _pharmacy_id);

    BEGIN
      PERFORM public.notify_business(v_new.wholesaler_id, ARRAY['owner', 'manager', 'cashier', 'warehouse'], 'order_revised',
        'Revised order received',
        COALESCE(v_pharmacy, 'The buyer') || ' sent order #' || v_new.order_number || ' to replace order #'
          || v_source.order_number || '. Open it to see what changed.',
        '/wholesaler?tab=orders', jsonb_build_object('order_id', v_new.id, 'replaces_order_id', v_source.id));
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'link_revised_orders notification failed: %', SQLERRM;
    END;
  END LOOP;

  RETURN v_links;
END;
$$;
REVOKE ALL ON FUNCTION public.link_revised_orders(UUID, UUID, UUID, UUID[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.link_revised_orders(UUID, UUID, UUID, UUID[]) TO service_role;

-- ---------------------------------------------------------------------------
-- 6. Load specific catalogue offers by id (so a draft can be opened even when those products are not on the
--    catalogue page that is loaded). Same rows and shape as search_marketplace_catalogue; runs as the caller.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.marketplace_offers_by_ids(p_product_ids UUID[])
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT COALESCE(jsonb_agg(
    to_jsonb(p) || jsonb_build_object(
      'master_product_id', m.id,
      'name', m.name,
      'generic_name', m.generic_name,
      'brand', m.brand_name,
      'form', m.dosage_form,
      'pack_size', m.pack_size,
      'category', c.name,
      'wholesaler', jsonb_build_object(
        'id', b.id, 'name', b.name, 'city', b.city,
        'region', b.region, 'verification_status', b.verification_status
      )
    ) ORDER BY m.name, p.price_ghs, p.id
  ), '[]'::JSONB)
  FROM public.wholesaler_products w
  JOIN public.products p ON p.id = w.id AND p.active
  JOIN public.master_products m ON m.id = w.product_id AND m.active
  LEFT JOIN public.product_categories c ON c.id = m.category_id
  JOIN public.businesses b ON b.id = w.wholesaler_id AND b.verification_status = 'approved'
  WHERE w.active
    AND auth.uid() IS NOT NULL
    AND w.id = ANY (p_product_ids[1:200]);
$$;
REVOKE ALL ON FUNCTION public.marketplace_offers_by_ids(UUID[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.marketplace_offers_by_ids(UUID[]) TO authenticated;

-- ---------------------------------------------------------------------------
-- 7. The pharmacy does not need a "your order is now cancelled" message for an order it called back itself.
--    Patched only if the deployed body is the expected one.
-- ---------------------------------------------------------------------------
DO $patch$
DECLARE
  v_def TEXT := replace(pg_get_functiondef('public.notify_order_status_changed()'::regprocedure), E'\r', '');
  v_old TEXT := E'  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN\n    RETURN NEW;\n  END IF;';
  v_new TEXT := E'  IF NEW.status IS NOT DISTINCT FROM OLD.status OR NEW.recalled_at IS NOT NULL THEN\n    RETURN NEW;\n  END IF;';
BEGIN
  IF strpos(v_def, 'NEW.recalled_at IS NOT NULL') > 0 THEN
    RETURN;
  END IF;
  IF (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old) <> 1 THEN
    RAISE NOTICE 'notify_order_status_changed has an unexpected body; left unchanged.';
    RETURN;
  END IF;
  EXECUTE replace(v_def, v_old, v_new);
END
$patch$;
