/**
 * @fileoverview Zustand auth & profile persistence store wired to Supabase Auth
 * (`onAuthStateChange`), `GET/PATCH /api/profile`, `GET/PATCH /api/preferences`,
 * persisted `user_blocks`, raster avatar uploads, and `DELETE /api/account`.
 * Gracefully degrades to no-op mode when Supabase env vars are unset so offline
 * Solo Demo Mode works 100% client-side.
 * @module @collab/web/store/useAuthStore
 * @see DB1.5 — Frontend auth flow, profile persistence & settings sync
 */

import {
  ALLOWED_AVATAR_MIME_TYPES,
  MAX_AVATAR_PHOTO_BYTES,
  type UpdateUserPreferences,
  type UpdateUserProfile,
  type UserBlockEntry,
  type UserPreferences,
  type UserProfile,
} from '@collab/shared';
import type { Provider, Session, User } from '@supabase/supabase-js';
import { create } from 'zustand';
import {
  buildAuthHeaders,
  getSupabaseClient,
  isSupabaseConfigured,
} from '../lib/supabaseClient';
import { getServerUrl } from '../network/SocketClient';
import { useRoomStore } from './useRoomStore';

let authSubscriptionCleanup: (() => void) | null = null;

function hydrateRoomStoreFromProfile(
  profile: UserProfile | null,
  preferences: UserPreferences | null,
  fallbackUser: User | null,
): void {
  const roomStore = useRoomStore.getState();
  if (profile) {
    roomStore.setIdentity(profile.id);
    roomStore.setDisplayName(profile.display_name);
    roomStore.setAvatarAppearance(profile.avatar_appearance);
    if (profile.home_room_slug && roomStore.connectionStatus === 'idle') {
      roomStore.setRoomName(profile.home_room_slug);
    }
  } else if (fallbackUser) {
    roomStore.setIdentity(fallbackUser.id);
  }

  if (preferences) {
    if (preferences.audio_input_device_id) {
      roomStore.setSelectedMicId(preferences.audio_input_device_id);
    }
    if (preferences.audio_output_device_id) {
      roomStore.setSelectedSpeakerId(preferences.audio_output_device_id);
    }
    roomStore.setMentionChimeEnabled(preferences.chime_enabled);
    roomStore.setAudioPrefs({
      noiseSuppression: preferences.noise_suppression,
      pushToTalkEnabled: preferences.push_to_talk_enabled,
      pushToTalkKey: preferences.push_to_talk_key,
      masterVolume: preferences.master_volume,
      ecoModeEnabled: preferences.eco_mode_enabled,
      reducedMotionPref: preferences.reduced_motion,
      showTimezoneOnHover: preferences.show_timezone_on_hover,
    });
  }
}

export interface AuthStoreState {
  initialized: boolean;
  isConfigured: boolean;
  session: Session | null;
  user: User | null;
  profile: UserProfile | null;
  preferences: UserPreferences | null;
  blockedUsers: readonly UserBlockEntry[];
  isGuest: boolean;
  authLoading: boolean;
  authError: string | null;
  authNotice: string | null;

  initialize: () => Promise<void>;
  clearMessages: () => void;
  signUp: (email: string, password: string, displayName: string) => Promise<boolean>;
  signIn: (email: string, password: string) => Promise<boolean>;
  signInWithMagicLink: (email: string) => Promise<boolean>;
  signInWithOAuth: (provider: Provider) => Promise<void>;
  signInAnonymously: () => Promise<boolean>;
  linkEmail: (email: string, password: string) => Promise<boolean>;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;
  saveProfile: (patch: UpdateUserProfile) => Promise<{ ok: boolean; error?: string }>;
  savePreferences: (patch: UpdateUserPreferences) => Promise<{ ok: boolean; error?: string }>;
  checkUsernameAvailable: (username: string) => Promise<boolean>;
  uploadAvatarPhoto: (file: File) => Promise<{ ok: boolean; error?: string }>;
  loadBlockedUsers: () => Promise<void>;
  removeBlockedUser: (blockedId: string) => Promise<void>;
  deleteAccount: () => Promise<{ ok: boolean; error?: string }>;
}

