import { createServerFn } from "@tanstack/react-start";
import type { SupabaseClient } from "@supabase/supabase-js";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { randomBytes } from "node:crypto";

export interface EvidenceLinkNotice {
  schoolName: string;
  studentFirstName: string;
  entryType: "deduction" | "restoration" | "good_deed";
  category: string | null;
  occurredOn: string;
  photoUrls: string[];
}

function makeToken() {
  return randomBytes(9).toString("base64url");
}

async function staffSchool(context: { supabase: SupabaseClient; userId: string }) {
  const { data: profile, error } = await context.supabase
    .from("profiles")
    .select("school_id")
    .eq("id", context.userId)
    .maybeSingle();
  if (error || !profile?.school_id) throw new Error("You must belong to a school.");
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return { schoolId: profile.school_id as string, admin: supabaseAdmin as unknown as SupabaseClient };
}

export const ensureEvidenceLink = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((d: { conductLogId: string }) => d)
  .handler(async ({ data, context }) => {
    const { schoolId, admin } = await staffSchool(context as never);
    const { data: log, error: logError } = await admin
      .from("conduct_logs")
      .select("id")
      .eq("id", data.conductLogId)
      .eq("school_id", schoolId)
      .maybeSingle();
    if (logError || !log) throw new Error("Conduct entry not found.");

    const { data: photos, error: photosError } = await admin
      .from("conduct_log_photos")
      .select("id")
      .eq("school_id", schoolId)
      .eq("conduct_log_id", data.conductLogId)
      .limit(1);
    if (photosError) throw new Error("Could not check the evidence photos.");
    if (!photos?.length) throw new Error("This entry has no photos.");

    const now = new Date();
    const { data: existing } = await admin
      .from("evidence_links")
      .select("token, expires_at")
      .eq("school_id", schoolId)
      .eq("conduct_log_id", data.conductLogId)
      .gt("expires_at", now.toISOString())
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (existing?.token) return { token: existing.token as string };

    const { data: settings } = await admin
      .from("school_settings")
      .select("photo_link_days")
      .eq("school_id", schoolId)
      .maybeSingle();
    const days = Math.min(30, Math.max(1, Number(settings?.photo_link_days ?? 7)));
    const expiresAt = new Date(now.getTime() + days * 24 * 60 * 60 * 1000).toISOString();

    let token = makeToken();
    let inserted = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const result = await admin
        .from("evidence_links")
        .insert({
          school_id: schoolId,
          conduct_log_id: data.conductLogId,
          token,
          expires_at: expiresAt,
          open_count: 0,
          created_by: (context as { userId: string }).userId,
        })
        .select("token")
        .single();
      if (!result.error) {
        inserted = result.data;
        break;
      }
      token = makeToken();
    }
    if (!inserted) throw new Error("Could not create the evidence link.");

    const { data: linkAuditRow } = await admin
      .from("evidence_links")
      .select("id")
      .eq("school_id", schoolId)
      .eq("conduct_log_id", data.conductLogId)
      .eq("token", (inserted as { token: string }).token)
      .maybeSingle();
    await admin.from("audit_logs").insert({
      school_id: schoolId,
      user_id: (context as { userId: string }).userId,
      action: "CREATE_EVIDENCE_LINK",
      entity_type: "evidence_links",
      entity_id: linkAuditRow?.id ?? null,
      payload: {
        conduct_log_id: data.conductLogId,
        expires_at: expiresAt,
      },
    });

    return { token: (inserted as { token: string }).token };
  });

export const resolveEvidenceLink = createServerFn({ method: "GET" })
  .validator((d: { token: string }) => d)
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const admin = supabaseAdmin as unknown as SupabaseClient;

    const { data: link, error: linkError } = await admin
      .from("evidence_links")
      .select("id, school_id, conduct_log_id, expires_at, first_opened_at, open_count")
      .eq("token", data.token)
      .maybeSingle();
    if (linkError || !link) return null;
    if (new Date(link.expires_at).getTime() <= Date.now()) return null;

    const [{ data: log }, { data: school }, { data: photos }] = await Promise.all([
      admin
        .from("conduct_logs")
        .select("entry_type, occurred_on, reason, student:students(full_name), offense:offenses_catalog(title), good_deed_category:good_deed_categories(name)")
        .eq("id", link.conduct_log_id)
        .eq("school_id", link.school_id)
        .maybeSingle(),
      admin.from("schools").select("name").eq("id", link.school_id).maybeSingle(),
      admin
        .from("conduct_log_photos")
        .select("storage_path")
        .eq("school_id", link.school_id)
        .eq("conduct_log_id", link.conduct_log_id)
        .order("created_at", { ascending: true }),
    ]);
    if (!log) return null;

    const photoUrls: string[] = [];
    for (const photo of photos ?? []) {
      const { data: signed } = await admin.storage
        .from("conduct-evidence")
        .createSignedUrl(photo.storage_path, 600);
      if (signed?.signedUrl) photoUrls.push(signed.signedUrl);
    }

    const isFirstOpen = !link.first_opened_at;
    await admin
      .from("evidence_links")
      .update({
        open_count: Number(link.open_count ?? 0) + 1,
        ...(isFirstOpen ? { first_opened_at: new Date().toISOString() } : {}),
      })
      .eq("id", link.id);
    if (isFirstOpen) {
      await admin.from("audit_logs").insert({
        school_id: link.school_id,
        user_id: null,
        action: "OPEN_EVIDENCE_LINK",
        entity_type: "evidence_links",
        entity_id: link.id,
        payload: {
          conduct_log_id: link.conduct_log_id,
          opened_at: new Date().toISOString(),
          first_open: true,
        },
      });
    }

    const entryType = log.entry_type === "good_deed"
      ? "good_deed"
      : log.entry_type === "restoration"
        ? "restoration"
        : "deduction";
    const student = log.student as unknown as { full_name: string } | null;
    const offense = log.offense as unknown as { title: string } | null;
    const category = log.good_deed_category as unknown as { name: string } | null;

    return {
      schoolName: school?.name ?? "School",
      studentFirstName: (student?.full_name ?? "Student").trim().split(/\s+/)[0] ?? "Student",
      entryType,
      category: entryType === "good_deed" ? category?.name ?? log.reason : offense?.title ?? log.reason,
      occurredOn: log.occurred_on,
      photoUrls,
    } satisfies EvidenceLinkNotice;
  });
