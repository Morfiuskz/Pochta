// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { holidayEnabled, useHoliday } from "./holiday";

it("includes the local calendar boundaries and respects manual choices", () => {
  expect(holidayEnabled(new Date(2026, 10, 30, 23, 59), null)).toBe(false);
  expect(holidayEnabled(new Date(2026, 11, 1), null)).toBe(true);
  expect(holidayEnabled(new Date(2027, 0, 14, 23, 59), null)).toBe(true);
  expect(holidayEnabled(new Date(2027, 0, 15), null)).toBe(false);
  expect(holidayEnabled(new Date(2027, 5, 1), true)).toBe(true);
  expect(holidayEnabled(new Date(2026, 11, 25), false)).toBe(false);
});

it("persists a manual change across mounts and pauses when hidden", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const host = document.createElement("div");
  const root = createRoot(host);
  function Probe() {
    const { enabled, change, visible } = useHoliday();
    return (
      <button onClick={() => change(true)}>
        {enabled ? (visible ? "on" : "paused") : "off"}
      </button>
    );
  }
  try {
    await act(async () => root.render(<Probe key="first" />));
    await act(async () => host.querySelector("button")!.click());
    await act(async () => root.render(<Probe key="restart" />));
    expect(localStorage.getItem("pochta.holiday")).toBe("on");
    expect(host.textContent).toBe("on");
    hidden.mockReturnValue(true);
    await act(async () =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    expect(host.textContent).toBe("paused");
  } finally {
    await act(async () => root.unmount());
    localStorage.removeItem("pochta.holiday");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
