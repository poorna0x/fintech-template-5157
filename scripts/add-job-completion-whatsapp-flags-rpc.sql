-- Let technicians read only the job-completion WhatsApp switches.
-- The settings table itself stays admin-only. Safe to re-run.
-- Run in Supabase SQL Editor.

CREATE OR REPLACE FUNCTION public.get_job_completion_whatsapp_flags()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v jsonb;
BEGIN
  IF NOT (public.is_admin_user() OR public.is_active_technician()) THEN
    RAISE EXCEPTION 'not authorized';
  END IF;

  SELECT jsonb_build_object(
    'enabled', COALESCE(s.enabled, true),
    'allow_job_completion_whatsapp', COALESCE(s.allow_job_completion_whatsapp, true),
    'auto_send_job_completion_whatsapp', COALESCE(s.auto_send_job_completion_whatsapp, false),
    'completion_skip_dont_send', COALESCE(s.completion_skip_dont_send, true),
    'completion_include_review', COALESCE(s.completion_include_review, true)
  )
  INTO v
  FROM public.whatsapp_crm_settings s
  WHERE s.id = 1;

  IF v IS NULL THEN
    v := jsonb_build_object(
      'enabled', true,
      'allow_job_completion_whatsapp', true,
      'auto_send_job_completion_whatsapp', false,
      'completion_skip_dont_send', true,
      'completion_include_review', true
    );
  END IF;

  RETURN v;
END;
$$;

REVOKE ALL ON FUNCTION public.get_job_completion_whatsapp_flags() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_job_completion_whatsapp_flags() FROM anon;
GRANT EXECUTE ON FUNCTION public.get_job_completion_whatsapp_flags() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_job_completion_whatsapp_flags() TO service_role;
