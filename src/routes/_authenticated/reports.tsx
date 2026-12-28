import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { DashboardShell } from "@/components/DashboardShell";
import { supabase } from "@/integrations/supabase/client";
import { db } from "@/lib/evidence";
import { useAuth } from "@/hooks/useAuth";
import { useSchoolSettings } from "@/hooks/useSchoolSettings";

export const Route = createFileRoute("/_authenticated/reports")({
  component: ReportsPage,
});

interface AcademicYear {
  id: string;
  name: string;
  start_date: string;
  end_date: string;
  is_current: boolean;
}

interface AcademicTerm {
  id: string;
  name: string;
  academic_year_id: string | null;
  start_date: string;
  end_date: string;
  starting_marks: number;
  is_active: boolean;
}

interface StudentRow {
  id: string;
  full_name: string;
  admission_no: string;
  class_name: string | null;
  class_level: string | null;
  stream: string | null;
  house: string | null;
  parent_phone: string | null;
  is_active: boolean;
}

interface LogRow {
  id: string;
  student_id: string;
  term_id: string | null;
  entry_type: string;
  marks: number;
  merit_points: number | null;
  reason: string | null;
  occurred_on: string;
  offenses_catalog: { title: string; category: string } | null;
  good_deed_categories: { name: string } | null;
}

interface StudentResult {
  student: StudentRow;
  starting: number;
  deductions: number;
  restorations: number;
  goodDeeds: number;
  finalMark: number;
  offenceCount: number;
}

interface ClassResult {
  className: string;
  level: string;
  stream: string;
  studentCount: number;
  average: number;
  deductionsPerStudent: number;
  warningPercent: number;
  criticalPercent: number;
  goodDeedsPerStudent: number;
  previousAverage: number | null;
  trend: number | null;
  students: StudentResult[];
}

const panel = "rounded-3xl border border-glass-line bg-glass p-5 shadow-panel backdrop-blur-2xl";

