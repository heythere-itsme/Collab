/**
 * @fileoverview Personal Blocked / Muted Users list allowing the initiator to
 * lift their own mutual block anytime while never allowing the blocked party to
 * lift someone else's block.
 * @module @collab/web/ui/BlockedUsersPanel
 * @see R1.5 — Universal personal mutual mute/block
 */

import type { ReactElement } from 'react';
import { socketClient } from '../network/SocketClient';
import { useRoomStore } from '../store/useRoomStore';

export function BlockedUsersPanel(): ReactElement | null {
  const blockedByMe = useRoomStore((s) => s.blockedByMe);
  const remotePeers = useRoomStore((s) => s.remotePeers);

  if (blockedByMe.length === 0) return null;

  return (
    <aside
      aria-label="Blocked users"
      data-ui-overlay="true"
      className="pixel-panel fixed bottom-16 right-3 z-20 w-56 space-y-1.5 rounded-xl p-2.5 text-[11px] text-ui-text"
    >
      <p className="font-pixel text-[9px] font-bold text-ui-amber uppercase">
        Muted by You ({blockedByMe.length})
      </p>
      {blockedByMe.map((id) => (
        <div key={id} className="flex items-center justify-between gap-2 rounded bg-ui-panel px-2 py-1">
          <span className="truncate">{remotePeers[id]?.displayName ?? id}</span>
          <button
            type="button"
            onClick={() => void socketClient.unblockUser(id)}
            className="rounded border border-ui-border px-1.5 py-0.5 text-[10px] text-avatar-local"
          >
            Unblock
          </button>
        </div>
      ))}
    </aside>
  );
}
