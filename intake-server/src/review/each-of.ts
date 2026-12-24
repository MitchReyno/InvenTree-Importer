const READS_AT_ONCE = 3

/** Runs `work` for each item, a few at a time, keeping the items' order in the results. */
export async function eachOf<T, R>(items: readonly T[], work: (item: T) => Promise<R>) {
  const results: R[] = []
  for (let offset = 0; offset < items.length; offset += READS_AT_ONCE) {
    results.push(...(await Promise.all(items.slice(offset, offset + READS_AT_ONCE).map(work))))
  }
  return results
}
