-- ============================================================================
-- DB1.2 & DB1.3 — Initial Supabase PostgreSQL Schema, Triggers, RLS & Storage
-- Milestone: v1.6-supabase-auth-db
--
-- SECURITY NOTES:
--   1. NO plaintext private-pod passcodes or LiveKit secrets are ever stored
--      in Supabase tables. Ephemeral pod scrypt hashes remain server-side.
--   2. Every table in `public` enables Row Level Security (default-deny).
--   3. All `SECURITY DEFINER` functions pin `SET search_path = ''` and use
--      fully qualified relation names to prevent search-path hijacking.
--   4. `auth.uid()` is wrapped in `(SELECT auth.uid())` inside RLS policies so
--      PostgreSQL caches the result once per statement via initPlan.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- Trigger helper: maintains `updated_at` on mutable tables.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- ----------------------------------------------------------------------------
-- 1. public.profiles — Public in-world profile visible to authenticated peers.
--    Live 20Hz avatar positions are NEVER written here; `last_x`/`last_y`/
--    `last_zone_id` are updated only on disconnect or coarse checkpoints (~60s).
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  username text NOT NULL CHECK (username ~ '^[a-z0-9_]{3,24}$'),
  display_name text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 40),
  status text NOT NULL DEFAULT 'available'
    CHECK (status IN ('available', 'focus', 'in_call', 'brb', 'away')),
  status_note text NOT NULL DEFAULT '' CHECK (char_length(status_note) <= 80),
  avatar_appearance jsonb NOT NULL DEFAULT jsonb_build_object(
    'skinTone', '#EAC09C',
    'shirtColor', '#38BDF8',
    'pantsColor', '#2F3B52',
    'hairColor', '#3A2A1E',
    'hairStyle', 'parted',
    'accessory', 'headphones'
  ) CHECK (jsonb_typeof(avatar_appearance) = 'object'),
  avatar_photo_url text CHECK (
    avatar_photo_url IS NULL
    OR avatar_photo_url ~ '^https://'
    OR avatar_photo_url ~ '^[0-9a-f-]{36}/avatar\.(png|jpg|jpeg|webp)$'
  ),
  timezone text NOT NULL DEFAULT 'UTC' CHECK (char_length(timezone) BETWEEN 1 AND 64),
  home_room_slug text CHECK (home_room_slug IS NULL OR char_length(home_room_slug) BETWEEN 1 AND 64),
  home_desk_id text CHECK (home_desk_id IS NULL OR char_length(home_desk_id) BETWEEN 1 AND 64),
  last_zone_id text CHECK (last_zone_id IS NULL OR char_length(last_zone_id) BETWEEN 1 AND 64),
  last_x integer CHECK (last_x IS NULL OR last_x BETWEEN 0 AND 10000),
  last_y integer CHECK (last_y IS NULL OR last_y BETWEEN 0 AND 10000),
  is_guest boolean NOT NULL DEFAULT false,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Case-insensitive unique username constraint preventing homoglyph/casing dupes.
CREATE UNIQUE INDEX IF NOT EXISTS profiles_username_lower_uidx
  ON public.profiles (lower(username));

-- Supports ordering/cleaning stale presence checkpoints.
CREATE INDEX IF NOT EXISTS profiles_last_seen_at_idx
  ON public.profiles (last_seen_at DESC);

CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Defense-in-depth trigger preventing authenticated clients from modifying
-- server-owned profile columns (`id`, `is_guest`, `created_at`).
CREATE OR REPLACE FUNCTION public.guard_profile_server_columns()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon') THEN
    IF NEW.id IS DISTINCT FROM OLD.id THEN
      RAISE EXCEPTION 'Cannot modify profile id';
    END IF;
    IF NEW.is_guest IS DISTINCT FROM OLD.is_guest THEN
      RAISE EXCEPTION 'Cannot modify server-owned is_guest flag';
    END IF;
    IF NEW.created_at IS DISTINCT FROM OLD.created_at THEN
      RAISE EXCEPTION 'Cannot modify server-owned created_at timestamp';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_profiles_guard_server_cols
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_profile_server_columns();

