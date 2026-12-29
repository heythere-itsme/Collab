-- ============================================================================
-- Collab Spatial Cowork — Step 1: User Login & User Info Schema (Hosted SQL)
-- Run this in Supabase Dashboard → SQL Editor → New query → Run.
-- Safe to re-run (idempotent). Later tables (blocks, rooms, RBAC, bans,
-- reports, audit log) can be introduced incrementally from
-- supabase/migrations/20261229140000_init_spatial_cowork.sql.
--
-- SECURITY:
--   - RLS enabled on every table (default-deny).
--   - auth.uid() wrapped in (SELECT auth.uid()) for initPlan caching.
--   - SECURITY DEFINER functions pin SET search_path = ''.
--   - Server-owned columns (id, is_guest, created_at) cannot be spoofed.
--   - Avatars bucket allows PNG/JPEG/WebP only (2 MB cap, no SVG).
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1) Shared updated_at trigger helper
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

-- 2) public.profiles — Public in-world user profile
--    (Live 20Hz positions are NOT written here; only disconnect/60s checkpoints.)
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

CREATE UNIQUE INDEX IF NOT EXISTS profiles_username_lower_uidx
  ON public.profiles (lower(username));

CREATE INDEX IF NOT EXISTS profiles_last_seen_at_idx
  ON public.profiles (last_seen_at DESC);

DROP TRIGGER IF EXISTS trg_profiles_updated_at ON public.profiles;
CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Guard server-owned columns against client spoofing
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

DROP TRIGGER IF EXISTS trg_profiles_guard_server_cols ON public.profiles;
CREATE TRIGGER trg_profiles_guard_server_cols
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_profile_server_columns();

-- 3) public.user_private — Sensitive account metadata (owner-only SELECT)
CREATE TABLE IF NOT EXISTS public.user_private (
  user_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  email text,
  terms_accepted_at timestamptz,
  is_suspended boolean NOT NULL DEFAULT false,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(metadata) = 'object'),
  updated_at timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_user_private_updated_at ON public.user_private;
CREATE TRIGGER trg_user_private_updated_at
  BEFORE UPDATE ON public.user_private
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 4) public.user_preferences — Per-user audio, accessibility & display settings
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

DROP TRIGGER IF EXISTS trg_user_preferences_updated_at ON public.user_preferences;
CREATE TRIGGER trg_user_preferences_updated_at
  BEFORE UPDATE ON public.user_preferences
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 5) Automatic profile bootstrap on every auth.users signup (email, OAuth, guest)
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

-- 6) Row Level Security & Column-Level Grants
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_private ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_preferences ENABLE ROW LEVEL SECURITY;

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

DROP POLICY IF EXISTS profiles_select_authenticated ON public.profiles;
CREATE POLICY profiles_select_authenticated
  ON public.profiles FOR SELECT
  TO authenticated
  USING (true);

DROP POLICY IF EXISTS profiles_update_own ON public.profiles;
CREATE POLICY profiles_update_own
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (id = (SELECT auth.uid()))
  WITH CHECK (id = (SELECT auth.uid()));

REVOKE ALL ON public.user_private FROM anon, authenticated;
GRANT SELECT ON public.user_private TO authenticated;

DROP POLICY IF EXISTS user_private_select_own ON public.user_private;
CREATE POLICY user_private_select_own
  ON public.user_private FOR SELECT
  TO authenticated
  USING (user_id = (SELECT auth.uid()));

REVOKE INSERT, DELETE ON public.user_preferences FROM anon, authenticated;
GRANT SELECT, UPDATE ON public.user_preferences TO authenticated;

DROP POLICY IF EXISTS user_preferences_select_own ON public.user_preferences;
CREATE POLICY user_preferences_select_own
  ON public.user_preferences FOR SELECT
  TO authenticated
  USING (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS user_preferences_update_own ON public.user_preferences;
CREATE POLICY user_preferences_update_own
  ON public.user_preferences FOR UPDATE
  TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));

-- 7) Storage bucket `avatars` (PNG/JPEG/WebP only, 2 MB cap, owner-folder RLS)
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

DROP POLICY IF EXISTS avatars_read_public ON storage.objects;
CREATE POLICY avatars_read_public
  ON storage.objects FOR SELECT
  TO public
  USING (bucket_id = 'avatars');

DROP POLICY IF EXISTS avatars_insert_own_folder ON storage.objects;
CREATE POLICY avatars_insert_own_folder
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'avatars'
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
  );

DROP POLICY IF EXISTS avatars_update_own_folder ON storage.objects;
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

DROP POLICY IF EXISTS avatars_delete_own_folder ON storage.objects;
CREATE POLICY avatars_delete_own_folder
  ON storage.objects FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'avatars'
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
  );
