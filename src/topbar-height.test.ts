import { expect, it } from "vitest";
import { fitTopbarHeight } from "./topbar-height";

it("keeps saved heights within the drag limits and restores defaults for missing or damaged values", () => {
  expect(fitTopbarHeight(106)).toBe(106);
  expect(fitTopbarHeight(56)).toBe(56);
  expect(fitTopbarHeight(130)).toBe(130);
  expect(fitTopbarHeight(16)).toBe(56);
  expect(fitTopbarHeight(200)).toBe(130);
  expect(fitTopbarHeight(Number.NaN)).toBe(77);
  expect(fitTopbarHeight(null)).toBe(77);
  expect(fitTopbarHeight("106")).toBe(77);
});
