/**
 * @fileoverview Creator-only Admin, Roles & Access Manager modal (`Role Builder`,
 * `Members`, `Mod & Bans`, and `Audit Log` tabs). Supports editing existing and
 * seeded roles, assigning roles + ALL 12 per-member permission overrides
 * (`inherit`/`allow`/`deny`), Creator-assigned custom user tags, managing active
 * bans (Unban), active server mutes (Unmute), chat slow-mode, and ownership
 * transfer. Audit tab is readable in read-only mode by `view_reports_and_modlog`.
 * @module @collab/web/ui/RolesManagerModal
 * @see R1.1 — Creator-only RBAC, custom roles & audit trail
 * @see R1.4 — Bans/unban, server mute/unmute, and chat slow-mode controls
 */

import { ALL_PERMISSIONS, type Permission, type RoleDefinition } from '@collab/shared';
import { useEffect, useState, type ReactElement } from 'react';
import { socketClient } from '../network/SocketClient';
import { resolveBadgeColorHex, useHasPermission, useIsRoomCreator } from '../store/usePermissions';
import { useRoomStore } from '../store/useRoomStore';
import { FocusTrapModal } from './FocusTrapModal';

const BADGE_TOKENS = [
  'avatarLocal',
  'avatarRemote',
  'zoneHighlight',
  'uiAmber',
  'uiDangerSoft',
  'rugCoral',
  'rugTeal',
  'wallFill',
] as const;

const QUICK_CUSTOM_TAGS = ['Admin', 'Lead', 'Mentor', 'VIP', 'Design', 'Eng'] as const;
const SLOW_MODE_OPTIONS = [0, 3, 5, 10, 30, 60, 120] as const;

