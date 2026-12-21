'use client';

import * as React from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
  Activity,
  BarChart3,
  BookOpen,
  ChevronRight,
  Command,
  Database,
  FileSpreadsheet,
  FolderKanban,
  GraduationCap,
  KeyRound,
  Layers,
  LogOut,
  Menu,
  Search,
  Server,
  Settings,
  ShieldAlert,
  ShieldCheck,
  TicketCheck,
  Users,
  Wrench,
  X,
} from 'lucide-react';
import { GlobalRole } from '@smart-lms/shared';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { apiClientRequest } from '@/lib/api-client';
import { clearEphemeralGitTokens } from '@/lib/ephemeral-git-tokens';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast-provider';

export type NavIconName =
  | 'server'
  | 'settings'
  | 'activity'
  | 'shield-alert'
  | 'wrench'
  | 'key-round'
  | 'bar-chart'
  | 'folder-kanban'
  | 'users'
  | 'file-spreadsheet'
  | 'ticket-check'
  | 'book-open'
  | 'layers'
  | 'database';

export interface PortalNavItem {
  label: string;
  href: string;
  icon: NavIconName;
  badgeText?: string;
}

const ICON_MAP: Record<NavIconName, React.ComponentType<{ className?: string }>> = {
  server: Server,
  settings: Settings,
  activity: Activity,
  'shield-alert': ShieldAlert,
  wrench: Wrench,
  'key-round': KeyRound,
  'bar-chart': BarChart3,
  'folder-kanban': FolderKanban,
  users: Users,
  'file-spreadsheet': FileSpreadsheet,
  'ticket-check': TicketCheck,
  'book-open': BookOpen,
  layers: Layers,
  database: Database,
};

interface PortalShellProps {
  portalTitle: string;
  portalSubtitle: string;
  accentColorClass: string;
  user: ApiSchemas['AuthUserProfileDto'];
  navItems: PortalNavItem[];
  children: React.ReactNode;
}

function ForbiddenQueryBanner(): React.ReactElement | null {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const { pushToast } = useToast();
  const [bannerAttempted, setBannerAttempted] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (searchParams.get('forbidden') === '1') {
      const attempted = searchParams.get('attempted') ?? 'restricted route';
      setBannerAttempted(attempted);
      pushToast({
        title: '403 Access Denied — Role Segregation Enforced',
        description: `Cross-role navigation to ${attempted} was blocked by Edge Guard.`,
        variant: 'destructive',
      });
      router.replace(pathname);
    }
  }, [pathname, pushToast, router, searchParams]);

  if (!bannerAttempted) return null;

  return (
    <div
      data-testid="cross-role-403-banner"
      className="mb-5 flex items-center justify-between rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900"
    >
      <span>
        <strong>403 Forbidden:</strong> Your global role is restricted from accessing{' '}
        <code className="rounded bg-red-100 px-1.5 py-0.5 font-mono text-xs">
          {bannerAttempted}
        </code>
        .
      </span>
      <button
        type="button"
        onClick={() => setBannerAttempted(null)}
        className="text-xs font-medium underline"
      >
        Dismiss
      </button>
    </div>
  );
}

