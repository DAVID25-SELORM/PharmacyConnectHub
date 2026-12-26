-- Per-wholesaler invoice numbering (migration 20261223100000).
-- Run after setup.sql on a throwaway database with every migration applied:  psql -v ON_ERROR_STOP=1
-- NOT rolled back. Every name and number here is invented.
-- The "two acceptances at the same moment" check needs two connections and is run separately
-- (see invoice-numbering-concurrency.sh).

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
-- One checkout of one product; stores the new order under p_key.
CREATE FUNCTION zz.order(p_key TEXT, p_product TEXT, p_qty INTEGER) RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE v_req UUID := gen_random_uuid(); v_wh UUID;
BEGIN
  PERFORM public.create_marketplace_orders_once(zz.id('ph_owner'), zz.id('ph'), v_req,
    jsonb_build_array(jsonb_build_object('productId', zz.id(p_product), 'quantity', p_qty, 'category', 'cash_private')), '{}', '{}');
  SELECT wholesaler_id INTO v_wh FROM public.products WHERE id = zz.id(p_product);
  INSERT INTO zz.o SELECT p_key, o.id FROM public.orders o, public.marketplace_checkout_requests r
    WHERE r.request_id = v_req AND o.pharmacy_id = r.pharmacy_id AND o.created_at = r.created_at AND o.wholesaler_id = v_wh;
END $$;
CREATE FUNCTION zz.set_status(p_user TEXT, p_order TEXT, p_status TEXT) RETURNS TEXT LANGUAGE sql AS $$
  SELECT zz.run_as(zz.id(p_user), format('UPDATE public.orders SET status = %L WHERE id = %L', p_status, zz.id(p_order)));
$$;
CREATE FUNCTION zz.inv(p_order TEXT) RETURNS TEXT LANGUAGE sql AS $$
  SELECT coalesce(invoice_number, '-') FROM public.orders WHERE id = zz.id(p_order);
$$;
CREATE FUNCTION zz.counter(p_wh TEXT) RETURNS BIGINT LANGUAGE sql AS $$
  SELECT coalesce((SELECT last_number FROM public.wholesaler_invoice_counters WHERE wholesaler_id = zz.id(p_wh)), 0);
$$;

-- ---------------------------------------------------------------------------
-- Fixtures
-- ---------------------------------------------------------------------------
DO $$
DECLARE v UUID;
BEGIN
  INSERT INTO zz.o SELECT 'ph', id FROM zz.b WHERE name = 'Good Pharmacy';
  INSERT INTO zz.o SELECT 'wa', id FROM zz.b WHERE name = 'Alpha Wholesale';
  INSERT INTO zz.o SELECT 'wb', id FROM zz.b WHERE name = 'Other Wholesale';
  INSERT INTO zz.o SELECT 'wp', id FROM zz.b WHERE name = 'Pending Wholesale';
  INSERT INTO public.products(wholesaler_id, name, brand, category, form, pack_size, price_ghs, stock, active)
  VALUES (zz.id('wa'), 'IN Paracetamol 500mg', 'INBrand', 'Pain relief', 'TABLET', '100s', 10, 1000, true) RETURNING id INTO v;
  INSERT INTO zz.o VALUES ('pa', v);
  INSERT INTO public.products(wholesaler_id, name, brand, category, form, pack_size, price_ghs, stock, active)
  VALUES (zz.id('wb'), 'IN Vitamin C', 'INBrand', 'Vitamins', 'TABLET', '30s', 15, 1000, true) RETURNING id INTO v;
  INSERT INTO zz.o VALUES ('pb', v);
END $$;

DO $$ BEGIN
  PERFORM zz.check('every wholesaler has an invoice code',
    NOT EXISTS (SELECT 1 FROM public.businesses WHERE type = 'wholesaler' AND invoice_code IS NULL));
  PERFORM zz.check('pharmacies have no invoice code',
    NOT EXISTS (SELECT 1 FROM public.businesses WHERE type = 'pharmacy' AND invoice_code IS NOT NULL));
  PERFORM zz.check('suggested code comes from the initials', (SELECT invoice_code FROM public.businesses WHERE id = zz.id('wa')) = 'AW');
END $$;