-- ----------------------------------------------------------------------------
-- 2. public.user_private — Sensitive account data isolated from public reads.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.user_private (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  email text,
  terms_accepted_at timestamptz,
  is_suspended boolean NOT NULL DEFAULT false,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_user_private_updated_at
  BEFORE UPDATE ON public.user_private
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 3. public.user_preferences — Per-user audio, accessibility & display settings.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.user_preferences (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  audio_input_device_id text,
  audio_output_device_id text,
  noise_suppression boolean NOT NULL DEFAULT true,
  push_to_talk_enabled boolean NOT NULL DEFAULT false,
  push_to_talk_key text NOT NULL DEFAULT 'KeyV' CHECK (char_length(push_to_talk_key) BETWEEN 1 AND 32),
  master_volume numeric(3, 2) NOT NULL DEFAULT 1.00
    CHECK (master_volume BETWEEN 0 AND 1),
  eco_mode_enabled boolean NOT NULL DEFAULT false,
  chime_enabled boolean NOT NULL DEFAULT true,
  reduced_motion boolean NOT NULL DEFAULT false,
  show_timezone_on_hover boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_user_preferences_updated_at
  BEFORE UPDATE ON public.user_preferences
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ----------------------------------------------------------------------------
-- 4. public.user_blocks — Persistent bidirectional mutual mute/block (R1.5).
--    If A blocks B, server enforces A <-> B isolation across audio & chat.
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.user_blocks (
  blocker_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  blocked_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  reason text NOT NULL DEFAULT '' CHECK (char_length(reason) <= 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (blocker_id, blocked_id),
  CHECK (blocker_id <> blocked_id)
);

-- Reverse lookup index so room join quickly finds incoming blocks against a user.
CREATE INDEX IF NOT EXISTS user_blocks_blocked_blocker_idx
  ON public.user_blocks (blocked_id, blocker_id);

-- ----------------------------------------------------------------------------
-- 5. RBAC, Room Ownership & Moderation Persistence Tables (backs roomAccessStore)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.rooms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$'),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 64),
  creator_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  settings jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(settings) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS rooms_creator_id_idx
  ON public.rooms (creator_id);

CREATE TRIGGER trg_rooms_updated_at
  BEFORE UPDATE ON public.rooms
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.room_roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES public.rooms(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 32),
  badge_color_token text NOT NULL DEFAULT 'avatarRemote' CHECK (char_length(badge_color_token) BETWEEN 1 AND 32),
  permissions text[] NOT NULL DEFAULT '{}',
  priority integer NOT NULL DEFAULT 0 CHECK (priority BETWEEN 0 AND 1000),
  is_system boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (room_id, name)
);

CREATE INDEX IF NOT EXISTS room_roles_room_id_idx
  ON public.room_roles (room_id);

CREATE TRIGGER trg_room_roles_updated_at
  BEFORE UPDATE ON public.room_roles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.room_member_roles (
  room_id uuid NOT NULL REFERENCES public.rooms(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  role_id uuid NOT NULL REFERENCES public.room_roles(id) ON DELETE CASCADE,
  granted_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (room_id, user_id, role_id)
);

CREATE INDEX IF NOT EXISTS room_member_roles_user_id_idx
  ON public.room_member_roles (user_id);

CREATE INDEX IF NOT EXISTS room_member_roles_role_id_idx
  ON public.room_member_roles (role_id);

CREATE INDEX IF NOT EXISTS room_member_roles_granted_by_idx
  ON public.room_member_roles (granted_by);

CREATE TABLE IF NOT EXISTS public.room_bans (
  room_id uuid NOT NULL REFERENCES public.rooms(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  banned_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  reason text NOT NULL DEFAULT '' CHECK (char_length(reason) <= 200),
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (room_id, user_id)
);

-- Lookup index for fast ban verification during POST /api/token & Socket.IO handshake.
CREATE INDEX IF NOT EXISTS room_bans_lookup_idx
  ON public.room_bans (room_id, user_id, expires_at);

CREATE INDEX IF NOT EXISTS room_bans_banned_by_idx
  ON public.room_bans (banned_by);

CREATE TABLE IF NOT EXISTS public.user_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid REFERENCES public.rooms(id) ON DELETE SET NULL,
  reporter_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  target_user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  target_type text NOT NULL CHECK (target_type IN ('user', 'chat_message', 'poster')),
  target_ref_id text NOT NULL CHECK (char_length(target_ref_id) BETWEEN 1 AND 128),
  category text NOT NULL CHECK (
    category IN ('harassment', 'spam', 'inappropriate_content', 'audio_disruption', 'impersonation', 'other')
  ),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 500),
  evidence_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(evidence_snapshot) = 'object'),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewing', 'resolved', 'dismissed')),
  resolved_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  resolution_note text NOT NULL DEFAULT '' CHECK (char_length(resolution_note) <= 400),
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);

-- Partial index accelerates moderation queue fetches for open reports only.
CREATE INDEX IF NOT EXISTS user_reports_open_room_idx
  ON public.user_reports (room_id, created_at DESC)
  WHERE status = 'open';

CREATE INDEX IF NOT EXISTS user_reports_reporter_id_idx
  ON public.user_reports (reporter_id);

CREATE INDEX IF NOT EXISTS user_reports_target_user_id_idx
  ON public.user_reports (target_user_id);

CREATE INDEX IF NOT EXISTS user_reports_resolved_by_idx
  ON public.user_reports (resolved_by);

-- Append-only moderation audit trail surviving user deletions via SET NULL.
CREATE TABLE IF NOT EXISTS public.moderation_audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  room_id uuid REFERENCES public.rooms(id) ON DELETE SET NULL,
  actor_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  action text NOT NULL CHECK (char_length(action) BETWEEN 1 AND 80),
  target_user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(details) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS moderation_audit_log_room_created_idx
  ON public.moderation_audit_log (room_id, created_at DESC);

CREATE INDEX IF NOT EXISTS moderation_audit_log_actor_id_idx
  ON public.moderation_audit_log (actor_id);

CREATE INDEX IF NOT EXISTS moderation_audit_log_target_user_id_idx
  ON public.moderation_audit_log (target_user_id);

-- ----------------------------------------------------------------------------
-- 6. Atomic auth.users -> profiles + user_private + user_preferences trigger.
--    Ensures every email/OAuth/anonymous sign-up immediately owns valid rows.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  short_id text;
  base_username text;
  final_username text;
  attempt integer := 0;
  chosen_display text;
  is_anon boolean;
BEGIN
  short_id := substr(replace(NEW.id::text, '-', ''), 1, 8);
  base_username := 'user_' || short_id;
  final_username := base_username;

  -- Collision-safe username suffix loop in case an existing user claimed it.
  WHILE EXISTS (
    SELECT 1 FROM public.profiles p WHERE lower(p.username) = lower(final_username)
  ) LOOP
    attempt := attempt + 1;
    final_username := substr(base_username, 1, 20) || '_' || attempt::text;
  END LOOP;

  chosen_display := coalesce(
    nullif(btrim(NEW.raw_user_meta_data ->> 'display_name'), ''),
    nullif(btrim(NEW.raw_user_meta_data ->> 'full_name'), ''),
    CASE WHEN NEW.email IS NOT NULL THEN split_part(NEW.email, '@', 1) ELSE NULL END,
    'Guest ' || upper(substr(short_id, 1, 4))
  );
  chosen_display := substr(chosen_display, 1, 40);
  is_anon := coalesce(NEW.is_anonymous, false);

  INSERT INTO public.profiles (id, username, display_name, is_guest)
  VALUES (NEW.id, lower(final_username), chosen_display, is_anon)
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.user_private (user_id, email)
  VALUES (NEW.id, NEW.email)
  ON CONFLICT (user_id) DO NOTHING;

  INSERT INTO public.user_preferences (user_id)
  VALUES (NEW.id)
  ON CONFLICT (user_id) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_auth_user();

-- ============================================================================
-- DB1.3 — Row Level Security (RLS) Policies & Column-Level Grants
-- ============================================================================
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_private ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.room_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.room_member_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.room_bans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.moderation_audit_log ENABLE ROW LEVEL SECURITY;

-- public.profiles: authenticated users may read public profile fields and
-- update ONLY their own non-server-owned columns (no client INSERT/DELETE).
REVOKE INSERT, UPDATE, DELETE ON public.profiles FROM anon, authenticated;
GRANT SELECT ON public.profiles TO authenticated;
GRANT UPDATE (
  username,
  display_name,
  status,
  status_note,
  avatar_appearance,
  avatar_photo_url,
  timezone,
  home_room_slug,
  home_desk_id,
  last_zone_id,
  last_x,
  last_y,
  last_seen_at
) ON public.profiles TO authenticated;

CREATE POLICY profiles_select_authenticated
  ON public.profiles FOR SELECT
  TO authenticated
  USING (true);

CREATE POLICY profiles_update_own
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (id = (SELECT auth.uid()))
  WITH CHECK (id = (SELECT auth.uid()));

-- public.user_private: owner-only SELECT; all mutations via server service role.
REVOKE ALL ON public.user_private FROM anon, authenticated;
GRANT SELECT ON public.user_private TO authenticated;

CREATE POLICY user_private_select_own
  ON public.user_private FOR SELECT
  TO authenticated
  USING (user_id = (SELECT auth.uid()));

-- public.user_preferences: owner-only SELECT and UPDATE.
REVOKE INSERT, DELETE ON public.user_preferences FROM anon, authenticated;
GRANT SELECT, UPDATE ON public.user_preferences TO authenticated;

CREATE POLICY user_preferences_select_own
  ON public.user_preferences FOR SELECT
  TO authenticated
  USING (user_id = (SELECT auth.uid()));

CREATE POLICY user_preferences_update_own
  ON public.user_preferences FOR UPDATE
  TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));

