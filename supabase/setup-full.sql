-- SCDMS: Complete Database Setup (idempotent)
-- Rebuilt baseline: migrations first, then standalone/manual fix packs in deterministic dependency order.
-- Safe for manual execution in Supabase SQL Editor. NOT executed by this repository task.

-- SCDMS: Complete Database Setup (idempotent)
-- Rebuilt baseline: migrations first, then standalone/manual fix packs in deterministic dependency order.
-- Safe for manual execution in Supabase SQL Editor. NOT executed by this repository task.

-- SCDMS: Complete Database Setup (idempotent)
-- This file contains all helper functions and core schema definitions
-- Safe to run multiple times. Run this before any phase/feature-specific scripts.

-- =============================================================================
-- HELPER FUNCTIONS (must be defined before use in RLS policies)
-- =============================================================================

-- Get current user's school_id
CREATE OR REPLACE FUNCTION public.current_school_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT school_id FROM public.profiles WHERE id = auth.uid();
$$;

COMMENT ON FUNCTION public.current_school_id IS 'Get the school_id of the current authenticated user';

-- Check if user is a platform admin
CREATE OR REPLACE FUNCTION public.is_platform_admin(_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = _user_id
      AND role = 'system_admin'
  );
$$;

COMMENT ON FUNCTION public.is_platform_admin IS 'Check if a user is a platform administrator';

-- Check if school is active
CREATE OR REPLACE FUNCTION public.school_is_active(_school_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.schools
    WHERE id = _school_id
      AND status = 'active'
  );
$$;

COMMENT ON FUNCTION public.school_is_active IS 'Check if a school is currently active';

-- Check if user has a specific role
CREATE OR REPLACE FUNCTION public.has_school_role(_user_id uuid, _role text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = _user_id
      AND role::text = _role
  );
$$;

COMMENT ON FUNCTION public.has_school_role IS 'Check if a user has a specific role';

-- Check if user is a school director
CREATE OR REPLACE FUNCTION public.is_school_director(_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = _user_id
      AND role IN ('school_director', 'school_leader')  -- legacy for safety
  );
$$;

COMMENT ON FUNCTION public.is_school_director IS 'Check if a user is a school director';

-- Check if user is discipline staff
CREATE OR REPLACE FUNCTION public.is_discipline_staff(_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = _user_id
      AND role IN ('master_of_discipline', 'matron', 'patron', 'school_director', 'system_admin',
                   'discipline_admin')  -- legacy for safety
  );
$$;

COMMENT ON FUNCTION public.is_discipline_staff IS 'Check if a user is discipline staff';