-- Orders: five to Alpha, one to Other.
SELECT zz.order('o1', 'pa', 1);
SELECT zz.order('o2', 'pa', 1);
SELECT zz.order('o3', 'pa', 1);
SELECT zz.order('o4', 'pa', 1);
SELECT zz.order('o5', 'pa', 1);
SELECT zz.order('b1', 'pb', 1);

DO $$ BEGIN
  PERFORM zz.check('new order numbers count upward with 7 digits',
    (SELECT bool_and(order_number ~ '^ORD-[0-9]{7}$') FROM public.orders WHERE id IN (SELECT id FROM zz.o WHERE k ~ '^(o|b)[0-9]$')));
  PERFORM zz.check('later orders have higher order numbers',
    (SELECT substring(order_number FROM 5)::BIGINT FROM public.orders WHERE id = zz.id('o2'))
      > (SELECT substring(order_number FROM 5)::BIGINT FROM public.orders WHERE id = zz.id('o1')));
  PERFORM zz.check('a pending order has no invoice number', zz.inv('o1') = '-');
END $$;

-- ---------------------------------------------------------------------------
-- Numbers on acceptance
-- ---------------------------------------------------------------------------
DO $$ DECLARE r TEXT; BEGIN
  r := zz.set_status('w_cashier', 'o1', 'accepted');
  PERFORM zz.check('wholesaler cashier accepts the order', r = 'OK', r);
  PERFORM zz.check('first accepted order gets AW-INV-000001', zz.inv('o1') = 'AW-INV-000001', zz.inv('o1'));
  PERFORM zz.check('issue time and sequence are recorded',
    (SELECT invoice_seq = 1 AND invoice_issued_at IS NOT NULL FROM public.orders WHERE id = zz.id('o1')));
  PERFORM zz.set_status('w_owner', 'o2', 'accepted');
  PERFORM zz.check('next accepted order gets AW-INV-000002', zz.inv('o2') = 'AW-INV-000002', zz.inv('o2'));
  PERFORM zz.set_status('w_other', 'b1', 'accepted');
  PERFORM zz.check('another wholesaler has its own series', zz.inv('b1') = 'OW-INV-000001', zz.inv('b1'));
END $$;

DO $$ BEGIN
  PERFORM zz.set_status('w_owner', 'o1', 'picking');
  PERFORM zz.set_status('w_owner', 'o1', 'packed');
  PERFORM zz.check('moving on through fulfilment keeps the number', zz.inv('o1') = 'AW-INV-000001', zz.inv('o1'));
  PERFORM zz.check('the counter only moved for acceptances', zz.counter('wa') = 2, zz.counter('wa')::TEXT);
END $$;

-- Called back and rejected orders take no number.
DO $$ DECLARE r TEXT; BEGIN
  r := zz.run_as(zz.id('ph_owner'), format('SELECT public.recall_order(%L)', zz.id('o3')));
  PERFORM zz.check('pharmacy calls back a pending order', r = 'OK', r);
  PERFORM zz.check('a called-back order has no invoice number', zz.inv('o3') = '-');
  r := zz.run_as(zz.id('w_owner'), format('UPDATE public.orders SET status = ''cancelled'', cancellation_reason = ''Out of stock'' WHERE id = %L', zz.id('o4')));
  PERFORM zz.check('wholesaler rejects a pending order', r = 'OK', r);
  PERFORM zz.check('a rejected order has no invoice number', zz.inv('o4') = '-');
  PERFORM zz.check('no number was used by call-back or rejection', zz.counter('wa') = 2, zz.counter('wa')::TEXT);
  PERFORM zz.check('a called-back order still cannot be accepted',
    zz.set_status('w_owner', 'o3', 'accepted') LIKE 'ERR:%' AND zz.inv('o3') = '-');
END $$;

-- A failed acceptance uses no number.
DO $$ BEGIN
  BEGIN
    UPDATE public.orders SET status = 'accepted' WHERE id = zz.id('o5');
    RAISE EXCEPTION 'simulated failure after acceptance';
  EXCEPTION WHEN OTHERS THEN NULL;
  END;
  PERFORM zz.check('a rolled-back acceptance leaves the counter alone', zz.counter('wa') = 2 AND zz.inv('o5') = '-');
  PERFORM zz.set_status('w_owner', 'o5', 'accepted');
  PERFORM zz.check('the next acceptance takes the next number, no gap', zz.inv('o5') = 'AW-INV-000003', zz.inv('o5'));
