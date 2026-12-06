import { Loader2, MonitorPlay } from 'lucide-react';
import { FOCUS_RING_CLASS } from '../lib/design-tokens';

// "Open in external player" beside a source row on wider screens. Playing in
// TorWatch is the round play button at the start of the row, as on the phone.
export default function ExternalPlayerButton({ onOpen, busy = false, disabled = false, label }: {
  onOpen: () => void;
  busy?: boolean;
  disabled?: boolean;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={(event) => { event.stopPropagation(); onOpen(); }}
      disabled={disabled || busy}
      title="Open in external player (downloads an M3U playlist)"
      aria-label={`Open ${label} in an external player`}
      className={`source-external hidden h-11 w-11 shrink-0 items-center justify-center rounded-full text-white/70 transition hover:bg-white/[0.08] hover:text-white disabled:opacity-50 sm:inline-flex ${FOCUS_RING_CLASS}`}
    >
      {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <MonitorPlay className="h-4 w-4" aria-hidden="true" />}
    </button>
  );
}
