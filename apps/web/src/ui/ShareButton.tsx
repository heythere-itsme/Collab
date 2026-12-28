/**
 * @fileoverview Single prominent accented HUD Share button opening `ShareModal`
 * with crisp inline SVG share icon and chunky-slate pressed bevel.
 * @module @collab/web/ui/ShareButton
 * @see F1.4 — Unified Share button & deep-link invites
 * @see D2.5 — Cohesive chunky-slate HUD styling
 */

import { useState, type ReactElement } from 'react';
import { useRoomStore } from '../store/useRoomStore';
import { ShareModal } from './ShareModal';

export function ShareButton(): ReactElement {
  const [open, setOpen] = useState(false);
  const isScreenSharing = useRoomStore((s) => s.isScreenSharing);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Open share and invite menu"
        className={`pixel-btn flex items-center gap-1.5 rounded-lg px-2.5 py-1 font-bold focus-visible:ring-2 focus-visible:ring-avatar-local focus-visible:outline-none ${
          isScreenSharing
            ? 'border-zone-highlight bg-zone-highlight text-ui-panel'
            : 'border-avatar-local bg-avatar-local text-ui-panel'
        }`}
      >
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path
            d="M12 5.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM4 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm8 4.5a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM5.7 8.9l4.6 2.7m0-7.2L5.7 7.1"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
        <span>{isScreenSharing ? 'Share (Live)' : 'Share'}</span>
      </button>
      {open && <ShareModal onClose={() => setOpen(false)} />}
    </>
  );
}
