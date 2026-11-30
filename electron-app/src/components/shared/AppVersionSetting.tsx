// Settings › About: this app's version, and Check for updates on the apps
// that update themselves (lib/app-updates.ts).
import { useState } from 'react';
import { APP_BUILD, APP_VERSION } from '../../lib/app-build';
import { FOCUS_RING_CLASS } from '../../lib/design-tokens';
import { useAppUpdate } from './UpdateBanner';

export function AppVersionSetting() {
  const { driver, state } = useAppUpdate();
  const [checked, setChecked] = useState(false);
  const [checking, setChecking] = useState(false);
  const status = state.phase === 'none'
    ? checked ? 'Up to date' : null
    : state.phase === 'available' ? `${state.offer.version} is available`
      : state.phase === 'downloading' ? `Downloading ${state.offer.version}…`
        : state.phase === 'ready' ? `${state.offer.version} installs when TorWatch restarts`
          : state.phase === 'installing' ? `Installing ${state.offer.version}…`
            : `Update failed: ${state.message}`;
  const canApply = state.phase === 'available' || state.phase === 'ready' || state.phase === 'failed'
    || state.phase === 'installing';
  return (
    <section className="mt-10" aria-label="About TorWatch">
      <h2 className="type-secondary mb-2 text-left font-medium text-white/70">About</h2>
      <div className="flex min-h-12 w-full items-center gap-3 rounded-lg border border-white/[0.08] bg-white/[0.03] px-3.5 py-3 text-left">
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium text-white">TorWatch {APP_VERSION}</span>
          <span className="type-secondary block text-white/60">
            {status ?? (APP_BUILD > 0 ? `Build ${APP_BUILD}` : 'Local build: updates are off')}
          </span>
        </span>
        {driver ? (
          <button
            type="button"
            disabled={checking || state.phase === 'downloading'}
            onClick={() => {
              if (canApply && state.phase !== 'failed') {
                void driver.apply();
                return;
              }
              setChecking(true);
              void driver.check(true).finally(() => {
                setChecking(false);
                setChecked(true);
              });
            }}
            className={`shrink-0 rounded-lg border border-white/20 px-3.5 py-2 text-sm text-white/85 hover:border-white/40 disabled:opacity-40 ${FOCUS_RING_CLASS}`}
          >
            {checking ? 'Checking…'
              : state.phase === 'ready' ? 'Restart'
                : canApply && state.phase !== 'failed' ? 'Update' : 'Check for updates'}
          </button>
        ) : null}
      </div>
    </section>
  );
}
