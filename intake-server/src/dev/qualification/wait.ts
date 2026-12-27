import { clock, sleep } from '#/time/clock.ts'

/** Reads until `ready`, and says what was last read when it never is. */
export async function until<T>(
  what: string,
  read: () => Promise<T>,
  ready: (value: T) => boolean,
  { forMs = 120_000, everyMs = 500 }: { forMs?: number; everyMs?: number } = {},
): Promise<T> {
  const deadline = clock.now() + forMs
  for (;;) {
    const value = await read()
    if (ready(value)) {
      return value
    }
    if (clock.now() >= deadline) {
      throw new Error(`${what} never happened: ${JSON.stringify(value)?.slice(0, 1000)}`)
    }
    await sleep(everyMs)
  }
}