-- Check if user has a specific permission
CREATE OR REPLACE FUNCTION public.has_permission(_user_id uuid, _permission_key text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  user_school_id uuid;
  user_role text;
  school_permissions jsonb;
  role_permissions jsonb;
BEGIN
  -- Platform admin and school director always have all permissions
  IF public.is_platform_admin(_user_id) OR public.is_school_director(_user_id) THEN
    RETURN true;
  END IF;

  -- Get user's school
  SELECT school_id INTO user_school_id FROM public.profiles WHERE id = _user_id;
  IF user_school_id IS NULL THEN
    RETURN false;
  END IF;

  -- Get user's primary discipline role (matron, patron, master_of_discipline)
  SELECT role::text INTO user_role
  FROM public.user_roles
  WHERE user_id = _user_id
    AND role IN ('master_of_discipline', 'matron', 'patron')
  LIMIT 1;

  IF user_role IS NULL THEN
    RETURN false;
  END IF;

  -- Get school's permissions
  SELECT permissions INTO school_permissions
  FROM public.school_settings
  WHERE school_id = user_school_id;

  IF school_permissions IS NULL THEN
    -- No permissions configured, use defaults
    RETURN CASE user_role
      WHEN 'master_of_discipline' THEN _permission_key IN ('delete_students', 'manage_offences', 'view_audit_logs', 'view_reports', 'message_parents', 'send_photos', 'manage_terms', 'school_wide_entries')
      WHEN 'matron' THEN _permission_key IN ('view_reports', 'message_parents', 'send_photos')
      WHEN 'patron' THEN _permission_key IN ('view_reports', 'message_parents', 'send_photos')
      ELSE false
    END;
  END IF;

  -- Get role-specific permissions
  role_permissions := school_permissions -> user_role;
  IF role_permissions IS NULL THEN
    RETURN false;
  END IF;

  -- Check the specific permission
  RETURN COALESCE((role_permissions ->> _permission_key)::boolean, false);
END;
$$;

COMMENT ON FUNCTION public.has_permission IS 'Check if a user has a specific permission based on their role and school settings';

-- Automatically update updated_at timestamp on row updates
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.set_updated_at IS 'Automatically update updated_at timestamp on row updates';

-- Generic audit_log trigger function
CREATE OR REPLACE FUNCTION public.audit_log()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  school_id_val uuid;
  action_val text;
  details_val jsonb;
BEGIN
  -- Determine school_id from NEW or OLD record
  IF TG_OP = 'DELETE' THEN
    school_id_val := OLD.school_id;
  ELSE
    school_id_val := NEW.school_id;
  END IF;

  -- Determine action
  action_val := lower(TG_OP) || '_' || TG_TABLE_NAME;

  -- Build details JSON
  IF TG_OP = 'DELETE' THEN
    details_val := jsonb_build_object(
      'operation', TG_OP,
      'table', TG_TABLE_NAME,
      'old', to_jsonb(OLD)
    );
  ELSIF TG_OP = 'UPDATE' THEN
    details_val := jsonb_build_object(
      'operation', TG_OP,
      'table', TG_TABLE_NAME,
      'old', to_jsonb(OLD),
      'new', to_jsonb(NEW)
    );
  ELSE -- INSERT
    details_val := jsonb_build_object(
      'operation', TG_OP,
      'table', TG_TABLE_NAME,
      'new', to_jsonb(NEW)
    );
  END IF;

  -- Insert audit log
  INSERT INTO public.audit_logs (school_id, user_id, action, details)
  VALUES (school_id_val, auth.uid(), action_val, details_val);

  -- Return appropriate record
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  ELSE
    RETURN NEW;
  END IF;
END;
$$;

COMMENT ON FUNCTION public.audit_log IS 'Generic trigger function for audit logging';

-- =============================================================================
-- GRANT PERMISSIONS ON HELPER FUNCTIONS
-- =============================================================================

REVOKE EXECUTE ON FUNCTION public.current_school_id() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.is_platform_admin(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.school_is_active(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.has_school_role(uuid, text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.is_school_director(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.is_discipline_staff(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.has_permission(uuid, text) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.current_school_id() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_platform_admin(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.school_is_active(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.has_school_role(uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_school_director(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_discipline_staff(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.has_permission(uuid, text) TO authenticated, service_role;

-- =============================================================================
-- Summary
-- =============================================================================
-- This script defines all core helper functions used throughout the database:
-- 1. current_school_id() - Get current user's school
-- 2. is_platform_admin() - Check if user is system_admin
-- 3. school_is_active() - Check if school status is active
-- 4. has_school_role() - Check if user has a specific role
-- 5. is_school_director() - Check if user is school director
-- 6. is_discipline_staff() - Check if user is discipline staff
-- 7. has_permission() - Check user permissions based on school settings
-- 8. audit_log() - Generic audit logging trigger function
--
-- All functions are idempotent and safe to run multiple times.

-- =============================================================================
-- MERGED MIGRATION BASELINE (chronological)
-- =============================================================================


-- FROM 20260922115050_db642780-5a2a-476f-a556-3d85bf4be1f2.sql
-- ROLES ------------------------------------------------------------------
DO $$
BEGIN
  CREATE TYPE public.app_role AS ENUM ('discipline_admin', 'school_leader', 'system_admin');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL DEFAULT '',
  email TEXT,
  job_title TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.profiles TO authenticated;
GRANT ALL ON public.profiles TO service_role;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.user_roles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role public.app_role NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, role)
);
GRANT SELECT ON public.user_roles TO authenticated;
GRANT ALL ON public.user_roles TO service_role;
ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.has_role(_user_id UUID, _role public.app_role)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = _role);
$$;

CREATE OR REPLACE FUNCTION public.is_discipline_staff(_user_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = _user_id AND role IN ('discipline_admin', 'system_admin')
  );
$$;

DROP POLICY IF EXISTS "Users can view their own profile" ON public.profiles;
CREATE POLICY "Users can view their own profile" ON public.profiles
  FOR SELECT TO authenticated USING (auth.uid() = id OR public.has_role(auth.uid(), 'system_admin'));
DROP POLICY IF EXISTS "Users can update their own profile" ON public.profiles;
CREATE POLICY "Users can update their own profile" ON public.profiles
  FOR UPDATE TO authenticated USING (auth.uid() = id) WITH CHECK (auth.uid() = id);
DROP POLICY IF EXISTS "Users can insert their own profile" ON public.profiles;
CREATE POLICY "Users can insert their own profile" ON public.profiles
  FOR INSERT TO authenticated WITH CHECK (auth.uid() = id);

DROP POLICY IF EXISTS "Users can view their own roles" ON public.user_roles;
CREATE POLICY "Users can view their own roles" ON public.user_roles
  FOR SELECT TO authenticated USING (auth.uid() = user_id OR public.has_role(auth.uid(), 'system_admin'));

-- TIMESTAMP TRIGGER -------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_updated_at_column()
RETURNS TRIGGER LANGUAGE plpgsql SET search_path = public AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END; $$;

DROP TRIGGER IF EXISTS update_profiles_updated_at ON public.profiles;
CREATE TRIGGER update_profiles_updated_at BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- NEW USER HOOK ----------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO public.profiles (id, full_name, email)
  VALUES (NEW.id, COALESCE(NEW.raw_user_meta_data ->> 'full_name', ''), NEW.email)
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END; $$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- ACADEMIC TERMS ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.academic_terms (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  starting_marks INTEGER NOT NULL DEFAULT 40,
  is_active BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.academic_terms TO authenticated;
GRANT ALL ON public.academic_terms TO service_role;
ALTER TABLE public.academic_terms ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Staff can view terms" ON public.academic_terms;
CREATE POLICY "Staff can view terms" ON public.academic_terms
  FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS "Discipline staff manage terms" ON public.academic_terms;
CREATE POLICY "Discipline staff manage terms" ON public.academic_terms
  FOR ALL TO authenticated USING (public.is_discipline_staff(auth.uid()))
  WITH CHECK (public.is_discipline_staff(auth.uid()));
DROP TRIGGER IF EXISTS update_academic_terms_updated_at ON public.academic_terms;
CREATE TRIGGER update_academic_terms_updated_at BEFORE UPDATE ON public.academic_terms
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- STUDENTS ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.students (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  admission_no TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  class_name TEXT NOT NULL,
  house TEXT,
  gender TEXT,
  parent_name TEXT,
  parent_phone TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.students TO authenticated;
GRANT ALL ON public.students TO service_role;
ALTER TABLE public.students ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Staff can view students" ON public.students;
CREATE POLICY "Staff can view students" ON public.students
  FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS "Discipline staff manage students" ON public.students;
CREATE POLICY "Discipline staff manage students" ON public.students
  FOR ALL TO authenticated USING (public.is_discipline_staff(auth.uid()))
  WITH CHECK (public.is_discipline_staff(auth.uid()));
DROP TRIGGER IF EXISTS update_students_updated_at ON public.students;
CREATE TRIGGER update_students_updated_at BEFORE UPDATE ON public.students
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- OFFENSES CATALOG -------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.offenses_catalog (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'minor',
  marks_deducted INTEGER NOT NULL DEFAULT 1,
  description TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.offenses_catalog TO authenticated;
GRANT ALL ON public.offenses_catalog TO service_role;
ALTER TABLE public.offenses_catalog ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Staff can view offenses" ON public.offenses_catalog;
CREATE POLICY "Staff can view offenses" ON public.offenses_catalog
  FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS "Discipline staff manage offenses" ON public.offenses_catalog;
CREATE POLICY "Discipline staff manage offenses" ON public.offenses_catalog
  FOR ALL TO authenticated USING (public.is_discipline_staff(auth.uid()))
  WITH CHECK (public.is_discipline_staff(auth.uid()));
DROP TRIGGER IF EXISTS update_offenses_catalog_updated_at ON public.offenses_catalog;
CREATE TRIGGER update_offenses_catalog_updated_at BEFORE UPDATE ON public.offenses_catalog
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- CONDUCT LOGS -----------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.conduct_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id UUID NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  term_id UUID NOT NULL REFERENCES public.academic_terms(id) ON DELETE RESTRICT,
  offense_id UUID REFERENCES public.offenses_catalog(id) ON DELETE SET NULL,
  entry_type TEXT NOT NULL DEFAULT 'deduction',
  marks INTEGER NOT NULL,
  reason TEXT,
  occurred_on DATE NOT NULL DEFAULT CURRENT_DATE,
  recorded_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT conduct_logs_entry_type_check CHECK (entry_type IN ('deduction', 'restoration')),
  CONSTRAINT conduct_logs_marks_check CHECK (marks > 0)
);
CREATE INDEX IF NOT EXISTS conduct_logs_student_term_idx ON public.conduct_logs (student_id, term_id);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.conduct_logs TO authenticated;
GRANT ALL ON public.conduct_logs TO service_role;
ALTER TABLE public.conduct_logs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Staff can view conduct logs" ON public.conduct_logs;
CREATE POLICY "Staff can view conduct logs" ON public.conduct_logs
  FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS "Discipline staff record conduct logs" ON public.conduct_logs;
CREATE POLICY "Discipline staff record conduct logs" ON public.conduct_logs
  FOR INSERT TO authenticated WITH CHECK (public.is_discipline_staff(auth.uid()));
DROP POLICY IF EXISTS "System admins update conduct logs" ON public.conduct_logs;
CREATE POLICY "System admins update conduct logs" ON public.conduct_logs
  FOR UPDATE TO authenticated USING (public.has_role(auth.uid(), 'system_admin'))
  WITH CHECK (public.has_role(auth.uid(), 'system_admin'));
DROP POLICY IF EXISTS "System admins delete conduct logs" ON public.conduct_logs;
CREATE POLICY "System admins delete conduct logs" ON public.conduct_logs
  FOR DELETE TO authenticated USING (public.has_role(auth.uid(), 'system_admin'));
DROP TRIGGER IF EXISTS update_conduct_logs_updated_at ON public.conduct_logs;
CREATE TRIGGER update_conduct_logs_updated_at BEFORE UPDATE ON public.conduct_logs
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- BALANCES VIEW ----------------------------------------------------------
CREATE OR REPLACE VIEW public.student_conduct_balances
WITH (security_invoker = true) AS
SELECT
  s.id AS student_id,
  s.admission_no,
  s.full_name,
  s.class_name,
  s.house,
  s.parent_phone,
  t.id AS term_id,
  t.name AS term_name,
  t.starting_marks,
  COALESCE(SUM(CASE WHEN l.entry_type = 'deduction' THEN l.marks ELSE 0 END), 0)::int AS marks_deducted,
  COALESCE(SUM(CASE WHEN l.entry_type = 'restoration' THEN l.marks ELSE 0 END), 0)::int AS marks_restored,
  GREATEST(
    t.starting_marks
      - COALESCE(SUM(CASE WHEN l.entry_type = 'deduction' THEN l.marks ELSE 0 END), 0)
      + COALESCE(SUM(CASE WHEN l.entry_type = 'restoration' THEN l.marks ELSE 0 END), 0),
    0
  )::int AS current_marks,
  COUNT(l.id)::int AS entries_count
FROM public.students s
CROSS JOIN public.academic_terms t
LEFT JOIN public.conduct_logs l ON l.student_id = s.id AND l.term_id = t.id
WHERE t.is_active = true
GROUP BY s.id, s.admission_no, s.full_name, s.class_name, s.house, s.parent_phone, t.id, t.name, t.starting_marks;

GRANT SELECT ON public.student_conduct_balances TO authenticated;
GRANT ALL ON public.student_conduct_balances TO service_role;

-- SEED DATA --------------------------------------------------------------
INSERT INTO public.academic_terms (name, start_date, end_date, starting_marks, is_active)
SELECT 'Term 3 2026', '2026-09-01', '2026-12-04', 40, true
WHERE NOT EXISTS (SELECT 1 FROM public.academic_terms WHERE name = 'Term 3 2026');

INSERT INTO public.offenses_catalog (code, title, category, severity, marks_deducted, description) VALUES
('OFF-001', 'Classroom disruption', 'Disruption', 'minor', 2, 'Talking, noise or distracting others during a lesson'),
('OFF-002', 'Improper uniform', 'Uniform', 'minor', 1, 'Incomplete or incorrect school uniform'),
('OFF-003', 'Late arrival', 'Lateness', 'minor', 1, 'Arriving late to school or to a lesson'),
('OFF-004', 'Disrespect to staff', 'Respect', 'major', 5, 'Rude or defiant behaviour towards a staff member'),
('OFF-005', 'Bullying', 'Respect', 'severe', 8, 'Verbal or physical bullying of another student'),
('OFF-006', 'Missing assignment', 'Academic', 'minor', 2, 'Failure to submit required work on time'),
('OFF-007', 'Leaving campus without permission', 'Safety', 'major', 6, 'Unauthorised absence from school grounds')
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.students (admission_no, full_name, class_name, house, gender, parent_name, parent_phone) VALUES
('NA-1001', 'Jordan Okafor', 'Year 10B', 'Kestrel', 'male', 'Ada Okafor', '+254700111201'),
('NA-1002', 'Priya Raman', 'Year 11A', 'Falcon', 'female', 'Suresh Raman', '+254700111202'),
('NA-1003', 'Marcus Cole', 'Year 9C', 'Heron', 'male', 'Diane Cole', '+254700111203'),
('NA-1004', 'Amina Yusuf', 'Year 10B', 'Falcon', 'female', 'Hassan Yusuf', '+254700111204'),
('NA-1005', 'Ethan Mwangi', 'Year 12A', 'Kestrel', 'male', 'Grace Mwangi', '+254700111205'),
('NA-1006', 'Lerato Dube', 'Year 9A', 'Heron', 'female', 'Thabo Dube', '+254700111206'),
('NA-1007', 'Samuel Otieno', 'Year 11C', 'Osprey', 'male', 'Mary Otieno', '+254700111207'),
('NA-1008', 'Chloe Bennett', 'Year 10A', 'Osprey', 'female', 'Paul Bennett', '+254700111208'),
('NA-1009', 'Nadia Farah', 'Year 12B', 'Falcon', 'female', 'Omar Farah', '+254700111209'),
('NA-1010', 'Tobias Nkemdirim', 'Year 9B', 'Kestrel', 'male', 'Ijeoma Nkemdirim', '+254700111210');

INSERT INTO public.conduct_logs (student_id, term_id, offense_id, entry_type, marks, reason, occurred_on)
SELECT s.id, t.id, o.id, 'deduction', o.marks_deducted, o.title || ' recorded by duty patron', CURRENT_DATE - 3
FROM public.students s
CROSS JOIN (SELECT id FROM public.academic_terms WHERE is_active LIMIT 1) t
JOIN public.offenses_catalog o ON o.code = 'OFF-001'
WHERE s.admission_no IN ('NA-1001', 'NA-1004', 'NA-1007');

INSERT INTO public.conduct_logs (student_id, term_id, offense_id, entry_type, marks, reason, occurred_on)
SELECT s.id, t.id, o.id, 'deduction', o.marks_deducted, o.title || ' recorded at morning assembly', CURRENT_DATE - 1
FROM public.students s
CROSS JOIN (SELECT id FROM public.academic_terms WHERE is_active LIMIT 1) t
JOIN public.offenses_catalog o ON o.code = 'OFF-002'
WHERE s.admission_no IN ('NA-1002', 'NA-1009');

INSERT INTO public.conduct_logs (student_id, term_id, offense_id, entry_type, marks, reason, occurred_on)
SELECT s.id, t.id, NULL, 'restoration', 2, 'Completed restorative conversation and community service', CURRENT_DATE
FROM public.students s
CROSS JOIN (SELECT id FROM public.academic_terms WHERE is_active LIMIT 1) t
WHERE s.admission_no IN ('NA-1003', 'NA-1001');


-- FROM 20260922115107_ed66648a-f76f-472c-ad69-4c1d18b3e9fc.sql
REVOKE ALL ON FUNCTION public.handle_new_user() FROM anon, authenticated;
REVOKE ALL ON FUNCTION public.update_updated_at_column() FROM anon, authenticated;
REVOKE ALL ON FUNCTION public.has_role(uuid, public.app_role) FROM anon;
REVOKE ALL ON FUNCTION public.is_discipline_staff(uuid) FROM anon;


-- FROM 20260922115118_ae7015b0-90b5-436a-bc28-a998e00b2970.sql
REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.update_updated_at_column() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.has_role(uuid, public.app_role) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_discipline_staff(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.has_role(uuid, public.app_role) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_discipline_staff(uuid) TO authenticated, service_role;


-- FROM 20260922115229_3d3596ac-3a1f-4956-b060-2fb8cf782c7b.sql
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  requested TEXT := COALESCE(NEW.raw_user_meta_data ->> 'user_role', 'school_leader');
  resolved public.app_role;
BEGIN
  INSERT INTO public.profiles (id, full_name, email, job_title)
  VALUES (
    NEW.id,
    COALESCE(NEW.raw_user_meta_data ->> 'full_name', ''),
    NEW.email,
    NEW.raw_user_meta_data ->> 'job_title'
  )
  ON CONFLICT (id) DO NOTHING;

  resolved := CASE
    WHEN requested = 'discipline_admin' THEN 'discipline_admin'::public.app_role
    ELSE 'school_leader'::public.app_role
  END;

  INSERT INTO public.user_roles (user_id, role)
  VALUES (NEW.id, resolved)
  ON CONFLICT (user_id, role) DO NOTHING;

  RETURN NEW;
END; $$;

REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;


-- FROM 20260922122506_dcc9a9fc-38f3-40de-ba3c-5f47802367e8.sql
CREATE TABLE IF NOT EXISTS public.notification_logs (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  conduct_log_id UUID REFERENCES public.conduct_logs(id) ON DELETE SET NULL,
  student_id UUID REFERENCES public.students(id) ON DELETE SET NULL,
  recipient_phone TEXT,
  message_body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','failed','skipped')),
  error_message TEXT,
  sent_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE ON public.notification_logs TO authenticated;
GRANT ALL ON public.notification_logs TO service_role;
ALTER TABLE public.notification_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Staff can view notifications" ON public.notification_logs;
CREATE POLICY "Staff can view notifications" ON public.notification_logs
  FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL);
DROP POLICY IF EXISTS "Discipline staff can queue notifications" ON public.notification_logs;
CREATE POLICY "Discipline staff can queue notifications" ON public.notification_logs
  FOR INSERT TO authenticated WITH CHECK (public.is_discipline_staff(auth.uid()));
DROP POLICY IF EXISTS "System admins can update notifications" ON public.notification_logs;
CREATE POLICY "System admins can update notifications" ON public.notification_logs
  FOR UPDATE TO authenticated USING (public.has_role(auth.uid(), 'system_admin'));

CREATE INDEX IF NOT EXISTS idx_notification_logs_status ON public.notification_logs(status, created_at DESC);

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id UUID,
  payload JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT ON public.audit_logs TO authenticated;
GRANT ALL ON public.audit_logs TO service_role;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Staff can view audit logs" ON public.audit_logs;
CREATE POLICY "Staff can view audit logs" ON public.audit_logs
  FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL);
DROP POLICY IF EXISTS "Users can record their own audit entries" ON public.audit_logs;
CREATE POLICY "Users can record their own audit entries" ON public.audit_logs
  FOR INSERT TO authenticated WITH CHECK (user_id = auth.uid());

CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON public.audit_logs(created_at DESC);


-- FROM 20260928152304_595f423f-8c9a-48bb-b397-9172423b7d89.sql
CREATE OR REPLACE FUNCTION public.is_audit_viewer(_user_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role IN ('school_leader','system_admin'));
$$;
REVOKE EXECUTE ON FUNCTION public.is_audit_viewer(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_audit_viewer(uuid) TO authenticated, service_role;

DROP POLICY IF EXISTS "Staff can view audit logs" ON public.audit_logs;
DROP POLICY IF EXISTS "Leaders and admins view audit logs" ON public.audit_logs;
CREATE POLICY "Leaders and admins view audit logs" ON public.audit_logs FOR SELECT TO authenticated USING (public.is_audit_viewer(auth.uid()));

DROP POLICY IF EXISTS "Audit viewers can view staff profiles" ON public.profiles;
CREATE POLICY "Audit viewers can view staff profiles" ON public.profiles FOR SELECT TO authenticated USING (public.is_audit_viewer(auth.uid()));
DROP POLICY IF EXISTS "Audit viewers can view staff roles" ON public.user_roles;
CREATE POLICY "Audit viewers can view staff roles" ON public.user_roles FOR SELECT TO authenticated USING (public.is_audit_viewer(auth.uid()));


-- FROM 20261006115235_36aeedd7-6cbc-418f-8293-7a42b7d20335.sql
CREATE OR REPLACE FUNCTION public.is_staff(_user_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id);
$$;
REVOKE EXECUTE ON FUNCTION public.is_staff(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_staff(uuid) TO authenticated, service_role;

DROP POLICY IF EXISTS "Staff can view notifications" ON public.notification_logs;
DROP POLICY IF EXISTS "Staff can view notifications" ON public.notification_logs;
CREATE POLICY "Staff can view notifications" ON public.notification_logs FOR SELECT TO authenticated USING (public.is_staff(auth.uid()));
DROP POLICY IF EXISTS "Staff can view students" ON public.students;
DROP POLICY IF EXISTS "Staff can view students" ON public.students;
CREATE POLICY "Staff can view students" ON public.students FOR SELECT TO authenticated USING (public.is_staff(auth.uid()));
DROP POLICY IF EXISTS "Staff can view conduct logs" ON public.conduct_logs;
DROP POLICY IF EXISTS "Staff can view conduct logs" ON public.conduct_logs;
CREATE POLICY "Staff can view conduct logs" ON public.conduct_logs FOR SELECT TO authenticated USING (public.is_staff(auth.uid()));
DROP POLICY IF EXISTS "Staff can view offenses" ON public.offenses_catalog;
DROP POLICY IF EXISTS "Staff can view offenses" ON public.offenses_catalog;
CREATE POLICY "Staff can view offenses" ON public.offenses_catalog FOR SELECT TO authenticated USING (public.is_staff(auth.uid()));
DROP POLICY IF EXISTS "Staff can view terms" ON public.academic_terms;
DROP POLICY IF EXISTS "Staff can view terms" ON public.academic_terms;
CREATE POLICY "Staff can view terms" ON public.academic_terms FOR SELECT TO authenticated USING (public.is_staff(auth.uid()));


-- FROM 20261006115246_1cad7ceb-4710-44a5-a437-1cb37cbfb389.sql
CREATE OR REPLACE FUNCTION public.is_staff(_user_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id);
$$;


-- FROM 20261006153129_a756c952-2afc-45b0-8571-ad4eeaebd03a.sql
ALTER TABLE public.students
  ADD COLUMN IF NOT EXISTS first_name text,
  ADD COLUMN IF NOT EXISTS last_name text,
  ADD COLUMN IF NOT EXISTS date_of_birth date,
  ADD COLUMN IF NOT EXISTS district text,
  ADD COLUMN IF NOT EXISTS sector text,
  ADD COLUMN IF NOT EXISTS cell text,
  ADD COLUMN IF NOT EXISTS class_level text,
  ADD COLUMN IF NOT EXISTS stream text;

DROP POLICY IF EXISTS "Leaders and admins delete students" ON public.students;
CREATE POLICY "Leaders and admins delete students" ON public.students FOR DELETE TO authenticated
  USING (public.has_role(auth.uid(), 'school_leader') OR public.has_role(auth.uid(), 'system_admin') OR public.is_discipline_staff(auth.uid()));

ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS avatar_url text;

CREATE TABLE IF NOT EXISTS public.school_settings (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  school_name text NOT NULL DEFAULT 'Northfield Academy',
  logo_url text,
  academic_year text NOT NULL DEFAULT '2026/2027',
  critical_threshold integer NOT NULL DEFAULT 20,
  warning_threshold integer NOT NULL DEFAULT 30,
  notify_on_threshold boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, UPDATE ON public.school_settings TO authenticated;
GRANT ALL ON public.school_settings TO service_role;
ALTER TABLE public.school_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Staff view school settings" ON public.school_settings;
CREATE POLICY "Staff view school settings" ON public.school_settings FOR SELECT TO authenticated USING (public.is_staff(auth.uid()));
DROP POLICY IF EXISTS "Leaders and admins update school settings" ON public.school_settings;
CREATE POLICY "Leaders and admins update school settings" ON public.school_settings FOR UPDATE TO authenticated
  USING (public.has_role(auth.uid(), 'school_leader') OR public.has_role(auth.uid(), 'system_admin'))
  WITH CHECK (public.has_role(auth.uid(), 'school_leader') OR public.has_role(auth.uid(), 'system_admin'));
DROP TRIGGER IF EXISTS update_school_settings_updated_at ON public.school_settings;
CREATE TRIGGER update_school_settings_updated_at BEFORE UPDATE ON public.school_settings FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
INSERT INTO public.school_settings (id) VALUES (1) ON CONFLICT DO NOTHING;


-- FROM 20261011130000_conduct_evidence.sql
ALTER TABLE public.conduct_logs
  ADD COLUMN IF NOT EXISTS evidence_path text;

ALTER TABLE public.notification_logs
  ADD COLUMN IF NOT EXISTS evidence_image_url text;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'conduct-evidence',
  'conduct-evidence',
  false,
  5242880,
  ARRAY['image/jpeg', 'image/png']
)
ON CONFLICT (id) DO UPDATE
SET public = false,
    file_size_limit = 5242880,
    allowed_mime_types = ARRAY['image/jpeg', 'image/png'];

DROP POLICY IF EXISTS "Discipline staff upload school conduct evidence" ON storage.objects;
CREATE POLICY "Discipline staff upload school conduct evidence"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'conduct-evidence'
    AND public.is_discipline_staff(auth.uid())
    AND (storage.foldername(name))[1] = public.current_school_id()::text
  );

DROP POLICY IF EXISTS "Staff read school conduct evidence" ON storage.objects;
CREATE POLICY "Staff read school conduct evidence"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'conduct-evidence'
    AND public.is_staff(auth.uid())
    AND (storage.foldername(name))[1] = public.current_school_id()::text
  );

DROP POLICY IF EXISTS "Discipline staff delete school conduct evidence" ON storage.objects;
CREATE POLICY "Discipline staff delete school conduct evidence"
  ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'conduct-evidence'
    AND public.is_discipline_staff(auth.uid())
    AND (storage.foldername(name))[1] = public.current_school_id()::text
  );


-- FROM 20261011153000_conduct_evidence_url.sql
ALTER TABLE public.conduct_logs
  ADD COLUMN IF NOT EXISTS evidence_url text;


-- FROM 20261011174500_conduct_evidence_schema_cache.sql
ALTER TABLE public.conduct_logs
  ADD COLUMN IF NOT EXISTS evidence_path text,
  ADD COLUMN IF NOT EXISTS evidence_url text;

NOTIFY pgrst, 'reload schema';


-- =============================================================================
-- MERGED STANDALONE SQL PACKS (dependency order)
-- =============================================================================


-- =============================================================================
-- FROM phase2a-roles-enum.sql
-- =============================================================================
-- SCDMS: Phase 2a — Add new role enum values.
-- Run manually in Supabase SQL editor. Idempotent (safe to run twice).
-- IMPORTANT: Run this FIRST, then phase2b-roles.sql in a SEPARATE transaction.
-- PostgreSQL requires new enum values to be added in a separate transaction
-- from the one that uses them.

ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'school_director';
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'master_of_discipline';
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'matron';
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'patron';


-- =============================================================================
-- FROM phase2b-roles.sql
-- =============================================================================
-- SCDMS: Phase 2b — Role-Based Access Control for Rwandan schools.
-- Run manually in Supabase SQL editor AFTER phase2a-roles-enum.sql.
-- Idempotent (safe to run twice).
--
-- SUMMARY:
-- 1. Migrates existing users from old roles to new roles
-- 2. Updates helper functions for the new role structure
-- 3. Adds gender-based scope policies (matrons see only girls, patrons see only boys)
-- 4. Adds school_settings columns for custom role titles and permissions
-- 5. Implements permission-based access control
-- 6. Updates sign-up flow to require invitation for staff
-- 7. Adds audit logging for role and permission changes
-- 8. Makes system_admin a platform owner (no school_id required)

-- ==============================================================================
-- 1. MIGRATE EXISTING USERS TO NEW ROLES
-- ==============================================================================

-- Insert new role rows for users with old roles (preserving all data)
INSERT INTO public.user_roles (user_id, role)
SELECT user_id, 'school_director'::public.app_role
FROM public.user_roles
WHERE role = 'school_leader'
ON CONFLICT (user_id, role) DO NOTHING;

INSERT INTO public.user_roles (user_id, role)
SELECT user_id, 'master_of_discipline'::public.app_role
FROM public.user_roles
WHERE role = 'discipline_admin'
ON CONFLICT (user_id, role) DO NOTHING;

-- Delete old role rows (keeping enum values for backwards compatibility in helpers)
DELETE FROM public.user_roles WHERE role = 'school_leader';
DELETE FROM public.user_roles WHERE role = 'discipline_admin';

-- For system_admin users, set school_id to NULL (they are platform owners, not school staff)
UPDATE public.profiles
SET school_id = NULL
WHERE id IN (SELECT user_id FROM public.user_roles WHERE role = 'system_admin');

-- For system_admin users, remove any other roles they might have
DELETE FROM public.user_roles
WHERE user_id IN (SELECT user_id FROM public.user_roles WHERE role = 'system_admin')
  AND role <> 'system_admin';


-- ==============================================================================
-- 2. UPDATE HELPER FUNCTIONS
-- ==============================================================================

-- Update current_school_id to handle NULL for platform admins
CREATE OR REPLACE FUNCTION public.current_school_id()
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT school_id FROM public.profiles WHERE id = auth.uid();
$$;

-- is_platform_admin remains the same (already correct)
-- No changes needed

-- Update is_discipline_staff to include all discipline roles + legacy
CREATE OR REPLACE FUNCTION public.is_discipline_staff(_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = _user_id
      AND role IN ('master_of_discipline', 'matron', 'patron', 'school_director', 'system_admin',
                   'discipline_admin')  -- legacy for safety
  );
$$;

-- New: is_school_director
CREATE OR REPLACE FUNCTION public.is_school_director(_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = _user_id
      AND role IN ('school_director', 'school_leader')  -- legacy for safety
  );
$$;

REVOKE EXECUTE ON FUNCTION public.is_school_director(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_school_director(uuid) TO authenticated, service_role;

-- New: is_audit_viewer
CREATE OR REPLACE FUNCTION public.is_audit_viewer(_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = _user_id
      AND role IN ('school_director', 'master_of_discipline', 'system_admin')
  );
$$;

REVOKE EXECUTE ON FUNCTION public.is_audit_viewer(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_audit_viewer(uuid) TO authenticated, service_role;

-- New: staff_gender_scope - returns 'Female' for matrons only, 'Male' for patrons only, NULL otherwise
CREATE OR REPLACE FUNCTION public.staff_gender_scope(_user_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT CASE
    -- If user has matron role only (no other discipline roles), return 'Female'
    WHEN EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = 'matron')
     AND NOT EXISTS (
       SELECT 1 FROM public.user_roles
       WHERE user_id = _user_id
         AND role IN ('master_of_discipline', 'patron', 'school_director', 'system_admin')
     ) THEN 'Female'
    -- If user has patron role only (no other discipline roles), return 'Male'
    WHEN EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = 'patron')
     AND NOT EXISTS (
       SELECT 1 FROM public.user_roles
       WHERE user_id = _user_id
         AND role IN ('master_of_discipline', 'matron', 'school_director', 'system_admin')
     ) THEN 'Male'
    -- Otherwise NULL (whole school access)
    ELSE NULL
  END;
$$;

REVOKE EXECUTE ON FUNCTION public.staff_gender_scope(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.staff_gender_scope(uuid) TO authenticated, service_role;

-- New: can_access_student - checks if a student is visible to current user based on gender scope
-- SECURITY DEFINER so it can check the scope regardless of RLS
CREATE OR REPLACE FUNCTION public.can_access_student(_student_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  scope text;
  student_gender text;
BEGIN
  -- Platform admin can see everything
  IF public.is_platform_admin(auth.uid()) THEN
    RETURN true;
  END IF;

  -- Get caller's gender scope
  scope := public.staff_gender_scope(auth.uid());

  -- If no scope restriction (NULL), can see all students
  IF scope IS NULL THEN
    RETURN true;
  END IF;

  -- Get student's gender (use service role to bypass RLS during this check)
  SELECT gender INTO student_gender
  FROM public.students
  WHERE id = _student_id;

  -- If student has no gender or empty gender, visible to everyone (so no student is invisible)
  IF student_gender IS NULL OR student_gender = '' THEN
    RETURN true;
  END IF;

  -- Otherwise, must match scope
  RETURN student_gender = scope;
END $$;

REVOKE EXECUTE ON FUNCTION public.can_access_student(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_access_student(uuid) TO authenticated, service_role;


-- ==============================================================================
-- 3. ADD RESTRICTIVE GENDER SCOPE POLICIES
-- ==============================================================================

-- Students: restrict by gender scope
DROP POLICY IF EXISTS "Gender scope restriction" ON public.students;
CREATE POLICY "Gender scope restriction" ON public.students AS RESTRICTIVE
  FOR ALL TO authenticated
  USING (
    public.staff_gender_scope(auth.uid()) IS NULL
    OR gender IS NULL
    OR gender = ''
    OR gender = public.staff_gender_scope(auth.uid())
  );

-- Conduct logs: restrict by student access
DROP POLICY IF EXISTS "Gender scope restriction" ON public.conduct_logs;
CREATE POLICY "Gender scope restriction" ON public.conduct_logs AS RESTRICTIVE
  FOR ALL TO authenticated
  USING (public.can_access_student(student_id))
  WITH CHECK (public.can_access_student(student_id));

-- Notification logs: restrict by student access
DROP POLICY IF EXISTS "Gender scope restriction" ON public.notification_logs;
CREATE POLICY "Gender scope restriction" ON public.notification_logs AS RESTRICTIVE
  FOR ALL TO authenticated
  USING (public.can_access_student(student_id))
  WITH CHECK (public.can_access_student(student_id));

-- Note: student_conduct_balances view has security_invoker = true,
-- so it automatically respects the RLS policies on students and conduct_logs.
-- No additional changes needed for the view.


-- ==============================================================================
-- 4. UPDATE EXISTING POLICIES TO USE NEW HELPER FUNCTIONS
-- ==============================================================================

-- Find and update policies that check for school_leader or discipline_admin

-- Update promote_students_batch function
CREATE OR REPLACE FUNCTION public.promote_students_batch(
  p_from_year text,
  p_to_year text,
  p_items jsonb
)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  it jsonb;
  n integer := 0;
  caller_school_id uuid;
  student_school_id uuid;
  is_admin boolean;
BEGIN
  -- Check role authorization: school_director or system_admin
  IF NOT (public.is_school_director(auth.uid()) OR public.is_platform_admin(auth.uid())) THEN
    RAISE EXCEPTION 'Only school directors or platform administrators can run the rollover';
  END IF;

  -- Get caller's school and admin status
  caller_school_id := public.current_school_id();
  is_admin := public.is_platform_admin(auth.uid());

  -- Reject if caller's school is not active (unless platform admin)
  IF NOT is_admin AND NOT public.school_is_active(caller_school_id) THEN
    RAISE EXCEPTION 'Cannot perform rollover: your school is not active';
  END IF;

  -- Process each student
  FOR it IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    -- Get the student's school_id
    SELECT school_id INTO student_school_id
    FROM public.students
    WHERE id = (it->>'student_id')::uuid;

    -- Security check: student must belong to caller's school (unless platform admin)
    IF NOT is_admin AND (student_school_id IS NULL OR student_school_id <> caller_school_id) THEN
      RAISE EXCEPTION 'Access denied: student % does not belong to your school', it->>'student_id';
    END IF;

    -- Record history
    INSERT INTO public.student_academic_history (student_id, academic_year, grade_level, class_name, status)
    SELECT id, p_from_year, COALESCE(grade_level, class_level), class_name, status
    FROM public.students
    WHERE id = (it->>'student_id')::uuid;

    -- Update student
    UPDATE public.students SET
      academic_year = p_to_year,
      grade_level = COALESCE(it->>'grade_level', grade_level),
      class_level = COALESCE(it->>'grade_level', class_level),
      class_name = COALESCE(it->>'class_name', class_name),
      status = CASE it->>'action'
        WHEN 'graduate' THEN 'graduated'
        WHEN 'repeat' THEN 'repeating'
        ELSE 'active'
      END,
      is_active = (it->>'action') <> 'graduate'
    WHERE id = (it->>'student_id')::uuid;

    n := n + 1;
  END LOOP;

  RETURN n;
END $$;

-- Update school_settings policies
DROP POLICY IF EXISTS "Leaders manage school settings" ON public.school_settings;
CREATE POLICY "Leaders manage school settings" ON public.school_settings
  FOR UPDATE TO authenticated
  USING (
    (public.is_school_director(auth.uid()) OR public.is_platform_admin(auth.uid()))
    AND (public.is_platform_admin(auth.uid()) OR school_id = public.current_school_id())
  );

DROP POLICY IF EXISTS "Leaders insert school settings" ON public.school_settings;
CREATE POLICY "Leaders insert school settings" ON public.school_settings
  FOR INSERT TO authenticated
  WITH CHECK (
    (public.is_school_director(auth.uid()) OR public.is_platform_admin(auth.uid()))
    AND (public.is_platform_admin(auth.uid()) OR school_id = public.current_school_id())
  );


-- ==============================================================================
-- 5. ADD SCHOOL_SETTINGS COLUMNS FOR PERMISSIONS AND CUSTOM ROLE TITLES
-- ==============================================================================

-- Add role_titles column for custom display names
ALTER TABLE public.school_settings ADD COLUMN IF NOT EXISTS role_titles jsonb DEFAULT '{}'::jsonb;

-- Add permissions column with default permissions
ALTER TABLE public.school_settings ADD COLUMN IF NOT EXISTS permissions jsonb DEFAULT jsonb_build_object(
  'master_of_discipline', jsonb_build_object(
    'delete_students', true,
    'manage_offences', true,
    'view_audit_logs', true,
    'view_reports', true,
    'message_parents', true,
    'send_photos', true
  ),
  'matron', jsonb_build_object(
    'delete_students', false,
    'manage_offences', false,
    'view_audit_logs', false,
    'view_reports', true,
    'message_parents', true,
    'send_photos', true
  ),
  'patron', jsonb_build_object(
    'delete_students', false,
    'manage_offences', false,
    'view_audit_logs', false,
    'view_reports', true,
    'message_parents', true,
    'send_photos', true
  )
);

-- New: has_permission function - checks if user has a specific permission
CREATE OR REPLACE FUNCTION public.has_permission(_user_id uuid, _permission_key text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  user_school_id uuid;
  user_role text;
  school_permissions jsonb;
  role_permissions jsonb;
BEGIN
  -- Platform admin and school director always have all permissions
  IF public.is_platform_admin(_user_id) OR public.is_school_director(_user_id) THEN
    RETURN true;
  END IF;

  -- Get user's school
  SELECT school_id INTO user_school_id FROM public.profiles WHERE id = _user_id;
  IF user_school_id IS NULL THEN
    RETURN false;
  END IF;

  -- Get user's primary discipline role (matron, patron, master_of_discipline)
  SELECT role::text INTO user_role
  FROM public.user_roles
  WHERE user_id = _user_id
    AND role IN ('master_of_discipline', 'matron', 'patron')
  LIMIT 1;

  IF user_role IS NULL THEN
    RETURN false;
  END IF;

  -- Get school's permissions
  SELECT permissions INTO school_permissions
  FROM public.school_settings
  WHERE school_id = user_school_id;

  IF school_permissions IS NULL THEN
    -- No permissions configured, use defaults
    RETURN CASE user_role
      WHEN 'master_of_discipline' THEN true
      WHEN 'matron' THEN _permission_key IN ('view_reports', 'message_parents', 'send_photos')
      WHEN 'patron' THEN _permission_key IN ('view_reports', 'message_parents', 'send_photos')
      ELSE false
    END;
  END IF;

  -- Get role-specific permissions
  role_permissions := school_permissions -> user_role;
  IF role_permissions IS NULL THEN
    RETURN false;
  END IF;

  -- Check the specific permission
  RETURN COALESCE((role_permissions ->> _permission_key)::boolean, false);
END $$;

REVOKE EXECUTE ON FUNCTION public.has_permission(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_permission(uuid, text) TO authenticated, service_role;

-- Update DELETE policy on students to require delete_students permission
DROP POLICY IF EXISTS "Discipline staff manage students" ON public.students;
CREATE POLICY "Discipline staff can insert/update students" ON public.students
  FOR ALL TO authenticated
  USING (public.is_discipline_staff(auth.uid()))
  WITH CHECK (public.is_discipline_staff(auth.uid()));

DROP POLICY IF EXISTS "Permission required to delete students" ON public.students;
CREATE POLICY "Permission required to delete students" ON public.students
  FOR DELETE TO authenticated
  USING (
    public.is_platform_admin(auth.uid())
    OR public.is_school_director(auth.uid())
    OR public.has_permission(auth.uid(), 'delete_students')
  );

-- Update SELECT policy on audit_logs to require view_audit_logs permission
DROP POLICY IF EXISTS "Audit viewers can view logs" ON public.audit_logs;
CREATE POLICY "Audit viewers can view logs" ON public.audit_logs
  FOR SELECT TO authenticated
  USING (
    public.is_platform_admin(auth.uid())
    OR public.is_audit_viewer(auth.uid())
    OR public.has_permission(auth.uid(), 'view_audit_logs')
  );

-- Update manage_offences permission for offenses_catalog
DROP POLICY IF EXISTS "Discipline staff manage offenses" ON public.offenses_catalog;
CREATE POLICY "Authorized staff manage offenses" ON public.offenses_catalog
  FOR ALL TO authenticated
  USING (
    public.is_platform_admin(auth.uid())
    OR public.is_school_director(auth.uid())
    OR public.has_permission(auth.uid(), 'manage_offences')
  )
  WITH CHECK (
    public.is_platform_admin(auth.uid())
    OR public.is_school_director(auth.uid())
    OR public.has_permission(auth.uid(), 'manage_offences')
  );


-- ==============================================================================
-- 6. UPDATE SIGN-UP FLOW: NO ROLE/SCHOOL FOR SELF-SIGN-UPS
-- ==============================================================================

-- Update handle_new_user to NOT assign a role or school to self-sign-ups
-- Only invited users get their role from invite metadata
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  invited_role text;
BEGIN
  -- Create profile
  INSERT INTO public.profiles (id, full_name, email)
  VALUES (NEW.id, COALESCE(NEW.raw_user_meta_data ->> 'full_name', ''), NEW.email)
  ON CONFLICT (id) DO NOTHING;

  -- Check if this is an invited user (has role in metadata)
  invited_role := NEW.raw_user_meta_data ->> 'role';

  -- Only assign role if invited and role is a valid school role (never system_admin)
  IF invited_role IS NOT NULL
     AND invited_role IN ('school_director', 'master_of_discipline', 'matron', 'patron') THEN
    INSERT INTO public.user_roles (user_id, role)
    VALUES (NEW.id, invited_role::public.app_role)
    ON CONFLICT (user_id, role) DO NOTHING;

    -- Also assign school from metadata if present
    IF NEW.raw_user_meta_data ? 'school_id' THEN
      UPDATE public.profiles
      SET school_id = (NEW.raw_user_meta_data ->> 'school_id')::uuid
      WHERE id = NEW.id;
    END IF;
  END IF;
  -- Otherwise: self-sign-up gets NO role and NO school (waits for director to assign)

  RETURN NEW;
END $$;


-- ==============================================================================
-- 7. AUDIT LOGGING FOR ROLE AND PERMISSION CHANGES
-- ==============================================================================

-- Function to log user_roles changes
CREATE OR REPLACE FUNCTION public.audit_user_roles_changes()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  target_school_id uuid;
  action_details jsonb;
BEGIN
  -- Get the school of the affected user
  SELECT school_id INTO target_school_id FROM public.profiles WHERE id = COALESCE(NEW.user_id, OLD.user_id);

  -- Build action details
  IF TG_OP = 'INSERT' THEN
    action_details := jsonb_build_object(
      'operation', 'role_assigned',
      'user_id', NEW.user_id,
      'role', NEW.role
    );
  ELSIF TG_OP = 'DELETE' THEN
    action_details := jsonb_build_object(
      'operation', 'role_removed',
      'user_id', OLD.user_id,
      'role', OLD.role
    );
  ELSE
    RETURN NEW;
  END IF;

  -- Insert audit log
  INSERT INTO public.audit_logs (school_id, user_id, action, details)
  VALUES (
    target_school_id,
    auth.uid(),
    CASE TG_OP
      WHEN 'INSERT' THEN 'assign_role'
      WHEN 'DELETE' THEN 'remove_role'
    END,
    action_details
  );

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  ELSE
    RETURN NEW;
  END IF;
END $$;

DROP TRIGGER IF EXISTS audit_user_roles_trigger ON public.user_roles;
CREATE TRIGGER audit_user_roles_trigger
  AFTER INSERT OR DELETE ON public.user_roles
  FOR EACH ROW
  EXECUTE FUNCTION public.audit_user_roles_changes();

-- Function to log school_settings permission/title changes
CREATE OR REPLACE FUNCTION public.audit_school_settings_changes()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  action_details jsonb;
BEGIN
  -- Only log if permissions or role_titles changed
  IF NEW.permissions IS DISTINCT FROM OLD.permissions
     OR NEW.role_titles IS DISTINCT FROM OLD.role_titles THEN

    action_details := jsonb_build_object(
      'old_permissions', OLD.permissions,
      'new_permissions', NEW.permissions,
      'old_role_titles', OLD.role_titles,
      'new_role_titles', NEW.role_titles
    );

    INSERT INTO public.audit_logs (school_id, user_id, action, details)
    VALUES (
      NEW.school_id,
      auth.uid(),
      'update_permissions',
      action_details
    );
  END IF;

  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS audit_school_settings_trigger ON public.school_settings;
CREATE TRIGGER audit_school_settings_trigger
  AFTER UPDATE ON public.school_settings
  FOR EACH ROW
  WHEN (NEW.permissions IS DISTINCT FROM OLD.permissions OR NEW.role_titles IS DISTINCT FROM OLD.role_titles)
  EXECUTE FUNCTION public.audit_school_settings_changes();


-- ==============================================================================
-- 8. PLATFORM OWNER (system_admin) SPECIAL RULES
-- ==============================================================================

-- Allow profiles.school_id to be NULL for system_admin
-- (This was already done in section 1, but let's ensure it's clear)

-- Update the "Members view their school" policy to handle NULL school_id for platform admins
DROP POLICY IF EXISTS "Members view their school" ON public.schools;
CREATE POLICY "Members view their school" ON public.schools
  FOR SELECT TO authenticated
  USING (
    id = public.current_school_id()
    OR public.is_platform_admin(auth.uid())
  );

-- Update same school profiles policy to handle platform admins without school
DROP POLICY IF EXISTS "Same school profiles only" ON public.profiles;
CREATE POLICY "Same school profiles only" ON public.profiles AS RESTRICTIVE
  FOR ALL TO authenticated
  USING (
    id = auth.uid()
    OR public.is_platform_admin(auth.uid())
    OR school_id = public.current_school_id()
  )
  WITH CHECK (
    id = auth.uid()
    OR public.is_platform_admin(auth.uid())
  );

-- Add column to track school status changes
ALTER TABLE public.schools ADD COLUMN IF NOT EXISTS status_reason text;
ALTER TABLE public.schools ADD COLUMN IF NOT EXISTS status_changed_at timestamptz;
ALTER TABLE public.schools ADD COLUMN IF NOT EXISTS status_changed_by uuid REFERENCES auth.users(id);

-- Function to log school status changes
CREATE OR REPLACE FUNCTION public.audit_school_status_changes()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    -- Update metadata
    NEW.status_changed_at := now();
    NEW.status_changed_by := auth.uid();

    -- Log to audit_logs
    INSERT INTO public.audit_logs (school_id, user_id, action, details)
    VALUES (
      NEW.id,
      auth.uid(),
      'school_status_change',
      jsonb_build_object(
        'old_status', OLD.status,
        'new_status', NEW.status,
        'reason', NEW.status_reason
      )
    );
  END IF;

  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS audit_school_status_trigger ON public.schools;
CREATE TRIGGER audit_school_status_trigger
  BEFORE UPDATE ON public.schools
  FOR EACH ROW
  WHEN (NEW.status IS DISTINCT FROM OLD.status)
  EXECUTE FUNCTION public.audit_school_status_changes();

-- ==============================================================================
-- COMPLETION
-- ==============================================================================

-- The migration is complete. The app must implement fallbacks for missing columns:
-- - role_titles, permissions in school_settings
-- - status_reason, status_changed_at, status_changed_by in schools
-- - The new enum values (school_director, master_of_discipline, matron, patron)


-- =============================================================================
-- FROM phase3-good-deeds.sql
-- =============================================================================
-- SCDMS: Phase 3 — Good Deeds & Positive Recognition
-- Run manually in Supabase SQL editor AFTER phase2b-roles.sql.
-- Idempotent (safe to run twice).
--
-- SUMMARY:
-- 1. Creates good_deed_categories table with RLS policies
-- 2. Extends conduct_logs to support 'good_deed' entries with merit points
-- 3. Seeds default categories for existing schools and new school function
-- 4. Adds good_deed_reward setting to school_settings
-- 5. Updates student_conduct_balances view to include good deeds
-- 6. Audit logging for good deeds (handled by existing triggers)

-- ==============================================================================
-- 1. CREATE GOOD_DEED_CATEGORIES TABLE
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.good_deed_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL DEFAULT public.current_school_id() REFERENCES public.schools(id) ON DELETE CASCADE,
  name text NOT NULL,
  default_marks int NOT NULL DEFAULT 1,
  default_merit_points int NOT NULL DEFAULT 1,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (school_id, name)
);

-- RLS Policies for good_deed_categories
ALTER TABLE public.good_deed_categories ENABLE ROW LEVEL SECURITY;

-- Same school only (RESTRICTIVE)
DROP POLICY IF EXISTS "Same school only" ON public.good_deed_categories;
CREATE POLICY "Same school only" ON public.good_deed_categories AS RESTRICTIVE
  FOR ALL TO authenticated
  USING (
    public.is_platform_admin(auth.uid())
    OR (school_id = public.current_school_id() AND public.school_is_active(school_id))
  );

-- Staff can view categories
DROP POLICY IF EXISTS "Staff can view categories" ON public.good_deed_categories;
CREATE POLICY "Staff can view categories" ON public.good_deed_categories
  FOR SELECT TO authenticated
  USING (true);

-- Authorized staff can manage categories
DROP POLICY IF EXISTS "Authorized staff manage categories" ON public.good_deed_categories;
CREATE POLICY "Authorized staff manage categories" ON public.good_deed_categories
  FOR ALL TO authenticated
  USING (
    public.is_platform_admin(auth.uid())
    OR public.is_school_director(auth.uid())
    OR public.has_permission(auth.uid(), 'manage_offences')
  )
  WITH CHECK (
    public.is_platform_admin(auth.uid())
    OR public.is_school_director(auth.uid())
    OR public.has_permission(auth.uid(), 'manage_offences')
  );

-- Grants
GRANT SELECT, INSERT, UPDATE, DELETE ON public.good_deed_categories TO authenticated;

-- ==============================================================================
-- 2. EXTEND CONDUCT_LOGS FOR GOOD DEEDS
-- ==============================================================================

-- Add new columns for good deeds
ALTER TABLE public.conduct_logs ADD COLUMN IF NOT EXISTS good_deed_category_id uuid REFERENCES public.good_deed_categories(id) ON DELETE SET NULL;
ALTER TABLE public.conduct_logs ADD COLUMN IF NOT EXISTS merit_points int NOT NULL DEFAULT 0;

-- Recreate the entry_type check to allow 'good_deed'
ALTER TABLE public.conduct_logs DROP CONSTRAINT IF EXISTS conduct_logs_entry_type_check;
ALTER TABLE public.conduct_logs ADD CONSTRAINT conduct_logs_entry_type_check
  CHECK (entry_type IN ('deduction', 'restoration', 'good_deed'));

-- Update marks check to allow 0 (for recognition-only good deeds)
ALTER TABLE public.conduct_logs DROP CONSTRAINT IF EXISTS conduct_logs_marks_check;
ALTER TABLE public.conduct_logs ADD CONSTRAINT conduct_logs_marks_check
  CHECK (marks >= 0);

-- ==============================================================================
-- 3. SEED DEFAULT CATEGORIES FOR EXISTING SCHOOLS
-- ==============================================================================

-- Seed default categories for existing schools
INSERT INTO public.good_deed_categories (school_id, name, default_marks, default_merit_points)
SELECT
  s.id,
  unnest(ARRAY[
    'Helped a classmate',
    'Honesty (returned lost item)',
    'Cleanliness & order',
    'Leadership',
    'Academic achievement',
    'Sports / arts achievement',
    'Community service',
    'Most improved behaviour',
    'Respect & politeness'
  ]),
  1,
  1
FROM public.schools s
WHERE NOT EXISTS (
  SELECT 1 FROM public.good_deed_categories WHERE school_id = s.id
)
ON CONFLICT (school_id, name) DO NOTHING;

-- Function to seed good deed categories for new schools
CREATE OR REPLACE FUNCTION public.seed_good_deed_categories_for_school(school_uuid uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  INSERT INTO public.good_deed_categories (school_id, name, default_marks, default_merit_points)
  VALUES
    (school_uuid, 'Helped a classmate', 1, 1),
    (school_uuid, 'Honesty (returned lost item)', 1, 1),
    (school_uuid, 'Cleanliness & order', 1, 1),
    (school_uuid, 'Leadership', 1, 1),
    (school_uuid, 'Academic achievement', 1, 1),
    (school_uuid, 'Sports / arts achievement', 1, 1),
    (school_uuid, 'Community service', 1, 1),
    (school_uuid, 'Most improved behaviour', 1, 1),
    (school_uuid, 'Respect & politeness', 1, 1)
  ON CONFLICT (school_id, name) DO NOTHING;
END $$;

REVOKE EXECUTE ON FUNCTION public.seed_good_deed_categories_for_school(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.seed_good_deed_categories_for_school(uuid) TO authenticated, service_role;

-- ==============================================================================
-- 4. ADD GOOD_DEED_REWARD TO SCHOOL_SETTINGS
-- ==============================================================================

ALTER TABLE public.school_settings ADD COLUMN IF NOT EXISTS good_deed_reward text DEFAULT 'restore_marks';
ALTER TABLE public.school_settings DROP CONSTRAINT IF EXISTS school_settings_good_deed_reward_check;
ALTER TABLE public.school_settings ADD CONSTRAINT school_settings_good_deed_reward_check
  CHECK (good_deed_reward IN ('recognition', 'restore_marks', 'merit_points'));

-- ==============================================================================
-- 5. RECREATE STUDENT_CONDUCT_BALANCES VIEW
-- ==============================================================================

DROP VIEW IF EXISTS public.student_conduct_balances;

CREATE VIEW public.student_conduct_balances
WITH (security_invoker = true) AS
SELECT
  s.id AS student_id,
  s.full_name,
  s.admission_no,
  s.class_name,
  s.parent_phone,
  t.id AS term_id,
  t.name AS term_name,
  t.starting_marks,
  -- Marks deducted (from deductions)
  COALESCE(SUM(CASE WHEN cl.entry_type = 'deduction' THEN cl.marks ELSE 0 END), 0) AS marks_deducted,
  -- Marks restored (from restorations + good deeds that restore marks)
  COALESCE(SUM(CASE WHEN cl.entry_type = 'restoration' THEN cl.marks ELSE 0 END), 0) +
  COALESCE(SUM(CASE WHEN cl.entry_type = 'good_deed' THEN cl.marks ELSE 0 END), 0) AS marks_restored,
  -- Current marks (capped between 0 and starting_marks)
  LEAST(
    t.starting_marks,
    GREATEST(
      0,
      t.starting_marks -
      COALESCE(SUM(CASE WHEN cl.entry_type = 'deduction' THEN cl.marks ELSE 0 END), 0) +
      COALESCE(SUM(CASE WHEN cl.entry_type = 'restoration' THEN cl.marks ELSE 0 END), 0) +
      COALESCE(SUM(CASE WHEN cl.entry_type = 'good_deed' THEN cl.marks ELSE 0 END), 0)
    )
  ) AS current_marks,
  -- Total entries
  COUNT(cl.id) AS entries_count,
  -- Good deeds count
  COALESCE(SUM(CASE WHEN cl.entry_type = 'good_deed' THEN 1 ELSE 0 END), 0) AS good_deeds_count,
  -- Merit points total
  COALESCE(SUM(cl.merit_points), 0) AS merit_points
FROM public.students s
CROSS JOIN public.academic_terms t
LEFT JOIN public.conduct_logs cl
  ON cl.student_id = s.id
  AND cl.term_id = t.id
  AND cl.school_id = s.school_id
WHERE t.is_active = true
  AND s.school_id = t.school_id
GROUP BY s.id, s.full_name, s.admission_no, s.class_name, s.parent_phone, t.id, t.name, t.starting_marks;

-- Grants for the view
GRANT SELECT ON public.student_conduct_balances TO authenticated;

-- ==============================================================================
-- 6. AUDIT LOGGING FOR GOOD DEEDS
-- ==============================================================================

-- Good deeds are logged by the app when creating entries
-- The existing audit_logs table and triggers handle this
-- No additional triggers needed here

-- ==============================================================================
-- COMPLETION
-- ==============================================================================

-- The migration is complete. The app must implement fallbacks for missing columns:
-- - good_deed_category_id, merit_points in conduct_logs
-- - good_deed_reward in school_settings
-- - good_deeds_count, merit_points in student_conduct_balances view


-- =============================================================================
-- FROM phase3c-fixes.sql
-- =============================================================================
-- SCDMS: Phase 3c — Critical Fixes for Production Issues
-- Run manually in Supabase SQL editor.
-- Idempotent (safe to run twice).
--
-- SUMMARY:
-- 1. Fix school_settings.id to use sequence instead of DEFAULT 1
-- 2. Fix audit_logs: add details→payload migration, ensure NOT NULL columns have defaults
-- 3. Update all SQL triggers to write complete audit_logs rows (entity_type, action, payload)
-- 4. Add columns for school status tracking if missing

-- ==============================================================================
-- 1. FIX SCHOOL_SETTINGS.ID SEQUENCE DEFAULT
-- ==============================================================================

-- Create sequence if it doesn't exist
CREATE SEQUENCE IF NOT EXISTS public.school_settings_id_seq;

-- Set the sequence to start from the max current ID + 1
SELECT setval('public.school_settings_id_seq', COALESCE((SELECT MAX(id) FROM public.school_settings), 0) + 1, false);

-- Alter the id column to use the sequence as default
ALTER TABLE public.school_settings
  ALTER COLUMN id SET DEFAULT nextval('public.school_settings_id_seq');

-- Drop the old CHECK constraint if it exists (prevents duplicate key errors)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'school_settings_id_check'
    AND conrelid = 'public.school_settings'::regclass
  ) THEN
    ALTER TABLE public.school_settings DROP CONSTRAINT school_settings_id_check;
  END IF;
END $$;


-- ==============================================================================
-- 2. FIX AUDIT_LOGS: ADD MISSING COLUMNS AND DEFAULTS
-- ==============================================================================

-- Add 'details' column if it doesn't exist (temporary column used in live DB)
ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS details jsonb;

-- Add 'payload' column if it doesn't exist (the correct column name)
ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS payload jsonb DEFAULT '{}'::jsonb;

-- Add 'entity_type' column if missing, with default
ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS entity_type text DEFAULT 'system';

-- Add 'entity_id' column if missing (nullable - not all actions have an entity)
ALTER TABLE public.audit_logs ADD COLUMN IF NOT EXISTS entity_id uuid;

-- Ensure 'action' column has a default (in case it was missing)
ALTER TABLE public.audit_logs ALTER COLUMN action SET DEFAULT 'UNSPECIFIED';

-- Migrate any data from 'details' to 'payload' if details has content
UPDATE public.audit_logs
SET payload = COALESCE(details, '{}'::jsonb)
WHERE details IS NOT NULL AND details IS DISTINCT FROM '{}'::jsonb
  AND (payload IS NULL OR payload = '{}'::jsonb);

-- Now we can safely drop the 'details' column (after migration)
-- Note: We keep it for now in case there's more data coming in with 'details'
-- The triggers below will use 'payload' only

-- Ensure entity_type is NOT NULL with a default
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'audit_logs'
    AND column_name = 'entity_type'
    AND is_nullable = 'YES'
  ) THEN
    -- Set default for any NULL values first
    UPDATE public.audit_logs SET entity_type = 'system' WHERE entity_type IS NULL;
    -- Then make it NOT NULL
    ALTER TABLE public.audit_logs ALTER COLUMN entity_type SET NOT NULL;
  END IF;
END $$;


-- ==============================================================================
-- 3. UPDATE ALL SQL TRIGGERS TO WRITE COMPLETE AUDIT_LOGS ROWS
-- ==============================================================================

-- 3a. audit_user_roles_changes: Fix to use payload, entity_type, entity_id
CREATE OR REPLACE FUNCTION public.audit_user_roles_changes()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  target_school_id uuid;
  action_type text;
  action_payload jsonb;
BEGIN
  -- Get the school of the affected user
  SELECT school_id INTO target_school_id FROM public.profiles WHERE id = COALESCE(NEW.user_id, OLD.user_id);

  -- Build action type and payload
  IF TG_OP = 'INSERT' THEN
    action_type := 'ASSIGN_ROLE';
    action_payload := jsonb_build_object(
      'operation', 'role_assigned',
      'user_id', NEW.user_id,
      'role', NEW.role
    );
  ELSIF TG_OP = 'DELETE' THEN
    action_type := 'REMOVE_ROLE';
    action_payload := jsonb_build_object(
      'operation', 'role_removed',
      'user_id', OLD.user_id,
      'role', OLD.role
    );
  ELSE
    RETURN NEW;
  END IF;

  -- Insert complete audit log row
  INSERT INTO public.audit_logs (
    school_id,
    user_id,
    action,
    entity_type,
    entity_id,
    payload
  ) VALUES (
    target_school_id,
    COALESCE(auth.uid(), COALESCE(NEW.user_id, OLD.user_id)),  -- Fallback for system operations
    action_type,
    'user_role',
    COALESCE(NEW.user_id, OLD.user_id),
    action_payload
  );

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  ELSE
    RETURN NEW;
  END IF;
END $$;

DROP TRIGGER IF EXISTS audit_user_roles_trigger ON public.user_roles;
CREATE TRIGGER audit_user_roles_trigger
  AFTER INSERT OR DELETE ON public.user_roles
  FOR EACH ROW
  EXECUTE FUNCTION public.audit_user_roles_changes();


-- 3b. audit_school_settings_changes: Fix to use payload, entity_type, entity_id
CREATE OR REPLACE FUNCTION public.audit_school_settings_changes()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  action_payload jsonb;
BEGIN
  -- Only log if permissions or role_titles changed
  IF NEW.permissions IS DISTINCT FROM OLD.permissions
     OR NEW.role_titles IS DISTINCT FROM OLD.role_titles THEN

    action_payload := jsonb_build_object(
      'old_permissions', OLD.permissions,
      'new_permissions', NEW.permissions,
      'old_role_titles', OLD.role_titles,
      'new_role_titles', NEW.role_titles
    );

    INSERT INTO public.audit_logs (
      school_id,
      user_id,
      action,
      entity_type,
      entity_id,
      payload
    ) VALUES (
      NEW.school_id,
      COALESCE(auth.uid(), NEW.school_id),  -- Fallback for system operations
      'UPDATE_PERMISSIONS',
      'school_settings',
      NEW.id::uuid,  -- Cast id to uuid for entity_id
      action_payload
    );
  END IF;

  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS audit_school_settings_trigger ON public.school_settings;
CREATE TRIGGER audit_school_settings_trigger
  AFTER UPDATE ON public.school_settings
  FOR EACH ROW
  WHEN (NEW.permissions IS DISTINCT FROM OLD.permissions OR NEW.role_titles IS DISTINCT FROM OLD.role_titles)
  EXECUTE FUNCTION public.audit_school_settings_changes();


-- 3c. audit_school_status_changes: Fix to use payload, entity_type, entity_id
CREATE OR REPLACE FUNCTION public.audit_school_status_changes()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    -- Update status tracking columns
    NEW.status_changed_at := now();
    NEW.status_changed_by := auth.uid();

    -- Insert complete audit log
    INSERT INTO public.audit_logs (
      school_id,
      user_id,
      action,
      entity_type,
      entity_id,
      payload
    ) VALUES (
      NEW.id,
      COALESCE(auth.uid(), NEW.id),  -- Fallback for system operations
      'SCHOOL_STATUS_CHANGE',
      'school',
      NEW.id,
      jsonb_build_object(
        'old_status', OLD.status,
        'new_status', NEW.status,
        'reason', NEW.status_reason
      )
    );
  END IF;

  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS audit_school_status_trigger ON public.schools;
CREATE TRIGGER audit_school_status_trigger
  BEFORE UPDATE ON public.schools
  FOR EACH ROW
  WHEN (NEW.status IS DISTINCT FROM OLD.status)
  EXECUTE FUNCTION public.audit_school_status_changes();


-- ==============================================================================
-- 4. ADD SCHOOL STATUS TRACKING COLUMNS IF MISSING
-- ==============================================================================

ALTER TABLE public.schools ADD COLUMN IF NOT EXISTS status_reason text;
ALTER TABLE public.schools ADD COLUMN IF NOT EXISTS status_changed_at timestamptz;
ALTER TABLE public.schools ADD COLUMN IF NOT EXISTS status_changed_by uuid REFERENCES auth.users(id);


-- ==============================================================================
-- 5. ENSURE AUDIT_LOGS RLS IS PROPERLY CONFIGURED
-- ==============================================================================

-- Ensure RLS is enabled
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- Recreate policies to ensure they're correct
DROP POLICY IF EXISTS "Same school only" ON public.audit_logs;
CREATE POLICY "Same school only" ON public.audit_logs AS RESTRICTIVE
  FOR ALL TO authenticated
  USING (
    public.is_platform_admin(auth.uid())
    OR (school_id = public.current_school_id() AND public.school_is_active(school_id))
  );

DROP POLICY IF EXISTS "Audit viewers can read" ON public.audit_logs;
CREATE POLICY "Audit viewers can read" ON public.audit_logs
  FOR SELECT TO authenticated
  USING (
    public.is_platform_admin(auth.uid())
    OR public.is_audit_viewer(auth.uid())
    OR public.has_permission(auth.uid(), 'view_audit_logs')
  );


-- ==============================================================================
-- VERIFICATION QUERIES (Run these manually to verify fixes)
-- ==============================================================================

-- Check school_settings sequence is working:
-- SELECT currval('public.school_settings_id_seq');

-- Check audit_logs columns exist:
-- SELECT column_name, data_type, is_nullable, column_default
-- FROM information_schema.columns
-- WHERE table_name = 'audit_logs'
-- ORDER BY ordinal_position;

-- Check for any audit_logs with missing entity_type:
-- SELECT COUNT(*) FROM public.audit_logs WHERE entity_type IS NULL;

-- Check school status tracking columns:
-- SELECT column_name FROM information_schema.columns
-- WHERE table_name = 'schools'
-- AND column_name IN ('status_reason', 'status_changed_at', 'status_changed_by');


-- =============================================================================
-- FROM saas-multi-tenant.sql
-- =============================================================================
-- SCDMS: SaaS multi-tenancy, subscriptions, evidence photos, parent messaging.
-- Run manually. Idempotent and additive: nothing is dropped except policies this
-- script itself (re)creates. Supersedes supabase/multi-tenant-school-id.sql
-- (safe to run either or both). Existing rows go to one default school.

-- 1. Schools + subscriptions -------------------------------------------------
CREATE TABLE IF NOT EXISTS public.schools (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.schools ADD COLUMN IF NOT EXISTS plan text NOT NULL DEFAULT 'trial';
ALTER TABLE public.schools ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active';
ALTER TABLE public.schools ADD COLUMN IF NOT EXISTS trial_ends_at date;
ALTER TABLE public.schools ADD COLUMN IF NOT EXISTS student_limit integer;
ALTER TABLE public.schools DROP CONSTRAINT IF EXISTS schools_plan_check;
ALTER TABLE public.schools ADD CONSTRAINT schools_plan_check
  CHECK (plan IN ('trial','basic','pro','enterprise'));
ALTER TABLE public.schools DROP CONSTRAINT IF EXISTS schools_status_check;
ALTER TABLE public.schools ADD CONSTRAINT schools_status_check
  CHECK (status IN ('active','suspended','cancelled'));

GRANT SELECT, INSERT, UPDATE ON public.schools TO authenticated;
GRANT ALL ON public.schools TO service_role;
ALTER TABLE public.schools ENABLE ROW LEVEL SECURITY;

INSERT INTO public.schools (id, name, plan)
SELECT '00000000-0000-0000-0000-000000000001',
       COALESCE((SELECT school_name FROM public.school_settings WHERE id = 1), 'Northfield Academy'),
       'pro'
ON CONFLICT (id) DO NOTHING;

-- 2. Staff belong to a school ---------------------------------------------------
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS school_id uuid REFERENCES public.schools(id);
UPDATE public.profiles SET school_id = '00000000-0000-0000-0000-000000000001' WHERE school_id IS NULL;
-- New sign-ups start with NO school until a platform administrator assigns one.
ALTER TABLE public.profiles ALTER COLUMN school_id DROP DEFAULT;

-- 3. Helper functions -----------------------------------------------------------
CREATE OR REPLACE FUNCTION public.current_school_id()
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT school_id FROM public.profiles WHERE id = auth.uid();
$$;

CREATE OR REPLACE FUNCTION public.is_platform_admin(_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.user_roles WHERE user_id = _user_id AND role = 'system_admin');
$$;

CREATE OR REPLACE FUNCTION public.school_is_active(_school_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT EXISTS (SELECT 1 FROM public.schools WHERE id = _school_id AND status = 'active');
$$;

REVOKE EXECUTE ON FUNCTION public.current_school_id() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.is_platform_admin(uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.school_is_active(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_school_id() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_platform_admin(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.school_is_active(uuid) TO authenticated, service_role;

-- Staff cannot move themselves to another school.
CREATE OR REPLACE FUNCTION public.protect_profile_school()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.school_id IS DISTINCT FROM OLD.school_id
     AND auth.uid() IS NOT NULL
     AND NOT public.is_platform_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Only platform administrators can change a staff member''s school';
  END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS protect_profile_school ON public.profiles;
CREATE TRIGGER protect_profile_school BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_profile_school();

-- 4. Schools policies -------------------------------------------------------------
DROP POLICY IF EXISTS "Members view their school" ON public.schools;
CREATE POLICY "Members view their school" ON public.schools
  FOR SELECT TO authenticated USING (id = public.current_school_id());
DROP POLICY IF EXISTS "Platform admins manage schools" ON public.schools;
CREATE POLICY "Platform admins manage schools" ON public.schools
  FOR ALL TO authenticated
  USING (public.is_platform_admin(auth.uid()))
  WITH CHECK (public.is_platform_admin(auth.uid()));

-- Profiles: only your own, your school's staff, or everything for platform admins.
DROP POLICY IF EXISTS "Same school profiles only" ON public.profiles;
CREATE POLICY "Same school profiles only" ON public.profiles AS RESTRICTIVE
  FOR ALL TO authenticated
  USING (id = auth.uid() OR public.is_platform_admin(auth.uid()) OR school_id = public.current_school_id())
  WITH CHECK (id = auth.uid() OR public.is_platform_admin(auth.uid()));
DROP POLICY IF EXISTS "Platform admins manage profiles" ON public.profiles;
CREATE POLICY "Platform admins manage profiles" ON public.profiles
  FOR ALL TO authenticated
  USING (public.is_platform_admin(auth.uid()))
  WITH CHECK (public.is_platform_admin(auth.uid()));

-- 5. Evidence + messaging columns -----------------------------------------------
ALTER TABLE public.conduct_logs ADD COLUMN IF NOT EXISTS evidence_path text;
ALTER TABLE public.conduct_logs ADD COLUMN IF NOT EXISTS evidence_url text;
ALTER TABLE public.notification_logs ADD COLUMN IF NOT EXISTS channel text NOT NULL DEFAULT 'sms';
ALTER TABLE public.notification_logs DROP CONSTRAINT IF EXISTS notification_logs_channel_check;
ALTER TABLE public.notification_logs ADD CONSTRAINT notification_logs_channel_check
  CHECK (channel IN ('sms','whatsapp','email'));
ALTER TABLE public.notification_logs DROP CONSTRAINT IF EXISTS notification_logs_status_check;
ALTER TABLE public.notification_logs ADD CONSTRAINT notification_logs_status_check
  CHECK (status IN ('draft','pending','sent','failed','skipped'));

-- 6. Tenant isolation on every school-owned table -------------------------------
-- Note: offences and terms keep their existing UNIQUE codes globally; a second
-- school may need different codes until those are made unique per school.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['students','conduct_logs','notification_logs','audit_logs',
                           'student_academic_history','offenses_catalog','academic_terms'] LOOP
    IF to_regclass('public.' || t) IS NULL THEN CONTINUE; END IF;
    EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS school_id uuid REFERENCES public.schools(id)', t);
    EXECUTE format('UPDATE public.%I SET school_id = %L WHERE school_id IS NULL', t, '00000000-0000-0000-0000-000000000001');
    EXECUTE format('ALTER TABLE public.%I ALTER COLUMN school_id SET DEFAULT public.current_school_id()', t);
    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON public.%I (school_id)', t || '_school_id_idx', t);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    -- RESTRICTIVE: combined with (not replacing) every existing role policy.
    EXECUTE format('DROP POLICY IF EXISTS "Same school only" ON public.%I', t);
    EXECUTE format($p$CREATE POLICY "Same school only" ON public.%I AS RESTRICTIVE FOR ALL TO authenticated
      USING (public.is_platform_admin(auth.uid())
             OR (school_id = public.current_school_id() AND public.school_is_active(school_id)))
      WITH CHECK (public.is_platform_admin(auth.uid())
             OR (school_id = public.current_school_id() AND public.school_is_active(school_id)))$p$, t);
  END LOOP;
END $$;

-- Balances view must respect the caller's row rules.
DO $$ BEGIN
  IF to_regclass('public.student_conduct_balances') IS NOT NULL THEN
    EXECUTE 'ALTER VIEW public.student_conduct_balances SET (security_invoker = true)';
  END IF;
END $$;

-- Staff may save message drafts / queue messages (leaders included).
DROP POLICY IF EXISTS "Staff can draft notifications" ON public.notification_logs;
CREATE POLICY "Staff can draft notifications" ON public.notification_logs
  FOR INSERT TO authenticated WITH CHECK (public.is_staff(auth.uid()) AND status = 'draft');

-- 7. Evidence storage (private bucket, files under <school_id>/...) ---------------
-- Bucket itself is created separately (private, id conduct-evidence).

DROP POLICY IF EXISTS "Staff upload evidence for their school" ON storage.objects;
CREATE POLICY "Staff upload evidence for their school" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'conduct-evidence'
              AND public.is_discipline_staff(auth.uid())
              AND (storage.foldername(name))[1] = public.current_school_id()::text);
DROP POLICY IF EXISTS "Staff read evidence for their school" ON storage.objects;
CREATE POLICY "Staff read evidence for their school" ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'conduct-evidence'
         AND (public.is_platform_admin(auth.uid())
              OR (storage.foldername(name))[1] = public.current_school_id()::text));


-- =============================================================================
-- FROM multi-tenant-school-id.sql
-- =============================================================================
-- SCDMS: multi-school data isolation. Run manually; idempotent and additive.
-- Nothing is dropped. Existing rows are assigned to one default school so the
-- current data and permissions keep working exactly as before.

CREATE TABLE IF NOT EXISTS public.schools (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT ON public.schools TO authenticated;
GRANT ALL ON public.schools TO service_role;
ALTER TABLE public.schools ENABLE ROW LEVEL SECURITY;

INSERT INTO public.schools (id, name)
SELECT '00000000-0000-0000-0000-000000000001',
       COALESCE((SELECT school_name FROM public.school_settings WHERE id = 1), 'Northfield Academy')
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS school_id uuid REFERENCES public.schools(id)
  DEFAULT '00000000-0000-0000-0000-000000000001';
UPDATE public.profiles SET school_id = '00000000-0000-0000-0000-000000000001' WHERE school_id IS NULL;

-- The signed-in user's school (reads profiles bypassing RLS to avoid recursion).
CREATE OR REPLACE FUNCTION public.current_school_id()
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT school_id FROM public.profiles WHERE id = auth.uid();
$$;
REVOKE EXECUTE ON FUNCTION public.current_school_id() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_school_id() TO authenticated, service_role;

DROP POLICY IF EXISTS "Members view their school" ON public.schools;
CREATE POLICY "Members view their school" ON public.schools
  FOR SELECT TO authenticated USING (id = public.current_school_id());

-- Add school_id to each tenant table; new rows attach the user's school automatically.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['students','conduct_logs','notification_logs','audit_logs','student_academic_history'] LOOP
    IF to_regclass('public.' || t) IS NULL THEN CONTINUE; END IF;
    EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS school_id uuid REFERENCES public.schools(id)', t);
    EXECUTE format('UPDATE public.%I SET school_id = %L WHERE school_id IS NULL', t, '00000000-0000-0000-0000-000000000001');
    EXECUTE format('ALTER TABLE public.%I ALTER COLUMN school_id SET DEFAULT public.current_school_id()', t);
    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON public.%I (school_id)', t || '_school_id_idx', t);
    -- RESTRICTIVE: combined with (not replacing) every existing role policy.
    EXECUTE format('DROP POLICY IF EXISTS "Same school only" ON public.%I', t);
    EXECUTE format('CREATE POLICY "Same school only" ON public.%I AS RESTRICTIVE FOR ALL TO authenticated
      USING (school_id = public.current_school_id()) WITH CHECK (school_id = public.current_school_id())', t);
  END LOOP;
END $$;


-- =============================================================================
-- FROM phase1-foundations.sql
-- =============================================================================
-- SCDMS: Phase 1 Foundations — Multi-school safety and correctness.
-- Run manually in Supabase SQL editor. Idempotent (safe to run twice).
-- Requires: supabase/saas-multi-tenant.sql (schools table, helper functions).

-- 1. FIX SECURITY HOLE: promote_students_batch must check caller's school ----------
-- This function is SECURITY DEFINER, so it bypasses RLS. We must manually verify
-- that every student belongs to the caller's school (or caller is platform admin).

CREATE OR REPLACE FUNCTION public.promote_students_batch(
  p_from_year text,
  p_to_year text,
  p_items jsonb
)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  it jsonb;
  n integer := 0;
  caller_school_id uuid;
  student_school_id uuid;
  is_admin boolean;
BEGIN
  -- Check role authorization
  IF NOT (public.has_role(auth.uid(), 'school_leader') OR public.has_role(auth.uid(), 'system_admin')) THEN
    RAISE EXCEPTION 'Only school leaders or administrators can run the rollover';
  END IF;

  -- Get caller's school and admin status
  caller_school_id := public.current_school_id();
  is_admin := public.is_platform_admin(auth.uid());

  -- Reject if caller's school is not active (unless platform admin)
  IF NOT is_admin AND NOT public.school_is_active(caller_school_id) THEN
    RAISE EXCEPTION 'Cannot perform rollover: your school is not active';
  END IF;

  -- Process each student
  FOR it IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    -- Get the student's school_id
    SELECT school_id INTO student_school_id
    FROM public.students
    WHERE id = (it->>'student_id')::uuid;

    -- Security check: student must belong to caller's school (unless platform admin)
    IF NOT is_admin AND (student_school_id IS NULL OR student_school_id <> caller_school_id) THEN
      RAISE EXCEPTION 'Access denied: student % does not belong to your school', it->>'student_id';
    END IF;

    -- Record history
    INSERT INTO public.student_academic_history (student_id, academic_year, grade_level, class_name, status)
    SELECT id, p_from_year, COALESCE(grade_level, class_level), class_name, status
    FROM public.students
    WHERE id = (it->>'student_id')::uuid;

    -- Update student
    UPDATE public.students SET
      academic_year = p_to_year,
      grade_level = COALESCE(it->>'grade_level', grade_level),
      class_level = COALESCE(it->>'grade_level', class_level),
      class_name = COALESCE(it->>'class_name', class_name),
      status = CASE it->>'action'
        WHEN 'graduate' THEN 'graduated'
        WHEN 'repeat' THEN 'repeating'
        ELSE 'active'
      END,
      is_active = (it->>'action') <> 'graduate'
    WHERE id = (it->>'student_id')::uuid;

    n := n + 1;
  END LOOP;

  RETURN n;
END $$;

REVOKE EXECUTE ON FUNCTION public.promote_students_batch(text, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.promote_students_batch(text, text, jsonb) TO authenticated;


-- 2. MAKE SCHOOL_SETTINGS PER-SCHOOL -----------------------------------------
-- Currently school_settings has CHECK (id = 1), allowing only one row globally.
-- We'll add school_id, remove that constraint, and add new columns.

-- Add school_id column (nullable first, then we'll set defaults and make it unique)
ALTER TABLE public.school_settings ADD COLUMN IF NOT EXISTS school_id uuid REFERENCES public.schools(id);

-- Assign existing row (id=1) to the default school
UPDATE public.school_settings
SET school_id = '00000000-0000-0000-0000-000000000001'
WHERE id = 1 AND school_id IS NULL;

-- Remove the CHECK (id = 1) constraint to allow multiple schools
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'school_settings_id_check'
    AND conrelid = 'public.school_settings'::regclass
  ) THEN
    ALTER TABLE public.school_settings DROP CONSTRAINT school_settings_id_check;
  END IF;
END $$;

-- Add new columns for school configuration
ALTER TABLE public.school_settings ADD COLUMN IF NOT EXISTS school_type text DEFAULT 'secondary';
ALTER TABLE public.school_settings ADD COLUMN IF NOT EXISTS is_boarding boolean DEFAULT true;
ALTER TABLE public.school_settings ADD COLUMN IF NOT EXISTS max_conduct_marks integer DEFAULT 40;
ALTER TABLE public.school_settings ADD COLUMN IF NOT EXISTS class_levels text[] DEFAULT '{S1,S2,S3,S4,S5,S6}';

-- Add constraints for school_type
ALTER TABLE public.school_settings DROP CONSTRAINT IF EXISTS school_settings_school_type_check;
ALTER TABLE public.school_settings ADD CONSTRAINT school_settings_school_type_check
  CHECK (school_type IN ('nursery', 'primary', 'secondary', 'tvet', 'mixed'));

-- Make school_id unique (one settings row per school)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'school_settings_school_id_key'
    AND conrelid = 'public.school_settings'::regclass
  ) THEN
    ALTER TABLE public.school_settings ADD CONSTRAINT school_settings_school_id_key UNIQUE (school_id);
  END IF;
END $$;

-- Enable RLS on school_settings
ALTER TABLE public.school_settings ENABLE ROW LEVEL SECURITY;

-- RESTRICTIVE policy: same school only
DROP POLICY IF EXISTS "Same school only" ON public.school_settings;
CREATE POLICY "Same school only" ON public.school_settings AS RESTRICTIVE
  FOR ALL TO authenticated
  USING (
    public.is_platform_admin(auth.uid())
    OR (school_id = public.current_school_id() AND public.school_is_active(school_id))
  )
  WITH CHECK (
    public.is_platform_admin(auth.uid())
    OR (school_id = public.current_school_id() AND public.school_is_active(school_id))
  );

-- Policy: Leaders and admins can update their school's settings
DROP POLICY IF EXISTS "Leaders manage school settings" ON public.school_settings;
CREATE POLICY "Leaders manage school settings" ON public.school_settings
  FOR UPDATE TO authenticated
  USING (
    (public.has_role(auth.uid(), 'school_leader') OR public.has_role(auth.uid(), 'system_admin'))
    AND (public.is_platform_admin(auth.uid()) OR school_id = public.current_school_id())
  );

-- Policy: Leaders and admins can insert settings for their school
DROP POLICY IF EXISTS "Leaders insert school settings" ON public.school_settings;
CREATE POLICY "Leaders insert school settings" ON public.school_settings
  FOR INSERT TO authenticated
  WITH CHECK (
    (public.has_role(auth.uid(), 'school_leader') OR public.has_role(auth.uid(), 'system_admin'))
    AND (public.is_platform_admin(auth.uid()) OR school_id = public.current_school_id())
  );


-- 3. MAKE UNIQUENESS PER-SCHOOL ----------------------------------------------
-- admission_no and offense codes should be unique per school, not globally.

-- Find and drop the global uniqueness constraint on students.admission_no
DO $$
DECLARE
  constraint_name text;
BEGIN
  SELECT conname INTO constraint_name
  FROM pg_constraint
  WHERE conrelid = 'public.students'::regclass
    AND contype = 'u'
    AND array_length(conkey, 1) = 1
    AND EXISTS (
      SELECT 1 FROM pg_attribute
      WHERE attrelid = 'public.students'::regclass
        AND attname = 'admission_no'
        AND attnum = ANY(conkey)
    );

  IF constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.students DROP CONSTRAINT %I', constraint_name);
  END IF;
END $$;

-- Create per-school uniqueness constraint for admission_no
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'students_school_id_admission_no_key'
    AND conrelid = 'public.students'::regclass
  ) THEN
    ALTER TABLE public.students ADD CONSTRAINT students_school_id_admission_no_key
      UNIQUE (school_id, admission_no);
  END IF;
END $$;

-- Find and drop the global uniqueness constraint on offenses_catalog.code
DO $$
DECLARE
  constraint_name text;
BEGIN
  SELECT conname INTO constraint_name
  FROM pg_constraint
  WHERE conrelid = 'public.offenses_catalog'::regclass
    AND contype = 'u'
    AND array_length(conkey, 1) = 1
    AND EXISTS (
      SELECT 1 FROM pg_attribute
      WHERE attrelid = 'public.offenses_catalog'::regclass
        AND attname = 'code'
        AND attnum = ANY(conkey)
    );

  IF constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.offenses_catalog DROP CONSTRAINT %I', constraint_name);
  END IF;
END $$;

-- Create per-school uniqueness constraint for offense code
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'offenses_catalog_school_id_code_key'
    AND conrelid = 'public.offenses_catalog'::regclass
  ) THEN
    ALTER TABLE public.offenses_catalog ADD CONSTRAINT offenses_catalog_school_id_code_key
      UNIQUE (school_id, code);
  END IF;
END $$;


-- 4. ONE ACTIVE TERM PER SCHOOL -----------------------------------------------
-- Create a partial unique index so only one term can be active per school.

DROP INDEX IF EXISTS academic_terms_one_active_per_school_idx;
CREATE UNIQUE INDEX academic_terms_one_active_per_school_idx
  ON public.academic_terms (school_id)
  WHERE is_active = true;


-- 5. RECREATE student_conduct_balances VIEW -----------------------------------
-- The view must join students with terms from the SAME school.
-- Add school_id, class_level, stream to output for class reports.

CREATE OR REPLACE VIEW public.student_conduct_balances
WITH (security_invoker = true) AS
SELECT
  s.id AS student_id,
  s.school_id,
  s.full_name,
  s.admission_no,
  s.class_name,
  s.class_level,
  CASE
    WHEN s.class_name ~ '[A-Z]$' THEN substring(s.class_name from '[A-Z]$')
    ELSE NULL
  END AS stream,
  s.house,
  s.parent_phone,
  t.id AS term_id,
  t.name AS term_name,
  t.starting_marks,
  COALESCE(SUM(CASE WHEN cl.entry_type = 'deduction' THEN cl.marks ELSE 0 END), 0) AS marks_deducted,
  COALESCE(SUM(CASE WHEN cl.entry_type = 'restoration' THEN cl.marks ELSE 0 END), 0) AS marks_restored,
  t.starting_marks - COALESCE(SUM(CASE WHEN cl.entry_type = 'deduction' THEN cl.marks ELSE 0 END), 0)
    + COALESCE(SUM(CASE WHEN cl.entry_type = 'restoration' THEN cl.marks ELSE 0 END), 0) AS current_marks,
  COUNT(cl.id) AS entries_count
FROM public.students s
CROSS JOIN public.academic_terms t
LEFT JOIN public.conduct_logs cl ON cl.student_id = s.id AND cl.term_id = t.id
WHERE t.is_active = true
  AND s.is_active = true
  AND t.school_id = s.school_id  -- CRITICAL: join only terms from the same school
GROUP BY s.id, s.school_id, s.full_name, s.admission_no, s.class_name, s.class_level,
         s.house, s.parent_phone, t.id, t.name, t.starting_marks;

GRANT SELECT ON public.student_conduct_balances TO authenticated;


-- 6. AUTO-SEED NEW SCHOOLS ----------------------------------------------------
-- When a school is created, automatically create:
-- (a) school_settings row
-- (b) one active term with sensible defaults
-- (c) default offense catalog copied from default school

CREATE OR REPLACE FUNCTION public.seed_new_school()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  default_school_id uuid := '00000000-0000-0000-0000-000000000001';
  new_term_start date;
  new_term_end date;
BEGIN
  -- (a) Create school_settings
  INSERT INTO public.school_settings (school_id, school_name, academic_year, critical_threshold, warning_threshold, notify_on_threshold)
  VALUES (NEW.id, NEW.name, '2026/2027', 20, 30, true)
  ON CONFLICT (school_id) DO NOTHING;

  -- (b) Create one active term
  -- Default: current date to 3 months from now
  new_term_start := CURRENT_DATE;
  new_term_end := CURRENT_DATE + INTERVAL '3 months';

  INSERT INTO public.academic_terms (school_id, name, start_date, end_date, starting_marks, is_active)
  VALUES (NEW.id, 'Term 1', new_term_start, new_term_end, 40, true)
  ON CONFLICT DO NOTHING;

  -- (c) Copy default offenses from the default school
  INSERT INTO public.offenses_catalog (school_id, code, title, category, severity, marks_deducted, is_active)
  SELECT NEW.id, code, title, category, severity, marks_deducted, is_active
  FROM public.offenses_catalog
  WHERE school_id = default_school_id
  ON CONFLICT (school_id, code) DO NOTHING;

  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS seed_new_school_trigger ON public.schools;
CREATE TRIGGER seed_new_school_trigger
  AFTER INSERT ON public.schools
  FOR EACH ROW
  EXECUTE FUNCTION public.seed_new_school();

-- Also seed any existing schools that don't have settings/terms/offenses yet
DO $$
DECLARE
  school_rec record;
  default_school_id uuid := '00000000-0000-0000-0000-000000000001';
  new_term_start date;
  new_term_end date;
BEGIN
  FOR school_rec IN
    SELECT id, name
    FROM public.schools
    WHERE id <> default_school_id
      AND NOT EXISTS (SELECT 1 FROM public.school_settings WHERE school_id = school_rec.id)
  LOOP
    -- Create settings
    INSERT INTO public.school_settings (school_id, school_name, academic_year, critical_threshold, warning_threshold, notify_on_threshold)
    VALUES (school_rec.id, school_rec.name, '2026/2027', 20, 30, true)
    ON CONFLICT (school_id) DO NOTHING;

    -- Create term (only if no active term exists for this school)
    IF NOT EXISTS (SELECT 1 FROM public.academic_terms WHERE school_id = school_rec.id AND is_active = true) THEN
      new_term_start := CURRENT_DATE;
      new_term_end := CURRENT_DATE + INTERVAL '3 months';

      INSERT INTO public.academic_terms (school_id, name, start_date, end_date, starting_marks, is_active)
      VALUES (school_rec.id, 'Term 1', new_term_start, new_term_end, 40, true)
      ON CONFLICT DO NOTHING;
    END IF;

    -- Copy offenses (only if school has none)
    IF NOT EXISTS (SELECT 1 FROM public.offenses_catalog WHERE school_id = school_rec.id) THEN
      INSERT INTO public.offenses_catalog (school_id, code, title, category, severity, marks_deducted, is_active)
      SELECT school_rec.id, code, title, category, severity, marks_deducted, is_active
      FROM public.offenses_catalog
      WHERE school_id = default_school_id
      ON CONFLICT (school_id, code) DO NOTHING;
    END IF;
  END LOOP;
END $$;


-- =============================================================================
-- FROM academic-progression.sql
-- =============================================================================
-- SCDMS: academic history + atomic year-end rollover. Run manually; idempotent.
-- Additive only: no existing tables, columns, roles or data are removed.
-- Requires supabase/student-expansion.sql (status, academic_year columns).

ALTER TABLE public.students ADD COLUMN IF NOT EXISTS grade_level text;
UPDATE public.students SET grade_level = class_level WHERE grade_level IS NULL AND class_level IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.student_academic_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  student_id uuid NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  academic_year text NOT NULL,
  grade_level text,
  class_name text,
  status text,
  promoted_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT ON public.student_academic_history TO authenticated;
GRANT ALL ON public.student_academic_history TO service_role;
ALTER TABLE public.student_academic_history ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Staff view academic history" ON public.student_academic_history;
CREATE POLICY "Staff view academic history" ON public.student_academic_history
  FOR SELECT TO authenticated USING (public.is_staff(auth.uid()));
DROP POLICY IF EXISTS "Leaders and admins record history" ON public.student_academic_history;
CREATE POLICY "Leaders and admins record history" ON public.student_academic_history
  FOR INSERT TO authenticated WITH CHECK (
    public.has_role(auth.uid(),'school_leader') OR public.has_role(auth.uid(),'system_admin'));
CREATE INDEX IF NOT EXISTS sah_student_idx ON public.student_academic_history (student_id, academic_year);

-- p_items: [{ "student_id": uuid, "action": "promote"|"repeat"|"graduate",
--             "grade_level": "S2", "class_name": "S2 A" }]
CREATE OR REPLACE FUNCTION public.promote_students_batch(p_from_year text, p_to_year text, p_items jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE it jsonb; n integer := 0;
BEGIN
  IF NOT (public.has_role(auth.uid(),'school_leader') OR public.has_role(auth.uid(),'system_admin')) THEN
    RAISE EXCEPTION 'Only school leaders or administrators can run the rollover';
  END IF;
  FOR it IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    INSERT INTO public.student_academic_history (student_id, academic_year, grade_level, class_name, status)
    SELECT id, p_from_year, COALESCE(grade_level, class_level), class_name, status
    FROM public.students WHERE id = (it->>'student_id')::uuid;

    UPDATE public.students SET
      academic_year = p_to_year,
      grade_level = COALESCE(it->>'grade_level', grade_level),
      class_level = COALESCE(it->>'grade_level', class_level),
      class_name  = COALESCE(it->>'class_name', class_name),
      status = CASE it->>'action' WHEN 'graduate' THEN 'graduated' WHEN 'repeat' THEN 'repeating' ELSE 'active' END,
      is_active = (it->>'action') <> 'graduate'
    WHERE id = (it->>'student_id')::uuid;
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;
REVOKE EXECUTE ON FUNCTION public.promote_students_batch(text, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.promote_students_batch(text, text, jsonb) TO authenticated;


-- =============================================================================
-- FROM n1-fixes.sql
-- =============================================================================
-- N1 Bug Fixes and Enhancements
-- Run manually in Supabase SQL editor.
-- Idempotent (safe to run twice).
--
-- SUMMARY:
-- 1. Update conduct-evidence bucket to allow WEBP and support all discipline roles + platform admins
-- 2. Add school logo storage bucket (public)
-- 3. Add maximum conduct marks setting to school_settings
-- 4. Add good deed reward type setting to school_settings
--
-- ==============================================================================
-- 1. UPDATE CONDUCT-EVIDENCE BUCKET
-- ==============================================================================

-- Update bucket to allow WEBP (in addition to JPEG/PNG)
-- The app converts all uploads to JPEG, but this allows flexibility
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'conduct-evidence',
  'conduct-evidence',
  false,
  5242880,  -- 5 MB
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE
SET public = false,
    file_size_limit = 5242880,
    allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp'];

-- Update upload policy to include all discipline roles + platform admins
DROP POLICY IF EXISTS "n1 evidence upload" ON storage.objects;
CREATE POLICY "n1 evidence upload"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'conduct-evidence'
    AND (
      public.is_platform_admin(auth.uid())
      OR (
        public.is_discipline_staff(auth.uid())
        AND (storage.foldername(name))[1] = public.current_school_id()::text
      )
    )
  );

-- Update read policy to include platform admins
DROP POLICY IF EXISTS "n1 evidence read" ON storage.objects;
CREATE POLICY "n1 evidence read"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'conduct-evidence'
    AND (
      public.is_platform_admin(auth.uid())
      OR (
        public.is_staff(auth.uid())
        AND (storage.foldername(name))[1] = public.current_school_id()::text
      )
    )
  );


-- ==============================================================================
-- 2. SCHOOL LOGO STORAGE BUCKET
-- ==============================================================================

-- Create public bucket for school logos
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'school-logos',
  'school-logos',
  true,  -- Public bucket (logos shown on login, certificates, etc.)
  2097152,  -- 2 MB
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE
SET public = true,
    file_size_limit = 2097152,
    allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp'];

-- Policy: Anyone can read logos (public bucket)
DROP POLICY IF EXISTS "n1 logos read" ON storage.objects;
CREATE POLICY "n1 logos read"
  ON storage.objects FOR SELECT
  USING (bucket_id = 'school-logos');

-- Policy: School Directors can upload/update/delete their school's logo
DROP POLICY IF EXISTS "n1 logos write" ON storage.objects;
CREATE POLICY "n1 logos write"
  ON storage.objects FOR ALL TO authenticated
  USING (
    bucket_id = 'school-logos'
    AND (
      public.is_platform_admin(auth.uid())
      OR (
        public.is_school_director(auth.uid())
        AND (storage.foldername(name))[1] = public.current_school_id()::text
      )
    )
  )
  WITH CHECK (
    bucket_id = 'school-logos'
    AND (
      public.is_platform_admin(auth.uid())
      OR (
        public.is_school_director(auth.uid())
        AND (storage.foldername(name))[1] = public.current_school_id()::text
      )
    )
  );


-- ==============================================================================
-- 3. MAXIMUM CONDUCT MARKS SETTING
-- ==============================================================================

-- Add logo_url and max_conduct_marks columns to school_settings
ALTER TABLE public.school_settings
  ADD COLUMN IF NOT EXISTS logo_url text,
  ADD COLUMN IF NOT EXISTS max_conduct_marks integer DEFAULT 40 CHECK (max_conduct_marks >= 10 AND max_conduct_marks <= 200);

COMMENT ON COLUMN public.school_settings.logo_url IS 'Public URL of the school logo (stored in school-logos bucket)';
COMMENT ON COLUMN public.school_settings.max_conduct_marks IS 'Maximum conduct marks per term (10-200, default 40). Students start each term with this balance.';

-- Set default max_conduct_marks for existing schools
UPDATE public.school_settings
SET max_conduct_marks = 40
WHERE max_conduct_marks IS NULL;


-- ==============================================================================
-- 4. GOOD DEED REWARD TYPE SETTING
-- ==============================================================================

-- Add school-level setting for good deed reward type
ALTER TABLE public.school_settings
  ADD COLUMN IF NOT EXISTS good_deed_reward_type text DEFAULT 'recognition' CHECK (good_deed_reward_type IN ('recognition', 'merit_points'));

COMMENT ON COLUMN public.school_settings.good_deed_reward_type IS 'School-wide setting: good deeds give recognition only, or recognition + merit points';

-- Set default for existing schools
UPDATE public.school_settings
SET good_deed_reward_type = 'recognition'
WHERE good_deed_reward_type IS NULL;


-- ==============================================================================
-- COMPLETION
-- ==============================================================================

-- All changes are idempotent and safe to run multiple times.
-- The app must implement fallbacks for:
-- - logo_url, max_conduct_marks, good_deed_reward_type in school_settings


-- =============================================================================
-- FROM n1b-fixes.sql
-- =============================================================================
-- N1b Fixes: Good Deeds Never Change Conduct Marks
-- Run manually in Supabase SQL editor.
-- Idempotent (safe to run twice).
--
-- SUMMARY:
-- 1. Recreate student_conduct_balances view to exclude good_deed marks from balance calculations
--
-- ==============================================================================
-- 1. FIX STUDENT_CONDUCT_BALANCES VIEW
-- ==============================================================================

-- Good deeds must NEVER change conduct marks.
-- Only entry_type = 'restoration' should restore marks.
-- Good deeds are tracked separately (good_deeds_count, merit_points).

DROP VIEW IF EXISTS public.student_conduct_balances;

CREATE VIEW public.student_conduct_balances
WITH (security_invoker = true) AS
SELECT
  s.id AS student_id,
  s.school_id,
  s.full_name,
  s.admission_no,
  s.class_name,
  s.class_level,
  CASE
    WHEN s.class_name ~ '[A-Z]$' THEN substring(s.class_name from '[A-Z]$')
    ELSE NULL
  END AS stream,
  s.house,
  s.parent_phone,
  t.id AS term_id,
  t.name AS term_name,
  t.starting_marks,
  -- Marks deducted (from deductions only)
  COALESCE(SUM(CASE WHEN cl.entry_type = 'deduction' THEN cl.marks ELSE 0 END), 0) AS marks_deducted,
  -- Marks restored (from restorations ONLY - good deeds do NOT restore marks)
  COALESCE(SUM(CASE WHEN cl.entry_type = 'restoration' THEN cl.marks ELSE 0 END), 0) AS marks_restored,
  -- Current marks (capped between 0 and starting_marks)
  LEAST(
    t.starting_marks,
    GREATEST(
      0,
      t.starting_marks -
      COALESCE(SUM(CASE WHEN cl.entry_type = 'deduction' THEN cl.marks ELSE 0 END), 0) +
      COALESCE(SUM(CASE WHEN cl.entry_type = 'restoration' THEN cl.marks ELSE 0 END), 0)
    )
  ) AS current_marks,
  -- Total entries
  COUNT(cl.id) AS entries_count,
  -- Good deeds count (recognition only, no marks impact)
  COALESCE(SUM(CASE WHEN cl.entry_type = 'good_deed' THEN 1 ELSE 0 END), 0) AS good_deeds_count,
  -- Merit points total
  COALESCE(SUM(cl.merit_points), 0) AS merit_points
FROM public.students s
CROSS JOIN public.academic_terms t
LEFT JOIN public.conduct_logs cl
  ON cl.student_id = s.id
  AND cl.term_id = t.id
  AND cl.school_id = s.school_id
WHERE t.is_active = true
  AND s.is_active = true
  AND t.school_id = s.school_id  -- CRITICAL: join only terms from the same school
GROUP BY s.id, s.school_id, s.full_name, s.admission_no, s.class_name, s.class_level,
         s.house, s.parent_phone, t.id, t.name, t.starting_marks;

GRANT SELECT ON public.student_conduct_balances TO authenticated;

COMMENT ON VIEW public.student_conduct_balances IS 'Student conduct balances per term. Good deeds do NOT change marks (only deductions/restorations do). Good deeds are tracked separately for recognition.';


-- ==============================================================================
-- COMPLETION
-- ==============================================================================

-- All changes are idempotent and safe to run multiple times.
-- The view now correctly excludes good_deed marks from balance calculations.


-- =============================================================================
-- FROM n4c-good-deed-settings.sql
-- =============================================================================
-- N4C: Good Deed Settings — Category Management & Audit
-- Run manually in Supabase SQL editor.
-- Idempotent (safe to run twice).
--
-- SUMMARY:
-- 1. Add audit trail for good_deed_categories changes
-- 2. Create helper functions for category management
-- 3. Grant appropriate permissions
--
-- ==============================================================================
-- 1. AUDIT TRAIL FOR GOOD DEED CATEGORIES
-- ==============================================================================

-- Check if category_audit_logs table exists before creating
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_tables
    WHERE schemaname = 'public'
    AND tablename = 'category_audit_logs'
  ) THEN
    CREATE TABLE public.category_audit_logs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      school_id uuid NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
      category_id uuid REFERENCES public.good_deed_categories(id) ON DELETE CASCADE,
      action text NOT NULL CHECK (action IN ('created', 'updated', 'activated', 'deactivated', 'deleted')),
      old_values jsonb,
      new_values jsonb,
      changed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
      changed_at timestamptz NOT NULL DEFAULT now(),
      notes text
    );

    -- Index for performance
    CREATE INDEX IF NOT EXISTS idx_category_audit_school ON public.category_audit_logs(school_id);
    CREATE INDEX IF NOT EXISTS idx_category_audit_category ON public.category_audit_logs(category_id);
    CREATE INDEX IF NOT EXISTS idx_category_audit_changed_at ON public.category_audit_logs(changed_at DESC);

    -- RLS policies
    ALTER TABLE public.category_audit_logs ENABLE ROW LEVEL SECURITY;

    -- RESTRICTIVE: Same school only
    CREATE POLICY "Same school only" ON public.category_audit_logs
      AS RESTRICTIVE
      FOR ALL
      USING (
        public.is_platform_admin(auth.uid()) OR
        (school_id = public.current_school_id() AND public.school_is_active(school_id))
      );

    -- SELECT: Only authorized staff can view audit logs
    CREATE POLICY "Authorized staff can view audit logs" ON public.category_audit_logs
      FOR SELECT
      USING (
        public.is_school_director(auth.uid()) OR
        public.has_permission(auth.uid(), 'view_audit_logs') OR
        public.has_permission(auth.uid(), 'manage_offences')
      );

    -- INSERT: Only authorized staff can create audit entries (via trigger/function)
    CREATE POLICY "Authorized staff can create audit logs" ON public.category_audit_logs
      FOR INSERT
      WITH CHECK (
        public.is_school_director(auth.uid()) OR
        public.has_permission(auth.uid(), 'manage_offences')
      );

    GRANT SELECT, INSERT ON public.category_audit_logs TO authenticated;

    COMMENT ON TABLE public.category_audit_logs IS 'Audit trail for good deed category changes. Tracks who changed what and when.';
  END IF;
END $$;

-- ==============================================================================
-- 2. HELPER FUNCTION: LOG CATEGORY CHANGE
-- ==============================================================================

-- Function to log category changes
-- Usage: SELECT log_category_change(category_id, 'updated', old_json, new_json, 'Changed default points');
CREATE OR REPLACE FUNCTION public.log_category_change(
  p_category_id uuid,
  p_action text,
  p_old_values jsonb DEFAULT NULL,
  p_new_values jsonb DEFAULT NULL,
  p_notes text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_school_id uuid;
  v_audit_id uuid;
BEGIN
  -- Get school_id from category (or use current_school_id for deleted categories)
  IF p_category_id IS NOT NULL THEN
    SELECT school_id INTO v_school_id
    FROM public.good_deed_categories
    WHERE id = p_category_id;
  END IF;

  -- Fallback to current school if category not found
  IF v_school_id IS NULL THEN
    v_school_id := public.current_school_id();
  END IF;

  -- Verify caller is from the same school (SECURITY CHECK)
  IF v_school_id != public.current_school_id() AND NOT public.is_platform_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Cannot log changes for another school';
  END IF;

  -- Insert audit log
  INSERT INTO public.category_audit_logs (
    school_id,
    category_id,
    action,
    old_values,
    new_values,
    changed_by,
    notes
  )
  VALUES (
    v_school_id,
    p_category_id,
    p_action,
    p_old_values,
    p_new_values,
    auth.uid(),
    p_notes
  )
  RETURNING id INTO v_audit_id;

  RETURN v_audit_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.log_category_change TO authenticated;

COMMENT ON FUNCTION public.log_category_change IS 'Logs a good deed category change to the audit trail. SECURITY DEFINER: checks school isolation.';

-- ==============================================================================
-- 3. TRIGGER: AUTO-AUDIT CATEGORY UPDATES
-- ==============================================================================

-- Trigger function to automatically log updates to categories
CREATE OR REPLACE FUNCTION public.audit_category_changes()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_old_values jsonb;
  v_new_values jsonb;
  v_action text;
BEGIN
  -- Determine action
  IF TG_OP = 'INSERT' THEN
    v_action := 'created';
    v_new_values := to_jsonb(NEW);
    v_old_values := NULL;
  ELSIF TG_OP = 'UPDATE' THEN
    -- Check if it's an activation/deactivation
    IF OLD.is_active = true AND NEW.is_active = false THEN
      v_action := 'deactivated';
    ELSIF OLD.is_active = false AND NEW.is_active = true THEN
      v_action := 'activated';
    ELSE
      v_action := 'updated';
    END IF;
    v_old_values := to_jsonb(OLD);
    v_new_values := to_jsonb(NEW);
  ELSIF TG_OP = 'DELETE' THEN
    v_action := 'deleted';
    v_old_values := to_jsonb(OLD);
    v_new_values := NULL;
  END IF;

  -- Log the change
  PERFORM public.log_category_change(
    COALESCE(NEW.id, OLD.id),
    v_action,
    v_old_values,
    v_new_values,
    NULL
  );

  -- Return appropriate row
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  ELSE
    RETURN NEW;
  END IF;
END;
$$;

-- Drop existing trigger if it exists
DROP TRIGGER IF EXISTS audit_good_deed_category_changes ON public.good_deed_categories;

-- Create trigger
CREATE TRIGGER audit_good_deed_category_changes
  AFTER INSERT OR UPDATE OR DELETE ON public.good_deed_categories
  FOR EACH ROW
  EXECUTE FUNCTION public.audit_category_changes();

COMMENT ON FUNCTION public.audit_category_changes IS 'Trigger function that automatically logs all changes to good_deed_categories.';

-- ==============================================================================
-- COMPLETION
-- ==============================================================================

-- All changes are idempotent and safe to run multiple times.
-- The audit system will track all category management actions.


-- =============================================================================
-- FROM n3-terms.sql
-- =============================================================================
-- N3 — Academic Years and Terms (idempotent)
-- Run this after n4c-good-deed-settings.sql
-- This script creates helper functions, academic years, and academic terms tables

-- =============================================================================
-- Helper function: has_school_role
-- =============================================================================
-- Checks if a user has a specific role

CREATE OR REPLACE FUNCTION public.has_school_role(_user_id uuid, _role text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = _user_id
      AND role::text = _role
  );
$$;

COMMENT ON FUNCTION public.has_school_role IS 'Check if a user has a specific role';

-- =============================================================================
-- Generic audit_log trigger function
-- =============================================================================
-- Generic trigger function to log INSERT/UPDATE/DELETE operations

CREATE OR REPLACE FUNCTION public.audit_log()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  school_id_val uuid;
  action_val text;
  details_val jsonb;
BEGIN
  -- Determine school_id from NEW or OLD record
  IF TG_OP = 'DELETE' THEN
    school_id_val := OLD.school_id;
  ELSE
    school_id_val := NEW.school_id;
  END IF;

  -- Determine action
  action_val := lower(TG_OP) || '_' || TG_TABLE_NAME;

  -- Build details JSON
  IF TG_OP = 'DELETE' THEN
    details_val := jsonb_build_object(
      'operation', TG_OP,
      'table', TG_TABLE_NAME,
      'old', to_jsonb(OLD)
    );
  ELSIF TG_OP = 'UPDATE' THEN
    details_val := jsonb_build_object(
      'operation', TG_OP,
      'table', TG_TABLE_NAME,
      'old', to_jsonb(OLD),
      'new', to_jsonb(NEW)
    );
  ELSE -- INSERT
    details_val := jsonb_build_object(
      'operation', TG_OP,
      'table', TG_TABLE_NAME,
      'new', to_jsonb(NEW)
    );
  END IF;

  -- Insert audit log
  INSERT INTO public.audit_logs (school_id, user_id, action, details)
  VALUES (school_id_val, auth.uid(), action_val, details_val);

  -- Return appropriate record
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  ELSE
    RETURN NEW;
  END IF;
END;
$$;

COMMENT ON FUNCTION public.audit_log IS 'Generic trigger function for audit logging';

-- =============================================================================
-- Academic Years table
-- =============================================================================

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'academic_years') THEN
    CREATE TABLE public.academic_years (
      id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
      school_id uuid NOT NULL DEFAULT public.current_school_id() REFERENCES public.schools(id) ON DELETE CASCADE,
      name text NOT NULL,
      start_date date NOT NULL,
      end_date date NOT NULL,
      is_current boolean DEFAULT false,
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now(),
      CONSTRAINT academic_years_school_name_unique UNIQUE (school_id, name),
      CONSTRAINT academic_years_dates_valid CHECK (end_date > start_date)
    );

    CREATE INDEX idx_academic_years_school ON public.academic_years(school_id);
    CREATE INDEX idx_academic_years_current ON public.academic_years(school_id, is_current) WHERE is_current = true;

    COMMENT ON TABLE public.academic_years IS 'School academic years (e.g., 2026/2027)';
  END IF;
END $$;

-- Ensure only one current year per school
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'academic_years_one_current_per_school'
  ) THEN
    CREATE UNIQUE INDEX academic_years_one_current_per_school
      ON public.academic_years(school_id)
      WHERE is_current = true;
  END IF;
END $$;

-- RLS for academic_years
ALTER TABLE public.academic_years ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
    AND tablename = 'academic_years'
    AND policyname = 'Same school only'
  ) THEN
    CREATE POLICY "Same school only" ON public.academic_years
      AS RESTRICTIVE
      USING (
        public.is_platform_admin(auth.uid())
        OR (school_id = public.current_school_id() AND public.school_is_active(school_id))
      );
  END IF;
END $$;

-- Read permission for academic_years (all staff can view)
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
    AND tablename = 'academic_years'
    AND policyname = 'Staff view academic years'
  ) THEN
    CREATE POLICY "Staff view academic years" ON public.academic_years
      FOR SELECT
      USING (
        public.is_platform_admin(auth.uid())
        OR (
          school_id = public.current_school_id()
          AND public.school_is_active(school_id)
        )
      );
  END IF;
END $$;

-- Write permission for academic_years (requires manage_terms permission)
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
    AND tablename = 'academic_years'
    AND policyname = 'Manage terms permission'
  ) THEN
    CREATE POLICY "Manage terms permission" ON public.academic_years
      FOR INSERT, UPDATE, DELETE
      USING (
        public.is_platform_admin(auth.uid())
        OR (
          school_id = public.current_school_id()
          AND public.school_is_active(school_id)
          AND (
            public.has_school_role(auth.uid(), 'school_director')
            OR public.has_permission(auth.uid(), 'manage_terms')
          )
        )
      )
      WITH CHECK (
        public.is_platform_admin(auth.uid())
        OR (
          school_id = public.current_school_id()
          AND public.school_is_active(school_id)
          AND (
            public.has_school_role(auth.uid(), 'school_director')
            OR public.has_permission(auth.uid(), 'manage_terms')
          )
        )
      );
  END IF;
END $$;

-- =============================================================================
-- Academic Terms table
-- =============================================================================

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'academic_terms') THEN
    CREATE TABLE public.academic_terms (
      id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
      school_id uuid NOT NULL DEFAULT public.current_school_id() REFERENCES public.schools(id) ON DELETE CASCADE,
      academic_year_id uuid REFERENCES public.academic_years(id) ON DELETE SET NULL,
      name text NOT NULL,
      start_date date NOT NULL,
      end_date date NOT NULL,
      starting_marks integer NOT NULL DEFAULT 40,
      is_active boolean DEFAULT false,
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now(),
      CONSTRAINT academic_terms_school_name_unique UNIQUE (school_id, name),
      CONSTRAINT academic_terms_dates_valid CHECK (end_date > start_date),
      CONSTRAINT academic_terms_starting_marks_range CHECK (starting_marks >= 10 AND starting_marks <= 200)
    );

    CREATE INDEX idx_academic_terms_school ON public.academic_terms(school_id);
    CREATE INDEX idx_academic_terms_year ON public.academic_terms(academic_year_id);
    CREATE INDEX idx_academic_terms_active ON public.academic_terms(school_id, is_active) WHERE is_active = true;

    COMMENT ON TABLE public.academic_terms IS 'School academic terms (e.g., Term 1, Term 2, Term 3)';
  ELSE
    -- Add academic_year_id column if it doesn't exist
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public'
      AND table_name = 'academic_terms'
      AND column_name = 'academic_year_id'
    ) THEN
      ALTER TABLE public.academic_terms
        ADD COLUMN academic_year_id uuid REFERENCES public.academic_years(id) ON DELETE SET NULL;

      CREATE INDEX IF NOT EXISTS idx_academic_terms_year ON public.academic_terms(academic_year_id);
    END IF;
  END IF;
END $$;

-- RLS for academic_terms
ALTER TABLE public.academic_terms ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
    AND tablename = 'academic_terms'
    AND policyname = 'Same school only'
  ) THEN
    CREATE POLICY "Same school only" ON public.academic_terms
      AS RESTRICTIVE
      USING (
        public.is_platform_admin(auth.uid())
        OR (school_id = public.current_school_id() AND public.school_is_active(school_id))
      );
  END IF;
END $$;

-- Drop old policy if it exists
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
    AND tablename = 'academic_terms'
    AND policyname = 'Discipline staff manage terms'
  ) THEN
    DROP POLICY "Discipline staff manage terms" ON public.academic_terms;
  END IF;
END $$;

-- Write permission for academic_terms (requires manage_terms permission)
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
    AND tablename = 'academic_terms'
    AND policyname = 'Manage terms permission'
  ) THEN
    CREATE POLICY "Manage terms permission" ON public.academic_terms
      FOR ALL
      USING (
        public.is_platform_admin(auth.uid())
        OR (
          school_id = public.current_school_id()
          AND public.school_is_active(school_id)
          AND (
            public.has_school_role(auth.uid(), 'school_director')
            OR public.has_permission(auth.uid(), 'manage_terms')
          )
        )
      )
      WITH CHECK (
        public.is_platform_admin(auth.uid())
        OR (
          school_id = public.current_school_id()
          AND public.school_is_active(school_id)
          AND (
            public.has_school_role(auth.uid(), 'school_director')
            OR public.has_permission(auth.uid(), 'manage_terms')
          )
        )
      );
  END IF;
END $$;

-- =============================================================================
-- Audit triggers
-- =============================================================================

-- Audit trigger for academic_years
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'audit_academic_years'
    AND tgrelid = 'public.academic_years'::regclass
  ) THEN
    CREATE TRIGGER audit_academic_years
      AFTER INSERT OR UPDATE OR DELETE ON public.academic_years
      FOR EACH ROW EXECUTE FUNCTION public.audit_log();
  END IF;
END $$;

-- Audit trigger for academic_terms
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'audit_academic_terms'
    AND tgrelid = 'public.academic_terms'::regclass
  ) THEN
    CREATE TRIGGER audit_academic_terms
      AFTER INSERT OR UPDATE OR DELETE ON public.academic_terms
      FOR EACH ROW EXECUTE FUNCTION public.audit_log();
  END IF;
END $$;

-- =============================================================================
-- Summary
-- =============================================================================
-- This script creates:
-- 1. has_school_role helper function to check user roles
-- 2. audit_log trigger function for generic audit logging
-- 3. academic_years table with RLS and audit (one current year per school)
-- 4. academic_terms table with RLS and audit (linked to academic_year_id)
-- 5. Appropriate permissions: staff can view, manage_terms permission required for writes
-- All operations are idempotent and safe to run multiple times.


-- =============================================================================
-- FROM n4-locations.sql
-- =============================================================================
-- N4 — Rwanda Location Fields (idempotent)
-- Add complete Rwanda administrative hierarchy fields to students table
-- Run this after n3-terms.sql

-- =============================================================================
-- Add location columns to students table
-- =============================================================================

-- Add province column
ALTER TABLE public.students ADD COLUMN IF NOT EXISTS province text;

-- Add district column (keep existing for backward compatibility)
-- Note: district may already exist from earlier migrations

-- Add sector column
ALTER TABLE public.students ADD COLUMN IF NOT EXISTS sector text;

-- Add cell column
ALTER TABLE public.students ADD COLUMN IF NOT EXISTS cell text;

-- Add village column
ALTER TABLE public.students ADD COLUMN IF NOT EXISTS village text;

-- Add comments for documentation
COMMENT ON COLUMN public.students.province IS 'Rwanda province (KIGALI, EAST, WEST, NORTH, SOUTH)';
COMMENT ON COLUMN public.students.district IS 'Rwanda district (e.g., Gasabo, Nyarugenge, Kicukiro)';
COMMENT ON COLUMN public.students.sector IS 'Rwanda sector';
COMMENT ON COLUMN public.students.cell IS 'Rwanda cell';
COMMENT ON COLUMN public.students.village IS 'Rwanda village';

-- =============================================================================
-- Summary
-- =============================================================================
-- This script adds the complete Rwanda administrative hierarchy to students:
-- - province (e.g., KIGALI, EAST, WEST, NORTH, SOUTH)
-- - district (e.g., Gasabo, Nyarugenge, Kicukiro)
-- - sector (e.g., Kacyiru, Kimironko, Remera)
-- - cell (administrative subdivision of sector)
-- - village (smallest administrative unit)
--
-- All columns are nullable to allow gradual migration and support
-- students who may not have complete location data.
-- The app provides "Not in list" options to handle edge cases.


-- =============================================================================
-- FROM n4b-offences.sql
-- =============================================================================
-- N4B — Offence Catalogue Editor (idempotent)
-- Run this manually in Supabase SQL Editor
-- Adds proper offence categories table and audit logging for offence management

-- =============================================================================
-- 1. CREATE OFFENCE_CATEGORIES TABLE
-- =============================================================================

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'offence_categories') THEN
    CREATE TABLE public.offence_categories (
      id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
      school_id uuid NOT NULL DEFAULT public.current_school_id() REFERENCES public.schools(id) ON DELETE CASCADE,
      name text NOT NULL,
      is_active boolean DEFAULT true,
      sort_order integer DEFAULT 0,
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now(),
      CONSTRAINT offence_categories_school_name_unique UNIQUE (school_id, name)
    );

    CREATE INDEX idx_offence_categories_school ON public.offence_categories(school_id);
    CREATE INDEX idx_offence_categories_active ON public.offence_categories(school_id, is_active) WHERE is_active = true;

    COMMENT ON TABLE public.offence_categories IS 'Offence categories per school (e.g., Academic Misconduct, Behavioral Issues)';
  END IF;
END $$;

-- RLS for offence_categories
ALTER TABLE public.offence_categories ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
    AND tablename = 'offence_categories'
    AND policyname = 'Same school only'
  ) THEN
    CREATE POLICY "Same school only" ON public.offence_categories
      AS RESTRICTIVE
      USING (
        public.is_platform_admin(auth.uid())
        OR (school_id = public.current_school_id() AND public.school_is_active(school_id))
      );
  END IF;
END $$;

-- Read permission for offence_categories (all staff can view)
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
    AND tablename = 'offence_categories'
    AND policyname = 'Staff view categories'
  ) THEN
    CREATE POLICY "Staff view categories" ON public.offence_categories
      FOR SELECT
      USING (true);
  END IF;
END $$;

-- Write permission for offence_categories (requires manage_offences permission)
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
    AND tablename = 'offence_categories'
    AND policyname = 'Manage offences permission'
  ) THEN
    CREATE POLICY "Manage offences permission" ON public.offence_categories
      FOR ALL
      USING (
        public.is_platform_admin(auth.uid())
        OR (
          school_id = public.current_school_id()
          AND public.school_is_active(school_id)
          AND (
            public.is_school_director(auth.uid())
            OR public.has_permission(auth.uid(), 'manage_offences')
          )
        )
      )
      WITH CHECK (
        public.is_platform_admin(auth.uid())
        OR (
          school_id = public.current_school_id()
          AND public.school_is_active(school_id)
          AND (
            public.is_school_director(auth.uid())
            OR public.has_permission(auth.uid(), 'manage_offences')
          )
        )
      );
  END IF;
