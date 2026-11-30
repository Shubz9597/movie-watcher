// Settings › Downloads on Windows: where downloads are kept, how much room
// they take, and Open folder.
import { useEffect, useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { FOCUS_RING_CLASS } from '../../lib/design-tokens';

function size(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

export function DesktopDownloadsSetting() {
  const downloads = typeof window !== 'undefined' ? window.electronAPI?.downloads : undefined;
  const [folder, setFolder] = useState('');
  const [room, setRoom] = useState<{ usedBytes: number; freeBytes: number } | null>(null);

  useEffect(() => {
    if (!downloads) return;
    void downloads.folder().then((value) => setFolder(value.path)).catch(() => {});
    void downloads.storage().then(setRoom).catch(() => {});
  }, [downloads]);

  if (!downloads) return null;
  return (
    <section className="mt-10" aria-label="Downloads">
      <h2 className="type-secondary mb-2 text-left font-medium text-white/70">Downloads</h2>
      <div className="flex min-h-12 w-full items-center gap-3 rounded-lg border border-white/[0.08] bg-white/[0.03] px-3.5 py-3 text-left">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium text-white" title={folder}>{folder || 'TorWatch Downloads'}</span>
          <span className="type-secondary block text-white/60">
            {room ? `${size(room.usedBytes)} used · ${size(room.freeBytes)} free` : 'Episodes to watch without the server'}
          </span>
        </span>
        <button
          type="button"
          onClick={() => void downloads.openFolder()}
          className={`inline-flex shrink-0 items-center gap-2 rounded-lg border border-white/20 px-3.5 py-2 text-sm text-white/85 hover:border-white/40 ${FOCUS_RING_CLASS}`}
        >
          <FolderOpen className="h-4 w-4" aria-hidden="true" />
          Open folder
        </button>
      </div>
    </section>
  );
}
