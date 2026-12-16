import { syncMessages, type SyncIssue } from "./sync-status";

export const SYNC_INTERVAL = 5 * 60_000;
export const JUST_UPDATED = 10_000;

export interface SyncProgress {
  loaded: number;
  total: number | null;
}

export interface SyncJob {
  progress?: SyncProgress;
  outcome?: "success" | "error";
  recovering?: boolean;
}

export function retryAt(failures: number, now: number) {
  return now + Math.min(SYNC_INTERVAL, 15_000 * 2 ** (failures - 1));
}

export function syncLabel(
  jobs: SyncJob[],
  lastSuccess: number | null,
  now: number,
  connection = { online: true, issues: [] as SyncIssue[], accounts: 0 },
) {
  if (!connection.online && connection.accounts) return syncMessages.offline;
  if (jobs.some((job) => !job.outcome)) {
    const active = jobs.filter((job) => !job.outcome);
    if (active.every((job) => job.recovering && !job.progress)) {
      return "Восстанавливаем соединение…";
    }
    const progress = jobs.map((job) => job.progress);
    const total = progress.reduce((sum, item) => sum + (item?.total ?? 0), 0);
    const loaded = progress.reduce((sum, item) => sum + (item?.loaded ?? 0), 0);
    return total > 0 && progress.every((item) => item?.total != null)
      ? `Синхронизация… ${loaded}/${total}`
      : "Синхронизация…";
  }
  if (connection.issues.length) {
    const { issues, accounts } = connection;
    if (issues.length < accounts) return "Не все аккаунты обновлены";
    return issues.every((issue) => issue === issues[0])
      ? syncMessages[issues[0]]
      : syncMessages.unknown;
  }
  if (lastSuccess === null) return "";
  if (now - lastSuccess < JUST_UPDATED) return "Обновлено только что";
  const date = new Date(lastSuccess);
  const time = date.toLocaleTimeString("ru-RU", {
    hour: "2-digit",
    minute: "2-digit",
  });
  return date.toDateString() === new Date(now).toDateString()
    ? `Обновлено в ${time}`
    : `Обновлено ${date.toLocaleDateString("ru-RU")} в ${time}`;
}

export function startAutoSync(
  run: (regular: boolean, reconnect: boolean) => boolean,
  nextRetry: () => number = () => Infinity,
) {
  let due = Date.now() + SYNC_INTERVAL;
  let timer: number;
  let reconnect = false;
  function check() {
    window.clearTimeout(timer);
    if (navigator.onLine === false) return;
    const now = Date.now();
    if (reconnect || now >= Math.min(due, nextRetry())) {
      const regular = now >= due;
      if (!run(regular, reconnect)) {
        timer = window.setTimeout(check, 15_000);
        return;
      }
      if (regular || reconnect) due = now + SYNC_INTERVAL;
      reconnect = false;
    }
    timer = window.setTimeout(
      check,
      Math.max(0, Math.min(due, nextRetry()) - now),
    );
  }
  function online() {
    reconnect = true;
    check();
  }
  timer = window.setTimeout(check, SYNC_INTERVAL);
  window.addEventListener("online", online);
  window.addEventListener("offline", check);
  window.addEventListener("focus", check);
  document.addEventListener("visibilitychange", check);
  return {
    check,
    stop() {
      window.clearTimeout(timer);
      window.removeEventListener("online", online);
      window.removeEventListener("offline", check);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    },
  };
}
