#!/usr/bin/env bash
# Two acceptances for the same wholesaler at the same moment must get consecutive, different numbers.
# Run after invoice-numbering.sql on the same throwaway database:
#   bash invoice-numbering-concurrency.sh <container> <database>
set -euo pipefail
C="$1"; D="$2"
export MSYS_NO_PATHCONV=1
q() { docker exec "$C" psql -X -U postgres -d "$D" -v ON_ERROR_STOP=1 -qtAc "$1"; }

before=$(q "SELECT coalesce(max(invoice_seq), 0) FROM public.orders WHERE wholesaler_id = (SELECT id FROM zz.b WHERE name = 'Other Wholesale')")
q "SELECT zz.order('c1', 'pb', 1)" >/dev/null
q "SELECT zz.order('c2', 'pb', 1)" >/dev/null

# Session A accepts c1 and holds its transaction open for 3 seconds; session B accepts c2 meanwhile.
docker exec "$C" psql -X -U postgres -d "$D" -qtAc \
  "BEGIN; UPDATE public.orders SET status = 'accepted' WHERE id = zz.id('c1'); SELECT pg_sleep(3); COMMIT;" >/dev/null &
sleep 1
start=$(date +%s)
q "UPDATE public.orders SET status = 'accepted' WHERE id = zz.id('c2')" >/dev/null
waited=$(( $(date +%s) - start ))
wait

result=$(q "SELECT string_agg(invoice_seq::TEXT, ',' ORDER BY invoice_seq) FROM public.orders WHERE id IN (zz.id('c1'), zz.id('c2'))")
expected="$((before + 1)),$((before + 2))"
echo "numbers: $result (expected $expected); second acceptance waited ${waited}s"
if [ "$result" = "$expected" ] && [ "$waited" -ge 1 ]; then echo "PASS | simultaneous acceptances get consecutive numbers"; else echo "FAIL"; exit 1; fi
c1=$(q "SELECT invoice_seq FROM public.orders WHERE id = zz.id('c1')")
[ "$c1" = "$((before + 1))" ] && echo "PASS | the first to accept gets the lower number" || { echo "FAIL | order of numbers"; exit 1; }