END $$;

-- Cancelled after acceptance keeps its number.
DO $$ DECLARE r TEXT; BEGIN
  r := zz.run_as(zz.id('w_owner'), format('UPDATE public.orders SET status = ''cancelled'', cancellation_reason = ''Customer asked'' WHERE id = %L', zz.id('o2')));
  PERFORM zz.check('an accepted order can still be cancelled', r = 'OK', r);
  PERFORM zz.check('a cancelled invoice keeps its number', zz.inv('o2') = 'AW-INV-000002', zz.inv('o2'));
END $$;

-- Skipping "accepted" (straight to packed) still numbers the order.
SELECT zz.order('o6', 'pa', 1);
DO $$ BEGIN
  PERFORM zz.set_status('w_owner', 'o6', 'packed');
  PERFORM zz.check('pending straight to packed gets the next number', zz.inv('o6') = 'AW-INV-000004', zz.inv('o6'));
END $$;

-- Orders accepted before this migration keep their ORD number.
SELECT zz.order('legacy', 'pa', 1);
ALTER TABLE public.orders DISABLE TRIGGER trg_assign_order_invoice_number;
UPDATE public.orders SET status = 'accepted' WHERE id = zz.id('legacy');
ALTER TABLE public.orders ENABLE TRIGGER trg_assign_order_invoice_number;
DO $$ BEGIN
  PERFORM zz.set_status('w_owner', 'legacy', 'picking');
  PERFORM zz.check('an order accepted before the change is not numbered later', zz.inv('legacy') = '-');
  PERFORM zz.check('legacy order did not use a number', zz.counter('wa') = 4, zz.counter('wa')::TEXT);
END $$;

