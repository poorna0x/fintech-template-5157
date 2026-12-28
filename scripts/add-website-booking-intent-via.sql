-- Live booking banner: remember whether the visitor came from the website or a QR sticker.
-- Safe to re-run. Service-role upsert only.

ALTER TABLE public.website_booking_intent
  ADD COLUMN IF NOT EXISTS booking_via text;

ALTER TABLE public.website_booking_intent
  DROP CONSTRAINT IF EXISTS website_booking_intent_booking_via_check;
ALTER TABLE public.website_booking_intent
  ADD CONSTRAINT website_booking_intent_booking_via_check
  CHECK (booking_via IS NULL OR booking_via IN ('website', 'qr'));

ALTER TABLE public.website_booking_intent_archive
  ADD COLUMN IF NOT EXISTS booking_via text;

ALTER TABLE public.website_booking_intent_archive
  DROP CONSTRAINT IF EXISTS website_booking_intent_archive_booking_via_check;
ALTER TABLE public.website_booking_intent_archive
  ADD CONSTRAINT website_booking_intent_archive_booking_via_check
  CHECK (booking_via IS NULL OR booking_via IN ('website', 'qr'));

DROP FUNCTION IF EXISTS public.upsert_website_booking_intent(text, text, text, smallint, text, text, boolean, text, text);

CREATE OR REPLACE FUNCTION public.upsert_website_booking_intent(
  p_full_name text,
  p_phone text,
  p_phone_normalized text,
  p_current_step smallint,
  p_site_key text DEFAULT 'hydrogenro',
  p_client_ip_hash text DEFAULT NULL,
  p_quarantined boolean DEFAULT false,
  p_location_label text DEFAULT NULL,
  p_location_maps_url text DEFAULT NULL,
  p_booking_via text DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_label text := nullif(btrim(coalesce(p_location_label, '')), '');
  v_maps text := nullif(btrim(coalesce(p_location_maps_url, '')), '');
  v_via text := lower(nullif(btrim(coalesce(p_booking_via, '')), ''));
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
  IF v_via IS NOT NULL AND v_via NOT IN ('website', 'qr') THEN
    v_via := NULL;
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
    location_maps_url,
    booking_via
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
    v_maps,
    v_via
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
    location_maps_url = coalesce(EXCLUDED.location_maps_url, public.website_booking_intent.location_maps_url),
    booking_via = coalesce(EXCLUDED.booking_via, public.website_booking_intent.booking_via);
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_website_booking_intent(text, text, text, smallint, text, text, boolean, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.upsert_website_booking_intent(text, text, text, smallint, text, text, boolean, text, text, text) FROM anon;
REVOKE ALL ON FUNCTION public.upsert_website_booking_intent(text, text, text, smallint, text, text, boolean, text, text, text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.upsert_website_booking_intent(text, text, text, smallint, text, text, boolean, text, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.archive_website_booking_intent(p_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  src public.website_booking_intent%ROWTYPE;
  new_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'not authenticated';
  END IF;

  SELECT * INTO src
  FROM public.website_booking_intent
  WHERE id = p_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'booking intent not found';
  END IF;

  INSERT INTO public.website_booking_intent_archive (
    source_id,
    full_name,
    phone,
    phone_normalized,
    site_key,
    current_step,
    intent_created_at,
    intent_updated_at,
    booked_at,
    booked_job_number,
    archived_at,
    booking_via
  )
  VALUES (
    src.id,
    src.full_name,
    src.phone,
    src.phone_normalized,
    src.site_key,
    src.current_step,
    src.created_at,
    src.updated_at,
    src.booked_at,
    src.booked_job_number,
    now(),
    src.booking_via
  )
  RETURNING id INTO new_id;

  DELETE FROM public.website_booking_intent WHERE id = p_id;

  RETURN new_id;
END;
$$;

REVOKE ALL ON FUNCTION public.archive_website_booking_intent(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.archive_website_booking_intent(uuid) TO anon;
GRANT EXECUTE ON FUNCTION public.archive_website_booking_intent(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.archive_website_booking_intent(uuid) TO service_role;
