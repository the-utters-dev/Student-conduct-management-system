import { Link, LinkProps, useNavigate, useRouterState } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  ArrowLeft,
  BarChart3,
  Building2,
  Camera,
  ChevronDown,
  ClipboardCheck,
  LayoutDashboard,
  Menu,
  MoreHorizontal,
  Settings,
  Users,
} from "lucide-react";
import avatar from "@/assets/avatar.png";
import { useAuth } from "@/hooks/useAuth";
import { useSchoolSettings } from "@/hooks/useSchoolSettings";
import { useConductStandings } from "@/hooks/useConductStandings";
import { SchoolPicker, SupportViewBanner } from "@/components/SupportView";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";
import { getSchoolBillingStatus } from "@/lib/billing.functions";

// Pages that show one school's data. The platform owner must pick a school (support view) first.
const SCHOOL_PAGES = new Set(["/", "/students", "/conduct-actions", "/reports", "/audit-logs"]);

const NAV_ITEMS = [
  { label: "Dashboard", to: "/", letter: "D", disciplineOnly: false, icon: LayoutDashboard },
  { label: "Students", to: "/students", letter: "S", disciplineOnly: false, icon: Users },
  { label: "Conduct Actions", to: "/conduct-actions", letter: "A", disciplineOnly: false, icon: ClipboardCheck },
  { label: "Reports", to: "/reports", letter: "R", disciplineOnly: false, icon: BarChart3 },
  { label: "Audit Logs", to: "/audit-logs", letter: "L", disciplineOnly: false, icon: ClipboardCheck },
  { label: "Settings", to: "/settings", letter: "S", disciplineOnly: false, icon: Settings },
  { label: "Platform", to: "/platform", letter: "P", disciplineOnly: false, adminOnly: true, icon: Building2 },
] as {
  label: string;
  to: "/" | "/students" | "/conduct-actions" | "/reports" | "/audit-logs" | "/settings" | "/platform";
  letter: string;
  disciplineOnly: boolean;
  adminOnly?: boolean;
  icon: typeof LayoutDashboard;
}[];

type NavItem = (typeof NAV_ITEMS)[number];

function SidebarLink({
  item,
  active,
  collapsed = false,
  onNavigate,
}: {
  item: NavItem;
  active: boolean;
  collapsed?: boolean;
  onNavigate?: () => void;
}) {
  const Icon = item.icon;
  return (
    <Link
      to={item.to}
      activeOptions={{ exact: true }}
      onClick={onNavigate}
      className={
        active
          ? "flex items-center gap-3 rounded-2xl bg-brand/10 px-3 py-2.5 ring-1 ring-brand/20"
          : "flex items-center gap-3 rounded-2xl px-3 py-2.5 transition hover:bg-glass-bright"
      }
    >
      <span
        className={
          active
            ? "grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-brand text-white shadow-brand-glow"
            : "grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-glass-bright text-soft ring-1 ring-hairline"
        }
      >
        <Icon size={16} aria-hidden="true" />
      </span>
      {!collapsed && (
        <span
          className={active ? "text-sm font-semibold text-ink" : "text-sm font-medium text-body"}
        >
          {item.label}
        </span>
      )}
    </Link>
  );
}

interface DashboardShellProps {
  greeting: string;
  dateLine: string;
  children: ReactNode;
}

