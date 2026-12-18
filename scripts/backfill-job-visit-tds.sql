-- Freeze the customer card's raw water TDS onto past visits that never stored their own.
-- Only customers who have no completed job with a saved reading. A later visit that
-- already stored its own TDS is left alone, so that newer number is not copied backward.
-- Safe to re-run. Does not touch softener visits or jobs that saved 0 (none entered).

UPDATE public.jobs j
SET raw_water_tds = c.raw_water_tds
FROM public.customers c
WHERE j.customer_id = c.id
  AND j.status = 'COMPLETED'
  AND j.raw_water_tds IS NULL
  AND c.raw_water_tds IS NOT NULL
  AND c.raw_water_tds > 0
  AND coalesce(j.service_type, '') NOT ILIKE '%softener%'
  AND coalesce(j.service_sub_type, '') NOT ILIKE '%softener%'
  AND coalesce(j.service_sub_type, '') NOT ILIKE '%softner%'
  AND NOT EXISTS (
    SELECT 1
    FROM public.jobs later
    WHERE later.customer_id = j.customer_id
      AND later.status = 'COMPLETED'
      AND later.raw_water_tds IS NOT NULL
      AND later.raw_water_tds > 0
  );
