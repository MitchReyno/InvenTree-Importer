import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { executedTuples, fullCorpus, runs } from '@invimport/test-kit'
import { afterEach, expect, test, vi } from 'vitest'
import { createWriteGate } from '#/lifecycle/write-gate'
import { mountFollowed, splitBatch } from '#/test/followed-batch'
import { a, installOperatorReviewTest, workspace } from '#/test/operator-review'

/*
 * One typed edit, over random orders of others' changes to the same value, to another value of the
 * same item and to other lots, live reads landing apart, changes between a save's own calls, and
 * saves confirmed or lost before or after they were taken:
 *
 * 1. What the operator typed stays until it is saved or discarded.
 * 2. A save replaces only a value they opened the edit over, or were told of.
 * 3. A save changes nothing else.
 * 4. Once others stop, what is typed can be saved, and is saved once.
 */

const HARNESS = 'frontend/typed-edits-survive-changes'
const STEPS = 30
/** What one seed may take on a slow runner. */
const RUN_MS = 2000
const OBSERVATION = 'a0000000-0000-4000-8000-000000000001'
/** Drawn more often, as their faults need several of them in a row. */
const OFTEN = ['type', 'save', 'capture', 'workspace', 'theirs', 'discard']

installOperatorReviewTest()
afterEach(() => sessionStorage.clear())

const generator = (seed: number) => {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = Math.imul(state ^ (state >>> 15), state | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

const lost = () => new TypeError('Failed to fetch')

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)))

const button = (name: RegExp) => screen.queryByRole<HTMLButtonElement>('button', { name })

const usable = (control: HTMLElement | null) =>
  control !== null &&
  !control.matches(':disabled') &&
  control.getAttribute('aria-disabled') !== 'true'

const observed: CaptureSnapshotDto = {
  ...splitBatch,
  lots: splitBatch.lots.map((lot) =>
    lot.id === a
      ? { ...lot, evidence_observation_ids: [OBSERVATION], observation_set_version: '1' }
      : lot,
  ),
  evidence_observations: [
    {
      id: OBSERVATION,
      revision: '1',
      status: 'active',
      origin: 'agent',
      operator_edited: false,
      evidence_version_id: 'a0000000-0000-4000-8000-000000000002',
      page: 1,
      region: {
        kind: 'pixels',
        x: 1,
        y: 1,
        width: 10,
        height: 10,
        source_width: 100,
        source_height: 100,
      },
      readings: { markings: ['LM358'] },
      visible_count: null,
      lot_id: a,
      suggested_lot_ids: [],
      agent_session_id: null,
      supersedes_observation_id: null,
    },
  ],
}

const lotOf = (batch: CaptureSnapshotDto) => batch.lots.find((lot) => lot.id === a)!

const withLot = (
  batch: CaptureSnapshotDto,
  next: Partial<CaptureSnapshotDto['lots'][number]>,
): CaptureSnapshotDto => ({
  ...batch,
  lots: batch.lots.map((lot) => (lot.id === a ? { ...lot, ...next } : lot)),
})

const quantityOf = (batch: CaptureSnapshotDto) => {
  const { quantity } = lotOf(batch)
  return quantity.mode === 'set' ? quantity.value : quantity.mode
}

interface Editor {
  tab: string
  open: RegExp
  field: () => HTMLElement | null
  save: RegExp
  /** None for the lot editor, whose discard reloads the window. */
  discard?: RegExp
  value: (batch: CaptureSnapshotDto) => string
  theirs: (batch: CaptureSnapshotDto, n: number) => CaptureSnapshotDto
  /** Another value of the same item, which the save must leave alone. */
  beside: (batch: CaptureSnapshotDto, n: number) => CaptureSnapshotDto
  besideValue: (batch: CaptureSnapshotDto) => string
}

