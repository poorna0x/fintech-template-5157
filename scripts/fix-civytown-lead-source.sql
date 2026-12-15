-- Rename misspelled Civvytown catalog row to CivyTown (civytown.com)
-- and point every existing job at that one lead source.
-- Safe to re-run.

UPDATE public.lead_sources
SET
  slug = 'civytown',
  label = 'CivyTown',
  aliases = ARRAY['civytown', 'civvytown', 'civy town', 'civvy town'],
  updated_at = now()
WHERE slug IN ('civvytown', 'civytown')
   OR lower(btrim(label)) IN ('civvytown', 'civytown');

UPDATE public.jobs
SET requirements = regexp_replace(
  requirements::text,
  '"lead_source"\s*:\s*"(Civytown|Civvytown|Civy Town|Civvy Town)"',
  '"lead_source": "CivyTown"',
  'gi'
)::jsonb
WHERE requirements::text ~* '"lead_source"\s*:\s*"(Civytown|Civvytown|Civy Town|Civvy Town)"';

UPDATE public.jobs
SET lead_source = 'CivyTown'
WHERE lower(regexp_replace(coalesce(btrim(lead_source), ''), '[\s_-]+', '', 'g')) IN ('civytown', 'civvytown')
  AND lead_source IS DISTINCT FROM 'CivyTown';
