/**
 * @fileoverview Profile Settings modal accessible via `More > Profile Settings`
 * in `BasicHud`. Supports editing `display_name`, debounced `username`
 * availability check, IANA `timezone`, `status_note`, blocky `AvatarAppearance`
 * customization, raster-only avatar photo upload (PNG/JPEG/WebP, <= 2 MB, no SVG),
 * audio/display preferences sync, persisted `Blocked Users` list, guest email
 * linking, and typed-confirmation `Delete Account`.
 * @module @collab/web/ui/ProfileSettingsModal
 * @see DB1.5 — Frontend auth flow, profile persistence & settings sync
 */

import {
  ALLOWED_AVATAR_MIME_TYPES,
  MAX_AVATAR_PHOTO_BYTES,
  USERNAME_REGEX,
  type ProfileStatus,
} from '@collab/shared';
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent, type ReactElement } from 'react';
import {
  AVATAR_ACCESSORIES,
  AVATAR_HAIR_COLORS,
  AVATAR_HAIR_STYLES,
  AVATAR_PANTS_COLORS,
  AVATAR_SKIN_TONES,
  renderAppearancePreview,
} from '../engine/canvas/BlockyAvatarFactory';
import { useAuthStore } from '../store/useAuthStore';
import { useRoomStore } from '../store/useRoomStore';
import { FocusTrapModal } from './FocusTrapModal';

const COMMON_TIMEZONES = [
  'UTC',
  'America/Los_Angeles',
  'America/Denver',
  'America/Chicago',
  'America/New_York',
  'Europe/London',
  'Europe/Berlin',
  'Asia/Kolkata',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Australia/Sydney',
] as const;

type SettingsTab = 'profile' | 'avatar' | 'prefs' | 'blocked' | 'account';

