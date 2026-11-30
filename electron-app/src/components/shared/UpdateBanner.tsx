// "TorWatch 2.0.15 is available" — one banner on every page of the iPhone,
// Android and Windows apps (see lib/app-updates.ts for where each installs
// from). Windows downloads silently and only shows the banner once a restart
// would install it. "Later" hides it until a newer build arrives.
import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import {
  NO_UPDATE,
  dismissBuild,
  dismissedBuild,
  getUpdateDriver,
  type UpdateDriver,
  type UpdateState,
} from '../../lib/app-updates';
import { FOCUS_RING_CLASS } from '../../lib/design-tokens';

const RECHECK_MS = 6 * 60 * 60_000;

export function useAppUpdate(): { driver: UpdateDriver | null; state: UpdateState } {
  const [driver, setDriver] = useState<UpdateDriver | null>(null);
  const [state, setState] = useState<UpdateState>(NO_UPDATE);

  useEffect(() => {
    let alive = true;
    let unsubscribe = () => {};
    void getUpdateDriver().then((found) => {
      if (!alive || !found) return;
      setDriver(found);
      setState(found.state());
      unsubscribe = found.subscribe(setState);
      void found.check(true);
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!driver) return;
    // Back in the foreground (a phone app resumes for days without a cold
    // start) and every few hours while open.
    const onVisible = () => {
      if (document.visibilityState === 'visible') void driver.check();
    };
    document.addEventListener('visibilitychange', onVisible);
    const timer = window.setInterval(() => void driver.check(true), RECHECK_MS);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.clearInterval(timer);
    };
  }, [driver]);

  return { driver, state };
}

type Shown = { text: string; action?: string; dismissable: boolean };

export function describeUpdate(platform: UpdateDriver['platform'], state: UpdateState): Shown | null {
  if (state.phase === 'none') return null;
  const { version } = state.offer;
  switch (state.phase) {
    case 'available':
      if (platform === 'windows') return null; // downloading in the background
      return platform === 'ios'
        ? { text: `TorWatch ${version} is ready in TestFlight`, action: 'Update', dismissable: true }
        : { text: `TorWatch ${version} is available`, action: 'Update', dismissable: true };
    case 'downloading':
      if (platform === 'windows') return null;
      return { text: `Downloading TorWatch ${version}…${state.percent != null ? ` ${Math.round(state.percent)}%` : ''}`, dismissable: false };
    case 'installing':
      return { text: `Tap Install to finish updating to ${version}`, action: 'Install', dismissable: true };
    case 'ready':
      return { text: `TorWatch ${version} is ready`, action: 'Restart now', dismissable: true };
    case 'failed':
      if (platform === 'windows') return null; // tried again on the next check
      return { text: `Update failed: ${state.message}`, action: 'Try again', dismissable: true };
  }
}

export function UpdateBanner({ stickTo = 'top-0' }: { stickTo?: string }) {
  const { driver, state } = useAppUpdate();
  const [dismissed, setDismissed] = useState(dismissedBuild);
  if (!driver) return null;
  const shown = describeUpdate(driver.platform, state);
  if (!shown || !('offer' in state)) return null;
  const { build } = state.offer;
  if (shown.dismissable && build <= dismissed && (state.phase === 'available' || state.phase === 'ready')) return null;

  return (
    <div className={`sticky ${stickTo} z-30`} role="status" aria-live="polite">
      <div className="flex items-center justify-center gap-3 bg-sky-500/15 py-1.5 pl-4 pr-1 text-sm text-sky-100">
        <span className="min-w-0 truncate">{shown.text}</span>
        {shown.action ? (
          <button
            type="button"
            onClick={() => void driver.apply()}
            className={`shrink-0 rounded-md bg-white px-3 py-1.5 text-sm font-medium text-black ${FOCUS_RING_CLASS}`}
          >
            {shown.action}
          </button>
        ) : null}
        {shown.dismissable ? (
          <button
            type="button"
            onClick={() => {
              dismissBuild(build);
              setDismissed(build);
            }}
            aria-label="Later"
            title="Later"
            className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-sky-100/70 hover:text-white ${FOCUS_RING_CLASS}`}
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        ) : null}
      </div>
    </div>
  );
}
