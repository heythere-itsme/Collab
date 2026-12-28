/**
 * @fileoverview Private-room ACL controls panel rendered near invite-only
 * vaults (`private-vault-a`, `private-vault-b`). Supports Claim & Lock,
 * invite online peer search, Approve/Deny Knock requests, Kick/Revoke,
 * Transfer Ownership, Unlock, and outsider Knock button without revealing
 * locked room contents.
 * @module @collab/web/ui/PrivateRoomControls
 * @see F1.2 — Invite-only private rooms with strict access & acoustic isolation
 */

import { useState, type ReactElement } from 'react';
import { socketClient } from '../network/SocketClient';
import { useRoomStore } from '../store/useRoomStore';

export function PrivateRoomControls(): ReactElement | null {
  const floorplan = useRoomStore((s) => s.floorplan);
  const localPosition = useRoomStore((s) => s.localPosition);
  const localZoneName = useRoomStore((s) => s.localZoneName);
  const identity = useRoomStore((s) => s.identity);
  const privateRooms = useRoomStore((s) => s.privateRooms);
  const privateRoomNotice = useRoomStore((s) => s.privateRoomNotice);
  const remotePeers = useRoomStore((s) => s.remotePeers);
  const setPrivateRoomNotice = useRoomStore((s) => s.setPrivateRoomNotice);
  const isDemoMode = useRoomStore((s) => s.isDemoMode);

  const [inviteQuery, setInviteQuery] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);

  if (!floorplan || isDemoMode) {
    return null;
  }

  const privateZones = floorplan.privateZones.filter((z) => z.kind === 'private_invite');
  // Show controls when inside a private room OR within 220px of its doorway.
  const activeZone =
    privateZones.find((z) => z.zoneId === localZoneName) ??
    privateZones.find((z) => {
      if (!z.doorCollider) return false;
      const dx = z.doorCollider.x + z.doorCollider.width / 2 - localPosition.x;
      const dy = z.doorCollider.y + z.doorCollider.height / 2 - localPosition.y;
      return Math.hypot(dx, dy) <= 220;
    }) ??
    null;

  if (!activeZone && !privateRoomNotice) {
    return null;
  }

  const acl = activeZone ? privateRooms[activeZone.zoneId] : undefined;
  const isInside = activeZone !== null && localZoneName === activeZone.zoneId;
  const isLocked = Boolean(acl?.isLocked);
  const isOwner = acl?.ownerId === identity;
  const isInvited = isOwner || Boolean(acl?.invitedUserIds.includes(identity));

  const peerCandidates = Object.values(remotePeers).filter((p) => {
    const q = inviteQuery.trim().toLowerCase();
    if (!q) return true;
    return p.displayName.toLowerCase().includes(q) || p.userId.toLowerCase().includes(q);
  });

  const handleAction = async (
    action: () => Promise<{ ok: boolean; error?: string | undefined }>,
    successMsg?: string,
  ): Promise<void> => {
    const res = await action();
    if (!res.ok) {
      setFeedback(res.error ?? 'Action failed.');
    } else if (successMsg) {
      setFeedback(successMsg);
    } else {
      setFeedback(null);
    }
  };

  return (
    <div
      data-ui-overlay="true"
      className="fixed top-16 left-1/2 z-20 flex w-80 -translate-x-1/2 flex-col gap-2"
    >
      {privateRoomNotice && (
        <div
          role="status"
          aria-live="polite"
          className="flex items-center justify-between gap-2 rounded-xl border border-avatar-remote/70 bg-canvas-bg/95 px-3 py-2 text-xs text-slate-100 shadow-xl backdrop-blur-md"
        >
          <span>{privateRoomNotice}</span>
          <button
            type="button"
            onClick={() => setPrivateRoomNotice(null)}
            className="text-[11px] text-slate-400 hover:text-white"
          >
            Dismiss
          </button>
        </div>
      )}

      {activeZone && (
        <section
          aria-label={`${activeZone.label} access controls`}
          className="space-y-2.5 rounded-xl border border-avatar-remote/60 bg-canvas-bg/90 p-3 text-xs text-slate-100 shadow-2xl backdrop-blur-md"
        >
          <header className="flex items-center justify-between gap-2">
            <span className="font-semibold text-avatar-remote">{activeZone.label}</span>
            <span className="rounded bg-wall-fill/70 px-2 py-0.5 text-[10px] font-semibold">
              {isLocked ? `Locked • ${acl?.occupantCount ?? 0} inside` : 'Unlocked'}
            </span>
          </header>

          {!isLocked && isInside && (
            <button
              type="button"
              onClick={() =>
                void handleAction(
                  () => socketClient.claimPrivateRoom(activeZone.zoneId),
                  'Room claimed and locked.',
                )
              }
              className="w-full rounded-lg bg-avatar-remote px-3 py-1.5 font-semibold text-canvas-bg hover:brightness-110 focus-visible:ring-2 focus-visible:ring-avatar-local focus-visible:outline-none"
            >
              Claim & Lock Room
            </button>
          )}

          {isLocked && !isInvited && (
            <button
              type="button"
              onClick={() =>
                void handleAction(
                  () => socketClient.knockPrivateRoom(activeZone.zoneId),
                  'Knock sent to room owner.',
                )
              }
              className="w-full rounded-lg border border-avatar-remote px-3 py-1.5 font-semibold text-avatar-remote hover:bg-avatar-remote/20 focus-visible:ring-2 focus-visible:ring-avatar-local focus-visible:outline-none"
            >
              Knock to Request Entry
            </button>
          )}

          {isOwner && acl && (
            <div className="space-y-2 border-t border-wall-fill/70 pt-2">
              <div className="space-y-1">
                <input
                  type="text"
                  value={inviteQuery}
                  onChange={(e) => setInviteQuery(e.target.value)}
                  placeholder="Search peer to invite..."
                  aria-label="Search peer to invite"
                  className="w-full rounded border border-wall-fill bg-slate-950 px-2 py-1 text-[11px] text-slate-100 focus:border-avatar-remote focus:outline-none"
                />
                {peerCandidates.length > 0 && (
                  <div className="max-h-24 space-y-1 overflow-y-auto">
                    {peerCandidates.map((peer) => {
                      const invited = acl.invitedUserIds.includes(peer.userId);
                      return (
                        <div
                          key={peer.userId}
                          className="flex items-center justify-between gap-1 rounded bg-slate-900/70 px-2 py-1 text-[11px]"
                        >
                          <span className="truncate">{peer.displayName}</span>
                          {invited ? (
                            <div className="flex gap-1">
                              <button
                                type="button"
                                onClick={() =>
                                  void handleAction(() =>
                                    socketClient.transferPrivateRoomOwnership(
                                      activeZone.zoneId,
                                      peer.userId,
                                    ),
                                  )
                                }
                                className="rounded bg-wall-fill px-1.5 py-0.5 text-[10px] hover:bg-slate-600"
                              >
                                Make Owner
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  void handleAction(() =>
                                    socketClient.kickFromPrivateRoom(
                                      activeZone.zoneId,
                                      peer.userId,
                                    ),
                                  )
                                }
                                className="rounded bg-red-900/70 px-1.5 py-0.5 text-[10px] text-red-200 hover:bg-red-800"
                              >
                                Kick
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                void handleAction(() =>
                                  socketClient.inviteToPrivateRoom(activeZone.zoneId, peer.userId),
                                )
                              }
                              className="rounded bg-avatar-remote/20 px-2 py-0.5 text-[10px] font-semibold text-avatar-remote hover:bg-avatar-remote/30"
                            >
                              Invite
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {acl.pendingKnocks.length > 0 && (
                <div className="space-y-1">
                  <p className="text-[10px] font-semibold text-amber-300 uppercase">
                    Pending Knocks ({acl.pendingKnocks.length})
                  </p>
                  {acl.pendingKnocks.map((knock) => (
                    <div
                      key={knock.requesterId}
                      className="flex items-center justify-between rounded bg-amber-950/40 px-2 py-1 text-[11px]"
                    >
                      <span className="truncate">{knock.requesterName}</span>
                      <div className="flex gap-1">
                        <button
                          type="button"
                          onClick={() =>
                            void handleAction(() =>
                              socketClient.respondToKnock(
                                activeZone.zoneId,
                                knock.requesterId,
                                true,
                              ),
                            )
                          }
                          className="rounded bg-zone-highlight px-1.5 py-0.5 text-[10px] font-semibold text-canvas-bg"
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void handleAction(() =>
                              socketClient.respondToKnock(
                                activeZone.zoneId,
                                knock.requesterId,
                                false,
                              ),
                            )
                          }
                          className="rounded bg-wall-fill px-1.5 py-0.5 text-[10px]"
                        >
                          Deny
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <button
                type="button"
                onClick={() =>
                  void handleAction(
                    () => socketClient.unlockPrivateRoom(activeZone.zoneId),
                    'Room unlocked.',
                  )
                }
                className="w-full rounded-lg border border-wall-fill px-3 py-1 text-[11px] font-medium text-slate-200 hover:bg-wall-fill/50"
              >
                Unlock Room
              </button>
            </div>
          )}

          {feedback && <p className="text-[11px] text-amber-200">{feedback}</p>}
        </section>
      )}
    </div>
  );
}
