import { useState } from 'react'
import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { validate, type CaptureSnapshotDto, type OperatorReviewDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { EMPTY_CAPTURE } from '@invimport/contracts/testing'
import { executedTuples, fullCorpus, runs } from '@invimport/test-kit'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { SettingsPorts } from '#/capture/types'
import { BatchCommandsProvider } from '#/context'
import { batchCommands } from '#/test/batch-commands'
import { fixtureScope, render } from '#/test/render'
import { CaptureWorkspace } from './CaptureWorkspace'

/*
 * Checked over random orders of typing, composing, another client's saves, the batch and its
 * review landing apart, and saves that are confirmed, refused, or lost before or after they were
 * taken:
 *
 * 1. A save never brings back instructions that have been replaced since. (Other settings do, as
 *    TODO(#1694) says in `BatchSettingsPanel.tsx`.)
 * 2. Instructions replace only text the field showed, unless the operator kept their draft.
 * 3. What the operator typed stays until it is saved.
 * 4. Once everything is answered and read, the instructions show what is saved. (A title or note
 *    can stay as it was once edits are kept, which is #1694 too.)
 */

const HARNESS = 'frontend/capture-settings-order'
const STEPS = 40
/** What one seed may take on a slow runner. */
const RUN_MS = 2000

const LABELS = {
  title: 'Batch title',
  note: 'Notes for the whole batch',
  instructions: 'Custom instructions',
} as const
type Field = keyof typeof LABELS
const FIELDS = Object.keys(LABELS) as Field[]

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }))
afterEach(() => vi.useRealTimers())