const EDITORS: Record<string, Editor> = {
  quantity: {
    tab: `review/lots/${a}`,
    open: /^Edit lot values$/,
    field: () => screen.queryByLabelText('Exact pieces'),
    save: /^Save lot values$/,
    discard: /^Discard lot edits$/,
    value: quantityOf,
    theirs: (batch, n) => withLot(batch, { quantity: { mode: 'set', value: String(500 + n) } }),
    beside: (batch, n) => withLot(batch, { label: `Packet ${n}` }),
    besideValue: (batch) => lotOf(batch).label,
  },
  label: {
    tab: `review/lots/${a}`,
    open: /^Edit lot details$/,
    field: () => screen.queryByLabelText('Lot label'),
    save: /^Save human changes$/,
    value: (batch) => lotOf(batch).label,
    theirs: (batch, n) => withLot(batch, { label: `Packet ${500 + n}` }),
    beside: (batch, n) => withLot(batch, { quantity: { mode: 'set', value: String(n) } }),
    besideValue: quantityOf,
  },
  reading: {
    tab: 'processing/examine',
    open: /^Edit readings$/,
    field: () => screen.queryByLabelText(/^Marking 1 for/),
    save: /^Save readings for/,
    discard: /^Discard$/,
    value: (batch) => batch.evidence_observations[0].readings.markings[0],
    theirs: (batch, n) => ({
      ...batch,
      evidence_observations: batch.evidence_observations.map((item) => ({
        ...item,
        revision: batch.revision,
        readings: { markings: [`LM${500 + n}`] },
      })),
    }),
    beside: (batch, n) => withLot(batch, { quantity: { mode: 'set', value: String(n) } }),
    besideValue: quantityOf,
  },
}

