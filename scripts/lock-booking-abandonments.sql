-- Close the public booking_abandonments write path.
-- Website inserts must go through the ALTCHA-gated booking-abandonment function.
-- Safe to re-run. Apply after the Netlify function is deployed.

ALTER TABLE public.booking_abandonments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow anon insert booking abandonments" ON public.booking_abandonments;
DROP POLICY IF EXISTS "Allow anon update booking abandonments" ON public.booking_abandonments;
DROP POLICY IF EXISTS booking_abandonments_anon_insert ON public.booking_abandonments;
DROP POLICY IF EXISTS booking_abandonments_anon_update ON public.booking_abandonments;

REVOKE ALL ON TABLE public.booking_abandonments FROM anon;
REVOKE ALL ON TABLE public.booking_abandonments FROM PUBLIC;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES ON TABLE public.booking_abandonments FROM authenticated;
GRANT SELECT, DELETE ON TABLE public.booking_abandonments TO authenticated;
