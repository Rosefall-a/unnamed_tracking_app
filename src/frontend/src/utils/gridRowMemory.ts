// The games grid is rebuilt each time you come back to it, and its virtual
// list only knows a row's height once that row is drawn. Starting from a
// guess put Back at the wrong spot, then pulled the page as real rows were
// measured. A row's real height is kept for the browser tab (so a reload
// keeps it too) and the next visit starts from it. Keyed by card size and
// column count, which change it.
const KEY = "gridRowHeights";
const heights = new Map<string, number>(readStored());

function readStored(): [string, number][] {
  try {
    const raw = sessionStorage.getItem(KEY);
    return raw ? (Object.entries(JSON.parse(raw)) as [string, number][]) : [];
  } catch {
    return [];
  }
}

export function rememberedRowHeight(layout: string): number | undefined {
  return heights.get(layout);
}

export function rememberRowHeight(layout: string, height: number): void {
  const rounded = Math.round(height);
  if (rounded <= 0 || heights.get(layout) === rounded) return;
  heights.set(layout, rounded);
  try {
    sessionStorage.setItem(KEY, JSON.stringify(Object.fromEntries(heights)));
  } catch {
    // storage full or blocked: the memory still lasts for this page
  }
}
