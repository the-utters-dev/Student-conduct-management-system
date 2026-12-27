-- P5: Evidence photos for conduct logs.
-- Run manually in Supabase SQL Editor. Idempotent (safe to re-run).

ALTER TABLE public.school_settings
  ADD COLUMN IF NOT EXISTS photos_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS photo_link_days integer NOT NULL DEFAULT 7
    CHECK (photo_link_days BETWEEN 1 AND 30);

CREATE TABLE IF NOT EXISTS public.conduct_log_photos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL DEFAULT public.current_school_id()
    REFERENCES public.schools(id) ON DELETE CASCADE,
  conduct_log_id uuid NOT NULL REFERENCES public.conduct_logs(id) ON DELETE CASCADE,
  storage_path text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES auth.users(id)
);

CREATE INDEX IF NOT EXISTS idx_conduct_log_photos_school
  ON public.conduct_log_photos(school_id);
CREATE INDEX IF NOT EXISTS idx_conduct_log_photos_log
  ON public.conduct_log_photos(conduct_log_id);

ALTER TABLE public.conduct_log_photos ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Same school only" ON public.conduct_log_photos;
CREATE POLICY "Same school only" ON public.conduct_log_photos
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

DROP POLICY IF EXISTS "Staff can select conduct photos" ON public.conduct_log_photos;
CREATE POLICY "Staff can select conduct photos"
  ON public.conduct_log_photos
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.conduct_logs cl
      WHERE cl.id = conduct_log_photos.conduct_log_id
        AND public.can_access_student(cl.student_id)
    )
  );

DROP POLICY IF EXISTS "Staff with send_photos can insert conduct photos" ON public.conduct_log_photos;
CREATE POLICY "Staff with send_photos can insert conduct photos"
  ON public.conduct_log_photos
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.has_permission(auth.uid(), 'send_photos')
    AND EXISTS (
      SELECT 1
      FROM public.conduct_logs cl
      WHERE cl.id = conduct_log_photos.conduct_log_id
        AND public.can_access_student(cl.student_id)
    )
  );

GRANT SELECT, INSERT ON public.conduct_log_photos TO authenticated;
GRANT ALL ON public.conduct_log_photos TO service_role;
