/**
 * @fileoverview Contextual user actions menu triggered from avatars, chat
 * senders, or video tiles: personal mutual Mute/Block (`R1.5`), Report User
 * (`R1.6`), and Moderator-gated Server Mute / Kick / Ban (`R1.4`).
 * @module @collab/web/ui/UserContextMenu
 * @see R1.4–R1.6 — Moderation, bidirectional mutual block, and reporting
 */

import type { ReactElement } from 'react';
import { socketClient } from '../network/SocketClient';
import { useHasPermission } from '../store/usePermissions';
import { useRoomStore } from '../store/useRoomStore';

export function UserContextMenu(): ReactElement | null {
  const target = useRoomStore((s) => s.contextMenuTarget);
  const blockedByMe = useRoomStore((s) => s.blockedByMe);
  const setTarget = useRoomStore((s) => s.setContextMenuTarget);
  const setReportTarget = useRoomStore((s) => s.setReportModalTarget);
  const canMute = useHasPermission('server_mute_member');
  const canKick = useHasPermission('kick_member');
  const canBan = useHasPermission('ban_member');

  if (!target) return null;

  const isBlocked = blockedByMe.includes(target.userId);

  return (
    <div
      role="menu"
      data-ui-overlay="true"
      style={{ left: `${Math.min(target.x, 1020)}px`, top: `${Math.min(target.y, 480)}px` }}
      className="pixel-panel fixed z-50 w-60 space-y-1.5 rounded-xl p-2.5 text-xs text-ui-text"
    >
      <div className="flex items-center justify-between border-b border-ui-border pb-1">
        <span className="truncate font-bold">{target.displayName}</span>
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
        <div className="space-y-1 border-t border-ui-border pt-1.5">
          <p className="font-pixel text-[9px] text-ui-text-muted uppercase">Mod Actions</p>
          {canMute && (
            <button
              type="button"
              onClick={() => {
                void socketClient.serverMuteMember(target.userId, true, 15, 'Server-muted by Moderator');
                setTarget(null);
              }}
              className="w-full rounded bg-ui-panel px-2 py-1 text-left text-[11px] text-ui-amber hover:bg-ui-surface-alt"
            >
              Server Mute (15m)
            </button>
          )}
          {canKick && (
            <button
              type="button"
              onClick={() => {
                void socketClient.kickMember(target.userId, 'Removed by moderator');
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
                void socketClient.banMember(target.userId, 'Banned by moderator');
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
