/**
 * @fileoverview Private-pod access controls rendered for compact passcode-gated
 * pods (`private-pod-1`..`private-pod-4`, P1.1/P1.2) PLUS dynamic temporary
 * invite-only rooms (`R1.2`). Features the compact non-blocking in-room
 * *"Set Access Code to Lock Pod"* banner (custom code, random 4-digit PIN
 * generator, copy code), owner rotation/settings (`showNamesToOutsiders`,
 * `allowBypassForOwnerOrInvite`, `Code Only`), pending knock approvals, and
 * outsider `Enter Access Code` trigger.
 * @module @collab/web/ui/PrivateRoomControls
 * @see F1.2 — Invite-only private rooms with strict access & acoustic isolation
 * @see P1.2 — Approach-triggered passcode gate dialog & occupied access lock
 * @see R1.2 — Ability 1: Create isolated private chat & audio rooms
 */

import { useState, type FormEvent, type ReactElement } from 'react';
import { socketClient } from '../network/SocketClient';
import { useHasPermission } from '../store/usePermissions';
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
  const dynamicRooms = useRoomStore((s) => s.dynamicPrivateRooms);
  const activeDynamicRoomId = useRoomStore((s) => s.activeDynamicRoomId);
  const setActiveDynamicRoomId = useRoomStore((s) => s.setActiveDynamicRoomId);
  const dynamicChatMessages = useRoomStore((s) => s.dynamicChatMessages);
  const canCreateDynamic = useHasPermission('create_private_room');

  const setActivePasscodeZoneId = useRoomStore((s) => s.setActivePasscodeZoneId);
  const [inviteQuery, setInviteQuery] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);
  const [passcodeDraft, setPasscodeDraft] = useState('');
  const [activePodCodeCopy, setActivePodCodeCopy] = useState<Record<string, string>>({});
  const [keepOccupantsOnRotate, setKeepOccupantsOnRotate] = useState(true);
  const [dynPanelOpen, setDynPanelOpen] = useState(false);
  const [dynTitle, setDynTitle] = useState('');
  const [dynMode, setDynMode] = useState<'audio_chat' | 'chat_only'>('audio_chat');
  const [dynInviteOnly, setDynInviteOnly] = useState(true);
  const [dynPasscode, setDynPasscode] = useState('');
  const [dynCapacity, setDynCapacity] = useState(8);
  const [joinPasscode, setJoinPasscode] = useState<Record<string, string>>({});
  const [dynChatInput, setDynChatInput] = useState('');

  if (!floorplan) {
    return null;
  }

  const generatePin4 = (): string => {
    const arr = new Uint32Array(1);
    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      crypto.getRandomValues(arr);
      return String(1000 + (arr[0]! % 9000));
    }
    return String(1000 + Math.floor(Math.random() * 9000));
  };

  const handleCopyCode = async (codeToCopy: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(codeToCopy);
      setFeedback(`Copied code ${codeToCopy} to clipboard.`);
    } catch {
      setFeedback(`Share code: ${codeToCopy}`);
    }
  };

  const privateZones = floorplan.privateZones.filter((z) => z.kind === 'private_invite');
  // Show controls when inside a private pod OR within 160px of its doorway.
  const activeZone =
    privateZones.find((z) => z.zoneId === localZoneName) ??
    privateZones.find((z) => {
      if (!z.doorCollider) return false;
      const dx = z.doorCollider.x + z.doorCollider.width / 2 - localPosition.x;
      const dy = z.doorCollider.y + z.doorCollider.height / 2 - localPosition.y;
      return Math.hypot(dx, dy) <= 160;
    }) ??
    null;

  const showDynamicTrigger = !isDemoMode && (canCreateDynamic || dynamicRooms.length > 0 || activeDynamicRoomId !== null);
  if (!activeZone && !privateRoomNotice && !showDynamicTrigger) {
    return null;
  }

  const activeDynRoom = dynamicRooms.find((r) => r.privateRoomId === activeDynamicRoomId) ?? null;
  const activeDynMsgs = activeDynamicRoomId ? (dynamicChatMessages[activeDynamicRoomId] ?? []) : [];

  const handleCreateDynamic = async (ev: FormEvent): Promise<void> => {
    ev.preventDefault();
    const title = dynTitle.trim();
    if (!title) return;
    const res = await socketClient.createDynamicPrivateRoom({
      title,
      mode: dynMode,
      inviteOnly: dynInviteOnly,
      ...(dynPasscode.trim() ? { passcode: dynPasscode.trim() } : {}),
      capacity: dynCapacity,
    });
    if (!res.ok || !res.privateRoomId) {
      setFeedback(res.error ?? 'Could not create private room.');
      return;
    }
    setDynTitle('');
    setDynPasscode('');
    setActiveDynamicRoomId(res.privateRoomId);
    void socketClient.fetchDynamicPrivateChatHistory(res.privateRoomId);
    setFeedback('Private room created.');
  };

  const handleSendDynChat = async (ev: FormEvent): Promise<void> => {
    ev.preventDefault();
    if (!activeDynamicRoomId || !dynChatInput.trim()) return;
    const res = await socketClient.sendDynamicPrivateChat(activeDynamicRoomId, dynChatInput.trim());
    if (!res.ok) {
      setFeedback(res.error ?? 'Message blocked.');
    } else {
      setDynChatInput('');
    }
  };

  const acl = activeZone ? privateRooms[activeZone.zoneId] : undefined;
  const isInside = activeZone !== null && localZoneName === activeZone.zoneId;
  const isLocked = Boolean(acl?.isLocked);
  const isOwner = acl?.ownerId === identity;
  const canEnter = acl?.canEnter ?? (!isLocked || isOwner || Boolean(acl?.invitedUserIds.includes(identity)));
  const activeSavedCode = activeZone ? activePodCodeCopy[activeZone.zoneId] : undefined;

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
          className="pixel-panel flex items-center justify-between gap-2 rounded-xl border-avatar-remote px-3 py-2 text-xs text-ui-text"
        >
          <span>{privateRoomNotice}</span>
          <button
            type="button"
            onClick={() => setPrivateRoomNotice(null)}
            className="text-[11px] text-ui-text-muted hover:text-ui-text"
          >
            Dismiss
          </button>
        </div>
      )}

      {activeZone && (
        <section
          aria-label={`${activeZone.label} access controls`}
          className="pixel-panel space-y-2.5 rounded-xl border-avatar-remote p-3 text-xs text-ui-text"
        >
          <header className="flex items-center justify-between gap-2">
            <span className="font-bold text-avatar-remote">{activeZone.label}</span>
            <span className="font-pixel rounded border border-ui-border bg-ui-panel px-2 py-0.5 text-[10px] font-bold">
              {isLocked ? `Locked • ${acl?.occupantCount ?? 0} inside` : 'Unlocked'}
            </span>
          </header>

          {(!isLocked || !acl?.hasPasscode) && isInside && !isDemoMode && (
            <div className="space-y-2">
              <p className="text-[11px] font-semibold text-ui-text">
                {isLocked ? 'Door Closed — Set Access Code' : 'Set Access Code to Lock Pod'}
              </p>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={passcodeDraft}
                  onChange={(e) => setPasscodeDraft(e.target.value)}
                  maxLength={8}
                  placeholder="4–8 chars / PIN"
                  aria-label="Pod access code"
                  className="font-pixel flex-1 rounded border-2 border-ui-border bg-ui-panel px-2 py-1 text-[11px] text-ui-text tabular-nums focus:border-avatar-remote focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setPasscodeDraft(generatePin4())}
                  className="pixel-btn shrink-0 rounded bg-ui-surface-alt px-2 py-1 text-[10px] font-semibold text-ui-text"
                >
                  Random PIN
                </button>
              </div>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  disabled={!/^[A-Za-z0-9]{4,8}$/.test(passcodeDraft.trim())}
                  onClick={() =>
                    void handleAction(async () => {
                      const code = passcodeDraft.trim();
                      const res = await socketClient.setPodPasscode(activeZone.zoneId, code, true);
                      if (res.ok) {
                        setActivePodCodeCopy((prev) => ({
                          ...prev,
                          [activeZone.zoneId]: res.generatedPasscode ?? code,
                        }));
                        setPasscodeDraft('');
                      }
                      return res;
                    }, 'Pod locked with access code.')
                  }
                  className="pixel-btn flex-1 rounded-lg border-avatar-remote bg-avatar-remote px-3 py-1.5 font-semibold text-canvas-bg disabled:opacity-50"
                >
                  Lock Pod
                </button>
                {passcodeDraft.trim().length > 0 && (
                  <button
                    type="button"
                    onClick={() => void handleCopyCode(passcodeDraft.trim())}
                    className="pixel-btn rounded-lg bg-ui-control-idle px-2.5 py-1.5 text-[10px] font-semibold text-ui-text"
                  >
                    Copy
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() =>
                  void handleAction(
                    () => socketClient.claimPrivateRoom(activeZone.zoneId),
                    'Pod claimed as invite-only.',
                  )
                }
                className="w-full text-[10px] text-ui-text-muted hover:text-ui-text hover:underline"
              >
                Or lock as Invite-Only
              </button>
            </div>
          )}

          {isLocked && !canEnter && (
            <div className="space-y-1.5">
              <button
                type="button"
                onClick={() => setActivePasscodeZoneId(activeZone.zoneId)}
                className="pixel-btn w-full rounded-lg border-zone-highlight bg-zone-highlight px-3 py-1.5 font-semibold text-canvas-bg"
              >
                Enter Access Code
              </button>
              {acl?.allowKnocks !== false && !isDemoMode && (
                <button
                  type="button"
                  onClick={() =>
                    void handleAction(
                      () => socketClient.knockPrivateRoom(activeZone.zoneId),
                      'Knock sent to pod owner.',
                    )
                  }
                  className="w-full rounded-lg border border-avatar-remote px-3 py-1.5 font-semibold text-avatar-remote hover:bg-avatar-remote/20 focus-visible:ring-2 focus-visible:ring-avatar-local focus-visible:outline-none"
                >
                  Knock to Request Entry
                </button>
              )}
            </div>
          )}

          {isOwner && acl && (
            <div className="space-y-2 border-t border-wall-fill/70 pt-2">
              {activeSavedCode && (
                <div className="flex items-center justify-between rounded border border-ui-border bg-ui-panel px-2 py-1 text-[10px]">
                  <span className="font-pixel text-ui-text-muted tabular-nums">
                    Code: <strong className="text-ui-text">{activeSavedCode}</strong>
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopyCode(activeSavedCode)}
                    className="font-semibold text-avatar-local hover:underline"
                  >
                    Copy Code
                  </button>
                </div>
              )}

              <div className="space-y-1">
                <div className="flex gap-1">
                  <input
                    type="text"
                    value={passcodeDraft}
                    onChange={(e) => setPasscodeDraft(e.target.value)}
                    maxLength={8}
                    placeholder="Rotate code..."
                    aria-label="New pod access code"
                    className="font-pixel flex-1 rounded border border-ui-border bg-ui-panel px-2 py-1 text-[10px] text-ui-text tabular-nums"
                  />
                  <button
                    type="button"
                    onClick={() => setPasscodeDraft(generatePin4())}
                    className="rounded bg-ui-surface-alt px-1.5 py-1 text-[10px]"
                  >
                    PIN
                  </button>
                  <button
                    type="button"
                    disabled={!/^[A-Za-z0-9]{4,8}$/.test(passcodeDraft.trim())}
                    onClick={() =>
                      void handleAction(async () => {
                        const code = passcodeDraft.trim();
                        const res = await socketClient.setPodPasscode(
                          activeZone.zoneId,
                          code,
                          keepOccupantsOnRotate,
                        );
                        if (res.ok) {
                          setActivePodCodeCopy((prev) => ({
                            ...prev,
                            [activeZone.zoneId]: res.generatedPasscode ?? code,
                          }));
                          setPasscodeDraft('');
                        }
                        return res;
                      }, 'Access code rotated.')
                    }
                    className="rounded bg-avatar-remote px-2 py-1 text-[10px] font-semibold text-canvas-bg disabled:opacity-50"
                  >
                    Rotate
                  </button>
                </div>
                <div className="flex flex-col gap-1 pt-1 text-[10px] text-ui-text-muted">
                  <label className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={Boolean(acl.allowWalkIns)}
                      onChange={(e) =>
                        void handleAction(() =>
                          socketClient.updatePodSettings({
                            zoneId: activeZone.zoneId,
                            allowWalkIns: e.target.checked,
                          }),
                        )
                      }
                    />
                    Allow walk-ins (keep door open while occupied)
                  </label>
                  <label className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={keepOccupantsOnRotate}
                      onChange={(e) => setKeepOccupantsOnRotate(e.target.checked)}
                    />
                    Keep current occupants inside on rotate
                  </label>
                  <label className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={acl.showNamesToOutsiders}
                      onChange={(e) =>
                        void handleAction(() =>
                          socketClient.updatePodSettings({
                            zoneId: activeZone.zoneId,
                            showNamesToOutsiders: e.target.checked,
                          }),
                        )
                      }
                    />
                    Show names to outsiders
                  </label>
                  <label className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={acl.allowBypassForOwnerOrInvite}
                      onChange={(e) =>
                        void handleAction(() =>
                          socketClient.updatePodSettings({
                            zoneId: activeZone.zoneId,
                            allowBypassForOwnerOrInvite: e.target.checked,
                          }),
                        )
                      }
                    />
                    Allow Creator/Invite bypass
                  </label>
                  <label className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={!acl.allowKnocks}
                      onChange={(e) =>
                        void handleAction(() =>
                          socketClient.updatePodSettings({
                            zoneId: activeZone.zoneId,
                            allowKnocks: !e.target.checked,
                          }),
                        )
                      }
                    />
                    Code Only (hide knock option)
                  </label>
                </div>
              </div>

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
                  void handleAction(async () => {
                    const res = await socketClient.removePodPasscode(activeZone.zoneId, false);
                    if (res.ok) {
                      setActivePodCodeCopy((prev) => {
                        const next = { ...prev };
                        delete next[activeZone.zoneId];
                        return next;
                      });
                    }
                    return res;
                  }, 'Pod unlocked.')
                }
                className="w-full rounded-lg border border-wall-fill px-3 py-1 text-[11px] font-medium text-slate-200 hover:bg-wall-fill/50"
              >
                Unlock Pod
              </button>
            </div>
          )}

          {feedback && <p className="text-[11px] text-amber-200">{feedback}</p>}
        </section>
      )}

      {showDynamicTrigger && (
        <div className="flex flex-col items-center gap-2">
          <button
            type="button"
            onClick={() => setDynPanelOpen((open) => !open)}
            className="pixel-btn rounded-lg border-avatar-remote bg-ui-panel/95 px-3 py-1 text-[11px] font-semibold text-avatar-remote focus-visible:ring-2 focus-visible:ring-avatar-local focus-visible:outline-none"
          >
            {activeDynRoom
              ? `Private: ${activeDynRoom.title}`
              : dynPanelOpen
                ? 'Hide Private Rooms'
                : canCreateDynamic
                  ? `Private Rooms (${dynamicRooms.length})`
                  : `Private Rooms (${dynamicRooms.length})`}
          </button>

          {dynPanelOpen && (
            <section
              aria-label="Dynamic private rooms"
              className="pixel-panel w-80 space-y-2.5 rounded-xl border-avatar-remote p-3 text-xs text-ui-text"
            >
              <header className="flex items-center justify-between">
                <span className="font-bold text-avatar-remote">Dynamic Private Rooms</span>
                <span className="font-pixel text-[10px] text-ui-text-muted">
                  {dynamicRooms.length} active
                </span>
              </header>

              {canCreateDynamic && !activeDynRoom && (
                <form onSubmit={(e) => void handleCreateDynamic(e)} className="space-y-1.5 border-b border-ui-border pb-2">
                  <input
                    type="text"
                    value={dynTitle}
                    onChange={(e) => setDynTitle(e.target.value)}
                    placeholder="New private room title..."
                    aria-label="Dynamic private room title"
                    maxLength={48}
                    className="w-full rounded border border-ui-border bg-ui-panel px-2 py-1 text-[11px] text-ui-text focus:border-avatar-remote focus:outline-none"
                  />
                  <div className="flex items-center gap-1.5 text-[10px]">
                    <select
                      aria-label="Private room mode"
                      value={dynMode}
                      onChange={(e) =>
                        setDynMode(e.target.value === 'chat_only' ? 'chat_only' : 'audio_chat')
                      }
                      className="rounded border border-ui-border bg-ui-panel px-1.5 py-0.5 text-ui-text"
                    >
                      <option value="audio_chat">Audio + Chat</option>
                      <option value="chat_only">Chat Only</option>
                    </select>
                    <label className="flex items-center gap-1">
                      <input
                        type="checkbox"
                        checked={dynInviteOnly}
                        onChange={(e) => setDynInviteOnly(e.target.checked)}
                      />
                      Invite-only
                    </label>
                    <input
                      type="number"
                      min={2}
                      max={16}
                      value={dynCapacity}
                      onChange={(e) => setDynCapacity(Math.max(2, Math.min(16, Number(e.target.value) || 8)))}
                      aria-label="Room capacity"
                      className="w-12 rounded border border-ui-border bg-ui-panel px-1 py-0.5 text-ui-text"
                    />
                  </div>
                  <input
                    type="password"
                    value={dynPasscode}
                    onChange={(e) => setDynPasscode(e.target.value)}
                    placeholder="Optional passcode"
                    aria-label="Optional room passcode"
                    className="w-full rounded border border-ui-border bg-ui-panel px-2 py-1 text-[11px] text-ui-text focus:border-avatar-remote focus:outline-none"
                  />
                  <button
                    type="submit"
                    className="w-full rounded-lg bg-avatar-remote px-3 py-1 font-semibold text-canvas-bg hover:brightness-110"
                  >
                    Create Private Room
                  </button>
                </form>
              )}

              {activeDynRoom ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <p className="font-bold text-ui-text">{activeDynRoom.title}</p>
                      <p className="text-[10px] text-ui-text-muted">
                        {activeDynRoom.mode === 'audio_chat' ? 'Audio + Chat' : 'Chat Only'} ·{' '}
                        {activeDynRoom.occupantCount}/{activeDynRoom.capacity}
                      </p>
                    </div>
                    <div className="flex gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          socketClient.leaveDynamicPrivateRoom(activeDynRoom.privateRoomId);
                          setActiveDynamicRoomId(null);
                        }}
                        className="rounded border border-ui-border px-2 py-0.5 text-[10px] hover:bg-ui-surface-alt"
                      >
                        Leave
                      </button>
                      {activeDynRoom.hostId === identity && (
                        <button
                          type="button"
                          onClick={() =>
                            void handleAction(async () => {
                              const r = await socketClient.dissolveDynamicPrivateRoom(
                                activeDynRoom.privateRoomId,
                              );
                              if (r.ok) setActiveDynamicRoomId(null);
                              return r;
                            }, 'Private room dissolved.')
                          }
                          className="rounded bg-red-900/70 px-2 py-0.5 text-[10px] text-red-200 hover:bg-red-800"
                        >
                          Dissolve
                        </button>
                      )}
                    </div>
                  </div>

                  {activeDynRoom.hostId === identity && Object.keys(remotePeers).length > 0 && (
                    <div className="max-h-20 space-y-1 overflow-y-auto border-t border-ui-border pt-1.5">
                      {Object.values(remotePeers).map((peer) => {
                        const alreadyIn = activeDynRoom.invitedUserIds.includes(peer.userId);
                        return (
                          <div
                            key={peer.userId}
                            className="flex items-center justify-between rounded bg-ui-surface px-2 py-0.5 text-[10px]"
                          >
                            <span className="truncate">{peer.displayName}</span>
                            {alreadyIn ? (
                              <span className="text-zone-highlight">Invited</span>
                            ) : (
                              <button
                                type="button"
                                onClick={() =>
                                  void handleAction(() =>
                                    socketClient.inviteToDynamicPrivateRoom(
                                      activeDynRoom.privateRoomId,
                                      peer.userId,
                                    ),
                                  )
                                }
                                className="rounded bg-avatar-remote/20 px-1.5 py-0.5 text-avatar-remote hover:bg-avatar-remote/30"
                              >
                                Invite
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  <div className="max-h-28 space-y-1 overflow-y-auto rounded border border-ui-border bg-ui-panel p-1.5 text-[10px]">
                    {activeDynMsgs.length === 0 ? (
                      <p className="text-ui-text-muted">Private room chat is isolated.</p>
                    ) : (
                      activeDynMsgs.map((m) => (
                        <p key={m.id} className="break-words">
                          <span className="font-semibold text-avatar-remote">{m.senderName}: </span>
                          <span>{m.body}</span>
                        </p>
                      ))
                    )}
                  </div>

                  <form onSubmit={(e) => void handleSendDynChat(e)} className="flex gap-1">
                    <input
                      type="text"
                      value={dynChatInput}
                      onChange={(e) => setDynChatInput(e.target.value)}
                      placeholder="Private message..."
                      aria-label="Private room chat message"
                      className="flex-1 rounded border border-ui-border bg-ui-panel px-2 py-1 text-[11px] text-ui-text focus:border-avatar-remote focus:outline-none"
                    />
                    <button
                      type="submit"
                      className="rounded bg-avatar-remote px-2 py-1 text-[10px] font-semibold text-canvas-bg"
                    >
                      Send
                    </button>
                  </form>
                </div>
              ) : (
                <div className="max-h-36 space-y-1.5 overflow-y-auto">
                  {dynamicRooms.length === 0 ? (
                    <p className="text-[10px] text-ui-text-muted">No active temporary rooms.</p>
                  ) : (
                    dynamicRooms.map((room) => {
                      const canEnter =
                        !room.inviteOnly ||
                        room.hostId === identity ||
                        room.invitedUserIds.includes(identity);
                      return (
                        <div
                          key={room.privateRoomId}
                          className="space-y-1 rounded border border-ui-border bg-ui-surface px-2 py-1.5 text-[10px]"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate font-semibold">
                              {canEnter ? room.title : 'Private Room'}
                            </span>
                            <span className="font-pixel shrink-0 text-ui-text-muted">
                              Private Room • {room.occupantCount} inside
                            </span>
                          </div>
                          {canEnter ? (
                            <div className="flex gap-1">
                              {room.hasPasscode && room.hostId !== identity && (
                                <input
                                  type="password"
                                  value={joinPasscode[room.privateRoomId] ?? ''}
                                  onChange={(e) =>
                                    setJoinPasscode((prev) => ({
                                      ...prev,
                                      [room.privateRoomId]: e.target.value,
                                    }))
                                  }
                                  placeholder="Passcode"
                                  aria-label={`Passcode for ${room.title}`}
                                  className="w-24 rounded border border-ui-border bg-ui-panel px-1.5 py-0.5 text-ui-text"
                                />
                              )}
                              <button
                                type="button"
                                onClick={() =>
                                  void handleAction(async () => {
                                    const r = await socketClient.joinDynamicPrivateRoom(
                                      room.privateRoomId,
                                      joinPasscode[room.privateRoomId],
                                    );
                                    if (r.ok) {
                                      setActiveDynamicRoomId(room.privateRoomId);
                                      void socketClient.fetchDynamicPrivateChatHistory(
                                        room.privateRoomId,
                                      );
                                    }
                                    return r;
                                  })
                                }
                                className="rounded bg-zone-highlight px-2 py-0.5 font-semibold text-canvas-bg"
                              >
                                Join
                              </button>
                            </div>
                          ) : (
                            <p className="text-[10px] text-ui-text-muted">Invite required.</p>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              )}

              {feedback && <p className="text-[10px] text-amber-200">{feedback}</p>}
            </section>
          )}
        </div>
      )}
    </div>
  );
}
