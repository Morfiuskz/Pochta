export const DEFAULT_TOPBAR_HEIGHT = 77;
export const MIN_TOPBAR_HEIGHT = 56;
export const MAX_TOPBAR_HEIGHT = 130;

export function fitTopbarHeight(value: unknown) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(
        MAX_TOPBAR_HEIGHT,
        Math.max(MIN_TOPBAR_HEIGHT, Math.round(value)),
      )
    : DEFAULT_TOPBAR_HEIGHT;
}
