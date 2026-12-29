/**
 * @fileoverview WAI-ARIA focus-trapped Passcode Gate Dialog triggered on
 * approach dwell (`~400ms`), `E` key, or clicking a locked private pod gate
 * (P1.2). Features retro-modern crisp `2px` pixel border bevels synced from
 * `colors.config.ts` / `themeBridge.ts`, masked passcode input with show/hide
 * toggle and `tabular-nums`, inline error + remaining attempts / live lockout
 * countdown, `Unlock & Enter`, `Cancel` (`Esc`), and optional Knock link
 * hidden when the occupant selects "Code Only".
 * @module @collab/web/ui/PasscodeGateDialog
 * @see P1.2 — Approach-triggered passcode gate dialog & occupied access lock
 * @see D2.5 — Cohesive chunky-slate styling strictly via colors.config.ts
 */

import { useEffect, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { COLORS } from '../config/colors.config';
import { soloDemoController } from '../engine/demo/SoloDemoController';
import { socketClient } from '../network/SocketClient';
import { useRoomStore } from '../store/useRoomStore';
import { FocusTrapModal } from './FocusTrapModal';

export interface PasscodeGateDialogProps {
  readonly zoneId: string;
  readonly onUnlocked: (zoneId: string) => void;
  readonly onDismiss: (zoneId: string) => void;
}

export function PasscodeGateDialog({
  zoneId,
  onUnlocked,
  onDismiss,
}: PasscodeGateDialogProps): ReactElement {
  const floorplan = useRoomStore((s) => s.floorplan);
  const privateRooms = useRoomStore((s) => s.privateRooms);
  const isDemoMode = useRoomStore((s) => s.isDemoMode);
  const zone = floorplan?.privateZones.find((z) => z.zoneId === zoneId) ?? null;
  const acl = privateRooms[zoneId];

  const [code, setCode] = useState('');
  const [showCode, setShowCode] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [remainingAttempts, setRemainingAttempts] = useState<number | null>(null);
  const [lockoutSec, setLockoutSec] = useState(0);
  const [knockStatus, setKnockStatus] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const podLabel = zone?.label ?? zoneId;
  const occupantCount = acl?.occupantCount ?? 0;
  const allowKnocks = acl?.allowKnocks !== false;
  const hasPasscode = acl?.hasPasscode !== false;
  const isInviteOnly = acl?.accessMode === 'invite_only';
  const awaitingCodeSetup = !hasPasscode && !isInviteOnly;
  const isLockedOut = lockoutSec > 0;

  useEffect(() => {
    inputRef.current?.focus();
  }, [zoneId]);

  useEffect(() => {
    if (lockoutSec <= 0) return;
    const timer = window.setInterval(() => {
      setLockoutSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [lockoutSec]);

  const handleSubmit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (submitting || isLockedOut) return;
    const trimmed = code.trim();
    if (!/^[A-Za-z0-9]{4,8}$/.test(trimmed)) {
      setError('Enter a 4–8 character alphanumeric code (or 4–6 digit PIN).');
      return;
    }

    setSubmitting(true);
    setError(null);
    if (isDemoMode) {
      const demoRes = soloDemoController.verifyDemoPodPasscode(zoneId, trimmed);
      setSubmitting(false);
      if (demoRes.ok) {
        onUnlocked(zoneId);
        return;
      }
      setError(demoRes.error ?? 'Incorrect access code.');
      setCode('');
      inputRef.current?.focus();
      return;
    }

    const res = await socketClient.verifyPodPasscode(zoneId, trimmed);
    setSubmitting(false);

    if (res.ok) {
      onUnlocked(zoneId);
      return;
    }

    if (typeof res.remainingAttempts === 'number') {
      setRemainingAttempts(res.remainingAttempts);
    }
    if (res.code === 'RATE_LIMITED' && typeof res.retryAfterSec === 'number') {
      setLockoutSec(Math.max(1, res.retryAfterSec));
    }
    setError(res.error ?? 'Incorrect access code.');
    setCode('');
    inputRef.current?.focus();
  };

  const handleKnock = async (): Promise<void> => {
    const res = await socketClient.knockPrivateRoom(zoneId);
    if (res.ok) {
      setKnockStatus('Knock sent — wait for the pod occupant to approve.');
    } else {
      setKnockStatus(res.error ?? 'Unable to knock right now.');
    }
  };

  return (
    <FocusTrapModal
      ariaLabel={`${podLabel} passcode gate`}
      onClose={() => onDismiss(zoneId)}
      className="fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-xs"
    >
      <div
        className="pixel-panel w-full max-w-sm space-y-4 rounded-xl p-5 text-xs text-ui-text"
        style={{
          borderColor: COLORS.uiBorderLight.cssRef,
          backgroundColor: COLORS.uiSurface.cssRef,
        }}
      >
        <header className="flex items-start justify-between gap-2 border-b-2 border-ui-border pb-3">
          <div className="space-y-1">
            <h2 className="text-sm font-bold text-ui-text">{podLabel}</h2>
            <p className="inline-flex items-center gap-1.5 rounded border border-ui-danger/60 bg-ui-panel px-2 py-0.5 font-pixel text-[10px] font-bold text-ui-danger-soft">
              <span
                className="inline-block h-2 w-2 rounded-xs"
                style={{ backgroundColor: COLORS.ledRed.cssRef }}
                aria-hidden="true"
              />
              Locked • {occupantCount} inside
            </p>
          </div>
          <button
            type="button"
            onClick={() => onDismiss(zoneId)}
            aria-label="Cancel and close gate dialog"
            className="pixel-btn rounded-md bg-ui-surface-alt px-2 py-0.5 text-[11px] text-ui-text-muted hover:text-ui-text"
          >
            Esc
          </button>
        </header>

        {awaitingCodeSetup || isInviteOnly ? (
          <div className="space-y-3">
            <p className="rounded-lg border border-ui-border bg-ui-panel px-3 py-2.5 text-[11px] leading-relaxed text-ui-text-muted">
              {isInviteOnly
                ? 'This pod is occupied and invite-only. Request entry to notify the occupant.'
                : 'Door shut automatically because someone is inside. They have not set an access code yet — knock to request entry, or enter the code here as soon as they set one.'}
            </p>
            {knockStatus && (
              <p role="status" className="text-[11px] text-ui-amber">
                {knockStatus}
              </p>
            )}
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => onDismiss(zoneId)}
                className="pixel-btn flex-1 rounded-lg bg-ui-surface-alt px-3 py-2 font-semibold text-ui-text"
              >
                Cancel
              </button>
              {allowKnocks && !isDemoMode && (
                <button
                  type="button"
                  onClick={() => void handleKnock()}
                  className="pixel-btn flex-1 rounded-lg border-avatar-remote bg-avatar-remote px-3 py-2 font-bold text-ui-panel"
                >
                  Knock to Enter
                </button>
              )}
            </div>
          </div>
        ) : (
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3">
          <div className="space-y-1.5">
            <label
              htmlFor={`pod-passcode-${zoneId}`}
              className="block text-[11px] font-semibold text-ui-text-muted"
            >
              Access Code (4–8 letters/digits)
            </label>
            <div className="flex items-center gap-1.5">
              <input
                ref={inputRef}
                id={`pod-passcode-${zoneId}`}
                type={showCode ? 'text' : 'password'}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                disabled={submitting || isLockedOut}
                autoComplete="one-time-code"
                maxLength={8}
                placeholder="••••"
                className="font-pixel w-full rounded-lg border-2 border-ui-border bg-ui-panel px-3 py-2 text-sm tracking-widest text-ui-text tabular-nums focus:border-avatar-local focus:outline-none disabled:opacity-50"
              />
              <button
                type="button"
                onClick={() => setShowCode((v) => !v)}
                aria-label={showCode ? 'Hide passcode' : 'Show passcode'}
                className="pixel-btn shrink-0 rounded-lg bg-ui-control-idle px-2.5 py-2 text-[11px] font-semibold text-ui-text"
              >
                {showCode ? 'Hide' : 'Show'}
              </button>
            </div>
          </div>

          {isLockedOut && (
            <p
              role="alert"
              className="font-pixel rounded-lg border border-ui-danger bg-ui-panel px-2.5 py-1.5 text-[11px] text-ui-danger-soft tabular-nums"
            >
              Locked out — retry in {lockoutSec}s
            </p>
          )}

          {!isLockedOut && error && (
            <p role="alert" className="text-[11px] font-medium text-ui-danger-soft">
              {error}
              {remainingAttempts !== null &&
              remainingAttempts > 0 &&
              !/\bremaining\b/i.test(error)
                ? ` (${remainingAttempts} left)`
                : ''}
            </p>
          )}

          {knockStatus && (
            <p role="status" className="text-[11px] text-ui-amber">
              {knockStatus}
            </p>
          )}

          <div className="flex gap-2 pt-1">
            <button
              type="button"
              onClick={() => onDismiss(zoneId)}
              className="pixel-btn flex-1 rounded-lg bg-ui-surface-alt px-3 py-2 font-semibold text-ui-text"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || isLockedOut}
              className="pixel-btn flex-1 rounded-lg border-zone-highlight bg-zone-highlight px-3 py-2 font-bold text-ui-panel disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? 'Checking...' : 'Unlock & Enter'}
            </button>
          </div>
        </form>
        )}

        {allowKnocks && !awaitingCodeSetup && !isInviteOnly && !isDemoMode && (
          <div className="border-t border-ui-border pt-2.5 text-center">
            <button
              type="button"
              onClick={() => void handleKnock()}
              className="text-[11px] font-medium text-avatar-remote underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-avatar-local focus-visible:outline-none"
            >
              No code? Knock to request entry
            </button>
          </div>
        )}
      </div>
    </FocusTrapModal>
  );
}
