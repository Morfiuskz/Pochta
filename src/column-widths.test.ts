import { expect, it } from "vitest";
import {
  DEFAULT_COLUMN_WIDTHS,
  fitColumnWidth,
  fitColumnWidths,
} from "./column-widths";

it("fits saved widths at each window size without losing the original preference", () => {
  const preferred = { sidebar: 325, messageList: 640 };
  for (const width of [1024, 1280, 1440, 1920]) {
    const fitted = fitColumnWidths(preferred, width);
    expect(fitted.sidebar).toBeGreaterThanOrEqual(190);
    expect(fitted.messageList).toBeGreaterThanOrEqual(300);
    expect(
      width - fitted.sidebar - fitted.messageList - 12,
    ).toBeGreaterThanOrEqual(380);
  }
  expect(fitColumnWidths(preferred, 1920)).toEqual(preferred);
});

it("keeps every panel usable when dragging either divider to its limits", () => {
  const widths = fitColumnWidths(DEFAULT_COLUMN_WIDTHS, 1024);
  expect(fitColumnWidth("sidebar", -100, widths, 1024)).toBe(190);
  expect(fitColumnWidth("sidebar", 900, widths, 1024)).toBe(273);
  expect(fitColumnWidth("messageList", -100, widths, 1024)).toBe(300);
  expect(fitColumnWidth("messageList", 900, widths, 1024)).toBe(386);
});
