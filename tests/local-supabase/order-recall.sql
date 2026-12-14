-- Order recall and drafts (migration 20261222100000).
-- Run after setup.sql on a throwaway database with every migration applied:  psql -v ON_ERROR_STOP=1
-- NOT rolled back: each checkout needs its own transaction (orders of one checkout share created_at).
-- Every name and number here is invented.

DELETE FROM zz.results;
CREATE TABLE zz.o(k TEXT PRIMARY KEY, id UUID);
CREATE FUNCTION zz.id(p_key TEXT) RETURNS UUID LANGUAGE sql AS $$
  SELECT id FROM zz.o WHERE k = p_key UNION ALL SELECT id FROM zz.u WHERE k = p_key LIMIT 1;
$$;
CREATE FUNCTION zz.try(p_sql TEXT) RETURNS TEXT LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN 'OK';
EXCEPTION WHEN OTHERS THEN
  RETURN 'ERR: ' || SQLERRM;
END $$;
CREATE FUNCTION zz.stock(p_key TEXT) RETURNS INTEGER LANGUAGE sql AS $$
  SELECT stock FROM public.products WHERE id = zz.id(p_key);
$$;
-- A checkout through the same wrapper the API uses; returns the order count, or -1.
CREATE FUNCTION zz.checkout(p_request TEXT, p_caller TEXT, p_items JSONB) RETURNS INTEGER LANGUAGE plpgsql AS $$
DECLARE v_req UUID := gen_random_uuid();
BEGIN
  INSERT INTO zz.o VALUES (p_request, v_req);
  RETURN public.create_marketplace_orders_once(zz.id(p_caller), zz.id('ph'), v_req, p_items, '{}', '{}');
END $$;
CREATE FUNCTION zz.item(p_product TEXT, p_qty INTEGER) RETURNS JSONB LANGUAGE sql AS $$
  SELECT jsonb_build_object('productId', zz.id(p_product), 'quantity', p_qty, 'category', 'cash_private');
$$;
CREATE FUNCTION zz.order_of(p_request TEXT, p_wholesaler TEXT) RETURNS UUID LANGUAGE sql AS $$
  SELECT o.id FROM public.orders o, public.marketplace_checkout_requests r
  WHERE r.request_id = zz.id(p_request) AND o.pharmacy_id = r.pharmacy_id AND o.created_at = r.created_at
    AND o.wholesaler_id = zz.id(p_wholesaler);
$$;

-- ---------------------------------------------------------------------------
-- Fixtures: pharmacy staff (cashier may order, assistant may not), products from two wholesalers.
-- ---------------------------------------------------------------------------
DO $$
DECLARE cashier UUID := gen_random_uuid(); assistant UUID := gen_random_uuid(); v UUID;
BEGIN
  INSERT INTO zz.o SELECT 'ph', id FROM zz.b WHERE name = 'Good Pharmacy';
  INSERT INTO zz.o SELECT 'ph2', id FROM zz.b WHERE name = 'Other Pharmacy';
  INSERT INTO zz.o SELECT 'wa', id FROM zz.b WHERE name = 'Alpha Wholesale';
  INSERT INTO zz.o SELECT 'wb', id FROM zz.b WHERE name = 'Other Wholesale';
  PERFORM zz.mkuser(cashier, 'rc-cashier@zz.test', '{"full_name":"Till Cashier","phone":"+233241000201"}');
  PERFORM zz.mkuser(assistant, 'rc-assistant@zz.test', '{"full_name":"Shop Assistant","phone":"+233241000202"}');
  INSERT INTO zz.o VALUES ('cashier', cashier), ('assistant', assistant);
  INSERT INTO public.business_staff(business_id, user_id, role, status, joined_at) VALUES
    (zz.id('ph'), cashier, 'cashier', 'active', now()), (zz.id('ph'), assistant, 'assistant', 'active', now());

  INSERT INTO public.products(wholesaler_id, name, brand, category, form, pack_size, price_ghs, stock, active)
  VALUES (zz.id('wa'), 'RC Paracetamol 500mg', 'RCBrand', 'Pain relief', 'TABLET', '100s', 10, 100, true) RETURNING id INTO v;
  INSERT INTO zz.o VALUES ('a', v);
  INSERT INTO public.products(wholesaler_id, name, brand, category, form, pack_size, price_ghs, stock, active)
  VALUES (zz.id('wa'), 'RC Cough Syrup', 'RCBrand', 'Cough', 'SYRUP', '100ml', 20, 100, true) RETURNING id INTO v;
  INSERT INTO zz.o VALUES ('b', v);
  INSERT INTO public.products(wholesaler_id, name, brand, category, form, pack_size, price_ghs, stock, active)
  VALUES (zz.id('wb'), 'RC Vitamin C', 'RCBrand', 'Vitamins', 'TABLET', '30s', 15, 100, true) RETURNING id INTO v;
  INSERT INTO zz.o VALUES ('c', v);
