/**
 * @fileoverview Rich Avatar Profile & Actions Card triggered when clicking any
 * avatar (remote or self), chat sender, or video tile (P1.5 + R1.4–R1.6).
 * Displays:
 * - Display Name & initials badge with live activity dot
 * - Hierarchy Rank (`Rank #N of M` + tier priority label)
 * - Every assigned role on this map (colored pills via `colors.config.ts`) + custom/status tags
 * - Live active duration (`Active Xm Ys`, `tabular-nums`)
 * - Activity status (`Working`, `Idle`, `AFK`, `DnD`) with self-switcher for own avatar
 * - Personal Mute/Unmute audio toggle (for self mic or remote peer output volume),
 *   Mutual Mute/Block (`R1.5`), Report (`R1.6`), and Moderator Server Mute/Kick/Ban (`R1.4`).
 * @module @collab/web/ui/UserContextMenu
 * @see P1.5 — Avatar click profile popup, rank hierarchy, active time & activity status
 * @see R1.4–R1.6 — Moderation, bidirectional mutual block, and reporting
 */

import type { ActivityStatus } from '@collab/shared';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { COLORS, type ColorTokenKey } from '../config/colors.config';
import { soloDemoController } from '../engine/demo/SoloDemoController';
import { liveKitManager } from '../network/LiveKitManager';
import { socketClient } from '../network/SocketClient';
import {
  getMemberHierarchyProfile,
  getMemberTags,
  useHasPermission,
} from '../store/usePermissions';
import { useRoomStore } from '../store/useRoomStore';

/** Visual metadata for every supported activity status token (routed through `COLORS`). */
export const ACTIVITY_STATUS_META: Record<
  ActivityStatus,
  { readonly label: string; readonly colorToken: ColorTokenKey }
> = {
  working: { label: 'Working', colorToken: 'ledGreen' },
  idle: { label: 'Idle', colorToken: 'ledAmber' },
  afk: { label: 'AFK', colorToken: 'uiTextMuted' },
  dnd: { label: 'DnD', colorToken: 'ledRed' },
};

const ACTIVITY_ORDER: readonly ActivityStatus[] = ['working', 'idle', 'afk', 'dnd'];

