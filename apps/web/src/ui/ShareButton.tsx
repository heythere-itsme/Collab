/**
 * @fileoverview Single prominent HUD Share button opening `ShareModal`.
 * Consolidates map link, location link, signed private invites, and screen
 * sharing under one clean entry point.
 * @module @collab/web/ui/ShareButton
 * @see F1.4 — Unified Share button & deep-link invites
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
        className={`rounded-lg border px-2.5 py-1 font-semibold transition focus-visible:ring-2 focus-visible:ring-avatar-local focus-visible:outline-none ${
          isScreenSharing
            ? 'border-zone-highlight bg-zone-highlight text-canvas-bg'
            : 'border-avatar-local/70 bg-avatar-local/15 text-avatar-local hover:bg-avatar-local/25'
        }`}
      >
        {isScreenSharing ? 'Share (Live)' : 'Share'}
      </button>
      {open && <ShareModal onClose={() => setOpen(false)} />}
    </>
  );
}
