// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  JUST_UPDATED,
  SYNC_INTERVAL,
  retryAt,
  startAutoSync,
  syncLabel,
} from "./sync-timing";
import { syncIssue, syncMessages } from "./sync-status";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("uses the reported cause and shows recovery until progress arrives", () => {
  for (const issue of [
    "offline",
    "server",
    "timeout",
    "auth",
    "tls",
    "unknown",
  ] as const) {
    const cause =
      issue === "unknown" ? "Неизвестный ответ IMAP" : syncMessages[issue];
    expect(syncIssue("oauth", cause)).toBe(issue);
    expect(
      syncLabel([], null, 0, { online: true, issues: [issue], accounts: 1 }),
    ).toBe(syncMessages[issue]);
  }
  expect(syncLabel([{ recovering: true }], null, 0)).toBe(
    "Восстанавливаем соединение…",
  );
  expect(
    syncLabel(
      [{ recovering: true, progress: { loaded: 0, total: 1 } }],
      null,
      0,
    ),
  ).toBe("Синхронизация… 0/1");
});

it("backs off before the regular interval without moving that interval", () => {
  const start = Date.now();
  let attempt = 1;
  let due = retryAt(attempt, start);
  const run = vi.fn(() => {
    due = ++attempt <= 2 ? retryAt(attempt, Date.now()) : Infinity;
    return true;
  });
  const scheduler = startAutoSync(run, () => due);
  scheduler.check();
  try {
    vi.advanceTimersByTime(14_999);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenLastCalledWith(false, false);
    vi.advanceTimersByTime(29_999);
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(SYNC_INTERVAL - 45_000);
    expect(run).toHaveBeenLastCalledWith(true, false);
    expect(retryAt(25, start)).toBe(start + SYNC_INTERVAL);
  } finally {
    scheduler.stop();
  }
});

it("checks every five minutes even while the document is hidden", () => {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  const run = vi.fn(() => true);
  const scheduler = startAutoSync(run);
  try {
    vi.advanceTimersByTime(SYNC_INTERVAL - 1);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(SYNC_INTERVAL);
    expect(run).toHaveBeenCalledTimes(2);
  } finally {
    scheduler.stop();
  }
  vi.advanceTimersByTime(SYNC_INTERVAL);
  window.dispatchEvent(new Event("online"));
  expect(run).toHaveBeenCalledTimes(2);
});

it("catches up once after sleep or reconnect and defers while another sync runs", () => {
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const run = vi
    .fn<() => boolean>()
    .mockReturnValueOnce(false)
    .mockReturnValue(true);
  const scheduler = startAutoSync(run);
  try {
    vi.setSystemTime(Date.now() + SYNC_INTERVAL * 3);
    window.dispatchEvent(new Event("focus"));
    expect(run).not.toHaveBeenCalled();
    online.mockReturnValue(true);
    window.dispatchEvent(new Event("online"));
    expect(run).toHaveBeenCalledTimes(1);
    scheduler.check();
    expect(run).toHaveBeenCalledTimes(2);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(run).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(SYNC_INTERVAL);
    expect(run).toHaveBeenCalledTimes(3);
  } finally {
    scheduler.stop();
  }
});

it("aggregates only known totals and stays active until the last job completes", () => {
  const now = Date.now();
  const first = {
    progress: { loaded: 2, total: 2 },
    outcome: "success" as const,
  };
  expect(syncLabel([first, {}], now, now)).toBe("Синхронизация…");
  expect(
    syncLabel([first, { progress: { loaded: 1, total: 23 } }], now, now),
  ).toBe("Синхронизация… 3/25");
  expect(syncLabel([{ progress: { loaded: 0, total: 0 } }], null, now)).toBe(
    "Синхронизация…",
  );
});

it("uses the real success time and distinguishes partial and total failures", () => {
  const success = new Date(2026, 10, 30, 20, 35).getTime();
  const failed = { outcome: "error" as const };
  expect(syncLabel([], null, success)).toBe("");
  expect(syncLabel([], success, success + JUST_UPDATED - 1)).toBe(
    "Обновлено только что",
  );
  expect(syncLabel([], success, success + JUST_UPDATED)).toBe(
    "Обновлено в 20:35",
  );
  expect(syncLabel([], success, success + 24 * 60 * 60_000)).toBe(
    "Обновлено 30.11.2026 в 20:35",
  );
  expect(
    syncLabel([failed, { outcome: "success" }], success, success, {
      online: true,
      issues: ["server"],
      accounts: 2,
    }),
  ).toBe("Не все аккаунты обновлены");
  expect(
    syncLabel([failed], success, success, {
      online: true,
      issues: ["unknown"],
      accounts: 1,
    }),
  ).toBe("Не удалось обновить почту");
});
