// A keep-what-we-last-saw cache for library entities (movies, TV shows,
// anime). Every response that carries an entity is remembered here, so
// opening a title's page can draw it immediately from what the library
// list (or its last visit) already fetched, then quietly refresh it,
// instead of blanking to a loading state on every open.
export interface EntityCache<T extends { id: string }> {
  put(item: T): T;
  peek(id: string): T | undefined;
  remove(id: string): void;
  all(): T[];
  /** true once a full list has been loaded, so all() is complete */
  listLoaded(): boolean;
  markListLoaded(): void;
  /** a title was saved, added or removed (not just read) */
  noteChange(id: string): void;
  /** a counter that goes up with every noteChange */
  stamp(): number;
  /** the titles saved, added or removed after `stamp` */
  changedSince(stamp: number): string[];
}

export function createEntityCache<T extends { id: string }>(): EntityCache<T> {
  const map = new Map<string, T>();
  let loaded = false;
  // id -> the stamp of its last save, so a library that was away can pick up
  // just the titles that changed instead of reading everything again
  const changes = new Map<string, number>();
  let clock = 0;
  return {
    put(item) {
      map.set(item.id, item);
      return item;
    },
    peek: (id) => map.get(id),
    remove: (id) => void map.delete(id),
    all: () => [...map.values()],
    listLoaded: () => loaded,
    markListLoaded: () => {
      loaded = true;
    },
    noteChange: (id) => void changes.set(id, ++clock),
    stamp: () => clock,
    changedSince: (stamp) =>
      [...changes].filter(([, at]) => at > stamp).map(([id]) => id),
  };
}
