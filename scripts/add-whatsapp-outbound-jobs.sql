-- Background WhatsApp sends (Calling single + bulk). The CRM queues a job;
-- the server keeps sending after the phone or browser is closed.
-- Safe to re-run.

CREATE TABLE IF NOT EXISTS public.whatsapp_outbound_jobs (
  id uuid PRIMARY KEY,
  created_by uuid,
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'paused', 'done', 'cancelled', 'failed')),
  source text NOT NULL DEFAULT 'calling',
  record_calling boolean NOT NULL DEFAULT false,
  reminder_id uuid,
  reminder_note text,
  pause_requested boolean NOT NULL DEFAULT false,
  stop_requested boolean NOT NULL DEFAULT false,
  current_index integer NOT NULL DEFAULT 0,
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  results jsonb NOT NULL DEFAULT '[]'::jsonb,
  sent_count integer NOT NULL DEFAULT 0,
  failed_count integer NOT NULL DEFAULT 0,
  skipped_count integer NOT NULL DEFAULT 0,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);

CREATE INDEX IF NOT EXISTS whatsapp_outbound_jobs_created_at_idx
  ON public.whatsapp_outbound_jobs (created_at DESC);

ALTER TABLE public.whatsapp_outbound_jobs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS whatsapp_outbound_jobs_admin_select ON public.whatsapp_outbound_jobs;
CREATE POLICY whatsapp_outbound_jobs_admin_select
  ON public.whatsapp_outbound_jobs FOR SELECT TO authenticated
  USING (public.is_admin_user());

REVOKE ALL ON TABLE public.whatsapp_outbound_jobs FROM anon;
REVOKE INSERT, UPDATE, DELETE ON TABLE public.whatsapp_outbound_jobs FROM authenticated;
GRANT SELECT ON TABLE public.whatsapp_outbound_jobs TO authenticated;
GRANT ALL ON TABLE public.whatsapp_outbound_jobs TO service_role;

NOTIFY pgrst, 'reload schema';
