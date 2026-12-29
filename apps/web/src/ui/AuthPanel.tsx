/**
 * @fileoverview Compact retro-modern Supabase Auth panel supporting Email +
 * Password Sign In / Sign Up, optional Magic Link, env-gated OAuth providers,
 * and anonymous Guest sign-in with an unobtrusive link-email prompt.
 * @module @collab/web/ui/AuthPanel
 * @see DB1.5 — Frontend auth flow, profile persistence & settings sync
 */

import { useState, type FormEvent, type ReactElement } from 'react';
import { getConfiguredOAuthProviders } from '../lib/supabaseClient';
import { useAuthStore } from '../store/useAuthStore';

type AuthMode = 'signin' | 'signup' | 'magic';

export function AuthPanel(): ReactElement | null {
  const isConfigured = useAuthStore((s) => s.isConfigured);
  const user = useAuthStore((s) => s.user);
  const profile = useAuthStore((s) => s.profile);
  const isGuest = useAuthStore((s) => s.isGuest);
  const authLoading = useAuthStore((s) => s.authLoading);
  const authError = useAuthStore((s) => s.authError);
  const authNotice = useAuthStore((s) => s.authNotice);
  const signIn = useAuthStore((s) => s.signIn);
  const signUp = useAuthStore((s) => s.signUp);
  const signInWithMagicLink = useAuthStore((s) => s.signInWithMagicLink);
  const signInWithOAuth = useAuthStore((s) => s.signInWithOAuth);
  const signInAnonymously = useAuthStore((s) => s.signInAnonymously);
  const signOut = useAuthStore((s) => s.signOut);
  const clearMessages = useAuthStore((s) => s.clearMessages);

  const [mode, setMode] = useState<AuthMode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');

  if (!isConfigured) {
    return null;
  }

  const oauthProviders = getConfiguredOAuthProviders();

  if (user) {
    return (
      <div
        aria-label="Signed in account"
        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border-2 border-ui-border bg-ui-panel px-3 py-2 text-xs"
      >
        <div className="min-w-0 space-y-0.5">
          <p className="truncate font-semibold text-ui-text">
            {profile?.display_name ?? user.email ?? 'Guest'}
            {profile?.username && (
              <span className="ml-1.5 font-normal text-ui-text-muted">@{profile.username}</span>
            )}
          </p>
          <p className="text-[11px] text-ui-text-muted">
            {isGuest
              ? 'Guest session — link an email inside More > Profile Settings to keep your avatar.'
              : user.email ?? 'Authenticated account'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void signOut()}
          className="pixel-btn rounded-md bg-ui-surface-alt px-2.5 py-1 text-[11px] font-medium text-ui-text-muted hover:text-ui-text"
        >
          Sign Out
        </button>
      </div>
    );
  }

  const handleSubmit = (e: FormEvent<HTMLFormElement>): void => {
    e.preventDefault();
    if (mode === 'signin') {
      void signIn(email, password);
    } else if (mode === 'signup') {
      void signUp(email, password, displayName || 'Coworker');
    } else {
      void signInWithMagicLink(email);
    }
  };

  return (
    <section
      aria-label="Account sign in"
      className="space-y-2.5 rounded-lg border-2 border-ui-border bg-ui-panel p-3 text-xs"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex gap-1">
          {(['signin', 'signup', 'magic'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => {
                setMode(tab);
                clearMessages();
              }}
              aria-pressed={mode === tab}
              className={`font-pixel rounded border px-2 py-1 text-[10px] font-bold ${
                mode === tab
                  ? 'border-avatar-local bg-avatar-local/20 text-avatar-local'
                  : 'border-ui-border bg-ui-surface text-ui-text-muted'
              }`}
            >
              {tab === 'signin' ? 'SIGN IN' : tab === 'signup' ? 'SIGN UP' : 'MAGIC LINK'}
            </button>
          ))}
        </div>
        <button
          type="button"
          disabled={authLoading}
          onClick={() => void signInAnonymously()}
          className="pixel-btn rounded border-zone-highlight/60 bg-zone-highlight/15 px-2 py-1 text-[10px] font-semibold text-zone-highlight disabled:opacity-60"
        >
          Continue as Guest
        </button>
      </div>

      <form onSubmit={handleSubmit} className="space-y-2">
        {mode === 'signup' && (
          <input
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            maxLength={40}
            placeholder="Display name"
            aria-label="Account display name"
            className="w-full rounded border-2 border-ui-border bg-ui-surface px-2.5 py-1.5 text-xs text-ui-text focus:border-avatar-local focus:outline-none"
          />
        )}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@company.com"
            aria-label="Email address"
            className="rounded border-2 border-ui-border bg-ui-surface px-2.5 py-1.5 text-xs text-ui-text focus:border-avatar-local focus:outline-none"
          />
          {mode !== 'magic' && (
            <input
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Password (min 6 chars)"
              aria-label="Password"
              className="rounded border-2 border-ui-border bg-ui-surface px-2.5 py-1.5 text-xs text-ui-text focus:border-avatar-local focus:outline-none"
            />
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="submit"
            disabled={authLoading}
            className="pixel-btn rounded border-avatar-local bg-avatar-local px-3 py-1.5 text-[11px] font-bold text-ui-panel disabled:opacity-60"
          >
            {authLoading
              ? 'Working...'
              : mode === 'signin'
                ? 'Sign In'
                : mode === 'signup'
                  ? 'Create Account'
                  : 'Send Magic Link'}
          </button>
          {oauthProviders.map((provider) => (
            <button
              key={provider}
              type="button"
              disabled={authLoading}
              onClick={() => void signInWithOAuth(provider)}
              className="pixel-btn rounded border-ui-border bg-ui-surface-alt px-2.5 py-1.5 text-[11px] font-medium capitalize text-ui-text disabled:opacity-60"
            >
              {provider}
            </button>
          ))}
        </div>
      </form>

      {authError && (
        <p role="alert" className="rounded border border-ui-danger bg-ui-danger/15 px-2 py-1 text-[11px] text-ui-danger-soft">
          {authError}
        </p>
      )}
      {authNotice && (
        <p role="status" className="rounded border border-zone-highlight/60 bg-zone-highlight/15 px-2 py-1 text-[11px] text-zone-highlight">
          {authNotice}
        </p>
      )}
    </section>
  );
}
