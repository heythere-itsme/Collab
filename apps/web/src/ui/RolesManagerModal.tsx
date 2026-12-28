/**
 * @fileoverview Creator-only Role & Access Manager modal (`Role Builder`,
 * `Members`, and `Audit Log` tabs). Audit tab is also readable in read-only
 * mode by users holding `view_reports_and_modlog`. Every mutation executes
 * server-side with strict Creator verification.
 * @module @collab/web/ui/RolesManagerModal
 * @see R1.1 — Creator-only RBAC, custom roles & audit trail
 */

import { ALL_PERMISSIONS, type Permission, type RoleDefinition } from '@collab/shared';
import { useEffect, useState, type ReactElement } from 'react';
import { socketClient } from '../network/SocketClient';
import { useHasPermission, useIsRoomCreator } from '../store/usePermissions';
import { useRoomStore } from '../store/useRoomStore';
import { FocusTrapModal } from './FocusTrapModal';

const BADGE_TOKENS = ['avatarLocal', 'avatarRemote', 'zoneHighlight', 'uiAmber', 'uiDangerSoft', 'wallFill'] as const;

export function RolesManagerModal({ onClose }: { readonly onClose: () => void }): ReactElement | null {
  const isCreator = useIsRoomCreator();
  const canViewAudit = useHasPermission('view_reports_and_modlog');
  const snapshot = useRoomStore((s) => s.accessSnapshot);
  const remotePeers = useRoomStore((s) => s.remotePeers);
  const identity = useRoomStore((s) => s.identity);
  const auditLog = useRoomStore((s) => s.auditLog);

  const [tab, setTab] = useState<'roles' | 'members' | 'audit'>(isCreator ? 'roles' : 'audit');
  const [roleName, setRoleName] = useState('');
  const [roleColor, setRoleColor] = useState<string>('avatarLocal');
  const [rolePerms, setRolePerms] = useState<Permission[]>([]);
  const [memberSearch, setMemberSearch] = useState('');
  const [auditFilter, setAuditFilter] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);
  const [confirmTransferId, setConfirmTransferId] = useState<string | null>(null);

  useEffect(() => {
    if (tab === 'audit') {
      void socketClient.fetchAuditLog();
    }
  }, [tab]);

  if (!isCreator && !canViewAudit) return null;

  const togglePerm = (perm: Permission): void => {
    setRolePerms((prev) => (prev.includes(perm) ? prev.filter((p) => p !== perm) : [...prev, perm]));
  };

  const handleSaveRole = async (): Promise<void> => {
    const clean = roleName.trim();
    if (!clean) return;
    const role: RoleDefinition = {
      roleId: `role-${clean.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      name: clean,
      badgeColorToken: roleColor,
      permissions: rolePerms,
      priority: 50,
    };
    const res = await socketClient.upsertRole(role);
    setFeedback(res.ok ? `Saved role "${clean}".` : res.error ?? 'Failed.');
    if (res.ok) {
      setRoleName('');
      setRolePerms([]);
    }
  };

  const peers = Object.values(remotePeers).filter((p) => {
    const q = memberSearch.trim().toLowerCase();
    return !q || p.displayName.toLowerCase().includes(q) || p.userId.toLowerCase().includes(q);
  });

  const filteredAudit = auditLog.filter((e) => {
    const q = auditFilter.trim().toLowerCase();
    return (
      !q ||
      e.action.toLowerCase().includes(q) ||
      e.actorName.toLowerCase().includes(q) ||
      (e.details ?? '').toLowerCase().includes(q)
    );
  });

  return (
    <FocusTrapModal
      ariaLabel="Roles and access manager"
      onClose={onClose}
      className="fixed inset-0 z-40 flex items-center justify-center bg-ui-panel/75 p-4 backdrop-blur-xs"
    >
      <div className="pixel-panel flex max-h-[88vh] w-full max-w-2xl flex-col gap-3 rounded-xl p-4 text-xs text-ui-text">
        <header className="flex items-center justify-between border-b-2 border-ui-border pb-2">
          <h2 className="font-pixel text-sm font-bold text-avatar-local">
            {isCreator ? 'Roles & Access Manager' : 'Audit Log (Read-Only)'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="pixel-btn rounded bg-ui-surface-alt px-2 py-0.5 text-[11px]"
          >
            Close
          </button>
        </header>

        <nav role="tablist" className="flex gap-1 border-b border-ui-border pb-2">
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
                Members
              </button>
            </>
          )}
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'audit'}
            onClick={() => setTab('audit')}
            className={`rounded px-3 py-1 font-semibold ${tab === 'audit' ? 'bg-avatar-local text-ui-panel' : 'bg-ui-panel text-ui-text-muted'}`}
          >
            Audit Log
          </button>
        </nav>

        <div className="flex-1 space-y-3 overflow-y-auto pr-1">
          {tab === 'roles' && isCreator && snapshot && (
            <>
              <div className="space-y-2 rounded-lg border-2 border-ui-border bg-ui-panel p-3">
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={roleName}
                    onChange={(e) => setRoleName(e.target.value)}
                    placeholder="New role name (e.g. Floor Lead)"
                    aria-label="New role name"
                    className="min-w-0 flex-1 rounded border-2 border-ui-border bg-ui-surface px-2.5 py-1 text-xs"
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
                  <button
                    type="button"
                    onClick={() => void handleSaveRole()}
                    className="pixel-btn rounded bg-avatar-local px-3 py-1 font-bold text-ui-panel"
                  >
                    Save Role
                  </button>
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
                    <div>
                      <p className="font-semibold text-ui-text">
                        {r.name}{' '}
                        <span className="font-pixel text-[9px] text-ui-text-muted">
                          P{r.priority}
                        </span>
                      </p>
                      <p className="text-[10px] text-ui-text-muted">
                        {r.permissions.length > 0 ? r.permissions.join(', ') : 'No elevated permissions'}
                      </p>
                    </div>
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
              {peers.length === 0 ? (
                <p className="text-ui-text-muted">No remote members online.</p>
              ) : (
                peers.map((peer) => {
                  const access = snapshot.members[peer.userId];
                  const assigned = new Set(access?.roleIds ?? []);
                  return (
                    <div
                      key={peer.userId}
                      className="space-y-2 rounded-lg border border-ui-border bg-ui-panel p-2.5"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-bold">{peer.displayName}</span>
                        {peer.userId !== identity && (
                          <button
                            type="button"
                            onClick={() => setConfirmTransferId(peer.userId)}
                            className="rounded border border-ui-amber px-2 py-0.5 text-[10px] text-ui-amber"
                          >
                            Transfer Creator
                          </button>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {snapshot.roles.map((r) => {
                          if (r.roleId === 'role-member') return null;
                          const has = assigned.has(r.roleId);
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
                              className={`rounded border px-2 py-0.5 text-[10px] ${
                                has
                                  ? 'border-zone-highlight bg-zone-highlight/20 text-zone-highlight'
                                  : 'border-ui-border bg-ui-surface text-ui-text-muted'
                              }`}
                            >
                              {has ? '✓ ' : '+ '}
                              {r.name}
                            </button>
                          );
                        })}
                      </div>
                      <div className="flex flex-wrap gap-1 border-t border-ui-border/60 pt-1.5">
                        {(['create_private_room', 'manage_posters', 'kick_member'] as const).map((perm) => {
                          const overriddenAllow = access?.allowOverrides.includes(perm) ?? false;
                          return (
                            <button
                              key={perm}
                              type="button"
                              onClick={() =>
                                void socketClient.setMemberPermissionOverride(
                                  peer.userId,
                                  perm,
                                  overriddenAllow ? 'inherit' : 'allow',
                                )
                              }
                              className={`rounded border px-1.5 py-0.5 text-[9px] ${
                                overriddenAllow
                                  ? 'border-avatar-local bg-avatar-local/20 text-avatar-local'
                                  : 'border-ui-border text-ui-text-muted'
                              }`}
                            >
                              override: {perm}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })
              )}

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