END $$;

-- =============================================================================
-- 2. SEED DEFAULT CATEGORIES FOR EXISTING SCHOOLS
-- =============================================================================

-- Seed default categories from existing unique values in offenses_catalog
INSERT INTO public.offence_categories (school_id, name, sort_order)
SELECT DISTINCT
  school_id,
  category,
  ROW_NUMBER() OVER (PARTITION BY school_id ORDER BY category)
FROM public.offenses_catalog
WHERE category IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM public.offence_categories
    WHERE offence_categories.school_id = offenses_catalog.school_id
      AND offence_categories.name = offenses_catalog.category
  )
ON CONFLICT (school_id, name) DO NOTHING;

-- =============================================================================
-- 3. ADD category_id TO offenses_catalog (KEEP category TEXT FOR FALLBACK)
-- =============================================================================

-- Add category_id column (nullable, references offence_categories)
ALTER TABLE public.offenses_catalog
  ADD COLUMN IF NOT EXISTS category_id uuid REFERENCES public.offence_categories(id) ON DELETE SET NULL;

-- Create index for performance
CREATE INDEX IF NOT EXISTS idx_offenses_catalog_category_id ON public.offenses_catalog(category_id);

-- Link existing offenses to categories
UPDATE public.offenses_catalog o
SET category_id = c.id
FROM public.offence_categories c
WHERE o.school_id = c.school_id
  AND o.category = c.name
  AND o.category_id IS NULL;

