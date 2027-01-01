import { act, cleanup, fireEvent, isInaccessible, screen } from '@testing-library/react'
import { IntakeRequestError } from '@invimport/contracts/client'
import {
  validate,
  type ProcessingCommandReceiptDto,
  type ProcessingStartDto,
} from '@invimport/contracts'
import { executedTuples, fullCorpus, runs } from '@invimport/test-kit'
import { afterEach, expect, test, vi } from 'vitest'
import { mountFollowed } from '#/test/followed-batch'
import { a, b, batchId, installOperatorReviewTest } from '#/test/operator-review'

/*
 * Checked over random orders of an agent's changes, live reads landing apart, typed instructions,
 * and saves and starts that are confirmed, refused, lost before or after they were taken:
 *
 * 1. What the operator typed stays until it is saved or discarded.
 * 2. A start is taken once for each time the operator asked for one, with the lots then ticked.
 * 3. Instructions are saved only over the text they were typed over.
 * 4. With nothing unsaved or unconfirmed, Processing settles on the newest lots with no banner.
 */

const HARNESS = 'frontend/processing-follows-batch'
const STEPS = 40
/** What one seed may take on a slow runner. */
const RUN_MS = 2000
/** Drawn more often, as their faults need several of them in a row. */
const OFTEN = ['tick', 'start', 'answer', 'type', 'save', 'capture', 'review']
const REPEAT = ['answer', 'start', 'answer', 'start', 'answer', 'start']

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

// Role queries work out every control's styles and name, too slow at each step. These find the one
// control, and what acts on it or checks it also checks that it isn't hidden.
let found: HTMLTextAreaElement | null = null

const field = () => {
  if (!found?.isConnected) {
    found = screen.getByLabelText<HTMLTextAreaElement>('Instructions for the whole batch')
  }
  return found
}

const button = (name: string) =>
  screen.queryByText<HTMLButtonElement>((_, element) => element?.textContent === name, {
    selector: 'button',
  })

const usable = (control: HTMLElement | null) =>
  control !== null &&
  !control.hasAttribute('disabled') &&
  control.getAttribute('aria-disabled') !== 'true' &&
  !isInaccessible(control)

const box = (label: string) => {
  const choice = screen.queryByLabelText<HTMLInputElement>(label, {
    selector: 'input[type="checkbox"]',
  })
  return choice && !isInaccessible(choice) ? choice : null
}

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)))