/** Formats elapsed active time into compact human-readable duration (`tabular-nums`). */
export function formatActiveDuration(joinedAtMs: number, nowMs: number): string {
  const totalSec = Math.max(0, Math.floor((nowMs - joinedAtMs) / 1000));
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  if (hours > 0) {
    return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  }
  if (minutes > 0) {
    return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
  }
  return `${seconds}s`;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ''}${parts[1]![0] ?? ''}`.toUpperCase();
}

export function UserContextMenu(): ReactElement | null {
  const target = useRoomStore((s) => s.contextMenuTarget);
  const identity = useRoomStore((s) => s.identity);
  const localJoinedAt = useRoomStore((s) => s.localJoinedAt);
  const localActivityStatus = useRoomStore((s) => s.localActivityStatus);
  const setLocalActivityStatus = useRoomStore((s) => s.setLocalActivityStatus);
  const isMicMuted = useRoomStore((s) => s.isMuted);
  const listenOnly = useRoomStore((s) => s.listenOnly);
  const isDemoMode = useRoomStore((s) => s.isDemoMode);
  const remotePeers = useRoomStore((s) => s.remotePeers);
  const peerVolumes = useRoomStore((s) => s.peerVolumes);
  const blockedByMe = useRoomStore((s) => s.blockedByMe);
  const accessSnapshot = useRoomStore((s) => s.accessSnapshot);
  const setTarget = useRoomStore((s) => s.setContextMenuTarget);
  const setReportTarget = useRoomStore((s) => s.setReportModalTarget);
  const canMute = useHasPermission('server_mute_member');
  const canKick = useHasPermission('kick_member');
  const canBan = useHasPermission('ban_member');

  const [muteMinutes, setMuteMinutes] = useState<number>(15);
  const [reason, setReason] = useState('');
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const cardRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!target) return;
    setNowMs(Date.now());
    const tick = window.setInterval(() => setNowMs(Date.now()), 1000);
    const onKey = (ev: KeyboardEvent): void => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        setTarget(null);
      }
    };
    const onPointerDown = (ev: MouseEvent): void => {
      if (cardRef.current && !cardRef.current.contains(ev.target as Node)) {
        setTarget(null);
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onPointerDown);
    return () => {
      window.clearInterval(tick);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onPointerDown);
    };
  }, [setTarget, target]);

  if (!target) return null;

  const isSelf = target.userId === identity;
  const peer = !isSelf ? remotePeers[target.userId] : undefined;
  const isBlocked = blockedByMe.includes(target.userId);
  const isServerMuted = Boolean(accessSnapshot?.serverMuted[target.userId]);
  const isLocallyMuted = !isSelf && (peerVolumes[target.userId] ?? 1) === 0;
  const activityStatus: ActivityStatus = isSelf
    ? localActivityStatus
    : (peer?.activityStatus ?? 'working');
  const activityMeta = ACTIVITY_STATUS_META[activityStatus];
  const joinedAt = isSelf ? localJoinedAt : (peer?.joinedAt ?? nowMs);
  const activeDuration = formatActiveDuration(joinedAt, nowMs);

  const hierarchy = getMemberHierarchyProfile(accessSnapshot, target.userId);
  const { customTags, statusTag } = getMemberTags(accessSnapshot, target.userId);

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 720;
  const clampedLeft = Math.max(12, Math.min(target.x + 8, vw - 292));
  const clampedTop = Math.max(12, Math.min(target.y + 8, vh - 460));

  return (
    <div
      ref={cardRef}
      role="dialog"
      aria-label={`${target.displayName} profile`}
      data-ui-overlay="true"
      style={{ left: `${clampedLeft}px`, top: `${clampedTop}px` }}
      className="pixel-panel fixed z-50 w-72 space-y-2.5 rounded-xl p-3 text-xs text-ui-text"
    >
      {/* Header: Avatar initials, live activity dot, display name, close */}
      <div className="flex items-start justify-between gap-2 border-b border-ui-border pb-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border-2 border-ui-border-light bg-ui-panel font-pixel text-xs font-bold text-avatar-local">
            {getInitials(target.displayName)}
            <span
              title={activityMeta.label}
              aria-label={`Activity: ${activityMeta.label}`}
              className="absolute -right-1 -bottom-1 h-3 w-3 rounded-full border-2 border-ui-surface"
              style={{ backgroundColor: COLORS[activityMeta.colorToken].cssRef }}
            />
          </div>
          <div className="min-w-0">
            <p className="truncate text-sm font-bold text-ui-text">
              {target.displayName}
              {isSelf ? ' (You)' : ''}
            </p>
            <div className="mt-0.5 flex items-center gap-1.5 text-[10px]">
              <span
                className="font-pixel inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[9px] font-bold"
                style={{
                  backgroundColor: COLORS.uiPanel.cssRef,
                  color: COLORS[activityMeta.colorToken].cssRef,
                }}
              >
                <span
                  className="inline-block h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: COLORS[activityMeta.colorToken].cssRef }}
                  aria-hidden="true"
                />
                {activityMeta.label}
              </span>
              <span className="font-pixel text-ui-text-muted tabular-nums">
                Active {activeDuration}
              </span>
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setTarget(null)}
          aria-label="Close profile card"
          className="rounded px-1 text-xs text-ui-text-muted hover:text-ui-text"
        >
          ✕
        </button>
      </div>

      {/* Rank (Hierarchy) & Roles on this map */}
      <div className="space-y-2 rounded-lg border border-ui-border bg-ui-panel p-2">
        <div className="flex items-center justify-between text-[10px]">
          <span className="font-pixel text-ui-text-muted uppercase">Hierarchy Rank</span>
          <span className="font-pixel font-bold text-avatar-local tabular-nums">
            #{hierarchy.rankPosition} of {hierarchy.totalRanked} · {hierarchy.rankLabel}
          </span>
        </div>
        <div className="flex items-center justify-between text-[10px]">
          <span className="font-pixel text-ui-text-muted uppercase">Tier Weight</span>
          <span className="font-pixel text-ui-text tabular-nums">{hierarchy.highestPriority}</span>
        </div>

        <div className="space-y-1 border-t border-ui-border pt-1.5">
          <span className="font-pixel block text-[9px] text-ui-text-muted uppercase">
            Roles on this map
          </span>
          <div className="flex flex-wrap items-center gap-1">
            {hierarchy.roles.length > 0 ? (
              hierarchy.roles.map((role) => (
                <span
                  key={role.roleId}
                  className="font-pixel rounded px-1.5 py-0.5 text-[9px] font-bold text-ui-panel"
                  style={{ backgroundColor: role.colorHex }}
                >
                  {role.name}
                </span>
              ))
            ) : (
              <span className="font-pixel rounded border border-ui-border px-1.5 py-0.5 text-[9px] text-ui-text-muted">
                Member
              </span>
            )}
            {customTags.map((tag) => (
              <span
                key={tag}
                className="font-pixel rounded border border-avatar-remote/60 bg-avatar-remote/20 px-1.5 py-0.5 text-[9px] text-avatar-remote"
              >
                {tag}
              </span>
            ))}
            {statusTag && (
              <span className="font-pixel rounded bg-ui-surface px-1.5 py-0.5 text-[9px] text-ui-text-muted">
                #{statusTag}
              </span>
            )}
            {isServerMuted && (
              <span className="font-pixel rounded bg-ui-amber-bg px-1.5 py-0.5 text-[9px] text-ui-amber">
                Server-muted
              </span>
            )}
            {isLocallyMuted && (
              <span className="font-pixel rounded bg-ui-surface-alt px-1.5 py-0.5 text-[9px] text-ui-danger-soft">
                Muted for you
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Self Activity Switcher & Mic Mute */}
      {isSelf ? (
        <div className="space-y-2">
          <div className="space-y-1">
            <span className="font-pixel block text-[9px] text-ui-text-muted uppercase">
              Set Activity Status
            </span>
            <div className="grid grid-cols-4 gap-1">
              {ACTIVITY_ORDER.map((status) => {
                const meta = ACTIVITY_STATUS_META[status];
                const active = localActivityStatus === status;
                return (
                  <button
                    key={status}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setLocalActivityStatus(status, true);
                      if (!isDemoMode) socketClient.sendActivityStatus(status);
                    }}
                    className={`font-pixel rounded border px-1.5 py-1 text-[9px] font-bold transition-colors ${
                      active
                        ? 'border-avatar-local bg-ui-surface-alt text-ui-text'
                        : 'border-ui-border bg-ui-panel text-ui-text-muted hover:text-ui-text'
                    }`}
                  >
                    {meta.label}
                  </button>
                );
              })}
            </div>
          </div>

          <button
            type="button"
            disabled={listenOnly || isDemoMode}
            onClick={() => void liveKitManager.toggleMute()}
            className={`pixel-btn w-full rounded-lg px-2.5 py-1.5 text-center font-semibold disabled:cursor-not-allowed disabled:opacity-50 ${
              isMicMuted
                ? 'border-zone-highlight bg-zone-highlight text-ui-panel'
                : 'border-ui-danger bg-ui-danger text-white'
            }`}
          >
            {isMicMuted ? 'Unmute Microphone' : 'Mute Microphone'}
          </button>
        </div>
      ) : (
        <div className="space-y-1.5">
          {/* Personal audio mute/unmute (does not block chat or trigger mutual block) */}
          <button
            type="button"
            disabled={isBlocked}
            onClick={() => {
              const nextVol = isLocallyMuted ? 1 : 0;
              liveKitManager.setPeerVolume(target.userId, nextVol);
              if (isDemoMode) {
                soloDemoController.setBotVolume(target.userId, nextVol);
              }
            }}
            className={`pixel-btn w-full rounded-lg px-2.5 py-1.5 text-left disabled:cursor-not-allowed disabled:opacity-55 ${
              isLocallyMuted
                ? 'border-zone-highlight bg-zone-highlight/15 text-zone-highlight'
                : 'bg-ui-surface-alt text-ui-text'
            }`}
          >
            <p className="font-semibold">
              {isLocallyMuted ? 'Unmute Person' : 'Mute Person'}
            </p>
            <p className="text-[9px] text-ui-text-muted">
              {isBlocked
                ? 'Unblock user first to restore audio.'
                : isLocallyMuted
                  ? 'Restore this person’s voice audio for you.'
                  : 'Silence this person’s voice locally without blocking chat.'}
            </p>
          </button>

          {!isDemoMode && (
            <>
              <button
                type="button"
                onClick={() => {
                  void (isBlocked
                    ? socketClient.unblockUser(target.userId)
                    : socketClient.blockUser(target.userId));
                  setTarget(null);
                }}
                className="pixel-btn w-full rounded-lg bg-ui-control-idle px-2.5 py-1.5 text-left"
              >
                <p className="font-semibold text-ui-text">
                  {isBlocked ? 'Unblock User' : 'Block User (Mutual)'}
                </p>
                <p className="text-[9px] text-ui-text-muted">
                  Neither of you will hear, see video, or receive messages from each other.
                </p>
              </button>

              <button
                type="button"
                onClick={() => {
                  setReportTarget({
                    targetType: 'user',
                    targetId: target.userId,
                    label: target.displayName,
                  });
                  setTarget(null);
                }}
                className="w-full rounded border border-ui-amber/60 px-2.5 py-1 text-left text-[11px] font-medium text-ui-amber hover:bg-ui-amber-bg"
              >
                Report User
              </button>
            </>
          )}

          {!isDemoMode && (canMute || canKick || canBan) && (
            <div className="space-y-1.5 border-t border-ui-border pt-1.5">
              <p className="font-pixel text-[9px] text-ui-text-muted uppercase">Mod Actions</p>
              <input
                type="text"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Optional reason..."
                aria-label="Moderation reason"
                maxLength={120}
                className="w-full rounded border border-ui-border bg-ui-panel px-2 py-1 text-[10px]"
              />
              {canMute && (
                <div className="flex gap-1">
                  {isServerMuted ? (
                    <button
                      type="button"
                      onClick={() => {
                        void socketClient.serverMuteMember(target.userId, false);
                        setTarget(null);
                      }}
                      className="w-full rounded border border-zone-highlight bg-zone-highlight/15 px-2 py-1 text-left text-[11px] font-semibold text-zone-highlight"
                    >
                      Server Unmute
                    </button>
                  ) : (
                    <>
                      <select
                        aria-label="Server mute duration"
                        value={muteMinutes}
                        onChange={(e) => setMuteMinutes(Number(e.target.value))}
                        className="rounded border border-ui-border bg-ui-panel px-1 text-[10px]"
                      >
                        <option value={5}>5m</option>
                        <option value={15}>15m</option>
                        <option value={60}>60m</option>
                        <option value={0}>Manual</option>
                      </select>
                      <button
                        type="button"
                        onClick={() => {
                          void socketClient.serverMuteMember(
                            target.userId,
                            true,
                            muteMinutes > 0 ? muteMinutes : undefined,
                            reason.trim() || 'Server-muted by Moderator',
                          );
                          setTarget(null);
                        }}
                        className="flex-1 rounded bg-ui-panel px-2 py-1 text-left text-[11px] text-ui-amber hover:bg-ui-surface-alt"
                      >
                        Server Mute
                      </button>
                    </>
                  )}
                </div>
              )}
              {canKick && (
                <button
                  type="button"
                  onClick={() => {
                    void socketClient.kickMember(
                      target.userId,
                      reason.trim() || 'Removed by moderator',
                    );
                    setTarget(null);
                  }}
                  className="w-full rounded bg-ui-panel px-2 py-1 text-left text-[11px] text-ui-danger-soft hover:bg-ui-danger/20"
                >
                  Kick Member
                </button>
              )}
              {canBan && (
                <button
                  type="button"
                  onClick={() => {
                    void socketClient.banMember(
                      target.userId,
                      reason.trim() || 'Banned by moderator',
                    );
                    setTarget(null);
                  }}
                  className="w-full rounded bg-ui-danger/20 px-2 py-1 text-left text-[11px] font-semibold text-ui-danger-soft"
                >
                  Ban Member
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