END $$;

-- Checkout 1: one order to each wholesaler.
DO $$ BEGIN
  PERFORM zz.check('setup: first checkout places two orders',
    zz.checkout('req1', 'ph_owner', jsonb_build_array(zz.item('a', 5), zz.item('b', 3), zz.item('c', 2))) = 2);
  PERFORM zz.check('setup: stock reserved', zz.stock('a') = 95 AND zz.stock('b') = 97 AND zz.stock('c') = 98);
END $$;
INSERT INTO zz.o SELECT 'o1', zz.order_of('req1', 'wa');
INSERT INTO zz.o SELECT 'o1b', zz.order_of('req1', 'wb');

-- ---------------------------------------------------------------------------
-- Calling back a pending order
-- ---------------------------------------------------------------------------
DO $$
DECLARE r TEXT; q TEXT := format('SELECT public.recall_order(%L)', zz.id('o1')); d RECORD;
BEGIN
  r := zz.run_as(zz.id('assistant'), q);
  PERFORM zz.check('an assistant (view only) cannot call an order back', r LIKE 'ERR: Only staff who can place orders%', r);
  r := zz.run_as(zz.id('ph_other'), q);
  PERFORM zz.check('another pharmacy cannot call it back (or learn it exists)', r = 'ERR: Order not found.', r);
  r := zz.run_as(zz.id('w_owner'), q);
  PERFORM zz.check('the wholesaler cannot call it back', r = 'ERR: Order not found.', r);
  PERFORM zz.check('anonymous users cannot run it', NOT has_function_privilege('anon', 'public.recall_order(uuid)', 'EXECUTE'));

  r := zz.run_as(zz.id('cashier'), q);
  PERFORM zz.check('a cashier (ordering staff) calls the order back', r = 'OK', r);
  SELECT * INTO d FROM public.orders WHERE id = zz.id('o1');
  PERFORM zz.check('the order is cancelled and marked as called back',
    d.status::TEXT = 'cancelled' AND d.recalled_at IS NOT NULL AND d.recalled_by = zz.id('cashier') AND d.cancelled_at IS NOT NULL
    AND d.cancellation_reason LIKE 'Called back by the buyer%');
  PERFORM zz.check('its reserved stock is back', zz.stock('a') = 100 AND zz.stock('b') = 100, zz.stock('a') || '/' || zz.stock('b'));
  PERFORM zz.check('the other wholesaler''s order is untouched',
    (SELECT status::TEXT FROM public.orders WHERE id = zz.id('o1b')) = 'pending' AND zz.stock('c') = 98);
  PERFORM zz.check('a draft holds the order''s lines',
    (SELECT count(*) FROM public.order_drafts dr JOIN public.order_draft_items i ON i.draft_id = dr.id
     WHERE dr.source_order_id = zz.id('o1') AND dr.origin = 'recalled' AND dr.wholesaler_id = zz.id('wa')
       AND ((i.product_id = zz.id('a') AND i.quantity = 5) OR (i.product_id = zz.id('b') AND i.quantity = 3))
       AND i.purchase_category = 'cash_private') = 2);
  PERFORM zz.check('the wholesaler is told the order was called back',
    EXISTS (SELECT 1 FROM public.notifications WHERE user_id = zz.id('w_owner') AND type = 'order_recalled'));
  PERFORM zz.check('the pharmacy gets no "your order is cancelled" message for its own call-back',
    NOT EXISTS (SELECT 1 FROM public.notifications WHERE user_id = zz.id('ph_owner') AND type = 'order_status'
      AND metadata ->> 'order_id' = zz.id('o1')::TEXT));
  PERFORM zz.check('the call-back is in the audit log',
    EXISTS (SELECT 1 FROM public.audit_logs WHERE activity = 'Order called back' AND record_id = zz.id('o1')
      AND performed_by = zz.id('cashier') AND business_id = zz.id('ph')));

  r := zz.run_as(zz.id('cashier'), q);
  PERFORM zz.check('it cannot be called back twice', r LIKE 'ERR: Order % can no longer be called back%', r);
  r := zz.try(format('UPDATE public.orders SET status = ''accepted'' WHERE id = %L', zz.id('o1')));
  PERFORM zz.check('the wholesaler cannot accept a called-back order from a stale screen', r LIKE '%was called back by the buyer%', r);
  r := zz.try(format('UPDATE public.orders SET recalled_at = NULL WHERE id = %L', zz.id('o1')));
  PERFORM zz.check('nobody can clear the called-back mark directly', r LIKE '%set by the system only%', r);
  r := zz.try(format('UPDATE public.orders SET replaces_order_id = %L WHERE id = %L', zz.id('o1'), zz.id('o1b')));
  PERFORM zz.check('nobody can link orders directly', r LIKE '%set by the system only%', r);

  PERFORM zz.check('every pharmacy staff member can see the draft',
    zz.count_as(zz.id('assistant'), 'SELECT 1 FROM public.order_drafts') = 1
    AND zz.count_as(zz.id('assistant'), 'SELECT 1 FROM public.order_draft_items') = 2);
  PERFORM zz.check('other businesses cannot see it',
    zz.count_as(zz.id('ph_other'), 'SELECT 1 FROM public.order_drafts') = 0
    AND zz.count_as(zz.id('w_owner'), 'SELECT 1 FROM public.order_drafts') = 0
    AND zz.count_as(zz.id('w_owner'), 'SELECT 1 FROM public.order_draft_items') = 0);
  r := zz.run_as(zz.id('ph_owner'), format('INSERT INTO public.order_drafts(pharmacy_id, wholesaler_id, source_order_id, source_order_number, origin) VALUES (%L, %L, %L, ''X'', ''recalled'')', zz.id('ph'), zz.id('wa'), zz.id('o1b')));
  PERFORM zz.check('drafts cannot be written directly', r LIKE 'ERR:%permission denied%', r);
