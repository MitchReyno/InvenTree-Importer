import { describe, expect, it } from 'vitest'
import { runs } from '@invimport/test-kit'
import type { SessionHistoryDto, SessionHistoryEntryDto } from '@invimport/contracts'
import { chat, history } from '#/test/session-history'
import {
  joinNewest,
  needsRange,
  reachOf,
  readRange,
  shownHistory,
  type NewestRead,
  type RangeRead,
} from './history-range'
import type { HeldHistory } from './session-history'

const PAGE = 3

/**
 * A session's rows, paged as `readSessionHistory` in intake-server/src/agents/tools/history.service.ts
 * does: `before` only while older rows remain, where each page ends, and whether it is full.
 */
class Server {
  rows: SessionHistoryEntryDto[] = []
  reads = 0
  #next = 0

  add(minute: number) {
    this.#next += 1
    this.rows.push(chat(this.#next, minute, `Row ${this.#next}`))
    this.rows.sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id))
  }

  readonly page = async (before?: string): Promise<SessionHistoryDto> => {
    this.reads += 1
    const [beforeAt, beforeId] = before ? atob(before).split('|') : []
    const rest = before
      ? this.rows.filter((row) => row.at < beforeAt || (row.at === beforeAt && row.id < beforeId))
      : this.rows
    const entries = rest.slice(0, PAGE)
    const oldest = entries.at(-1)
    const bottom = oldest ? btoa(`${oldest.at}|${oldest.id}`).replaceAll('=', '') : before

    return history(entries, {
      ...(rest.length > PAGE ? { before: bottom } : {}),
      ...(bottom ? { bottom_cursor: bottom } : {}),
      page_full: entries.length === PAGE,
    })
  }
}

const words = (held: HeldHistory | undefined) => held?.entries.map(({ summary }) => summary)

function sessionOf(rows: number) {
  const server = new Server()
  for (let minute = 10; minute < 10 + rows; minute += 1) {
    server.add(minute)
  }

  return server
}

describe('reading a range of a session’s history', () => {
  it('reads down to an entry, and one page more when asked', async () => {
    const server = sessionOf(12)
    const through = server.rows[4]
    const range = await readRange(server.page, 1, { through, further: false })
    expect(range.entries).toEqual(server.rows.slice(0, 6))
    expect(server.reads).toBe(2)

    const further = await readRange(server.page, 2, { through, further: true })
    expect(further.entries).toEqual(server.rows.slice(0, 9))
    expect([further.before, further.readOrder]).toEqual([further.below, 2])
  })

  it('stops where an entry was when it has gone, and at the start of the session', async () => {
    const server = sessionOf(12)
    const [gone] = server.rows.splice(4, 1)
    const range = await readRange(server.page, 1, { through: gone, further: false })
    expect(range.entries).toEqual(server.rows.slice(0, 6))

    const whole = await readRange(sessionOf(4).page, 1, { through: undefined, further: true })
    expect([whole.entries.length, whole.before, whole.below]).toEqual([4, undefined, undefined])
  })

  it('fails rather than read for ever when a page leads back to itself', async () => {
    const stuck = async () => history([chat(5, 50, 'Same page')], { before: 'same' })

    await expect(
      readRange(stuck, 1, { through: chat(1, 10, 'Never reached'), further: false }),
    ).rejects.toThrow('history_page_did_not_advance')
  })

  it('looks below a full last page only when asked', async () => {
    const server = sessionOf(PAGE)
    const range = await readRange(server.page, 1, { through: undefined, further: false })
    expect([server.reads, range.before]).toEqual([1, undefined])
    expect(range.below).toBeDefined()

    // A row older than everything shown, saved late.
    server.add(1)
    const further = await readRange(server.page, 2, { through: undefined, further: true })
    expect(further.entries).toEqual(server.rows)
    expect(further.below).toBeUndefined()
  })
})