async function sequence(seed: number, seen: Record<string, number>) {
  const random = generator(seed)

  const pick = <T,>(values: readonly T[]) => values[Math.floor(random() * values.length)]

  const kind = pick(Object.keys(EDITORS))
  const editor = EDITORS[kind]
  const gate = createWriteGate()
  const page = mountFollowed(editor.tab, observed, undefined, gate)
  vi.mocked(page.manual.workspace).mockImplementation(async () => ({
    ...workspace,
    revision: page.saved().revision,
    cursor: page.saved().cursor,
  }))

  let count = 0
  let typed: string | null = null
  /** The values the operator has seen under this edit. */
  let known: string[] = []
  let unconfirmed = false
  let quiet = false
  let saving = false
  let lastRead = ''
  let landed = 0
  const trace: string[] = [kind]
  const faults: string[] = []

  const others: Record<string, () => void> = {
    'another lot': () => void page.addLotUnread(),
    theirs: () =>
      void page.change(
        (batch) => editor.theirs(batch, (count += 1)),
        kind === 'reading' ? undefined : a,
      ),
    beside: () => void page.change((batch) => editor.beside(batch, (count += 1)), a),
  }

  /** Someone else's change landing between two of the save's own calls. */
  function meanwhile() {
    if (!quiet && random() < 0.3) {
      const name = pick(Object.keys(others))
      trace.push(`(${name})`)
      others[name]()
    }
  }

  page.client.read.mockImplementation(async () => {
    const read = page.saved()
    lastRead = editor.value(read)
    // Access lost and back while the save waits for this read.
    if (saving && !quiet && random() < 0.2) {
      trace.push('(access)')
      gate.setAccess(false)
      gate.setAccess(true)
      seen.access = (seen.access ?? 0) + 1
    }
    return read
  })

  page.client.edit.mockImplementation(async (id, input, key) => {
    meanwhile()
    const how = quiet ? 'lands' : pick(['lands', 'lands', 'lost', 'never sent'] as const)
    trace.push(how)
    if (how === 'never sent') {
      throw lost()
    }
    if (kind === 'label' && 'quantity' in input.change) {
      faults.push('corrected a quantity nobody typed')
    }
    const before = page.saved()
    try {
      const reply = await page.edits(id, input, key)
      const after = page.saved()
      if (after !== before) {
        landed += 1
        if (!known.includes(editor.value(before))) {
          faults.push(`replaced "${editor.value(before)}" unseen, knowing [${known.join(', ')}]`)
        }
        if (editor.value(after) !== typed) {
          faults.push(`saved "${editor.value(after)}" for "${typed}"`)
        }
        if (editor.besideValue(after) !== editor.besideValue(before)) {
          faults.push('changed another value')
        }
      }
      if (how === 'lost') {
        throw lost()
      }
      return reply
    } finally {
      meanwhile()
    }
  })

  const events: Record<string, () => Promise<void> | void> = {
    ...others,
    capture: () => page.readAgain('capture'),
    review: () => page.readAgain('operator-review'),
    workspace: () => page.readAgain('manual'),
    async type() {
      if (!editor.field() && usable(button(editor.open))) {
        fireEvent.click(button(editor.open)!)
        await settle()
      }
      const field = editor.field()
      // An unconfirmed save is retried as it was before anything else is typed.
      if (field instanceof HTMLElement && usable(field) && !unconfirmed) {
        if (typed === null) {
          known = [(field as HTMLInputElement).value]
        }
        count += 1
        typed = kind === 'quantity' ? String(1000 + count) : `Mine ${count}`
        fireEvent.change(field, { target: { value: typed } })
      }
    },
    'put back'() {
      const field = editor.field()
      if (typed !== null && !unconfirmed && field && usable(field)) {
        fireEvent.change(field, { target: { value: known[0] } })
        typed = null
      }
    },
    discard() {
      const discard = editor.discard && button(editor.discard)
      if (typed !== null && !unconfirmed && discard && usable(discard)) {
        fireEvent.click(discard)
        typed = null
      }
    },
    async save() {
      const save = button(editor.save)
      if (typed === null && usable(save)) {
        faults.push('offered to save nothing')
      }
      if (typed === null || !usable(save)) {
        return
      }
      const before = landed
      saving = true
      fireEvent.click(save!)
      await settle()
      await settle()
      saving = false
      if (screen.queryByText(/changed since you began editing/)) {
        known.push(lastRead)
        seen.told = (seen.told ?? 0) + 1
      }
      const retried = unconfirmed
      unconfirmed = screen.queryByText(/Save not confirmed/) !== null
      const refused =
        screen.queryByText(/What you entered is kept|Another client saved|Your input is kept/) !==
        null
      // A save taken before its reply was lost is confirmed by its retry, which lands nothing new.
      if (!unconfirmed && !refused && (landed > before || retried)) {
        typed = null
      }
    },
  }

  const names = [...Object.keys(events), ...OFTEN, ...OFTEN]

  async function run(name: string, step: number | string) {
    trace.push(name)
    try {
      await events[name]()
      await settle()
      if (typed !== null) {
        expect((editor.field() as HTMLInputElement | null)?.value).toBe(typed)
      }
      expect(faults).toEqual([])
      seen[name] = (seen[name] ?? 0) + 1
    } catch (error) {
      throw new Error(`Seed ${seed} failed at step ${step} after [${trace.join(', ')}]`, {
        cause: error,
      })
    }
  }

  await settle()
  await settle()
  for (let step = 0; step < STEPS; step += 1) {
    await run(pick(names), step)
  }

  quiet = true
  for (const read of ['capture', 'review', 'workspace']) {
    await run(read, 'the end')
  }
  await run('type', 'the end')
  // Once to be told of the last change, once to replace it; an unconfirmed save is retried first.
  const last = typed
  for (let press = 0; press < 3 && typed !== null; press += 1) {
    await run('save', 'the end')
  }
  try {
    expect(last).not.toBeNull()
    expect(typed).toBeNull()
  } catch (error) {
    throw new Error(`Seed ${seed} never saved after [${trace.join(', ')}]`, { cause: error })
  }
  seen[kind] = (seen[kind] ?? 0) + 1
  cleanup()
}

test(
  'a typed edit is kept and saved in any order',
  { timeout: runs(HARNESS) * RUN_MS + 60_000 },
  async () => {
    const executed = executedTuples(HARNESS, 'default')
    const seen: Record<string, number> = {}
    try {
      for (let seed = 1; seed <= runs(HARNESS); seed += 1) {
        executed.add(seed, STEPS)
        await sequence(seed, seen)
      }
    } finally {
      executed.report()
    }
    if (fullCorpus()) {
      // Ten events, three editors, access lost mid-save, and an operator told of someone's change.
      expect(Object.keys(seen)).toHaveLength(15)
    }
  },
)
