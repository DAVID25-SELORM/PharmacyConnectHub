-- OTC medicine sellers (migration 20261219100000).
-- Run after setup.sql on a database with every migration applied:  psql -v ON_ERROR_STOP=1
-- Uses a throwaway database: it is NOT rolled back, because each checkout needs its own transaction.
-- Every name and number here is invented.

CREATE TABLE zz.o(k TEXT PRIMARY KEY, id UUID);
GRANT SELECT ON zz.o TO PUBLIC;

CREATE FUNCTION zz.id(p_key TEXT) RETURNS UUID LANGUAGE sql AS $$
  SELECT id FROM zz.o WHERE k = p_key UNION ALL SELECT id FROM zz.u WHERE k = p_key LIMIT 1;
$$;

-- Runs a statement as the database owner (the way the checkout API's service role does) and reports the outcome.
CREATE FUNCTION zz.try(p_sql TEXT) RETURNS TEXT LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE p_sql;
  RETURN 'OK';
EXCEPTION WHEN OTHERS THEN
  RETURN 'ERR: ' || SQLERRM;
END $$;

-- A checkout by the OTC owner (default) for the given products, one of each.
CREATE FUNCTION zz.checkout(p_buyer TEXT, p_caller TEXT, VARIADIC p_products TEXT[]) RETURNS TEXT LANGUAGE plpgsql AS $$
DECLARE v_items JSONB;
BEGIN
  SELECT jsonb_agg(jsonb_build_object('productId', zz.id(x), 'quantity', 2)) INTO v_items FROM unnest(p_products) x;
  RETURN zz.try(format('SELECT public.create_marketplace_orders(%L, %L, %L::jsonb)', zz.id(p_caller), zz.id(p_buyer), v_items));
END $$;

CREATE FUNCTION zz.latest_order(p_buyer TEXT) RETURNS UUID LANGUAGE sql AS $$
  SELECT o.id FROM public.orders o WHERE o.pharmacy_id = zz.id(p_buyer) ORDER BY o.created_at DESC, o.id DESC LIMIT 1;
$$;

CREATE FUNCTION zz.move(p_order UUID, p_status TEXT) RETURNS TEXT LANGUAGE sql AS $$
  SELECT zz.try(format('UPDATE public.orders SET status = %L WHERE id = %L', p_status, p_order));
$$;

-- ---------------------------------------------------------------------------
-- Registration
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  sid UUID := gen_random_uuid();
  v_biz RECORD;
  r TEXT;
BEGIN
  INSERT INTO auth.users(id, instance_id, aud, role, email, raw_user_meta_data, created_at, updated_at)
  VALUES (sid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'otc-signup@zz.test',
    jsonb_build_object('role','pharmacy','facility_kind','otc_medicine_seller','business_name','TT OTC Shop','license_number','OTC-001',
      'city','Accra','region','Greater Accra','full_name','OTC Owner','phone','+233241000901',
      -- an old or tampered client could claim a separate superintendent with no name
      'owner_is_superintendent', false),
    now(), now());
  SELECT * INTO v_biz FROM public.businesses WHERE owner_id = sid;
  PERFORM zz.check('signup: stored as a pharmacy-type OTC seller, pending approval',
    v_biz.type = 'pharmacy' AND v_biz.facility_kind = 'otc_medicine_seller' AND v_biz.verification_status = 'pending');
  PERFORM zz.check('signup: no superintendent pharmacist is required or stored',
    v_biz.owner_is_superintendent AND v_biz.superintendent_name IS NULL);
  INSERT INTO zz.o VALUES ('otc', v_biz.id), ('otc_owner', sid);
  INSERT INTO zz.o SELECT 'ph', id FROM zz.b WHERE name = 'Good Pharmacy';
  INSERT INTO zz.o SELECT 'wh', id FROM zz.b WHERE name = 'Alpha Wholesale';

  r := zz.run_as(zz.id('w_owner'), $q$SELECT public.create_additional_business('pharmacy','TT OTC Second','OTC-002','Kumasi','Ashanti','+233241234567','o2@x.co', _owner_is_superintendent => false, _facility_kind => 'otc_medicine_seller')$q$);
  PERFORM zz.check('add business: an OTC seller can be registered, without a superintendent',
    r = 'OK' AND (SELECT facility_kind || '/' || verification_status::text || '/' || owner_is_superintendent::text FROM public.businesses WHERE name = 'TT OTC Second') = 'otc_medicine_seller/pending/true', r);

  PERFORM set_config('request.jwt.claims', '', true);
  EXECUTE 'SET LOCAL ROLE anon';
  PERFORM public.otc_seller_signup_available();
  EXECUTE 'RESET ROLE';
  PERFORM zz.check('the sign-up screen can ask, signed out, whether OTC sign-up is supported', TRUE);
END $$;

-- Products: one that will be approved, one that never is, one more to test product changes.
DO $$
DECLARE v UUID;
BEGIN
  INSERT INTO public.products(wholesaler_id, name, brand, category, form, pack_size, price_ghs, stock, active)
  VALUES (zz.id('wh'), 'TT Allowed Tablet', 'TTBrand', 'Pain relief', 'TABLET', '10s', 10, 100, true) RETURNING id INTO v;
  INSERT INTO zz.o VALUES ('ok', v);
  INSERT INTO public.products(wholesaler_id, name, brand, category, form, pack_size, price_ghs, stock, active)
  VALUES (zz.id('wh'), 'TT Restricted Capsule', 'TTBrand', 'Antibiotic', 'CAPSULE', '10s', 20, 100, true) RETURNING id INTO v;
  INSERT INTO zz.o VALUES ('rx', v);
  INSERT INTO public.products(wholesaler_id, name, brand, category, form, pack_size, price_ghs, stock, active)
  VALUES (zz.id('wh'), 'TT Second Syrup', 'TTBrand', 'Cough', 'SYRUP', '100ml', 15, 100, true) RETURNING id INTO v;
  INSERT INTO zz.o VALUES ('ok2', v);
END $$;

-- ---------------------------------------------------------------------------
-- An OTC seller can order nothing until everything is in place
-- ---------------------------------------------------------------------------
DO $$ DECLARE r TEXT := zz.checkout('otc', 'otc_owner', 'ok'); BEGIN
  PERFORM zz.check('unapproved account cannot order', r LIKE 'ERR:%', r);
END $$;
UPDATE public.businesses SET verification_status = 'approved' WHERE id = zz.id('otc');
DO $$ DECLARE r TEXT := zz.checkout('otc', 'otc_owner', 'ok'); BEGIN
  PERFORM zz.check('approved but licence not verified: cannot order', r LIKE '%licence for this account has not been verified%', r);
END $$;

DO $$
DECLARE r TEXT;
BEGIN
  r := zz.run_as(zz.id('otc_owner'), format($q$SELECT public.admin_set_otc_licence(%L, current_date + 100)$q$, zz.id('otc')));
  PERFORM zz.check('the seller cannot verify their own licence', r LIKE 'ERR: Only platform admins%', r);
  r := zz.run_as(zz.id('otc_owner'), format($q$INSERT INTO public.otc_seller_licences VALUES (%L,'OTC-001',current_date+100,%L,now())$q$, zz.id('otc'), zz.id('otc_owner')));
  PERFORM zz.check('the seller cannot write a licence record directly', r LIKE 'ERR:%permission denied%', r);
  r := zz.run_as(zz.id('admin'), format($q$SELECT public.admin_set_otc_licence(%L, current_date - 1)$q$, zz.id('otc')));
  PERFORM zz.check('an expired licence cannot be recorded', r LIKE 'ERR: Enter a licence expiry date%', r);
  r := zz.run_as(zz.id('admin'), format($q$SELECT public.admin_set_otc_licence(%L, current_date + 4000)$q$, zz.id('otc')));
  PERFORM zz.check('an implausibly distant expiry date is refused', r LIKE 'ERR: The expiry date is more than five years%', r);
  r := zz.run_as(zz.id('admin'), format($q$SELECT public.admin_set_otc_licence(%L, current_date + 100)$q$, zz.id('ph')));
  PERFORM zz.check('only an OTC seller gets an OTC licence record', r LIKE 'ERR: This business is not an OTC%', r);
  r := zz.run_as(zz.id('admin'), format($q$SELECT public.admin_set_otc_licence(%L, current_date + 100)$q$, zz.id('otc')));
  PERFORM zz.check('admin records the verified licence', r = 'OK', r);
  PERFORM zz.check('the verification is audited',
    EXISTS (SELECT 1 FROM public.audit_logs WHERE record_id = zz.id('otc') AND activity = 'OTC licence verified'));
END $$;

DO $$ DECLARE r TEXT := zz.checkout('otc', 'otc_owner', 'ok'); BEGIN
  PERFORM zz.check('with an empty list nothing can be ordered', r LIKE '%is not approved for OTC medicine sellers%', r);
END $$;

DO $$
DECLARE r TEXT;
BEGIN
  r := zz.run_as(zz.id('w_owner'), format($q$SELECT public.admin_set_otc_products(ARRAY[%L]::uuid[], true, 'Own product')$q$, zz.id('ok')));
  PERFORM zz.check('a wholesaler cannot approve its own product', r LIKE 'ERR: Only platform admins%', r);
  r := zz.run_as(zz.id('w_owner'), format($q$INSERT INTO public.otc_permitted_products(product_id,basis,approved_by) VALUES (%L,'Own product',%L)$q$, zz.id('ok'), zz.id('w_owner')));
  PERFORM zz.check('a wholesaler cannot write to the list directly', r LIKE 'ERR:%permission denied%', r);
  r := zz.run_as(zz.id('admin'), format($q$SELECT public.admin_set_otc_products(ARRAY[%L]::uuid[], true, '  ')$q$, zz.id('ok')));
  PERFORM zz.check('an approval needs a stated basis', r LIKE 'ERR: Say what the approval is based on%', r);
  r := zz.run_as(zz.id('admin'), format($q$SELECT public.admin_set_otc_products(ARRAY[%L,%L]::uuid[], true, 'Checked by the test pharmacist')$q$, zz.id('ok'), zz.id('ok2')));
  PERFORM zz.check('admin approves products', r = 'OK' AND (SELECT count(*) FROM public.otc_permitted_products) = 2, r);
  PERFORM zz.check('each approval is audited',
    (SELECT count(*) FROM public.audit_logs WHERE activity = 'OTC approval given') = 2);
END $$;

-- ---------------------------------------------------------------------------
-- Ordering
-- ---------------------------------------------------------------------------
DO $$ DECLARE r TEXT := zz.checkout('otc', 'otc_owner', 'ok'); BEGIN
  PERFORM zz.check('an approved product can be ordered through checkout', r = 'OK', r);
END $$;
DO $$
DECLARE r TEXT; before_ok INT; before_rx INT; n INT;
BEGIN
  SELECT stock INTO before_ok FROM public.products WHERE id = zz.id('ok');
  SELECT stock INTO before_rx FROM public.products WHERE id = zz.id('rx');
  SELECT count(*) INTO n FROM public.orders WHERE pharmacy_id = zz.id('otc');
  r := zz.checkout('otc', 'otc_owner', 'ok', 'rx');
  PERFORM zz.check('a cart containing one restricted product is refused', r LIKE '%TT Restricted Capsule is not approved%', r);
  PERFORM zz.check('the refused cart creates no order and reserves no stock',
    (SELECT count(*) FROM public.orders WHERE pharmacy_id = zz.id('otc')) = n
    AND (SELECT stock FROM public.products WHERE id = zz.id('ok')) = before_ok
    AND (SELECT stock FROM public.products WHERE id = zz.id('rx')) = before_rx);
END $$;
DO $$ DECLARE r TEXT := zz.checkout('ph', 'ph_owner', 'ok', 'rx'); BEGIN
  PERFORM zz.check('an ordinary pharmacy still orders anything', r = 'OK', r);
END $$;

DO $$
DECLARE r TEXT; v_order UUID := zz.latest_order('otc'); v_empty UUID;
BEGIN
  -- Direct table writes with the seller's own login, bypassing the checkout function.
  INSERT INTO public.orders(pharmacy_id, wholesaler_id, total_ghs) VALUES (zz.id('otc'), zz.id('wh'), 0) RETURNING id INTO v_empty;
  r := zz.run_as(zz.id('otc_owner'), format($q$INSERT INTO public.order_items(order_id,product_id,product_name,unit_price_ghs,quantity) VALUES (%L,%L,'TT Restricted Capsule',20,1)$q$, v_empty, zz.id('rx')));
  PERFORM zz.check('the seller cannot insert a restricted line directly', r LIKE 'ERR:%', r);
  r := zz.try(format($q$INSERT INTO public.order_items(order_id,product_id,product_name,unit_price_ghs,quantity) VALUES (%L,%L,'TT Restricted Capsule',20,1)$q$, v_empty, zz.id('rx')));
  PERFORM zz.check('no other route (service role, quote award) can add a restricted line', r LIKE '%is not approved for OTC medicine sellers%', r);
  -- The platform already keeps order lines and order parties unchangeable; this confirms an OTC order gets no exception.
  r := zz.try(format($q$UPDATE public.order_items SET product_id = %L WHERE order_id = %L$q$, zz.id('rx'), v_order));
  PERFORM zz.check('an approved line cannot be swapped for a restricted product', r LIKE 'ERR:%', r);
  r := zz.try(format($q$UPDATE public.orders SET pharmacy_id = %L WHERE id = %L$q$, zz.id('otc'), zz.latest_order('ph')));
  PERFORM zz.check('an existing order cannot be moved onto an OTC seller', r LIKE 'ERR:%', r);
  DELETE FROM public.orders WHERE id = v_empty;
END $$;

-- ---------------------------------------------------------------------------
-- Goods that have not left are re-checked
-- ---------------------------------------------------------------------------
DO $$
DECLARE r TEXT; v_order UUID := zz.latest_order('otc');
BEGIN
  PERFORM zz.run_as(zz.id('admin'), format($q$SELECT public.admin_set_otc_products(ARRAY[%L]::uuid[], false)$q$, zz.id('ok')));
  r := zz.move(v_order, 'accepted');
  PERFORM zz.check('a withdrawn approval stops the order being accepted', r LIKE '%TT Allowed Tablet is not approved%', r);
  PERFORM zz.run_as(zz.id('admin'), format($q$SELECT public.admin_set_otc_products(ARRAY[%L]::uuid[], true, 'Checked again')$q$, zz.id('ok')));
  r := zz.move(v_order, 'accepted');
  PERFORM zz.check('once approved again it can be accepted', r = 'OK', r);

  UPDATE public.otc_seller_licences SET expires_on = current_date - 1 WHERE business_id = zz.id('otc');
  r := zz.move(v_order, 'picking');
  PERFORM zz.check('an expired licence stops the order progressing', r LIKE '%licence has expired%', r);
  UPDATE public.otc_seller_licences SET expires_on = current_date WHERE business_id = zz.id('otc');
  r := zz.move(v_order, 'picking');
  PERFORM zz.check('a licence is good through its expiry date', r = 'OK', r);
  r := zz.move(v_order, 'packed'); r := zz.move(v_order, 'ready_for_dispatch'); r := zz.move(v_order, 'dispatched');
  PERFORM zz.check('a compliant order reaches dispatch', r = 'OK', r);

  PERFORM zz.run_as(zz.id('admin'), format($q$SELECT public.admin_set_otc_products(ARRAY[%L]::uuid[], false)$q$, zz.id('ok')));
  r := zz.move(v_order, 'delivered');
  PERFORM zz.check('goods already dispatched can still be recorded as delivered', r = 'OK', r);
  PERFORM zz.run_as(zz.id('admin'), format($q$SELECT public.admin_set_otc_products(ARRAY[%L]::uuid[], true, 'Checked again')$q$, zz.id('ok')));
END $$;

DO $$ DECLARE r TEXT := zz.checkout('otc', 'otc_owner', 'ok'); BEGIN
  PERFORM zz.check('a second order can be placed', r = 'OK', r);
END $$;
DO $$
DECLARE r TEXT; v_order UUID := zz.latest_order('otc'); v_ship UUID; v_item UUID;
BEGIN
  -- A back-order shipment on the order has its own status.
  SELECT id INTO v_item FROM public.order_items WHERE order_id = v_order LIMIT 1;
  INSERT INTO public.order_shipments(order_id, sequence, status, amount_ghs, request_id, created_by)
  VALUES (v_order, 2, 'pending', 10, gen_random_uuid(), zz.id('w_owner')) RETURNING id INTO v_ship;
  INSERT INTO public.order_shipment_lines(shipment_id, order_item_id, product_id, product_name, quantity, unit_price_ghs)
  VALUES (v_ship, v_item, zz.id('ok'), 'TT Allowed Tablet', 1, 10);
  PERFORM zz.run_as(zz.id('admin'), format($q$SELECT public.admin_set_otc_products(ARRAY[%L]::uuid[], false)$q$, zz.id('ok')));
  r := zz.try(format($q$UPDATE public.order_shipments SET status = 'packed' WHERE id = %L$q$, v_ship));
  PERFORM zz.check('a withdrawn approval stops a back-order shipment', r LIKE '%shipment is for an OTC medicine seller%', r);
  r := zz.try(format($q$UPDATE public.order_shipments SET status = 'cancelled' WHERE id = %L$q$, v_ship));
  PERFORM zz.check('the shipment can still be cancelled', r NOT LIKE '%OTC medicine seller%', r);

  r := zz.move(v_order, 'delivered');
  PERFORM zz.check('delivered cannot be used to skip the checks', r <> 'OK', r);
  r := zz.move(v_order, 'cancelled');
  PERFORM zz.check('a blocked order can always be cancelled', r = 'OK', r);
  PERFORM zz.run_as(zz.id('admin'), format($q$SELECT public.admin_set_otc_products(ARRAY[%L]::uuid[], true, 'Checked again')$q$, zz.id('ok')));
END $$;

-- ---------------------------------------------------------------------------
-- A wholesaler cannot turn an approved product into another one
-- ---------------------------------------------------------------------------
DO $$
DECLARE n INT; v_col TEXT;
BEGIN
  UPDATE public.products SET price_ghs = 11, stock = 90, active = false WHERE id = zz.id('ok2');
  UPDATE public.products SET active = true WHERE id = zz.id('ok2');
  PERFORM zz.check('price, stock and listing changes keep the approval',
    EXISTS (SELECT 1 FROM public.otc_permitted_products WHERE product_id = zz.id('ok2')));
  FOREACH v_col IN ARRAY ARRAY['name', 'brand', 'form', 'pack_size', 'category'] LOOP
    PERFORM zz.run_as(zz.id('admin'), format($q$SELECT public.admin_set_otc_products(ARRAY[%L]::uuid[], true, 'Checked again')$q$, zz.id('ok2')));
    n := zz.dml_as(zz.id('w_owner'), format($q$UPDATE public.products SET %I = 'TT Changed %s' WHERE id = %L$q$, v_col, v_col, zz.id('ok2')));
    PERFORM zz.check(format('the wholesaler changing %s withdraws the approval', v_col),
      n = 1 AND NOT EXISTS (SELECT 1 FROM public.otc_permitted_products WHERE product_id = zz.id('ok2')), n::text);
  END LOOP;
  PERFORM zz.check('automatic withdrawals are audited',
    (SELECT count(*) FROM public.audit_logs WHERE record_id = zz.id('ok2') AND activity = 'OTC approval withdrawn automatically') = 5);
END $$;

-- ---------------------------------------------------------------------------
-- Catalogue
-- ---------------------------------------------------------------------------
DO $$
DECLARE all_products BIGINT := (SELECT count(*) FROM public.products); n BIGINT; v JSONB;
BEGIN
  PERFORM zz.check('the OTC seller sees only approved products',
    zz.count_as(zz.id('otc_owner'), 'SELECT 1 FROM public.products') = 1);
  PERFORM zz.check('the offer table follows the same rule',
    zz.count_as(zz.id('otc_owner'), 'SELECT 1 FROM public.wholesaler_products') = 1);
  n := zz.count_as(zz.id('otc_owner'), $q$SELECT jsonb_array_elements(public.search_marketplace_catalogue()->'items')$q$);
  PERFORM zz.check('catalogue search returns only approved products', n = 1, n::text);
  n := zz.count_as(zz.id('otc_owner'), $q$SELECT 1 WHERE (public.marketplace_catalogue_summary()->>'medicines')::int = 1$q$);
  PERFORM zz.check('catalogue totals count only approved products', n = 1, n::text);
  PERFORM zz.check('an ordinary pharmacy still sees every product',
    zz.count_as(zz.id('ph_owner'), 'SELECT 1 FROM public.products') = all_products);
  PERFORM zz.check('the wholesaler still sees all its products',
    zz.count_as(zz.id('w_owner'), 'SELECT 1 FROM public.products') = all_products);
  PERFORM zz.check('the admin still sees every product',
    zz.count_as(zz.id('admin'), 'SELECT 1 FROM public.products') = all_products);
  n := zz.dml_as(zz.id('w_owner'), format($q$UPDATE public.products SET stock = 80 WHERE id = %L$q$, zz.id('rx')));
  PERFORM zz.check('the wholesaler can still edit unapproved products', n = 1, n::text);
END $$;

-- ---------------------------------------------------------------------------
-- The seller cannot lift its own restrictions
-- ---------------------------------------------------------------------------
DO $$
DECLARE r TEXT;
BEGIN
  r := zz.run_as(zz.id('otc_owner'), format($q$UPDATE public.businesses SET facility_kind = NULL WHERE id = %L$q$, zz.id('otc')));
  PERFORM zz.check('cannot clear the OTC kind', r LIKE 'ERR: Only admins can change the type of an OTC%', r);
  r := zz.run_as(zz.id('otc_owner'), format($q$UPDATE public.businesses SET facility_kind = 'hospital_clinic' WHERE id = %L$q$, zz.id('otc')));
  PERFORM zz.check('cannot relabel as a hospital or clinic', r LIKE 'ERR: Only admins can change the type of an OTC%', r);
  r := zz.run_as(zz.id('otc_owner'), format($q$UPDATE public.businesses SET type = 'wholesaler' WHERE id = %L$q$, zz.id('otc')));
  PERFORM zz.check('cannot switch to wholesaler (the first half of the way round)', r LIKE 'ERR: Only admins can change the type of an OTC%', r);
  r := zz.run_as(zz.id('otc_owner'), format($q$SELECT public.admin_set_facility_kind(%L, NULL)$q$, zz.id('otc')));
  PERFORM zz.check('cannot use the admin function', r LIKE 'ERR: Only platform admins%', r);
  PERFORM zz.check('still an OTC seller after every attempt',
    (SELECT type::text || '/' || facility_kind FROM public.businesses WHERE id = zz.id('otc')) = 'pharmacy/otc_medicine_seller');

  r := zz.run_as(zz.id('otc_owner'), format($q$UPDATE public.businesses SET license_number = 'OTC-999' WHERE id = %L$q$, zz.id('otc')));
  r := zz.checkout('otc', 'otc_owner', 'ok');
  PERFORM zz.check('a changed licence number stops ordering until it is checked again', r LIKE '%licence number has changed%', r);
END $$;
UPDATE public.businesses SET license_number = 'OTC-001' WHERE id = zz.id('otc');

-- ---------------------------------------------------------------------------
-- Quote requests, status, lists and access
-- ---------------------------------------------------------------------------
DO $$
DECLARE r TEXT; v JSONB; n BIGINT;
BEGIN
  r := zz.try(format($q$INSERT INTO public.rfqs(pharmacy_id, title, created_by, response_deadline) VALUES (%L, 'TT quote', %L, now() + interval '3 days')$q$, zz.id('otc'), zz.id('otc_owner')));
  PERFORM zz.check('an OTC seller cannot create a quote request', r LIKE '%Quote requests are not available to OTC%', r);
  r := zz.try(format($q$INSERT INTO public.rfqs(pharmacy_id, title, created_by, response_deadline) VALUES (%L, 'TT quote', %L, now() + interval '3 days')$q$, zz.id('ph'), zz.id('ph_owner')));
  PERFORM zz.check('an ordinary pharmacy still can', r NOT LIKE '%OTC%', r);

  n := zz.count_as(zz.id('otc_owner'), format($q$SELECT 1 WHERE public.otc_ordering_status(%L) @> '{"is_otc_seller": true, "block_reason": null}'$q$, zz.id('otc')));
  PERFORM zz.check('the seller can read that ordering is open', n = 1, n::text);
  n := zz.count_as(zz.id('ph_owner'), format($q$SELECT 1 WHERE public.otc_ordering_status(%L) = '{"is_otc_seller": false}'$q$, zz.id('ph')));
  PERFORM zz.check('an ordinary pharmacy is told it is not restricted', n = 1, n::text);
  r := zz.run_as(zz.id('ph_owner'), format($q$SELECT public.otc_ordering_status(%L)$q$, zz.id('otc')));
  PERFORM zz.check('another business cannot read the seller''s status', r LIKE 'ERR: You do not have access%', r);
  PERFORM zz.check('nobody but an admin reads licence records',
    zz.count_as(zz.id('otc_owner'), 'SELECT 1 FROM public.otc_seller_licences') = 0
    AND zz.count_as(zz.id('admin'), 'SELECT 1 FROM public.otc_seller_licences') = 1);

  r := zz.run_as(zz.id('w_owner'), $q$SELECT public.admin_list_otc_products()$q$);
  PERFORM zz.check('only admins can list products for approval', r LIKE 'ERR: Only platform admins%', r);
  n := zz.count_as(zz.id('admin'), $q$SELECT 1 WHERE (public.admin_list_otc_products('TT Restricted','not_approved')->>'total')::int = 1 AND (public.admin_list_otc_products(NULL,'approved')->>'total')::int = 1$q$);
  PERFORM zz.check('admin list searches and filters', n = 1, n::text);
  r := zz.run_as(zz.id('admin'), $q$SELECT public.admin_set_otc_products(ARRAY(SELECT gen_random_uuid() FROM generate_series(1,101)), true, 'Too many')$q$);
  PERFORM zz.check('at most 100 products change at once', r LIKE 'ERR: Change at most 100%', r);

  PERFORM zz.check('signed-out callers cannot call the status or admin functions',
    NOT has_function_privilege('anon', 'public.otc_ordering_status(uuid)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.admin_set_otc_products(uuid[],boolean,text)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.admin_set_otc_licence(uuid,date)', 'EXECUTE')
    AND NOT has_function_privilege('anon', 'public.admin_list_otc_products(text,text,integer,integer)', 'EXECUTE')
    AND NOT has_table_privilege('anon', 'public.otc_permitted_products', 'SELECT'));
  PERFORM zz.check('the internal rule functions are not callable by users',
    NOT has_function_privilege('authenticated', 'public.is_otc_seller(uuid)', 'EXECUTE')
    AND NOT has_function_privilege('authenticated', 'public.otc_ordering_block_reason(uuid)', 'EXECUTE'));
END $$;

-- ---------------------------------------------------------------------------
-- Admin changes the kind
-- ---------------------------------------------------------------------------
DO $$
DECLARE r TEXT;
BEGIN
  r := zz.run_as(zz.id('admin'), format($q$SELECT public.admin_set_facility_kind(%L, NULL)$q$, zz.id('otc')));
  PERFORM zz.check('lifting the restrictions sends the business back to review',
    r = 'OK' AND (SELECT verification_status::text FROM public.businesses WHERE id = zz.id('otc')) = 'pending', r);
  PERFORM zz.check('and removes its OTC licence record',
    NOT EXISTS (SELECT 1 FROM public.otc_seller_licences WHERE business_id = zz.id('otc')));
  r := zz.run_as(zz.id('admin'), format($q$SELECT public.admin_set_facility_kind(%L, 'otc_medicine_seller')$q$, zz.id('ph')));
  PERFORM zz.check('admin can restrict an existing pharmacy', r = 'OK', r);
  r := zz.move(zz.latest_order('ph'), 'accepted');
  PERFORM zz.check('its undispatched order with restricted medicine can no longer proceed', r LIKE '%OTC medicine seller%', r);
  r := zz.move(zz.latest_order('ph'), 'cancelled');
  PERFORM zz.check('but can be cancelled', r = 'OK', r);
  r := zz.run_as(zz.id('admin'), format($q$SELECT public.admin_set_facility_kind(%L, 'hospital_clinic')$q$, zz.id('wh')));
  PERFORM zz.check('a wholesaler still cannot be given a buyer kind', r LIKE 'ERR: Only a pharmacy-type business%', r);
END $$;

SELECT count(*) FILTER (WHERE ok) AS pass, count(*) FILTER (WHERE NOT ok) AS fail FROM zz.results;
SELECT name, detail FROM zz.results WHERE NOT ok;
