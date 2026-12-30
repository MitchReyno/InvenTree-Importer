import { act, cleanup, fireEvent, screen, within } from '@testing-library/react'
import { executedTuples, runs } from '@invimport/test-kit'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { liveBatchServer, openLiveBatch, settle, type ReadName } from '#/test/live-batch'
import { a } from '#/test/operator-review'

/*
 * Checked over random sequences of an agent's new lots, archiving elsewhere, saves, live hints, reads landing late or
 * failing, a lost live channel, tab changes and remounts, on the server `live-batch.tsx` models:
 *
 * 1. What the operator typed stays on screen until it is saved or discarded.
 * 2. Once every read can land, no read is left waiting and nothing still says one failed.
 * 3. With nothing unsaved the page shows the newest lots, and says nothing changed elsewhere.
 * 4. A change held back by a Review draft, or on Changes, is announced until it is loaded.
 */

const STEPS = 24
const HARNESS = 'frontend/batch-order'
const REVIEW = `review/lots/${a}`
const EXAMINE = 'processing/examine'
const TABS = ['processing/overview', EXAMINE, REVIEW, 'capture', 'changes/ready'] as const
const READS: readonly ReadName[] = ['capture', 'review', 'manual', 'processing']

const generator = (seed: number) => {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const noted = () =>
  screen.queryAllByText(/changed in another client|operator review is unavailable or changed/)

const failed = () => screen.queryAllByText(/Couldn’t load the latest values/)

async function sequence(seed: number) {
  const random = generator(seed)

  const pick = <T,>(values: readonly T[]) => values[Math.floor(random() * values.length)]!

  const server = liveBatchServer()
  let tab: (typeof TABS)[number] = pick(TABS)
  const log = [`open ${tab}`]
  const page = openLiveBatch(server, tab)
  let typed: { value: string } | undefined
  let count = 0
  /** The revision the page last settled on with nothing held back. */
  let settledAt: string | undefined
  let saves = 0

  /** The one form each tab's typing goes into, and what the server has saved from it. */
  const FORMS = {
    [REVIEW]: {
      open: 'Edit lot values',
      label: 'Exact pieces',
      save: 'Save lot values',
      discard: 'Discard lot edits',
      saved: () => server.quantityOf(a),
    },
    [EXAMINE]: {
      open: 'Edit readings',
      label: /^Marking 1 for .*Packet A$/,
      save: /^Save readings for .*Packet A$/,
      discard: 'Discard',
      saved: () => server.markingOf(a),
    },
    'processing/overview': {
      open: undefined,
      label: /Instructions for the whole batch/,
      save: 'Save instructions',
      discard: 'Discard changes',
      saved: () => server.text(),
    },
  }

  const form = () => (tab in FORMS ? FORMS[tab as keyof typeof FORMS] : undefined)

  const field = () => {
    const label = form()?.label
    return label ? screen.queryByLabelText<HTMLInputElement>(label) : null
  }

  /** Whether the server has what was typed, so its form may follow the batch again. */
  const saved = () => typed !== undefined && form()?.saved() === typed.value

  const press = (name: string | RegExp) => {
    const button = screen.queryByRole<HTMLButtonElement>('button', { name })
    if (button && !button.disabled) {
      fireEvent.click(button)
      return true
    }
    return false
  }

  const discard = () => press(form()?.discard ?? '')

  function check() {
    if (saved()) {
      saves += 1
      typed = undefined
    }
    if (typed) {
      expect(field()?.value, 'what was typed').toBe(typed.value)
    }
  }

  /** Lets every reply land, then checks what the page has settled on, live updates or not. */
  async function quiet() {
    server.hold(false)
    server.landAll()
    await settle(12_000)
    check()
    expect(server.held(), 'reads left waiting').toEqual([])
    expect(failed(), 'failed read').toEqual([])
    const changed = server.revision() !== settledAt
    const inUse = server.lots().filter((lot) => !lot.retired)
    const lots = `${inUse.length} lots`
    const shown = screen.queryAllByText(new RegExp(`\\b${lots}`)).length > 0
    if (tab === EXAMINE) {
      const formed = within(screen.getByLabelText('Lots formed'))
      expect(formed.getByText(String(inUse.length)), 'lots formed').toBeInTheDocument()
    }
    if ((typed && tab === REVIEW) || tab === 'changes/ready') {
      if (!shown) {
        expect(noted(), 'a change held back is announced').not.toEqual([])
      }
      if (!changed) {
        expect(noted(), 'nothing changed to announce').toEqual([])
      }
    } else {
      expect(shown, lots).toBe(true)
      expect(noted(), 'nothing is held back').toEqual([])
    }
    if (!noted().length) {
      settledAt = server.revision()
    }
  }

  const events: Record<string, () => Promise<void> | void> = {
    quiet,
    lot: () => act(async () => server.agentAddsLot()),
    lots: () =>
      act(async () =>
        server.together(() => {
          server.agentAddsLot()
          server.agentAddsLot()
        }),
      ),
    archive: () => act(async () => server.archivedElsewhere(!server.archived())),
    hold: () => server.hold(true),
    release: async () => {
      server.hold(false)
      server.landAll()
    },
    land: async () => {
      const waiting = server.held()
      if (waiting.length) {
        server.land(pick(waiting).name)
      }
    },
    fail: () => {
      const waiting = server.held().filter((item) => READS.some((name) => name === item.name))
      if (waiting.length) {
        server.land(pick(waiting).name, 'fail')
      }
    },
    disconnect: () => act(() => server.disconnect()),
    connect: () => page.connect(),
    wait: () => settle(pick([100, 1000, 6000])),
    type: () => {
      const asked = form()
      if (typed || !asked) {
        return
      }
      if (asked.open && !field()) {
        press(asked.open)
      }
      const input = field()
      if (input && !input.matches(':disabled')) {
        count += 1
        const value = tab === EXAMINE ? `${100 + count} Packet A` : String(100 + count)
        fireEvent.change(input, { target: { value } })
        typed = { value }
      }
    },
    save: () => {
      press(form()?.save ?? '')
    },
    discard: () => {
      if (typed && !server.held('save').length && discard()) {
        typed = undefined
      }
    },
    tab: async () => {
      if (!typed && !server.held('save').length) {
        tab = pick(TABS)
        log.push(`→ ${tab}`)
        await page.go(tab)
      }
    },
    remount: () => {
      if (!typed && !server.held('save').length) {
        page.remount()
      }
    },
  }

  const names = Object.keys(events)
  try {
    await settle()
    for (let step = 0; step < STEPS; step += 1) {
      const likelier = typed ? ['save', 'save', 'lot'] : ['type', 'type', 'lot']
      // An archived batch takes no edits, so it is soon resumed.
      const resume = server.archived() ? Array(names.length).fill('archive') : []
      const name = pick([...names, ...likelier, ...resume])
      log.push(name)
      await events[name]!()
      await settle()
      check()
    }

    log.push('end')
    await quiet()
    page.connect()
    await quiet()
    if (typed) {
      expect(discard()).toBe(true)
      typed = undefined
    } else if (noted().length > 0) {
      const offered = ['Load current saved choices', 'Discard local edits and load saved values']
      expect(offered.some(press), 'a way to load the change').toBe(true)
    }
    await quiet()
    expect(noted(), 'nothing is held back').toEqual([])
  } catch (failure) {
    throw new Error(`seed ${seed}: ${log.join(', ')}`, { cause: failure })
  } finally {
    page.unmount()
    cleanup()
  }
  return saves
}

test('the page settles on the newest batch and keeps what was typed, in any order', async () => {
  const executed = executedTuples(HARNESS, 'default')
  let saves = 0
  try {
    for (let seed = 1; seed <= runs(HARNESS); seed += 1) {
      saves += await sequence(seed)
      executed.add(seed, STEPS)
    }
    expect(saves, 'drafts saved').toBeGreaterThan(0)
  } finally {
    executed.report()
  }
  // About 0.2 s a seed; the deep profile runs 400.
}, 400_000)
