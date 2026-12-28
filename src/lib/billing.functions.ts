import { createServerFn } from "@tanstack/react-start";
import { randomUUID } from "node:crypto";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { resolveUsdRate, convertUsdToBilling, type BillingCurrency } from "@/lib/fx";
import {
  PLAN_MONTH_DISCOUNTS,
  countdownFromLedger,
  getGraceMode,
  planUsdAmount,
  prorateUpgrade,
  type BillingPlanMonths,
  type BillingProvider,
} from "@/lib/billing";

const UUID = /^[0-9a-f-]{36}$/i;

async function requireSchoolAccess(context: { supabase: any; userId: string }, schoolId: string) {
  const { data: caller } = await context.supabase
    .from("profiles")
    .select("school_id")
    .eq("id", context.userId)
    .maybeSingle();
  const { data: roles } = await context.supabase
    .from("user_roles")
    .select("role")
    .eq("user_id", context.userId);
  const isPlatform = (roles ?? []).some((row: { role: string }) => row.role === "system_admin");
  if (!isPlatform && caller?.school_id !== schoolId) {
    throw new Error("You cannot manage billing for another school.");
  }
  const isDirector = (roles ?? []).some((row: { role: string }) =>
    row.role === "school_director" || row.role === "school_leader");
  if (!isPlatform && !isDirector) {
    throw new Error("Only the School Director or Platform Owner can manage billing.");
  }
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as any;
}

export const getSchoolBillingStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { school_id: string }) => {
    if (!UUID.test(d.school_id)) throw new Error("Invalid school ID.");
    return d;
  })
  .handler(async ({ data, context }) => {
    const admin = await requireSchoolAccess(context as never, data.school_id);
    const [schoolResult, subscriptionResult, ledgerResult] = await Promise.all([
      admin.from("schools").select("paid_until, trial_ends_at, status").eq("id", data.school_id).maybeSingle(),
      admin.from("billing_subscriptions").select("*").eq("school_id", data.school_id).maybeSingle(),
      admin.from("credit_ledger").select("balance_after_usd, remaining_days, created_at").eq("school_id", data.school_id).order("created_at", { ascending: false }).limit(1),
    ]);
    if (schoolResult.error?.code === "42703" || schoolResult.error?.code === "PGRST204") {
      return { configured: false, mode: "active" as const, paidUntil: null, remainingDays: 0, balanceUsd: 0, planMonths: null };
    }
    const paidUntil = schoolResult.data?.paid_until ?? schoolResult.data?.trial_ends_at ?? null;
    const balanceUsd = ledgerResult.error ? 0 : Number(ledgerResult.data?.[0]?.balance_after_usd ?? 0);
    const countdown = countdownFromLedger({ balanceUsd, paidUntil });
    const mode = getGraceMode({ paidUntil });
    return {
      configured: !subscriptionResult.error,
      mode,
      paidUntil,
      remainingDays: countdown.remainingDays,
      balanceUsd: countdown.balanceUsd,
      planMonths: subscriptionResult.data?.plan_months ?? null,
      status: schoolResult.data?.status ?? "active",
    };
  });