END $$;

-- An accepted order cannot be called back.
DO $$
DECLARE r TEXT;
BEGIN
  UPDATE public.orders SET status = 'accepted' WHERE id = zz.id('o1b');
  r := zz.run_as(zz.id('ph_owner'), format('SELECT public.recall_order(%L)', zz.id('o1b')));
  PERFORM zz.check('an accepted order cannot be called back', r LIKE 'ERR: Order % can no longer be called back: the wholesaler has already accepted it%', r);
  r := zz.run_as(zz.id('ph_owner'), format('SELECT public.create_order_draft(%L)', zz.id('o1b')));
  PERFORM zz.check('an order that is not cancelled cannot be turned into a draft', r LIKE 'ERR: Only a cancelled order%', r);
END $$;

-- An order with an online payment under way cannot be called back.
DO $$ BEGIN
  PERFORM zz.check('setup: second checkout', zz.checkout('req2', 'ph_owner', jsonb_build_array(zz.item('a', 1))) = 1);
END $$;
INSERT INTO zz.o SELECT 'o2', zz.order_of('req2', 'wa');
DO $$
DECLARE r TEXT;
BEGIN
  INSERT INTO public.order_payment_attempts(order_id, provider, mode, reference, amount_ghs, amount_minor, status)
  VALUES (zz.id('o2'), 'paystack', 'test', 'RCREF00001', 10, 1000, 'pending');
  r := zz.run_as(zz.id('ph_owner'), format('SELECT public.recall_order(%L)', zz.id('o2')));
  PERFORM zz.check('an order with an online payment started cannot be called back', r LIKE '%online payment started or made%', r);
  UPDATE public.order_payment_attempts SET status = 'abandoned' WHERE order_id = zz.id('o2');
