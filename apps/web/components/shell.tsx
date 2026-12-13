"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { useSession } from "./session";
import { Alert, Loading } from "./ui";

// Only modules that work in the current phase appear here (brief: no placeholder navigation).
const NAV = [
  { href: "/", label: "Dashboard" },
  { href: "/reviews", label: "Reviews and approvals" },
  { href: "/clients", label: "Clients" },
  { href: "/audit", label: "Audit log" },
  { href: "/standards", label: "Standards register" },
  { href: "/organisation", label: "Organisation" },
];

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { me, tenant, setTenant, signOut, mfaEnrolled, isAdmin } = useSession();
  if (!me || !tenant) return <Loading />;
  const approver = me.engagements.some((e) => e.tenant_id === tenant.tenant_id && e.roles.includes("approver"));
  const needsMfa = (isAdmin || approver) && !me.mfa;

  return (
    <div className="flex min-h-screen">
      <aside className="flex w-60 shrink-0 flex-col border-r border-slate-200 bg-brand-900 text-slate-100">
        <div className="px-4 py-4">
          <div className="text-base font-semibold tracking-tight">ECL Intelligence</div>
          <div className="text-xs text-slate-400">IFRS 9 expected credit loss</div>
        </div>
        <div className="px-3 pb-3">
          <label className="sr-only" htmlFor="tenant">Organisation</label>
          {me.memberships.length > 1 ? (
            <select id="tenant" value={tenant.tenant_id} onChange={(e) => setTenant(e.target.value)}
              className="w-full rounded-md border border-slate-600 bg-brand-900 px-2 py-1.5 text-sm">
              {me.memberships.map((m) => <option key={m.tenant_id} value={m.tenant_id}>{m.tenant_name}</option>)}
            </select>
          ) : (
            <div className="rounded-md border border-slate-700 px-2 py-1.5 text-sm">{tenant.tenant_name}</div>
          )}
        </div>
        <nav className="flex-1 space-y-0.5 px-2" aria-label="Main">
          {NAV.map((n) => {
            const active = n.href === "/" ? pathname === "/" : pathname.startsWith(n.href);
            return (
              <Link key={n.href} href={n.href} aria-current={active ? "page" : undefined}
                className={`block rounded-md px-3 py-2 text-sm ${active ? "bg-white/15 font-medium text-white" : "text-slate-300 hover:bg-white/10 hover:text-white"}`}>
                {n.label}
              </Link>
            );
          })}
        </nav>
        <div className="border-t border-slate-700 px-4 py-3 text-xs">
          <div className="truncate font-medium text-slate-100">{me.profile?.full_name}</div>
          <div className="truncate text-slate-400">{me.email}</div>
          <div className="mt-1 text-slate-400">
            {me.mfa ? "Signed in with MFA" : mfaEnrolled ? <Link className="underline" href="/mfa">Verify MFA</Link> : <Link className="underline" href="/mfa">Set up MFA</Link>}
          </div>
          <button onClick={signOut} className="mt-2 text-slate-300 underline hover:text-white">Sign out</button>
        </div>
      </aside>
      <main className="min-w-0 flex-1">
        {needsMfa && (
          <div className="border-b border-amber-200 bg-amber-50 px-6 py-2">
            <Alert kind="warning">
              Your role needs multi-factor authentication for admin actions and approvals.{" "}
              <Link className="font-medium underline" href="/mfa">{mfaEnrolled ? "Verify now" : "Set it up now"}</Link>.
            </Alert>
          </div>
        )}
        <div className="mx-auto max-w-6xl px-6 py-6">{children}</div>
      </main>
    </div>
  );
}