export const createBillingCheckout = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: {
    school_id: string;
    plan_months: BillingPlanMonths;
    provider: BillingProvider;
    redirect_url: string;
  }) => {
    if (!UUID.test(d.school_id)) throw new Error("Invalid school ID.");
    if (![1, 6, 12].includes(d.plan_months)) throw new Error("Invalid plan.");
    if (!["flutterwave", "stripe"].includes(d.provider)) throw new Error("Invalid payment provider.");
    return d;
  })
  .handler(async ({ data, context }) => {
    const admin = await requireSchoolAccess(context as never, data.school_id);
    const { data: school, error: schoolError } = await admin
      .from("schools")
      .select("name, billing_currency, billing_mode, fx_lock_rate")
      .eq("id", data.school_id)
      .maybeSingle();
    if (schoolError) throw new Error(schoolError.message);
    if (!school) throw new Error("School not found.");

    const currency = (["USD", "RWF", "EUR", "KES", "UGX", "TZS"].includes(school.billing_currency)
      ? school.billing_currency
      : "RWF") as BillingCurrency;
    const resolved = await resolveUsdRate(admin, currency);
    const fxRate = school.billing_mode === "fixed" && Number(school.fx_lock_rate) > 0
      ? Number(school.fx_lock_rate)
      : resolved.rate;
    const { data: existing } = await admin
      .from("billing_subscriptions")
      .select("plan_months, started_at, current_period_start")
      .eq("school_id", data.school_id)
      .maybeSingle();

    const fullUsd = planUsdAmount(data.plan_months, PLAN_MONTH_DISCOUNTS[data.plan_months]);
    const proration = existing && data.plan_months > existing.plan_months
      ? prorateUpgrade({
          fromMonths: existing.plan_months as BillingPlanMonths,
          toMonths: data.plan_months,
          cycleStartedAt: existing.current_period_start ?? existing.started_at,
          fromDiscountPercent: PLAN_MONTH_DISCOUNTS[existing.plan_months as BillingPlanMonths],
          toDiscountPercent: PLAN_MONTH_DISCOUNTS[data.plan_months],
        })
      : { proratedUsd: fullUsd, remainingCycleUsd: 0, fullNewPlanUsd: fullUsd };
    const amountUsd = proration.proratedUsd;
    if (amountUsd <= 0) throw new Error("This upgrade has no additional prorated amount.");
    const billingAmount = convertUsdToBilling(amountUsd, currency, fxRate);
    const intentKey = randomUUID();
    const fxSnapshot = {
      captured_at: new Date().toISOString(),
      base_currency: "USD",
      billing_currency: currency,
      fx_rate: fxRate,
      fx_source: resolved.source,
      billing_mode: school.billing_mode ?? "live",
    };

    const { error: intentError } = await admin.from("payment_intents").insert({
      school_id: data.school_id,
      provider: data.provider,
      intent_key: intentKey,
      status: "pending",
      plan_months: data.plan_months,
      amount_usd: amountUsd,
      billing_currency: currency,
      billing_amount: billingAmount,
      fx_rate_locked: fxRate,
      fx_snapshot: fxSnapshot,
      metadata: {
        school_name: school.name,
        full_plan_usd: fullUsd,
        prorated_usd: amountUsd,
        remaining_cycle_usd: proration.remainingCycleUsd,
      },
    });
    if (intentError) throw new Error(intentError.message);

    let checkoutUrl: string | null = null;
    let providerIntentId: string | null = null;
    if (data.provider === "flutterwave") {
      const secret = process.env["FLUTTERWAVE_SECRET_KEY"];
      if (!secret) throw new Error("Flutterwave is not configured on the server.");
      const redirectUrl = new URL(data.redirect_url, "http://localhost");
      const response = await fetch("https://api.flutterwave.com/v3/payments", {
        method: "POST",
        headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          tx_ref: intentKey,
          amount: billingAmount,
          currency,
          redirect_url: redirectUrl.toString(),
          customer: { email: "billing@scdms.local", name: school.name },
          customizations: { title: "SCDMS Subscription", description: `${data.plan_months}-month plan` },
          meta: { school_id: data.school_id, intent_key: intentKey },
        }),
      });
      const payload = await response.json() as { status?: string; data?: { link?: string } };
      if (!response.ok || payload.status !== "success" || !payload.data?.link) {
        await admin.from("payment_intents").update({ status: "failed" }).eq("provider", "flutterwave").eq("intent_key", intentKey);
        throw new Error("Flutterwave could not create the payment link.");
      }
      checkoutUrl = payload.data.link;
    } else {
      const secret = process.env["STRIPE_SECRET_KEY"];
      if (!secret) throw new Error("Stripe is not configured on the server.");
      const successUrl = new URL(data.redirect_url, "http://localhost");
      successUrl.searchParams.set("checkout", "success");
      const cancelUrl = new URL(data.redirect_url, "http://localhost");
      cancelUrl.searchParams.set("checkout", "cancelled");
      const body = new URLSearchParams({
        mode: "payment",
        success_url: successUrl.toString(),
        cancel_url: cancelUrl.toString(),
        "line_items[0][quantity]": "1",
        "line_items[0][price_data][currency]": currency.toLowerCase(),
        "line_items[0][price_data][unit_amount]": String(Math.round(billingAmount * (["USD","EUR"].includes(currency) ? 100 : 1))),
        "line_items[0][price_data][product_data][name]": `SCDMS ${data.plan_months}-month subscription`,
        "client_reference_id": intentKey,
        "metadata[school_id]": data.school_id,
        "metadata[intent_key]": intentKey,
      });
      const response = await fetch("https://api.stripe.com/v1/checkout/sessions", {
        method: "POST",
        headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/x-www-form-urlencoded" },
        body,
      });
      const payload = await response.json() as { url?: string; id?: string; error?: { message?: string } };
      if (!response.ok || !payload.url) {
        await admin.from("payment_intents").update({ status: "failed" }).eq("provider", "stripe").eq("intent_key", intentKey);
        throw new Error(payload.error?.message ?? "Stripe could not create the checkout session.");
      }
      checkoutUrl = payload.url;
      providerIntentId = payload.id ?? null;
    }
    await admin.from("payment_intents").update({
      checkout_url: checkoutUrl,
      provider_intent_id: providerIntentId,
      status: "processing",
    }).eq("provider", data.provider).eq("intent_key", intentKey);

    return {
      intentKey,
      checkoutUrl,
      amountUsd,
      billingAmount,
      currency,
      fxRate,
      fullPlanUsd: fullUsd,
      remainingCycleUsd: proration.remainingCycleUsd,
    };
  });

