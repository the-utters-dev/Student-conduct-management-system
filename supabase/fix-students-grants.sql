-- Fix live Students permission errors
-- Run manually in Supabase SQL Editor. Safe to re-run.

DO $$
BEGIN
  IF to_regclass('public.students') IS NULL THEN
    RAISE EXCEPTION 'public.students does not exist';
  END IF;
END $$;

ALTER TABLE public.students
  ADD COLUMN IF NOT EXISTS school_id uuid REFERENCES public.schools(id);

ALTER TABLE public.students
  ALTER COLUMN school_id SET DEFAULT public.current_school_id();

CREATE INDEX IF NOT EXISTS students_school_id_idx
  ON public.students(school_id);

GRANT USAGE ON SCHEMA public TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.students TO authenticated;
GRANT ALL ON TABLE public.students TO service_role;

ALTER TABLE public.students ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Same school only" ON public.students;
DROP POLICY IF EXISTS "Students are school scoped" ON public.students;

CREATE POLICY "Same school only"
  ON public.students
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

DO $$
DECLARE
  missing_grant text;
  policy_count integer;
BEGIN
  FOREACH missing_grant IN ARRAY ARRAY['SELECT','INSERT','UPDATE','DELETE']
  LOOP
    IF NOT has_table_privilege('authenticated', 'public.students', missing_grant) THEN
      RAISE EXCEPTION 'Missing authenticated % privilege on public.students', missing_grant;
    END IF;
  END LOOP;

  SELECT count(*) INTO policy_count
  FROM pg_policies
  WHERE schemaname = 'public'
    AND tablename = 'students'
    AND policyname = 'Same school only';

  IF policy_count <> 1 THEN
    RAISE EXCEPTION 'Missing Same school only RLS policy on public.students';
  END IF;
END $$;