-- public.user_blocks: STRICT blocker-only visibility & mutations.
-- Blocked user B CANNOT inspect A's block reason or delete A's block row.
REVOKE ALL ON public.user_blocks FROM anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.user_blocks TO authenticated;

CREATE POLICY user_blocks_select_own
  ON public.user_blocks FOR SELECT
  TO authenticated
  USING (blocker_id = (SELECT auth.uid()));

CREATE POLICY user_blocks_insert_own
  ON public.user_blocks FOR INSERT
  TO authenticated
  WITH CHECK (blocker_id = (SELECT auth.uid()) AND blocker_id <> blocked_id);

CREATE POLICY user_blocks_delete_own
  ON public.user_blocks FOR DELETE
  TO authenticated
  USING (blocker_id = (SELECT auth.uid()));

-- public.rooms / room_roles / room_member_roles: read-only to authenticated
-- clients; all mutations flow exclusively through apps/server service role.
REVOKE INSERT, UPDATE, DELETE ON public.rooms, public.room_roles, public.room_member_roles FROM anon, authenticated;
GRANT SELECT ON public.rooms, public.room_roles, public.room_member_roles TO authenticated;

CREATE POLICY rooms_select_authenticated
  ON public.rooms FOR SELECT
  TO authenticated
  USING (true);