export async function applyPaidBillingIntent(params: {
  admin: any;
  intentKey: string;
  provider: BillingProvider;
  providerIntentId?: string;
  reference: string;
}) {
  const { admin, intentKey, provider } = params;
  const { data: intent, error } = await admin
    .from("payment_intents")
    .select("*")
    .eq("provider", provider)
    .eq("intent_key", intentKey)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!intent) throw new Error("Unknown payment intent.");
  if (intent.status === "paid") return { alreadyPaid: true, intent };

  const { data: school } = await admin
    .from("schools")
    .select("paid_until")
    .eq("id", intent.school_id)
    .maybeSingle();
  const existingPaidUntil = school?.paid_until ? new Date(`${school.paid_until}T23:59:59.000Z`) : null;
  const periodStart = existingPaidUntil && existingPaidUntil.getTime() > Date.now()
    ? existingPaidUntil
    : new Date();
  const periodEnd = new Date(periodStart);
  periodEnd.setUTCMonth(periodEnd.getUTCMonth() + Number(intent.plan_months));
  const paidUntil = periodEnd.toISOString().slice(0, 10);

  const { data: ledger } = await admin
    .from("credit_ledger")
    .select("balance_after_usd")
    .eq("school_id", intent.school_id)
    .order("created_at", { ascending: false })
    .limit(1);
  const previousBalance = Number(ledger?.[0]?.balance_after_usd ?? 0);
  const balanceUsd = previousBalance + Number(intent.amount_usd);
  const remainingDays = (balanceUsd / 5) * 30;

  await admin.from("billing_subscriptions").upsert({
    school_id: intent.school_id,
    plan_months: intent.plan_months,
    status: "active",
    started_at: periodStart.toISOString(),
    current_period_start: periodStart.toISOString(),
    current_period_end: periodEnd.toISOString(),
    next_charge_at: periodEnd.toISOString(),
    discount_percent: PLAN_MONTH_DISCOUNTS[intent.plan_months as BillingPlanMonths],
    monthly_usd: 5,
    fx_snapshot: intent.fx_snapshot,
    metadata: intent.metadata,
  }, { onConflict: "school_id" });

  await admin.from("credit_ledger").insert({
    school_id: intent.school_id,
    entry_type: "top_up",
    amount_usd: intent.amount_usd,
    balance_after_usd: balanceUsd,
    remaining_days: remainingDays,
    billing_currency: intent.billing_currency,
    billing_amount: intent.billing_amount,
    fx_rate_locked: intent.fx_rate_locked,
    fx_snapshot: intent.fx_snapshot,
    reference_type: "payment_intent",
    reference_id: intent.id,
    metadata: { provider, provider_intent_id: params.providerIntentId, reference: params.reference },
  });
  await admin.from("schools").update({ paid_until: paidUntil, status: "active" }).eq("id", intent.school_id);
  await admin.from("payment_intents").update({
    status: "paid",
    provider_intent_id: params.providerIntentId ?? intent.provider_intent_id,
    paid_at: new Date().toISOString(),
  }).eq("id", intent.id);
  await admin.from("school_payments").insert({
    school_id: intent.school_id,
    payment_date: periodStart.toISOString().slice(0, 10),
    amount: intent.billing_amount,
    method: provider === "flutterwave" ? "Flutterwave MoMo" : "Stripe Card",
    reference: params.reference,
    period_covered: `${intent.plan_months} month plan`,
    billing_currency: intent.billing_currency,
    fx_rate_locked: intent.fx_rate_locked,
    amount_usd: intent.amount_usd,
    checkout_snapshot: intent.fx_snapshot,
    gateway: provider,
    intent_id: intent.id,
  });
  return { alreadyPaid: false, intent, paidUntil, balanceUsd };
}

export const getSchoolBillingReceipts = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { school_id: string }) => {
    if (!UUID.test(d.school_id)) throw new Error("Invalid school ID.");
    return d;
  })
  .handler(async ({ data, context }) => {
    const admin = await requireSchoolAccess(context as never, data.school_id);
    const { data: school } = await admin
      .from("schools")
      .select("name")
      .eq("id", data.school_id)
      .maybeSingle();
    const { data: payments, error } = await admin
      .from("school_payments")
      .select("id, payment_date, amount, billing_currency, fx_rate_locked, amount_usd, gateway, reference, checkout_snapshot, created_at")
      .eq("school_id", data.school_id)
      .order("payment_date", { ascending: false });
    if (error) throw new Error(error.message);
    return (payments ?? []).map((payment: any) => ({
      receiptId: payment.id,
      paidAt: payment.created_at ?? `${payment.payment_date}T00:00:00.000Z`,
      schoolName: school?.name ?? "School",
      currency: payment.billing_currency ?? "RWF",
      billingAmount: Number(payment.amount),
      usdAmount: Number(payment.amount_usd ?? 0),
      fxRate: Number(payment.fx_rate_locked ?? 1),
      fxSource: payment.checkout_snapshot?.fx_source ?? "snapshot",
      provider: payment.gateway ?? "Recorded",
      reference: payment.reference ?? payment.id,
    }));
  });