describe('the history shown', () => {
  const newestRead = async (server: Server, order: number, held?: NewestRead, range?: RangeRead) =>
    joinNewest(await server.page(), order, held, range)

  it('is the later of the two reads, over what the range holds below it', async () => {
    const server = sessionOf(6)
    const newest = await newestRead(server, 1)
    expect(needsRange(newest, undefined)).toBe(false)

    const range = await readRange(server.page, 2, { through: server.rows[5], further: false })
    expect(shownHistory(newest, range)).toBe(range)
    expect(needsRange(newest, range)).toBe(true)

    server.add(30)
    const later = await newestRead(server, 3, newest, range)
    expect(shownHistory(later, range)?.entries).toEqual(server.rows)
  })

  it('keeps older entries while new rows arrive a few at a time past the range', async () => {
    const server = sessionOf(6)
    let newest = await newestRead(server, 1)
    const range = await readRange(server.page, 2, { through: server.rows[5], further: false })
    for (let order = 3; order < 9; order += 1) {
      server.add(40 + order)
      newest = await newestRead(server, order, newest, range)
      expect(shownHistory(newest, range)?.entries).toEqual(server.rows)
    }
  })

  it('reads down again to what a burst of new rows had to drop', async () => {
    const server = sessionOf(6)
    const first = await newestRead(server, 1)
    const range = await readRange(server.page, 2, { through: server.rows[5], further: false })
    for (let minute = 40; minute < 48; minute += 1) {
      server.add(minute)
    }
    const newest = await newestRead(server, 3, first, range)
    expect(shownHistory(newest, range)?.entries).toEqual(server.rows.slice(0, PAGE))
    expect(needsRange(newest, range)).toBe(true)
    const again = await readRange(server.page, 4, {
      through: reachOf(newest, range),
      further: false,
    })
    expect(shownHistory(newest, again)?.entries).toEqual(server.rows)
  })

  it('reads down again to the start of a session that had fitted one page', async () => {
    const server = sessionOf(2)
    const first = await newestRead(server, 1)
    for (let minute = 40; minute < 44; minute += 1) {
      server.add(minute)
    }
    const newest = await newestRead(server, 2, first)
    expect(needsRange(newest, undefined)).toBe(true)
    const range = await readRange(server.page, 3, {
      through: reachOf(newest, undefined),
      further: false,
    })
    expect(shownHistory(newest, range)?.entries).toEqual(server.rows)
  })

  it('reads down to the last of several rows saved together', async () => {
    const server = new Server()
    for (const minute of [1, 1, 1, 1, 9]) {
      server.add(minute)
    }
    const first = await newestRead(server, 1)
    const range = await readRange(server.page, 2, { through: undefined, further: true })
    const newest = await newestRead(server, 3, first, range)
    expect(reachOf(newest, range)?.id).toBe(server.rows.at(-1)!.id)
  })

  it('keeps reading a late row found below a page that had nothing older', async () => {
    const server = sessionOf(PAGE)
    const newest = await newestRead(server, 1)
    server.add(1)
    const range = await readRange(server.page, 2, {
      through: reachOf(newest, undefined),
      further: true,
    })
    expect(shownHistory(newest, range)?.entries).toEqual(server.rows)
    expect(needsRange(newest, range)).toBe(true)
    // A newer page with nothing older is the whole history again.
    server.rows.splice(1)
    expect(needsRange(await newestRead(server, 3, newest, range), range)).toBe(false)
  })

  it('goes on from the newest page when a late row below it leaves nothing else held', async () => {
    const server = sessionOf(PAGE - 1)
    const first = await newestRead(server, 1)
    server.add(40)
    server.add(1)
    const newest = await newestRead(server, 2, first)
    expect(newest.before).toBeDefined()
    expect(newest.below).toBe(newest.before)
  })

  it('never has a gap, and matches the session once both reads follow the last change', async () => {
    for (let seed = 1; seed <= runs('frontend/session-history'); seed += 1) {
      let state = seed

      const random = (below: number) => {
        state = (state * 1_103_515_245 + 12_345) % 2_147_483_648
        return Math.floor((state / 2_147_483_648) * below)
      }

      const server = sessionOf(1 + random(8))
      const log: string[] = []
      let minute = 30
      let order = 1
      let newest = await newestRead(server, order)
      let range: RangeRead | undefined
      let oldest = newest.entries.at(-1)!.at

      const readBelow = async (further: boolean) => {
        order += 1
        const started = order
        const through = reachOf(newest, range)
        range = await readRange(
          async (before) => {
            // A row lands between two pages of one read.
            if (before && random(4) === 0) {
              server.add((minute += 1))
            }
            return server.page(before)
          },
          started,
          { through, further },
        )
      }

      const steps: Record<string, () => unknown> = {
        add: () => server.add((minute += 1)),
        late: () => server.add(1 + random(minute)),
        newest: async () => (newest = await newestRead(server, (order += 1), newest, range)),
        refresh: () => readBelow(false),
        older: () => readBelow(true),
      }
      for (let step = 0; step < 25; step += 1) {
        const name = Object.keys(steps)[random(5)]
        log.push(name)
        const before = shownHistory(newest, range)
        await steps[name]()
        const shown = shownHistory(newest, range)!
        const where = `seed ${seed}: ${log.join(' ')}`
        const last = shown.entries.at(-1)!.at
        oldest = last < oldest ? last : oldest
        const ids = shown.entries.map(({ id }) => id)
        expect(new Set(ids).size, where).toBe(ids.length)
        const times = shown.entries.map(({ at }) => at)
        expect(times, where).toEqual([...times].sort().reverse())
        // What shows from below the newest page is always being kept up to date.
        const own = newest.page.entries.some(({ id }) => id === ids.at(-1))
        expect(own || needsRange(newest, range), where).toBe(true)
        // Reading below never takes away what was shown.
        if (name === 'refresh' || name === 'older') {
          expect(ids, where).toEqual(expect.arrayContaining(before!.entries.map(({ id }) => id)))
        }
      }
      newest = await newestRead(server, (order += 1), newest, range)
      const through = reachOf(newest, range)
      range = await readRange(server.page, (order += 1), { through, further: false })
      const shown = shownHistory(newest, range)
      // However much arrived between reads, it goes down to the oldest entry it ever showed.
      expect(shown!.entries.at(-1)!.at <= oldest, `seed ${seed}: ${log.join(' ')}`).toBe(true)
      expect(words(shown), `seed ${seed}: ${log.join(' ')}`).toEqual(
        server.rows.slice(0, shown!.entries.length).map(({ summary }) => summary),
      )
    }
  })
})
