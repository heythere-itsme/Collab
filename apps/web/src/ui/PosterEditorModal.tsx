/**
 * @fileoverview Billboard poster composer supporting create/edit, category,
 * accent token, pin, expiry, and magic-byte-validated raster uploads (PNG,
 * JPEG, WebP up to 2 MB; strictly rejecting SVG).
 * @module @collab/web/ui/PosterEditorModal
 * @see R1.3 — Designated wall posters & information billboards
 */

import type { BillboardSlot, PosterCategory, PosterItem } from '@collab/shared';
import { useState, type ChangeEvent, type FormEvent, type ReactElement } from 'react';
import { buildAuthHeaders } from '../lib/supabaseClient';
import { getServerUrl, socketClient } from '../network/SocketClient';
import { FocusTrapModal } from './FocusTrapModal';

const CATEGORIES: readonly PosterCategory[] = ['info', 'event', 'rules', 'menu', 'urgent'];

export function PosterEditorModal({
  slot,
  existing,
  onClose,
}: {
  readonly slot: BillboardSlot;
  readonly existing?: PosterItem | undefined;
  readonly onClose: () => void;
}): ReactElement {
  const [title, setTitle] = useState(existing?.title ?? '');
  const [body, setBody] = useState(existing?.body ?? '');
  const [category, setCategory] = useState<PosterCategory>(existing?.category ?? 'info');
  const [accentColorToken, setAccentColorToken] = useState(existing?.accentColorToken ?? 'avatarLocal');
  const [imageUrl, setImageUrl] = useState(existing?.imageUrl ?? '');
  const [isPinned, setIsPinned] = useState(existing?.isPinned ?? false);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  const handleFileUpload = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.type.includes('svg') || file.name.toLowerCase().endsWith('.svg')) {
      setError('SVG files are not allowed for security reasons.');
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      setError('Image exceeds 2 MB cap.');
      return;
    }
    setUploading(true);
    setError(null);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('Failed to read file'));
        reader.readAsDataURL(file);
      });
      const headers = await buildAuthHeaders({ 'Content-Type': 'application/json' });
      const resp = await fetch(`${getServerUrl()}/api/posters/upload`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ base64: dataUrl, claimedMime: file.type }),
      });
      const json = (await resp.json()) as { ok: boolean; imageUrl?: string; error?: string };
      if (!resp.ok || !json.ok || !json.imageUrl) {
        throw new Error(json.error ?? 'Upload failed');
      }
      setImageUrl(`${getServerUrl()}${json.imageUrl}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploading(false);
    }
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>): Promise<void> => {
    e.preventDefault();
    setError(null);
    const res = existing
      ? await socketClient.updatePoster({
          posterId: existing.posterId,
          title,
          body,
          category,
          accentColorToken,
          ...(imageUrl ? { imageUrl } : {}),
          isPinned,
        })
      : await socketClient.createPoster({
          slotId: slot.slotId,
          title,
          body,
          category,
          accentColorToken,
          ...(imageUrl ? { imageUrl } : {}),
          isPinned,
        });
    if (!res.ok) {
      setError(res.error ?? 'Failed to save poster.');
      return;
    }
    onClose();
  };

  return (
    <FocusTrapModal
      ariaLabel={existing ? 'Edit poster' : 'Create poster'}
      onClose={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-ui-panel/80 p-4 backdrop-blur-xs"
    >
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="pixel-panel w-full max-w-md space-y-3 rounded-xl p-4 text-xs text-ui-text"
      >
        <header className="flex items-center justify-between border-b-2 border-ui-border pb-2">
          <h2 className="font-bold text-avatar-local">
            {existing ? 'Edit Poster' : `Post to ${slot.label}`}
          </h2>
          <button type="button" onClick={onClose} className="text-ui-text-muted hover:text-ui-text">
            Cancel
          </button>
        </header>

        <input
          required
          maxLength={80}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Poster title (max 80 chars)"
          aria-label="Poster title"
          className="w-full rounded border-2 border-ui-border bg-ui-panel px-2.5 py-1.5 text-xs"
        />

        <textarea
          required
          maxLength={1500}
          rows={5}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder="Message body (plain text, safe markdown subset)..."
          aria-label="Poster body"
          className="w-full rounded border-2 border-ui-border bg-ui-panel px-2.5 py-1.5 text-xs"
        />

        <div className="flex gap-2">
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value as PosterCategory)}
            aria-label="Poster category"
            className="flex-1 rounded border-2 border-ui-border bg-ui-panel px-2 py-1"
          >
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <select
            value={accentColorToken}
            onChange={(e) => setAccentColorToken(e.target.value)}
            aria-label="Accent color"
            className="flex-1 rounded border-2 border-ui-border bg-ui-panel px-2 py-1"
          >
            <option value="avatarLocal">Sky</option>
            <option value="zoneHighlight">Emerald</option>
            <option value="avatarRemote">Violet</option>
            <option value="uiAmber">Amber</option>
            <option value="rugCoral">Coral</option>
          </select>
        </div>

        <div className="space-y-1">
          <label className="block text-[10px] text-ui-text-muted">
            Optional Raster Image (PNG, JPEG, WebP · max 2 MB)
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={(e) => void handleFileUpload(e)}
              className="mt-1 block w-full text-[10px]"
            />
          </label>
          {uploading && <p className="text-[10px] text-avatar-local">Uploading...</p>}
        </div>

        <label className="flex items-center gap-1.5 text-[11px] text-ui-text-muted">
          <input type="checkbox" checked={isPinned} onChange={(e) => setIsPinned(e.target.checked)} />
          Pin poster on board
        </label>

        {error && <p role="alert" className="text-[11px] text-ui-danger-soft">{error}</p>}

        <button
          type="submit"
          disabled={uploading}
          className="pixel-btn w-full rounded-lg border-avatar-local bg-avatar-local py-2 font-bold text-ui-panel"
        >
          {existing ? 'Save Changes' : 'Publish Poster'}
        </button>
      </form>
    </FocusTrapModal>
  );
}