CREATE POLICY room_roles_select_authenticated
  ON public.room_roles FOR SELECT
  TO authenticated
  USING (true);

CREATE POLICY room_member_roles_select_authenticated
  ON public.room_member_roles FOR SELECT
  TO authenticated
  USING (true);

-- public.room_bans / user_reports / moderation_audit_log: zero direct PostgREST
-- client access (default-deny). Exposed strictly via authorized Fastify /
-- Socket.IO endpoints so reporter_id and private mod notes never leak.
REVOKE ALL ON public.room_bans, public.user_reports, public.moderation_audit_log FROM anon, authenticated;

-- ============================================================================
-- DB1.3 — Supabase Storage Bucket `avatars` (raster-only, 2 MB cap)
-- Path convention: {user_id}/avatar.<ext>
-- Explicitly rejects image/svg+xml to prevent stored XSS attacks.
-- ============================================================================
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'avatars',
  'avatars',
  true,
  2097152,
  ARRAY['image/png', 'image/jpeg', 'image/webp']
)
ON CONFLICT (id) DO UPDATE SET
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Authenticated users may read avatar raster images.
CREATE POLICY avatars_read_public
  ON storage.objects FOR SELECT
  TO public
  USING (bucket_id = 'avatars');

-- Users may upload ONLY inside their own `{auth.uid()}/` folder.
CREATE POLICY avatars_insert_own_folder
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'avatars'
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
  );

-- Users may update ONLY objects inside their own `{auth.uid()}/` folder.
CREATE POLICY avatars_update_own_folder
  ON storage.objects FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'avatars'
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
  )
  WITH CHECK (
    bucket_id = 'avatars'
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
  );

-- Users may delete ONLY objects inside their own `{auth.uid()}/` folder.
CREATE POLICY avatars_delete_own_folder
  ON storage.objects FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'avatars'
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
  );
