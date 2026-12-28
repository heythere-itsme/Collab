/**
 * @fileoverview Moderation Queue drawer visible ONLY to the Creator and holders
 * of `view_reports_and_modlog`. Supports open badge count, status/category
 * filters, authoritative server evidence inspection, and one-click scoped
 * actions (`Delete Message`, `Take Down Poster`, `Server Mute`, `Kick`, `Ban`,
 * `Mark Resolved`).
 * @module @collab/web/ui/ModerationQueueDrawer
 * @see R1.6 — Universal reporting system & moderation queue
 */

import type { ReportCategory, ReportStatus } from '@collab/shared';
import { useEffect, useState, type ReactElement } from 'react';
import { socketClient } from '../network/SocketClient';
import { useHasPermission, useIsRoomCreator } from '../store/usePermissions';
import { useRoomStore } from '../store/useRoomStore';

export function ModerationQueueDrawer({ onClose }: { readonly onClose: () => void }): ReactElement | null {
  const isCreator = useIsRoomCreator();
  const canView = useHasPermission('view_reports_and_modlog');
  const canKick = useHasPermission('kick_member');
  const canBan = useHasPermission('ban_member');
  const canMute = useHasPermission('server_mute_member');
  const canModChat = useHasPermission('moderate_chat');
  const canRemovePoster = useHasPermission('remove_any_poster');
  const reports = useRoomStore((s) => s.reports);
  const accessSnapshot = useRoomStore((s) => s.accessSnapshot);

  const [statusFilter, setStatusFilter] = useState<'all' | ReportStatus>('open');
  const [catFilter, setCatFilter] = useState<'all' | ReportCategory>('all');
  const [modNote, setModNote] = useState('');

  useEffect(() => {
    void socketClient.fetchReports();
  }, []);

  if (!isCreator && !canView) return null;

  const filtered = reports.filter(
    (r) =>
      (statusFilter === 'all' || r.status === statusFilter) &&
      (catFilter === 'all' || r.category === catFilter),
  );

  return (
    <aside
      aria-label="Moderation queue"
      data-ui-overlay="true"
      className="pixel-panel fixed top-16 right-3 bottom-16 z-30 flex w-96 flex-col gap-2 rounded-xl p-3 text-xs text-ui-text"
    >
      <header className="flex items-center justify-between border-b-2 border-ui-border pb-2">
        <h2 className="font-pixel text-[11px] font-bold text-ui-amber">
          Mod Queue ({reports.filter((r) => r.status === 'open').length} open)
        </h2>
        <button type="button" onClick={onClose} className="pixel-btn rounded bg-ui-surface-alt px-2 py-0.5 text-[10px]">
          Close
        </button>
      </header>

      <div className="flex gap-1.5">
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as 'all' | ReportStatus)}
          className="flex-1 rounded border border-ui-border bg-ui-panel px-2 py-1 text-[10px]"
        >
          <option value="all">All Status</option>
          <option value="open">Open</option>
          <option value="reviewing">Reviewing</option>
          <option value="resolved">Resolved</option>
          <option value="dismissed">Dismissed</option>
        </select>
        <select
          value={catFilter}
          onChange={(e) => setCatFilter(e.target.value as 'all' | ReportCategory)}
          className="flex-1 rounded border border-ui-border bg-ui-panel px-2 py-1 text-[10px]"
        >
          <option value="all">All Categories</option>
          <option value="harassment">Harassment</option>
          <option value="spam">Spam</option>
          <option value="inappropriate_content">Inappropriate</option>
          <option value="audio_disruption">Audio</option>
          <option value="impersonation">Impersonation</option>
          <option value="other">Other</option>
        </select>
      </div>

      <input
        type="text"
        value={modNote}
        onChange={(e) => setModNote(e.target.value)}
        placeholder="Optional mod note on resolve..."
        className="rounded border border-ui-border bg-ui-panel px-2 py-1 text-[10px]"
      />

      <div className="flex-1 space-y-2 overflow-y-auto pr-1">
        {filtered.length === 0 ? (
          <p className="text-ui-text-muted">No matching reports.</p>
        ) : (
          filtered.map((rep) => (
            <div key={rep.reportId} className="space-y-1.5 rounded-lg border border-ui-border bg-ui-panel p-2.5">
              <div className="flex items-center justify-between gap-2 text-[10px]">
                <span className="font-pixel font-bold text-ui-amber">
                  {rep.targetType} · {rep.category}
                </span>
                <span className="rounded bg-ui-surface px-1.5 py-0.5 uppercase">{rep.status}</span>
              </div>
              {rep.evidenceSnapshot.body && (
                <p className="rounded border-l-2 border-ui-amber bg-ui-surface p-1.5 text-[10px] text-ui-text-muted">
                  {rep.evidenceSnapshot.authorName ? `${rep.evidenceSnapshot.authorName}: ` : ''}
                  {rep.evidenceSnapshot.body}
                </p>
              )}
              {rep.description && <p className="text-[11px]">{rep.description}</p>}
              <div className="flex flex-wrap gap-1 pt-1">
                {rep.targetType === 'chat_message' && canModChat && (
                  <button
                    type="button"
                    onClick={() =>
                      void socketClient.deleteChatMessage(
                        rep.evidenceSnapshot.channel ?? 'global',
                        rep.targetId,
                      )
                    }
                    className="rounded bg-ui-surface-alt px-1.5 py-0.5 text-[9px]"
                  >
                    Delete Msg ({rep.evidenceSnapshot.channel ?? 'global'})
                  </button>
                )}
                {rep.targetType === 'poster' && canRemovePoster && (
                  <button
                    type="button"
                    onClick={() => void socketClient.deletePoster(rep.targetId)}
                    className="rounded bg-ui-surface-alt px-1.5 py-0.5 text-[9px]"
                  >
                    Take Down Poster
                  </button>
                )}
                {rep.targetOwnerId && canMute && (
                  <button
                    type="button"
                    onClick={() => {
                      const alreadyMuted = Boolean(accessSnapshot?.serverMuted[rep.targetOwnerId!]);
                      void socketClient.serverMuteMember(
                        rep.targetOwnerId!,
                        !alreadyMuted,
                        alreadyMuted ? undefined : 15,
                      );
                    }}
                    className="rounded bg-ui-amber-bg px-1.5 py-0.5 text-[9px] text-ui-amber"
                  >
                    {accessSnapshot?.serverMuted[rep.targetOwnerId] ? 'Unmute' : 'Mute 15m'}
                  </button>
                )}
                {rep.targetOwnerId && canKick && (
                  <button
                    type="button"
                    onClick={() => void socketClient.kickMember(rep.targetOwnerId!, rep.category)}
                    className="rounded bg-ui-danger/20 px-1.5 py-0.5 text-[9px] text-ui-danger-soft"
                  >
                    Kick
                  </button>
                )}
                {rep.targetOwnerId && canBan && (
                  <button
                    type="button"
                    onClick={() => void socketClient.banMember(rep.targetOwnerId!, rep.category)}
                    className="rounded bg-ui-danger px-1.5 py-0.5 text-[9px] text-white"
                  >
                    Ban
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void socketClient.resolveReport(rep.reportId, 'resolved', modNote)}
                  className="rounded bg-zone-highlight px-1.5 py-0.5 text-[9px] font-bold text-ui-panel"
                >
                  Resolve
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </aside>
  );
}
