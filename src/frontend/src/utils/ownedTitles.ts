// Is a search result already in the library? Matched by a provider's id when
// both sides have one, otherwise by name and year.

export interface OwnedTitle {
  id: string;
  titles: string[];
  year: string | null;
  // the status as it is shown ("Completed")
  status: string;
  score: number | null;
  // "anilist:21", "mal:5114", "tvmaze:82"
  ids: string[];
}

export interface OwnedMatch {
  // "maybe" when the name fits but the year is missing or a year out
  sure: boolean;
  item: OwnedTitle;
}

// "Fate/Zero" and "Fate Zero" are the same name; sequel numbers and letters of
// any language are kept
export const plainTitle = (text: string) =>
  text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

const namespace = (id: string) => id.slice(0, id.indexOf(":"));

// the same title, a different one, or no id both sides have
function compareIds(a: string[], b: string[]): boolean | null {
  let known: boolean | null = null;
  for (const id of a) {
    for (const other of b) {
      if (id === other) return true;
      if (namespace(id) === namespace(other)) known = false;
    }
  }
  return known;
}

export function matchOwned(
  owned: OwnedTitle[],
  wanted: { title: string; year: string | null; ids?: string[] },
): OwnedMatch | null {
  const name = plainTitle(wanted.title);
  let maybe: OwnedTitle | null = null;
  let byName: OwnedTitle | null = null;
  for (const item of owned) {
    const same = compareIds(wanted.ids ?? [], item.ids);
    if (same) return { sure: true, item };
    // a provider that knows both says they are two titles with one name
    if (same === false) continue;
    if (!name || !item.titles.some((t) => plainTitle(t) === name)) continue;
    if (wanted.year && item.year) {
      const apart = Math.abs(Number(wanted.year) - Number(item.year));
      if (apart === 0) byName ??= item;
      // providers can disagree by a year (festival and cinema dates)
      else if (apart === 1) maybe ??= item;
    } else maybe ??= item;
  }
  if (byName) return { sure: true, item: byName };
  return maybe ? { sure: false, item: maybe } : null;
}
