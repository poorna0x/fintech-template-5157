-- Allow Trust Flow as its own website entity beside HydrogenRO and ElevenRO.
-- Safe to re-run. Run in the shared Supabase SQL editor before Trust Flow
-- bookings send site_key = 'trustflow'.
-- Keeps the current location-aware upsert signature.
-- Also allows Trust Flow on booking consent rows.

ALTER TABLE public.website_booking_intent
  DROP CONSTRAINT IF EXISTS website_booking_intent_site_key_check;
ALTER TABLE public.website_booking_intent
  ADD CONSTRAINT website_booking_intent_site_key_check
  CHECK (site_key IN ('hydrogenro', 'elevenro', 'trustflow'));

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'website_booking_intent_archive'
  ) THEN
    ALTER TABLE public.website_booking_intent_archive
      DROP CONSTRAINT IF EXISTS website_booking_intent_archive_site_key_check;
    ALTER TABLE public.website_booking_intent_archive
      ADD CONSTRAINT website_booking_intent_archive_site_key_check
      CHECK (site_key IN ('hydrogenro', 'elevenro', 'trustflow'));
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'website_analytics_events'
  ) THEN
    ALTER TABLE public.website_analytics_events
      DROP CONSTRAINT IF EXISTS website_analytics_site_key_check;
    ALTER TABLE public.website_analytics_events
      ADD CONSTRAINT website_analytics_site_key_check
      CHECK (site_key IN ('hydrogenro', 'elevenro', 'trustflow'));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.upsert_website_booking_intent(
  p_full_name text,
  p_phone text,
  p_phone_normalized text,
  p_current_step smallint,
  p_site_key text DEFAULT 'hydrogenro',
  p_client_ip_hash text DEFAULT NULL,
  p_quarantined boolean DEFAULT false,
  p_location_label text DEFAULT NULL,
  p_location_maps_url text DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_label text := nullif(btrim(coalesce(p_location_label, '')), '');
  v_maps text := nullif(btrim(coalesce(p_location_maps_url, '')), '');
BEGIN
  PERFORM public.assert_booking_intent_rpc_service_role();

  IF char_length(trim(p_full_name)) < 2 OR char_length(trim(p_full_name)) > 200 THEN
    RAISE EXCEPTION 'invalid name';
  END IF;
  IF char_length(p_phone_normalized) <> 10 THEN
    RAISE EXCEPTION 'invalid phone';
  END IF;
  IF p_current_step < 1 OR p_current_step > 5 THEN
    RAISE EXCEPTION 'invalid step';
  END IF;
  IF p_site_key IS NULL OR p_site_key NOT IN ('hydrogenro', 'elevenro', 'trustflow') THEN
    RAISE EXCEPTION 'invalid site';
  END IF;
  IF v_label IS NOT NULL AND char_length(v_label) > 160 THEN
    v_label := left(v_label, 160);
  END IF;
  IF v_maps IS NOT NULL AND char_length(v_maps) > 500 THEN
    v_maps := left(v_maps, 500);
  END IF;

  INSERT INTO public.website_booking_intent (
    full_name,
    phone,
    phone_normalized,
    current_step,
    updated_at,
    dismissed_at,
    site_key,
    client_ip_hash,
    quarantined,
    location_label,
    location_maps_url
  )
  VALUES (
    trim(p_full_name),
    p_phone,
    p_phone_normalized,
    p_current_step,
    now(),
    NULL,
    p_site_key,
    nullif(trim(p_client_ip_hash), ''),
    coalesce(p_quarantined, false),
    v_label,
    v_maps
  )
  ON CONFLICT (phone_normalized, site_key) DO UPDATE SET
    full_name = EXCLUDED.full_name,
    phone = EXCLUDED.phone,
    current_step = EXCLUDED.current_step,
    updated_at = now(),
    dismissed_at = NULL,
    client_ip_hash = coalesce(EXCLUDED.client_ip_hash, public.website_booking_intent.client_ip_hash),
    quarantined = public.website_booking_intent.quarantined OR EXCLUDED.quarantined,
    location_label = coalesce(EXCLUDED.location_label, public.website_booking_intent.location_label),
    location_maps_url = coalesce(EXCLUDED.location_maps_url, public.website_booking_intent.location_maps_url);
END;
$$;

CREATE OR REPLACE FUNCTION public.mark_website_booking_intent_booked(
  p_phone_normalized text,
  p_site_key text,
  p_job_number text
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.assert_booking_intent_rpc_service_role();

  IF char_length(p_phone_normalized) <> 10 THEN
    RAISE EXCEPTION 'invalid phone';
  END IF;
  IF p_site_key IS NULL OR p_site_key NOT IN ('hydrogenro', 'elevenro', 'trustflow') THEN
    RAISE EXCEPTION 'invalid site';
  END IF;
  IF p_job_number IS NULL OR char_length(trim(p_job_number)) < 3 THEN
    RAISE EXCEPTION 'invalid job number';
  END IF;

  UPDATE public.website_booking_intent
  SET
    booked_at = now(),
    booked_job_number = trim(p_job_number),
    updated_at = now()
  WHERE phone_normalized = p_phone_normalized
    AND site_key = p_site_key;
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_website_booking_intent(text, text, text, smallint, text, text, boolean, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.upsert_website_booking_intent(text, text, text, smallint, text, text, boolean, text, text) FROM anon;
REVOKE ALL ON FUNCTION public.upsert_website_booking_intent(text, text, text, smallint, text, text, boolean, text, text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_website_booking_intent(text, text, text, smallint, text, text, boolean, text, text) TO service_role;

DO $$
DECLARE
  constraint_name text;
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'customer_consents'
  ) THEN
    FOR constraint_name IN
      SELECT c.conname
      FROM pg_constraint c
      WHERE c.conrelid = 'public.customer_consents'::regclass
        AND c.contype = 'c'
        AND pg_get_constraintdef(c.oid) ILIKE '%brand%'
    LOOP
      EXECUTE format('ALTER TABLE public.customer_consents DROP CONSTRAINT IF EXISTS %I', constraint_name);
    END LOOP;
    ALTER TABLE public.customer_consents
      ADD CONSTRAINT customer_consents_brand_check
      CHECK (brand IN ('hydrogenro', 'elevenro', 'trustflow'));
  END IF;
END $$;

REVOKE ALL ON FUNCTION public.mark_website_booking_intent_booked(text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.mark_website_booking_intent_booked(text, text, text) FROM anon;
REVOKE ALL ON FUNCTION public.mark_website_booking_intent_booked(text, text, text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.mark_website_booking_intent_booked(text, text, text) TO service_role;
