// Windows downloads start-up: the phone's (mobile/main.tsx) — older
// downloads move to their show and episode, unfinished hand-offs continue,
// positions watched offline go to the server, and a server outage resumes.
import type { ConnectionConfig } from '../platform/contracts';

export function startDesktopDownloads(connection: ConnectionConfig): void {
  void import('../mobile/show-migration')
    .then(({ moveEntriesToShows }) => moveEntriesToShows())
    .catch((error: unknown) => console.warn('[Downloads] Moving downloads to their shows failed; retried next start.', error))
    .then(() => import('../mobile/refile-downloads'))
    .then(({ refileFromServer }) => refileFromServer(connection))
    .catch((error: unknown) => console.warn('[Downloads] Refiling downloads failed; retried next start.', error))
    .finally(() => {
      void import('../mobile/download-queue').then(({ resumePendingDownloads, keepPendingDownloadsMoving }) => {
        resumePendingDownloads();
        keepPendingDownloadsMoving();
      });
      void import('../mobile/offline-progress-sync').then(({ startOfflineProgressSync }) => startOfflineProgressSync(connection));
    });
  let wasDown = false;
  connection.subscribe((compat) => {
    const down = compat.status === 'unreachable';
    if (wasDown && compat.status === 'ready') {
      void import('../mobile/download-queue').then(({ resumeDownloadsAfterReconnect }) => resumeDownloadsAfterReconnect());
    }
    wasDown = down || (wasDown && compat.status === 'checking');
  });
}