-- ---------------------------------------------------------------------------
-- Nobody writes the numbers directly
-- ---------------------------------------------------------------------------
DO $$ DECLARE r TEXT; BEGIN
  r := zz.run_as(zz.id('w_owner'), format('UPDATE public.orders SET invoice_number = ''AW-INV-000099'' WHERE id = %L', zz.id('o1')));
  PERFORM zz.check('wholesaler cannot change an invoice number', r LIKE 'ERR: Invoice numbers cannot be changed%', r);
  r := zz.try(format('UPDATE public.orders SET invoice_seq = 7 WHERE id = %L', zz.id('o1')));
  PERFORM zz.check('even the database owner cannot change one', r LIKE 'ERR: Invoice numbers cannot be changed%', r);
  r := zz.try(format('UPDATE public.orders SET invoice_number = NULL, invoice_seq = NULL, invoice_issued_at = NULL WHERE id = %L', zz.id('o1')));
  PERFORM zz.check('an invoice number cannot be removed', r LIKE 'ERR:%', r);
  r := zz.try(format('INSERT INTO public.orders(pharmacy_id, wholesaler_id, subtotal_ghs, total_ghs, invoice_number, invoice_seq, invoice_issued_at)
                      VALUES (%L, %L, 1, 1, ''AW-INV-000050'', 50, now())', zz.id('ph'), zz.id('wa')));
  PERFORM zz.check('an order cannot be inserted with an invoice number', r LIKE 'ERR: Invoice numbers are given by the system%', r);
  PERFORM zz.check('unrelated order updates still work',
    zz.try(format('UPDATE public.orders SET notes = ''Deliver after 2pm'' WHERE id = %L', zz.id('o1'))) = 'OK');
END $$;

-- ---------------------------------------------------------------------------
-- Invoice code
-- ---------------------------------------------------------------------------
DO $$ DECLARE r TEXT; j JSONB; BEGIN
  r := zz.run_as(zz.id('w_cashier'), format('SELECT public.set_invoice_code(%L, ''ALP'')', zz.id('wa')));
  PERFORM zz.check('a cashier cannot change the code', r LIKE 'ERR: Only the owner or a manager%', r);
  r := zz.run_as(zz.id('w_manager'), format('SELECT public.set_invoice_code(%L, ''ALP'')', zz.id('wa')));
  PERFORM zz.check('the code is locked once invoices exist', r LIKE 'ERR: The invoice code is locked%', r);
  r := zz.run_as(zz.id('w_owner'), format('UPDATE public.businesses SET invoice_code = ''ZZZ'' WHERE id = %L', zz.id('wa')));
  PERFORM zz.check('the code cannot be changed by a direct update', r LIKE 'ERR: Change the invoice code from the document settings%', r);

  r := zz.run_as(zz.id('w_pending'), format('SELECT public.set_invoice_code(%L, ''A'')', zz.id('wp')));
  PERFORM zz.check('a one-letter code is refused', r LIKE 'ERR: Use 2 to 6 letters%', r);
  r := zz.run_as(zz.id('w_pending'), format('SELECT public.set_invoice_code(%L, ''1AB'')', zz.id('wp')));
  PERFORM zz.check('a code starting with a digit is refused', r LIKE 'ERR: Use 2 to 6 letters%', r);
  r := zz.run_as(zz.id('w_pending'), format('SELECT public.set_invoice_code(%L, ''AW'')', zz.id('wp')));
  PERFORM zz.check('another wholesaler''s code is refused', r LIKE 'ERR: The code AW is already used%', r);
  r := zz.run_as(zz.id('w_pending'), format('SELECT public.set_invoice_code(%L, '' pw2 '')', zz.id('wp')));
  PERFORM zz.check('the owner sets a code before the first invoice (trimmed, upper case)', r = 'OK'
    AND (SELECT invoice_code FROM public.businesses WHERE id = zz.id('wp')) = 'PW2', r);
  PERFORM zz.check('the change is audited',
    EXISTS (SELECT 1 FROM public.audit_logs WHERE activity = 'Invoice code changed' AND record_id = zz.id('wp')));

  PERFORM set_config('request.jwt.claims', json_build_object('sub', zz.id('w_pending'), 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', zz.id('w_pending')::text, true);
  j := public.get_invoice_numbering(zz.id('wp'));
  PERFORM zz.check('numbering status for a new wholesaler',
    j->>'invoice_code' = 'PW2' AND (j->>'issued')::INT = 0 AND (j->>'can_change')::BOOLEAN AND j->>'next_invoice' = 'PW2-INV-000001', j::TEXT);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', zz.id('w_cashier'), 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', zz.id('w_cashier')::text, true);
  j := public.get_invoice_numbering(zz.id('wa'));
  PERFORM zz.check('numbering status for a wholesaler with invoices',
    (j->>'issued')::INT = 4 AND (j->>'locked')::BOOLEAN AND NOT (j->>'can_change')::BOOLEAN AND j->>'next_invoice' = 'AW-INV-000005', j::TEXT);
  PERFORM zz.check('a pharmacy cannot read a wholesaler''s numbering',
    zz.run_as(zz.id('ph_owner'), format('SELECT public.get_invoice_numbering(%L)', zz.id('wa'))) LIKE 'ERR: Business access required%');
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
END $$;

DO $$ DECLARE r TEXT; BEGIN
  r := zz.run_as(zz.id('w_owner'), format('SELECT public.admin_set_invoice_code(%L, ''ALP'', ''Rebrand'')', zz.id('wa')));
  PERFORM zz.check('a wholesaler cannot use the admin change', r LIKE 'ERR: Platform admin access required%', r);
  r := zz.run_as(zz.id('admin'), format('SELECT public.admin_set_invoice_code(%L, ''ALP'', '''')', zz.id('wa')));
  PERFORM zz.check('the admin must give a reason', r LIKE 'ERR: Give a reason%', r);
  r := zz.run_as(zz.id('admin'), format('SELECT public.admin_set_invoice_code(%L, ''ALP'', ''Company renamed'')', zz.id('wa')));
  PERFORM zz.check('the admin changes a locked code with a reason', r = 'OK', r);
  PERFORM zz.check('issued invoices keep their old number', zz.inv('o1') = 'AW-INV-000001');
END $$;
SELECT zz.order('o7', 'pa', 1);
DO $$ DECLARE r TEXT; BEGIN
  PERFORM zz.set_status('w_owner', 'o7', 'accepted');
  PERFORM zz.check('the series continues under the new code', zz.inv('o7') = 'ALP-INV-000005', zz.inv('o7'));
  r := zz.run_as(zz.id('w_pending'), format('SELECT public.set_invoice_code(%L, ''AW'')', zz.id('wp')));
  PERFORM zz.check('a retired code stays reserved for its invoices', r LIKE 'ERR: The code AW is already used%', r);
END $$;

-- A new wholesaler gets a free code automatically, and cannot pick its own on sign-up.
DO $$ DECLARE v UUID; BEGIN
  INSERT INTO public.businesses(owner_id, type, name, invoice_code) VALUES (zz.id('nobody'), 'wholesaler', 'Alpha Wonders Ltd', 'ALP')
  RETURNING id INTO v;
  PERFORM zz.check('a new wholesaler gets a suggested code, not the one it sent',
    (SELECT invoice_code FROM public.businesses WHERE id = v) = 'AW2', (SELECT invoice_code FROM public.businesses WHERE id = v));
  INSERT INTO public.businesses(owner_id, type, name) VALUES (zz.id('nobody'), 'pharmacy', 'Corner Chemists') RETURNING id INTO v;
  PERFORM zz.check('a new pharmacy gets no code', (SELECT invoice_code FROM public.businesses WHERE id = v) IS NULL);
END $$;

-- ---------------------------------------------------------------------------
-- Checks, access and search
-- ---------------------------------------------------------------------------
DO $$ BEGIN
  PERFORM zz.check('numbering check: every wholesaler is in order',
    NOT EXISTS (SELECT 1 FROM public.invoice_numbering_check() WHERE NOT ok));
  PERFORM zz.check('numbering check is admin only',
    zz.run_as(zz.id('w_owner'), 'SELECT * FROM public.invoice_numbering_check()') LIKE 'ERR: Platform admin access required%');
  PERFORM zz.check('admin can run the numbering check',
    zz.count_as(zz.id('admin'), 'SELECT * FROM public.invoice_numbering_check()') >= 4);
  PERFORM zz.check('wholesaler reads its own counter',
    zz.count_as(zz.id('w_cashier'), format('SELECT 1 FROM public.wholesaler_invoice_counters WHERE wholesaler_id = %L', zz.id('wa'))) = 1);
  PERFORM zz.check('a pharmacy cannot read a wholesaler''s counter',
    zz.count_as(zz.id('ph_owner'), 'SELECT 1 FROM public.wholesaler_invoice_counters') = 0);
  PERFORM zz.check('nobody signed in can write the counter',
    NOT has_table_privilege('authenticated', 'public.wholesaler_invoice_counters', 'UPDATE')
    AND NOT has_table_privilege('authenticated', 'public.wholesaler_invoice_counters', 'INSERT'));
  PERFORM zz.check('signed-out users cannot call the numbering functions',
    NOT has_function_privilege('anon', 'public.set_invoice_code(uuid,text)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.get_invoice_numbering(uuid)', 'EXECUTE'));
  PERFORM zz.check('internal helpers are not callable by users',
    NOT has_function_privilege('authenticated', 'public._apply_invoice_code(uuid,text,text,boolean)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public._suggest_invoice_code(text,uuid)', 'EXECUTE'));
  PERFORM zz.check('pharmacy order search includes invoice numbers',
    position('o.invoice_number ILIKE' IN pg_get_functiondef('public.list_pharmacy_orders_scoped'::regproc)) > 0);
  PERFORM zz.check('credit invoice register search includes invoice numbers',
    position('coalesce(sh.inum' IN pg_get_functiondef('public.credit_invoice_register'::regproc)) > 0);
  PERFORM zz.check('buyer can read the invoice number of its order',
    zz.count_as(zz.id('ph_owner'), format('SELECT 1 FROM public.orders WHERE id = %L AND invoice_number = ''AW-INV-000001''', zz.id('o1'))) = 1);
END $$;

SELECT count(*) FILTER (WHERE ok) AS pass, count(*) FILTER (WHERE NOT ok) AS fail FROM zz.results;
SELECT name, detail FROM zz.results WHERE NOT ok;
