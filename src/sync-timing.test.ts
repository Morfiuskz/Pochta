// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  JUST_UPDATED,
  SYNC_INTERVAL,
  startAutoSync,
  syncLabel,
} from "./sync-timing";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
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
  expect(syncLabel([first, {}], false, now, now)).toBe("Синхронизация…");
  expect(
    syncLabel([first, { progress: { loaded: 1, total: 23 } }], false, now, now),
  ).toBe("Синхронизация… 3/25");
  expect(
    syncLabel([{ progress: { loaded: 0, total: 0 } }], false, null, now),
  ).toBe("Синхронизация…");
});

it("uses the real success time and distinguishes partial and total failures", () => {
  const success = new Date(2026, 10, 30, 20, 35).getTime();
  const failed = { outcome: "error" as const };
  expect(syncLabel([], false, null, success)).toBe("");
  expect(syncLabel([], false, success, success + JUST_UPDATED - 1)).toBe(
    "Обновлено только что",
  );
  expect(syncLabel([], false, success, success + JUST_UPDATED)).toBe(
    "Обновлено в 20:35",
  );
  expect(syncLabel([], false, success, success + 24 * 60 * 60_000)).toBe(
    "Обновлено 30.11.2026 в 20:35",
  );
  expect(
    syncLabel([failed, { outcome: "success" }], true, success, success),
  ).toBe("Не все аккаунты обновлены");
  expect(syncLabel([failed], true, success, success)).toBe(
    "Не удалось обновить почту",
  );
});
