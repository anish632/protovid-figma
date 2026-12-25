// Stripe's autoPagingToArray refuses limits above 10,000, so asking for more
// throws before any request is sent. /api/revenue/summary asked for 100,000
// and failed on every call. These walk every page with no cap, so a big
// account is never silently cut off either.
interface AutoPagingList<T> {
  autoPagingEach(onItem: (item: T) => boolean | void | Promise<boolean | void>): Promise<void>;
}

/**
 * Calls `onItem` for every item, one page at a time, keeping nothing. An
 * async `onItem` is awaited before the next item, and its errors propagate.
 */
export async function forEachStripe<T>(list: AutoPagingList<T>, onItem: (item: T) => void | Promise<void>): Promise<void> {
  await list.autoPagingEach(async item => {
    await onItem(item);
  });
}

/** Every item as an array. Prefer forEachStripe when totals are enough. */
export async function listAllStripe<T>(list: AutoPagingList<T>): Promise<T[]> {
  const items: T[] = [];
  await forEachStripe(list, item => { items.push(item); });
  return items;
}