-- =============================================================================
-- 4. ADD AUDIT TRIGGERS FOR OFFENCES CHANGES
-- =============================================================================

-- Audit trigger for offence_categories
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'audit_offence_categories'
    AND tgrelid = 'public.offence_categories'::regclass
  ) THEN
    CREATE TRIGGER audit_offence_categories
      AFTER INSERT OR UPDATE OR DELETE ON public.offence_categories
      FOR EACH ROW EXECUTE FUNCTION public.audit_log();
  END IF;
END $$;

-- Audit trigger for offenses_catalog
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'audit_offenses_catalog'
    AND tgrelid = 'public.offenses_catalog'::regclass
  ) THEN
    CREATE TRIGGER audit_offenses_catalog
      AFTER INSERT OR UPDATE OR DELETE ON public.offenses_catalog
      FOR EACH ROW EXECUTE FUNCTION public.audit_log();
  END IF;
END $$;

-- =============================================================================
-- 5. HELPER FUNCTION: Check if offence is in use
-- =============================================================================

CREATE OR REPLACE FUNCTION public.is_offence_in_use(_offence_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.conduct_logs
    WHERE offense_id = _offence_id
  );
$$;

COMMENT ON FUNCTION public.is_offence_in_use IS 'Check if an offence has been used in any conduct logs';

