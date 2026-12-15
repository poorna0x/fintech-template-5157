-- Allow jobs.payment_method = PENDING for open pending-customer-payment jobs.
-- When collected, app updates to CASH / UPI / PARTIAL.
-- Safe to re-run.

ALTER TABLE public.jobs
  DROP CONSTRAINT IF EXISTS jobs_payment_method_check;

ALTER TABLE public.jobs
  ADD CONSTRAINT jobs_payment_method_check
  CHECK (
    payment_method IS NULL
    OR payment_method = ANY (
      ARRAY[
        'CASH'::text,
        'CARD'::text,
        'UPI'::text,
        'BANK_TRANSFER'::text,
        'PARTIAL'::text,
        'PENDING'::text
      ]
    )
  );

COMMENT ON COLUMN public.jobs.payment_method IS
  'CASH, UPI/CARD/BANK_TRANSFER, PARTIAL (split), or PENDING (customer balance due; set to CASH/UPI/PARTIAL when collected)';

-- Backfill: open customer balance (still pending/partial) with blank method → PENDING
UPDATE public.jobs
SET payment_method = 'PENDING'
WHERE status = 'COMPLETED'
  AND (payment_method IS NULL OR btrim(payment_method) = '')
  AND coalesce(payment_amount, actual_cost, 0) > 0
  AND payment_status IN ('PENDING', 'PARTIAL');

-- Already collected but still labeled PENDING (legacy settle without method) → UPI default
UPDATE public.jobs
SET payment_method = 'UPI'
WHERE payment_method = 'PENDING'
  AND payment_status = 'PAID';