END $$;

-- ---------------------------------------------------------------------------
-- Edit and resend an order the wholesaler cancelled
-- ---------------------------------------------------------------------------
DO $$
DECLARE r TEXT;
BEGIN
  UPDATE public.orders SET status = 'cancelled', cancellation_reason = 'Out of stock on one line' WHERE id = zz.id('o2');
  r := zz.run_as(zz.id('assistant'), format('SELECT public.create_order_draft(%L)', zz.id('o2')));
  PERFORM zz.check('an assistant cannot make a draft', r LIKE 'ERR: Only staff who can place orders%', r);
  r := zz.run_as(zz.id('cashier'), format('SELECT public.create_order_draft(%L)', zz.id('o2')));
  PERFORM zz.check('ordering staff turn the cancelled order into a draft', r = 'OK', r);
  PERFORM zz.check('the draft records the wholesaler''s reason',
    EXISTS (SELECT 1 FROM public.order_drafts WHERE source_order_id = zz.id('o2') AND origin = 'cancelled'
      AND cancellation_reason = 'Out of stock on one line'));
  r := zz.run_as(zz.id('cashier'), format('SELECT public.create_order_draft(%L)', zz.id('o2')));
  PERFORM zz.check('asking again reuses the same draft',
    r = 'OK' AND (SELECT count(*) FROM public.order_drafts WHERE source_order_id = zz.id('o2')) = 1, r);
  r := zz.run_as(zz.id('assistant'), format('SELECT public.discard_order_draft(%L)', (SELECT id FROM public.order_drafts WHERE source_order_id = zz.id('o2'))));
  PERFORM zz.check('an assistant cannot discard a draft', r LIKE 'ERR: Only staff who can place orders%', r);
  r := zz.run_as(zz.id('ph_other'), format('SELECT public.discard_order_draft(%L)', (SELECT id FROM public.order_drafts WHERE source_order_id = zz.id('o2'))));
  PERFORM zz.check('another pharmacy cannot discard it', r = 'ERR: Draft not found.', r);
  r := zz.run_as(zz.id('cashier'), format('SELECT public.discard_order_draft(%L)', (SELECT id FROM public.order_drafts WHERE source_order_id = zz.id('o2'))));
  PERFORM zz.check('ordering staff can discard it',
    r = 'OK' AND NOT EXISTS (SELECT 1 FROM public.order_drafts WHERE source_order_id = zz.id('o2')), r);
END $$;

-- Opening a draft: its products can be loaded even if they are not on the loaded catalogue page.
DO $$
DECLARE n INTEGER; ids UUID[] := ARRAY[zz.id('a'), zz.id('b'), gen_random_uuid()]; one UUID[] := ARRAY[zz.id('a')];
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', zz.id('cashier'), 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', zz.id('cashier')::text, true);
  SET LOCAL ROLE authenticated;
  SELECT jsonb_array_length(public.marketplace_offers_by_ids(ids)) INTO n;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM zz.check('offers load by id (unknown ids ignored)', n = 2, n::TEXT);
  PERFORM zz.check('signed-out users get nothing', jsonb_array_length(public.marketplace_offers_by_ids(one)) = 0);
