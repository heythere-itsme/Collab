/**
 * @fileoverview Vite client type references and typed public `VITE_*` env vars
 * for `@collab/web`. No server secret or service-role key may ever be added here.
 * @see Step 1.1 — Monorepo scaffold, typed configs, and shared schemas
 * @see DB1.1 — Supabase environment security
 */

/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SERVER_URL?: string;
  readonly VITE_SUPABASE_URL?: string;
  readonly VITE_SUPABASE_ANON_KEY?: string;
  readonly VITE_SUPABASE_PUBLISHABLE_KEY?: string;
  readonly VITE_SUPABASE_OAUTH_PROVIDERS?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
