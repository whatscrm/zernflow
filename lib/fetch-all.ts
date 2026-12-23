const PAGE = 1000;
const MAX_PAGES = 50;

/**
 * Loads every row of a query. Supabase returns at most 1,000 rows per request,
 * silently, so counting what one request returns gives too low a number.
 *
 * `build` must return a freshly built, stably ordered query each time.
 */
export async function fetchAll<T>(
  build: () => {
    range(from: number, to: number): PromiseLike<{ data: T[] | null; error: unknown }>;
  }
): Promise<{ data: T[] }> {
  const rows: T[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const { data, error } = await build().range(rows.length, rows.length + PAGE - 1);
    if (error || !data?.length) break;
    rows.push(...data);
    if (data.length < PAGE) break;
  }
  return { data: rows };
}
