-- P4: Owner overview subscription date and reporting support.
-- Run manually in Supabase SQL Editor. Idempotent (safe to re-run).

ALTER TABLE public.schools
  ADD COLUMN IF NOT EXISTS paid_until date;

-- Preserve existing trial deadline values until Wix enters explicit paid_until dates.
UPDATE public.schools
SET paid_until = trial_ends_at
WHERE paid_until IS NULL
  AND trial_ends_at IS NOT NULL;

COMMENT ON COLUMN public.schools.paid_until IS
  'Subscription coverage end date used by the platform owner overview.';
