/**
 * @fileoverview Universal Report Modal accessible to every member without
 * needing a role. Targets `user`, `chat_message`, or `poster`, records optional
 * description, and includes the optional `"Also mute/block this user"` chain
 * into R1.5 mutual blocking.
 * @module @collab/web/ui/ReportModal
 * @see R1.6 — Universal reporting system & moderation queue
 */

import type { ReportCategory } from '@collab/shared';
import { useState, type FormEvent, type ReactElement } from 'react';
import { socketClient } from '../network/SocketClient';
import { useRoomStore } from '../store/useRoomStore';
import { FocusTrapModal } from './FocusTrapModal';

const REPORT_CATEGORIES: readonly ReportCategory[] = [
  'harassment',
  'spam',
  'inappropriate_content',
  'audio_disruption',
  'impersonation',
  'other',
];

export function ReportModal(): ReactElement | null {
  const target = useRoomStore((s) => s.reportModalTarget);
  const localZoneName = useRoomStore((s) => s.localZoneName);
  const setTarget = useRoomStore((s) => s.setReportModalTarget);

  const [category, setCategory] = useState<ReportCategory>('harassment');
  const [description, setDescription] = useState('');
  const [alsoBlockUser, setAlsoBlockUser] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  if (!target) return null;

  const handleSubmit = async (e: FormEvent<HTMLFormElement>): Promise<void> => {
    e.preventDefault();
    const res = await socketClient.submitReport({
      targetType: target.targetType,
      targetId: target.targetId,
      category,
      ...(description.trim() ? { description: description.trim() } : {}),
      zoneId: localZoneName,
      alsoBlockUser,
    });
    if (!res.ok) {
      setStatus(res.error ?? 'Failed to submit report.');
      return;
    }
    setStatus('Report submitted confidentially to moderators.');
    setTimeout(() => setTarget(null), 900);
  };

  return (
    <FocusTrapModal
      ariaLabel="Submit report"
      onClose={() => setTarget(null)}
      className="fixed inset-0 z-50 flex items-center justify-center bg-ui-panel/80 p-4 backdrop-blur-xs"
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="pixel-panel w-full max-w-md space-y-3 rounded-xl p-4 text-xs text-ui-text"
      >
        <header className="flex items-center justify-between border-b-2 border-ui-border pb-2">
          <div>
            <p className="font-pixel text-[9px] text-ui-amber uppercase">
              Report {target.targetType.replace('_', ' ')}
            </p>
            <h2 className="font-bold">{target.label}</h2>
          </div>
          <button type="button" onClick={() => setTarget(null)} className="text-ui-text-muted">
            Close
          </button>
        </header>

        <select
          value={category}
          onChange={(e) => setCategory(e.target.value as ReportCategory)}
          aria-label="Report category"
          className="w-full rounded border-2 border-ui-border bg-ui-panel px-2.5 py-1.5"
        >
          {REPORT_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {c.replace(/_/g, ' ')}
            </option>
          ))}
        </select>

        <textarea
          rows={3}
          maxLength={500}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Optional details (max 500 chars)..."
          aria-label="Report description"
          className="w-full rounded border-2 border-ui-border bg-ui-panel px-2.5 py-1.5"
        />

        <label className="flex items-center gap-2 text-[11px] text-ui-text-muted">
          <input
            type="checkbox"
            checked={alsoBlockUser}
            onChange={(e) => setAlsoBlockUser(e.target.checked)}
          />
          Also mute/block this user so we can&apos;t communicate
        </label>

        {status && <p role="status" className="text-[11px] text-zone-highlight">{status}</p>}

        <button
          type="submit"
          className="pixel-btn w-full rounded-lg border-ui-amber bg-ui-amber py-2 font-bold text-ui-panel"
        >
          Submit Confidential Report
        </button>
      </form>
    </FocusTrapModal>
  );
}