export function ProfileSettingsModal({ onClose }: { readonly onClose: () => void }): ReactElement {
  const profile = useAuthStore((s) => s.profile);
  const preferences = useAuthStore((s) => s.preferences);
  const blockedUsers = useAuthStore((s) => s.blockedUsers);
  const isGuest = useAuthStore((s) => s.isGuest);
  const saveProfile = useAuthStore((s) => s.saveProfile);
  const savePreferences = useAuthStore((s) => s.savePreferences);
  const checkUsernameAvailable = useAuthStore((s) => s.checkUsernameAvailable);
  const uploadAvatarPhoto = useAuthStore((s) => s.uploadAvatarPhoto);
  const loadBlockedUsers = useAuthStore((s) => s.loadBlockedUsers);
  const removeBlockedUser = useAuthStore((s) => s.removeBlockedUser);
  const linkEmail = useAuthStore((s) => s.linkEmail);
  const deleteAccount = useAuthStore((s) => s.deleteAccount);

  const avatarAppearance = useRoomStore((s) => s.avatarAppearance);
  const setAvatarAppearance = useRoomStore((s) => s.setAvatarAppearance);

  const [tab, setTab] = useState<SettingsTab>('profile');
  const [displayName, setDisplayName] = useState(profile?.display_name ?? '');
  const [username, setUsername] = useState(profile?.username ?? '');
  const [status, setStatus] = useState<ProfileStatus>(profile?.status ?? 'available');
  const [statusNote, setStatusNote] = useState(profile?.status_note ?? '');
  const [timezone, setTimezone] = useState(
    profile?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC',
  );
  const [usernameState, setUsernameState] = useState<'idle' | 'checking' | 'available' | 'taken' | 'invalid'>('idle');

  const [noiseSuppression, setNoiseSuppression] = useState(preferences?.noise_suppression ?? true);
  const [pttEnabled, setPttEnabled] = useState(preferences?.push_to_talk_enabled ?? false);
  const [pttKey, setPttKey] = useState(preferences?.push_to_talk_key ?? 'KeyV');
  const [masterVolume, setMasterVolume] = useState(preferences?.master_volume ?? 1);
  const [ecoMode, setEcoMode] = useState(preferences?.eco_mode_enabled ?? false);
  const [chimeEnabled, setChimeEnabled] = useState(preferences?.chime_enabled ?? true);
  const [reducedMotion, setReducedMotion] = useState(preferences?.reduced_motion ?? false);
  const [showTimezoneOnHover, setShowTimezoneOnHover] = useState(preferences?.show_timezone_on_hover ?? true);

  const [linkEmailAddr, setLinkEmailAddr] = useState('');
  const [linkPassword, setLinkPassword] = useState('');
  const [deleteConfirm, setDeleteConfirm] = useState('');
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const previewRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    void loadBlockedUsers();
  }, [loadBlockedUsers]);

  useEffect(() => {
    if (tab !== 'avatar' || !previewRef.current) return;
    renderAppearancePreview(previewRef.current, avatarAppearance, 'south', 'idle');
  }, [avatarAppearance, tab]);

  // Debounced live username availability check.
  useEffect(() => {
    const normalized = username.trim().toLowerCase();
    if (!normalized || normalized === profile?.username) {
      setUsernameState('idle');
      return;
    }
    if (!USERNAME_REGEX.test(normalized)) {
      setUsernameState('invalid');
      return;
    }
    setUsernameState('checking');
    const handle = window.setTimeout(() => {
      void checkUsernameAvailable(normalized).then((ok) => {
        setUsernameState(ok ? 'available' : 'taken');
      });
    }, 350);
    return () => window.clearTimeout(handle);
  }, [username, profile?.username, checkUsernameAvailable]);

  const handleSaveProfile = async (e: FormEvent<HTMLFormElement>): Promise<void> => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    const res = await saveProfile({
      display_name: displayName.trim(),
      username: username.trim().toLowerCase(),
      status,
      status_note: statusNote.trim(),
      timezone: timezone.trim(),
      avatar_appearance: avatarAppearance,
    });
    setBusy(false);
    setFeedback(
      res.ok
        ? { kind: 'ok', text: 'Profile saved.' }
        : { kind: 'err', text: res.error ?? 'Failed to save profile.' },
    );
  };

  const handleSavePreferences = async (e: FormEvent<HTMLFormElement>): Promise<void> => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    const res = await savePreferences({
      noise_suppression: noiseSuppression,
      push_to_talk_enabled: pttEnabled,
      push_to_talk_key: pttKey.trim() || 'KeyV',
      master_volume: masterVolume,
      eco_mode_enabled: ecoMode,
      chime_enabled: chimeEnabled,
      reduced_motion: reducedMotion,
      show_timezone_on_hover: showTimezoneOnHover,
    });
    setBusy(false);
    setFeedback(
      res.ok
        ? { kind: 'ok', text: 'Preferences saved.' }
        : { kind: 'err', text: res.error ?? 'Failed to save preferences.' },
    );
  };

  const handlePhotoUpload = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFeedback(null);
    if (
      file.type.includes('svg') ||
      file.name.toLowerCase().endsWith('.svg') ||
      !(ALLOWED_AVATAR_MIME_TYPES as readonly string[]).includes(file.type)
    ) {
      setFeedback({ kind: 'err', text: 'Only PNG, JPEG, or WebP raster images are accepted.' });
      return;
    }
    if (file.size > MAX_AVATAR_PHOTO_BYTES) {
      setFeedback({ kind: 'err', text: 'Avatar photo must be 2 MB or smaller.' });
      return;
    }
    setBusy(true);
    const res = await uploadAvatarPhoto(file);
    setBusy(false);
    setFeedback(
      res.ok
        ? { kind: 'ok', text: 'Avatar photo uploaded.' }
        : { kind: 'err', text: res.error ?? 'Upload failed.' },
    );
  };

  const handleDeleteAccount = async (): Promise<void> => {
    if (deleteConfirm !== 'DELETE') return;
    setBusy(true);
    setFeedback(null);
    const res = await deleteAccount();
    setBusy(false);
    if (res.ok) {
      onClose();
    } else {
      setFeedback({ kind: 'err', text: res.error ?? 'Account deletion failed.' });
    }
  };

  return (
    <FocusTrapModal
      ariaLabel="Profile Settings"
      onClose={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-ui-panel/80 p-4 backdrop-blur-xs"
    >
      <div className="pixel-panel max-h-[92vh] w-full max-w-lg space-y-3 overflow-y-auto rounded-xl p-4 text-xs text-ui-text">
        <header className="flex items-center justify-between border-b-2 border-ui-border pb-2">
          <div>
            <h2 className="text-sm font-bold text-avatar-local">Profile Settings</h2>
            <p className="text-[11px] text-ui-text-muted">Synced securely to your account</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close profile settings"
            className="pixel-btn rounded bg-ui-surface-alt px-2 py-1 text-[11px] text-ui-text-muted hover:text-ui-text"
          >
            Close
          </button>
        </header>

        <nav className="flex flex-wrap gap-1 border-b border-ui-border pb-2" aria-label="Settings tabs">
          {(
            [
              ['profile', 'Profile'],
              ['avatar', 'Avatar'],
              ['prefs', 'Audio & Display'],
              ['blocked', `Blocked (${blockedUsers.length})`],
              ['account', 'Account'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={tab === id}
              onClick={() => {
                setTab(id);
                setFeedback(null);
              }}
              className={`font-pixel rounded border px-2 py-1 text-[10px] font-bold ${
                tab === id
                  ? 'border-avatar-local bg-avatar-local/20 text-avatar-local'
                  : 'border-ui-border bg-ui-panel text-ui-text-muted'
              }`}
            >
              {label}
            </button>
          ))}
        </nav>

        {tab === 'profile' && (
          <form onSubmit={(e) => void handleSaveProfile(e)} className="space-y-2.5">
            <label className="block space-y-1">
              <span className="text-ui-text-muted">Display Name</span>
              <input
                type="text"
                required
                maxLength={40}
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="w-full rounded border-2 border-ui-border bg-ui-panel px-2.5 py-1.5 text-ui-text"
              />
            </label>

            <label className="block space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-ui-text-muted">Username</span>
                {usernameState !== 'idle' && (
                  <span
                    className={`text-[10px] font-semibold ${
                      usernameState === 'available'
                        ? 'text-zone-highlight'
                        : usernameState === 'checking'
                          ? 'text-ui-text-muted'
                          : 'text-ui-danger-soft'
                    }`}
                  >
                    {usernameState === 'checking'
                      ? 'Checking...'
                      : usernameState === 'available'
                        ? 'Available'
                        : usernameState === 'taken'
                          ? 'Already taken'
                          : '3–24 lowercase a-z, 0-9, _'}
                  </span>
                )}
              </div>
              <input
                type="text"
                required
                maxLength={24}
                value={username}
                onChange={(e) => setUsername(e.target.value.toLowerCase())}
                className="w-full rounded border-2 border-ui-border bg-ui-panel px-2.5 py-1.5 text-ui-text"
              />
            </label>

            <div className="grid grid-cols-2 gap-2">
              <label className="block space-y-1">
                <span className="text-ui-text-muted">Presence Status</span>
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value as ProfileStatus)}
                  className="w-full rounded border-2 border-ui-border bg-ui-panel px-2 py-1.5 text-ui-text"
                >
                  <option value="available">Available</option>
                  <option value="focus">Focus</option>
                  <option value="in_call">In Call</option>
                  <option value="brb">BRB</option>
                  <option value="away">Away</option>
                </select>
              </label>
              <label className="block space-y-1">
                <span className="text-ui-text-muted">Timezone (IANA)</span>
                <input
                  list="collab-tz-list"
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  className="w-full rounded border-2 border-ui-border bg-ui-panel px-2 py-1.5 text-ui-text"
                />
                <datalist id="collab-tz-list">
                  {COMMON_TIMEZONES.map((tz) => (
                    <option key={tz} value={tz} />
                  ))}
                </datalist>
              </label>
            </div>

            <label className="block space-y-1">
              <span className="text-ui-text-muted">Status Note (max 80 chars)</span>
              <input
                type="text"
                maxLength={80}
                value={statusNote}
                onChange={(e) => setStatusNote(e.target.value)}
                placeholder="Deep work until 3pm..."
                className="w-full rounded border-2 border-ui-border bg-ui-panel px-2.5 py-1.5 text-ui-text"
              />
            </label>

            <button
              type="submit"
              disabled={busy || usernameState === 'taken' || usernameState === 'invalid'}
              className="pixel-btn rounded border-avatar-local bg-avatar-local px-3 py-1.5 font-bold text-ui-panel disabled:opacity-60"
            >
              Save Profile
            </button>
          </form>
        )}

        {tab === 'avatar' && (
          <div className="space-y-3">
            <div className="flex items-center gap-4 rounded-lg border-2 border-ui-border bg-ui-panel p-3">
              <canvas ref={previewRef} className="pixelated h-20 w-16" aria-label="Avatar preview" />
              <div className="space-y-1.5">
                <p className="font-semibold text-ui-text">Upload Profile Photo (optional)</p>
                <p className="text-[11px] text-ui-text-muted">PNG, JPEG, or WebP · Max 2 MB · No SVG</p>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(e) => void handlePhotoUpload(e)}
                  className="text-[11px] text-ui-text-muted"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5 rounded-lg border-2 border-ui-border bg-ui-panel p-2.5 text-[11px]">
              <div className="space-y-1">
                <span className="text-ui-text-muted">Skin</span>
                <div className="flex gap-1">
                  {AVATAR_SKIN_TONES.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      onClick={() => setAvatarAppearance({ skinTone: hex })}
                      className={`h-5 w-5 rounded-sm border-2 ${
                        avatarAppearance.skinTone === hex ? 'border-ui-text' : 'border-ui-border'
                      }`}
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                </div>
              </div>
              <div className="space-y-1">
                <span className="text-ui-text-muted">Pants</span>
                <div className="flex gap-1">
                  {AVATAR_PANTS_COLORS.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      onClick={() => setAvatarAppearance({ pantsColor: hex })}
                      className={`h-5 w-5 rounded-sm border-2 ${
                        avatarAppearance.pantsColor === hex ? 'border-ui-text' : 'border-ui-border'
                      }`}
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                </div>
              </div>
              <div className="space-y-1">
                <span className="text-ui-text-muted">Hair Color</span>
                <div className="flex gap-1">
                  {AVATAR_HAIR_COLORS.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      onClick={() => setAvatarAppearance({ hairColor: hex })}
                      className={`h-5 w-5 rounded-sm border-2 ${
                        avatarAppearance.hairColor === hex ? 'border-ui-text' : 'border-ui-border'
                      }`}
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                </div>
              </div>
              <div className="space-y-1">
                <span className="text-ui-text-muted">Hair Style</span>
                <div className="flex flex-wrap gap-1">
                  {AVATAR_HAIR_STYLES.map((style) => (
                    <button
                      key={style}
                      type="button"
                      onClick={() => setAvatarAppearance({ hairStyle: style })}
                      className={`rounded border px-1.5 py-0.5 capitalize ${
                        avatarAppearance.hairStyle === style
                          ? 'border-avatar-local bg-avatar-local/20 text-avatar-local'
                          : 'border-ui-border bg-ui-surface text-ui-text-muted'
                      }`}
                    >
                      {style}
                    </button>
                  ))}
                </div>
              </div>
              <div className="col-span-2 space-y-1">
                <span className="text-ui-text-muted">Accessory</span>
                <div className="flex flex-wrap gap-1">
                  {AVATAR_ACCESSORIES.map((acc) => (
                    <button
                      key={acc}
                      type="button"
                      onClick={() => setAvatarAppearance({ accessory: acc })}
                      className={`rounded border px-2 py-0.5 capitalize ${
                        avatarAppearance.accessory === acc
                          ? 'border-zone-highlight bg-zone-highlight/20 text-zone-highlight'
                          : 'border-ui-border bg-ui-surface text-ui-text-muted'
                      }`}
                    >
                      {acc}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void saveProfile({ avatar_appearance: avatarAppearance }).then((res) =>
                  setFeedback(
                    res.ok
                      ? { kind: 'ok', text: 'Avatar appearance saved.' }
                      : { kind: 'err', text: res.error ?? 'Failed to save avatar.' },
                  ),
                )
              }
              className="pixel-btn rounded border-avatar-local bg-avatar-local px-3 py-1.5 font-bold text-ui-panel disabled:opacity-60"
            >
              Save Avatar
            </button>
          </div>
        )}

        {tab === 'prefs' && (
          <form onSubmit={(e) => void handleSavePreferences(e)} className="space-y-2">
            <label className="flex items-center justify-between rounded border border-ui-border bg-ui-panel px-2.5 py-1.5">
              <span>Noise suppression</span>
              <input
                type="checkbox"
                checked={noiseSuppression}
                onChange={(e) => setNoiseSuppression(e.target.checked)}
              />
            </label>
            <label className="flex items-center justify-between rounded border border-ui-border bg-ui-panel px-2.5 py-1.5">
              <span>Push-to-Talk enabled</span>
              <input
                type="checkbox"
                checked={pttEnabled}
                onChange={(e) => setPttEnabled(e.target.checked)}
              />
            </label>
            <label className="flex items-center justify-between rounded border border-ui-border bg-ui-panel px-2.5 py-1.5">
              <span>Push-to-Talk key code</span>
              <input
                type="text"
                maxLength={32}
                value={pttKey}
                onChange={(e) => setPttKey(e.target.value)}
                className="w-24 rounded border border-ui-border bg-ui-surface px-1.5 py-0.5 text-right"
              />
            </label>
            <label className="flex items-center justify-between rounded border border-ui-border bg-ui-panel px-2.5 py-1.5">
              <span>Master volume ({Math.round(masterVolume * 100)}%)</span>
              <input
                type="range"
                min="0"
                max="1"
                step="0.05"
                value={masterVolume}
                onChange={(e) => setMasterVolume(Number(e.target.value))}
              />
            </label>
            <label className="flex items-center justify-between rounded border border-ui-border bg-ui-panel px-2.5 py-1.5">
              <span>Eco mode (lower background motion)</span>
              <input
                type="checkbox"
                checked={ecoMode}
                onChange={(e) => setEcoMode(e.target.checked)}
              />
            </label>
            <label className="flex items-center justify-between rounded border border-ui-border bg-ui-panel px-2.5 py-1.5">
              <span>Mention chime enabled</span>
              <input
                type="checkbox"
                checked={chimeEnabled}
                onChange={(e) => setChimeEnabled(e.target.checked)}
              />
            </label>
            <label className="flex items-center justify-between rounded border border-ui-border bg-ui-panel px-2.5 py-1.5">
              <span>Reduced motion</span>
              <input
                type="checkbox"
                checked={reducedMotion}
                onChange={(e) => setReducedMotion(e.target.checked)}
              />
            </label>
            <label className="flex items-center justify-between rounded border border-ui-border bg-ui-panel px-2.5 py-1.5">
              <span>Show timezone on hover cards</span>
              <input
                type="checkbox"
                checked={showTimezoneOnHover}
                onChange={(e) => setShowTimezoneOnHover(e.target.checked)}
              />
            </label>

            <button
              type="submit"
              disabled={busy}
              className="pixel-btn rounded border-avatar-local bg-avatar-local px-3 py-1.5 font-bold text-ui-panel disabled:opacity-60"
            >
              Save Preferences
            </button>
          </form>
        )}

        {tab === 'blocked' && (
          <div className="space-y-2">
            {blockedUsers.length === 0 ? (
              <p className="rounded border border-ui-border bg-ui-panel p-3 text-ui-text-muted">
                No persisted blocked users.
              </p>
            ) : (
              blockedUsers.map((entry) => (
                <div
                  key={entry.blocked_id}
                  className="flex items-center justify-between rounded border border-ui-border bg-ui-panel px-3 py-2"
                >
                  <div>
                    <p className="font-semibold text-ui-text">
                      {entry.display_name ?? entry.username ?? entry.blocked_id}
                    </p>
                    {entry.reason && (
                      <p className="text-[10px] text-ui-text-muted">{entry.reason}</p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => void removeBlockedUser(entry.blocked_id)}
                    className="pixel-btn rounded bg-ui-surface-alt px-2 py-1 text-[10px] text-avatar-local"
                  >
                    Unblock
                  </button>
                </div>
              ))
            )}
          </div>
        )}

        {tab === 'account' && (
          <div className="space-y-3">
            {isGuest && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void linkEmail(linkEmailAddr, linkPassword).then((ok) =>
                    setFeedback(
                      ok
                        ? { kind: 'ok', text: 'Email link started — check your inbox.' }
                        : { kind: 'err', text: 'Failed to link email.' },
                    ),
                  );
                }}
                className="space-y-2 rounded-lg border border-zone-highlight/60 bg-zone-highlight/10 p-3"
              >
                <p className="font-semibold text-zone-highlight">Keep your guest account</p>
                <input
                  type="email"
                  required
                  value={linkEmailAddr}
                  onChange={(e) => setLinkEmailAddr(e.target.value)}
                  placeholder="Email address"
                  className="w-full rounded border border-ui-border bg-ui-panel px-2 py-1"
                />
                <input
                  type="password"
                  required
                  minLength={6}
                  value={linkPassword}
                  onChange={(e) => setLinkPassword(e.target.value)}
                  placeholder="New password (min 6 chars)"
                  className="w-full rounded border border-ui-border bg-ui-panel px-2 py-1"
                />
                <button
                  type="submit"
                  className="pixel-btn rounded border-zone-highlight bg-zone-highlight px-3 py-1 font-bold text-ui-panel"
                >
                  Link Email
                </button>
              </form>
            )}

            <div className="space-y-2 rounded-lg border-2 border-ui-danger/70 bg-ui-danger/10 p-3">
              <p className="font-semibold text-ui-danger-soft">Delete Account</p>
              <p className="text-[11px] text-ui-text-muted">
                Permanently removes your profile, preferences, block list, avatar photo, and login.
                Type <strong>DELETE</strong> to confirm.
              </p>
              <input
                type="text"
                value={deleteConfirm}
                onChange={(e) => setDeleteConfirm(e.target.value)}
                placeholder="Type DELETE"
                aria-label="Confirm delete account"
                className="w-full rounded border border-ui-danger bg-ui-panel px-2 py-1 text-ui-text"
              />
              <button
                type="button"
                disabled={deleteConfirm !== 'DELETE' || busy}
                onClick={() => void handleDeleteAccount()}
                className="pixel-btn rounded border-ui-danger bg-ui-danger px-3 py-1.5 font-bold text-white disabled:opacity-40"
              >
                Permanently Delete Account
              </button>
            </div>
          </div>
        )}

        {feedback && (
          <p
            role="status"
            className={`rounded border px-2.5 py-1.5 text-[11px] ${
              feedback.kind === 'ok'
                ? 'border-zone-highlight/60 bg-zone-highlight/15 text-zone-highlight'
                : 'border-ui-danger bg-ui-danger/15 text-ui-danger-soft'
            }`}
          >
            {feedback.text}
          </p>
        )}
      </div>
    </FocusTrapModal>
  );
}
