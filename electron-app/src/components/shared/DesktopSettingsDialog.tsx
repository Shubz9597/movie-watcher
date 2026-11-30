// Settings on wide screens (the Windows app's gear): what the phone's
// Settings has — Stremio, downloads, About/updates — plus the desktop's
// server and setup window.
import { Server } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui/dialog';
import { FOCUS_RING_CLASS } from '../../lib/design-tokens';
import { StremioSyncSetting } from './StremioSyncSetting';
import { AppVersionSetting } from './AppVersionSetting';
import { DesktopDownloadsSetting } from './DesktopDownloadsSetting';

export function DesktopSettingsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const desktop = typeof window !== 'undefined' ? window.electronAPI : undefined;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogTitle className="text-lg font-semibold">Settings</DialogTitle>
        <DialogDescription className="sr-only">TorWatch settings</DialogDescription>
        {desktop?.openSetup ? (
          <section aria-label="Server">
            <h2 className="type-secondary mb-2 text-left font-medium text-white/70">Server</h2>
            <button
              type="button"
              onClick={() => {
                onOpenChange(false);
                void desktop.openSetup();
              }}
              className={`flex min-h-12 w-full items-center gap-3 rounded-lg border border-white/[0.08] bg-white/[0.03] px-3.5 py-3 text-left hover:border-white/20 ${FOCUS_RING_CLASS}`}
            >
              <Server className="h-5 w-5 shrink-0 text-white/60" aria-hidden="true" />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-white">Server and setup</span>
                <span className="type-secondary block text-white/60">Change the server, TMDb key and connections</span>
              </span>
            </button>
          </section>
        ) : null}
        <div className="-mt-6 [&>section:first-child]:mt-6">
          <DesktopDownloadsSetting />
          <StremioSyncSetting />
          <AppVersionSetting />
        </div>
      </DialogContent>
    </Dialog>
  );
}