export const useAuthStore = create<AuthStoreState>((set, get) => ({
  initialized: false,
  isConfigured: isSupabaseConfigured(),
  session: null,
  user: null,
  profile: null,
  preferences: null,
  blockedUsers: [],
  isGuest: false,
  authLoading: false,
  authError: null,
  authNotice: null,

  clearMessages: () => set({ authError: null, authNotice: null }),

  initialize: async () => {
    const client = getSupabaseClient();
    if (!client) {
      set({ initialized: true, isConfigured: false });
      return;
    }

    if (!authSubscriptionCleanup) {
      const { data: sub } = client.auth.onAuthStateChange((event, nextSession) => {
        const nextUser = nextSession?.user ?? null;
        set({
          session: nextSession,
          user: nextUser,
          isGuest: Boolean(nextUser?.is_anonymous),
        });
        if (nextUser) {
          useRoomStore.getState().setIdentity(nextUser.id);
          // WHY (DB1.5): Re-hydrate profile on sign-in / user update without kicking
          // active users during silent `TOKEN_REFRESHED` events.
          if (event === 'SIGNED_IN' || event === 'USER_UPDATED') {
            void get().refreshProfile();
          }
        } else if (event === 'SIGNED_OUT') {
          set({ profile: null, preferences: null, blockedUsers: [] });
        }
      });
      authSubscriptionCleanup = () => sub.subscription.unsubscribe();
    }

    const { data } = await client.auth.getSession();
    const session = data.session ?? null;
    const user = session?.user ?? null;
    set({
      initialized: true,
      isConfigured: true,
      session,
      user,
      isGuest: Boolean(user?.is_anonymous),
    });

    if (user) {
      await get().refreshProfile();
    }
  },

  refreshProfile: async () => {
    const client = getSupabaseClient();
    const currentUser = get().user;
    if (!client || !currentUser) return;

    try {
      const headers = await buildAuthHeaders();
      const resp = await fetch(`${getServerUrl()}/api/profile`, { headers });
      if (resp.ok) {
        const data = (await resp.json()) as {
          profile: UserProfile;
          preferences: UserPreferences | null;
        };
        set({ profile: data.profile, preferences: data.preferences });
        hydrateRoomStoreFromProfile(data.profile, data.preferences, currentUser);
        return;
      }
    } catch {
      // Fall back to direct RLS-protected PostgREST reads when server is unreachable.
    }

    const [{ data: profileRow }, { data: prefRow }] = await Promise.all([
      client.from('profiles').select('*').eq('id', currentUser.id).maybeSingle(),
      client.from('user_preferences').select('*').eq('user_id', currentUser.id).maybeSingle(),
    ]);

    const profile = (profileRow as unknown as UserProfile | null) ?? null;
    const preferences = (prefRow as unknown as UserPreferences | null) ?? null;
    set({ profile, preferences });
    hydrateRoomStoreFromProfile(profile, preferences, currentUser);
  },

  signUp: async (email, password, displayName) => {
    const client = getSupabaseClient();
    if (!client) return false;
    set({ authLoading: true, authError: null, authNotice: null });
    const { error } = await client.auth.signUp({
      email: email.trim(),
      password,
      options: { data: { display_name: displayName.trim().slice(0, 40) } },
    });
    if (error) {
      set({ authLoading: false, authError: error.message });
      return false;
    }
    set({
      authLoading: false,
      authNotice: 'Account created. Check your email if confirmation is enabled.',
    });
    await get().refreshProfile();
    return true;
  },

  signIn: async (email, password) => {
    const client = getSupabaseClient();
    if (!client) return false;
    set({ authLoading: true, authError: null, authNotice: null });
    const { error } = await client.auth.signInWithPassword({
      email: email.trim(),
      password,
    });
    if (error) {
      set({ authLoading: false, authError: error.message });
      return false;
    }
    set({ authLoading: false });
    await get().refreshProfile();
    return true;
  },

  signInWithMagicLink: async (email) => {
    const client = getSupabaseClient();
    if (!client) return false;
    set({ authLoading: true, authError: null, authNotice: null });
    const { error } = await client.auth.signInWithOtp({
      email: email.trim(),
      options: { emailRedirectTo: window.location.origin },
    });
    if (error) {
      set({ authLoading: false, authError: error.message });
      return false;
    }
    set({ authLoading: false, authNotice: 'Magic link sent — check your inbox.' });
    return true;
  },

  signInWithOAuth: async (provider) => {
    const client = getSupabaseClient();
    if (!client) return;
    set({ authLoading: true, authError: null });
    const { error } = await client.auth.signInWithOAuth({
      provider,
      options: { redirectTo: window.location.origin },
    });
    if (error) {
      set({ authLoading: false, authError: error.message });
    }
  },

  signInAnonymously: async () => {
    const client = getSupabaseClient();
    if (!client) return false;
    set({ authLoading: true, authError: null, authNotice: null });
    const { error } = await client.auth.signInAnonymously();
    if (error) {
      set({ authLoading: false, authError: error.message });
      return false;
    }
    set({
      authLoading: false,
      authNotice: 'Signed in as Guest. Link an email in Profile Settings to keep your avatar.',
    });
    await get().refreshProfile();
    return true;
  },

  linkEmail: async (email, password) => {
    const client = getSupabaseClient();
    if (!client) return false;
    set({ authLoading: true, authError: null, authNotice: null });
    const { error } = await client.auth.updateUser({
      email: email.trim(),
      password,
    });
    if (error) {
      set({ authLoading: false, authError: error.message });
      return false;
    }
    set({ authLoading: false, authNotice: 'Email linked! Confirm via inbox if prompted.' });
    return true;
  },

  signOut: async () => {
    const client = getSupabaseClient();
    if (!client) return;
    await client.auth.signOut();
    set({ session: null, user: null, profile: null, preferences: null, blockedUsers: [], isGuest: false });
  },

  saveProfile: async (patch) => {
    try {
      const headers = await buildAuthHeaders({ 'Content-Type': 'application/json' });
      const resp = await fetch(`${getServerUrl()}/api/profile`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify(patch),
      });
      const json = (await resp.json()) as { ok?: boolean; profile?: UserProfile; error?: string };
      if (!resp.ok || !json.ok || !json.profile) {
        return { ok: false, error: json.error ?? 'Failed to save profile.' };
      }
      set({ profile: json.profile });
      hydrateRoomStoreFromProfile(json.profile, get().preferences, get().user);
      return { ok: true };
    } catch {
      return { ok: false, error: 'Server unreachable — try again shortly.' };
    }
  },

  savePreferences: async (patch) => {
    try {
      const headers = await buildAuthHeaders({ 'Content-Type': 'application/json' });
      const resp = await fetch(`${getServerUrl()}/api/preferences`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify(patch),
      });
      const json = (await resp.json()) as {
        ok?: boolean;
        preferences?: UserPreferences;
        error?: string;
      };
      if (!resp.ok || !json.ok || !json.preferences) {
        return { ok: false, error: json.error ?? 'Failed to save preferences.' };
      }
      set({ preferences: json.preferences });
      hydrateRoomStoreFromProfile(get().profile, json.preferences, get().user);
      return { ok: true };
    } catch {
      return { ok: false, error: 'Server unreachable — try again shortly.' };
    }
  },

  checkUsernameAvailable: async (username) => {
    try {
      const headers = await buildAuthHeaders();
      const resp = await fetch(
        `${getServerUrl()}/api/profile/username-available?username=${encodeURIComponent(username)}`,
        { headers },
      );
      if (!resp.ok) return false;
      const json = (await resp.json()) as { available?: boolean };
      return Boolean(json.available);
    } catch {
      return false;
    }
  },

  uploadAvatarPhoto: async (file) => {
    if (
      file.type.includes('svg') ||
      file.name.toLowerCase().endsWith('.svg') ||
      !(ALLOWED_AVATAR_MIME_TYPES as readonly string[]).includes(file.type)
    ) {
      return { ok: false, error: 'Only PNG, JPEG, or WebP images are permitted (no SVG).' };
    }
    if (file.size > MAX_AVATAR_PHOTO_BYTES) {
      return { ok: false, error: 'Avatar photo must be 2 MB or smaller.' };
    }
    try {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('Could not read image file'));
        reader.readAsDataURL(file);
      });
      const headers = await buildAuthHeaders({ 'Content-Type': 'application/json' });
      const resp = await fetch(`${getServerUrl()}/api/profile/avatar`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ base64, claimedMime: file.type }),
      });
      const json = (await resp.json()) as { ok?: boolean; profile?: UserProfile; error?: string };
      if (!resp.ok || !json.ok || !json.profile) {
        return { ok: false, error: json.error ?? 'Avatar upload failed.' };
      }
      set({ profile: json.profile });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Avatar upload failed.' };
    }
  },

  loadBlockedUsers: async () => {
    try {
      const headers = await buildAuthHeaders();
      const resp = await fetch(`${getServerUrl()}/api/blocks`, { headers });
      if (!resp.ok) return;
      const json = (await resp.json()) as { blocks?: UserBlockEntry[] };
      set({ blockedUsers: json.blocks ?? [] });
    } catch {
      // Non-fatal.
    }
  },

  removeBlockedUser: async (blockedId) => {
    try {
      const headers = await buildAuthHeaders();
      const resp = await fetch(`${getServerUrl()}/api/blocks/${encodeURIComponent(blockedId)}`, {
        method: 'DELETE',
        headers,
      });
      if (resp.ok) {
        set((s) => ({
          blockedUsers: s.blockedUsers.filter((item) => item.blocked_id !== blockedId),
        }));
      }
    } catch {
      // Non-fatal.
    }
  },

  deleteAccount: async () => {
    try {
      const headers = await buildAuthHeaders();
      const resp = await fetch(`${getServerUrl()}/api/account`, {
        method: 'DELETE',
        headers,
      });
      if (!resp.ok) {
        const text = await resp.text();
        return { ok: false, error: text || 'Account deletion failed.' };
      }
      await get().signOut();
      return { ok: true };
    } catch {
      return { ok: false, error: 'Server unreachable — try again shortly.' };
    }
  },
}));