EXCEPTION WHEN OTHERS THEN
  RESET ROLE;
  PERFORM zz.check('offers load by id', FALSE, SQLERRM);
END $$;

-- ---------------------------------------------------------------------------
-- Sending the revised order (the checkout API calls link_revised_orders after checkout)
-- ---------------------------------------------------------------------------
DO $$ BEGIN
  PERFORM zz.check('setup: revised checkout (changed quantity, one line removed, plus another wholesaler)',
    zz.checkout('req3', 'cashier', jsonb_build_array(zz.item('a', 4), zz.item('c', 1))) = 2);
END $$;
DO $$
DECLARE n INTEGER; v_new UUID := zz.order_of('req3', 'wa');
BEGIN
  n := public.link_revised_orders(zz.id('ph_owner'), zz.id('ph'), zz.id('req3'), ARRAY[zz.id('o1')]);
  PERFORM zz.check('a different caller cannot link this checkout', n = 0);
  n := public.link_revised_orders(zz.id('cashier'), zz.id('ph2'), zz.id('req3'), ARRAY[zz.id('o1')]);
  PERFORM zz.check('another pharmacy cannot link it', n = 0);
  n := public.link_revised_orders(zz.id('cashier'), zz.id('ph'), zz.id('req3'), ARRAY[zz.id('o1'), zz.id('o1b')]);
  PERFORM zz.check('the new order is linked to the order it replaces (and only to a cancelled one)', n = 1, n::TEXT);
  PERFORM zz.check('it is the order from the same wholesaler',
    (SELECT replaces_order_id FROM public.orders WHERE id = v_new) = zz.id('o1')
    AND (SELECT replaces_order_id FROM public.orders WHERE id = zz.order_of('req3', 'wb')) IS NULL);
  PERFORM zz.check('the draft is removed once sent', NOT EXISTS (SELECT 1 FROM public.order_drafts WHERE source_order_id = zz.id('o1')));
  PERFORM zz.check('the wholesaler is told a revised order arrived',
    EXISTS (SELECT 1 FROM public.notifications WHERE user_id = zz.id('w_owner') AND type = 'order_revised'
      AND metadata ->> 'order_id' = v_new::TEXT));
  PERFORM zz.check('the wholesaler can see both versions to compare',
    zz.count_as(zz.id('w_owner'), format('SELECT 1 FROM public.order_items WHERE order_id IN (%L, %L)', v_new, zz.id('o1'))) = 3,
    zz.count_as(zz.id('w_owner'), format('SELECT 1 FROM public.order_items WHERE order_id IN (%L, %L)', v_new, zz.id('o1')))::TEXT
    || ' visible of ' || (SELECT count(*) FROM public.order_items WHERE order_id IN (v_new, zz.id('o1'))));
  n := public.link_revised_orders(zz.id('cashier'), zz.id('ph'), zz.id('req3'), ARRAY[zz.id('o1')]);
  PERFORM zz.check('linking again does nothing', n = 0);
  PERFORM zz.check('a replaced order cannot be made into a draft again',
    zz.run_as(zz.id('cashier'), format('SELECT public.create_order_draft(%L)', zz.id('o1'))) LIKE 'ERR: Order % was already sent again as order %');
  PERFORM zz.check('only the server can link orders',
    NOT has_function_privilege('authenticated', 'public.link_revised_orders(uuid,uuid,uuid,uuid[])', 'EXECUTE'));
  PERFORM zz.check('the revised order goes through normal acceptance',
    zz.try(format('UPDATE public.orders SET status = ''accepted'' WHERE id = %L', v_new)) = 'OK');
END $$;

SELECT count(*) FILTER (WHERE ok) AS pass, count(*) FILTER (WHERE NOT ok) AS fail FROM zz.results;
SELECT name, detail FROM zz.results WHERE NOT ok;