GRANT EXECUTE ON FUNCTION public.is_offence_in_use(uuid) TO authenticated;

-- =============================================================================
-- 6. HELPER FUNCTION: Check if category is in use
-- =============================================================================

CREATE OR REPLACE FUNCTION public.is_category_in_use(_category_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.offenses_catalog
    WHERE category_id = _category_id
      AND is_active = true
  );
$$;

COMMENT ON FUNCTION public.is_category_in_use IS 'Check if a category has any active offences';

GRANT EXECUTE ON FUNCTION public.is_category_in_use(uuid) TO authenticated;

-- =============================================================================
-- Summary
-- =============================================================================
-- This script creates:
-- 1. offence_categories table with RLS (UNIQUE per school name, soft delete with is_active)
-- 2. Adds category_id to offenses_catalog (keeps category text as fallback)
-- 3. Seeds categories from existing offenses
-- 4. Links existing offences to categories
-- 5. Adds audit triggers for all offence changes
-- 6. Helper functions to check if offence/category is in use (for safe deletion)
--
-- All operations are idempotent and safe to run multiple times.


-- =============================================================================
-- FROM n5-owner.sql
-- =============================================================================
-- N5 — Platform Owner: Workspace for Each School (idempotent)
-- Run this manually in Supabase SQL Editor
-- Creates school_payments and school_support_notes tables for platform owner only

