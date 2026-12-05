export interface AuthSessionCandidate {
  access_token?: string;
  user?: { id: string; email?: string; role?: string } | null;
}

export interface SupabaseAuthLike {
  getUser: (token?: string) => Promise<{ data?: { user?: { id: string; email?: string; role?: string } | null } | null; error?: unknown }>;
  getSession: () => Promise<{ data?: { session?: AuthSessionCandidate | null } | null; error?: unknown }>;
  signOut: () => Promise<unknown>;
}

export async function verifySession<T extends AuthSessionCandidate>(
  auth: SupabaseAuthLike,
  candidate: T | null | undefined,
): Promise<{ session: T | null; reason: string | null }> {
  if (!candidate) return { session: null, reason: 'missing_session' };
  try {
    const { data, error } = await auth.getUser(candidate.access_token);
    if (error || !data?.user) return { session: null, reason: 'invalid_session' };
    if (candidate.user?.id && data.user.id !== candidate.user.id) {
      return { session: null, reason: 'user_mismatch' };
    }
    return { session: { ...candidate, user: data.user }, reason: null };
  } catch {
    return { session: null, reason: 'provider_unavailable' };
  }
}

export async function restoreVerifiedSession<T extends AuthSessionCandidate = AuthSessionCandidate>(
  auth: SupabaseAuthLike,
): Promise<{ session: T | null; reason: string | null }> {
  try {
    const { data, error } = await auth.getSession();
    if (error) return { session: null, reason: 'session_read_failed' };
    return verifySession(auth, (data?.session || null) as T | null);
  } catch {
    return { session: null, reason: 'provider_unavailable' };
  }
}

export async function clearLocalSession(auth: SupabaseAuthLike): Promise<boolean> {
  try {
    await auth.signOut();
    const { data } = await auth.getSession();
    return !data?.session;
  } catch {
    return false;
  }
}

/**
 * Security gate for headless/dev mock-session bypass.
 * Permits test mock-session flags only on loopback hosts when running in Vite dev mode or under WebDriver automation.
 * Without this gate, production bundles served to non-loopback browsers or Tailscale/public origins would accept localStorage/DOM bypass flags.
 */
export function canUseMockSession(hostname: string, isDev: boolean, isWebDriver: boolean): boolean {
  const isLoopback = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
  return isLoopback && (isDev || isWebDriver);
}
