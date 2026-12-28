/**
 * @fileoverview Contextual user actions menu triggered from avatars, chat
 * senders, or video tiles: displays colored role badge & user tags, personal
 * mutual Mute/Block (`R1.5`), Report User (`R1.6`), and Moderator-gated Server
 * Mute/Unmute (with duration & reason), Kick, and Ban (`R1.4`).
 * @module @collab/web/ui/UserContextMenu
 * @see R1.4–R1.6 — Moderation, bidirectional mutual block, and reporting
 */

import { useState, type ReactElement } from 'react';
import { socketClient } from '../network/SocketClient';
import { getMemberTags, useHasPermission } from '../store/usePermissions';
import { useRoomStore } from '../store/useRoomStore';

export function UserContextMenu(): ReactElement | null {
  const target = useRoomStore((s) => s.contextMenuTarget);
  const blockedByMe = useRoomStore((s) => s.blockedByMe);
  const accessSnapshot = useRoomStore((s) => s.accessSnapshot);
  const setTarget = useRoomStore((s) => s.setContextMenuTarget);
  const setReportTarget = useRoomStore((s) => s.setReportModalTarget);
  const canMute = useHasPermission('server_mute_member');
  const canKick = useHasPermission('kick_member');
  const canBan = useHasPermission('ban_member');

  const [muteMinutes, setMuteMinutes] = useState<number>(15);
  const [reason, setReason] = useState('');

  if (!target) return null;

  const isBlocked = blockedByMe.includes(target.userId);
  const isServerMuted = Boolean(accessSnapshot?.serverMuted[target.userId]);
  const { roleBadge, roleColorHex, customTags, statusTag } = getMemberTags(
    accessSnapshot,
    target.userId,
  );

  return (
    <div
      role="menu"
      data-ui-overlay="true"
      style={{ left: `${Math.min(target.x, 980)}px`, top: `${Math.min(target.y, 400)}px` }}
      className="pixel-panel fixed z-50 w-64 space-y-1.5 rounded-xl p-2.5 text-xs text-ui-text"
    >
      <div className="flex items-start justify-between gap-2 border-b border-ui-border pb-1.5">
        <div className="min-w-0 space-y-1">
          <p className="truncate font-bold">{target.displayName}</p>
          <div className="flex flex-wrap items-center gap-1">
            {roleBadge && (
              <span
                className="font-pixel rounded px-1.5 py-0.5 text-[8px] font-bold text-ui-panel"
                style={{ backgroundColor: roleColorHex }}
              >
                {roleBadge.name}
              </span>
            )}
            {customTags.map((tag) => (
              <span
                key={tag}
                className="font-pixel rounded border border-avatar-remote/60 bg-avatar-remote/20 px-1 text-[8px] text-avatar-remote"
              >
                {tag}
              </span>
            ))}
            {statusTag && (
              <span className="font-pixel rounded bg-ui-surface px-1 text-[8px] text-ui-text-muted">
                {statusTag}
              </span>
            )}
            {isServerMuted && (
              <span className="font-pixel rounded bg-ui-amber-bg px-1 text-[8px] text-ui-amber">
                Server-muted
              </span>
            )}
            {isBlocked && (
              <span className="font-pixel rounded bg-ui-surface-alt px-1 text-[8px] text-ui-text-muted">
                Muted by you
              </span>
            )}
          </div>
        </div>
        <button type="button" onClick={() => setTarget(null)} className="text-[10px] text-ui-text-muted">
          ✕
        </button>
      </div>

      <button
        type="button"
        onClick={() => {
          void (isBlocked
            ? socketClient.unblockUser(target.userId)
            : socketClient.blockUser(target.userId));
          setTarget(null);
        }}
        className="pixel-btn w-full rounded bg-ui-surface-alt px-2.5 py-1.5 text-left"
      >
        <p className="font-semibold text-ui-text">
          {isBlocked ? 'Unblock / Unmute User' : 'Mute / Block User'}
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

      {(canMute || canKick || canBan) && (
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
  );
}
