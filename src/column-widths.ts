export const DEFAULT_COLUMN_WIDTHS = { sidebar: 246, messageList: 359 };
export type ColumnWidths = typeof DEFAULT_COLUMN_WIDTHS;
export type ResizableColumn = keyof ColumnWidths;

const limits = {
  sidebar: { min: 190, max: 340 },
  messageList: { min: 300, max: 700 },
};
// Keep these minima in sync with the CSS panels and separators.
const reservedWidth = 380 + 12;
const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(value, max));

export function columnLimits(
  column: ResizableColumn,
  widths: ColumnWidths,
  windowWidth: number,
) {
  const other = column === "sidebar" ? "messageList" : "sidebar";
  const { min, max } = limits[column];
  return {
    min,
    max: Math.max(
      min,
      Math.min(max, windowWidth - reservedWidth - widths[other]),
    ),
  };
}

export function fitColumnWidths(
  widths: ColumnWidths,
  windowWidth: number,
): ColumnWidths {
  const sidebarLimits = columnLimits(
    "sidebar",
    { ...widths, messageList: limits.messageList.min },
    windowWidth,
  );
  const sidebar = clamp(widths.sidebar, sidebarLimits.min, sidebarLimits.max);
  const listLimits = columnLimits(
    "messageList",
    { ...widths, sidebar },
    windowWidth,
  );
  return {
    sidebar,
    messageList: clamp(widths.messageList, listLimits.min, listLimits.max),
  };
}

export function fitColumnWidth(
  column: ResizableColumn,
  value: number,
  widths: ColumnWidths,
  windowWidth: number,
) {
  const { min, max } = columnLimits(column, widths, windowWidth);
  return clamp(value, min, max);
}
