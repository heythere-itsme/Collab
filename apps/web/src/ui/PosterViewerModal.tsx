/**
 * @fileoverview Billboard poster viewer modal with carousel tabs, XSS-safe
 * plain-text React rendering (never `dangerouslySetInnerHTML`), validated raster
 * image preview, Report Poster action (for everyone), and Edit/Delete controls
 * gated to `manage_posters` (own) / `remove_any_poster` (any).
 * @module @collab/web/ui/PosterViewerModal
 * @see R1.3 — Designated wall posters & information billboards
 * @see R1.6 — Report Poster integration
 */

import type { BillboardSlot, PosterItem } from '@collab/shared';
import { useState, type ReactElement } from 'react';
import { socketClient } from '../network/SocketClient';
import { useHasPermission } from '../store/usePermissions';
import { useRoomStore } from '../store/useRoomStore';
import { FocusTrapModal } from './FocusTrapModal';
import { PosterEditorModal } from './PosterEditorModal';

export function PosterViewerModal({
  slot,
  onClose,
}: {
  readonly slot: BillboardSlot;
  readonly onClose: () => void;
}): ReactElement {
  const posters = useRoomStore((s) => s.posters);
  const identity = useRoomStore((s) => s.identity);
  const setReportModalTarget = useRoomStore((s) => s.setReportModalTarget);
  const canManage = useHasPermission('manage_posters');
  const canRemoveAny = useHasPermission('remove_any_poster');

  const slotPosters = posters.filter((p) => p.slotId === slot.slotId);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [editing, setEditing] = useState<PosterItem | 'new' | null>(null);

  const safeIdx = Math.min(selectedIdx, Math.max(0, slotPosters.length - 1));
  const active = slotPosters[safeIdx] ?? null;

  if (editing) {
    return (
      <PosterEditorModal
        slot={slot}
        existing={editing === 'new' ? undefined : editing}
        onClose={() => setEditing(null)}
      />
    );
  }

  return (
    <FocusTrapModal
      ariaLabel={slot.label}
      onClose={onClose}
      className="fixed inset-0 z-40 flex items-center justify-center bg-ui-panel/75 p-4 backdrop-blur-xs"
    >
      <div className="pixel-panel flex max-h-[86vh] w-full max-w-lg flex-col gap-3 rounded-xl p-4 text-xs text-ui-text">
        <header className="flex items-center justify-between border-b-2 border-ui-border pb-2">
          <div>
            <p className="font-pixel text-[10px] text-avatar-local uppercase">{slot.surface}</p>
            <h2 className="text-sm font-bold">{slot.label}</h2>
          </div>
          <div className="flex items-center gap-1.5">
            {canManage && (
              <button
                type="button"
                onClick={() => setEditing('new')}
                className="pixel-btn rounded bg-zone-highlight px-2.5 py-1 text-[11px] font-bold text-ui-panel"
              >
                + Post
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="pixel-btn rounded bg-ui-surface-alt px-2 py-1 text-[11px]"
            >
              Close
            </button>
          </div>
        </header>

        {slotPosters.length > 1 && (
          <div className="flex flex-wrap gap-1">
            {slotPosters.map((p, idx) => (
              <button
                key={p.posterId}
                type="button"
                onClick={() => setSelectedIdx(idx)}
                className={`rounded border px-2 py-0.5 text-[10px] font-semibold ${
                  idx === safeIdx
                    ? 'border-avatar-local bg-avatar-local/20 text-avatar-local'
                    : 'border-ui-border bg-ui-panel text-ui-text-muted'
                }`}
              >
                {p.isPinned ? '📌 ' : ''}
                {idx + 1}. {p.title.slice(0, 18)}
              </button>
            ))}
          </div>
        )}

        <div className="flex-1 overflow-y-auto rounded-lg border border-ui-border bg-ui-panel p-3">
          {!active ? (
            <p className="text-ui-text-muted">
              No posters on this board yet.{canManage ? ' Click "+ Post" to add one.' : ''}
            </p>
          ) : (
            <article className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-pixel rounded bg-avatar-local/15 px-1.5 py-0.5 text-[9px] text-avatar-local uppercase">
                  {active.category}
                </span>
                <span className="text-[10px] text-ui-text-muted">
                  by {active.authorName} · {new Date(active.updatedAt).toLocaleString()}
                </span>
              </div>
              <h3 className="text-base font-bold text-ui-text">{active.title}</h3>
              {active.imageUrl && (
                <img
                  src={active.imageUrl}
                  alt={active.title}
                  className="max-h-56 w-full rounded border border-ui-border object-contain"
                />
              )}
              <p className="whitespace-pre-wrap leading-relaxed text-ui-text-muted">{active.body}</p>
            </article>
          )}
        </div>

        {active && (
          <footer className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() =>
                setReportModalTarget({
                  targetType: 'poster',
                  targetId: active.posterId,
                  label: active.title,
                })
              }
              className="rounded border border-ui-amber/60 px-2.5 py-1 text-[11px] text-ui-amber"
            >
              Report Poster
            </button>
            <div className="flex gap-1.5">
              {((active.authorId === identity && canManage) || canRemoveAny) && (
                <>
                  <button
                    type="button"
                    onClick={() => setEditing(active)}
                    className="pixel-btn rounded bg-ui-surface-alt px-2.5 py-1 text-[11px]"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => void socketClient.deletePoster(active.posterId)}
                    className="rounded border border-ui-danger px-2.5 py-1 text-[11px] text-ui-danger-soft"
                  >
                    Delete
                  </button>
                </>
              )}
            </div>
          </footer>
        )}
      </div>
    </FocusTrapModal>
  );
}
