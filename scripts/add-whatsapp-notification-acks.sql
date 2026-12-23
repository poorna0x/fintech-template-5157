-- Per-message WhatsApp notification Reply / Mark as read.
-- Opening the chat still uses whatsapp_inbox_read for the whole thread.
-- Safe to re-run.

CREATE TABLE IF NOT EXISTS public.whatsapp_notification_acks (
  wa_message_id text PRIMARY KEY,
  phone_e164 text NOT NULL,
  acked_at timestamptz NOT NULL DEFAULT now(),
  action text NOT NULL CHECK (action IN ('reply', 'read'))
);

CREATE INDEX IF NOT EXISTS whatsapp_notification_acks_phone_acked_idx
  ON public.whatsapp_notification_acks (phone_e164, acked_at DESC);

COMMENT ON TABLE public.whatsapp_notification_acks IS
  'One WhatsApp inbound message handled from the Admin notification Reply or Mark as read. Other unreplied messages stay unread.';

ALTER TABLE public.whatsapp_notification_acks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS whatsapp_notification_acks_admin_select ON public.whatsapp_notification_acks;
CREATE POLICY whatsapp_notification_acks_admin_select
  ON public.whatsapp_notification_acks FOR SELECT TO authenticated
  USING (public.is_admin_user());

REVOKE ALL ON TABLE public.whatsapp_notification_acks FROM anon;
GRANT SELECT ON TABLE public.whatsapp_notification_acks TO authenticated;
GRANT ALL ON TABLE public.whatsapp_notification_acks TO service_role;

-- Unread = inbound after the thread read watermark, excluding messages
-- already replied to or marked read from the notification.
CREATE OR REPLACE FUNCTION public.whatsapp_inbox_unread_summary()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_since timestamptz := now() - interval '30 days';
  v_total int := 0;
  v_chats int := 0;
  v_per jsonb := '{}'::jsonb;
BEGIN
  IF NOT public.is_admin_user() THEN
    RAISE EXCEPTION 'not authorized';
  END IF;

  WITH inbound AS (
    SELECT
      regexp_replace(coalesce(m.phone_e164, ''), '\D', '', 'g') AS phone,
      m.created_at,
      m.wa_message_id
    FROM public.whatsapp_messages m
    WHERE m.direction = 'inbound'
      AND m.created_at > v_since
      AND coalesce(m.phone_e164, '') <> ''
      AND coalesce(m.template_name, '') <> 'crm_bot_flow'
      AND lower(trim(coalesce(m.body, ''))) <> 'book now'
      AND NOT EXISTS (
        SELECT 1
        FROM public.whatsapp_notification_acks a
        WHERE a.wa_message_id = m.wa_message_id
      )
  ),
  counted AS (
    SELECT
      i.phone,
      LEAST(COUNT(*)::int, 999) AS n
    FROM inbound i
    LEFT JOIN public.whatsapp_inbox_read r ON r.phone_e164 = i.phone
    WHERE i.phone <> ''
      AND (r.read_at IS NULL OR i.created_at > r.read_at)
    GROUP BY i.phone
    HAVING COUNT(*) > 0
  )
  SELECT
    LEAST(COALESCE(SUM(n), 0)::int, 999),
    COALESCE(COUNT(*)::int, 0),
    COALESCE(jsonb_object_agg(phone, n), '{}'::jsonb)
  INTO v_total, v_chats, v_per
  FROM counted;

  RETURN jsonb_build_object(
    'total', COALESCE(v_total, 0),
    'chats', COALESCE(v_chats, 0),
    'per_phone', COALESCE(v_per, '{}'::jsonb)
  );
END;
$$;

COMMENT ON FUNCTION public.whatsapp_inbox_unread_summary() IS
  'Admin-only: unread inbound counts after thread read, excluding notification reply/read acks.';

REVOKE ALL ON FUNCTION public.whatsapp_inbox_unread_summary() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.whatsapp_inbox_unread_summary() TO authenticated;
GRANT EXECUTE ON FUNCTION public.whatsapp_inbox_unread_summary() TO service_role;
