"use client";

import type { Session } from "@supabase/supabase-js";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api } from "@/lib/api";
import { supabase } from "@/lib/supabase";
import type { Me, Membership } from "@/lib/types";

type Ctx = {
  session: Session | null;
  me: Me | null;
  tenant: Membership | null;
  isAdmin: boolean;
  mfaEnrolled: boolean;
  setTenant: (id: string) => void;
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
};

const SessionContext = createContext<Ctx | null>(null);
const TENANT_KEY = "ecl.tenant";
const PUBLIC_PATHS = ["/login", "/auth/accept-invite"];

export function useSession(): Ctx {
  const c = useContext(SessionContext);
  if (!c) throw new Error("useSession outside SessionProvider");
  return c;
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [ready, setReady] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [mfaEnrolled, setMfaEnrolled] = useState(false);
  const [tenantId, setTenantId] = useState<string | null>(null);

  const loadMe = useCallback(async () => {
    const m = await api<Me>("/me");
    setMe(m);
    const factors = await supabase().auth.mfa.listFactors();
    setMfaEnrolled((factors.data?.totp ?? []).some((f) => f.status === "verified"));
    const saved = typeof window !== "undefined" ? window.localStorage.getItem(TENANT_KEY) : null;
    const pick = m.memberships.find((t) => t.tenant_id === saved) ?? m.memberships[0];
    setTenantId(pick?.tenant_id ?? null);
  }, []);

  useEffect(() => {
    const sb = supabase();
    sb.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setReady(true);
    });
    const { data: sub } = sb.auth.onAuthStateChange((_evt, s) => setSession(s));
    return () => sub.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    if (!ready) return;
    const isPublic = PUBLIC_PATHS.some((p) => pathname.startsWith(p));
    if (!session) {
      setMe(null);
      if (!isPublic) router.replace(`/login?next=${encodeURIComponent(pathname)}`);
      return;
    }
    if (!isPublic) loadMe().catch(() => undefined);
  }, [ready, session, pathname, router, loadMe]);

  // Onboarding gates: profile first, then an organisation.
  useEffect(() => {
    if (!me || PUBLIC_PATHS.some((p) => pathname.startsWith(p))) return;
    if (!me.profile && pathname !== "/onboarding/profile") router.replace("/onboarding/profile");
    else if (me.profile && me.memberships.length === 0 && !["/organisation/new", "/mfa"].includes(pathname))
      router.replace("/organisation/new");
  }, [me, pathname, router]);

  const tenant = useMemo(() => me?.memberships.find((t) => t.tenant_id === tenantId) ?? null, [me, tenantId]);

  const value: Ctx = {
    session,
    me,
    tenant,
    isAdmin: tenant?.role === "org_admin",
    mfaEnrolled,
    setTenant: (id) => {
      window.localStorage.setItem(TENANT_KEY, id);
      setTenantId(id);
    },
    refresh: loadMe,
    signOut: async () => {
      await supabase().auth.signOut();
      window.localStorage.removeItem(TENANT_KEY);
      router.replace("/login");
    },
  };

  if (!ready) return null;
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}