-- =============================================================================
-- 0. HELPER FUNCTION: set_updated_at()
-- =============================================================================
-- This function automatically updates the updated_at timestamp on row updates
-- It is used by triggers on tables with updated_at columns

CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.set_updated_at IS 'Automatically update updated_at timestamp on row updates';

-- =============================================================================
-- 1. CREATE school_payments TABLE
-- =============================================================================

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'school_payments') THEN
    CREATE TABLE public.school_payments (
      id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
      school_id uuid NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
      payment_date date NOT NULL,
      amount numeric(12, 2) NOT NULL CHECK (amount > 0),
      method text NOT NULL CHECK (method IN ('MTN MoMo', 'Airtel Money', 'Bank', 'Cash')),
      reference text,
      period_covered text,
      note text,
      recorded_by uuid NOT NULL REFERENCES auth.users(id),
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now()
    );

    CREATE INDEX idx_school_payments_school ON public.school_payments(school_id);
    CREATE INDEX idx_school_payments_date ON public.school_payments(payment_date DESC);

    COMMENT ON TABLE public.school_payments IS 'Payment log for school subscriptions (platform owner only)';
  END IF;
END $$;

-- RLS for school_payments (platform owner only)
ALTER TABLE public.school_payments ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
    AND tablename = 'school_payments'
    AND policyname = 'Platform owner only'
  ) THEN
    CREATE POLICY "Platform owner only" ON public.school_payments
      AS RESTRICTIVE
      USING (public.is_platform_admin(auth.uid()));
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
    AND tablename = 'school_payments'
    AND policyname = 'Platform owner can manage payments'
  ) THEN
    CREATE POLICY "Platform owner can manage payments" ON public.school_payments
      FOR ALL
      USING (public.is_platform_admin(auth.uid()))
      WITH CHECK (public.is_platform_admin(auth.uid()));
  END IF;
