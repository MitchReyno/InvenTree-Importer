import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { executedTuples, fullCorpus, runs } from '@invimport/test-kit'
import { afterEach, expect, test } from 'vitest'
import { createWriteGate } from '#/lifecycle/write-gate'
import { applied, mountFollowed, observedBatch, observedPhoto } from '#/test/followed-batch'
import { mediaClient } from '#/test/media-evidence'
import { a, batchId, installOperatorReviewTest } from '#/test/operator-review'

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

/** Found by its words: a role query works out every name on the page, which takes most of a run. */
const button = (name: RegExp) =>
  [...document.querySelectorAll('button')].find((item) =>
    name.test(item.getAttribute('aria-label') ?? item.textContent),
  ) ?? null

const usable = (control: HTMLElement | null) =>
  control !== null &&
  !control.matches(':disabled') &&
  control.getAttribute('aria-disabled') !== 'true'

type Readings = CaptureSnapshotDto['evidence_observations'][number]['readings']

const readings = (batch: CaptureSnapshotDto) => batch.evidence_observations[0].readings

const sourceKind = (batch: CaptureSnapshotDto) => readings(batch).source_kind

const marking = (batch: CaptureSnapshotDto) => readings(batch).markings[0]

const regionLeft = (batch: CaptureSnapshotDto) => {
  const { region } = batch.evidence_observations[0]
  return region.kind === 'pixels' ? String(region.x) : region.kind
}

/** Another client's move of the region, which leaves its readings. */
function moved(batch: CaptureSnapshotDto, x: number) {
  const { id, evidence_version_id, region } = batch.evidence_observations[0]
  return applied(batch, {
    kind: 'observation',
    observation_id: id,
    evidence_version_id,
    region: region.kind === 'pixels' ? { ...region, x } : region,
  })
}

/** Another client's correction, which always lands on the reading itself. */
function corrected(batch: CaptureSnapshotDto, markings: string[]) {
  const [reading] = batch.evidence_observations
  return applied(batch, {
    kind: 'observation',
    observation_id: reading.id,
    evidence_version_id: reading.evidence_version_id,
    region: reading.region,
    readings: { ...reading.readings, markings },
  })
}

/** An agent's revision, at the batch's new one. */
const revised = (batch: CaptureSnapshotDto, next: Partial<Readings>): CaptureSnapshotDto => ({
  ...batch,
  evidence_observations: batch.evidence_observations.map((item) => ({
    ...item,
    revision: batch.revision,
    readings: { ...item.readings, ...next },
  })),
})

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
  /** Pressed in turn to reach the field. */
  open: RegExp[]
  field: () => HTMLInputElement | null
  save: RegExp
  /** Opening it is already a draft, so its first value typed back can still be saved. */
  drafts?: true
  /** None for the lot editor, whose discard reloads the window. */
  discard?: RegExp
  typed: (n: number) => string
  value: (batch: CaptureSnapshotDto) => string
  theirs: (batch: CaptureSnapshotDto, n: number) => CaptureSnapshotDto
  /** Another value of the same item, which the save must leave alone. */
  beside: (batch: CaptureSnapshotDto, n: number) => CaptureSnapshotDto
  besideValue: (batch: CaptureSnapshotDto) => string | undefined
  /** The lot whose own revision their changes raise. */
  lot?: string
  /** The one field a save may name, on a lot. */
  names?: string
}

/** A region's place, which both the Map and Examine adjust in the same form. */
const REGION: Omit<Editor, 'tab' | 'open'> = {
  field: () => screen.queryByLabelText('Left'),
  save: /^Save region$/,
  drafts: true,
  discard: /^Discard$/,
  typed: (n) => String(1 + n),
  value: regionLeft,
  theirs: (batch, n) => moved(batch, 1 + n),
  beside: (batch, n) => corrected(batch, [`LM${500 + n}`]),
  besideValue: marking,
}

const ADJUST = /^Adjust (?!regions)/

