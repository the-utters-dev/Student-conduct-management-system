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

export const getManualPaymentInstructions = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { school_id: string }) => {
    if (!UUID.test(d.school_id)) throw new Error("Invalid school ID.");
    return d;
  })
  .handler(async ({ data, context }) => {
    await requireSchoolAccess(context as never, data.school_id);
    return {
      instructions: process.env["BANK_TRANSFER_INSTRUCTIONS"]?.trim() ||
        "Contact your platform administrator for the school bank-transfer details. Include your school name and selected subscription term as the payment reference. Access will remain paused until the payment is verified and recorded.",
    };
  });

export const createBillingCheckout = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: {
    school_id: string;
    plan_months: BillingPlanMonths;
    provider: BillingProvider;
    payment_method: "flutterwave_mobile_money" | "flutterwave_card" | "stripe_card";
    redirect_url: string;
  }) => {
    if (!UUID.test(d.school_id)) throw new Error("Invalid school ID.");
    if (![1, 6, 12].includes(d.plan_months)) throw new Error("Invalid plan.");
    if (!["flutterwave", "stripe"].includes(d.provider)) throw new Error("Invalid payment provider.");
    if (!["flutterwave_mobile_money", "flutterwave_card", "stripe_card"].includes(d.payment_method)) {
      throw new Error("Invalid payment method.");
    }
    if ((d.provider === "stripe") !== (d.payment_method === "stripe_card")) {
      throw new Error("The selected payment method and provider do not match.");
    }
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
    const { data: existing, error: subscriptionError } = await admin
      .from("billing_subscriptions")
      .select("plan_months, started_at, current_period_start")
      .eq("school_id", data.school_id)
      .maybeSingle();
    if (subscriptionError) throw new Error(`Could not load the current subscription: ${subscriptionError.message}`);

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
        payment_method: data.payment_method,
      },
    });
    if (intentError) throw new Error(intentError.message);

    let checkoutUrl: string | null = null;
    let providerIntentId: string | null = null;
    if (data.provider === "flutterwave") {
      const secret = process.env["FLUTTERWAVE_SECRET_KEY"];
      if (!secret) {
        await admin.from("payment_intents").update({ status: "failed" }).eq("provider", data.provider).eq("intent_key", intentKey);
        throw new Error("Flutterwave is not configured on the server.");
      }
      const redirectUrl = new URL(data.redirect_url, "http://localhost");
      const response = await fetch("https://api.flutterwave.com/v3/payments", {
        method: "POST",
        headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          tx_ref: intentKey,
          amount: billingAmount,
          currency,
          payment_options: data.payment_method === "flutterwave_mobile_money"
            ? "mobilemoneyrwanda"
            : "card",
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
      if (!secret) {
        await admin.from("payment_intents").update({ status: "failed" }).eq("provider", data.provider).eq("intent_key", intentKey);
        throw new Error("Stripe is not configured on the server.");
      }
      const successUrl = new URL(data.redirect_url, "http://localhost");
      successUrl.searchParams.set("checkout", "success");
      const cancelUrl = new URL(data.redirect_url, "http://localhost");
      cancelUrl.searchParams.set("checkout", "cancelled");
      const body = new URLSearchParams({
        mode: "payment",
        "payment_method_types[0]": "card",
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
    const { error: checkoutUpdateError } = await admin.from("payment_intents").update({
      checkout_url: checkoutUrl,
      provider_intent_id: providerIntentId,
      status: "processing",
    }).eq("provider", data.provider).eq("intent_key", intentKey);
    if (checkoutUpdateError) {
      throw new Error(`Checkout was created, but its payment intent could not be saved: ${checkoutUpdateError.message}`);
    }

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

  const { data: school, error: schoolError } = await admin
    .from("schools")
    .select("paid_until")
    .eq("id", intent.school_id)
    .maybeSingle();
  if (schoolError) throw new Error(`Could not load school billing status: ${schoolError.message}`);
  if (!school) throw new Error("The school for this payment no longer exists.");

  const metadata = { ...(intent.metadata ?? {}) } as Record<string, unknown>;
  let periodStart: Date;
  let periodEnd: Date;
  let paidUntil: string;
  if (typeof metadata["renewal_period_start"] === "string" &&
      typeof metadata["renewal_period_end"] === "string" &&
      typeof metadata["renewal_paid_until"] === "string") {
    periodStart = new Date(metadata["renewal_period_start"]);
    periodEnd = new Date(metadata["renewal_period_end"]);
    paidUntil = metadata["renewal_paid_until"];
  } else {
    const existingPaidUntil = school?.paid_until
      ? new Date(`${school.paid_until}T23:59:59.000Z`)
      : null;
    periodStart = existingPaidUntil && existingPaidUntil.getTime() > Date.now()
      ? existingPaidUntil
      : new Date();
    periodEnd = new Date(periodStart);
    periodEnd.setUTCMonth(periodEnd.getUTCMonth() + Number(intent.plan_months));
    paidUntil = periodEnd.toISOString().slice(0, 10);
    metadata["renewal_period_start"] = periodStart.toISOString();
    metadata["renewal_period_end"] = periodEnd.toISOString();
    metadata["renewal_paid_until"] = paidUntil;
    const { error: metadataError } = await admin
      .from("payment_intents")
      .update({ metadata })
      .eq("id", intent.id);
    if (metadataError) throw new Error(`Could not save the renewal period: ${metadataError.message}`);
  }

  const { data: existingLedger, error: existingLedgerError } = await admin
    .from("credit_ledger")
    .select("balance_after_usd")
    .eq("school_id", intent.school_id)
    .eq("reference_type", "payment_intent")
    .eq("reference_id", intent.id)
    .maybeSingle();
  if (existingLedgerError) throw new Error(`Could not verify the payment ledger: ${existingLedgerError.message}`);

  let balanceUsd: number;
  if (existingLedger) {
    balanceUsd = Number(existingLedger.balance_after_usd);
  } else {
    const { data: ledger, error: ledgerError } = await admin
    .from("credit_ledger")
    .select("balance_after_usd")
    .eq("school_id", intent.school_id)
    .order("created_at", { ascending: false })
    .limit(1);
    if (ledgerError) throw new Error(`Could not load the current credit balance: ${ledgerError.message}`);
    const previousBalance = Number(ledger?.[0]?.balance_after_usd ?? 0);
    balanceUsd = previousBalance + Number(intent.amount_usd);
    const remainingDays = (balanceUsd / 5) * 30;
    const { error: creditError } = await admin.from("credit_ledger").insert({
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
      metadata: {
        provider,
        provider_intent_id: params.providerIntentId ?? null,
        reference: params.reference,
      },
    });
    if (creditError) throw new Error(`Could not add payment credit: ${creditError.message}`);
  }

  const { error: subscriptionError } = await admin.from("billing_subscriptions").upsert({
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
    metadata,
  }, { onConflict: "school_id" });
  if (subscriptionError) throw new Error(`Could not renew the billing subscription: ${subscriptionError.message}`);

  const { data: existingPayment, error: paymentLookupError } = await admin
    .from("school_payments")
    .select("id")
    .eq("school_id", intent.school_id)
    .eq("intent_id", intent.id)
    .maybeSingle();
  if (paymentLookupError) throw new Error(`Could not verify the payment receipt: ${paymentLookupError.message}`);
  if (!existingPayment) {
    const selectedMethod = metadata["payment_method"];
    const method = selectedMethod === "flutterwave_card"
      ? "Flutterwave Card"
      : selectedMethod === "flutterwave_mobile_money" || provider === "flutterwave"
        ? "Flutterwave MoMo"
        : "Stripe Card";
    const { error: receiptError } = await admin.from("school_payments").insert({
      school_id: intent.school_id,
      payment_date: periodStart.toISOString().slice(0, 10),
      amount: intent.billing_amount,
      method,
      reference: params.reference,
      period_covered: `${intent.plan_months} month plan`,
      billing_currency: intent.billing_currency,
      fx_rate_locked: intent.fx_rate_locked,
      amount_usd: intent.amount_usd,
      checkout_snapshot: intent.fx_snapshot,
      gateway: provider,
      intent_id: intent.id,
    });
    if (receiptError) throw new Error(`Could not save the payment receipt: ${receiptError.message}`);
  }
  const { data: updatedSchool, error: schoolUpdateError } = await admin
    .from("schools")
    .update({ paid_until: paidUntil, status: "active" })
    .eq("id", intent.school_id)
    .select("id")
    .maybeSingle();
  if (schoolUpdateError) throw new Error(`Payment is confirmed, but school access could not be renewed: ${schoolUpdateError.message}`);
  if (!updatedSchool) throw new Error("Payment is confirmed, but no school access record was updated.");
  const { data: updatedIntent, error: intentUpdateError } = await admin
    .from("payment_intents")
    .update({
      status: "paid",
      provider_intent_id: params.providerIntentId ?? intent.provider_intent_id,
      paid_at: new Date().toISOString(),
    })
    .eq("id", intent.id)
    .select("id")
    .maybeSingle();
  if (intentUpdateError) throw new Error(`School access is renewed, but payment status could not be finalized: ${intentUpdateError.message}`);
  if (!updatedIntent) throw new Error("School access is renewed, but no payment intent was finalized.");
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
