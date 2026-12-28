-- P10 - USD-anchored billing currency and exchange rates
-- Run manually in Supabase SQL Editor. Safe to re-run.

ALTER TABLE public.schools
  ADD COLUMN IF NOT EXISTS country text,
  ADD COLUMN IF NOT EXISTS billing_currency text NOT NULL DEFAULT 'RWF',
  ADD COLUMN IF NOT EXISTS fx_lock_rate numeric,
  ADD COLUMN IF NOT EXISTS billing_mode text NOT NULL DEFAULT 'live';

UPDATE public.schools
SET country = 'Rwanda'
WHERE country IS NULL;

UPDATE public.schools
SET billing_currency = 'RWF'
WHERE billing_currency IS NULL OR country = 'Rwanda';

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'schools_billing_currency_check' AND conrelid = 'public.schools'::regclass
  ) THEN
    ALTER TABLE public.schools
      ADD CONSTRAINT schools_billing_currency_check
      CHECK (billing_currency IN ('USD','RWF','EUR','KES','UGX','TZS'));
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'schools_billing_mode_check' AND conrelid = 'public.schools'::regclass
  ) THEN
    ALTER TABLE public.schools
      ADD CONSTRAINT schools_billing_mode_check
      CHECK (billing_mode IN ('live','fixed'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.fx_rates (
  base_currency text NOT NULL DEFAULT 'USD',
  target_currency text NOT NULL,
  rate numeric NOT NULL CHECK (rate > 0),
  fetched_at timestamptz NOT NULL DEFAULT now(),
  source text NOT NULL DEFAULT 'frankfurter',
  manual_override boolean NOT NULL DEFAULT false,
  PRIMARY KEY (base_currency, target_currency)
);

ALTER TABLE public.fx_rates ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'fx_rates'
      AND policyname = 'Platform owner manages FX rates'
  ) THEN
    CREATE POLICY "Platform owner manages FX rates"
      ON public.fx_rates
      AS RESTRICTIVE
      FOR ALL
      USING (public.is_platform_admin(auth.uid()))
      WITH CHECK (public.is_platform_admin(auth.uid()));
  END IF;
END $$;

ALTER TABLE public.fx_rates
  ADD COLUMN IF NOT EXISTS manual_override boolean NOT NULL DEFAULT false;

ALTER TABLE public.school_payments
  ADD COLUMN IF NOT EXISTS billing_currency text,
  ADD COLUMN IF NOT EXISTS fx_rate_locked numeric,
  ADD COLUMN IF NOT EXISTS amount_usd numeric,
  ADD COLUMN IF NOT EXISTS checkout_snapshot jsonb;

COMMENT ON TABLE public.fx_rates IS 'USD-based exchange-rate cache and platform overrides.';
COMMENT ON COLUMN public.fx_rates.manual_override IS 'True when the platform owner manually set this rate.';