const EDITORS: Record<string, Editor> = {
  quantity: {
    tab: `review/lots/${a}`,
    open: [/^Edit lot values$/],
    field: () => screen.queryByLabelText('Exact pieces'),
    save: /^Save lot values$/,
    discard: /^Discard lot edits$/,
    typed: (n) => String(1000 + n),
    value: quantityOf,
    theirs: (batch, n) => withLot(batch, { quantity: { mode: 'set', value: String(500 + n) } }),
    beside: (batch, n) => withLot(batch, { label: `Packet ${n}` }),
    besideValue: (batch) => lotOf(batch).label,
    lot: a,
    names: 'quantity',
  },
  label: {
    tab: `review/lots/${a}`,
    open: [/^Edit lot details$/],
    field: () => screen.queryByLabelText('Lot label'),
    save: /^Save human changes$/,
    typed: (n) => `Mine ${n}`,
    value: (batch) => lotOf(batch).label,
    theirs: (batch, n) => withLot(batch, { label: `Packet ${500 + n}` }),
    beside: (batch, n) => withLot(batch, { quantity: { mode: 'set', value: String(n) } }),
    besideValue: quantityOf,
    lot: a,
    names: 'label',
  },
  reading: {
    tab: 'processing/examine',
    open: [/^Edit readings$/],
    field: () => screen.queryByLabelText(/^Marking 1 for/),
    save: /^Save readings for/,
    discard: /^Discard$/,
    typed: (n) => `Mine ${n}`,
    value: marking,
    theirs: (batch, n) => corrected(batch, [`LM${500 + n}`]),
    // An agent revises only a reading no operator has corrected; it suggests the rest
    // (`intake-server/src/capture/evidence-observations.service.ts`).
    beside: (batch, n) =>
      batch.evidence_observations[0].operator_edited
        ? batch
        : revised(batch, { source_kind: n % 2 ? 'handwriting' : 'label' }),
    besideValue: sourceKind,
  },
  region: { ...REGION, tab: 'processing/examine', open: [/^Adjust regions$/, ADJUST] },
  // The Map shows newer batches even while a region is being adjusted.
  'map region': { ...REGION, tab: 'review/map', open: [/^Show links for/, ADJUST] },
}

async function sequence(seed: number, seen: Record<string, number>) {
  const random = generator(seed)

  const pick = <T,>(values: readonly T[]) => values[Math.floor(random() * values.length)]

  const kinds = Object.keys(EDITORS)
  const kind = kinds[seed % kinds.length]
  const editor = EDITORS[kind]
  const gate = createWriteGate()
  const page = mountFollowed(
    editor.tab,
    observedBatch,
    undefined,
    gate,
    mediaClient(batchId, [observedPhoto]),
  )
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
        ...(editor.lot ? [editor.lot] : []),
      ),
    beside: () =>
      void page.change(
        (batch) => editor.beside(batch, (count += 1)),
        ...(editor.lot ? [editor.lot] : []),
      ),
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
    if (editor.names && Object.keys(input.change).join() !== `kind,id,${editor.names}`) {
      faults.push(`named ${Object.keys(input.change).join()}`)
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
      for (const [index, open] of editor.open.entries()) {
        // Pressed again, a step already taken would close what it opened.
        const taken = editor.open.slice(index + 1).some((later) => button(later))
        if (!editor.field() && !taken && usable(button(open))) {
          fireEvent.click(button(open)!)
          await settle()
        }
      }
      const field = editor.field()
      // An unconfirmed save is retried as it was before anything else is typed.
      if (field instanceof HTMLElement && usable(field) && !unconfirmed) {
        if (typed === null) {
          known = [(field as HTMLInputElement).value]
        }
        count += 1
        typed = editor.typed(count)
        fireEvent.change(field, { target: { value: typed } })
      }
    },
    'put back'() {
      const field = editor.field()
      if (!editor.drafts && typed !== null && !unconfirmed && field && usable(field)) {
        fireEvent.change(field, { target: { value: known[0] } })
        typed = null
      }
    },
    discard() {
      const discard = editor.discard ? button(editor.discard) : null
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
        expect(editor.field()?.value).toBe(typed)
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
      // Ten events, five editors, access lost mid-save, and an operator told of someone's change.
      expect(Object.keys(seen)).toHaveLength(17)
    }
  },
)
