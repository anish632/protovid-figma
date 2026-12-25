// Stripe's autoPagingToArray refuses limits above 10,000, so asking for more
// throws before any request is sent. /api/revenue/summary asked for 100,000
// and failed on every call. This walks every page with no cap, so a big
// account is never silently cut off either.
interface AutoPagingList<T> {
  autoPagingEach(onItem: (item: T) => boolean | void | Promise<boolean | void>): Promise<void>;
}

export async function listAllStripe<T>(list: AutoPagingList<T>): Promise<T[]> {
  const items: T[] = [];
  await list.autoPagingEach(item => {
    items.push(item);
  });
  return items;
}