export function RolesManagerModal({ onClose }: { readonly onClose: () => void }): ReactElement | null {
  const isCreator = useIsRoomCreator();
  const canViewAudit = useHasPermission('view_reports_and_modlog');
  const canModChat = useHasPermission('moderate_chat');
  const canMute = useHasPermission('server_mute_member');
  const canKick = useHasPermission('kick_member');
  const canBan = useHasPermission('ban_member');
  const snapshot = useRoomStore((s) => s.accessSnapshot);
  const remotePeers = useRoomStore((s) => s.remotePeers);
  const identity = useRoomStore((s) => s.identity);
  const displayName = useRoomStore((s) => s.displayName);
  const auditLog = useRoomStore((s) => s.auditLog);

  const canSeeModControls = isCreator || canModChat || canMute || canBan;
  const defaultTab = isCreator ? 'roles' : canSeeModControls ? 'mod' : 'audit';
  const [tab, setTab] = useState<'roles' | 'members' | 'mod' | 'audit'>(defaultTab);

  // Role Builder state (create or edit existing role)
  const [editingRoleId, setEditingRoleId] = useState<string | null>(null);
  const [roleName, setRoleName] = useState('');
  const [roleColor, setRoleColor] = useState<string>('avatarLocal');
  const [rolePriority, setRolePriority] = useState<number>(50);
  const [rolePerms, setRolePerms] = useState<Permission[]>([]);

  // Members & tags state
  const [memberSearch, setMemberSearch] = useState('');
  const [tagDrafts, setTagDrafts] = useState<Record<string, string>>({});
  const [expandedOverrides, setExpandedOverrides] = useState<Record<string, boolean>>({});
  const [confirmTransferId, setConfirmTransferId] = useState<string | null>(null);

  // Audit filter & toast
  const [auditFilter, setAuditFilter] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (tab === 'audit') {
      void socketClient.fetchAuditLog();
    }
  }, [tab]);

  if (!isCreator && !canViewAudit && !canSeeModControls) return null;

  const togglePerm = (perm: Permission): void => {
    setRolePerms((prev) => (prev.includes(perm) ? prev.filter((p) => p !== perm) : [...prev, perm]));
  };

  const resetRoleForm = (): void => {
    setEditingRoleId(null);
    setRoleName('');
    setRoleColor('avatarLocal');
    setRolePriority(50);
    setRolePerms([]);
  };

  const loadRoleIntoForm = (role: RoleDefinition): void => {
    setEditingRoleId(role.roleId);
    setRoleName(role.name);
    setRoleColor(role.badgeColorToken);
    setRolePriority(role.priority);
    setRolePerms([...role.permissions]);
    setFeedback(`Editing role "${role.name}".`);
  };

  const handleSaveRole = async (): Promise<void> => {
    const clean = roleName.trim();
    if (!clean) return;
    const role: RoleDefinition = {
      roleId: editingRoleId ?? `role-${clean.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      name: clean,
      badgeColorToken: roleColor,
      permissions: rolePerms,
      priority: Math.min(999, Math.max(0, Math.round(rolePriority))),
    };
    const res = await socketClient.upsertRole(role);
    setFeedback(res.ok ? `Saved role "${clean}".` : res.error ?? 'Failed.');
    if (res.ok) {
      resetRoleForm();
    }
  };

  const allMembers = [
    { userId: identity, displayName: `${displayName || 'You'} (You)`, isSelf: true },
    ...Object.values(remotePeers).map((p) => ({
      userId: p.userId,
      displayName: p.displayName,
      isSelf: false,
    })),
  ].filter((p) => {
    const q = memberSearch.trim().toLowerCase();
    return !q || p.displayName.toLowerCase().includes(q) || p.userId.toLowerCase().includes(q);
  });

  const handleAddTag = async (targetUserId: string, existing: readonly string[], raw: string): Promise<void> => {
    const tag = raw.trim();
    if (!tag) return;
    const next = Array.from(new Set([...existing, tag])).slice(0, 4);
    const res = await socketClient.setMemberTags(targetUserId, next);
    setFeedback(res.ok ? `Updated tags for ${targetUserId}.` : res.error ?? 'Tag update failed.');
    if (res.ok) {
      setTagDrafts((prev) => ({ ...prev, [targetUserId]: '' }));
    }
  };

  const handleRemoveTag = async (targetUserId: string, existing: readonly string[], tag: string): Promise<void> => {
    const next = existing.filter((t) => t !== tag);
    const res = await socketClient.setMemberTags(targetUserId, next);
    setFeedback(res.ok ? `Removed tag "${tag}".` : res.error ?? 'Tag update failed.');
  };

  const cycleOverrideMode = (
    allowOverrides: readonly Permission[],
    denyOverrides: readonly Permission[],
    perm: Permission,
  ): 'allow' | 'deny' | 'inherit' => {
    if (allowOverrides.includes(perm)) return 'deny';
    if (denyOverrides.includes(perm)) return 'inherit';
    return 'allow';
  };

  const filteredAudit = auditLog.filter((e) => {
    const q = auditFilter.trim().toLowerCase();
    return (
      !q ||
      e.action.toLowerCase().includes(q) ||
      e.actorName.toLowerCase().includes(q) ||
      (e.details ?? '').toLowerCase().includes(q)
    );
  });

  const bans = snapshot?.bans ?? [];
  const mutedEntries = Object.entries(snapshot?.serverMuted ?? {});

  return (
    <FocusTrapModal
      ariaLabel="Roles and access manager"
      onClose={onClose}
      className="fixed inset-0 z-40 flex items-center justify-center bg-ui-panel/75 p-4 backdrop-blur-xs"
    >
      <div className="pixel-panel flex max-h-[88vh] w-full max-w-3xl flex-col gap-3 rounded-xl p-4 text-xs text-ui-text">
        <header className="flex items-center justify-between border-b-2 border-ui-border pb-2">
          <h2 className="font-pixel text-sm font-bold text-avatar-local">
            {isCreator ? 'Admin · Roles & Access Manager' : 'Mod Controls & Audit Log'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="pixel-btn rounded bg-ui-surface-alt px-2 py-0.5 text-[11px]"
          >
            Close
          </button>
        </header>

        <nav role="tablist" className="flex flex-wrap gap-1 border-b border-ui-border pb-2">
          {isCreator && (
            <>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'roles'}
                onClick={() => setTab('roles')}
                className={`rounded px-3 py-1 font-semibold ${tab === 'roles' ? 'bg-avatar-local text-ui-panel' : 'bg-ui-panel text-ui-text-muted'}`}
              >
                Role Builder
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'members'}
                onClick={() => setTab('members')}
                className={`rounded px-3 py-1 font-semibold ${tab === 'members' ? 'bg-avatar-local text-ui-panel' : 'bg-ui-panel text-ui-text-muted'}`}
              >
                Members & Tags
              </button>
            </>
          )}
          {canSeeModControls && (
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'mod'}
              onClick={() => setTab('mod')}
              className={`rounded px-3 py-1 font-semibold ${tab === 'mod' ? 'bg-ui-amber text-ui-panel' : 'bg-ui-panel text-ui-text-muted'}`}
            >
              Bans & Controls{bans.length > 0 ? ` (${bans.length})` : ''}
            </button>
          )}
          {(isCreator || canViewAudit) && (
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'audit'}
              onClick={() => setTab('audit')}
              className={`rounded px-3 py-1 font-semibold ${tab === 'audit' ? 'bg-avatar-local text-ui-panel' : 'bg-ui-panel text-ui-text-muted'}`}
            >
              Audit Log
            </button>
          )}
        </nav>

        <div className="flex-1 space-y-3 overflow-y-auto pr-1">
          {tab === 'roles' && isCreator && snapshot && (
            <>
              <div className="space-y-2 rounded-lg border-2 border-ui-border bg-ui-panel p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={roleName}
                    onChange={(e) => setRoleName(e.target.value)}
                    placeholder="New role name (e.g. Floor Lead)"
                    aria-label="New role name"
                    className="min-w-[180px] flex-1 rounded border-2 border-ui-border bg-ui-surface px-2.5 py-1 text-xs"
                  />
                  <span
                    aria-hidden="true"
                    className="h-5 w-5 rounded border border-ui-border-light"
                    style={{ backgroundColor: resolveBadgeColorHex(roleColor) }}
                  />
                  <select
                    value={roleColor}
                    onChange={(e) => setRoleColor(e.target.value)}
                    aria-label="Badge color token"
                    className="rounded border-2 border-ui-border bg-ui-surface px-2 py-1 text-xs"
                  >
                    {BADGE_TOKENS.map((tok) => (
                      <option key={tok} value={tok}>
                        {tok}
                      </option>
                    ))}
                  </select>
                  <label className="flex items-center gap-1 text-[10px] text-ui-text-muted">
                    <span>Priority</span>
                    <input
                      type="number"
                      min={0}
                      max={999}
                      value={rolePriority}
                      onChange={(e) => setRolePriority(Number(e.target.value) || 0)}
                      aria-label="Role priority"
                      className="w-14 rounded border-2 border-ui-border bg-ui-surface px-1.5 py-1 text-xs text-ui-text"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => void handleSaveRole()}
                    className="pixel-btn rounded bg-avatar-local px-3 py-1 font-bold text-ui-panel"
                  >
                    {editingRoleId ? 'Update Role' : 'Save Role'}
                  </button>
                  {editingRoleId && (
                    <button
                      type="button"
                      onClick={resetRoleForm}
                      className="rounded border border-ui-border px-2 py-1 text-[11px] text-ui-text-muted"
                    >
                      Cancel Edit
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-1.5 text-[11px] sm:grid-cols-3">
                  {ALL_PERMISSIONS.map((perm) => (
                    <label key={perm} className="flex items-center gap-1.5 text-ui-text-muted">
                      <input
                        type="checkbox"
                        checked={rolePerms.includes(perm)}
                        onChange={() => togglePerm(perm)}
                      />
                      <span className="truncate">{perm}</span>
                    </label>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                {snapshot.roles.map((r) => (
                  <div
                    key={r.roleId}
                    className="flex items-start justify-between gap-2 rounded-lg border border-ui-border bg-ui-panel p-2.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span
                          className="font-pixel rounded px-1.5 py-0.5 text-[9px] font-bold text-ui-panel"
                          style={{ backgroundColor: resolveBadgeColorHex(r.badgeColorToken) }}
                        >
                          {r.name}
                        </span>
                        <span className="font-pixel text-[9px] text-ui-text-muted">P{r.priority}</span>
                        {r.isSystem && (
                          <span className="rounded border border-ui-border px-1 text-[9px] text-ui-text-muted">
                            Template
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-[10px] text-ui-text-muted">
                        {r.permissions.length > 0 ? r.permissions.join(', ') : 'No elevated permissions'}
                      </p>
                    </div>
                    <div className="flex shrink-0 gap-1">
                      <button
                        type="button"
                        aria-label={`Edit ${r.name}`}
                        onClick={() => loadRoleIntoForm(r)}
                        className="rounded border border-avatar-local/60 px-2 py-0.5 text-[10px] text-avatar-local hover:bg-avatar-local/15"
                      >
                        Edit
                      </button>
                      {r.roleId !== 'role-member' && (
                        <button
                          type="button"
                          onClick={() => void socketClient.deleteRole(r.roleId)}
                          className="rounded border border-ui-danger px-2 py-0.5 text-[10px] text-ui-danger-soft"
                        >
                          Delete
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}

          {tab === 'members' && isCreator && snapshot && (
            <div className="space-y-2">
              <input
                type="text"
                value={memberSearch}
                onChange={(e) => setMemberSearch(e.target.value)}
                placeholder="Search online members..."
                className="w-full rounded border-2 border-ui-border bg-ui-panel px-2.5 py-1.5 text-xs"
              />
              {allMembers.map((peer) => {
                const access = snapshot.members[peer.userId];
                const assigned = new Set(access?.roleIds ?? []);
                const allowList = access?.allowOverrides ?? [];
                const denyList = access?.denyOverrides ?? [];
                const customTags = access?.customTags ?? [];
                const isMutedNow = Boolean(snapshot.serverMuted[peer.userId]);
                const overridesOpen = Boolean(expandedOverrides[peer.userId]);
                return (
                  <div
                    key={peer.userId}
                    className="space-y-2 rounded-lg border border-ui-border bg-ui-panel p-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-bold">{peer.displayName}</span>
                        {snapshot.creatorId === peer.userId && (
                          <span
                            className="font-pixel rounded px-1.5 py-0.5 text-[9px] font-bold text-ui-panel"
                            style={{ backgroundColor: resolveBadgeColorHex('avatarLocal') }}
                          >
                            Creator
                          </span>
                        )}
                        {customTags.map((tag) => (
                          <button
                            key={tag}
                            type="button"
                            title={`Remove tag "${tag}"`}
                            onClick={() => void handleRemoveTag(peer.userId, customTags, tag)}
                            className="font-pixel rounded border border-avatar-remote/60 bg-avatar-remote/20 px-1.5 py-0.5 text-[9px] text-avatar-remote hover:bg-ui-danger/20"
                          >
                            {tag} ×
                          </button>
                        ))}
                        {access?.statusTag && (
                          <span className="font-pixel rounded border border-ui-border-light bg-ui-surface px-1.5 py-0.5 text-[9px] text-ui-text-muted">
                            {access.statusTag}
                          </span>
                        )}
                        {isMutedNow && (
                          <span className="font-pixel rounded bg-ui-amber-bg px-1.5 py-0.5 text-[9px] text-ui-amber">
                            Server-muted
                          </span>
                        )}
                      </div>
                      {!peer.isSelf && (
                        <div className="flex flex-wrap gap-1">
                          {canMute && (
                            <button
                              type="button"
                              onClick={() =>
                                void socketClient.serverMuteMember(
                                  peer.userId,
                                  !isMutedNow,
                                  isMutedNow ? undefined : 15,
                                  isMutedNow ? undefined : 'Muted by Creator',
                                )
                              }
                              className="rounded border border-ui-amber/60 px-2 py-0.5 text-[10px] text-ui-amber"
                            >
                              {isMutedNow ? 'Unmute' : 'Mute 15m'}
                            </button>
                          )}
                          {canKick && (
                            <button
                              type="button"
                              onClick={() =>
                                void socketClient.kickMember(peer.userId, 'Removed by Creator')
                              }
                              className="rounded border border-ui-danger/60 px-2 py-0.5 text-[10px] text-ui-danger-soft"
                            >
                              Kick
                            </button>
                          )}
                          {canBan && (
                            <button
                              type="button"
                              onClick={() =>
                                void socketClient.banMember(peer.userId, 'Banned by Creator')
                              }
                              className="rounded bg-ui-danger/80 px-2 py-0.5 text-[10px] text-white"
                            >
                              Ban
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setConfirmTransferId(peer.userId)}
                            className="rounded border border-ui-amber px-2 py-0.5 text-[10px] text-ui-amber"
                          >
                            Transfer Creator
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Assignable Roles */}
                    <div className="flex flex-wrap gap-1">
                      {snapshot.roles.map((r) => {
                        if (r.roleId === 'role-member') return null;
                        const has = assigned.has(r.roleId);
                        const color = resolveBadgeColorHex(r.badgeColorToken);
                        return (
                          <button
                            key={r.roleId}
                            type="button"
                            onClick={() => {
                              const next = new Set(assigned);
                              if (has) next.delete(r.roleId);
                              else next.add(r.roleId);
                              void socketClient.assignMemberRoles(peer.userId, Array.from(next));
                            }}
                            style={has ? { borderColor: color, color } : undefined}
                            className={`rounded border px-2 py-0.5 text-[10px] font-medium ${
                              has ? 'bg-ui-surface-alt' : 'border-ui-border bg-ui-surface text-ui-text-muted'
                            }`}
                          >
                            {has ? '✓ ' : '+ '}
                            {r.name}
                          </button>
                        );
                      })}
                    </div>

                    {/* Creator-curated custom user tags */}
                    <div className="flex flex-wrap items-center gap-1 border-t border-ui-border/60 pt-1.5">
                      <span className="text-[9px] text-ui-text-muted uppercase">Tags:</span>
                      {QUICK_CUSTOM_TAGS.filter((t) => !customTags.includes(t)).map((tag) => (
                        <button
                          key={tag}
                          type="button"
                          onClick={() => void handleAddTag(peer.userId, customTags, tag)}
                          className="rounded border border-ui-border px-1.5 py-0.5 text-[9px] text-ui-text-muted hover:border-avatar-remote hover:text-avatar-remote"
                        >
                          +{tag}
                        </button>
                      ))}
                      <input
                        type="text"
                        value={tagDrafts[peer.userId] ?? ''}
                        onChange={(e) =>
                          setTagDrafts((prev) => ({ ...prev, [peer.userId]: e.target.value }))
                        }
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handleAddTag(peer.userId, customTags, tagDrafts[peer.userId] ?? '');
                          }
                        }}
                        placeholder="Custom tag..."
                        aria-label={`Custom tag for ${peer.displayName}`}
                        maxLength={20}
                        className="w-24 rounded border border-ui-border bg-ui-surface px-1.5 py-0.5 text-[10px]"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          void handleAddTag(peer.userId, customTags, tagDrafts[peer.userId] ?? '')
                        }
                        className="rounded bg-avatar-remote/20 px-1.5 py-0.5 text-[9px] font-semibold text-avatar-remote"
                      >
                        Add
                      </button>
                    </div>

                    {/* All 12 per-member permission overrides */}
                    <div className="border-t border-ui-border/60 pt-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedOverrides((prev) => ({ ...prev, [peer.userId]: !overridesOpen }))
                        }
                        className="text-[10px] font-semibold text-avatar-local hover:underline"
                      >
                        {overridesOpen ? 'Hide' : 'Show'} all 12 ability overrides (
                        {allowList.length} allow / {denyList.length} deny)
                      </button>
                      {overridesOpen && (
                        <div className="mt-1.5 grid grid-cols-2 gap-1 sm:grid-cols-3">
                          {ALL_PERMISSIONS.map((perm) => {
                            const mode = allowList.includes(perm)
                              ? 'allow'
                              : denyList.includes(perm)
                                ? 'deny'
                                : 'inherit';
                            const nextMode = cycleOverrideMode(allowList, denyList, perm);
                            return (
                              <button
                                key={perm}
                                type="button"
                                onClick={() =>
                                  void socketClient.setMemberPermissionOverride(
                                    peer.userId,
                                    perm,
                                    nextMode,
                                  )
                                }
                                title={`Click to set ${perm} → ${nextMode}`}
                                className={`truncate rounded border px-1.5 py-0.5 text-left text-[9px] ${
                                  mode === 'allow'
                                    ? 'border-zone-highlight bg-zone-highlight/20 text-zone-highlight'
                                    : mode === 'deny'
                                      ? 'border-ui-danger bg-ui-danger/20 text-ui-danger-soft'
                                      : 'border-ui-border text-ui-text-muted'
                                }`}
                              >
                                {mode === 'allow' ? '✓ ' : mode === 'deny' ? '✕ ' : '· '}
                                {perm}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}

              {confirmTransferId && (
                <div className="rounded-lg border-2 border-ui-amber bg-ui-amber-bg p-3 text-xs">
                  <p className="font-semibold text-ui-amber">
                    Transfer Creator ownership to {confirmTransferId}? You will lose Creator-only controls.
                  </p>
                  <div className="mt-2 flex gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        void socketClient.transferRoomCreator(confirmTransferId);
                        setConfirmTransferId(null);
                      }}
                      className="rounded bg-ui-amber px-3 py-1 font-bold text-ui-panel"
                    >
                      Confirm Transfer
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmTransferId(null)}
                      className="rounded border border-ui-border px-3 py-1"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === 'mod' && canSeeModControls && snapshot && (
            <div className="space-y-3">
              {/* Chat Slow-Mode */}
              {(isCreator || canModChat) && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-ui-border bg-ui-panel p-3">
                  <div>
                    <p className="font-semibold text-ui-text">Chat Slow-Mode</p>
                    <p className="text-[10px] text-ui-text-muted">
                      Limits message frequency per user across room channels.
                    </p>
                  </div>
                  <select
                    aria-label="Chat slow mode interval"
                    value={snapshot.chatSlowModeSeconds ?? 0}
                    onChange={(e) => {
                      const seconds = Number(e.target.value);
                      void socketClient.setChatSlowMode(seconds).then((res) => {
                        setFeedback(
                          res.ok
                            ? seconds === 0
                              ? 'Chat slow-mode disabled.'
                              : `Chat slow-mode set to ${seconds}s.`
                            : res.error ?? 'Failed to update slow-mode.',
                        );
                      });
                    }}
                    className="rounded border-2 border-ui-border bg-ui-surface px-2.5 py-1 text-xs text-ui-text"
                  >
                    {SLOW_MODE_OPTIONS.map((sec) => (
                      <option key={sec} value={sec}>
                        {sec === 0 ? 'Off' : `${sec}s`}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Active Server Mutes */}
              <div className="space-y-1.5 rounded-lg border border-ui-border bg-ui-panel p-3">
                <h3 className="font-pixel text-[10px] font-bold text-ui-amber uppercase">
                  Active Server Mutes ({mutedEntries.length})
                </h3>
                {mutedEntries.length === 0 ? (
                  <p className="text-[11px] text-ui-text-muted">No members are currently server-muted.</p>
                ) : (
                  mutedEntries.map(([uid, info]) => (
                    <div
                      key={uid}
                      className="flex items-center justify-between gap-2 rounded border border-ui-border bg-ui-surface px-2.5 py-1.5 text-[11px]"
                    >
                      <div>
                        <span className="font-semibold">{remotePeers[uid]?.displayName ?? uid}</span>
                        <span className="ml-2 text-[10px] text-ui-text-muted">
                          {info.reason ?? 'Muted by moderator'}
                          {info.expiresAt
                            ? ` · until ${new Date(info.expiresAt).toLocaleTimeString()}`
                            : ' · manual'}
                        </span>
                      </div>
                      {canMute && (
                        <button
                          type="button"
                          onClick={() => void socketClient.serverMuteMember(uid, false)}
                          className="rounded border border-zone-highlight px-2 py-0.5 text-[10px] text-zone-highlight"
                        >
                          Unmute
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>

              {/* Active Bans */}
              <div className="space-y-1.5 rounded-lg border border-ui-border bg-ui-panel p-3">
                <h3 className="font-pixel text-[10px] font-bold text-ui-danger-soft uppercase">
                  Room Bans ({bans.length})
                </h3>
                {bans.length === 0 ? (
                  <p className="text-[11px] text-ui-text-muted">No active bans in this room.</p>
                ) : (
                  bans.map((ban) => (
                    <div
                      key={ban.userId}
                      className="flex items-center justify-between gap-2 rounded border border-ui-border bg-ui-surface px-2.5 py-1.5 text-[11px]"
                    >
                      <div>
                        <span className="font-semibold text-ui-danger-soft">{ban.userId}</span>
                        <span className="ml-2 text-[10px] text-ui-text-muted">
                          {ban.reason ?? 'Banned'} · by {ban.bannedBy}
                        </span>
                      </div>
                      {isCreator && (
                        <button
                          type="button"
                          onClick={() => {
                            void socketClient.unbanMember(ban.userId).then((res) => {
                              setFeedback(
                                res.ok ? `Unbanned ${ban.userId}.` : res.error ?? 'Unban failed.',
                              );
                            });
                          }}
                          className="rounded border border-zone-highlight px-2 py-0.5 text-[10px] text-zone-highlight"
                        >
                          Unban
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {tab === 'audit' && (
            <div className="space-y-2">
              <input
                type="text"
                value={auditFilter}
                onChange={(e) => setAuditFilter(e.target.value)}
                placeholder="Filter audit actions..."
                className="w-full rounded border-2 border-ui-border bg-ui-panel px-2.5 py-1 text-xs"
              />
              {filteredAudit.length === 0 ? (
                <p className="text-ui-text-muted">No audit events recorded yet.</p>
              ) : (
                filteredAudit.map((entry) => (
                  <div
                    key={entry.id}
                    className="rounded border border-ui-border bg-ui-panel px-2.5 py-1.5 text-[11px]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-pixel text-[10px] font-bold text-avatar-local">
                        {entry.action}
                      </span>
                      <span className="text-[10px] text-ui-text-muted">
                        {new Date(entry.timestamp).toLocaleTimeString()}
                      </span>
                    </div>
                    <p className="text-ui-text-muted">
                      by <strong className="text-ui-text">{entry.actorName}</strong>
                      {entry.targetId ? ` → ${entry.targetId}` : ''}
                      {entry.details ? ` (${entry.details})` : ''}
                    </p>
                  </div>
                ))
              )}
            </div>
          )}
        </div>

        {feedback && <p className="text-[11px] font-medium text-zone-highlight">{feedback}</p>}
      </div>
    </FocusTrapModal>
  );
}
