interface SupabaseQueryResult<T = unknown> {
  data?: T;
  error?: { message: string } | null;
}

interface SupabaseTableHandle {
  select: (columns: string) => {
    eq: (column: string, value: string) => Promise<SupabaseQueryResult>;
  };
  upsert: (payload: Record<string, unknown>) => Promise<SupabaseQueryResult>;
}

interface SupabaseClientLike {
  from: (table: string) => SupabaseTableHandle;
}

function isConfigured(): boolean {
  return false;
}

function getClient(): null {
  return null;
}

function createSovereignSupabaseClient(_req?: unknown): null {
  return null;
}

/**
 * 1. Test hook state for overriding Supabase auth lookup in ESM unit tests.
 * 2. Stores an optional async stub invoked by `getAuthStatus` when non-null.
 * 3. Needed because ESM module namespace exports are immutable, so tests cannot reassign `supabaseClient.getAuthStatus` directly.
 */
let authStatusOverride: ((req?: unknown) => Promise<{
  type?: string;
  ok?: boolean;
  authenticated: boolean;
  configured?: boolean;
  user?: unknown;
}>) | null = null;

function setAuthStatusForTest(
  fn: ((req?: unknown) => Promise<{
    type?: string;
    ok?: boolean;
    authenticated: boolean;
    configured?: boolean;
    user?: unknown;
  }>) | null,
): void {
  authStatusOverride = fn;
}

async function getAuthStatus(_req?: unknown): Promise<{
  type?: string;
  ok?: boolean;
  authenticated: boolean;
  configured?: boolean;
  user?: unknown;
}> {
  if (authStatusOverride) {
    return authStatusOverride(_req);
  }
  return {
    type: 'auth_status',
    ok: true,
    authenticated: false,
    configured: false,
    user: null,
  };
}

async function getDatabaseStatus(_req?: unknown): Promise<{
  type: string;
  ok: boolean;
  configured: boolean;
  error: string;
}> {
  return {
    type: 'database_status',
    ok: false,
    configured: false,
    error: 'Database service not configured',
  };
}

async function recordAuditEvent(_event?: unknown): Promise<{
  ok: boolean;
  skipped: boolean;
}> {
  return {
    ok: true,
    skipped: true,
  };
}

async function getUserConfig(client: SupabaseClientLike | null | undefined, userId: unknown): Promise<unknown> {
  if (!client || !userId || typeof userId !== 'string') {
    throw new Error('invalid_supabase_client_or_user_id');
  }
  try {
    const { data, error } = await client
      .from('user_configs')
      .select('*')
      .eq('user_id', userId);
    if (error) {
      throw new Error(`Unable to read user configuration: ${error.message}`);
    }
    return data || {};
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.startsWith('Unable to read user configuration')) {
      throw err;
    }
    throw new Error(`Unable to read user configuration: ${message}`);
  }
}

async function setUserConfig(
  client: SupabaseClientLike | null | undefined,
  userId: unknown,
  key: unknown,
  value: unknown,
): Promise<{ ok: true }> {
  if (!client || !userId || typeof userId !== 'string' || !key || typeof key !== 'string') {
    throw new Error('invalid_supabase_client_or_params');
  }
  try {
    const { error } = await client
      .from('user_configs')
      .upsert({ user_id: userId, [key]: value });
    if (error) {
      throw new Error(`Unable to write user configuration: ${error.message}`);
    }
    return { ok: true };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.startsWith('Unable to write user configuration')) {
      throw err;
    }
    throw new Error(`Unable to write user configuration: ${message}`);
  }
}

export {
  isConfigured,
  getClient,
  createSovereignSupabaseClient,
  getAuthStatus,
  setAuthStatusForTest,
  getDatabaseStatus,
  recordAuditEvent,
  getUserConfig,
  setUserConfig,
};