export function PortalShell({
  portalTitle,
  portalSubtitle,
  accentColorClass,
  user,
  navItems,
  children,
}: PortalShellProps): React.ReactElement {
  const pathname = usePathname();
  const router = useRouter();
  const [mobileOpen, setMobileOpen] = React.useState<boolean>(false);
  const [cmdOpen, setCmdOpen] = React.useState<boolean>(false);
  const [cmdQuery, setCmdQuery] = React.useState<string>('');
  const [loggingOut, setLoggingOut] = React.useState<boolean>(false);

  const segments = pathname.split('/').filter(Boolean);

  const handleLogout = async (): Promise<void> => {
    setLoggingOut(true);
    try {
      await apiClientRequest('/auth/logout', {
        method: 'POST',
        body: {},
        skipAutoRefresh: true,
        skipRedirectOn401: true,
      });
    } catch {
      // Clear navigation even if session was already revoked
    } finally {
      clearEphemeralGitTokens();
      router.replace('/login');
      router.refresh();
    }
  };

  const filteredCommands = navItems.filter((item) =>
    item.label.toLowerCase().includes(cmdQuery.trim().toLowerCase()),
  );

  const isNavActive = (href: string): boolean => {
    if (pathname === href) return true;
    const isRootPortalHref =
      href === '/sysadmin' ||
      href === '/admin' ||
      href === '/teacher' ||
      href === '/student' ||
      href === '/student/dashboard';
    if (isRootPortalHref) {
      return (
        pathname === href ||
        pathname === `${href}/dashboard` ||
        (href === '/student/dashboard' && pathname === '/student')
      );
    }
    return pathname.startsWith(`${href}/`);
  };

  const renderSidebarLinks = (onNavigate?: () => void): React.ReactElement => (
    <nav className="flex-1 space-y-1 px-3 py-4" data-testid={`sidebar-nav-${user.role.toLowerCase()}`}>
      {navItems.map((item) => {
        const Icon = ICON_MAP[item.icon];
        const active = isNavActive(item.href);
        return (
          <Link
            key={item.href}
            href={item.href}
            onClick={onNavigate}
            className={cn(
              'flex items-center justify-between rounded-lg px-3 py-2.5 text-sm font-medium transition-colors',
              active
                ? 'bg-slate-800 text-white shadow-sm'
                : 'text-slate-300 hover:bg-slate-800/60 hover:text-white',
            )}
          >
            <span className="flex items-center gap-3">
              <Icon className="h-4 w-4 shrink-0" />
              <span>{item.label}</span>
            </span>
            {item.badgeText && (
              <span className="rounded bg-slate-700 px-1.5 py-0.5 text-[10px] font-semibold text-slate-200">
                {item.badgeText}
              </span>
            )}
          </Link>
        );
      })}
    </nav>
  );

  return (
    <div className="flex min-h-screen bg-slate-50">
      {/* Desktop Sidebar */}
      <aside className="hidden w-64 shrink-0 flex-col bg-slate-900 text-slate-100 lg:flex">
        <div className="flex h-16 items-center gap-3 border-b border-slate-800 px-5">
          <div
            className={cn(
              'flex h-9 w-9 items-center justify-center rounded-lg text-white shadow',
              accentColorClass,
            )}
          >
            <GraduationCap className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <p className="truncate text-sm font-bold text-white">{portalTitle}</p>
            <p className="truncate text-[11px] text-slate-400">{portalSubtitle}</p>
          </div>
        </div>

        {renderSidebarLinks()}

        <div className="border-t border-slate-800 p-4 space-y-3">
          <div className="rounded-lg bg-slate-800/70 p-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate font-semibold text-white" data-testid="portal-user-name">
                {user.fullName}
              </span>
              <Badge
                variant="outline"
                data-testid="portal-role-badge"
                className="border-slate-600 text-[10px] text-slate-200"
              >
                {user.role}
              </Badge>
            </div>
            <p className="mt-0.5 truncate text-[11px] text-slate-400" data-testid="portal-user-email">
              {user.email}
            </p>
            <div className="mt-2 flex items-center gap-1.5 text-[11px]">
              {user.tfaVerified || user.totpEnabled ? (
                <span className="inline-flex items-center gap-1 text-emerald-400">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  TOTP 2FA Verified
                </span>
              ) : (
                <span className="text-slate-400">
                  {user.role === GlobalRole.TEACHER || user.role === GlobalRole.STUDENT
                    ? 'Standard JWT Session'
                    : '2FA Enforced'}
                </span>
              )}
            </div>
          </div>

          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loggingOut}
            onClick={() => void handleLogout()}
            data-testid="portal-logout-btn"
            className="w-full border-slate-700 bg-slate-800 text-slate-100 hover:bg-slate-700 hover:text-white"
          >
            <LogOut className="h-4 w-4" />
            {loggingOut ? 'Signing Out...' : 'Sign Out'}
          </Button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-950/60"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="relative z-10 flex w-72 flex-col bg-slate-900 text-white">
            <div className="flex h-16 items-center justify-between border-b border-slate-800 px-4">
              <span className="font-bold">{portalTitle}</span>
              <button type="button" onClick={() => setMobileOpen(false)}>
                <X className="h-5 w-5" />
              </button>
            </div>
            {renderSidebarLinks(() => setMobileOpen(false))}
          </aside>
        </div>
      )}

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between border-b border-border bg-card/95 px-4 backdrop-blur sm:px-8">
          <div className="flex items-center gap-3">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="lg:hidden"
              onClick={() => setMobileOpen(true)}
              aria-label="Open navigation menu"
            >
              <Menu className="h-5 w-5" />
            </Button>
            <nav aria-label="Breadcrumb" data-testid="portal-breadcrumbs" className="flex items-center gap-1.5 text-sm">
              <span className="font-semibold text-slate-900">{portalTitle}</span>
              {segments.slice(1).map((seg) => (
                <React.Fragment key={seg}>
                  <ChevronRight className="h-4 w-4 text-slate-400" />
                  <span className="capitalize text-muted-foreground">
                    {seg.length > 24 ? `${seg.slice(0, 8)}…` : seg.replace(/-/g, ' ')}
                  </span>
                </React.Fragment>
              ))}
            </nav>
          </div>

          <div className="flex items-center gap-3">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setCmdOpen(true)}
              data-testid="command-palette-trigger"
              className="hidden gap-2 text-xs text-muted-foreground sm:inline-flex"
            >
              <Search className="h-3.5 w-3.5" />
              Quick Jump...
              <kbd className="rounded border bg-muted px-1.5 py-0.5 font-mono text-[10px]">
                <Command className="inline h-2.5 w-2.5" />K
              </kbd>
            </Button>

            {user.institutionalCode && (
              <Badge variant="secondary" className="hidden sm:inline-flex">
                {user.institutionalCode}
              </Badge>
            )}
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-8">
          <React.Suspense fallback={null}>
            <ForbiddenQueryBanner />
          </React.Suspense>
          {children}
        </main>
      </div>

      {/* Command Shell Dialog */}
      <Dialog open={cmdOpen} onOpenChange={setCmdOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Workspace Command Jump</DialogTitle>
            <DialogDescription>
              Navigate strictly within your authorized {user.role} workspace.
            </DialogDescription>
          </DialogHeader>
          <Input
            placeholder="Filter workspace views..."
            value={cmdQuery}
            onChange={(e) => setCmdQuery(e.target.value)}
            autoFocus
          />
          <div className="max-h-64 space-y-1 overflow-y-auto">
            {filteredCommands.map((item) => {
              const Icon = ICON_MAP[item.icon];
              return (
                <button
                  key={item.href}
                  type="button"
                  onClick={() => {
                    setCmdOpen(false);
                    setCmdQuery('');
                    router.push(item.href);
                  }}
                  className="flex w-full items-center gap-3 rounded-md px-3 py-2 text-left text-sm hover:bg-accent"
                >
                  <Icon className="h-4 w-4 text-primary" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
