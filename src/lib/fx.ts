import type { SupabaseClient } from "@supabase/supabase-js";

export const SUPPORTED_BILLING_CURRENCIES = ["USD", "RWF", "EUR", "KES", "UGX", "TZS"] as const;
export type BillingCurrency = (typeof SUPPORTED_BILLING_CURRENCIES)[number];
export type BillingMode = "live" | "fixed";

export const DEFAULT_BILLING_CURRENCY: Record<string, BillingCurrency> = {
  Rwanda: "RWF",
  rw: "RWF",
  RW: "RWF",
  Kenya: "KES",
  Uganda: "UGX",
  Tanzania: "TZS",
  "United States": "USD",
};

export const FALLBACK_USD_RATES: Record<BillingCurrency, number> = {
  USD: 1,
  RWF: 1450,
  EUR: 0.92,
  KES: 129,
  UGX: 3650,
  TZS: 2500,
};

export function defaultCurrencyForCountry(country: string | null | undefined): BillingCurrency {
  return DEFAULT_BILLING_CURRENCY[country ?? ""] ?? "RWF";
}

export function convertUsdToBilling(
  usdAmount: number,
  currency: BillingCurrency,
  rate: number,
) {
  const converted = usdAmount * rate;
  const amount = currency === "RWF" || currency === "KES" || currency === "UGX" || currency === "TZS"
    ? Math.round(converted)
    : Math.round(converted * 100) / 100;
  return amount;
}

const memoryCache = new Map<BillingCurrency, { rate: number; fetchedAt: number; source: string }>();
const TTL_MS = 6 * 60 * 60 * 1000;

export async function resolveUsdRate(
  admin: SupabaseClient,
  currency: BillingCurrency,
): Promise<{ rate: number; source: string; fetchedAt: string; manualOverride: boolean }> {
  if (currency === "USD") {
    return { rate: 1, source: "fixed", fetchedAt: new Date().toISOString(), manualOverride: false };
  }

  const { data: override } = await (admin.from("fx_rates") as any)
    .select("rate, fetched_at, source, manual_override")
    .eq("base_currency", "USD")
    .eq("target_currency", currency)
    .maybeSingle();

  if (override?.manual_override) {
    return {
      rate: Number(override.rate),
      source: String(override.source ?? "platform_override"),
      fetchedAt: String(override.fetched_at),
      manualOverride: true,
    };
  }

  const cached = memoryCache.get(currency);
  if (cached && Date.now() - cached.fetchedAt < TTL_MS) {
    return {
      rate: cached.rate,
      source: cached.source,
      fetchedAt: new Date(cached.fetchedAt).toISOString(),
      manualOverride: false,
    };
  }

  if (override && Date.now() - new Date(override.fetched_at).getTime() < TTL_MS) {
    const dbRate = Number(override.rate);
    if (Number.isFinite(dbRate) && dbRate > 0) {
      memoryCache.set(currency, { rate: dbRate, fetchedAt: new Date(override.fetched_at).getTime(), source: override.source });
      return {
        rate: dbRate,
        source: String(override.source ?? "cache"),
        fetchedAt: String(override.fetched_at),
        manualOverride: false,
      };
    }
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const response = await fetch(
      `https://api.frankfurter.app/latest?from=USD&to=${currency}`,
      { signal: controller.signal },
    );
    clearTimeout(timeout);
    if (!response.ok) throw new Error(`FX provider returned ${response.status}`);
    const payload = await response.json() as { rates?: Record<string, number> };
    const rate = payload.rates?.[currency];
    if (!Number.isFinite(rate) || !rate || rate <= 0) throw new Error("FX provider returned no usable rate");

    const fetchedAt = new Date();
    memoryCache.set(currency, { rate, fetchedAt: fetchedAt.getTime(), source: "frankfurter" });
    await (admin.from("fx_rates") as any).upsert({
      base_currency: "USD",
      target_currency: currency,
      rate,
      fetched_at: fetchedAt.toISOString(),
      source: "frankfurter",
      manual_override: false,
    }, { onConflict: "base_currency,target_currency" });

    return { rate, source: "frankfurter", fetchedAt: fetchedAt.toISOString(), manualOverride: false };
  } catch {
    if (override) {
      const staleRate = Number(override.rate);
      if (Number.isFinite(staleRate) && staleRate > 0) {
        return {
          rate: staleRate,
          source: "stale_cache",
          fetchedAt: String(override.fetched_at),
          manualOverride: false,
        };
      }
    }

    const fallback = FALLBACK_USD_RATES[currency];
    return {
      rate: fallback,
      source: "fallback",
      fetchedAt: new Date().toISOString(),
      manualOverride: false,
    };
  }
}
