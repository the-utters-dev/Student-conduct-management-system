import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  SUPPORTED_BILLING_CURRENCIES,
  convertUsdToBilling,
  resolveUsdRate,
  type BillingCurrency,
  type BillingMode,
} from "@/lib/fx";

const UUID = /^[0-9a-f-]{36}$/i;

async function requireAdmin(context: { supabase: unknown; userId: string }) {
  const { data } = await (context.supabase as any)
    .from("user_roles")
    .select("role")
    .eq("user_id", context.userId)
    .eq("role", "system_admin");
  if (!data?.length) throw new Error("Only System Administrators can manage FX overrides.");
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as any;
}

export const getSchoolBillingQuote = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { school_id: string }) => {
    if (!UUID.test(d.school_id)) throw new Error("Invalid school ID.");
    return d;
  })
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: caller } = await context.supabase
      .from("profiles")
      .select("school_id")
      .eq("id", context.userId)
      .maybeSingle();
    const { data: roleRows } = await context.supabase
      .from("user_roles")
      .select("role")
      .eq("user_id", context.userId);
    const isPlatform = roleRows?.some((r) => r.role === "system_admin");
    if (!isPlatform && caller?.school_id !== data.school_id) {
      throw new Error("You cannot view billing for another school.");
    }

    const { data: school, error } = await (supabaseAdmin as any)
      .from("schools")
      .select("billing_currency, fx_lock_rate, billing_mode, country")
      .eq("id", data.school_id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!school) throw new Error("School not found.");

    const currency = SUPPORTED_BILLING_CURRENCIES.includes(school.billing_currency)
      ? school.billing_currency as BillingCurrency
      : "RWF";
    const live = await resolveUsdRate(supabaseAdmin as any, currency);
    const rate = school.billing_mode === "fixed" && Number(school.fx_lock_rate) > 0
      ? Number(school.fx_lock_rate)
      : live.rate;
    const monthlyUsd = 5;
    return {
      currency,
      billingMode: school.billing_mode as BillingMode,
      fxLockRate: school.billing_mode === "fixed" ? rate : null,
      rate,
      rateSource: school.billing_mode === "fixed" ? "school_fixed_lock" : live.source,
      fetchedAt: live.fetchedAt,
      monthlyUsd,
      monthlyBillingAmount: convertUsdToBilling(monthlyUsd, currency, rate),
    };
  });

export const updateSchoolBilling = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { school_id: string; billing_currency: BillingCurrency; billing_mode: BillingMode }) => {
    if (!UUID.test(d.school_id)) throw new Error("Invalid school ID.");
    if (!SUPPORTED_BILLING_CURRENCIES.includes(d.billing_currency)) throw new Error("Unsupported billing currency.");
    if (!["live", "fixed"].includes(d.billing_mode)) throw new Error("Invalid billing mode.");
    return d;
  })
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: caller } = await context.supabase
      .from("profiles")
      .select("school_id")
      .eq("id", context.userId)
      .maybeSingle();
    const { data: roleRows } = await context.supabase
      .from("user_roles")
      .select("role")
      .eq("user_id", context.userId);
    const roles = (roleRows ?? []).map((r) => r.role as string);
    const isPlatform = roles.includes("system_admin");
    const isSchoolDirector = roles.includes("school_director") || roles.includes("school_leader");
    if (!isPlatform && (!isSchoolDirector || caller?.school_id !== data.school_id)) {
      throw new Error("Only the School Director or Platform Owner can change billing.");
    }

    const live = await resolveUsdRate(supabaseAdmin as any, data.billing_currency);
    const fxLockRate = data.billing_mode === "fixed" ? live.rate : null;
    const { error } = await (supabaseAdmin as any)
      .from("schools")
      .update({
        billing_currency: data.billing_currency,
        billing_mode: data.billing_mode,
        fx_lock_rate: fxLockRate,
      })
      .eq("id", data.school_id);
    if (error) throw new Error(error.message);
    return { ok: true, fxLockRate };
  });

export const setPlatformFxOverride = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { target_currency: BillingCurrency; rate: number }) => {
    if (!SUPPORTED_BILLING_CURRENCIES.includes(d.target_currency)) throw new Error("Unsupported currency.");
    if (!Number.isFinite(d.rate) || d.rate <= 0) throw new Error("FX rate must be greater than zero.");
    return d;
  })
  .handler(async ({ data, context }) => {
    const admin = await requireAdmin(context as never);
    if (data.target_currency === "USD") {
      throw new Error("USD is always locked at a 1:1 rate.");
    }
    const { error } = await (admin as any).from("fx_rates").upsert({
      base_currency: "USD",
      target_currency: data.target_currency,
      rate: data.rate,
      fetched_at: new Date().toISOString(),
      source: "platform_override",
      manual_override: true,
    }, { onConflict: "base_currency,target_currency" });
    if (error) throw new Error(error.message);
    return { ok: true };
  });