async function sequence(seed: number, seen: Record<string, number>) {
  const random = generator(seed)

  const pick = <T,>(values: readonly T[]) => values[Math.floor(random() * values.length)]

  const page = mountFollowed()
  await settle()
  await settle()

  let typed: string | null = null
  let typedOver = ''
  let letters = 0
  let split = false
  // `commandScope` and `idempotent` in `intake-server/src/processing/jobs/jobs.service.ts`: a known
  // key gives its receipt, before the revision and retired lots are checked.
  const taken = new Map<string, ProcessingStartDto>()
  let asked = 0
  let unconfirmed: string[] | null = null
  let pending: Array<() => void> = []
  const trace: string[] = []
  /** What the server saw go wrong; the page would take a throw there for a lost reply. */
  const faults: string[] = []

  const savedText = () => page.review().instructions[0]?.text ?? ''

  /** What the reply does: lands, is lost once taken, or the send never arrives. */
  const outcome = () => pick(['lands', 'lands', 'lost', 'never sent'] as const)

  vi.mocked(page.operator.instruct).mockImplementation(async (_id, input) => {
    const how = outcome()
    trace.push(how)
    if (how === 'never sent') {
      throw lost()
    }
    // `lockCaptureForInputs` in `intake-server/src/capture/capture.service.ts`.
    if (input.expected_revision !== page.saved().revision) {
      throw new IntakeRequestError(412, 'revision_conflict')
    }
    if (savedText() !== typedOver) {
      faults.push(`saved over unseen "${savedText()}"`)
    }
    const review = page.instructs(input.text)
    if (how === 'lost') {
      throw lost()
    }
    return review
  })

  page.processing.start.mockImplementation(async (_id, input, key) => {
    // An agent can change the batch, and its reads can land, while the start is on its way.
    await new Promise<void>((resolve) => pending.push(resolve))
    const how = outcome()
    trace.push(how)
    if (how === 'never sent') {
      throw lost()
    }
    if (!taken.has(key)) {
      if (input.expected_capture_revision !== page.saved().revision) {
        throw new IntakeRequestError(412, 'revision_conflict')
      }
      const gone = page
        .saved()
        .lots.filter((lot) => lot.retired)
        .map((lot) => lot.id)
      if (input.subject_ids.some((id) => gone.includes(id))) {
        throw new IntakeRequestError(409, 'subject_retired')
      }
      taken.set(key, input)
    } else if (JSON.stringify(input) !== JSON.stringify(taken.get(key))) {
      faults.push('a key was sent with another request')
    }
    if (how === 'lost') {
      throw lost()
    }
    const receipt: ProcessingCommandReceiptDto = {
      schema_version: 'bench-intake-processing-receipt/2',
      batch_id: batchId,
      job_ids: input.subject_ids.map((id) => `7${id.slice(1)}`),
      attempt_ids: [],
    }
    validate('ProcessingCommandReceipt', receipt)
    return receipt
  })

  const events: Record<string, () => Promise<void> | void> = {
    agent: () => void page.addLotUnread(),
    'another client': () => void page.instructs(`Theirs ${page.saved().revision}`),
    split() {
      if (!split) {
        split = true
        page.splits(b)
      }
    },
    capture: () => page.readAgain('capture'),
    review: () => page.readAgain('operator-review'),
    processing: () => page.readAgain('processing'),
    type() {
      if (!field().disabled) {
        letters += 1
        if (typed === null) {
          typedOver = field().value
        }
        typed = `${field().value}${String.fromCharCode(97 + (letters % 26))}`
        fireEvent.change(field(), { target: { value: typed } })
      }
    },
    discard() {
      const discard = button('Discard changes')
      if (usable(discard)) {
        fireEvent.click(discard!)
        typed = null
      }
    },
    async save() {
      const save = button('Save instructions')
      if (typed !== null && usable(save)) {
        const text = typed
        const before = page.review()
        fireEvent.click(save!)
        await settle()
        const saved = page.review() !== before
        // A confirmed save reloads Processing, which forgets a start still unanswered.
        if (saved && trace.at(-1) === 'lands') {
          unconfirmed = null
        }
        // Confirmed, or taken with its answer lost: the draft goes once the page reads its text.
        if (saved && (trace.at(-1) === 'lands' || field().value !== text)) {
          typed = null
        }
      }
    },
    tick() {
      const choice = box(pick(['Packet A', 'Packet B']))
      if (choice && !choice.disabled) {
        fireEvent.click(choice)
      }
    },
    start() {
      const queue = button('Queue new processing attempts')
      if (usable(queue)) {
        const ticked = [
          ...(box('Packet A')?.checked ? [a] : []),
          ...(box('Packet B')?.checked ? [b] : []),
        ]
        fireEvent.click(queue!)
        const [, input, key] = page.processing.start.mock.lastCall!
        const shown = input.subject_ids.filter((id) => box(id === a ? 'Packet A' : 'Packet B'))
        expect([...shown].sort()).toEqual(ticked.sort())
        if (unconfirmed) {
          seen.repeated = (seen.repeated ?? 0) + 1
          expect([...input.subject_ids, key]).toEqual(unconfirmed)
        } else {
          asked += 1
        }
        unconfirmed = [...input.subject_ids, key]
      }
    },
    async answer() {
      const replies = pending
      pending = []
      replies.forEach((reply) => reply())
      await settle()
      if (replies.length && !screen.queryByText(/^These lots may already be queued/)) {
        unconfirmed = null
      }
    },
  }

  const names = [...Object.keys(events), ...OFTEN, ...OFTEN]
  for (let step = 0; step < STEPS; step += 1) {
    // A start left unanswered is repeated too seldom otherwise.
    const name = pick(unconfirmed ? [...names, ...REPEAT] : names)
    trace.push(name)
    try {
      await events[name]()
      await settle()
      if (typed !== null) {
        expect(field().value).toBe(typed)
      }
      expect(taken.size).toBeLessThanOrEqual(asked)
      expect(faults).toEqual([])
      seen[name] = (seen[name] ?? 0) + 1
    } catch (error) {
      throw new Error(`Seed ${seed} failed at step ${step} after [${trace.join(', ')}]`, {
        cause: error,
      })
    }
  }

  await events.answer()
  await events.discard()
  for (const read of ['capture', 'operator-review', 'processing'] as const) {
    await page.readAgain(read)
  }
  await settle()
  const active = page.saved().lots.filter((lot) => !lot.retired).length
  try {
    expect(screen.queryAllByText(new RegExp(`${active} lots`)).length).toBeGreaterThan(0)
    expect(screen.queryByText(/The batch has changed/)).not.toBeInTheDocument()
  } catch (error) {
    throw new Error(`Seed ${seed} never settled after [${trace.join(', ')}]`, { cause: error })
  }
  cleanup()
}

test(
  'Processing keeps input and follows the batch in any order',
  { timeout: runs(HARNESS) * RUN_MS + 60_000 },
  async () => {
    const executed = executedTuples(HARNESS, 'default')
    const seen: Record<string, number> = {}
    for (let seed = 1; seed <= runs(HARNESS); seed += 1) {
      executed.add(seed, STEPS)
      await sequence(seed, seen)
    }
    executed.report()
    if (fullCorpus()) {
      expect(Object.keys(seen)).toHaveLength(13)
    }
  },
)