const generator = (seed: number) => {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = Math.imul(state ^ (state >>> 15), state | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

const field = (name: Field) => screen.getByLabelText<HTMLTextAreaElement>(LABELS[name])

const settle = () => act(() => vi.advanceTimersByTimeAsync(0))

const AT = '2026-11-03T00:00:00.000Z'

async function sequence(seed: number, seen: Record<string, number>) {
  const random = generator(seed)

  const pick = <T,>(values: readonly T[]) => values[Math.floor(random() * values.length)]

  const saved: Record<Field, string> = { title: 'Title', note: 'Note', instructions: 'Text' }
  const versions: Record<Field, string> = { title: '1', note: '1', instructions: '1' }
  const replaced = new Set<string>()
  let revision = 1
  const typed: Partial<Record<Field, string>> = {}
  // What a field held before the operator typed in it, until what they typed is sent.
  const opened: Partial<Record<Field, string>> = {}
  const shown = new Set<string>()
  // The revision an instructions draft was kept over, while it lasts.
  let keptOver = 0
  let keeping = false
  let letters = 0
  let composing = false
  // At the end every request is answered, to see that the page settles.
  let answering = false
  const trace: string[] = []
  const faults: string[] = []

  function write(values: Partial<Record<Field, string>>) {
    revision += 1
    for (const name of FIELDS) {
      const value = values[name]
      if (value === undefined) {
        continue
      }
      // `recordInstruction` in `intake-server/src/capture/operator-commands.service.ts` keeps a new
      // version of each one sent; a setting's changes with it (`settings-intent.service.ts`).
      if (name === 'instructions' || value !== saved[name]) {
        versions[name] = String(revision)
      }
      if (value !== saved[name]) {
        if (name === 'instructions') {
          replaced.add(saved[name])
        }
        saved[name] = value
      }
    }
  }

  const provenance = { actor_id: '30000000-0000-4000-8000-000000000003', created_at: AT }

  /** A reply the real server could give. */
  function reply<T>(contract: Parameters<typeof validate>[0], value: T) {
    validate(contract, value)
    return value
  }

  const capture = () =>
    reply<CaptureSnapshotDto>('CaptureSnapshot', {
      ...EMPTY_CAPTURE,
      id: '10000000-0000-4000-8000-000000000001',
      source_id: '20000000-0000-4000-8000-000000000002',
      actor_id: provenance.actor_id,
      target_context_id: fixtureScope.targetContextId,
      title: saved.title,
      revision: String(revision),
      updated_at: AT,
      archived: false,
      defaults: { location: { mode: 'clear' } },
      lots: [],
      parts: [],
      notes: [],
      observations: [],
      setting_notes: [{ scope: 'batch', version: versions.note, text: saved.note, ...provenance }],
      cursor: { stream_id: '50000000-0000-4000-8000-000000000005', sequence: String(revision) },
    })

  const review = () =>
    reply<OperatorReviewDto>('OperatorReview', {
      batch_id: '10000000-0000-4000-8000-000000000001',
      revision: String(revision),
      lots: [],
      retired_lots: [],
      instructions: [
        { group_id: null, version: versions.instructions, text: saved.instructions, ...provenance },
      ],
      cursor: { stream_id: '50000000-0000-4000-8000-000000000005', sequence: String(revision) },
    })

  let pending: Array<() => void> = []
  // `idempotent` in `intake-server/src/capture/capture.service.ts`: a known key gives its receipt.
  const receipts = new Map<string, { command: string; receipt: unknown }>()

  async function take<T>(
    action: string,
    key: string,
    expected: string,
    change: unknown,
    values: Partial<Record<Field, string>>,
    answer: () => T,
    /** What a known key gives: the receipt it retained, unless this reads it again. */
    replayed = (receipt: T) => receipt,
  ) {
    for (const name of FIELDS) {
      if (values[name] !== undefined && values[name] !== opened[name]) {
        delete opened[name]
      }
    }
    await new Promise<void>((resolve) => pending.push(resolve))
    const how = answering ? 'lands' : pick(['lands', 'lands', 'lands', 'lost', 'never sent'])
    trace.push(how)
    if (how === 'never sent') {
      throw new TypeError('Failed to fetch')
    }
    const known = receipts.get(`${action} ${key}`)
    const command = JSON.stringify([expected, change])
    if (known && known.command !== command) {
      // `idempotent` in `intake-server/src/db/authority.ts` refuses a key sent with another command.
      faults.push(`a retry sent ${command}, not ${known.command}`)
      throw new IntakeRequestError(409, 'payload_conflict')
    }
    const receipt = known ? replayed(known.receipt as T) : undefined
    if (!known) {
      // `lockCaptureForInputs` there.
      if (expected !== String(revision)) {
        throw new IntakeRequestError(412, 'revision_conflict')
      }
      const { instructions } = values
      if (instructions !== saved.instructions && replaced.has(instructions ?? '')) {
        faults.push(`instructions "${instructions}" came back over "${saved.instructions}"`)
      }
      const unseen = !shown.has(saved.instructions) && Number(versions.instructions) > keptOver
      if (instructions !== undefined && unseen) {
        faults.push(`instructions replaced unseen "${saved.instructions}"`)
      }
      write(values)
      receipts.set(`${action} ${key}`, { command, receipt: answer() })
    }
    if (how === 'lost') {
      throw new TypeError('Failed to fetch')
    }
    for (const name of FIELDS) {
      if (values[name] !== undefined && values[name] === typed[name]) {
        delete typed[name]
      }
    }
    if (values.instructions !== undefined) {
      keptOver = 0
    }
    return receipt ?? (receipts.get(`${action} ${key}`)!.receipt as T)
  }

  /** A read, which can take its time and fail. */
  async function answered<T>(value: () => T) {
    await new Promise<void>((resolve) => pending.push(resolve))
    if (!answering && random() < 0.2) {
      trace.push('unread')
      throw new TypeError('Failed to fetch')
    }
    return value()
  }

  let dirty = false
  let follow: (batch: CaptureSnapshotDto) => void
  let read: (review: OperatorReviewDto) => void

  // What `Batch.tsx` gives Capture: a newer batch while nothing is unsaved or from a save, and the
  // review only while it is of that batch.
  function Host() {
    const [batch, setBatch] = useState(capture)
    const [latest, setLatest] = useState(review)

    const accept = (value: CaptureSnapshotDto) =>
      setBatch((current) => (BigInt(value.revision) > BigInt(current.revision) ? value : current))

    follow = accept
    read = setLatest
    const ports: SettingsPorts = {
      connected: true,
      save: (change, expected, key) =>
        take(
          'capture',
          key,
          expected,
          change,
          { title: change.title, note: change.notes.batch ?? '' },
          capture,
        ),
      accept,
      async read() {
        const value = await answered(capture)
        if (keeping) {
          keptOver = revision
        }
        return value
      },
      // It retains only the revision, so a replay is read afresh
      // (`answeredByRead` in `intake-server/src/db/answered-by-read.ts`).
      instruct: (text, expected, key) =>
        take('instruct', key, expected, text, { instructions: text }, review, review),
      readReview: () => answered(review),
    }
    return (
      <BatchCommandsProvider value={batchCommands({ edit: vi.fn(), observe: vi.fn() })}>
        <CaptureWorkspace
          batch={batch}
          busy={false}
          operatorReview={latest.revision === batch.revision ? latest : undefined}
          onDirtyChange={(value) => {
            dirty = value
          }}
          settings={ports}
        />
      </BatchCommandsProvider>
    )
  }

  render(<Host />)
  await settle()

  const theirs = (name: Field) => write({ [name]: `Their ${name} ${revision}` })

  function press(name: string) {
    const button = screen.queryByRole<HTMLButtonElement>('button', { name })
    if (button && !button.disabled) {
      fireEvent.click(button)
      return true
    }
    return false
  }

  const events: Record<string, () => Promise<void> | void> = {
    type() {
      const name = pick(FIELDS)
      const input = field(name)
      if (composing || input.disabled) {
        return
      }
      letters += 1
      if (typed[name] === undefined) {
        opened[name] = input.value
      }
      typed[name] = `${input.value}·${letters}`
      fireEvent.change(input, { target: { value: typed[name] } })
    },
    undo() {
      const name = pick(FIELDS)
      const input = field(name)
      const before = opened[name]
      if (composing || typed[name] === undefined || before === undefined) {
        return
      }
      trace.push(`${name} undone`)
      delete typed[name]
      delete opened[name]
      if (name === 'instructions') {
        keptOver = 0
        keeping = false
      }
      fireEvent.change(input, { target: { value: before } })
    },
    compose() {
      composing = !composing
      if (composing) {
        fireEvent.compositionStart(field('title'))
      } else {
        fireEvent.compositionEnd(field('title'))
      }
    },
    async idle() {
      await act(() => vi.advanceTimersByTimeAsync(500))
    },
    answer() {
      const replies = pending
      pending = []
      replies.forEach((reply) => reply())
    },
    'their title': () => theirs('title'),
    'their note': () => theirs('note'),
    'their instructions': () => theirs('instructions'),
    batch: () => {
      if (!dirty) {
        act(() => follow(capture()))
      }
    },
    review: () => act(() => read(review())),
    keep() {
      if (press('Keep my edits and save them over the newer version')) {
        keeping = typed.instructions !== undefined
      }
    },
    retry: () => void press('Retry the same save'),
  }

  async function step(name: string) {
    trace.push(name)
    await events[name]()
    await settle()
    shown.add(field('instructions').value)
    seen[name] = (seen[name] ?? 0) + 1
    expect(faults).toEqual([])
    for (const each of FIELDS) {
      if (typed[each] !== undefined) {
        expect(field(each).value).toBe(typed[each])
      }
    }
  }

  shown.add(field('instructions').value)
  try {
    const names = [...Object.keys(events), 'type', 'idle', 'answer', 'answer', 'batch', 'keep']
    for (let count = 0; count < STEPS; count += 1) {
      await step(pick(names))
    }
    if (composing) {
      await step('compose')
    }
    answering = true
    for (let count = 0; count < 12; count += 1) {
      for (const name of ['idle', 'answer', 'keep', 'retry', 'batch', 'review']) {
        await step(name)
      }
    }
    expect(field('instructions').value).toBe(saved.instructions)
  } catch (error) {
    throw new Error(`Seed ${seed} failed after [${trace.join(', ')}]`, { cause: error })
  }
  cleanup()
}

test(
  'batch settings never replace what the operator didn’t see, in any order',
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
      expect(Object.keys(seen)).toHaveLength(12)
    }
  },
)
