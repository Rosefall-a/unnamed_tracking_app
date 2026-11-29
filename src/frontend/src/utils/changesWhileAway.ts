// A kept-alive library catching up when it comes back to the screen. Titles
// saved somewhere else meanwhile (their own page, an episode ticked off) are
// swapped in one by one from what that page already fetched, and the counts
// and ranks come back in one small request. Nothing else is read again, so
// coming back stays instant.
import { onDeactivated, type Ref } from "vue";

interface ChangeSource<T> {
  stamp(): number;
  since(stamp: number): string[];
  latest(id: string): T | undefined;
}

export function useChangesWhileAway<T extends { id: string }>(
  source: ChangeSource<T>,
  list: Ref<T[]>,
  handlers: {
    // counts and ranks only
    refreshMeta: () => void;
    // a title added elsewhere: where it goes depends on the tab, sort and
    // filters, so the loaded list is read again in place
    reload: () => void;
  },
): () => void {
  let seen = source.stamp();
  onDeactivated(() => {
    seen = source.stamp();
  });

  return function catchUp() {
    const ids = source.since(seen);
    seen = source.stamp();
    if (!ids.length) return;
    let added = false;
    for (const id of ids) {
      const latest = source.latest(id);
      const at = list.value.findIndex((t) => t.id === id);
      if (!latest) {
        if (at !== -1) list.value.splice(at, 1);
      } else if (at !== -1) {
        list.value[at] = latest;
      } else {
        added = true;
      }
    }
    if (added) handlers.reload();
    else handlers.refreshMeta();
  };
}