export function DashboardShell({ greeting, dateLine, children }: DashboardShellProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [railCollapsed, setRailCollapsed] = useState(false);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const locationSearch = useRouterState({ select: (s) => s.location.search });
  const navigate = useNavigate();
  const { profile, school: tenantSchool, role, scope, isDisciplineStaff, isPlatformAdmin, supportView, tenancyEnabled, schoolId, can, roleLabel, signOut } = useAuth();
  const statusFn = useServerFn(getSchoolBillingStatus);
  const billingStatus = useQuery({
    queryKey: ["billing-status", schoolId],
    queryFn: () => statusFn({ data: { school_id: schoolId! } }),
    enabled: Boolean(schoolId),
    refetchInterval: (query) => query.state.data?.mode === "read_only" ? 10_000 : false,
    refetchOnWindowFocus: true,
  });
  const isBillingDestination =
    pathname === "/settings" &&
    (locationSearch as { tab?: string }).tab === "billing" &&
    (role === "school_director" || role === "school_leader");
  const needsSchoolPick = isPlatformAdmin && !supportView && tenancyEnabled && SCHOOL_PAGES.has(pathname);
  const navItems = NAV_ITEMS.filter(
    (i) =>
      (!i.disciplineOnly || isDisciplineStaff) &&
      (!i.adminOnly || isPlatformAdmin) &&
      // Hide audit logs if user doesn't have permission
      (i.to !== "/audit-logs" || can("view_audit_logs")) &&
      // Hide reports if user doesn't have permission
      (i.to !== "/reports" || can("view_reports")),
  );
  const blocked = !isPlatformAdmin && tenancyEnabled && profile
    ? !schoolId && !role
      ? "Your account is waiting for your school to activate it. A School Director will assign you a role and school."
      : !schoolId
        ? "Your account isn't linked to a school yet. Ask your platform administrator to assign you."
        : tenantSchool && tenantSchool.status !== "active" && !isBillingDestination
          ? `${tenantSchool.name}'s subscription is ${tenantSchool.status}. Contact your platform administrator to restore access.`
          : billingStatus.data?.mode === "read_only" && !isBillingDestination
            ? "Your school is in read-only billing mode. Renew the subscription to restore editing access."
          : null
    : null;
  const roleLabelText = role ? roleLabel(role) : null;
  const { data: school } = useSchoolSettings();
  const schoolName = isPlatformAdmin && !supportView
    ? "SCDMS Platform"
    : (tenantSchool?.name || school?.school_name || "Your School");
  const { atRisk, criticalCount } = useConductStandings();
  const openCases = atRisk.length;
  const displayName = profile?.full_name?.trim() || profile?.email || "Staff member";
  const scopeBadge = scope === "Female" ? "Girls" : scope === "Male" ? "Boys" : null;

  const routeLabels: Record<string, string> = {
    "/": "Dashboard",
    "/students": "Students",
    "/conduct-actions": "Conduct Actions",
    "/reports": "Reports",
    "/audit-logs": "Audit Logs",
    "/settings": "Settings",
    "/settings/certificates": "Certificates",
    "/certificates/bulk": "Bulk Certificates",
    "/certificate": "Certificate",
    "/platform": "Platform",
  };
  const segments = pathname.split("/").filter(Boolean);
  const breadcrumbItems = segments.map((segment, index) => {
    const path = `/${segments.slice(0, index + 1).join("/")}`;
    return {
      label: routeLabels[path] ?? (segment.startsWith("$") ? "Details" : segment.replace(/-/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase()) ),
      path,
    };
  });
  if (!breadcrumbItems.length) breadcrumbItems.push({ label: "Dashboard", path: "/" });

  const handleBack = () => {
    const hasInternalHistory = typeof window.history.state?.idx === "number" && window.history.state.idx > 0;
    if (hasInternalHistory) {
      window.history.back();
      return;
    }
    const parentPath = breadcrumbItems.length > 1
      ? breadcrumbItems[breadcrumbItems.length - 2]?.path ?? "/"
      : "/";
    if (parentPath === "/students") navigate({ to: "/students" });
    else if (parentPath === "/conduct-actions") navigate({ to: "/conduct-actions" });
    else if (parentPath === "/reports") navigate({ to: "/reports" });
    else if (parentPath === "/audit-logs") navigate({ to: "/audit-logs" });
    else if (parentPath === "/settings") navigate({ to: "/settings", search: { tab: "profile" } });
    else if (parentPath === "/platform") navigate({ to: "/platform" });
    else navigate({ to: "/" });
  };

  const isDisciplineRole = role === "matron" || role === "patron" || role === "master_of_discipline" || role === "discipline_admin";
  const isDirectorRole = role === "school_director" || role === "school_leader";
  const quickActions = isDisciplineRole
    ? [{ label: "Camera entry", to: "/conduct-actions", icon: Camera, hash: "camera" }]
    : isDirectorRole
      ? [
          { label: "Billing & plan", to: "/settings", icon: Building2, search: { tab: "billing" }, hash: undefined },
          { label: "Compliance", to: "/audit-logs", icon: ClipboardCheck, hash: undefined },
        ]
      : isPlatformAdmin
        ? [{ label: "Platform schools", to: "/platform", icon: Building2, hash: undefined }]
        : [];

  const bottomPrimary = navItems.filter((item) => ["/", "/students", "/conduct-actions"].includes(item.to));

  return (
    <div className="relative min-h-screen overflow-x-clip font-sans text-body antialiased">
      <div className="app-canvas" />
      <div className="bloom bloom-a" />
      <div className="bloom bloom-b" />
      <div className="bloom bloom-c" />

      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 md:hidden">
          <button
            type="button"
            aria-label="Close navigation menu"
            className="absolute inset-0 bg-slate-950/35"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside
            id="mobile-navigation"
            className="relative h-full w-[min(20rem,85vw)] overflow-y-auto border-r border-glass-line bg-glass p-4 shadow-panel-lg backdrop-blur-2xl"
          >
            <div className="flex items-center gap-3 px-2 py-3">
              {school?.logo_url ? (
                <img src={school.logo_url} alt="School logo" className="h-11 w-11 rounded-2xl object-cover ring-1 ring-hairline" />
              ) : (
                <div className="grid h-11 w-11 place-items-center rounded-2xl bg-linear-to-br from-brand to-accent text-on-brand shadow-brand-glow">
                  <span className="font-display text-lg font-bold">S</span>
                </div>
              )}
              <div className="leading-tight">
                <div className="font-display text-[15px] font-bold text-ink">{schoolName}</div>
                <div className="text-[11px] uppercase tracking-[0.14em] text-faint">
                  Conduct &amp; Discipline
                </div>
              </div>
            </div>
            <div className="mt-5 px-1">
              <div className="mb-2 px-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-faint">
                Main
              </div>
              <nav aria-label="Main navigation" className="space-y-1">
                {navItems.map((item) => (
                  <SidebarLink
                    key={item.to}
                    item={item}
                    active={pathname === item.to}
                    onNavigate={() => setMobileMenuOpen(false)}
                  />
                ))}
              </nav>
            </div>
          </aside>
        </div>
      )}

      <div className="relative mx-auto flex min-h-screen max-w-[1440px] gap-3 p-3 pb-20 md:gap-4 md:p-4 md:pb-4 xl:gap-6 xl:p-6">
        <aside className={`${railCollapsed ? "md:w-20" : "md:w-56 xl:w-64"} hidden shrink-0 rounded-lg border border-glass-line bg-glass shadow-panel backdrop-blur-2xl md:sticky md:top-4 md:block md:h-[calc(100vh-2rem)] md:overflow-y-auto xl:top-6 xl:h-[calc(100vh-3rem)] transition-[width] duration-200`}>
          <button
            type="button"
            onClick={() => setRailCollapsed((collapsed) => !collapsed)}
            aria-label={railCollapsed ? "Expand navigation rail" : "Collapse navigation rail"}
            aria-expanded={!railCollapsed}
            className="absolute z-20 mt-3 hidden h-8 w-8 -translate-x-1/2 place-items-center rounded-lg border border-hairline bg-glass-bright text-soft shadow-panel md:grid"
          >
            <ChevronDown size={15} className={railCollapsed ? "-rotate-90" : "rotate-90"} aria-hidden="true" />
          </button>
          <div className={`flex items-center gap-3 py-6 ${railCollapsed ? "justify-center px-2" : "px-6"}`}>
            {school?.logo_url ? (
              <img src={school.logo_url} alt="School logo" className="h-11 w-11 rounded-2xl object-cover ring-1 ring-hairline" />
            ) : (
              <div className="grid h-11 w-11 place-items-center rounded-2xl bg-linear-to-br from-brand to-accent text-on-brand shadow-brand-glow">
                <span className="font-display text-lg font-bold">S</span>
              </div>
            )}
            <div className={`leading-tight ${railCollapsed ? "hidden" : "block"}`}>
              <div className="font-display text-[15px] font-bold text-ink">{schoolName}</div>
              <div className="text-[11px] uppercase tracking-[0.14em] text-faint">
                Conduct &amp; Discipline
              </div>
            </div>
          </div>
          <div className={railCollapsed ? "px-2" : "px-4"}>
            <div className="mb-2 px-2 text-[10px] font-semibold uppercase tracking-[0.16em] text-faint">
              Main
            </div>
            <nav className="space-y-1">
              {navItems.map((item) => (
                <SidebarLink key={item.to} item={item} active={pathname === item.to} collapsed={railCollapsed} />
              ))}
            </nav>
          </div>
          {!railCollapsed && (
          <div className="m-4 mt-6 rounded-lg border border-glass-line bg-glass-soft p-4">
            <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-faint">
              Open cases
            </div>
            <div className="mt-1 font-display text-3xl font-bold text-ink">{openCases}</div>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-track">
              <div
                className="h-full rounded-full bg-linear-to-r from-brand to-accent"
                style={{ width: `${Math.min(100, openCases * 10)}%` }}
              ></div>
            </div>
            <div className="mt-2 text-[11px] text-soft">{criticalCount} critical — flagged for review</div>
          </div>
          )}
        </aside>

        <div className="flex min-w-0 flex-1 flex-col gap-3 md:gap-6">
          <div className="flex items-center gap-3 rounded-lg border border-glass-line bg-glass px-3 py-2 shadow-panel backdrop-blur-2xl md:hidden">
            <button
              type="button"
              aria-label="Open navigation menu"
              aria-expanded={mobileMenuOpen}
              aria-controls="mobile-navigation"
              onClick={() => setMobileMenuOpen((isOpen) => !isOpen)}
              className="grid h-10 w-10 shrink-0 place-items-center rounded-xl text-ink transition hover:bg-glass-bright"
            >
              <Menu size={21} aria-hidden="true" />
            </button>
            <div className="min-w-0 flex-1">
              <div className="truncate font-display text-sm font-bold text-ink">{schoolName}</div>
              <div className="text-[10px] uppercase tracking-[0.14em] text-faint">Conduct &amp; Discipline</div>
            </div>
          </div>

          <header className="flex flex-wrap items-center gap-3 rounded-lg border border-glass-line bg-glass px-4 py-3 shadow-panel backdrop-blur-2xl md:flex-nowrap md:gap-4 md:px-5">
            <button
              type="button"
              onClick={handleBack}
              aria-label="Go back"
              className="grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-hairline bg-glass-bright text-soft transition hover:text-ink"
            >
              <ArrowLeft size={18} aria-hidden="true" />
            </button>
            <div className="flex min-w-0 flex-1 flex-col">
              <div className="font-display text-lg font-bold text-ink">{greeting}</div>
              <div className="text-[12px] text-soft">{dateLine}</div>
            </div>
            <div className="order-3 flex w-full min-w-0 items-center gap-2 rounded-2xl bg-glass-bright px-3 py-2 ring-1 ring-hairline md:order-none md:w-auto">
              <span className="text-sm text-faint">⌕</span>
              <input
                className="w-full bg-transparent text-sm text-body outline-none placeholder:text-faint md:w-52"
                placeholder="Search students, cases, actions"
              />
            </div>
            <div className="ml-auto flex max-w-full items-center gap-2 rounded-2xl bg-glass-bright px-2 py-1.5 ring-1 ring-hairline md:gap-3">
              <img
                src={profile?.avatar_url || avatar}
                alt={displayName}
                className="h-9 w-9 rounded-xl object-cover ring-1 ring-hairline"
              />
              <div className="hidden leading-tight sm:block">
                <div className="text-[13px] font-semibold text-ink">{displayName}</div>
                <div className="text-[11px] text-soft">
                  {profile?.job_title ?? roleLabelText ?? "Role pending"}
                </div>
              </div>
              {scopeBadge && (
                <span className="hidden rounded-lg bg-accent/10 px-2 py-1 text-[10px] font-bold uppercase tracking-[0.1em] text-accent ring-1 ring-accent/20 sm:inline">
                  {scopeBadge}
                </span>
              )}
              <span className="hidden rounded-lg bg-brand/10 px-2 py-1 text-[10px] font-bold uppercase tracking-[0.1em] text-brand ring-1 ring-brand/20 sm:inline">
                {roleLabelText ?? "Staff"}
              </span>
              <button
                type="button"
                onClick={async () => {
                  await signOut();
                  navigate({ to: "/auth", search: { message: null } });
                }}
                className="rounded-xl px-2 py-1 text-[11px] font-semibold text-soft transition hover:text-ink"
              >
                Sign out
              </button>
            </div>
          </header>

          <div className="flex flex-wrap items-center justify-between gap-2 px-1">
            <Breadcrumb>
              <BreadcrumbList>
                {breadcrumbItems.map((item, index) => (
                  <BreadcrumbItem key={item.path}>
                    {index > 0 && <BreadcrumbSeparator />}
                    {index === breadcrumbItems.length - 1 ? (
                      <BreadcrumbPage>{item.label}</BreadcrumbPage>
                    ) : (
                      <BreadcrumbLink asChild>
                        <Link to={item.path as "/"}>{item.label}</Link>
                      </BreadcrumbLink>
                    )}
                  </BreadcrumbItem>
                ))}
              </BreadcrumbList>
            </Breadcrumb>
            {quickActions.length > 0 && (
              <div className="flex flex-wrap items-center gap-2" aria-label="Quick actions">
                {quickActions.map((action) => {
                  const ActionIcon = action.icon;
                  return (
                    <Link
                      key={action.label}
                      to={action.to}
                      {...(action.hash ? { hash: action.hash } : {})}
                      {...("search" in action ? { search: action.search } : {})}
                      className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-brand/20 bg-brand/10 px-3 py-2 text-xs font-semibold text-brand"
                    >
                      <ActionIcon size={15} aria-hidden="true" />
                      {action.label}
                    </Link>
                  );
                })}
              </div>
            )}
          </div>

          <SupportViewBanner />

          {billingStatus.data?.mode && billingStatus.data.mode !== "active" && (
            <div className={`mb-4 rounded-2xl border p-4 ${billingStatus.data.mode === "read_only" ? "border-danger/30 bg-danger/10" : "border-warn/30 bg-warn/10"}`}>
              <p className="text-sm font-semibold text-ink">
                {billingStatus.data.mode === "warning"
                  ? "Subscription renewal due within 7 days"
                  : billingStatus.data.mode === "grace"
                    ? "Subscription grace period"
                    : "Subscription requires renewal"}
              </p>
              <p className="mt-1 text-xs text-soft">
                {billingStatus.data.mode === "read_only"
                  ? "Editing is paused until payment is confirmed."
                  : billingStatus.data.mode === "grace"
                    ? "Renew now to avoid read-only mode."
                    : "Renew in Settings Billing to keep uninterrupted access."}
              </p>
            </div>
          )}

          {blocked ? (
            <div className="rounded-3xl border border-glass-line bg-glass p-10 shadow-panel backdrop-blur-2xl">
              <h2 className="font-display text-2xl font-bold text-ink">Access paused</h2>
              <p className="mt-2 max-w-md text-sm text-soft">{blocked}</p>
              {(role === "school_director" || role === "school_leader") &&
                billingStatus.data?.mode === "read_only" && (
                  <Link
                    to="/settings"
                    search={{ tab: "billing" }}
                    className="mt-4 inline-flex rounded-xl bg-brand px-4 py-2 text-sm font-semibold text-on-brand"
                  >
                    Open billing and renew
                  </Link>
                )}
            </div>
          ) : needsSchoolPick ? (
            <SchoolPicker />
          ) : (
            children
          )}
        </div>
      </div>

      <nav
        aria-label="Mobile primary navigation"
        className="fixed inset-x-0 bottom-0 z-40 grid h-[64px] grid-cols-4 border-t border-glass-line bg-glass-bright px-2 pb-[env(safe-area-inset-bottom)] shadow-[0_-8px_24px_-18px_rgba(15,23,42,0.35)] md:hidden"
      >
        {bottomPrimary.map((item) => {
          const Icon = item.icon;
          const active = pathname === item.to;
          return (
            <Link
              key={item.to}
              to={item.to}
              className={`flex min-w-0 flex-col items-center justify-center gap-1 text-[10px] font-semibold ${active ? "text-brand" : "text-soft"}`}
            >
              <Icon size={18} aria-hidden="true" />
              <span className="truncate">{item.label === "Conduct Actions" ? "Conduct" : item.label}</span>
            </Link>
          );
        })}
        <button
          type="button"
          onClick={() => setOverflowOpen((open) => !open)}
          aria-expanded={overflowOpen}
          className="flex min-w-0 flex-col items-center justify-center gap-1 text-[10px] font-semibold text-soft"
        >
          <MoreHorizontal size={18} aria-hidden="true" />
          <span>More</span>
        </button>
      </nav>

      {overflowOpen && (
        <div className="fixed inset-0 z-50 md:hidden">
          <button type="button" aria-label="Close overflow menu" className="absolute inset-0 bg-slate-950/35" onClick={() => setOverflowOpen(false)} />
          <div className="absolute inset-x-3 bottom-[76px] rounded-lg border border-glass-line bg-glass-bright p-2 shadow-panel-lg">
            <nav aria-label="Secondary navigation" className="grid grid-cols-2 gap-1">
              {navItems.filter((item) => !bottomPrimary.some((primary) => primary.to === item.to)).map((item) => {
                const Icon = item.icon;
                return (
                  <Link
                    key={item.to}
                    to={item.to}
                    onClick={() => setOverflowOpen(false)}
                    className="flex items-center gap-3 rounded-lg px-3 py-3 text-sm font-semibold text-ink hover:bg-glass-soft"
                  >
                    <Icon size={17} aria-hidden="true" />
                    {item.label}
                  </Link>
                );
              })}
            </nav>
          </div>
        </div>
      )}
    </div>
  );
}

export type { LinkProps };
