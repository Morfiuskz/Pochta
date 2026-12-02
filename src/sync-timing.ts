export const SYNC_INTERVAL = 5 * 60_000;
export const JUST_UPDATED = 10_000;

export interface SyncProgress {
  loaded: number;
  total: number | null;
}

export interface SyncJob {
  progress?: SyncProgress;
  outcome?: "success" | "error";
}

export function syncLabel(
  jobs: SyncJob[],
  hasErrors: boolean,
  lastSuccess: number | null,
  now: number,
) {
  if (jobs.some((job) => !job.outcome)) {
    const progress = jobs.map((job) => job.progress);
    const total = progress.reduce((sum, item) => sum + (item?.total ?? 0), 0);
    const loaded = progress.reduce((sum, item) => sum + (item?.loaded ?? 0), 0);
    return total > 0 && progress.every((item) => item?.total != null)
      ? `Синхронизация… ${loaded}/${total}`
      : "Синхронизация…";
  }
  if (hasErrors)
    return jobs.length > 0 && jobs.every((job) => job.outcome === "error")
      ? "Не удалось обновить почту"
      : "Не все аккаунты обновлены";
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

export function startAutoSync(run: () => boolean) {
  let due = Date.now() + SYNC_INTERVAL;
  let timer: number;
  function check() {
    const now = Date.now();
    if (now >= due) {
      if (navigator.onLine === false || !run()) return;
      due = now + SYNC_INTERVAL;
    }
    window.clearTimeout(timer);
    timer = window.setTimeout(check, due - now);
  }
  timer = window.setTimeout(check, SYNC_INTERVAL);
  window.addEventListener("online", check);
  window.addEventListener("focus", check);
  document.addEventListener("visibilitychange", check);
  return {
    check,
    stop() {
      window.clearTimeout(timer);
      window.removeEventListener("online", check);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    },
  };
}