function csvCell(value: unknown) {
  const text = value == null ? "" : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function downloadCsv(filename: string, header: string[], rows: unknown[][]) {
  const csv = [header, ...rows].map((row) => row.map(csvCell).join(",")).join("\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

function weekStart(date: string) {
  const value = new Date(`${date}T00:00:00`);
  const mondayOffset = (value.getDay() + 6) % 7;
  value.setDate(value.getDate() - mondayOffset);
  return value.toISOString().slice(0, 10);
}

function classLevel(className: string | null, fallback: string | null) {
  const source = className ?? fallback ?? "";
  return source.match(/^(N\d+|P\d+|S\d+|TVET|[A-Z]+\d+)/i)?.[0]?.toUpperCase() ?? "Other";
}

function classStream(className: string | null, stream: string | null) {
  if (stream) return stream;
  const match = className?.match(/[A-Z]$/i);
  return match?.[0]?.toUpperCase() ?? "No stream";
}

function ReportsPage() {
  const { schoolId, can, loading: authLoading, school } = useAuth();
  const { data: settings } = useSchoolSettings();
  const allowed = can("view_reports");
  const maxMarks = settings?.max_conduct_marks ?? 40;
  const warningThreshold = settings?.warning_threshold ?? 30;
  const criticalThreshold = settings?.critical_threshold ?? 20;

  const [tab, setTab] = useState<"overview" | "classes" | "goodDeeds">("overview");
  const [periodMode, setPeriodMode] = useState<"term" | "date">("term");
  const [academicYearId, setAcademicYearId] = useState("");
  const [termId, setTermId] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [level, setLevel] = useState("");
  const [stream, setStream] = useState("");
  const [selectedClass, setSelectedClass] = useState<string | null>(null);

  const yearsQ = useQuery({
    queryKey: ["report-years", schoolId],
    enabled: allowed,
    queryFn: async () => {
      let query = (db.from("academic_years") as any).select("id,name,start_date,end_date,is_current").order("start_date");
      if (schoolId) query = query.eq("school_id", schoolId);
      const { data, error } = await query;
      if (error) throw error;
      return (data ?? []) as AcademicYear[];
    },
  });

  const termsQ = useQuery({
    queryKey: ["report-terms", schoolId],
    enabled: allowed,
    queryFn: async () => {
      let query = (db
        .from("academic_terms")
        .select("id,name,academic_year_id,start_date,end_date,starting_marks,is_active")
        .order("start_date") as any);
      if (schoolId) query = query.eq("school_id", schoolId);
      const { data, error } = await query;
      if (error) throw error;
      return (data ?? []) as AcademicTerm[];
    },
  });

  const studentsQ = useQuery({
    queryKey: ["report-students", schoolId],
    enabled: allowed,
    queryFn: async () => {
      let query = supabase
        .from("students")
        .select("id,full_name,admission_no,class_name,class_level,stream,house,parent_phone,is_active")
        .eq("is_active", true);
      if (schoolId) query = query.eq("school_id", schoolId);
      const { data, error } = await query;
      if (error) throw error;
      return (data ?? []) as StudentRow[];
    },
  });

  const years = yearsQ.data ?? [];
  const terms = termsQ.data ?? [];
  const students = studentsQ.data ?? [];

  const currentTerm = useMemo(
    () => terms.find((term) => term.id === termId) ?? terms.find((term) => term.is_active) ?? terms[0] ?? null,
    [terms, termId],
  );

  const effectiveYearId = academicYearId || currentTerm?.academic_year_id || "";
  const filteredTerms = useMemo(
    () => effectiveYearId ? terms.filter((term) => term.academic_year_id === effectiveYearId) : terms,
    [terms, effectiveYearId],
  );
  const effectiveTermId = periodMode === "term" ? termId || currentTerm?.id || "" : "";
  const effectiveTerm = terms.find((term) => term.id === effectiveTermId) ?? null;
  const effectiveFrom = periodMode === "term" ? effectiveTerm?.start_date ?? "" : from;
  const effectiveTo = periodMode === "term" ? effectiveTerm?.end_date ?? "" : to;

  const logsQ = useQuery({
    queryKey: ["report-logs", schoolId, effectiveTermId, effectiveFrom, effectiveTo],
    enabled: allowed && ((periodMode === "term" && !!effectiveTermId) || (periodMode === "date" && !!effectiveFrom && !!effectiveTo)),
    queryFn: async () => {
      let query = supabase
        .from("conduct_logs")
        .select("id,student_id,term_id,entry_type,marks,merit_points,reason,occurred_on,offenses_catalog(title,category),good_deed_categories(name)")
        .order("occurred_on");
      if (schoolId) query = query.eq("school_id", schoolId);
      if (effectiveTermId) query = query.eq("term_id", effectiveTermId);
      if (effectiveFrom) query = query.gte("occurred_on", effectiveFrom);
      if (effectiveTo) query = query.lte("occurred_on", effectiveTo);
      const { data, error } = await query;
      if (error) throw error;
      return (data ?? []) as unknown as LogRow[];
    },
  });

  const previousTerm = useMemo(() => {
    if (!effectiveTerm) return null;
    return [...terms]
      .filter((term) => term.start_date < effectiveTerm.start_date)
      .sort((a, b) => b.start_date.localeCompare(a.start_date))[0] ?? null;
  }, [terms, effectiveTerm]);

  const previousLogsQ = useQuery({
    queryKey: ["report-prev-logs", schoolId, previousTerm?.id],
    enabled: allowed && periodMode === "term" && !!previousTerm,
    queryFn: async () => {
      let query = supabase
        .from("conduct_logs")
        .select("id,student_id,term_id,entry_type,marks,merit_points,reason,occurred_on,offenses_catalog(title,category),good_deed_categories(name)")
        .eq("term_id", previousTerm!.id);
      if (schoolId) query = query.eq("school_id", schoolId);
      const { data, error } = await query;
      if (error) throw error;
      return (data ?? []) as unknown as LogRow[];
    },
  });

  const logs = logsQ.data ?? [];
  const previousLogs = previousLogsQ.data ?? [];

  const levelOptions = useMemo(
    () => [...new Set(students.map((student) => classLevel(student.class_name, student.class_level)).filter(Boolean))].sort(),
    [students],
  );
  const streamOptions = useMemo(
    () => [...new Set(students.map((student) => classStream(student.class_name, student.stream)).filter(Boolean))].sort(),
    [students],
  );

  const baseStudents = useMemo(
    () => students.filter((student) => {
      if (level && classLevel(student.class_name, student.class_level) !== level) return false;
      if (stream && classStream(student.class_name, student.stream) !== stream) return false;
      return true;
    }),
    [students, level, stream],
  );

  const studentResults = useMemo<StudentResult[]>(() => {
    const starting = effectiveTerm?.starting_marks ?? maxMarks;
    return baseStudents.map((student) => {
      const studentLogs = logs.filter((log) => log.student_id === student.id);
      const deductions = studentLogs.filter((log) => log.entry_type === "deduction").reduce((sum, log) => sum + (log.marks || 0), 0);
      const restorations = studentLogs.filter((log) => log.entry_type === "restoration").reduce((sum, log) => sum + (log.marks || 0), 0);
      const goodDeeds = studentLogs.filter((log) => log.entry_type === "good_deed").length;
      const offenceCount = studentLogs.filter((log) => log.entry_type === "deduction").length;
      return {
        student,
        starting,
        deductions,
        restorations,
        goodDeeds,
        finalMark: Math.max(0, Math.min(starting, starting - deductions + restorations)),
        offenceCount,
      };
    });
  }, [baseStudents, logs, effectiveTerm, maxMarks]);

  const classResults = useMemo<ClassResult[]>(() => {
    const map = new Map<string, StudentResult[]>();
    studentResults.forEach((result) => {
      const className = result.student.class_name?.trim() || "Unassigned";
      map.set(className, [...(map.get(className) ?? []), result]);
    });
    const previousStarting = previousTerm?.starting_marks ?? maxMarks;
    return [...map.entries()].map(([className, classStudents]) => {
      const classIds = new Set(classStudents.map((item) => item.student.id));
      const previousResults = baseStudents
        .filter((student) => classIds.has(student.id))
        .map((student) => {
          const rows = previousLogs.filter((log) => log.student_id === student.id);
          const deducted = rows.filter((log) => log.entry_type === "deduction").reduce((sum, log) => sum + (log.marks || 0), 0);
          const restored = rows.filter((log) => log.entry_type === "restoration").reduce((sum, log) => sum + (log.marks || 0), 0);
          return Math.max(0, Math.min(previousStarting, previousStarting - deducted + restored));
        });
      const previousAverage = previousResults.length
        ? previousResults.reduce((sum, mark) => sum + mark, 0) / previousResults.length
        : null;
      const average = classStudents.length
        ? classStudents.reduce((sum, item) => sum + item.finalMark, 0) / classStudents.length
        : 0;
      const deductionMarks = classStudents.reduce((sum, item) => sum + item.deductions, 0);
      const goodDeeds = classStudents.reduce((sum, item) => sum + item.goodDeeds, 0);
      return {
        className,
        level: classLevel(classStudents[0]?.student.class_name ?? null, classStudents[0]?.student.class_level ?? null),
        stream: classStream(classStudents[0]?.student.class_name ?? null, classStudents[0]?.student.stream ?? null),
        studentCount: classStudents.length,
        average,
        deductionsPerStudent: classStudents.length ? deductionMarks / classStudents.length : 0,
        warningPercent: classStudents.length
          ? classStudents.filter((item) => item.finalMark > criticalThreshold && item.finalMark <= warningThreshold).length / classStudents.length * 100
          : 0,
        criticalPercent: classStudents.length
          ? classStudents.filter((item) => item.finalMark <= criticalThreshold).length / classStudents.length * 100
          : 0,
        goodDeedsPerStudent: classStudents.length ? goodDeeds / classStudents.length : 0,
        previousAverage,
        trend: previousAverage == null ? null : average - previousAverage,
        students: classStudents,
      };
    }).sort((a, b) => b.average - a.average);
  }, [studentResults, baseStudents, previousLogs, previousTerm, maxMarks, criticalThreshold, warningThreshold]);

  const stats = useMemo(() => {
    const average = studentResults.length
      ? studentResults.reduce((sum, item) => sum + item.finalMark, 0) / studentResults.length
      : 0;
    const deductions = logs.filter((log) => log.entry_type === "deduction").reduce((sum, log) => sum + (log.marks || 0), 0);
    const restorations = logs.filter((log) => log.entry_type === "restoration").reduce((sum, log) => sum + (log.marks || 0), 0);
    const incidents = logs.filter((log) => log.entry_type === "deduction").length;
    const critical = studentResults.filter((item) => item.finalMark <= criticalThreshold);
    return { average, deductions, restorations, incidents, critical };
  }, [studentResults, logs, criticalThreshold]);

  const categoryData = useMemo(() => {
    const offenceMap = new Map<string, number>();
    const goodMap = new Map<string, number>();
    logs.forEach((log) => {
      if (log.entry_type === "deduction") {
        const name = log.offenses_catalog?.category ?? "Other";
        offenceMap.set(name, (offenceMap.get(name) ?? 0) + 1);
      }
      if (log.entry_type === "good_deed") {
        const name = log.good_deed_categories?.name ?? "General";
        goodMap.set(name, (goodMap.get(name) ?? 0) + 1);
      }
    });
    return {
      offences: [...offenceMap].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
      goodDeeds: [...goodMap].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
    };
  }, [logs]);

  const goodDeedsByClass = useMemo(() => {
    const map = new Map<string, number>();
    studentResults.forEach((item) => {
      const className = item.student.class_name?.trim() || "Unassigned";
      map.set(className, (map.get(className) ?? 0) + item.goodDeeds);
    });
    return [...map].map(([className, count]) => ({ className, count })).sort((a, b) => b.count - a.count);
  }, [studentResults]);

  const weekly = useMemo(() => {
    const map = new Map<string, { deductions: number; restorations: number }>();
    logs.forEach((log) => {
      const key = weekStart(log.occurred_on);
      const row = map.get(key) ?? { deductions: 0, restorations: 0 };
      if (log.entry_type === "deduction") row.deductions++;
      if (log.entry_type === "restoration") row.restorations++;
      map.set(key, row);
    });
    return [...map].sort(([a], [b]) => a.localeCompare(b)).map(([week, value]) => ({
      week: new Date(`${week}T00:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short" }),
      ...value,
    }));
  }, [logs]);

  function exportOverviewCsv() {
    downloadCsv(
      `conduct-report-${effectiveTerm?.name ?? "custom"}.csv`,
      ["Student", "Admission No", "Class", "Starting", "Deducted", "Restored", "Good Deeds", "Final Mark", "Standing"],
      studentResults.map((item) => [
        item.student.full_name,
        item.student.admission_no,
        item.student.class_name ?? "",
        item.starting,
        item.deductions,
        item.restorations,
        item.goodDeeds,
        item.finalMark,
        item.finalMark <= criticalThreshold ? "Critical" : item.finalMark <= warningThreshold ? "Warning" : "Good",
      ]),
    );
  }

  function exportClassCsv(classResult: ClassResult) {
    downloadCsv(
      `${classResult.className}-conduct-report.csv`,
      ["Student", "Admission No", "Deducted", "Restored", "Good Deeds", "Final Mark", "Out Of"],
      classResult.students.map((item) => [
        item.student.full_name,
        item.student.admission_no,
        item.deductions,
        item.restorations,
        item.goodDeeds,
        item.finalMark,
        item.starting,
      ]),
    );
  }

  function printReport() {
    window.print();
  }

  if (!allowed) {
    return (
      <DashboardShell greeting="Reports" dateLine="Conduct trends and analytics">
        <div className={panel}>
          <h3 className="font-display text-lg font-bold text-ink">Access not permitted</h3>
          <p className="mt-2 text-sm text-soft">
            {authLoading ? "Loading…" : "Your role does not have permission to view reports."}
          </p>
        </div>
      </DashboardShell>
    );
  }

  const periodLabel = periodMode === "term"
    ? effectiveTerm?.name ?? "Select a term"
    : effectiveFrom && effectiveTo ? `${effectiveFrom} to ${effectiveTo}` : "Select date range";
  const bestClass = classResults[0] ?? null;
  const needsAttention = [...classResults].sort((a, b) => a.average - b.average)[0] ?? null;
  const selectedClassResult = classResults.find((item) => item.className === selectedClass) ?? null;

  return (
    <DashboardShell greeting="Reports" dateLine={`${periodLabel} · Conduct analytics`}>
      <style>{`
        @media print {
          nav, aside, .no-print { display: none !important; }
          body { background: white !important; }
          [role="dialog"] { position: static !important; background: white !important; padding: 0 !important; overflow: visible !important; }
          .print-shell { width: 100%; }
          .print-card { break-inside: avoid; border: 1px solid #ddd !important; box-shadow: none !important; }
        }
      `}</style>
      <div className="no-print mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-2xl font-bold text-ink">Conduct reports</h2>
          <p className="text-sm text-soft">{periodLabel}</p>
        </div>
        <button onClick={exportOverviewCsv} disabled={!studentResults.length} className="rounded-xl bg-brand px-4 py-2.5 text-sm font-semibold text-on-brand disabled:opacity-50">
          Export filtered CSV
        </button>
      </div>

      <div className="no-print mb-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-6">
        <select value={academicYearId} onChange={(e) => { setAcademicYearId(e.target.value); setTermId(""); }} className="rounded-xl border border-hairline bg-glass px-3 py-2 text-sm text-ink">
          <option value="">All academic years</option>
          {years.map((year) => <option key={year.id} value={year.id}>{year.name}</option>)}
        </select>
        <select value={periodMode} onChange={(e) => setPeriodMode(e.target.value as "term" | "date")} className="rounded-xl border border-hairline bg-glass px-3 py-2 text-sm text-ink">
          <option value="term">Academic term</option>
          <option value="date">Custom date range</option>
        </select>
        {periodMode === "term" ? (
          <select value={effectiveTermId} onChange={(e) => setTermId(e.target.value)} className="rounded-xl border border-hairline bg-glass px-3 py-2 text-sm text-ink">
            <option value="">Select term</option>
            {filteredTerms.map((term) => <option key={term.id} value={term.id}>{term.name}</option>)}
          </select>
        ) : (
          <>
            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="rounded-xl border border-hairline bg-glass px-3 py-2 text-sm text-ink" />
            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="rounded-xl border border-hairline bg-glass px-3 py-2 text-sm text-ink" />
          </>
        )}
        <select value={level} onChange={(e) => setLevel(e.target.value)} className="rounded-xl border border-hairline bg-glass px-3 py-2 text-sm text-ink">
          <option value="">All levels</option>
          {levelOptions.map((item) => <option key={item} value={item}>{item}</option>)}
        </select>
        <select value={stream} onChange={(e) => setStream(e.target.value)} className="rounded-xl border border-hairline bg-glass px-3 py-2 text-sm text-ink">
          <option value="">All streams</option>
          {streamOptions.map((item) => <option key={item} value={item}>{item}</option>)}
        </select>
      </div>

      <div className="no-print mb-5 flex flex-wrap gap-2">
        {([
          ["overview", "Overview"],
          ["classes", "Classes"],
          ["goodDeeds", "Good deeds"],
        ] as const).map(([key, label]) => (
          <button key={key} onClick={() => setTab(key)} className={tab === key ? "rounded-xl bg-brand px-4 py-2 text-sm font-semibold text-on-brand" : "rounded-xl border border-hairline px-4 py-2 text-sm font-semibold text-soft"}>
            {label}
          </button>
        ))}
      </div>

      {tab === "overview" && (
        <div className="print-shell space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <ReportStat label="Average conduct score" value={`${stats.average.toFixed(1)}/${maxMarks}`} />
            <ReportStat label="Deductions" value={`${stats.deductions}`} />
            <ReportStat label="Restorations" value={`${stats.restorations}`} />
            <ReportStat label="Critical students" value={`${stats.critical.length}`} danger />
          </div>
          <div className="grid gap-6 lg:grid-cols-2">
            <div className={`${panel} print-card`}>
              <h3 className="font-display text-lg font-bold text-ink">Offences by category</h3>
              <div className="mt-4 h-64">
                {categoryData.offences.length ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={categoryData.offences} layout="vertical" margin={{ left: 20 }}>
                      <CartesianGrid strokeDasharray="3 3" horizontal={false} />
                      <XAxis type="number" allowDecimals={false} />
                      <YAxis type="category" dataKey="name" width={110} />
                      <Tooltip />
                      <Bar dataKey="count" fill="var(--color-brand)" radius={[0, 8, 8, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                ) : <Empty />}
              </div>
            </div>
            <div className={`${panel} print-card`}>
              <h3 className="font-display text-lg font-bold text-ink">Weekly conduct trend</h3>
              <div className="mt-4 h-64">
                {weekly.length ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={weekly}>
                      <CartesianGrid strokeDasharray="3 3" />
                      <XAxis dataKey="week" />
                      <YAxis allowDecimals={false} />
                      <Tooltip />
                      <Line type="monotone" dataKey="deductions" stroke="var(--color-brand)" strokeWidth={2.5} />
                      <Line type="monotone" dataKey="restorations" stroke="var(--color-accent)" strokeWidth={2.5} />
                    </LineChart>
                  </ResponsiveContainer>
                ) : <Empty />}
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === "classes" && (
        <div className="print-shell space-y-6">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
            <h3 className="font-display text-xl font-bold text-ink">Class conduct ranking</h3>
            <button onClick={printReport} className="no-print rounded-xl border border-hairline px-4 py-2 text-sm font-semibold text-ink">Print / Save as PDF</button>
          </div>
          <div className="print-card mb-4 flex items-center gap-4 border-b border-hairline pb-4">
            {settings?.logo_url && <img src={settings.logo_url} alt="" className="h-14 w-14 object-contain" />}
            <div>
              <p className="font-bold text-ink">{settings?.school_name ?? school?.name ?? "School"}</p>
              <p className="text-sm text-soft">{periodLabel} · Printed {new Date().toLocaleDateString("en-GB")}</p>
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className={`${panel} print-card`}>
              <p className="text-xs font-semibold uppercase tracking-wider text-faint">Best behaved class</p>
              <p className="mt-2 text-xl font-bold text-ok">{bestClass?.className ?? "—"}</p>
              <p className="text-sm text-soft">{bestClass ? `${bestClass.average.toFixed(1)} average score` : "No class data"}</p>
            </div>
            <div className={`${panel} print-card`}>
              <p className="text-xs font-semibold uppercase tracking-wider text-faint">Needs attention</p>
              <p className="mt-2 text-xl font-bold text-danger">{needsAttention?.className ?? "—"}</p>
              <p className="text-sm text-soft">{needsAttention ? `${needsAttention.criticalPercent.toFixed(0)}% critical students` : "No class data"}</p>
            </div>
          </div>
          <div className="grid gap-3 md:hidden">
            {classResults.map((item, index) => (
              <article key={item.className} className={`${panel} print-card`}>
                <div className="flex items-start justify-between gap-3">
                  <button onClick={() => setSelectedClass(item.className)} className="no-print text-left text-sm font-bold text-brand underline">{item.className}</button>
                  <span className="text-xs font-bold text-faint">#{index + 1}</span>
                </div>
                <dl className="mt-3 grid grid-cols-2 gap-3 text-xs">
                  <div><dt className="text-faint">Average</dt><dd className="mt-1 text-sm font-bold text-ink">{item.average.toFixed(1)}</dd></div>
                  <div><dt className="text-faint">Deductions/student</dt><dd className="mt-1 text-sm font-bold text-ink">{item.deductionsPerStudent.toFixed(2)}</dd></div>
                  <div><dt className="text-faint">Warning</dt><dd className="mt-1 text-sm font-bold text-warn">{item.warningPercent.toFixed(0)}%</dd></div>
                  <div><dt className="text-faint">Critical</dt><dd className="mt-1 text-sm font-bold text-danger">{item.criticalPercent.toFixed(0)}%</dd></div>
                </dl>
              </article>
            ))}
            {!classResults.length && <p className={`${panel} py-8 text-center text-sm text-soft`}>No class data for this period.</p>}
          </div>
          <div className={`${panel} print-card hidden overflow-x-auto md:block`}>
            <table className="w-full text-left text-sm">
              <thead className="text-xs uppercase tracking-wide text-faint">
                <tr>
                  <th className="py-2">Rank</th><th>Class</th><th>Average score</th><th>Deductions/student</th>
                  <th>Warning</th><th>Critical</th><th>Good deeds/student</th><th>Trend</th>
                </tr>
              </thead>
              <tbody>
                {classResults.map((item, index) => (
                  <tr key={item.className} className="border-t border-hairline">
                    <td className="py-3 font-bold text-ink">{index + 1}</td>
                    <td>
                      <button onClick={() => setSelectedClass(item.className)} className="no-print font-semibold text-brand underline">{item.className}</button>
                      <span className="hidden print:inline font-semibold text-ink">{item.className}</span>
                    </td>
                    <td className="text-ink">{item.average.toFixed(1)}</td>
                    <td className="text-ink">{item.deductionsPerStudent.toFixed(2)}</td>
                    <td className="text-warn">{item.warningPercent.toFixed(0)}%</td>
                    <td className="text-danger">{item.criticalPercent.toFixed(0)}%</td>
                    <td className="text-ok">{item.goodDeedsPerStudent.toFixed(2)}</td>
                    <td className={item.trend == null ? "text-soft" : item.trend >= 0 ? "font-bold text-ok" : "font-bold text-danger"}>
                      {item.trend == null ? "—" : `${item.trend >= 0 ? "↑" : "↓"} ${Math.abs(item.trend).toFixed(1)}`}
                    </td>
                  </tr>
                ))}
                {!classResults.length && <tr><td colSpan={8} className="py-8 text-center text-soft">No class data for this period.</td></tr>}
              </tbody>
            </table>
          </div>
          <div className="grid gap-6 lg:grid-cols-2">
            <ComparisonPanel title="Streams within a level" rows={comparisonByLevel(classResults)} />
            <ComparisonPanel title="Level comparison" rows={comparisonByLevel(classResults, true)} />
          </div>
        </div>
      )}

      {tab === "goodDeeds" && (
        <div className="grid gap-6 lg:grid-cols-2">
          <div className={`${panel} print-card`}>
            <h3 className="font-display text-lg font-bold text-ink">Good deeds by category</h3>
            <div className="mt-4 h-72">
              {categoryData.goodDeeds.length ? (
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={categoryData.goodDeeds} layout="vertical" margin={{ left: 20 }}>
                    <CartesianGrid strokeDasharray="3 3" horizontal={false} />
                    <XAxis type="number" allowDecimals={false} />
                    <YAxis type="category" dataKey="name" width={120} />
                    <Tooltip />
                    <Bar dataKey="count" fill="var(--color-accent)" radius={[0, 8, 8, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              ) : <Empty />}
            </div>
          </div>
          <div className={`${panel} print-card overflow-x-auto`}>
            <h3 className="font-display text-lg font-bold text-ink">Good deeds by class</h3>
            <table className="mt-4 w-full text-left text-sm">
              <thead className="text-xs uppercase tracking-wide text-faint"><tr><th className="py-2">Class</th><th>Count</th></tr></thead>
              <tbody>
                {goodDeedsByClass.map((item) => (
                  <tr key={item.className} className="border-t border-hairline"><td className="py-3 font-semibold text-ink">{item.className}</td><td className="text-ok">{item.count}</td></tr>
                ))}
                {!goodDeedsByClass.length && <tr><td colSpan={2} className="py-8 text-center text-soft">No good deeds in this period.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {selectedClassResult && (
        <ClassReportDialog
          open
          onClose={() => setSelectedClass(null)}
          classResult={selectedClassResult}
          periodLabel={periodLabel}
          settingsName={settings?.school_name ?? school?.name ?? "School"}
          logoUrl={settings?.logo_url ?? null}
          logs={logs}
          criticalThreshold={criticalThreshold}
          warningThreshold={warningThreshold}
          printReport={printReport}
          exportCsv={() => exportClassCsv(selectedClassResult)}
        />
      )}
    </DashboardShell>
  );
}

function ReportStat({ label, value, danger = false }: { label: string; value: string; danger?: boolean }) {
  return (
    <div className={`${panel} print-card`}>
      <p className="text-xs font-semibold uppercase tracking-[0.12em] text-faint">{label}</p>
      <p className={`mt-2 text-2xl font-bold ${danger ? "text-danger" : "text-ink"}`}>{value}</p>
    </div>
  );
}

function Empty() {
  return <div className="grid h-full place-items-center text-sm text-soft">No data for this period.</div>;
}

function comparisonByLevel(results: ClassResult[], byLevel = false) {
  const map = new Map<string, ClassResult[]>();
  results.forEach((item) => {
    const key = byLevel ? item.level : `${item.level} · ${item.stream}`;
    map.set(key, [...(map.get(key) ?? []), item]);
  });
  return [...map.entries()].map(([name, rows]) => ({
    name,
    average: rows.reduce((sum, row) => sum + row.average, 0) / rows.length,
  })).sort((a, b) => b.average - a.average);
}

function ComparisonPanel({ title, rows }: { title: string; rows: { name: string; average: number }[] }) {
  return (
    <div className={`${panel} print-card`}>
      <h3 className="font-display text-lg font-bold text-ink">{title}</h3>
      <div className="mt-4 h-64">
        {rows.length ? (
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={rows}>
              <CartesianGrid strokeDasharray="3 3" />
              <XAxis dataKey="name" />
              <YAxis />
              <Tooltip />
              <Bar dataKey="average" name="Average" fill="var(--color-brand)" radius={[8, 8, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        ) : <Empty />}
      </div>
    </div>
  );
}

function ClassReportDialog({
  open,
  onClose,
  classResult,
  periodLabel,
  settingsName,
  logoUrl,
  logs,
  criticalThreshold,
  warningThreshold,
  printReport,
  exportCsv,
}: {
  open: boolean;
  onClose: () => void;
  classResult: ClassResult;
  periodLabel: string;
  settingsName: string;
  logoUrl: string | null;
  logs: LogRow[];
  criticalThreshold: number;
  warningThreshold: number;
  printReport: () => void;
  exportCsv: () => void;
}) {
  const studentIds = new Set(classResult.students.map((item) => item.student.id));
  const classLogs = logs.filter((log) => studentIds.has(log.student_id));
  const offenceMap = new Map<string, number>();
  const goodMap = new Map<string, number>();
  classLogs.forEach((log) => {
    if (log.entry_type === "deduction") {
      const name = log.offenses_catalog?.title ?? log.reason ?? "Other";
      offenceMap.set(name, (offenceMap.get(name) ?? 0) + 1);
    }
    if (log.entry_type === "good_deed") {
      const name = log.good_deed_categories?.name ?? log.reason ?? "General";
      goodMap.set(name, (goodMap.get(name) ?? 0) + 1);
    }
  });
  const topOffences = [...offenceMap].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count).slice(0, 5);
  const topGoodDeeds = [...goodMap].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count).slice(0, 5);
  const worst = [...classResult.students].sort((a, b) => a.finalMark - b.finalMark).slice(0, 5);
  const mostImproved = [...classResult.students].sort((a, b) => (b.restorations - b.deductions) - (a.restorations - a.deductions)).slice(0, 5);
  const weeklyMap = new Map<string, number>();
  classLogs.forEach((log) => {
    if (log.entry_type !== "deduction") return;
    const week = weekStart(log.occurred_on);
    weeklyMap.set(week, (weeklyMap.get(week) ?? 0) + log.marks);
  });
  const chartData = [...weeklyMap].sort(([a], [b]) => a.localeCompare(b)).map(([week, marks]) => ({
    week: new Date(`${week}T00:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short" }),
    marks,
  }));

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-black/50 p-3" role="dialog" aria-modal="true">
      <div className="mx-auto max-w-6xl rounded-3xl bg-white p-5 text-slate-900 shadow-2xl print-shell">
        <div className="mb-5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            {logoUrl && <img src={logoUrl} alt="" className="h-14 w-14 object-contain" />}
            <div>
              <h2 className="text-xl font-bold">{settingsName} · {classResult.className}</h2>
              <p className="text-sm text-slate-600">{periodLabel} · {new Date().toLocaleDateString("en-GB")}</p>
            </div>
          </div>
          <div className="no-print flex gap-2">
            <button onClick={exportCsv} className="rounded-xl border px-3 py-2 text-sm">Export report card CSV</button>
            <button onClick={printReport} className="rounded-xl bg-blue-600 px-3 py-2 text-sm font-semibold text-white">Print / Save as PDF</button>
            <button onClick={onClose} className="rounded-xl border px-3 py-2 text-sm">Close</button>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-left text-sm">
            <thead><tr className="border-b"><th className="py-2">Student</th><th>Admission No</th><th>Final mark</th><th>Deductions</th><th>Good deeds</th><th>Standing</th></tr></thead>
            <tbody>
              {[...classResult.students].sort((a, b) => b.finalMark - a.finalMark).map((item) => (
                <tr key={item.student.id} className="border-b">
                  <td className="py-2 font-semibold">{item.student.full_name}</td>
                  <td>{item.student.admission_no}</td>
                  <td>{item.finalMark}/{item.starting}</td>
                  <td>{item.deductions}</td>
                  <td>{item.goodDeeds}</td>
                  <td>{item.finalMark <= criticalThreshold ? "Critical" : item.finalMark <= warningThreshold ? "Warning" : "Good"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mt-5 grid gap-4 md:grid-cols-2">
          <MiniList title="Top offences" rows={topOffences} />
          <MiniList title="Good deeds" rows={topGoodDeeds} />
          <MiniList title="Worst students" rows={worst.map((item) => ({ name: item.student.full_name, count: item.finalMark }))} />
          <MiniList title="Most improved" rows={mostImproved.map((item) => ({ name: item.student.full_name, count: item.restorations - item.deductions }))} />
        </div>
        <div className="mt-5 h-64">
          {chartData.length ? (
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="week" />
                <YAxis allowDecimals={false} />
                <Tooltip />
                <Line type="monotone" dataKey="marks" name="Deducted marks" stroke="#ef4444" strokeWidth={2.5} />
              </LineChart>
            </ResponsiveContainer>
          ) : <Empty />}
        </div>
      </div>
    </div>
  );
}

function MiniList({ title, rows }: { title: string; rows: { name: string; count: number }[] }) {
  return (
    <div className="rounded-xl border p-4">
      <h3 className="font-bold">{title}</h3>
      <div className="mt-2 space-y-1 text-sm">
        {rows.map((row) => <p key={row.name} className="flex justify-between gap-3"><span>{row.name}</span><strong>{row.count}</strong></p>)}
        {!rows.length && <p className="text-slate-500">No data.</p>}
      </div>
    </div>
  );
}
