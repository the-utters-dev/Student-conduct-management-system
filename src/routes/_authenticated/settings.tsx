import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useQueryClient, useMutation, useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { DashboardShell } from "@/components/DashboardShell";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { supabase } from "@/integrations/supabase/client";
import { db } from "@/lib/evidence";
import { useAuth, type AppRole, type PermissionKey } from "@/hooks/useAuth";
import { useSchoolSettings, DEFAULT_SETTINGS, type SchoolSettings } from "@/hooks/useSchoolSettings";
import { ACCENTS, useTheme, type AccentKey } from "@/hooks/useTheme";
import { fileToResizedDataUrl, convertToJpeg } from "@/lib/image";
import { removeWhiteBackground, fileToDataUrl } from "@/lib/image-transparency";
import { SignaturePad } from "@/components/SignaturePad";
import { uploadCertificateBranding, getCertificateBrandingUrl } from "@/lib/certificate.functions";
import { getSchoolBillingQuote, updateSchoolBilling } from "@/lib/fx.functions";
import { SUPPORTED_BILLING_CURRENCIES, convertUsdToBilling, type BillingCurrency, type BillingMode } from "@/lib/fx";
import {
  createBillingCheckout,
  getManualPaymentInstructions,
  getSchoolBillingReceipts,
  getSchoolBillingStatus,
} from "@/lib/billing.functions";
import { PLAN_MONTH_DISCOUNTS, csvReceipt, pdfReceipt, planUsdAmount } from "@/lib/billing";
import {
  listSchoolStaff,
  inviteSchoolStaff,
  createSchoolAccountWithoutEmail,
  updateStaffRole,
  setStaffActive,
  sendStaffPasswordReset,
  setStaffTemporaryPassword,
  SCHOOL_ROLES,
  type SchoolRole,
  type SchoolStaffMember,
} from "@/lib/school.functions";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export const Route = createFileRoute("/_authenticated/settings")({
  head: () => ({
    meta: [
      { title: "Settings — SCDMS" },
      { name: "description", content: "Profile, appearance and system preferences for SCDMS." },
      { property: "og:title", content: "Settings — SCDMS" },
      { property: "og:description", content: "Profile, appearance and system preferences for SCDMS." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  validateSearch: (search: Record<string, unknown>) => ({
    tab: typeof search["tab"] === "string" ? search["tab"] : undefined,
    ...(typeof search["checkout"] === "string" ? { checkout: search["checkout"] } : {}),
  }),
  component: SettingsPage,
});

const panel = "rounded-3xl border border-glass-line bg-glass p-6 shadow-panel backdrop-blur-2xl";
const inp = "w-full rounded-xl border border-input bg-background px-3 py-2 text-sm text-ink outline-none";
const btn = "rounded-xl bg-brand px-4 py-2 text-sm font-semibold text-on-brand shadow-brand-glow disabled:opacity-60";

function SettingsPage() {
  const { isSchoolDirector, can, isPlatformAdmin, schoolId } = useAuth();
  const search = Route.useSearch();
  const tab = search["tab"];
  const navigate = useNavigate();
  const validTabs = new Set([
    "profile",
    "appearance",
    "system",
    "calendar",
    "billing",
    "offences",
    "categories",
    "certificates",
    "staff",
  ]);
  const activeTab = typeof tab === "string" && validTabs.has(tab) ? tab : "profile";
  // The platform owner only gets school tabs while viewing a school (support view).
  const hasSchool = !isPlatformAdmin || Boolean(schoolId);
  const showSystem = hasSchool;
  const showCategories = hasSchool && (isSchoolDirector || can("manage_offences"));
  const showOffences = hasSchool && (isSchoolDirector || can("manage_offences"));
  const showCalendar = hasSchool && (isSchoolDirector || can("manage_terms"));
  return (
    <DashboardShell greeting="Settings" dateLine="Profile, appearance & system preferences">
      {!hasSchool && (
        <p className="mb-4 rounded-2xl border border-glass-line bg-glass px-4 py-3 text-sm text-soft">
          School settings appear here when you open a school in support view (Platform, then a school, then
          "Open school view").
        </p>
      )}
      <Tabs
        value={activeTab}
        onValueChange={(nextTab) => navigate({ to: "/settings", search: { tab: nextTab } })}
      >
        <div className="mb-4 max-w-full overflow-x-auto">
        <TabsList className="inline-flex w-max flex-nowrap">
          <TabsTrigger value="profile">Profile & Avatar</TabsTrigger>
          <TabsTrigger value="appearance">Appearance</TabsTrigger>
          {showSystem && <TabsTrigger value="system">System Preferences</TabsTrigger>}
          {showCalendar && <TabsTrigger value="calendar">Academic Calendar</TabsTrigger>}
          {isSchoolDirector && <TabsTrigger value="billing">Billing</TabsTrigger>}
          {showOffences && <TabsTrigger value="offences">Offences</TabsTrigger>}
          {showCategories && <TabsTrigger value="categories">Good Deed Categories</TabsTrigger>}
          {isSchoolDirector && <TabsTrigger value="certificates">Certificates</TabsTrigger>}
          {isSchoolDirector && <TabsTrigger value="staff">Staff & Roles</TabsTrigger>}
        </TabsList>
        </div>
        <TabsContent value="profile"><ProfileTab /></TabsContent>
        <TabsContent value="appearance"><AppearanceTab /></TabsContent>
        {showSystem && <TabsContent value="system"><SystemTab /></TabsContent>}
        {showCalendar && <TabsContent value="calendar"><CalendarTab /></TabsContent>}
        {isSchoolDirector && <TabsContent value="billing"><BillingTab /></TabsContent>}
        {showOffences && <TabsContent value="offences"><OffencesTab /></TabsContent>}
        {showCategories && <TabsContent value="categories"><CategoriesTab /></TabsContent>}
        {isSchoolDirector && <TabsContent value="certificates"><CertificatesTab /></TabsContent>}
        {isSchoolDirector && <TabsContent value="staff"><StaffTab /></TabsContent>}
      </Tabs>
    </DashboardShell>
  );
}

function useCanManageSchool() {
  const { isSchoolDirector, isPlatformAdmin, schoolId } = useAuth();
  return isSchoolDirector || (isPlatformAdmin && Boolean(schoolId));
}

async function saveSchool(patch: Partial<SchoolSettings>, schoolId: string | null) {
  if (!schoolId) {
    // Fallback: update by id=1 if schoolId not available (pre-migration)
    const { error } = await (supabase.from("school_settings" as never) as any).update(patch).eq("id", 1);
    if (error) throw error;
    return;
  }

  // Update by school_id (multi-tenant mode)
  const { error } = await (supabase.from("school_settings" as never) as any)
    .update(patch)
    .eq("school_id" as never, schoolId);
  if (error) throw error;
}

function ProfileTab() {
  const { profile, refresh, schoolId } = useAuth();
  const { data: school } = useSchoolSettings();
  const qc = useQueryClient();
  const canManage = useCanManageSchool();
  const [name, setName] = useState("");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setName(profile?.full_name ?? "");
    setTitle(profile?.job_title ?? "");
  }, [profile]);

  async function updateProfile(patch: Record<string, string | null>) {
    if (!profile) return;
    setBusy(true);
    const { error } = await supabase.from("profiles").update(patch as never).eq("id", profile.id);
    setBusy(false);
    if (error) {
      toast.error(error.message);
      return;
    }
    toast.success("Profile updated");
    await refresh();
  }

  async function onAvatar(file?: File) {
    if (!file) return;
    try { await updateProfile({ avatar_url: await fileToResizedDataUrl(file) }); }
    catch (e) { toast.error((e as Error).message); }
  }
  async function onLogo(file?: File) {
    if (!file || !schoolId) return;
    setBusy(true);
    try {
      // Convert to JPEG (max 512px for logos)
      const jpegBlob = await convertToJpeg(file, 512, 0.9);
      const logoPath = `${schoolId}/logo.jpg`;

      // Upload to public bucket
      const { error: uploadError } = await supabase.storage
        .from("school-logos")
        .upload(logoPath, jpegBlob, {
          contentType: "image/jpeg",
          upsert: true, // Replace existing logo
        });

      if (uploadError) throw new Error(uploadError.message);

      // Get public URL
      const { data } = supabase.storage.from("school-logos").getPublicUrl(logoPath);
      const publicUrl = data.publicUrl;

      // Save to school_settings
      await saveSchool({ logo_url: publicUrl }, schoolId);
      toast.success("School logo updated");
      void qc.invalidateQueries({ queryKey: ["school-settings", schoolId] });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function removeLogo() {
    if (!schoolId) return;
    setBusy(true);
    try {
      // Remove from storage
      await supabase.storage.from("school-logos").remove([`${schoolId}/logo.jpg`]);
      // Update settings
      await saveSchool({ logo_url: null }, schoolId);
      toast.success("Logo removed");
      void qc.invalidateQueries({ queryKey: ["school-settings", schoolId] });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <div className={panel}>
        <h3 className="font-display text-lg font-bold text-ink">Your profile</h3>
        <div className="mt-4 flex items-center gap-4">
          {profile?.avatar_url ? (
            <img src={profile.avatar_url} alt="Your avatar" className="h-20 w-20 rounded-2xl object-cover ring-1 ring-hairline" />
          ) : (
            <div className="grid h-20 w-20 place-items-center rounded-2xl bg-glass-bright text-2xl font-bold text-ink ring-1 ring-hairline">
              {(profile?.full_name || "?")[0]}
            </div>
          )}
          <div className="space-y-2">
            <label className={`${btn} inline-block cursor-pointer`}>
              Upload picture
              <input type="file" accept="image/*" className="hidden" onChange={(e) => onAvatar(e.target.files?.[0])} />
            </label>
            {profile?.avatar_url && (
              <button className="block text-xs text-danger" onClick={() => updateProfile({ avatar_url: null })}>Remove picture</button>
            )}
          </div>
        </div>
        <form
          className="mt-5 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) {
              toast.error("Full name is required.");
              return;
            }
            void updateProfile({ full_name: name.trim(), job_title: title.trim() || null });
          }}
        >
          <label className="block text-xs font-semibold text-soft">Full name<input className={`${inp} mt-1`} value={name} onChange={(e) => setName(e.target.value)} /></label>
          <label className="block text-xs font-semibold text-soft">Job title<input className={`${inp} mt-1`} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
          <p className="text-xs text-faint">Email: {profile?.email ?? "—"}</p>
          <button className={btn} disabled={busy}>Save profile</button>
        </form>
      </div>
      <div className={panel}>
        <h3 className="font-display text-lg font-bold text-ink">School logo</h3>
        <div className="mt-4 flex items-center gap-4">
          {school?.logo_url ? (
            <img src={school.logo_url} alt="School logo" className="h-20 w-20 rounded-2xl object-cover ring-1 ring-hairline" />
          ) : (
            <div className="grid h-20 w-20 place-items-center rounded-2xl bg-linear-to-br from-brand to-accent font-display text-2xl font-bold text-on-brand">S</div>
          )}
          {canManage ? (
            <div className="space-y-2">
              <label className={`${btn} inline-block cursor-pointer`}>
                Upload logo
                <input type="file" accept="image/*" className="hidden" onChange={(e) => onLogo(e.target.files?.[0])} disabled={busy} />
              </label>
              {school?.logo_url && (
                <button className="block text-xs text-danger" onClick={removeLogo} disabled={busy}>
                  Remove logo
                </button>
              )}
            </div>
          ) : (
            <p className="text-sm text-soft">Only the School Director can change the logo.</p>
          )}
        </div>
        <p className="mt-4 text-xs text-faint">The logo appears in the sidebar, reports, and certificates.</p>
      </div>
    </div>
  );
}

function AppearanceTab() {
  const { mode, setMode, accent, setAccent } = useTheme();
  return (
    <div className={panel}>
      <h3 className="font-display text-lg font-bold text-ink">Theme</h3>
      <div className="mt-4 flex gap-2">
        {(["light", "dark"] as const).map((m) => (
          <button
            key={m}
            onClick={() => setMode(m)}
            className={`rounded-xl px-4 py-2 text-sm font-semibold ring-1 ${mode === m ? "bg-brand text-on-brand ring-brand" : "text-body ring-hairline"}`}
          >
            {m === "light" ? "Light" : "Dark"}
          </button>
        ))}
      </div>
      <h3 className="mt-6 font-display text-lg font-bold text-ink">Accent colour</h3>
      <div className="mt-4 flex flex-wrap gap-3">
        {(Object.keys(ACCENTS) as AccentKey[]).map((k) => (
          <button
            key={k}
            onClick={() => setAccent(k)}
            className={`flex items-center gap-2 rounded-xl px-3 py-2 text-sm ring-1 ${accent === k ? "ring-2 ring-brand text-ink" : "ring-hairline text-body"}`}
          >
            <span className="h-5 w-5 rounded-full" style={{ background: `linear-gradient(135deg, ${ACCENTS[k].brand}, ${ACCENTS[k].accent})` }} />
            {ACCENTS[k].label}
          </button>
        ))}
      </div>
      <p className="mt-4 text-xs text-faint">Theme choices are saved on this device.</p>
    </div>
  );
}

function BillingTab() {
  const { schoolId } = useAuth();
  const search = Route.useSearch();
  const quoteFn = useServerFn(getSchoolBillingQuote);
  const updateFn = useServerFn(updateSchoolBilling);
  const statusFn = useServerFn(getSchoolBillingStatus);
  const checkoutFn = useServerFn(createBillingCheckout);
  const instructionsFn = useServerFn(getManualPaymentInstructions);
  const receiptsFn = useServerFn(getSchoolBillingReceipts);
  const qc = useQueryClient();
  const [currency, setCurrency] = useState<BillingCurrency>("RWF");
  const [mode, setMode] = useState<BillingMode>("live");
  const [busy, setBusy] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<
    "flutterwave_mobile_money" | "flutterwave_card" | "stripe_card" | "manual_bank"
  >("flutterwave_mobile_money");
  const [planMonths, setPlanMonths] = useState<1 | 6 | 12>(1);
  const [checkingOut, setCheckingOut] = useState(false);

  const quote = useQuery({
    queryKey: ["billing-quote", schoolId],
    queryFn: () => quoteFn({ data: { school_id: schoolId! } }),
    enabled: Boolean(schoolId),
  });
  const status = useQuery({
    queryKey: ["billing-status", schoolId],
    queryFn: () => statusFn({ data: { school_id: schoolId! } }),
    enabled: Boolean(schoolId),
    refetchInterval: (query) => query.state.data?.mode === "read_only" ? 10_000 : false,
    refetchOnWindowFocus: true,
  });
  const bankInstructions = useQuery({
    queryKey: ["manual-payment-instructions", schoolId],
    queryFn: () => instructionsFn({ data: { school_id: schoolId! } }),
    enabled: Boolean(schoolId && paymentMethod === "manual_bank"),
  });
  const receipts = useQuery({
    queryKey: ["billing-receipts", schoolId],
    queryFn: () => receiptsFn({ data: { school_id: schoolId! } }),
    enabled: Boolean(schoolId),
  });

  useEffect(() => {
    if (quote.data) {
      setCurrency(quote.data.currency);
      setMode(quote.data.billingMode);
    }
  }, [quote.data]);

  useEffect(() => {
    if (search.checkout === "success" || search.checkout === "returned") {
      toast.success(search.checkout === "success"
        ? "Payment completed; confirming your renewed access."
        : "Returned from checkout; checking payment confirmation.");
      void Promise.all([
        qc.invalidateQueries({ queryKey: ["billing-status", schoolId] }),
        qc.invalidateQueries({ queryKey: ["billing-receipts", schoolId] }),
      ]);
    } else if (search.checkout === "cancelled") {
      toast.info("Checkout was cancelled. You can choose a payment method and try again.");
    }
  }, [search.checkout, qc, schoolId]);

  async function saveBilling(e: React.FormEvent) {
    e.preventDefault();
    if (!schoolId) return;
    setBusy(true);
    try {
      await updateFn({ data: { school_id: schoolId, billing_currency: currency, billing_mode: mode } });
      toast.success("Billing currency saved");
      await qc.invalidateQueries({ queryKey: ["billing-quote", schoolId] });
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function startCheckout(planMonths: 1 | 6 | 12) {
    if (!schoolId || paymentMethod === "manual_bank") return;
    setCheckingOut(true);
    try {
      const redirectUrl = `${window.location.origin}/settings?tab=billing&checkout=returned`;
      const provider = paymentMethod === "stripe_card" ? "stripe" : "flutterwave";
      const result = await checkoutFn({
        data: {
          school_id: schoolId,
          plan_months: planMonths,
          provider,
          payment_method: paymentMethod,
          redirect_url: redirectUrl,
        },
      });
      if (result.checkoutUrl) window.location.assign(result.checkoutUrl);
    } catch (error) {
      toast.error((error as Error).message);
    } finally {
      setCheckingOut(false);
    }
  }

  function downloadText(name: string, content: string, type: string) {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-6">
      {status.data && status.data.mode !== "active" && (
        <div className={`rounded-2xl border p-4 ${status.data.mode === "read_only" ? "border-danger/30 bg-danger/10" : "border-warn/30 bg-warn/10"}`}>
          <p className="font-semibold text-ink">
            {status.data.mode === "read_only"
              ? "Read-only billing mode"
              : status.data.mode === "grace"
                ? "Payment grace period"
                : "Subscription renewal warning"}
          </p>
          <p className="mt-1 text-sm text-soft">
            {status.data.mode === "read_only"
              ? "Make a payment to restore editing access."
              : status.data.mode === "grace"
                ? "Your grace period is active. Renew now to avoid read-only mode."
                : "Renew within 7 days to keep uninterrupted access."}
          </p>
        </div>
      )}
      <div className="grid gap-6 lg:grid-cols-2">
      <form onSubmit={saveBilling} className={`${panel} space-y-4`}>
        <h3 className="font-display text-lg font-bold text-ink">Billing currency</h3>
        <label className="block text-xs font-semibold text-soft">
          Currency
          <select className={`${inp} mt-1`} value={currency} onChange={(e) => setCurrency(e.target.value as BillingCurrency)}>
            {SUPPORTED_BILLING_CURRENCIES.map((item) => (
              <option key={item} value={item}>{item}</option>
            ))}
          </select>
        </label>
        <label className="block text-xs font-semibold text-soft">
          Exchange-rate mode
          <select className={`${inp} mt-1`} value={mode} onChange={(e) => setMode(e.target.value as BillingMode)}>
            <option value="live">Live, updated from the latest USD rate</option>
            <option value="fixed">Fixed at the rate saved now</option>
          </select>
        </label>
        <button className={btn} disabled={busy || !schoolId}>
          {busy ? "Saving..." : "Save billing settings"}
        </button>
      </form>

      <div className={panel}>
        <h3 className="font-display text-lg font-bold text-ink">Monthly subscription</h3>
        {quote.isLoading ? (
          <p className="mt-3 text-sm text-soft">Loading exchange rate...</p>
        ) : quote.error ? (
          <p className="mt-3 text-sm text-danger">{(quote.error as Error).message}</p>
        ) : quote.data ? (
          <div className="mt-4 space-y-3 text-sm">
            <p className="text-2xl font-bold text-ink">
              {quote.data.monthlyBillingAmount.toLocaleString()} {quote.data.currency}
            </p>
            <p className="text-soft">USD $5.00 per month</p>
            <p className="text-xs text-faint">
              1 USD = {quote.data.rate.toLocaleString()} {quote.data.currency}
            </p>
            <p className="text-xs text-faint">Source: {quote.data.rateSource}</p>
          </div>
        ) : null}
      </div>
      </div>

      <div className={panel}>
        <div>
          <h3 className="font-display text-lg font-bold text-ink">Renew or extend your subscription</h3>
          <p className="mt-1 text-sm text-soft">Select a payment method and term. Your final amount is shown in the school billing currency using the current saved FX rate.</p>
        </div>
        <fieldset className="mt-4">
          <legend className="mb-2 text-xs font-semibold text-soft">Payment method</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {([
              ["flutterwave_mobile_money", "Flutterwave · Mobile Money"],
              ["flutterwave_card", "Flutterwave · Card"],
              ["stripe_card", "Stripe · Card"],
              ["manual_bank", "Manual · Bank transfer"],
            ] as const).map(([value, label]) => (
              <label key={value} className={`flex cursor-pointer items-center gap-3 rounded-xl border p-3 text-sm font-semibold ${paymentMethod === value ? "border-brand bg-brand/10 text-ink" : "border-hairline bg-glass-bright text-soft"}`}>
                <input
                  type="radio"
                  name="billing-payment-method"
                  value={value}
                  checked={paymentMethod === value}
                  onChange={() => setPaymentMethod(value)}
                />
                {label}
              </label>
            ))}
          </div>
        </fieldset>

        <label className="mt-4 block max-w-sm text-xs font-semibold text-soft">
          Subscription term
          <select className={`${inp} mt-1`} value={planMonths} onChange={(event) => setPlanMonths(Number(event.target.value) as 1 | 6 | 12)}>
            <option value={1}>1 month · no discount</option>
            <option value={6}>6 months · 5% discount</option>
            <option value={12}>12 months · 10% discount</option>
          </select>
        </label>

        {(() => {
          const discount = PLAN_MONTH_DISCOUNTS[planMonths];
          const amountUsd = planUsdAmount(planMonths, discount);
          const localAmount = quote.data
            ? convertUsdToBilling(amountUsd, quote.data.currency, quote.data.rate)
            : null;
          return (
            <div className="mt-4 rounded-2xl border border-hairline bg-glass-bright p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-faint">Selected term price</p>
              <p className="mt-1 text-2xl font-bold text-ink">${amountUsd.toFixed(2)} USD</p>
              {quote.isLoading ? (
                <p className="mt-1 text-sm text-soft">Loading exchange rate…</p>
              ) : quote.error ? (
                <p role="alert" className="mt-1 text-sm text-danger">{(quote.error as Error).message}</p>
              ) : quote.data && localAmount !== null ? (
                <>
                  <p className="mt-1 text-lg font-semibold text-ink">{localAmount.toLocaleString()} {quote.data.currency}</p>
                  <p className="mt-1 text-xs text-soft">1 USD = {quote.data.rate.toLocaleString()} {quote.data.currency} · {quote.data.rateSource}</p>
                  <p className="mt-1 text-xs text-faint">
                    FX rate captured with checkout. {discount > 0 ? `${discount}% term discount applied. ` : ""}
                    Any eligible active-plan upgrade proration is calculated in secure checkout.
                  </p>
                </>
              ) : <p className="mt-1 text-sm text-soft">The current FX quote is not available.</p>}
            </div>
          );
        })()}

        {paymentMethod === "manual_bank" ? (
          <div className="mt-4 rounded-2xl border border-warn/30 bg-warn/10 p-4">
            <h4 className="font-semibold text-ink">Manual / bank transfer instructions</h4>
            {bankInstructions.isLoading ? (
              <p className="mt-2 text-sm text-soft">Loading payment instructions...</p>
            ) : bankInstructions.error ? (
              <p role="alert" className="mt-2 text-sm text-danger">{(bankInstructions.error as Error).message}</p>
            ) : (
              <p className="mt-2 whitespace-pre-line text-sm text-ink">{bankInstructions.data?.instructions}</p>
            )}
            <p className="mt-2 text-xs text-soft">School access remains paused until the transfer is verified and recorded by the platform administrator.</p>
            <button
              type="button"
              className="mt-3 rounded-xl px-4 py-2 text-sm font-semibold text-ink ring-1 ring-hairline"
              onClick={() => void navigator.clipboard.writeText(bankInstructions.data?.instructions ?? "")
                .then(() => toast.success("Transfer instructions copied"))
                .catch(() => toast.error("Clipboard access is unavailable."))}
              disabled={!bankInstructions.data?.instructions}
            >
              Copy bank instructions
            </button>
          </div>
        ) : (
          <button
            type="button"
            className={`${btn} mt-4 w-full sm:w-auto`}
            disabled={checkingOut || !schoolId || !quote.data}
            onClick={() => startCheckout(planMonths)}
          >
            {checkingOut
              ? "Opening secure checkout..."
              : "Continue to secure checkout"}
          </button>
        )}

        <div className="mt-3">
          <p className="text-xs text-faint">Payments are confirmed by the provider webhook. This page checks your subscription status automatically after returning from checkout.</p>
        </div>
      </div>

      {status.data && (
        <div className={panel}>
          <h3 className="font-display text-lg font-bold text-ink">Prepaid credit countdown</h3>
          <p className="mt-2 text-2xl font-bold text-ink">{status.data.remainingDays.toFixed(0)} days</p>
          <p className="text-sm text-soft">${status.data.balanceUsd.toFixed(2)} USD credit remaining</p>
        </div>
      )}

      <div className={panel}>
        <h3 className="font-display text-lg font-bold text-ink">Payment receipts</h3>
        {receipts.data?.length ? (
          <div className="mt-4 space-y-3">
            {receipts.data.map((receipt: {
              receiptId: string;
              paidAt: string;
              schoolName: string;
              currency: string;
              billingAmount: number;
              usdAmount: number;
              fxRate: number;
              fxSource: string;
              provider: string;
              reference: string;
            }) => (
              <div key={receipt.receiptId} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-glass-bright p-3">
                <div>
                  <p className="text-sm font-semibold text-ink">{receipt.receiptId.slice(0, 8)}</p>
                  <p className="text-xs text-soft">{receipt.billingAmount.toLocaleString()} {receipt.currency} - {receipt.provider}</p>
                </div>
                <div className="flex gap-2">
                  <button type="button" className="rounded-xl px-3 py-2 text-xs font-semibold text-soft ring-1 ring-hairline" onClick={() => downloadText(`receipt-${receipt.receiptId}.csv`, csvReceipt(receipt), "text/csv")}>CSV</button>
                  <button type="button" className="rounded-xl px-3 py-2 text-xs font-semibold text-soft ring-1 ring-hairline" onClick={() => downloadText(`receipt-${receipt.receiptId}.pdf`, pdfReceipt(receipt), "application/pdf")}>PDF</button>
                </div>
              </div>
            ))}
          </div>
        ) : <p className="mt-3 text-sm text-soft">No receipts yet.</p>}
      </div>
    </div>
  );
}

function SystemTab() {
  const { data } = useSchoolSettings();
  const { schoolId } = useAuth();
  const qc = useQueryClient();
  const canManage = useCanManageSchool();
  const [f, setF] = useState<SchoolSettings>(DEFAULT_SETTINGS);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (data) setF(data); }, [data]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!/^\d{4}\/\d{4}$/.test(f.academic_year)) return setErr("Academic year must look like 2026/2027.");
    const [a, b] = f.academic_year.split("/").map(Number);
    if (b !== a! + 1) return setErr("The second year must follow the first (e.g. 2026/2027).");
    if (!f.school_name.trim()) return setErr("School name is required.");
    const maxMarks = f.max_conduct_marks ?? 40;
    if (maxMarks < 10 || maxMarks > 200) return setErr("Maximum conduct marks must be between 10 and 200.");
    if (f.critical_threshold < 0 || f.critical_threshold > maxMarks) return setErr(`Critical threshold must be between 0 and ${maxMarks}.`);
    if (f.warning_threshold <= f.critical_threshold || f.warning_threshold > maxMarks)
      return setErr(`Warning threshold must be above the critical threshold and at most ${maxMarks}.`);
    const photoLinkDays = f.photo_link_days ?? 7;
    if (photoLinkDays < 1 || photoLinkDays > 30) return setErr("Parent photo links must expire in 1 to 30 days.");
    setErr(null);
    setBusy(true);
    try {
      await saveSchool({
        school_name: f.school_name.trim(),
        academic_year: f.academic_year,
        max_conduct_marks: maxMarks,
        critical_threshold: f.critical_threshold,
        warning_threshold: f.warning_threshold,
        notify_on_threshold: f.notify_on_threshold,
        good_deed_reward_type: f.good_deed_reward_type ?? "recognition",
        photos_enabled: f.photos_enabled ?? true,
        photo_link_days: photoLinkDays,
      }, schoolId);
      toast.success("System preferences saved");
      void qc.invalidateQueries({ queryKey: ["school-settings", schoolId] });
    } catch (e) { toast.error((e as Error).message); }
    setBusy(false);
  }

  return (
    <form onSubmit={submit} className={`${panel} max-w-xl space-y-4`}>
      {!canManage && <p className="text-sm text-soft">View only — Only the School Director can change these.</p>}
      <fieldset disabled={!canManage} className="space-y-4">
        <label className="block text-xs font-semibold text-soft">School name<input className={`${inp} mt-1`} value={f.school_name} onChange={(e) => setF({ ...f, school_name: e.target.value })} /></label>
        <label className="block text-xs font-semibold text-soft">Academic year<input className={`${inp} mt-1`} placeholder="2026/2027" value={f.academic_year} onChange={(e) => setF({ ...f, academic_year: e.target.value })} /></label>
        <label className="block text-xs font-semibold text-soft">
          Maximum conduct marks per term
          <input
            type="number"
            className={`${inp} mt-1`}
            value={f.max_conduct_marks ?? 40}
            onChange={(e) => setF({ ...f, max_conduct_marks: Number(e.target.value) })}
            min={10}
            max={200}
          />
          <p className="mt-1 text-xs text-faint">Students start each term with this balance (10–200, default 40).</p>
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="block text-xs font-semibold text-soft">Critical alert at or below<input type="number" className={`${inp} mt-1`} value={f.critical_threshold} onChange={(e) => setF({ ...f, critical_threshold: Number(e.target.value) })} /></label>
          <label className="block text-xs font-semibold text-soft">Warning at or below<input type="number" className={`${inp} mt-1`} value={f.warning_threshold} onChange={(e) => setF({ ...f, warning_threshold: Number(e.target.value) })} /></label>
        </div>
        <label className="flex items-center gap-2 text-sm text-body">
          <input type="checkbox" checked={f.notify_on_threshold} onChange={(e) => setF({ ...f, notify_on_threshold: e.target.checked })} />
          Notify when a student's balance crosses a threshold
        </label>
        <label className="flex items-center gap-2 text-sm text-body">
          <input type="checkbox" checked={f.photos_enabled ?? true} onChange={(e) => setF({ ...f, photos_enabled: e.target.checked })} />
          Allow photos
        </label>
        <label className="block text-xs font-semibold text-soft">
          Parent photo links expire after
          <input
            type="number"
            min={1}
            max={30}
            className={`${inp} mt-1`}
            value={f.photo_link_days ?? 7}
            onChange={(e) => setF({ ...f, photo_link_days: Number(e.target.value) })}
          />
          <p className="mt-1 text-xs text-faint">Number of days (1–30). Default: 7 days.</p>
        </label>
        <label className="block text-xs font-semibold text-soft">
          Good deed reward system
          <select
            className={`${inp} mt-1`}
            value={f.good_deed_reward_type ?? "recognition"}
            onChange={(e) => setF({ ...f, good_deed_reward_type: e.target.value as "recognition" | "merit_points" })}
          >
            <option value="recognition">Recognition only</option>
            <option value="merit_points">Recognition + merit points</option>
          </select>
          <p className="mt-1 text-xs text-faint">
            {f.good_deed_reward_type === "merit_points"
              ? "Students earn merit points for good deeds. Conduct marks are never affected."
              : "Good deeds are recorded for recognition only. No marks or points are given."}
          </p>
        </label>
        {err && <p className="text-sm text-danger">{err}</p>}
        <button className={btn} disabled={busy}>Save preferences</button>
      </fieldset>
    </form>
  );
}

interface AcademicYear {
  id: string;
  school_id: string;
  name: string;
  start_date: string;
  end_date: string;
  is_current: boolean;
}

interface AcademicTerm {
  id: string;
  academic_year_id: string;
  school_id: string;
  name: string;
  start_date: string;
  end_date: string;
  starting_marks: number;
  is_active: boolean;
}

function CalendarTab() {
  const { schoolId } = useAuth();
  const { data: settings } = useSchoolSettings();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [editingYear, setEditingYear] = useState<string | null>(null);
  const [editingTerm, setEditingTerm] = useState<string | null>(null);
  const [newYear, setNewYear] = useState({ name: "", start_date: "", end_date: "" });
  const [newTerm, setNewTerm] = useState({ academic_year_id: "", name: "", start_date: "", end_date: "", starting_marks: settings?.max_conduct_marks ?? 40 });

  // Fetch academic years
  const { data: years, isLoading: yearsLoading } = useQuery({
    queryKey: ["academic-years", schoolId],
    queryFn: async () => {
      const { data, error } = await (supabase.from("academic_years" as never) as any)
        .select("*")
        .eq("school_id", schoolId)
        .order("start_date", { ascending: false });
      if (error) throw error;
      return data as AcademicYear[];
    },
    enabled: !!schoolId,
  });

  // Fetch academic terms
  const { data: terms, isLoading: termsLoading } = useQuery({
    queryKey: ["academic-terms", schoolId],
    queryFn: async () => {
      const { data, error } = await (supabase.from("academic_terms" as never) as any)
        .select("*")
        .eq("school_id", schoolId)
        .order("start_date", { ascending: false });
      if (error) throw error;
      return data as AcademicTerm[];
    },
    enabled: !!schoolId,
  });

  const activeTerm = terms?.find(t => t.is_active);
  const today = new Date().toISOString().split("T")[0] as string;
  const showBanner = activeTerm && (today < activeTerm.start_date || today > activeTerm.end_date);

  async function createYear() {
    if (!newYear.name.trim() || !newYear.start_date || !newYear.end_date) {
      toast.error("All fields are required");
      return;
    }
    if (newYear.end_date <= newYear.start_date) {
      toast.error("End date must be after start date");
      return;
    }
    setBusy(true);
    try {
      const { error } = await (supabase.from("academic_years" as never) as any).insert({
        school_id: schoolId,
        name: newYear.name.trim(),
        start_date: newYear.start_date,
        end_date: newYear.end_date,
        is_current: false,
      });
      if (error) throw error;
      toast.success("Academic year created");
      setNewYear({ name: "", start_date: "", end_date: "" });
      void qc.invalidateQueries({ queryKey: ["academic-years", schoolId] });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function createTerm() {
    if (!newTerm.academic_year_id || !newTerm.name.trim() || !newTerm.start_date || !newTerm.end_date) {
      toast.error("All fields are required");
      return;
    }
    if (newTerm.end_date <= newTerm.start_date) {
      toast.error("End date must be after start date");
      return;
    }
    setBusy(true);
    try {
      const { error } = await (supabase.from("academic_terms" as never) as any).insert({
        school_id: schoolId,
        academic_year_id: newTerm.academic_year_id,
        name: newTerm.name.trim(),
        start_date: newTerm.start_date,
        end_date: newTerm.end_date,
        starting_marks: newTerm.starting_marks,
        is_active: false,
      });
      if (error) throw error;
      toast.success("Term created");
      setNewTerm({ academic_year_id: "", name: "", start_date: "", end_date: "", starting_marks: settings?.max_conduct_marks ?? 40 });
      void qc.invalidateQueries({ queryKey: ["academic-terms", schoolId] });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function activateTerm(termId: string) {
    setBusy(true);
    try {
      // First deactivate all terms
      await (supabase.from("academic_terms" as never) as any)
        .update({ is_active: false })
        .eq("school_id", schoolId);

      // Then activate the selected term
      const { error } = await (supabase.from("academic_terms" as never) as any)
        .update({ is_active: true })
        .eq("id", termId);

      if (error) throw error;
      toast.success("Term activated");
      void qc.invalidateQueries({ queryKey: ["academic-terms", schoolId] });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Banner for term outside dates */}
      {showBanner && (
        <div className="rounded-3xl border border-warn bg-warn/10 p-4">
          <p className="text-sm font-semibold text-warn">
            {activeTerm.name} ended on {new Date(activeTerm.end_date).toLocaleDateString("en-GB")}.
            {" "}Activate the next term below.
          </p>
        </div>
      )}

      {/* Academic Years */}
      <div className={panel}>
        <h3 className="font-display text-lg font-bold text-ink">Academic Years</h3>
        {yearsLoading ? (
          <p className="mt-4 text-sm text-soft">Loading academic years...</p>
        ) : !years || years.length === 0 ? (
          <p className="mt-4 text-sm text-soft">No academic years yet. Create one below.</p>
        ) : (
          <div className="mt-4 space-y-2">
            {years.map((year) => (
              <div
                key={year.id}
                className="flex flex-col gap-3 rounded-xl border border-glass-line bg-glass-bright p-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex-1">
                  <p className="font-semibold text-ink">{year.name}</p>
                  <p className="text-xs text-soft">
                    {new Date(year.start_date).toLocaleDateString("en-GB")} – {new Date(year.end_date).toLocaleDateString("en-GB")}
                  </p>
                </div>
                {year.is_current && (
                  <span className="rounded-lg bg-ok/15 px-2 py-1 text-xs font-semibold text-ok">Current</span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Create Academic Year */}
      <div className={panel}>
        <h3 className="font-display text-lg font-bold text-ink">Add Academic Year</h3>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void createYear();
          }}
          className="mt-4 space-y-3"
        >
          <label className="block text-xs font-semibold text-soft">
            Year name (e.g., 2026/2027)
            <input
              type="text"
              className={`${inp} mt-1`}
              value={newYear.name}
              onChange={(e) => setNewYear({ ...newYear, name: e.target.value })}
              placeholder="2026/2027"
            />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block text-xs font-semibold text-soft">
              Start date
              <input
                type="date"
                className={`${inp} mt-1`}
                value={newYear.start_date}
                onChange={(e) => setNewYear({ ...newYear, start_date: e.target.value })}
              />
            </label>
            <label className="block text-xs font-semibold text-soft">
              End date
              <input
                type="date"
                className={`${inp} mt-1`}
                value={newYear.end_date}
                onChange={(e) => setNewYear({ ...newYear, end_date: e.target.value })}
              />
            </label>
          </div>
          <button className={btn} disabled={busy}>
            Create academic year
          </button>
        </form>
      </div>

      {/* Academic Terms */}
      <div className={panel}>
        <h3 className="font-display text-lg font-bold text-ink">Terms</h3>
        {termsLoading ? (
          <p className="mt-4 text-sm text-soft">Loading terms...</p>
        ) : !terms || terms.length === 0 ? (
          <p className="mt-4 text-sm text-soft">No terms yet. Create one below.</p>
        ) : (
          <div className="mt-4 space-y-2">
            {terms.map((term) => {
              const year = years?.find(y => y.id === term.academic_year_id);
              return (
                <div
                  key={term.id}
                  className="flex flex-col gap-3 rounded-xl border border-glass-line bg-glass-bright p-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex-1">
                    <p className="font-semibold text-ink">{term.name} {year && `(${year.name})`}</p>
                    <p className="text-xs text-soft">
                      {new Date(term.start_date).toLocaleDateString("en-GB")} – {new Date(term.end_date).toLocaleDateString("en-GB")}
                      {" "}· Starting marks: {term.starting_marks}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {term.is_active ? (
                      <span className="rounded-lg bg-ok/15 px-2 py-1 text-xs font-semibold text-ok">Active</span>
                    ) : (
                      <button
                        onClick={() => activateTerm(term.id)}
                        className="rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-on-brand"
                        disabled={busy}
                      >
                        Activate
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Create Term */}
      <div className={panel}>
        <h3 className="font-display text-lg font-bold text-ink">Add Term</h3>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void createTerm();
          }}
          className="mt-4 space-y-3"
        >
          <label className="block text-xs font-semibold text-soft">
            Academic year
            <select
              className={`${inp} mt-1`}
              value={newTerm.academic_year_id}
              onChange={(e) => setNewTerm({ ...newTerm, academic_year_id: e.target.value })}
            >
              <option value="">Select academic year</option>
              {years?.map((year) => (
                <option key={year.id} value={year.id}>
                  {year.name}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-xs font-semibold text-soft">
            Term name (e.g., Term 1)
            <input
              type="text"
              className={`${inp} mt-1`}
              value={newTerm.name}
              onChange={(e) => setNewTerm({ ...newTerm, name: e.target.value })}
              placeholder="Term 1"
            />
          </label>
          <div className="grid grid-cols-2 gap-3">
            <label className="block text-xs font-semibold text-soft">
              Start date
              <input
                type="date"
                className={`${inp} mt-1`}
                value={newTerm.start_date}
                onChange={(e) => setNewTerm({ ...newTerm, start_date: e.target.value })}
              />
            </label>
            <label className="block text-xs font-semibold text-soft">
              End date
              <input
                type="date"
                className={`${inp} mt-1`}
                value={newTerm.end_date}
                onChange={(e) => setNewTerm({ ...newTerm, end_date: e.target.value })}
              />
            </label>
          </div>
          <label className="block text-xs font-semibold text-soft">
            Starting marks
            <input
              type="number"
              className={`${inp} mt-1`}
              value={newTerm.starting_marks}
              onChange={(e) => setNewTerm({ ...newTerm, starting_marks: Number(e.target.value) })}
              min={10}
              max={200}
            />
            <p className="mt-1 text-xs text-faint">Students will start this term with this balance (default: {settings?.max_conduct_marks ?? 40}).</p>
          </label>
          <button className={btn} disabled={busy}>
            Create term
          </button>
        </form>
      </div>
    </div>
  );
}

interface GoodDeedCategory {
  id: string;
  name: string;
  default_merit_points: number;
  is_active: boolean;
}

interface OffenceCategory {
  id: string;
  school_id: string;
  name: string;
  is_active: boolean;
  sort_order: number;
}

interface Offence {
  id: string;
  school_id: string;
  code: string;
  title: string;
  category: string | null;
  category_id: string | null;
  severity: string;
  marks_deducted: number;
  description: string | null;
  is_active: boolean;
}

function OffencesTab() {
  const { schoolId } = useAuth();
  const qc = useQueryClient();
  const [view, setView] = useState<"categories" | "offences">("categories");

  // Categories state
  const [newCategoryName, setNewCategoryName] = useState("");
  const [editingCategoryId, setEditingCategoryId] = useState<string | null>(null);
  const [editCategoryName, setEditCategoryName] = useState("");

  // Offences state
  const [newOffence, setNewOffence] = useState({
    code: "",
    title: "",
    category_id: "",
    severity: "minor",
    marks: 2,
    description: "",
  });
  const [editingOffenceId, setEditingOffenceId] = useState<string | null>(null);
  const [editOffence, setEditOffence] = useState({
    code: "",
    title: "",
    category_id: "",
    severity: "minor",
    marks: 2,
    description: "",
  });
  const [offencesInUse, setOffencesInUse] = useState<Set<string>>(new Set());
  const [categoriesInUse, setCategoriesInUse] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  // Fetch categories
  const { data: categories } = useQuery({
    queryKey: ["offence-categories", schoolId],
    queryFn: async () => {
      const { data, error } = await (supabase.from("offence_categories" as never) as any)
        .select("*")
        .eq("school_id", schoolId)
        .order("sort_order");
      if (error) throw error;
      return data as OffenceCategory[];
    },
    enabled: !!schoolId,
  });

  // Fetch offences
  const { data: offences } = useQuery({
    queryKey: ["offences-catalog", schoolId],
    queryFn: async () => {
      const { data, error } = await (supabase.from("offenses_catalog" as never) as any)
        .select("*")
        .eq("school_id", schoolId)
        .order("category", { ascending: true })
        .order("code", { ascending: true });
      if (error) throw error;
      return data as Offence[];
    },
    enabled: !!schoolId,
  });

  // Check which offences and categories are in use
  useEffect(() => {
    async function checkUsage() {
      if (!offences || !categories) return;

      const offencesInUseSet = new Set<string>();
      const categoriesInUseSet = new Set<string>();

      // Check each offence
      for (const offence of offences) {
        const { data } = await db.rpc("is_offence_in_use", { _offence_id: offence.id });
        if (data) {
          offencesInUseSet.add(offence.id);
        }
      }

      // Check each category
      for (const category of categories) {
        const { data } = await db.rpc("is_category_in_use", { _category_id: category.id });
        if (data) {
          categoriesInUseSet.add(category.id);
        }
      }

      setOffencesInUse(offencesInUseSet);
      setCategoriesInUse(categoriesInUseSet);
    }

    void checkUsage();
  }, [offences, categories]);

  // Category management functions
  async function addCategory() {
    if (!newCategoryName.trim()) {
      toast.error("Category name is required");
      return;
    }
    setBusy(true);
    try {
      const { error } = await (supabase.from("offence_categories" as never) as any).insert({
        school_id: schoolId,
        name: newCategoryName.trim(),
        is_active: true,
        sort_order: (categories?.length || 0) + 1,
      });
      if (error) throw error;
      toast.success("Category added");
      setNewCategoryName("");
      void qc.invalidateQueries({ queryKey: ["offence-categories", schoolId] });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function updateCategory(id: string, name: string) {
    if (!name.trim()) {
      toast.error("Category name cannot be empty");
      return;
    }
    setBusy(true);
    try {
      const { error } = await (supabase.from("offence_categories" as never) as any)
        .update({ name: name.trim() })
        .eq("id", id);
      if (error) throw error;
      toast.success("Category renamed");
      setEditingCategoryId(null);
      void qc.invalidateQueries({ queryKey: ["offence-categories", schoolId] });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function toggleCategoryActive(id: string, isActive: boolean) {
    setBusy(true);
    try {
      const { error } = await (supabase.from("offence_categories" as never) as any)
        .update({ is_active: isActive })
        .eq("id", id);
      if (error) throw error;
      toast.success(isActive ? "Category activated" : "Category deactivated");
      void qc.invalidateQueries({ queryKey: ["offence-categories", schoolId] });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  // Offence management functions
  async function addOffence() {
    if (!newOffence.code.trim() || !newOffence.title.trim()) {
      toast.error("Code and title are required");
      return;
    }
    setBusy(true);
    try {
      const { error } = await (supabase.from("offenses_catalog" as never) as any).insert({
        school_id: schoolId,
        code: newOffence.code.trim(),
        title: newOffence.title.trim(),
        category_id: newOffence.category_id || null,
        category: categories?.find(c => c.id === newOffence.category_id)?.name || null,
        severity: newOffence.severity,
        marks_deducted: newOffence.marks,
        description: newOffence.description.trim() || null,
        is_active: true,
      });
      if (error) throw error;
      toast.success("Offence added");
      setNewOffence({ code: "", title: "", category_id: "", severity: "minor", marks: 2, description: "" });
      void qc.invalidateQueries({ queryKey: ["offences-catalog", schoolId] });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function updateOffence(id: string) {
    if (!editOffence.code.trim() || !editOffence.title.trim()) {
      toast.error("Code and title are required");
      return;
    }
    setBusy(true);
    try {
      const { error } = await (supabase.from("offenses_catalog" as never) as any)
        .update({
          code: editOffence.code.trim(),
          title: editOffence.title.trim(),
          category_id: editOffence.category_id || null,
          category: categories?.find(c => c.id === editOffence.category_id)?.name || null,
          severity: editOffence.severity,
          marks_deducted: editOffence.marks,
          description: editOffence.description.trim() || null,
        })
        .eq("id", id);
      if (error) throw error;
      toast.success("Offence updated");
      setEditingOffenceId(null);
      void qc.invalidateQueries({ queryKey: ["offences-catalog", schoolId] });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function removeOffence(id: string) {
    const isInUse = offencesInUse.has(id);

    if (isInUse) {
      // If in use, only deactivate
      setBusy(true);
      try {
        const { error } = await (supabase.from("offenses_catalog" as never) as any)
          .update({ is_active: false })
          .eq("id", id);
        if (error) throw error;
        toast.success("Offence deactivated (it has been used in conduct logs)");
        void qc.invalidateQueries({ queryKey: ["offences-catalog", schoolId] });
      } catch (e) {
        toast.error((e as Error).message);
      } finally {
        setBusy(false);
      }
    } else {
      // If not in use, actually delete
      if (!confirm("Are you sure you want to delete this offence? This cannot be undone.")) {
        return;
      }
      setBusy(true);
      try {
        const { error } = await (supabase.from("offenses_catalog" as never) as any)
          .delete()
          .eq("id", id);
        if (error) throw error;
        toast.success("Offence deleted");
        void qc.invalidateQueries({ queryKey: ["offences-catalog", schoolId] });
      } catch (e) {
        toast.error((e as Error).message);
      } finally {
        setBusy(false);
      }
    }
  }

  async function toggleOffenceActive(id: string, isActive: boolean) {
    setBusy(true);
    try {
      const { error } = await (supabase.from("offenses_catalog" as never) as any)
        .update({ is_active: isActive })
        .eq("id", id);
      if (error) throw error;
      toast.success(isActive ? "Offence activated" : "Offence deactivated");
      void qc.invalidateQueries({ queryKey: ["offences-catalog", schoolId] });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const activeCategories = categories?.filter(c => c.is_active) || [];
  const groupedOffences = offences?.reduce((acc, off) => {
    const cat = off.category || "Uncategorized";
    if (!acc[cat]) acc[cat] = [];
    acc[cat].push(off);
    return acc;
  }, {} as Record<string, Offence[]>);

  return (
    <div className="space-y-6">
      {/* View toggle */}
      <div className="flex gap-2">
        <button
          onClick={() => setView("categories")}
          className={view === "categories" ? btn : "rounded-xl px-4 py-2 text-sm text-soft hover:text-ink"}
        >
          Categories
        </button>
        <button
          onClick={() => setView("offences")}
          className={view === "offences" ? btn : "rounded-xl px-4 py-2 text-sm text-soft hover:text-ink"}
        >
          Offences
        </button>
      </div>

      {view === "categories" && (
        <div className={panel}>
          <h3 className="mb-4 font-display text-lg font-bold text-ink">Offence Categories</h3>

          {/* Add category */}
          <div className="mb-4 flex gap-2">
            <input
              type="text"
              value={newCategoryName}
              onChange={(e) => setNewCategoryName(e.target.value)}
              placeholder="New category name"
              className={inp}
              onKeyDown={(e) => e.key === "Enter" && addCategory()}
            />
            <button onClick={addCategory} disabled={busy} className={btn}>Add</button>
          </div>

          {/* Categories list */}
          <div className="space-y-2">
            {categories?.map((cat) => (
              <div key={cat.id} className="flex items-center gap-2 rounded-xl bg-glass-bright p-3">
                {editingCategoryId === cat.id ? (
                  <>
                    <input
                      type="text"
                      value={editCategoryName}
                      onChange={(e) => setEditCategoryName(e.target.value)}
                      className={inp + " flex-1"}
                    />
                    <button onClick={() => updateCategory(cat.id, editCategoryName)} className="text-sm text-ok">
                      Save
                    </button>
                    <button onClick={() => setEditingCategoryId(null)} className="text-sm text-soft">
                      Cancel
                    </button>
                  </>
                ) : (
                  <>
                    <span className="flex-1 text-sm font-medium text-ink">{cat.name}</span>
                    {categoriesInUse.has(cat.id) && (
                      <span className="rounded-lg bg-ok/15 px-2 py-1 text-xs font-semibold text-ok">In use</span>
                    )}
                    <button
                      onClick={() => {
                        setEditingCategoryId(cat.id);
                        setEditCategoryName(cat.name);
                      }}
                      className="text-sm text-brand"
                    >
                      Rename
                    </button>
                    <button
                      onClick={() => toggleCategoryActive(cat.id, !cat.is_active)}
                      className={`text-sm ${cat.is_active ? "text-warn" : "text-ok"}`}
                    >
                      {cat.is_active ? "Deactivate" : "Activate"}
                    </button>
                  </>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {view === "offences" && (
        <div className={panel}>
          <h3 className="mb-4 font-display text-lg font-bold text-ink">Manage Offences</h3>

          {/* Add offence form */}
          <div className="mb-6 space-y-3 rounded-xl bg-glass-bright p-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <input
                type="text"
                value={newOffence.code}
                onChange={(e) => setNewOffence({ ...newOffence, code: e.target.value })}
                placeholder="Code (e.g., A01)"
                className={inp}
              />
              <input
                type="text"
                value={newOffence.title}
                onChange={(e) => setNewOffence({ ...newOffence, title: e.target.value })}
                placeholder="Title"
                className={inp}
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <select
                value={newOffence.category_id}
                onChange={(e) => setNewOffence({ ...newOffence, category_id: e.target.value })}
                className={inp}
              >
                <option value="">Select category</option>
                {activeCategories.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
              <select
                value={newOffence.severity}
                onChange={(e) => setNewOffence({ ...newOffence, severity: e.target.value })}
                className={inp}
              >
                <option value="minor">Minor</option>
                <option value="moderate">Moderate</option>
                <option value="serious">Serious</option>
                <option value="critical">Critical</option>
              </select>
              <input
                type="number"
                value={newOffence.marks}
                onChange={(e) => setNewOffence({ ...newOffence, marks: parseInt(e.target.value) || 0 })}
                placeholder="Marks"
                className={inp}
              />
            </div>
            <input
              type="text"
              value={newOffence.description}
              onChange={(e) => setNewOffence({ ...newOffence, description: e.target.value })}
              placeholder="Description (optional)"
              className={inp}
            />
            <button onClick={addOffence} disabled={busy} className={btn}>Add Offence</button>
          </div>

          {/* Offences list grouped by category */}
          <div className="space-y-4">
            {Object.entries(groupedOffences || {}).map(([category, offs]) => (
              <div key={category}>
                <h4 className="mb-2 text-sm font-bold text-soft">{category}</h4>
                <div className="space-y-2">
                  {offs.map((off) => (
                    <div key={off.id}>
                      {editingOffenceId === off.id ? (
                        // Edit mode
                        <div className="rounded-lg bg-glass-bright p-3 space-y-2">
                          <div className="grid gap-2 sm:grid-cols-2">
                            <input
                              type="text"
                              value={editOffence.code}
                              onChange={(e) => setEditOffence({ ...editOffence, code: e.target.value })}
                              placeholder="Code"
                              className={inp}
                            />
                            <input
                              type="text"
                              value={editOffence.title}
                              onChange={(e) => setEditOffence({ ...editOffence, title: e.target.value })}
                              placeholder="Title"
                              className={inp}
                            />
                          </div>
                          <div className="grid gap-2 sm:grid-cols-3">
                            <select
                              value={editOffence.category_id}
                              onChange={(e) => setEditOffence({ ...editOffence, category_id: e.target.value })}
                              className={inp}
                            >
                              <option value="">Select category</option>
                              {activeCategories.map((c) => (
                                <option key={c.id} value={c.id}>{c.name}</option>
                              ))}
                            </select>
                            <select
                              value={editOffence.severity}
                              onChange={(e) => setEditOffence({ ...editOffence, severity: e.target.value })}
                              className={inp}
                            >
                              <option value="minor">Minor</option>
                              <option value="moderate">Moderate</option>
                              <option value="serious">Serious</option>
                              <option value="critical">Critical</option>
                            </select>
                            <input
                              type="number"
                              value={editOffence.marks}
                              onChange={(e) => setEditOffence({ ...editOffence, marks: parseInt(e.target.value) || 0 })}
                              placeholder="Marks"
                              className={inp}
                            />
                          </div>
                          <input
                            type="text"
                            value={editOffence.description}
                            onChange={(e) => setEditOffence({ ...editOffence, description: e.target.value })}
                            placeholder="Description (optional)"
                            className={inp}
                          />
                          <div className="flex gap-2">
                            <button onClick={() => updateOffence(off.id)} disabled={busy} className="text-sm text-ok font-semibold">
                              Save
                            </button>
                            <button onClick={() => setEditingOffenceId(null)} disabled={busy} className="text-sm text-soft">
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        // View mode
                        <div className="flex items-center gap-2 rounded-lg bg-glass-bright p-2 text-sm">
                          <span className="w-16 font-mono text-xs text-soft">{off.code}</span>
                          <span className="flex-1 text-ink">{off.title}</span>
                          {offencesInUse.has(off.id) && (
                            <span className="rounded-lg bg-ok/15 px-2 py-1 text-xs font-semibold text-ok">In use</span>
                          )}
                          <span className="text-xs text-faint">{off.severity}</span>
                          <span className="text-xs text-faint">-{off.marks_deducted}</span>
                          <button
                            onClick={() => {
                              setEditingOffenceId(off.id);
                              setEditOffence({
                                code: off.code,
                                title: off.title,
                                category_id: off.category_id || "",
                                severity: off.severity,
                                marks: off.marks_deducted,
                                description: off.description || "",
                              });
                            }}
                            disabled={busy}
                            className="text-xs text-brand font-semibold"
                          >
                            Edit
                          </button>
                          <button
                            onClick={() => removeOffence(off.id)}
                            disabled={busy}
                            className="text-xs text-danger font-semibold"
                          >
                            {offencesInUse.has(off.id) ? "Deactivate" : "Remove"}
                          </button>
                          <button
                            onClick={() => toggleOffenceActive(off.id, !off.is_active)}
                            className={`text-xs ${off.is_active ? "text-ok" : "text-faint"}`}
                          >
                            {off.is_active ? "Active" : "Inactive"}
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function CategoriesTab() {
  const { schoolId } = useAuth();
  const { data: settings } = useSchoolSettings();
  const qc = useQueryClient();
  const [newName, setNewName] = useState("");
  const [newPoints, setNewPoints] = useState(1);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editPoints, setEditPoints] = useState(1);
  const [busy, setBusy] = useState(false);

  const rewardType = settings?.good_deed_reward_type ?? "recognition";
  const showPoints = rewardType === "merit_points";

  // Fetch categories
  const { data: categories, isLoading } = useQuery({
    queryKey: ["good-deed-categories", schoolId],
    queryFn: async () => {
      const { data, error } = await (supabase.from("good_deed_categories" as never) as any)
        .select("*")
        .eq("school_id", schoolId)
        .order("name");
      if (error) throw error;
      return data as GoodDeedCategory[];
    },
    enabled: !!schoolId,
  });

  async function addCategory() {
    if (!newName.trim()) {
      toast.error("Category name is required");
      return;
    }
    setBusy(true);
    try {
      const { error } = await (supabase.from("good_deed_categories" as never) as any).insert({
        school_id: schoolId,
        name: newName.trim(),
        default_merit_points: showPoints ? newPoints : 0,
        is_active: true,
      });
      if (error) throw error;
      toast.success("Category added");
      setNewName("");
      setNewPoints(1);
      void qc.invalidateQueries({ queryKey: ["good-deed-categories", schoolId] });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function updateCategory(id: string, updates: Partial<GoodDeedCategory>) {
    setBusy(true);
    try {
      const { error } = await (supabase.from("good_deed_categories" as never) as any)
        .update(updates)
        .eq("id", id);
      if (error) throw error;
      toast.success("Category updated");
      setEditingId(null);
      void qc.invalidateQueries({ queryKey: ["good-deed-categories", schoolId] });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function toggleActive(id: string, isActive: boolean) {
    await updateCategory(id, { is_active: isActive });
  }

  function startEdit(category: GoodDeedCategory) {
    setEditingId(category.id);
    setEditName(category.name);
    setEditPoints(category.default_merit_points);
  }

  function cancelEdit() {
    setEditingId(null);
    setEditName("");
    setEditPoints(1);
  }

  return (
    <div className="space-y-6">
      {/* Reward type notice */}
      <div className={panel}>
        <div className="flex items-start gap-3">
          <div className="text-2xl">ℹ️</div>
          <div className="flex-1">
            <h3 className="font-display text-lg font-bold text-ink">
              {showPoints ? "Recognition + Merit Points" : "Recognition Only"}
            </h3>
            <p className="mt-1 text-sm text-soft">
              {showPoints
                ? "Students earn merit points for good deeds. You can set default points for each category below. Good deeds never affect conduct marks."
                : "Good deeds are recorded for recognition only. Merit point fields are hidden. Change the reward system in System Preferences if you want to award points."}
            </p>
          </div>
        </div>
      </div>

      {/* Categories list */}
      <div className={panel}>
        <h3 className="font-display text-lg font-bold text-ink">Good Deed Categories</h3>
        {isLoading ? (
          <p className="mt-4 text-sm text-soft">Loading categories...</p>
        ) : !categories || categories.length === 0 ? (
          <p className="mt-4 text-sm text-soft">No categories yet. Add one below.</p>
        ) : (
          <div className="mt-4 space-y-2">
            {categories.map((cat) => (
              <div
                key={cat.id}
                className="flex flex-col gap-3 rounded-xl border border-glass-line bg-glass-bright p-4 sm:flex-row sm:items-center sm:justify-between"
              >
                {editingId === cat.id ? (
                  <>
                    <div className="flex-1 space-y-2">
                      <input
                        type="text"
                        className={inp}
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        placeholder="Category name"
                      />
                      {showPoints && (
                        <input
                          type="number"
                          className={inp}
                          value={editPoints}
                          onChange={(e) => setEditPoints(Number(e.target.value))}
                          min={0}
                          placeholder="Default merit points"
                        />
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => updateCategory(cat.id, { name: editName.trim(), default_merit_points: showPoints ? editPoints : 0 })}
                        className="rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-on-brand"
                        disabled={busy || !editName.trim()}
                      >
                        Save
                      </button>
                      <button
                        onClick={cancelEdit}
                        className="rounded-lg px-3 py-1.5 text-xs text-soft"
                        disabled={busy}
                      >
                        Cancel
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="flex-1">
                      <p className="font-semibold text-ink">{cat.name}</p>
                      {showPoints && (
                        <p className="text-xs text-soft">{cat.default_merit_points} merit point{cat.default_merit_points !== 1 ? "s" : ""}</p>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => startEdit(cat)}
                        className="rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-on-brand"
                        disabled={busy}
                      >
                        Rename
                      </button>
                      <label className="flex items-center gap-1 text-xs">
                        <input
                          type="checkbox"
                          checked={cat.is_active}
                          onChange={(e) => toggleActive(cat.id, e.target.checked)}
                          disabled={busy}
                        />
                        <span className={cat.is_active ? "text-ok" : "text-faint"}>
                          {cat.is_active ? "Active" : "Inactive"}
                        </span>
                      </label>
                    </div>
                  </>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Add new category */}
      <div className={panel}>
        <h3 className="font-display text-lg font-bold text-ink">Add New Category</h3>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void addCategory();
          }}
          className="mt-4 space-y-3"
        >
          <label className="block text-xs font-semibold text-soft">
            Category name
            <input
              type="text"
              className={`${inp} mt-1`}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="e.g., Helped a classmate"
            />
          </label>
          {showPoints && (
            <label className="block text-xs font-semibold text-soft">
              Default merit points
              <input
                type="number"
                className={`${inp} mt-1`}
                value={newPoints}
                onChange={(e) => setNewPoints(Number(e.target.value))}
                min={0}
              />
              <p className="mt-1 text-xs text-faint">This value will pre-fill when recording a good deed.</p>
            </label>
          )}
          <button className={btn} disabled={busy || !newName.trim()}>
            Add category
          </button>
        </form>
      </div>
    </div>
  );
}

const ROLE_LABELS: Record<SchoolRole, string> = {
  school_director: "School Director",
  master_of_discipline: "Master of Discipline",
  matron: "Matron",
  patron: "Patron",
};

const PERMISSION_LABELS: Record<PermissionKey, string> = {
  delete_students: "Delete students",
  manage_offences: "Manage offence catalogue",
  view_audit_logs: "View audit logs",
  view_reports: "View reports",
  message_parents: "Message parents",
  send_photos: "Send evidence photos",
  manage_terms: "Manage academic calendar",
  school_wide_entries: "Whole-school conduct entries",
};

const PERMISSION_ROLES: SchoolRole[] = ["master_of_discipline", "matron", "patron"];

function CertificatesTab() {
  const { schoolId, profile } = useAuth();
  const { data: settings } = useSchoolSettings();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);

  // Signature mode: "draw" or "upload"
  const [signatureMode, setSignatureMode] = useState<"draw" | "upload">("draw");
  const [signaturePreview, setSignaturePreview] = useState<string | null>(null);
  const [stampPreview, setStampPreview] = useState<string | null>(null);

  // Form fields
  const [directorName, setDirectorName] = useState("");
  const [directorTitle, setDirectorTitle] = useState("School Director");

  // Background removal
  const [removeWhiteBg, setRemoveWhiteBg] = useState(true);
  const [threshold, setThreshold] = useState(240);
  const [uploadedSignatureRaw, setUploadedSignatureRaw] = useState<string | null>(null);
  const [uploadedStampRaw, setUploadedStampRaw] = useState<string | null>(null);

  useEffect(() => {
    setDirectorName(settings?.director_name ?? profile?.full_name ?? "");
    setDirectorTitle(settings?.director_title ?? "School Director");
  }, [settings, profile]);

  function renderSignatureAndStampSections() {
    return (
      <>
        {/* Signature Section */}
        <div className={panel}>
          <h3 className="font-display text-lg font-bold text-ink">Director Signature</h3>
          <p className="mt-1 text-sm text-soft">
            This signature will appear on all certificates. Draw it with your finger/stylus/mouse or upload a photo.
          </p>

          {lastUpdated && (
            <p className="mt-2 text-xs text-faint">
              Signature last updated on {lastUpdated}
            </p>
          )}

          <div className="mt-4 space-y-4">
            {/* Director info */}
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-xs font-semibold text-soft">
                Director Name
                <input
                  type="text"
                  className={`${inp} mt-1`}
                  value={directorName}
                  onChange={(e) => setDirectorName(e.target.value)}
                  placeholder="Full name"
                />
              </label>
              <label className="block text-xs font-semibold text-soft">
                Director Title
                <input
                  type="text"
                  className={`${inp} mt-1`}
                  value={directorTitle}
                  onChange={(e) => setDirectorTitle(e.target.value)}
                  placeholder="School Director"
                />
              </label>
            </div>

            {/* Mode toggle */}
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setSignatureMode("draw")}
                className={`rounded-xl px-4 py-2 text-sm font-semibold ring-1 ${
                  signatureMode === "draw" ? "bg-brand text-on-brand ring-brand" : "text-body ring-hairline"
                }`}
              >
                Draw signature
              </button>
              <button
                type="button"
                onClick={() => setSignatureMode("upload")}
                className={`rounded-xl px-4 py-2 text-sm font-semibold ring-1 ${
                  signatureMode === "upload" ? "bg-brand text-on-brand ring-brand" : "text-body ring-hairline"
                }`}
              >
                Upload photo
              </button>
            </div>

            {/* Draw mode */}
            {signatureMode === "draw" && (
              <SignaturePad
                onSave={handleSignatureSave}
                onClear={() => setSignaturePreview(null)}
                width={800}
                height={200}
              />
            )}

            {/* Upload mode */}
            {signatureMode === "upload" && (
              <div className="space-y-3">
                <label className="block">
                  <span className="text-sm font-semibold text-soft">Upload signature image</span>
                  <input
                    type="file"
                    accept="image/*"
                    className="mt-2 block w-full text-sm text-soft file:mr-4 file:rounded-xl file:border-0 file:bg-brand file:px-4 file:py-2 file:text-sm file:font-semibold file:text-on-brand"
                    onChange={(e) => e.target.files?.[0] && handleSignatureUpload(e.target.files[0])}
                  />
                </label>
              </div>
            )}

            {/* Background removal controls */}
            <div className="space-y-3 rounded-xl bg-glass-bright p-4">
              <label className="flex items-center gap-2 text-sm text-body">
                <input
                  type="checkbox"
                  checked={removeWhiteBg}
                  onChange={(e) => setRemoveWhiteBg(e.target.checked)}
                />
                Remove white background (make transparent)
              </label>
              {removeWhiteBg && (
                <label className="block text-xs font-semibold text-soft">
                  Background removal threshold (240 = near white)
                  <input
                    type="range"
                    min="200"
                    max="255"
                    step="5"
                    value={threshold}
                    onChange={(e) => setThreshold(Number(e.target.value))}
                    className="mt-2 w-full"
                  />
                  <span className="text-xs text-faint">Current: {threshold}</span>
                </label>
              )}
            </div>

            {/* Preview */}
            {signaturePreview && (
              <div className="space-y-2">
                <p className="text-xs font-semibold text-soft">Live preview:</p>
                <div className="rounded-xl border-2 border-glass-line bg-glass-bright p-4">
                  <img
                    src={signaturePreview}
                    alt="Signature preview"
                    className="h-auto max-h-32 w-auto max-w-full"
                  />
                </div>
              </div>
            )}

            <button onClick={saveSignature} disabled={busy || !signaturePreview} className={btn}>
              {busy ? "Saving..." : "Save Signature"}
            </button>
          </div>
        </div>

        {/* Stamp Section */}
        <div className={panel}>
          <h3 className="font-display text-lg font-bold text-ink">School Stamp</h3>
          <p className="mt-1 text-sm text-soft">
            Upload a photo or scan of your school's official stamp. It will appear semi-transparent on certificates.
          </p>

          <div className="mt-4 space-y-4">
            <label className="block">
              <span className="text-sm font-semibold text-soft">Upload stamp image</span>
              <input
                type="file"
                accept="image/*"
                className="mt-2 block w-full text-sm text-soft file:mr-4 file:rounded-xl file:border-0 file:bg-brand file:px-4 file:py-2 file:text-sm file:font-semibold file:text-on-brand"
                onChange={(e) => e.target.files?.[0] && handleStampUpload(e.target.files[0])}
              />
            </label>

            {/* Preview */}
            {stampPreview && (
              <div className="space-y-2">
                <p className="text-xs font-semibold text-soft">Live preview:</p>
                <div className="rounded-xl border-2 border-glass-line bg-glass-bright p-4">
                  <img
                    src={stampPreview}
                    alt="Stamp preview"
                    className="h-auto max-h-32 w-auto max-w-full"
                  />
                </div>
              </div>
            )}

            <button onClick={saveStamp} disabled={busy || !stampPreview} className={btn}>
              {busy ? "Saving..." : "Save Stamp"}
            </button>
          </div>
        </div>
      </>
    );
  }

  const lastUpdated = settings?.signature_updated_at
    ? new Date(settings.signature_updated_at as string).toLocaleDateString("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
      })
    : null;

  async function handleSignatureSave(dataUrl: string) {
    // If drawn, process to remove white background
    const processed = removeWhiteBg ? await removeWhiteBackground(dataUrl, threshold) : dataUrl;
    setSignaturePreview(processed);
  }

  async function handleSignatureUpload(file: File) {
    const dataUrl = await fileToDataUrl(file);
    setUploadedSignatureRaw(dataUrl);
  }

  async function handleStampUpload(file: File) {
    const dataUrl = await fileToDataUrl(file);
    setUploadedStampRaw(dataUrl);
  }

  async function saveSignature() {
    if (!signaturePreview) {
      toast.error("Please draw or upload a signature first.");
      return;
    }
    if (!directorName.trim()) {
      toast.error("Director name is required.");
      return;
    }

    setBusy(true);
    try {
      await uploadCertificateBranding({
        data: {
          type: "signature",
          file_data: signaturePreview,
          file_name: "signature.png",
          director_name: directorName.trim(),
          director_title: directorTitle.trim(),
        },
      } as never);
      toast.success("Signature saved successfully");
      void qc.invalidateQueries({ queryKey: ["school-settings", schoolId] });
      setUploadedSignatureRaw(null);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function saveStamp() {
    if (!stampPreview) {
      toast.error("Please upload a stamp first.");
      return;
    }

    setBusy(true);
    try {
      await uploadCertificateBranding({
        data: {
          type: "stamp",
          file_data: stampPreview,
          file_name: "stamp.png",
        },
      } as never);
      toast.success("Stamp saved successfully");
      void qc.invalidateQueries({ queryKey: ["school-settings", schoolId] });
      setUploadedStampRaw(null);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  // Load existing signature and stamp
  useEffect(() => {
    async function loadBranding() {
      if (settings?.signature_path) {
        try {
          const result = await getCertificateBrandingUrl({ data: { path: settings.signature_path } } as never);
          setSignaturePreview(result.url);
        } catch (e) {
          console.error("Failed to load signature", e);
        }
      }
      if (settings?.stamp_path) {
        try {
          const result = await getCertificateBrandingUrl({ data: { path: settings.stamp_path } } as never);
          setStampPreview(result.url);
        } catch (e) {
          console.error("Failed to load stamp", e);
        }
      }
    }
    void loadBranding();
  }, [settings]);

  // Process uploaded signature with background removal
  useEffect(() => {
    if (!uploadedSignatureRaw || !removeWhiteBg) {
      if (uploadedSignatureRaw && !removeWhiteBg) {
        setSignaturePreview(uploadedSignatureRaw);
      }
      return;
    }

    void removeWhiteBackground(uploadedSignatureRaw, threshold).then(setSignaturePreview);
  }, [uploadedSignatureRaw, removeWhiteBg, threshold]);

  // Process uploaded stamp with background removal
  useEffect(() => {
    if (!uploadedStampRaw || !removeWhiteBg) {
      if (uploadedStampRaw && !removeWhiteBg) {
        setStampPreview(uploadedStampRaw);
      }
      return;
    }

    void removeWhiteBackground(uploadedStampRaw, threshold).then(setStampPreview);
  }, [uploadedStampRaw, removeWhiteBg, threshold]);

  // The return must come after every const and hook above: rendering earlier read
  // `lastUpdated` before it was initialised and crashed the whole Settings page.
  return (
    <div className="space-y-6">
      {/* Quick Links */}
      <div className={panel}>
        <h3 className="font-display text-lg font-bold text-ink">Certificate Management</h3>
        <p className="mt-1 text-sm text-soft">
          Manage certificate templates, issued certificates, and branding.
        </p>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <Link
            to="/settings/certificates"
            className="rounded-xl bg-glass-bright p-4 text-left ring-1 ring-hairline hover:ring-2 hover:ring-brand"
          >
            <h4 className="font-semibold text-ink">Templates & Register</h4>
            <p className="mt-1 text-xs text-soft">
              Create and edit certificate templates. View and revoke issued certificates.
            </p>
          </Link>
          <Link
            to="/certificates/bulk"
            className="rounded-xl bg-glass-bright p-4 text-left ring-1 ring-hairline hover:ring-2 hover:ring-brand"
          >
            <h4 className="font-semibold text-ink">Bulk Certificates</h4>
            <p className="mt-1 text-xs text-soft">
              Issue certificates to multiple students at once (e.g., S6 graduation).
            </p>
          </Link>
        </div>
      </div>

      {renderSignatureAndStampSections()}
    </div>
  );
}

function StaffTab() {
  const { schoolId, roleLabel } = useAuth();
  const qc = useQueryClient();
  const { data: settings } = useSchoolSettings();

  // Staff list
  const { data: staff, isLoading } = useQuery({
    queryKey: ["school-staff", schoolId],
    queryFn: async () => await listSchoolStaff(),
    enabled: !!schoolId,
  });

  // Mutations
  const inviteMutation = useMutation({
    mutationFn: inviteSchoolStaff,
    onSuccess: () => {
      toast.success("Staff member invited successfully");
      void qc.invalidateQueries({ queryKey: ["school-staff", schoolId] });
    },
    onError: (error: Error) => {
      toast.error(error.message);
    },
  });

  const createAccountMutation = useMutation({
    mutationFn: createSchoolAccountWithoutEmail,
    onSuccess: (data) => {
      setTempPasswordDialog({ password: data.password, userName: inviteName || inviteEmail });
      void qc.invalidateQueries({ queryKey: ["school-staff", schoolId] });
    },
    onError: (error: Error) => {
      toast.error(error.message);
    },
  });

  const updateRoleMutation = useMutation({
    mutationFn: updateStaffRole,
    onSuccess: () => {
      toast.success("Role updated successfully");
      void qc.invalidateQueries({ queryKey: ["school-staff", schoolId] });
    },
    onError: (error: Error) => {
      toast.error(error.message);
    },
  });

  const toggleActiveMutation = useMutation({
    mutationFn: setStaffActive,
    onSuccess: () => {
      toast.success("Staff status updated");
      void qc.invalidateQueries({ queryKey: ["school-staff", schoolId] });
    },
    onError: (error: Error) => {
      toast.error(error.message);
    },
  });

  // Form state
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteName, setInviteName] = useState("");
  const [inviteRole, setInviteRole] = useState<SchoolRole>("matron");

  // Password reset dialogs
  const [resetPasswordDialog, setResetPasswordDialog] = useState<{ id: string; email: string | null; name: string } | null>(null);
  const [tempPasswordDialog, setTempPasswordDialog] = useState<{ password: string; userName: string } | null>(null);

  // Role titles state
  const [roleTitles, setRoleTitles] = useState<Record<string, string>>({});
  useEffect(() => {
    if (settings?.role_titles) {
      setRoleTitles(settings.role_titles);
    }
  }, [settings]);

  // Permissions state
  const [permissions, setPermissions] = useState<Record<string, Record<PermissionKey, boolean>>>({});
  useEffect(() => {
    if (settings?.permissions) {
      setPermissions(settings.permissions);
    } else {
      // Default permissions
      setPermissions({
        master_of_discipline: {
          delete_students: true,
          manage_offences: true,
          view_audit_logs: true,
          view_reports: true,
          message_parents: true,
          send_photos: true,
          manage_terms: true,
          school_wide_entries: true,
        },
        matron: {
          delete_students: false,
          manage_offences: false,
          view_audit_logs: false,
          view_reports: true,
          message_parents: true,
          send_photos: true,
          manage_terms: false,
          school_wide_entries: false,
        },
        patron: {
          delete_students: false,
          manage_offences: false,
          view_audit_logs: false,
          view_reports: true,
          message_parents: true,
          send_photos: true,
          manage_terms: false,
          school_wide_entries: false,
        },
      });
    }
  }, [settings]);

  async function handleInvite(e: React.FormEvent) {
    e.preventDefault();
    if (!inviteEmail || !inviteName) {
      toast.error("Email and full name are required");
      return;
    }
    inviteMutation.mutate({ data: { email: inviteEmail, full_name: inviteName, role: inviteRole } } as never);
    setInviteEmail("");
    setInviteName("");
    setInviteRole("matron");
  }

  async function saveRoleTitles() {
    try {
      await saveSchool({ role_titles: roleTitles }, schoolId);
      toast.success("Role titles updated");
      void qc.invalidateQueries({ queryKey: ["school-settings", schoolId] });
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  async function savePermissions() {
    try {
      await saveSchool({ permissions }, schoolId);
      toast.success("Permissions updated");
      void qc.invalidateQueries({ queryKey: ["school-settings", schoolId] });
    } catch (e) {
      toast.error((e as Error).message);
    }
  }

  return (
    <div className="space-y-6">
      {/* Staff List */}
      <div className={panel}>
        <h3 className="font-display text-lg font-bold text-ink">Staff Members</h3>
        {isLoading ? (
          <p className="mt-4 text-sm text-soft">Loading staff...</p>
        ) : !staff || staff.length === 0 ? (
          <p className="mt-4 text-sm text-soft">No staff members yet. Invite someone below.</p>
        ) : (
          <div className="mt-4 space-y-3">
            {staff.map((member) => (
              <div
                key={member.id}
                className="flex flex-col gap-3 rounded-xl border border-glass-line bg-glass-bright p-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-ink">{member.full_name}</p>
                  <p className="text-xs text-soft">{member.email}</p>
                  <p className="text-xs text-faint">
                    {member.roles.map((r) => roleLabel(r as AppRole)).join(", ")}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={member.roles[0] ?? "matron"}
                    onChange={(e) =>
                      updateRoleMutation.mutate({ data: { user_id: member.id, role: e.target.value as SchoolRole } } as never)
                    }
                    className="rounded-lg border border-input bg-background px-2 py-1 text-xs text-ink"
                    disabled={updateRoleMutation.isPending}
                  >
                    {SCHOOL_ROLES.map((role) => (
                      <option key={role} value={role}>
                        {roleLabel(role)}
                      </option>
                    ))}
                  </select>
                  <label className="flex items-center gap-1 text-xs">
                    <input
                      type="checkbox"
                      checked={member.is_active}
                      onChange={(e) =>
                        toggleActiveMutation.mutate({ data: { user_id: member.id, active: e.target.checked } } as never)
                      }
                      disabled={toggleActiveMutation.isPending}
                    />
                    <span className={member.is_active ? "text-ok" : "text-faint"}>
                      {member.is_active ? "Active" : "Inactive"}
                    </span>
                  </label>
                  <button
                    type="button"
                    onClick={() => setResetPasswordDialog({ id: member.id, email: member.email, name: member.full_name })}
                    className="rounded-lg bg-warn px-2 py-1 text-xs font-semibold text-white"
                  >
                    Reset password
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Invite Staff */}
      <div className={panel}>
        <h3 className="font-display text-lg font-bold text-ink">Add Staff Member</h3>
        <form onSubmit={(e) => e.preventDefault()} className="mt-4 space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-xs font-semibold text-soft">
              Email
              <input
                type="email"
                className={`${inp} mt-1`}
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="staff@example.com"
              />
            </label>
            <label className="block text-xs font-semibold text-soft">
              Full name
              <input
                type="text"
                className={`${inp} mt-1`}
                value={inviteName}
                onChange={(e) => setInviteName(e.target.value)}
                placeholder="Full Name"
              />
            </label>
          </div>
          <label className="block text-xs font-semibold text-soft">
            Role
            <select
              className={`${inp} mt-1`}
              value={inviteRole}
              onChange={(e) => setInviteRole(e.target.value as SchoolRole)}
            >
              {SCHOOL_ROLES.map((role) => (
                <option key={role} value={role}>
                  {ROLE_LABELS[role]}
                </option>
              ))}
            </select>
          </label>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleInvite}
              className={btn}
              disabled={inviteMutation.isPending}
            >
              {inviteMutation.isPending ? "Sending invitation..." : "Send invitation"}
            </button>
            <button
              type="button"
              onClick={() => {
                if (!inviteEmail || !inviteName) {
                  toast.error("Email and full name are required");
                  return;
                }
                createAccountMutation.mutate({ data: { email: inviteEmail, full_name: inviteName, role: inviteRole } } as never);
                setInviteEmail("");
                setInviteName("");
                setInviteRole("matron");
              }}
              className="rounded-xl bg-accent px-4 py-2 text-sm font-semibold text-on-brand shadow-brand-glow disabled:opacity-60"
              disabled={createAccountMutation.isPending}
            >
              {createAccountMutation.isPending ? "Creating account..." : "Create account (no email)"}
            </button>
          </div>
        </form>
      </div>

      {/* Role Titles */}
      <div className={panel}>
        <h3 className="font-display text-lg font-bold text-ink">Custom Role Titles</h3>
        <p className="mt-2 text-xs text-soft">
          Customize how role names appear throughout the system. Leave blank to use defaults.
        </p>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          {SCHOOL_ROLES.map((role) => (
            <label key={role} className="block text-xs font-semibold text-soft">
              {ROLE_LABELS[role]}
              <input
                type="text"
                className={`${inp} mt-1`}
                value={roleTitles[role] ?? ""}
                onChange={(e) => setRoleTitles({ ...roleTitles, [role]: e.target.value })}
                placeholder={ROLE_LABELS[role]}
              />
            </label>
          ))}
        </div>
        <button onClick={saveRoleTitles} className={`${btn} mt-4`}>
          Save role titles
        </button>
      </div>

      {/* Permissions */}
      <div className={panel}>
        <h3 className="font-display text-lg font-bold text-ink">Role Permissions</h3>
        <p className="mt-2 text-xs text-soft">
          School Directors always have all permissions. Configure permissions for other roles below.
        </p>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[600px] text-sm">
            <thead>
              <tr className="border-b border-glass-line">
                <th className="pb-2 pr-4 text-left text-xs font-semibold text-soft">Permission</th>
                {PERMISSION_ROLES.map((role) => (
                  <th key={role} className="pb-2 px-2 text-center text-xs font-semibold text-soft">
                    {roleLabel(role)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(Object.keys(PERMISSION_LABELS) as PermissionKey[]).map((permission) => (
                <tr key={permission} className="border-b border-glass-line/50">
                  <td className="py-3 pr-4 text-xs text-ink">{PERMISSION_LABELS[permission]}</td>
                  {PERMISSION_ROLES.map((role) => (
                    <td key={role} className="py-3 px-2 text-center">
                      <input
                        type="checkbox"
                        checked={permissions[role]?.[permission] ?? false}
                        onChange={(e) => {
                          const newPerms = {
                            ...permissions,
                            [role]: {
                              ...((permissions[role] ?? {}) as Record<PermissionKey, boolean>),
                              [permission]: e.target.checked,
                            } as Record<PermissionKey, boolean>,
                          };
                          setPermissions(newPerms);
                        }}
                        className="cursor-pointer"
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <button onClick={savePermissions} className={`${btn} mt-4`}>
          Save permissions
        </button>
      </div>

      {/* Password reset options dialog */}
      <Dialog open={!!resetPasswordDialog} onOpenChange={(open) => !open && setResetPasswordDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reset Password: {resetPasswordDialog?.name}</DialogTitle>
            <DialogDescription>
              Choose how to reset the password for this staff member.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <button
              onClick={async () => {
                if (resetPasswordDialog?.email) {
                  try {
                    await sendStaffPasswordReset({ data: { user_email: resetPasswordDialog.email } } as never);
                    toast.success("Password reset email sent");
                    setResetPasswordDialog(null);
                  } catch (err) {
                    toast.error((err as Error).message);
                  }
                }
              }}
              className="w-full rounded-xl bg-brand px-4 py-3 text-sm font-semibold text-on-brand"
            >
              Send reset email
            </button>
            <button
              onClick={async () => {
                if (resetPasswordDialog) {
                  try {
                    const result = await setStaffTemporaryPassword({ data: { user_id: resetPasswordDialog.id } } as never);
                    setResetPasswordDialog(null);
                    setTempPasswordDialog({ password: result.password, userName: resetPasswordDialog.name });
                  } catch (err) {
                    toast.error((err as Error).message);
                  }
                }
              }}
              className="w-full rounded-xl bg-warn px-4 py-3 text-sm font-semibold text-white"
            >
              Set temporary password
            </button>
          </div>
          <DialogFooter className="mt-4">
            <button
              type="button"
              onClick={() => setResetPasswordDialog(null)}
              className="rounded-xl px-4 py-2 text-sm text-soft"
            >
              Cancel
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Temporary password dialog */}
      <Dialog open={!!tempPasswordDialog} onOpenChange={(open) => !open && setTempPasswordDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Temporary Password Set</DialogTitle>
            <DialogDescription>
              A temporary password has been set for {tempPasswordDialog?.userName}. Copy it now and share it securely
              with the user. This password will not be shown again.
            </DialogDescription>
          </DialogHeader>
          <div className="rounded-2xl bg-glass-bright p-4">
            <div className="flex items-center justify-between">
              <code className="font-mono text-lg font-bold text-ink">{tempPasswordDialog?.password}</code>
              <button
                onClick={() => {
                  if (tempPasswordDialog) {
                    void navigator.clipboard.writeText(tempPasswordDialog.password);
                    toast.success("Password copied to clipboard");
                  }
                }}
                className="rounded-xl bg-brand px-3 py-1.5 text-xs font-semibold text-on-brand"
              >
                Copy
              </button>
            </div>
          </div>
          <p className="text-sm text-soft">
            The user must change this password on their first sign-in.
          </p>
          <DialogFooter className="mt-4">
            <button
              type="button"
              onClick={() => setTempPasswordDialog(null)}
              className="rounded-xl bg-brand px-4 py-2 text-sm font-semibold text-on-brand"
            >
              Done
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
