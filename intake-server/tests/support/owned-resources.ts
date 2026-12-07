/** Releases a test's resources once it ends. */
export type Own = (release: () => Promise<void>) => void

/**
 * Releases each owned resource in reverse order of acquisition once the test ends, so a worker
 * stops before the database it uses is dropped. `t.after` hooks run in registration order, so a
 * fixture registered with its own hook is disposed before anything acquired after it.
 */
export function ownedResources(t: { after: (fn: () => Promise<void>) => void }): Own {
  const releases: (() => Promise<void>)[] = []
  t.after(async () => {
    // A release that fails (a worker whose exit isn't confirmed) keeps everything acquired
    // before it, such as the database that worker may still use, and the test reports it.
    const ordered = releases.reverse()
    for (const [index, release] of ordered.entries()) {
      try {
        await release()
      } catch (error) {
        throw new Error(
          `test_cleanup_stopped: ${ordered.length - index - 1} earlier resources kept`,
          {
            cause: error,
          },
        )
      }
    }
  })
  return (release) => {
    releases.push(release)
  }
}
