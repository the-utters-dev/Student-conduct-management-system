-- P11 - Automated subscriptions, prepaid credits, payment intents and webhooks
-- Run manually in Supabase SQL Editor after P10. Safe to re-run.

ALTER TABLE public.school_payments
  ADD COLUMN IF NOT EXISTS billing_currency text,
  ADD COLUMN IF NOT EXISTS fx_rate_locked numeric,
  ADD COLUMN IF NOT EXISTS amount_usd numeric,
  ADD COLUMN IF NOT EXISTS checkout_snapshot jsonb,
  ADD COLUMN IF NOT EXISTS gateway text,
  ADD COLUMN IF NOT EXISTS intent_id text,
  ADD COLUMN IF NOT EXISTS receipt_url text;

ALTER TABLE public.school_payments ALTER COLUMN recorded_by DROP NOT NULL;

DO $$ BEGIN
  ALTER TABLE public.school_payments DROP CONSTRAINT IF EXISTS school_payments_method_check;
EXCEPTION WHEN undefined_object THEN NULL;
END $$;
ALTER TABLE public.school_payments
  ADD CONSTRAINT school_payments_method_check
  CHECK (method IN ('MTN MoMo','Airtel Money','Bank','Cash','Flutterwave MoMo','Flutterwave Card','Stripe Card'));

CREATE TABLE IF NOT EXISTS public.billing_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE DEFAULT public.current_school_id(),
  plan_months integer NOT NULL CHECK (plan_months IN (1,6,12)),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','cancelled','past_due','paused')),
  started_at timestamptz NOT NULL DEFAULT now(),
  current_period_start timestamptz NOT NULL DEFAULT now(),
  current_period_end timestamptz NOT NULL,
  next_charge_at timestamptz,
  discount_percent numeric(5,2) NOT NULL DEFAULT 0,
  monthly_usd numeric(12,2) NOT NULL DEFAULT 5,
  fx_snapshot jsonb,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id)
);

ALTER TABLE public.billing_subscriptions
  ADD COLUMN IF NOT EXISTS discount_percent numeric(5,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS monthly_usd numeric(12,2) NOT NULL DEFAULT 5,
  ADD COLUMN IF NOT EXISTS fx_snapshot jsonb,
  ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE TABLE IF NOT EXISTS public.credit_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE DEFAULT public.current_school_id(),
  entry_type text NOT NULL CHECK (entry_type IN ('top_up','usage','refund','adjustment','expired')),
  amount_usd numeric(12,6) NOT NULL,
  balance_after_usd numeric(12,6) NOT NULL,
  remaining_days numeric(8,2) NOT NULL DEFAULT 0,
  billing_currency text,
  billing_amount numeric(12,2),
  fx_rate_locked numeric,
  fx_snapshot jsonb,
  reference_type text,
  reference_id text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.credit_ledger
  ADD COLUMN IF NOT EXISTS remaining_days numeric(8,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS fx_snapshot jsonb,
  ADD COLUMN IF NOT EXISTS reference_id text,
  ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS idx_credit_ledger_school_created
  ON public.credit_ledger(school_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.payment_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE DEFAULT public.current_school_id(),
  provider text NOT NULL CHECK (provider IN ('flutterwave','stripe')),
  intent_key text NOT NULL,
  provider_intent_id text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','paid','failed','cancelled','expired')),
  plan_months integer NOT NULL CHECK (plan_months IN (1,6,12)),
  amount_usd numeric(12,6) NOT NULL,
  billing_currency text NOT NULL,
  billing_amount numeric(12,2) NOT NULL,
  fx_rate_locked numeric NOT NULL,
  fx_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  checkout_url text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  paid_at timestamptz,
  UNIQUE (provider, intent_key)
);

ALTER TABLE public.payment_intents
  ADD COLUMN IF NOT EXISTS provider_intent_id text,
  ADD COLUMN IF NOT EXISTS fx_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS checkout_url text,
  ADD COLUMN IF NOT EXISTS paid_at timestamptz;

CREATE TABLE IF NOT EXISTS public.webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid REFERENCES public.schools(id) ON DELETE CASCADE,
  provider text NOT NULL,
  event_key text NOT NULL,
  event_type text,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  processed boolean NOT NULL DEFAULT false,
  processing_error text,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  UNIQUE (provider, event_key)
);

ALTER TABLE public.webhook_events
  ADD COLUMN IF NOT EXISTS processing_error text,
  ADD COLUMN IF NOT EXISTS processed_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_payment_intents_school_created
  ON public.payment_intents(school_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_webhook_events_school_received
  ON public.webhook_events(school_id, received_at DESC);

ALTER TABLE public.billing_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.credit_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_intents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.webhook_events ENABLE ROW LEVEL SECURITY;

DO $$ DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['billing_subscriptions','credit_ledger','payment_intents','webhook_events']
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname='public' AND tablename=table_name
        AND policyname='Same school only'
    ) THEN
      EXECUTE format(
        'CREATE POLICY "Same school only" ON public.%I AS RESTRICTIVE FOR ALL
         USING (public.is_platform_admin(auth.uid()) OR (school_id = public.current_school_id() AND public.school_is_active(school_id)))
         WITH CHECK (public.is_platform_admin(auth.uid()) OR (school_id = public.current_school_id() AND public.school_is_active(school_id)))',
        table_name
      );
    END IF;
  END LOOP;
END $$;

COMMENT ON TABLE public.billing_subscriptions IS 'Automated 1, 6 and 12 month school subscriptions.';
COMMENT ON TABLE public.credit_ledger IS 'Append-only prepaid USD credit and remaining-day ledger.';
COMMENT ON TABLE public.payment_intents IS 'Flutterwave and Stripe checkout intents with immutable FX snapshots.';
COMMENT ON TABLE public.webhook_events IS 'Provider webhook event deduplication log.';
