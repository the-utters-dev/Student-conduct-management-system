-- P6: Secure evidence links for parent photo notices.
-- Run manually in Supabase SQL Editor. Idempotent (safe to re-run).

CREATE TABLE IF NOT EXISTS public.evidence_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL DEFAULT public.current_school_id()
    REFERENCES public.schools(id) ON DELETE CASCADE,
  conduct_log_id uuid NOT NULL REFERENCES public.conduct_logs(id) ON DELETE CASCADE,
  token text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  first_opened_at timestamptz,
  open_count integer NOT NULL DEFAULT 0,
  created_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_evidence_links_school
  ON public.evidence_links(school_id);
CREATE INDEX IF NOT EXISTS idx_evidence_links_conduct_log
  ON public.evidence_links(conduct_log_id);
CREATE INDEX IF NOT EXISTS idx_evidence_links_token
  ON public.evidence_links(token);

ALTER TABLE public.evidence_links ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Same school only" ON public.evidence_links;
CREATE POLICY "Same school only" ON public.evidence_links
  AS RESTRICTIVE
  FOR ALL
  TO authenticated
  USING (
    public.is_platform_admin(auth.uid())
    OR (
      school_id = public.current_school_id()
      AND public.school_is_active(school_id)
    )
  )
  WITH CHECK (
    public.is_platform_admin(auth.uid())
    OR (
      school_id = public.current_school_id()
      AND public.school_is_active(school_id)
    )
  );

DROP POLICY IF EXISTS "Staff can select evidence links" ON public.evidence_links;
CREATE POLICY "Staff can select evidence links"
  ON public.evidence_links
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.conduct_logs cl
      WHERE cl.id = evidence_links.conduct_log_id
        AND public.can_access_student(cl.student_id)
    )
  );

DROP POLICY IF EXISTS "Staff can insert evidence links" ON public.evidence_links;
CREATE POLICY "Staff can insert evidence links"
  ON public.evidence_links
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.has_permission(auth.uid(), 'send_photos')
    AND EXISTS (
      SELECT 1
      FROM public.conduct_logs cl
      WHERE cl.id = evidence_links.conduct_log_id
        AND public.can_access_student(cl.student_id)
    )
  );

GRANT SELECT, INSERT ON public.evidence_links TO authenticated;
GRANT ALL ON public.evidence_links TO service_role;
