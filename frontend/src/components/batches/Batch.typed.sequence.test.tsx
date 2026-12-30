import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { executedTuples, fullCorpus, runs } from '@invimport/test-kit'
import { afterEach, expect, test } from 'vitest'
import { createWriteGate } from '#/lifecycle/write-gate'
import { applied, mountFollowed, observedBatch } from '#/test/followed-batch'
import { installOperatorReviewTest } from '#/test/operator-review'

/*
 * One typed reading, over random orders of others' changes to the same value, to another value of the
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
const OFTEN = ['type', 'save', 'capture', 'theirs', 'discard']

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

type Readings = CaptureSnapshotDto['evidence_observations'][number]['readings']

const readings = (batch: CaptureSnapshotDto) => batch.evidence_observations[0].readings

const sourceKind = (batch: CaptureSnapshotDto) => readings(batch).source_kind

const marking = (batch: CaptureSnapshotDto) => readings(batch).markings[0]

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

const markingField = () => screen.queryByLabelText<HTMLInputElement>(/^Marking 1 for/)

async function sequence(seed: number, seen: Record<string, number>) {
  const random = generator(seed)

  const pick = <T,>(values: readonly T[]) => values[Math.floor(random() * values.length)]

  const gate = createWriteGate()
  const page = mountFollowed('processing/examine', observedBatch, undefined, gate)
  let count = 0
  let typed: string | null = null
  /** The values the operator has seen under this edit. */
  let known: string[] = []
  let unconfirmed = false
  let quiet = false
  let saving = false
  let lastRead = ''
  let landed = 0
  const trace: string[] = []
  const faults: string[] = []

  const others: Record<string, () => void> = {
    'another lot': () => void page.addLotUnread(),
    theirs() {
      count += 1
      page.change((batch) => corrected(batch, [`LM${500 + count}`]))
    },
    beside() {
      count += 1
      // An agent revises only a reading no operator has corrected; it suggests the rest
      // (`intake-server/src/capture/evidence-observations.service.ts`).
      if (page.saved().evidence_observations[0].operator_edited) {
        return
      }
      page.change((batch) => revised(batch, { source_kind: count % 2 ? 'handwriting' : 'label' }))
    },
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
    lastRead = marking(read)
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
    const before = page.saved()
    try {
      const reply = await page.edits(id, input, key)
      const after = page.saved()
      if (after !== before) {
        landed += 1
        if (!known.includes(marking(before))) {
          faults.push(`replaced "${marking(before)}" unseen, knowing [${known.join(', ')}]`)
        }
        if (marking(after) !== typed) {
          faults.push(`saved "${marking(after)}" for "${typed}"`)
        }
        if (sourceKind(after) !== sourceKind(before)) {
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
    async type() {
      if (!markingField() && usable(button(/^Edit readings$/))) {
        fireEvent.click(button(/^Edit readings$/)!)
        await settle()
      }
      const field = markingField()
      // An unconfirmed save is retried as it was before anything else is typed.
      if (field instanceof HTMLElement && usable(field) && !unconfirmed) {
        if (typed === null) {
          known = [(field as HTMLInputElement).value]
        }
        count += 1
        typed = `Mine ${count}`
        fireEvent.change(field, { target: { value: typed } })
      }
    },
    'put back'() {
      const field = markingField()
      if (typed !== null && !unconfirmed && field && usable(field)) {
        fireEvent.change(field, { target: { value: known[0] } })
        typed = null
      }
    },
    discard() {
      const discard = button(/^Discard$/)
      if (typed !== null && !unconfirmed && discard && usable(discard)) {
        fireEvent.click(discard)
        typed = null
      }
    },
    async save() {
      const save = button(/^Save readings for/)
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
        expect((markingField() as HTMLInputElement | null)?.value).toBe(typed)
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
  for (const read of ['capture', 'review']) {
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
  cleanup()
}

test(
  'a typed reading is kept and saved in any order',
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
      // Nine events, access lost mid-save, and an operator told of someone's change.
      expect(Object.keys(seen)).toHaveLength(11)
    }
  },
)