END $$;

-- =============================================================================
-- 2. CREATE school_support_notes TABLE
-- =============================================================================

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'school_support_notes') THEN
    CREATE TABLE public.school_support_notes (
      id uuid DEFAULT gen_random_uuid() PRIMARY KEY,
      school_id uuid NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
      subject text NOT NULL,
      status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
      note text NOT NULL,
      created_by uuid NOT NULL REFERENCES auth.users(id),
      created_at timestamptz DEFAULT now(),
      updated_at timestamptz DEFAULT now()
    );

    CREATE INDEX idx_school_support_notes_school ON public.school_support_notes(school_id);
    CREATE INDEX idx_school_support_notes_status ON public.school_support_notes(school_id, status);
    CREATE INDEX idx_school_support_notes_created ON public.school_support_notes(created_at DESC);

    COMMENT ON TABLE public.school_support_notes IS 'Support requests and notes for schools (platform owner only)';
  END IF;
END $$;

-- RLS for school_support_notes (platform owner only)
ALTER TABLE public.school_support_notes ENABLE ROW LEVEL SECURITY;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
    AND tablename = 'school_support_notes'
    AND policyname = 'Platform owner only'
  ) THEN
    CREATE POLICY "Platform owner only" ON public.school_support_notes
      AS RESTRICTIVE
      USING (public.is_platform_admin(auth.uid()));
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
    AND tablename = 'school_support_notes'
    AND policyname = 'Platform owner can manage support notes'
  ) THEN
    CREATE POLICY "Platform owner can manage support notes" ON public.school_support_notes
      FOR ALL
      USING (public.is_platform_admin(auth.uid()))
      WITH CHECK (public.is_platform_admin(auth.uid()));
  END IF;
END $$;

-- =============================================================================
-- 3. AUDIT TRIGGERS
-- =============================================================================

-- Audit trigger for school_payments
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'audit_school_payments'
    AND tgrelid = 'public.school_payments'::regclass
  ) THEN
    CREATE TRIGGER audit_school_payments
      AFTER INSERT OR UPDATE OR DELETE ON public.school_payments
      FOR EACH ROW EXECUTE FUNCTION public.audit_log();
  END IF;
END $$;

-- Audit trigger for school_support_notes
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'audit_school_support_notes'
    AND tgrelid = 'public.school_support_notes'::regclass
  ) THEN
    CREATE TRIGGER audit_school_support_notes
      AFTER INSERT OR UPDATE OR DELETE ON public.school_support_notes
      FOR EACH ROW EXECUTE FUNCTION public.audit_log();
  END IF;
END $$;

-- =============================================================================
-- 4. UPDATED_AT TRIGGERS
-- =============================================================================

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'set_updated_at_school_payments'
    AND tgrelid = 'public.school_payments'::regclass
  ) THEN
    CREATE TRIGGER set_updated_at_school_payments
      BEFORE UPDATE ON public.school_payments
      FOR EACH ROW
      EXECUTE FUNCTION public.set_updated_at();
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'set_updated_at_school_support_notes'
    AND tgrelid = 'public.school_support_notes'::regclass
  ) THEN
    CREATE TRIGGER set_updated_at_school_support_notes
      BEFORE UPDATE ON public.school_support_notes
      FOR EACH ROW
      EXECUTE FUNCTION public.set_updated_at();
  END IF;
END $$;

-- =============================================================================
-- Summary
-- =============================================================================
-- This script creates:
-- 1. school_payments table for recording subscription payments (platform owner only)
-- 2. school_support_notes table for support requests and notes (platform owner only)
-- 3. RLS policies restricting access to platform admins only
-- 4. Audit triggers for all changes
-- 5. Updated_at triggers for automatic timestamp updates
--
-- All operations are idempotent and safe to run multiple times.


-- =============================================================================
-- FROM c1-certificates.sql
-- =============================================================================
-- C1: Certificate Studio — Database Schema
-- Idempotent script for certificate templates, issued certificates, and branding storage.
-- Safe to run multiple times. DO NOT run this script — Wix will run it manually.

-- =============================================================================
-- STORAGE BUCKET FOR SCHOOL BRANDING (signatures, stamps)
-- =============================================================================

DO $$
BEGIN
  -- Create private bucket for school signatures and stamps
  INSERT INTO storage.buckets (id, name, public)
  VALUES ('school-branding', 'school-branding', false)
  ON CONFLICT (id) DO NOTHING;
END $$;

-- Storage policies for school-branding bucket
-- Only authenticated users from the same school can read
-- Only School Directors can upload/update
DROP POLICY IF EXISTS "School staff can read own school branding" ON storage.objects;
CREATE POLICY "School staff can read own school branding"
ON storage.objects FOR SELECT
TO authenticated
USING (
  bucket_id = 'school-branding'
  AND (
    -- Extract school_id from path (format: school_id/filename)
    (storage.foldername(name))[1] = (SELECT school_id::text FROM public.profiles WHERE id = auth.uid())
    OR public.is_platform_admin(auth.uid())
  )
);

DROP POLICY IF EXISTS "School directors can upload branding" ON storage.objects;
CREATE POLICY "School directors can upload branding"
ON storage.objects FOR INSERT
TO authenticated
WITH CHECK (
  bucket_id = 'school-branding'
  AND (
    public.is_school_director(auth.uid())
    OR public.is_platform_admin(auth.uid())
  )
  AND (storage.foldername(name))[1] = (SELECT school_id::text FROM public.profiles WHERE id = auth.uid())
);

DROP POLICY IF EXISTS "School directors can update branding" ON storage.objects;
CREATE POLICY "School directors can update branding"
ON storage.objects FOR UPDATE
TO authenticated
USING (
  bucket_id = 'school-branding'
  AND (
    public.is_school_director(auth.uid())
    OR public.is_platform_admin(auth.uid())
  )
  AND (storage.foldername(name))[1] = (SELECT school_id::text FROM public.profiles WHERE id = auth.uid())
);

DROP POLICY IF EXISTS "School directors can delete branding" ON storage.objects;
CREATE POLICY "School directors can delete branding"
ON storage.objects FOR DELETE
TO authenticated
USING (
  bucket_id = 'school-branding'
  AND (
    public.is_school_director(auth.uid())
    OR public.is_platform_admin(auth.uid())
  )
  AND (storage.foldername(name))[1] = (SELECT school_id::text FROM public.profiles WHERE id = auth.uid())
);

-- =============================================================================
-- EXTEND SCHOOL_SETTINGS WITH CERTIFICATE FIELDS
-- =============================================================================

-- Add signature, stamp, and director info to school_settings
DO $$
BEGIN
  -- Signature path (storage path to PNG with transparent background)
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'school_settings'
      AND column_name = 'signature_path'
  ) THEN
    ALTER TABLE public.school_settings
    ADD COLUMN signature_path text;
  END IF;

  -- Stamp path (storage path to PNG/scan)
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'school_settings'
      AND column_name = 'stamp_path'
  ) THEN
    ALTER TABLE public.school_settings
    ADD COLUMN stamp_path text;
  END IF;

  -- Director name (for certificate signature line)
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'school_settings'
      AND column_name = 'director_name'
  ) THEN
    ALTER TABLE public.school_settings
    ADD COLUMN director_name text;
  END IF;

  -- Director title (e.g., "School Director", "Principal")
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'school_settings'
      AND column_name = 'director_title'
  ) THEN
    ALTER TABLE public.school_settings
    ADD COLUMN director_title text DEFAULT 'School Director';
  END IF;

  -- Signature last updated timestamp
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'school_settings'
      AND column_name = 'signature_updated_at'
  ) THEN
    ALTER TABLE public.school_settings
    ADD COLUMN signature_updated_at timestamptz;
  END IF;

  -- Signature last updated by (user_id)
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'school_settings'
      AND column_name = 'signature_updated_by'
  ) THEN
    ALTER TABLE public.school_settings
    ADD COLUMN signature_updated_by uuid REFERENCES auth.users(id);
  END IF;
END $$;

COMMENT ON COLUMN public.school_settings.signature_path IS 'Storage path to director signature (PNG with transparent background)';
COMMENT ON COLUMN public.school_settings.stamp_path IS 'Storage path to school stamp/seal (PNG)';
COMMENT ON COLUMN public.school_settings.director_name IS 'Full name of the director for certificate signatures';
COMMENT ON COLUMN public.school_settings.director_title IS 'Title of the director (e.g., School Director, Principal)';

-- =============================================================================
-- CERTIFICATE TEMPLATES
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.certificate_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE DEFAULT public.current_school_id(),
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('good_deed', 'student_of_period', 'graduation', 'custom')),
  title text NOT NULL,
  body text NOT NULL,
  accent_color text NOT NULL DEFAULT '#3b82f6',
  border_style text NOT NULL DEFAULT 'classic' CHECK (border_style IN ('classic', 'modern', 'minimal')),
  orientation text NOT NULL DEFAULT 'landscape' CHECK (orientation IN ('landscape', 'portrait')),
  show_signature boolean NOT NULL DEFAULT true,
  show_stamp boolean NOT NULL DEFAULT true,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid REFERENCES auth.users(id),

  UNIQUE (school_id, name)
);

COMMENT ON TABLE public.certificate_templates IS 'Certificate templates for each school';
COMMENT ON COLUMN public.certificate_templates.kind IS 'Type of certificate: good_deed, student_of_period, graduation, or custom';
COMMENT ON COLUMN public.certificate_templates.title IS 'Certificate title (supports placeholders)';
COMMENT ON COLUMN public.certificate_templates.body IS 'Certificate body text (supports placeholders like {student_name}, {class}, etc.)';
COMMENT ON COLUMN public.certificate_templates.accent_color IS 'Hex color for certificate accents';
COMMENT ON COLUMN public.certificate_templates.border_style IS 'Visual style: classic (double border), modern (gradient), minimal (simple line)';

