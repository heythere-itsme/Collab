/**
 * @fileoverview Privileged Supabase service-role client factory for `@collab/server`.
 *
 * SECURITY WARNING: NEVER import this module from `apps/web` or `packages/shared`.
 * The service-role / secret key bypasses PostgreSQL Row Level Security (RLS) and
 * must exist strictly in server memory.
 * @module @collab/server/db/supabaseAdmin
 * @see DB1.4 — Backend Supabase client, JWT auth middleware & store adapter
 */

import type { Database } from '@collab/shared';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { ServerEnv } from '../config/env.js';

export type SupabaseAdminClient = SupabaseClient<Database>;

/**
 * Instantiates a stateless server-side Supabase Admin client (`persistSession: false`,
 * `autoRefreshToken: false`), or returns `null` when `SUPABASE_ENABLED=false`.
 */
export function createSupabaseAdminClient(
  env: Pick<
    ServerEnv,
    'SUPABASE_ENABLED' | 'SUPABASE_URL' | 'SUPABASE_SERVICE_ROLE_KEY' | 'SUPABASE_SECRET_KEY'
  >,
): SupabaseAdminClient | null {
  if (!env.SUPABASE_ENABLED) {
    return null;
  }

  const secretKey = env.SUPABASE_SERVICE_ROLE_KEY ?? env.SUPABASE_SECRET_KEY;
  if (!env.SUPABASE_URL || !secretKey) {
    throw new Error(
      'Cannot initialize Supabase admin client: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY/SUPABASE_SECRET_KEY are required.',
    );
  }

  // WHY (DB1.4): Stateless service-role clients must never persist or auto-refresh
  // browser-style sessions across concurrent server requests.
  return createClient<Database>(env.SUPABASE_URL, secretKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}
