/**
 * @fileoverview Browser-safe Supabase client singleton for `@collab/web`.
 * Uses strictly public `VITE_SUPABASE_URL` and anon/publishable keys. Never
 * references service-role or secret keys.
 * @module @collab/web/lib/supabaseClient
 * @see DB1.1 — Environment security
 * @see DB1.5 — Frontend auth flow & profile persistence
 */

import type { Database } from '@collab/shared';
import { createClient, type Provider, type SupabaseClient } from '@supabase/supabase-js';

let cachedClient: SupabaseClient<Database> | null = null;
let initialized = false;

/** Returns the configured public Supabase URL if present. */
export function getSupabaseUrl(): string | null {
  const url = import.meta.env.VITE_SUPABASE_URL?.trim();
  return url && url.length > 0 ? url : null;
}

/** Returns the configured public anon or publishable key if present. */
export function getSupabasePublicKey(): string | null {
  const key =
    import.meta.env.VITE_SUPABASE_ANON_KEY?.trim() ||
    import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim();
  return key && key.length > 0 ? key : null;
}

/** True when public Supabase env vars are configured for this web build. */
export function isSupabaseConfigured(): boolean {
  return Boolean(getSupabaseUrl() && getSupabasePublicKey());
}

/** Lists optional OAuth providers enabled via `VITE_SUPABASE_OAUTH_PROVIDERS`. */
export function getConfiguredOAuthProviders(): readonly Provider[] {
  const raw = import.meta.env.VITE_SUPABASE_OAUTH_PROVIDERS?.trim();
  if (!raw) return [];
  const allowed: readonly Provider[] = ['github', 'google', 'discord'];
  return raw
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter((item): item is Provider => allowed.includes(item as Provider));
}

/**
 * Lazily returns the shared browser `SupabaseClient<Database>`, or `null` when
 * Supabase env vars are unset (offline Solo Demo Mode continues seamlessly).
 */
export function getSupabaseClient(): SupabaseClient<Database> | null {
  if (initialized) return cachedClient;
  initialized = true;

  const url = getSupabaseUrl();
  const key = getSupabasePublicKey();
  if (!url || !key) {
    cachedClient = null;
    return null;
  }

  // WHY (DB1.5): Auto-refresh keeps active spatial room sessions authenticated
  // across token rotations without disconnecting users mid-call.
  cachedClient = createClient<Database>(url, key, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  });
  return cachedClient;
}

/** Resolves the current fresh Supabase JWT access token, or `null`. */
export async function getSupabaseAccessToken(): Promise<string | null> {
  const client = getSupabaseClient();
  if (!client) return null;
  const { data } = await client.auth.getSession();
  return data.session?.access_token ?? null;
}

/** Builds an `Authorization` header object when a Supabase session is active. */
export async function buildAuthHeaders(
  extra: Record<string, string> = {},
): Promise<Record<string, string>> {
  const token = await getSupabaseAccessToken();
  if (!token) return extra;
  return {
    ...extra,
    Authorization: `Bearer ${token}`,
  };
}