-- Enable RLS
ALTER TABLE public.certificate_templates ENABLE ROW LEVEL SECURITY;

-- RLS policy: Same school only
DROP POLICY IF EXISTS "Same school only" ON public.certificate_templates;
CREATE POLICY "Same school only"
ON public.certificate_templates
AS RESTRICTIVE
TO authenticated
USING (
  public.is_platform_admin(auth.uid())
  OR (school_id = public.current_school_id() AND public.school_is_active(school_id))
);

-- Trigger for updated_at
DROP TRIGGER IF EXISTS set_updated_at_certificate_templates ON public.certificate_templates;
CREATE TRIGGER set_updated_at_certificate_templates
  BEFORE UPDATE ON public.certificate_templates
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- =============================================================================
-- ISSUED CERTIFICATES REGISTER
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.issued_certificates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  school_id uuid NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE DEFAULT public.current_school_id(),
  template_id uuid NOT NULL REFERENCES public.certificate_templates(id) ON DELETE RESTRICT,
  student_id uuid NOT NULL REFERENCES public.students(id) ON DELETE RESTRICT,
  conduct_log_id uuid REFERENCES public.conduct_logs(id) ON DELETE SET NULL,
  serial_no text NOT NULL,
  verification_code text NOT NULL,
  issued_by uuid NOT NULL REFERENCES auth.users(id),
  issued_at timestamptz NOT NULL DEFAULT now(),
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  revoked_at timestamptz,
  revoked_by uuid REFERENCES auth.users(id),
  revocation_reason text,

  UNIQUE (serial_no),
  UNIQUE (verification_code),
  CONSTRAINT valid_serial CHECK (serial_no ~ '^[A-Z0-9-]{10,}$')
);

COMMENT ON TABLE public.issued_certificates IS 'Register of all issued certificates with verification codes';
COMMENT ON COLUMN public.issued_certificates.serial_no IS 'Unique serial number (e.g., EPN-2026-000123)';
COMMENT ON COLUMN public.issued_certificates.verification_code IS 'Random code for QR verification (12+ characters)';
COMMENT ON COLUMN public.issued_certificates.data IS 'Snapshot of certificate data at issue time (student name, template, etc.)';
COMMENT ON COLUMN public.issued_certificates.revoked_at IS 'When the certificate was revoked (null = valid)';

-- Enable RLS
ALTER TABLE public.issued_certificates ENABLE ROW LEVEL SECURITY;

-- RLS policy: Same school only
DROP POLICY IF EXISTS "Same school only" ON public.issued_certificates;
CREATE POLICY "Same school only"
ON public.issued_certificates
AS RESTRICTIVE
TO authenticated
USING (
  public.is_platform_admin(auth.uid())
  OR (school_id = public.current_school_id() AND public.school_is_active(school_id))
);

-- Trigger for updated_at (if we add it later)
-- CREATE TRIGGER set_updated_at_issued_certificates
--   BEFORE UPDATE ON public.issued_certificates
--   FOR EACH ROW
--   EXECUTE FUNCTION public.set_updated_at();

-- =============================================================================
-- HELPER FUNCTIONS FOR CERTIFICATE OPERATIONS
-- =============================================================================

-- Generate next serial number for a school
CREATE OR REPLACE FUNCTION public.generate_certificate_serial(
  _school_id uuid,
  _prefix text DEFAULT NULL
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  school_prefix text;
  year_part text;
  next_num integer;
  serial text;
BEGIN
  -- Get school's abbreviation or use provided prefix
  IF _prefix IS NULL THEN
    SELECT COALESCE(
      (SELECT LEFT(UPPER(REGEXP_REPLACE(school_name, '[^A-Z0-9]', '', 'g')), 3)
       FROM public.school_settings WHERE school_id = _school_id),
      'SCH'
    ) INTO school_prefix;
  ELSE
    school_prefix := _prefix;
  END IF;

  -- Year part
  year_part := EXTRACT(YEAR FROM now())::text;

  -- Get next number for this school and year
  SELECT COALESCE(MAX(
    NULLIF(REGEXP_REPLACE(
      serial_no,
      '^' || school_prefix || '-' || year_part || '-',
      ''
    ), '')::integer
  ), 0) + 1
  INTO next_num
  FROM public.issued_certificates
  WHERE school_id = _school_id
    AND serial_no LIKE school_prefix || '-' || year_part || '-%';

  -- Format: PREFIX-YYYY-NNNNNN
  serial := school_prefix || '-' || year_part || '-' || LPAD(next_num::text, 6, '0');

  RETURN serial;
END;
$$;

COMMENT ON FUNCTION public.generate_certificate_serial IS 'Generate next unique serial number for certificates';

-- Generate random verification code
CREATE OR REPLACE FUNCTION public.generate_verification_code()
RETURNS text
LANGUAGE plpgsql
AS $$
DECLARE
  chars text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; -- Exclude ambiguous chars
  code text := '';
  i integer;
BEGIN
  FOR i IN 1..12 LOOP
    code := code || substr(chars, floor(random() * length(chars) + 1)::integer, 1);
  END LOOP;
  RETURN code;
END;
$$;

COMMENT ON FUNCTION public.generate_verification_code IS 'Generate random 12-character verification code for QR codes';

-- Check certificate validity (public function for verification page)
CREATE OR REPLACE FUNCTION public.verify_certificate(_verification_code text)
RETURNS TABLE (
  is_valid boolean,
  school_name text,
  student_name text,
  certificate_title text,
  issued_date timestamptz,
  status text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  SELECT
    (ic.revoked_at IS NULL) AS is_valid,
    (ic.data->>'school_name')::text AS school_name,
    (ic.data->>'student_name')::text AS student_name,
    (ic.data->>'certificate_title')::text AS certificate_title,
    ic.issued_at,
    CASE
      WHEN ic.revoked_at IS NOT NULL THEN 'revoked'
      ELSE 'valid'
    END AS status
  FROM public.issued_certificates ic
  WHERE ic.verification_code = _verification_code;

  -- Return empty row with is_valid = false if not found
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, null::text, null::text, null::text, null::timestamptz, 'not_found'::text;
  END IF;
END;
$$;

COMMENT ON FUNCTION public.verify_certificate IS 'Public function to verify certificate by code (returns limited info)';

-- Grant public access to verify function
REVOKE EXECUTE ON FUNCTION public.verify_certificate(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.verify_certificate(text) TO anon, authenticated;

-- Grant authenticated access to serial generator
GRANT EXECUTE ON FUNCTION public.generate_certificate_serial(uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.generate_verification_code() TO authenticated, service_role;

-- =============================================================================
-- SEED DEFAULT TEMPLATES FOR EXISTING SCHOOLS
-- =============================================================================

-- Seed 3 default templates for each school that doesn't have templates yet
DO $$
DECLARE
  school_rec RECORD;
BEGIN
  FOR school_rec IN SELECT id FROM public.schools WHERE status = 'active' LOOP
    -- Check if school already has templates
    IF NOT EXISTS (SELECT 1 FROM public.certificate_templates WHERE school_id = school_rec.id) THEN
      -- Insert 3 default templates
      INSERT INTO public.certificate_templates (school_id, name, kind, title, body, accent_color, border_style, show_signature, show_stamp)
      VALUES
        (
          school_rec.id,
          'Certificate of Good Conduct',
          'good_deed',
          'Certificate of Good Conduct',
          E'This is to certify that\n\n{student_name}\n\nof {class}\n\nhas been recognised for demonstrating\n\n{category}\n\non {date}\n\nThis certificate is awarded in recognition of exemplary conduct and positive behaviour. We commend this student for their outstanding character and encourage them to continue setting a positive example for their peers.',
          '#10b981',
          'classic',
          true,
          true
        ),
        (
          school_rec.id,
          'Student of the Month',
          'student_of_period',
          'Student of the Month',
          E'This is to certify that\n\n{student_name}\n\nof {class}\n\nhas been awarded Student of the Month for {term}\n\nConducted Score: {conduct_score}/{max_marks}\n\nThis student has demonstrated exceptional conduct, leadership, and positive behaviour throughout the period. They serve as an outstanding role model for their peers.',
          '#3b82f6',
          'modern',
          true,
          true
        ),
        (
          school_rec.id,
          'S6 Graduation — Certificate of Exemplary Conduct',
          'graduation',
          'Certificate of Exemplary Conduct',
          E'This is to certify that\n\n{student_name}\n\nAdmission No: {admission_no}\n\nhas completed Senior Six ({academic_year}) at {school_name} with exemplary conduct and discipline.\n\nFinal Conduct Score: {conduct_score}/{max_marks}\n\nThis student has maintained outstanding behaviour throughout their time at our school and is commended for their integrity, respect, and positive influence on the school community.',
          '#8b5cf6',
          'classic',
          true,
          true
        );
    END IF;
  END LOOP;
END $$;

-- =============================================================================
-- SUMMARY
-- =============================================================================
-- This script creates:
-- 1. Storage bucket 'school-branding' (private) with RLS policies
-- 2. Extended school_settings with signature_path, stamp_path, director_name, director_title
-- 3. certificate_templates table (school-owned, RLS enabled)
-- 4. issued_certificates table (register of all issued certificates with QR codes)
-- 5. Helper functions: generate_certificate_serial, generate_verification_code, verify_certificate
-- 6. Seeds 3 default templates for each active school
--
-- Safe to run multiple times (idempotent). All operations use IF NOT EXISTS or ON CONFLICT DO NOTHING.


-- =============================================================================
-- FROM c2-certificates.sql
-- =============================================================================
-- C2: Certificate Studio — Finish (Real QR, Issuing, Register, Templates, Bulk S6)
-- Idempotent script for completing the certificate system.
-- Safe to run multiple times. DO NOT run this script — Wix will run it manually.
--
-- This script is intentionally minimal because C1 already created the core schema.
-- C2 is primarily UI/frontend work. This script adds any missing helper functions
-- and ensures the schema is production-ready.

-- =============================================================================
-- ENSURE ALL C1 OBJECTS EXIST (Defensive Checks)
-- =============================================================================

-- Verify that certificate_templates table exists
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'certificate_templates'
  ) THEN
    RAISE EXCEPTION 'certificate_templates table not found. Please run c1-certificates.sql first.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'issued_certificates'
  ) THEN
    RAISE EXCEPTION 'issued_certificates table not found. Please run c1-certificates.sql first.';
  END IF;
END $$;

-- =============================================================================
-- ADDITIONAL HELPER FUNCTIONS (Optional Enhancements)
-- =============================================================================

-- Function to get all issued certificates for a school with student details
-- This is useful for the issued certificates register UI
CREATE OR REPLACE FUNCTION public.get_school_issued_certificates(
  _school_id uuid,
  _limit integer DEFAULT 100,
  _offset integer DEFAULT 0
)
RETURNS TABLE (
  id uuid,
  serial_no text,
  verification_code text,
  issued_at timestamptz,
  revoked_at timestamptz,
  revocation_reason text,
  student_name text,
  student_admission_no text,
  template_name text,
  certificate_data jsonb
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Verify caller belongs to the school (RLS bypass check)
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND school_id = _school_id
  ) AND NOT public.is_platform_admin(auth.uid()) THEN
    RAISE EXCEPTION 'Access denied: You do not belong to this school.';
  END IF;

  RETURN QUERY
  SELECT
    ic.id,
    ic.serial_no,
    ic.verification_code,
    ic.issued_at,
    ic.revoked_at,
    ic.revocation_reason,
    (ic.data->>'student_name')::text AS student_name,
    (ic.data->>'admission_no')::text AS student_admission_no,
    ct.name AS template_name,
    ic.data AS certificate_data
  FROM public.issued_certificates ic
  LEFT JOIN public.certificate_templates ct ON ct.id = ic.template_id
  WHERE ic.school_id = _school_id
  ORDER BY ic.issued_at DESC
  LIMIT _limit
  OFFSET _offset;
END;
$$;

COMMENT ON FUNCTION public.get_school_issued_certificates IS 'Retrieve issued certificates for a school (with student and template info)';

GRANT EXECUTE ON FUNCTION public.get_school_issued_certificates(uuid, integer, integer) TO authenticated;

-- =============================================================================
-- INDEX OPTIMIZATIONS FOR CERTIFICATE QUERIES
-- =============================================================================

-- Index for fast lookup by verification code (public verification page)
CREATE INDEX IF NOT EXISTS idx_issued_certificates_verification_code
  ON public.issued_certificates (verification_code)
  WHERE revoked_at IS NULL;

-- Index for fast lookup by serial number (search in register)
CREATE INDEX IF NOT EXISTS idx_issued_certificates_serial_no
  ON public.issued_certificates (serial_no);

-- Index for fast lookup by student (student's certificate history)
CREATE INDEX IF NOT EXISTS idx_issued_certificates_student_id
  ON public.issued_certificates (student_id, issued_at DESC);

-- Index for fast lookup by template (template usage reports)
CREATE INDEX IF NOT EXISTS idx_issued_certificates_template_id
  ON public.issued_certificates (template_id, issued_at DESC);

-- Index for fast lookup of active templates
CREATE INDEX IF NOT EXISTS idx_certificate_templates_active
  ON public.certificate_templates (school_id, is_active, kind)
  WHERE is_active = true;

-- =============================================================================
-- AUDIT TRIGGERS (Optional: Track template changes)
-- =============================================================================

-- Audit log for template edits (useful for compliance/tracking)
CREATE OR REPLACE FUNCTION public.audit_certificate_template_changes()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    INSERT INTO public.audit_logs (
      school_id,
      user_id,
      action,
      entity_type,
      entity_id,
      payload
    )
    VALUES (
      NEW.school_id,
      auth.uid(),
      'UPDATE_CERTIFICATE_TEMPLATE',
      'certificate_template',
      NEW.id,
      jsonb_build_object(
        'old_name', OLD.name,
        'new_name', NEW.name,
        'old_active', OLD.is_active,
        'new_active', NEW.is_active
      )
    );
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS audit_certificate_template_updates ON public.certificate_templates;
CREATE TRIGGER audit_certificate_template_updates
  AFTER UPDATE ON public.certificate_templates
  FOR EACH ROW
  EXECUTE FUNCTION public.audit_certificate_template_changes();

-- =============================================================================
-- VALIDATION: Ensure critical standing check exists (for S6 graduation)
-- =============================================================================

-- Check if critical_standing column exists on students table
-- (This is used for S6 graduation eligibility)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'students'
      AND column_name = 'critical_standing'
  ) THEN
    -- Add critical_standing column if it doesn't exist
    ALTER TABLE public.students
    ADD COLUMN critical_standing boolean DEFAULT false;

    COMMENT ON COLUMN public.students.critical_standing IS 'True if student is on critical standing (excludes from graduation certificates)';
  END IF;
END $$;

-- =============================================================================
-- ENSURE UNIQUENESS CONSTRAINTS ARE CORRECT
-- =============================================================================

-- Verify that serial_no is globally unique (across all schools)
-- This is critical for certificate authenticity
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE constraint_name = 'issued_certificates_serial_no_key'
      AND table_name = 'issued_certificates'
  ) THEN
    RAISE EXCEPTION 'Missing UNIQUE constraint on serial_no. Please check c1-certificates.sql.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE constraint_name = 'issued_certificates_verification_code_key'
      AND table_name = 'issued_certificates'
  ) THEN
    RAISE EXCEPTION 'Missing UNIQUE constraint on verification_code. Please check c1-certificates.sql.';
  END IF;
END $$;

-- =============================================================================
-- SUMMARY
-- =============================================================================
-- This script completes the certificate system by:
-- 1. Verifying that C1 schema exists
-- 2. Adding helper function for issued certificates register (get_school_issued_certificates)
-- 3. Creating performance indexes for verification, serial lookup, and student/template queries
-- 4. Adding audit trigger for template changes
-- 5. Ensuring critical_standing column exists on students table (for S6 graduation eligibility)
-- 6. Validating uniqueness constraints on serial_no and verification_code
--
-- The certificate system is now fully operational and production-ready.
-- All QR codes, issuing logic, template editor, and bulk S6 graduation features
-- are implemented in the frontend (TypeScript/React).
--
-- Safe to run multiple times (idempotent).


-- =============================================================================
-- FROM p1-support-view.sql
-- =============================================================================
-- ==============================================================================
-- P1: Support view audit tagging
-- ==============================================================================
-- When the platform owner works inside a school's workspace (support view), every
-- audit entry should show it was done by the platform owner. The app already adds
-- { "via": "platform_owner" } to the audit rows it writes itself; this trigger also
-- tags rows written by database triggers (terms, offences, categories, roles ...).
--
-- Safe to run more than once. It only adds one new function and one new trigger;
-- no existing function is redefined. Uses public.is_platform_admin(uuid) from
-- setup-full.sql. The app works the same before this script is run.
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.tag_platform_owner_audit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Only rows written by a signed-in platform owner are tagged.
  IF auth.uid() IS NULL OR NOT public.is_platform_admin(auth.uid()) THEN
    RETURN NEW;
  END IF;

  NEW.payload := COALESCE(NEW.payload, '{}'::jsonb) || jsonb_build_object('via', 'platform_owner');

  -- Some older triggers still write the legacy "details" column (see phase3c-fixes.sql).
  -- The column may not exist, so it is reached through jsonb instead of NEW.details.
  IF jsonb_typeof(to_jsonb(NEW) -> 'details') = 'object' THEN
    NEW := jsonb_populate_record(
      NEW,
      jsonb_build_object('details', (to_jsonb(NEW) -> 'details') || jsonb_build_object('via', 'platform_owner'))
    );
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.tag_platform_owner_audit IS
  'Adds {"via":"platform_owner"} to audit_logs rows written by the platform owner (support view).';

REVOKE EXECUTE ON FUNCTION public.tag_platform_owner_audit() FROM PUBLIC, anon;

DROP TRIGGER IF EXISTS tag_platform_owner_audit ON public.audit_logs;
CREATE TRIGGER tag_platform_owner_audit
  BEFORE INSERT ON public.audit_logs
  FOR EACH ROW EXECUTE FUNCTION public.tag_platform_owner_audit();

-- ==============================================================================
-- Verification (run manually after opening a school in support view and
-- recording something there):
--   SELECT created_at, action, school_id, payload->>'via' AS via
--   FROM public.audit_logs ORDER BY created_at DESC LIMIT 10;
-- ==============================================================================


-- =============================================================================
-- FROM student-expansion.sql
-- =============================================================================
-- SCDMS: guardian records, notification preferences and academic progression.
-- Run manually when ready. Idempotent; does NOT touch roles or existing data.
-- The app works before this is applied (new fields are skipped with a warning).

ALTER TABLE public.students
  ADD COLUMN IF NOT EXISTS father_name text,
  ADD COLUMN IF NOT EXISTS mother_name text,
  ADD COLUMN IF NOT EXISTS guardian_email text,
  ADD COLUMN IF NOT EXISTS notification_channel text NOT NULL DEFAULT 'sms',
  ADD COLUMN IF NOT EXISTS primary_contact text NOT NULL DEFAULT 'guardian',
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS academic_year text;

DO $$ BEGIN
  ALTER TABLE public.students ADD CONSTRAINT students_notification_channel_chk
    CHECK (notification_channel IN ('sms','email','both'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE public.students ADD CONSTRAINT students_primary_contact_chk
    CHECK (primary_contact IN ('father','mother','guardian'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE public.students ADD CONSTRAINT students_status_chk
    CHECK (status IN ('active','repeating','graduated'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Existing inactive students keep their state; graduates are inactive.
UPDATE public.students SET status = 'active' WHERE status IS NULL;

-- Search / filter performance for 600+ students.
CREATE INDEX IF NOT EXISTS students_class_level_stream_idx ON public.students (class_level, stream);
CREATE INDEX IF NOT EXISTS students_status_idx ON public.students (status);
CREATE INDEX IF NOT EXISTS students_full_name_idx ON public.students (full_name);

-- =============================================================================
-- FROM p4-platform-reports.sql
-- =============================================================================
ALTER TABLE public.schools
  ADD COLUMN IF NOT EXISTS paid_until date;

UPDATE public.schools
SET paid_until = trial_ends_at
WHERE paid_until IS NULL
  AND trial_ends_at IS NOT NULL;

COMMENT ON COLUMN public.schools.paid_until IS
  'Subscription coverage end date used by the platform owner overview.';

-- =============================================================================
-- FROM phase4-photos.sql
-- =============================================================================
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
