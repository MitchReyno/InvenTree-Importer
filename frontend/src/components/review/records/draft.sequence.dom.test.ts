import { act, renderHook } from '@testing-library/react'
import { executedTuples, fullCorpus, runs } from '@invimport/test-kit'
import { expect, test, vi } from 'vitest'
import { useFieldDraft } from './draft'

/*
 * Checked over random orders of picks, their reads ending, typing, other operators' saves, and the
 * operator's own, Keep mine and taking the new value:
 *
 * 1. While a pick is read, and once it fails or is given up, the field shows what it did when the
 *    pick was made, or what was typed.
 * 2. A save never replaces a value the operator was not shown.
 * 3. A pick being read, and an edit not saved, are always reported as unsaved.
 */

const HARNESS = 'frontend/picks-during-changes'
const STEPS = 30

type Sourcing = { company: string; code: string }

const generator = (seed: number) => {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = Math.imul(state ^ (state >>> 15), state | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

async function run(seed: number) {
  const random = generator(seed)
  const trace: string[] = []
  const report = vi.fn<(dirty: boolean) => void>()
  let count = 0
  let saved: Sourcing = { company: 'A', code: 'X' }
  /** What the server holds, which the page reads later. */
  let server = saved
  const { result, rerender, unmount } = renderHook(() => useFieldDraft<Sourcing>(saved, report))
  /** Every saved value the operator has been shown, in the field or beside Keep mine. */
  const shown = new Set([JSON.stringify(saved)])

  const draft = () => result.current

  const next = (name: string) => `${name}${(count += 1)}`

  const steps: Record<string, { when: () => boolean; do: () => Promise<void> | void }> = {
    pick: { when: () => !draft().reading, do: () => act(() => draft().setReading(true)) },
    found: {
      when: () => draft().reading,
      do: () =>
        // As `CataloguePicker` gives its answer: the choice first, then the end of the read.
        act(() => {
          draft().setValue({ ...draft().value, company: next('C') })
          draft().setReading(false)
        }),
    },
    unread: { when: () => draft().reading, do: () => act(() => draft().setReading(false)) },
    type: {
      when: () => true,
      do: () => act(() => draft().setValue({ ...draft().value, code: next('T') })),
    },
    others: {
      when: () => true,
      do: () => {
        server = { company: next('O'), code: next('P') }
      },
    },
    // Another operator makes the same edit.
    same: {
      when: () => draft().dirty,
      do: () => {
        server = draft().value
      },
    },
    refresh: {
      when: () => saved !== server,
      do: () => {
        saved = server
        rerender()
      },
    },
    // Typed by hand, so it can match what another operator just saved.
    match: {
      when: () => draft().value.company === saved.company,
      do: () => act(() => draft().setValue(saved)),
    },
    keep: { when: () => draft().changed && !draft().reading, do: () => act(() => draft().keep()) },
    take: { when: () => draft().changed && !draft().reading, do: () => act(() => draft().reset()) },
    save: {
      when: () => draft().dirty && !draft().changed && !draft().reading,
      do: async () => {
        const answered = random() < 0.7
        await act(() =>
          draft().save(async (value, base) => {
            expect(shown.has(JSON.stringify(base)), 'a value never shown was replaced').toBe(true)
            // The server compares the base with what it holds, and refuses another.
            if (JSON.stringify(base) !== JSON.stringify(server)) {
              return false
            }
            server = value
            shown.add(JSON.stringify(value))
            return answered
          }),
        )
      },
    },
  }

  for (let step = 0; step < STEPS; step += 1) {
    const open = Object.entries(steps).filter(([, { when }]) => when())
    const [name, { do: take }] = open[Math.floor(random() * open.length)]!
    trace.push(name)
    const before = draft().value
    try {
      await take()
      if (name === 'unread' || (draft().reading && name !== 'type' && name !== 'match')) {
        expect(draft().value).toEqual(before)
      }
      shown.add(JSON.stringify(draft().changed ? saved : draft().value))
      if (draft().reading && name === 'type') {
        expect(draft().value.code).toBe(`T${count}`)
      }
      if (name === 'match') {
        expect(draft().value).toEqual(saved)
      }
      expect(report).toHaveBeenLastCalledWith(draft().dirty || draft().reading)
    } catch (error) {
      throw new Error(`seed ${seed} failed after: ${trace.join(', ')}`, { cause: error })
    }
  }
  unmount()
  return trace
}

test('a pick never saves over a value the operator was not shown', async () => {
  const taken = new Set<string>()
  const executed = executedTuples(HARNESS, 'default')
  for (let seed = 1; seed <= runs(HARNESS); seed += 1) {
    executed.add(seed, STEPS)
    for (const name of await run(seed)) {
      taken.add(name)
    }
  }
  if (fullCorpus()) {
    expect(taken.size).toBe(11)
  }
  executed.report()
})
