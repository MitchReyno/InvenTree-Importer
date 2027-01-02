import { useState } from 'react'
import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import {
  validate,
  type CaptureReferenceDraftDto,
  type CaptureSnapshotDto,
  type OperatorReviewDto,
} from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { EMPTY_CAPTURE, settingsSave, type SettingsOverrides } from '@invimport/contracts/testing'
import { executedTuples, fullCorpus, runs } from '@invimport/test-kit'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { SettingsPorts } from '#/capture/types'
import { fixtureScope, render } from '#/test/render'
import { savedSettings } from '#/test/saved-settings'
import { BatchSettingsPanel } from './BatchSettingsPanel'

/*
 * Two clients change one batch's settings, in random orders of typing, composing, putting back,
 * Keep, Discard, reads in any order, and saves that are confirmed, refused, or lost before or after
 * they were taken. Checked after every step:
 *
 * 1. A save replaces only a value its field showed, or one the operator kept that draft over.
 * 2. It changes only what the operator changed.
 * 3. What the operator typed stays until it is saved or discarded.
 * 4. With no other client, nothing is ever a conflict.
 * 5. Once everything is answered and read, the page shows what is saved, with nothing unsaved.
 */

const HARNESS = 'frontend/capture-settings-order'
const STEPS = 40
/** What one seed may take on a slow runner. */
const RUN_MS = 3000
/** Every fourth seed has no other client. */
const ALONE = 4

const AT = '2026-11-03T00:00:00.000Z'
const ACTOR = '30000000-0000-4000-8000-000000000003'
const BATCH = '10000000-0000-4000-8000-000000000001'
const STREAM = '50000000-0000-4000-8000-000000000005'

const uuid = (kind: string, n: number) =>
  `${kind}0000000-0000-4000-8000-${String(n).padStart(12, '0')}`

const LABELS = {
  title: 'Batch title',
  note: 'Notes for the whole batch',
  instructions: 'Custom instructions',
  supplier: 'Supplier name',
  description: 'Supplier description',
  absent: 'No supplier',
} as const
type Field = keyof typeof LABELS
type Shown = Record<Field, string>
const FIELDS = Object.keys(LABELS) as Field[]
const SETTINGS: readonly string[] = FIELDS.filter((name) => name !== 'instructions')
const TEXTS = FIELDS.filter((name) => name !== 'absent')

/** What the operator decides as one: a new supplier goes with its fields and with No supplier. */
const SUPPLIER: readonly Field[] = ['supplier', 'description', 'absent']

const unitOf = (name: Field) => (SUPPLIER.includes(name) ? SUPPLIER : [name])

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

const input = (name: Field) => screen.queryByLabelText<HTMLInputElement>(LABELS[name])

const valueOf = (name: Field) => {
  const field = input(name)
  return name === 'absent' ? String(field?.checked) : (field?.value ?? '')
}

const settle = () => act(() => vi.advanceTimersByTimeAsync(0))

const company = (n: number, name: string, description = ''): CaptureReferenceDraftDto => ({
  draft_id: uuid('6', n),
  kind: 'company',
  value: { name, description, also_manufacturer: false, logo: null },
})

/** The new supplier the settings name, if they name one. */
function supplierOf(batch: CaptureSnapshotDto) {
  const selection = batch.settings_intent?.value.supplier.selection
  const id = selection?.mode === 'draft' ? selection.draft_id : undefined
  return batch.reference_drafts.find((draft) => draft.draft_id === id)
}

const naming = (batch: CaptureSnapshotDto, draft: CaptureReferenceDraftDto | null) => ({
  drafts: draft ? [draft] : [],
  intent: {
    ...batch.settings_intent!.value,
    supplier: {
      absent: false,
      selection: draft
        ? { mode: 'draft' as const, draft_id: draft.draft_id }
        : { mode: 'unset' as const },
    },
  },
})

async function sequence(seed: number, seen: Record<string, number>) {
  const random = generator(seed)
  const alone = seed % ALONE === 0

  const pick = <T,>(values: readonly T[]) => values[Math.floor(random() * values.length)]

  const provenance = { actor_id: ACTOR, created_at: AT }

  // The server: the batch with its settings, and the instructions beside them.
  let batch: CaptureSnapshotDto = {
    ...EMPTY_CAPTURE,
    id: BATCH,
    source_id: uuid('2', 2),
    actor_id: ACTOR,
    target_context_id: fixtureScope.targetContextId,
    title: 'Title',
    revision: '1',
    updated_at: AT,
    archived: false,
    defaults: { location: { mode: 'clear' } },
    lots: [],
    parts: [],
    notes: [],
    observations: [],
    settings_intent: {
      value: {
        supplier: { absent: false, selection: { mode: 'draft', draft_id: uuid('6', 1) } },
        order: { reference: { mode: 'auto' }, purchase_date: { mode: 'auto' } },
        shared_tags: { manual: [], auto: false },
      },
      default_location_draft: null,
      version: '1',
      ...provenance,
    },
    setting_notes: [{ scope: 'batch', version: '1', text: 'Note', ...provenance }],
    reference_drafts: [{ ...company(1, 'Supplier'), version: '1', ...provenance }],
    cursor: { stream_id: STREAM, sequence: '1' },
  } as CaptureSnapshotDto
  let instructions = { text: 'Text', version: '1' }

  const stored = (): Shown => {
    const supplier = supplierOf(batch)?.value
    return {
      title: batch.title,
      note: batch.setting_notes.find((note) => note.scope === 'batch')?.text ?? '',
      instructions: instructions.text,
      supplier: supplier?.name ?? '',
      description: supplier?.description ?? '',
      absent: String(batch.settings_intent!.value.supplier.absent),
    }
  }

  // What the operator has typed and not seen saved, and what those fields held before.
  const typed: Partial<Shown> = {}
  const opened: Partial<Shown> = {}
  /** Every value each field has shown, and every one the operator gave it. */
  const shown = Object.fromEntries(FIELDS.map((name) => [name, new Set<string>()]))
  const given = Object.fromEntries(FIELDS.map((name) => [name, new Set<string>()]))
  // What the save not answered yet changed. Putting one of those back is itself an edit, unless the
  // save turns out never to have been taken.
  let unanswered: Field[] = []
  const reverted = new Set<Field>()
  // The saved values each field's draft was kept over, until that draft changes.
  const permitted: Partial<Shown> = {}
  // The drafts as they were when Keep was pressed, while it reads.
  let pressed: (Partial<Shown> & { logo: number }) | null = null
  /** The instructions Keep read, which it allows once it has read the batch too. */
  let reviewed: string | null = null
  let letters = 0
  // The logo chosen and not saved yet, which counts as a change to the supplier.
  let logo = 0
  let composing: Field | null = null
  let connected = true
  // At the end every request is answered, to see that the page settles.
  let answering = false
  const trace: string[] = []
  const faults: string[] = []

  const advance = (next: CaptureSnapshotDto) => {
    batch = { ...next, cursor: { stream_id: STREAM, sequence: next.revision } }
  }

  const advanced = () => ({ ...batch, revision: (BigInt(batch.revision) + 1n).toString() })

  /** Checks what one of the page's saves changed, by what was permitted when it was first sent. */
  function check(before: Shown, after: Shown, permitted: Partial<Shown>) {
    for (const name of FIELDS) {
      if (before[name] === after[name]) {
        continue
      }
      const keptOver = permitted[name] === before[name]
      if (!shown[name].has(before[name]) && !keptOver) {
        faults.push(`${name} "${after[name]}" replaced unseen "${before[name]}"`)
      }
      // A kept supplier is kept whole, with the fields that weren't typed in.
      const keptWhole = keptOver && SUPPLIER.includes(name) && shown[name].has(after[name])
      // Nobody types a supplier's fields away; they go and come with the supplier.
      if (!given[name].has(after[name]) && !keptWhole) {
        faults.push(`${name} "${after[name]}" was never given, over "${before[name]}"`)
      }
    }
  }

  /** A reply the real server could give. */
  const reply = <T,>(contract: Parameters<typeof validate>[0], value: T) => {
    validate(contract, value)
    return structuredClone(value)
  }

  const capture = () => reply('CaptureSnapshot', batch)

  const review = () =>
    reply<OperatorReviewDto>('OperatorReview', {
      batch_id: BATCH,
      revision: batch.revision,
      lots: [],
      retired_lots: [],
      instructions: [{ group_id: null, ...instructions, ...provenance }],
      cursor: batch.cursor,
    })

  let pending: Array<() => void> = []

  const reached = () => new Promise<void>((resolve) => pending.push(resolve))

  // `idempotent` in `intake-server/src/capture/capture.service.ts`: a known key gives its receipt.
  const receipts = new Map<string, { command: string; receipt: unknown; saved: Shown }>()
  const permittedFor = new Map<string, Partial<Shown>>()

  /** The field shows what is saved, with nothing of the operator's waiting. */
  function settled(name: Field) {
    delete typed[name]
    delete opened[name]
    reverted.delete(name)
  }

  /** One command, which its caller applies, or refuses by throwing. */
  async function take<T>(
    key: string,
    expected: string,
    sent: object,
    apply: () => T,
    /** What a known key gives: the receipt it retained, unless this reads it again. */
    replayed = (receipt: T) => receipt,
  ) {
    const before = { ...typed }
    permittedFor.set(key, permittedFor.get(key) ?? { ...permitted })
    const lane = 'text' in sent ? ['instructions'] : 'settings' in sent ? SETTINGS : []
    unanswered = FIELDS.filter((name) => lane.includes(name) && typed[name] !== undefined)
    await reached()
    const how = answering
      ? 'lands'
      : pick(['lands', 'lands', 'lands', 'lost', 'never sent', 'refused'])
    trace.push(how)
    if (how === 'never sent') {
      throw new TypeError('Failed to fetch')
    }
    const known = receipts.get(key)
    const command = JSON.stringify([expected, sent])
    if (known && known.command !== command) {
      // `idempotent` in `intake-server/src/db/authority.ts` refuses a key sent with another command.
      faults.push(`a retry sent ${command}, not ${known.command}`)
      throw new IntakeRequestError(409, 'payload_conflict')
    }
    const receipt = known ? replayed(known.receipt as T) : taken()
    if (how === 'lost') {
      throw new TypeError('Failed to fetch')
    }
    const { saved } = receipts.get(key)!
    for (const name of FIELDS) {
      // Saved as shown, and not typed in since it was sent.
      const asSent = typed[name] === before[name] || reverted.has(name)
      if (typed[name] !== undefined && asSent && typed[name] === saved[name]) {
        settled(name)
      } else if (unanswered.includes(name) || reverted.has(name)) {
        opened[name] = saved[name]
      }
    }
    unanswered = []
    reverted.clear()
    return receipt

    /** Nothing was saved, so what was put back is as it was saved. */
    function refuse(status: number, code: string): never {
      unanswered = []
      for (const name of reverted) {
        if (opened[name] === undefined) {
          settled(name)
        }
      }
      reverted.clear()
      throw new IntakeRequestError(status, code)
    }

    function taken() {
      // `lockCaptureForInputs` in `intake-server/src/db/authority.ts`.
      if (expected !== batch.revision) {
        refuse(412, 'revision_conflict')
      }
      if (how === 'refused') {
        // `idempotent` answers damage its own work meets, having saved nothing.
        refuse(409, 'stored_data_damaged')
      }
      const was = stored()
      let result: T
      try {
        result = apply()
      } catch (error) {
        return refuse((error as IntakeRequestError).status, (error as IntakeRequestError).code)
      }
      const saved = stored()
      check(was, saved, permittedFor.get(key)!)
      receipts.set(key, { command, receipt: result, saved })
      return result
    }
  }

  /** A read, which can take its time and fail. */
  async function answered<T>(value: () => T) {
    await reached()
    if (!answering && random() < 0.2) {
      trace.push('unread')
      throw new TypeError('Failed to fetch')
    }
    return value()
  }

  /** What Keep reads now may be replaced by the drafts that are still as they were at the press. */
  function permit() {
    if (!pressed || composing) {
      return
    }
    const read = { ...stored(), instructions: reviewed }
    for (const name of FIELDS) {
      const unit = unitOf(name)
      const supplier = SUPPLIER.includes(name)
      const drafted = unit.some((each) => pressed![each] !== undefined) || (supplier && logo > 0)
      const changed = unit.some((each) => pressed![each] !== typed[each])
      if (drafted && !changed && (!supplier || pressed.logo === logo)) {
        permitted[name] = read[name] ?? undefined
      }
    }
  }

  let dirty = false
  let follow: (batch: CaptureSnapshotDto) => void
  let read: (review: OperatorReviewDto) => void

  function forget() {
    logo = 0
    unanswered = []
    FIELDS.forEach((name) => {
      settled(name)
      delete permitted[name]
    })
  }

  // What `Batch.tsx` gives Capture: a newer batch while nothing is unsaved or from a save, and the
  // review only while it is of that batch. Discarding reads both, then mounts Capture afresh.
  function Host() {
    const [current, setCurrent] = useState(capture)
    const [latest, setLatest] = useState(review)
    const [online, setOnline] = useState(true)
    const [mount, setMount] = useState(0)

    const accept = (value: CaptureSnapshotDto) =>
      setCurrent((held) => (BigInt(value.revision) > BigInt(held.revision) ? value : held))

    follow = accept
    read = setLatest
    connect = setOnline
    const ports: SettingsPorts = {
      connected: online,
      save: (change, expected, key) => {
        validate('CaptureEdit', { expected_revision: expected, change })
        return take(key, expected, change, () => {
          advance(savedSettings(batch, change))
          const sent = change.drafts.map(({ value }) => value && 'logo' in value && value.logo)
          if (sent.some((each) => each && each.evidence_id === uuid('7', logo))) {
            logo = 0
          }
          return capture()
        })
      },
      accept,
      read: () =>
        answered(() => {
          permit()
          return capture()
        }),
      // `recordInstruction` in `intake-server/src/capture/operator-commands.service.ts`. It retains
      // only the revision, so a replay is read afresh (`intake-server/src/db/answered-by-read.ts`).
      instruct: (edit, expected, key) =>
        take(
          key,
          expected,
          edit,
          () => {
            if (instructions.text !== edit.base && instructions.text !== edit.text) {
              throw new IntakeRequestError(412, 'instructions_changed')
            }
            advance(advanced())
            instructions = { text: edit.text, version: batch.revision }
            return review()
          },
          review,
        ),
      readReview: () =>
        answered(() => {
          reviewed = instructions.text
          return review()
        }),
      // `attachMedia` raises the batch's revision for the evidence it retains.
      uploadLogo: (file, _title, expected, key) => {
        const chosen = Number((file as File).name)
        return take(key, expected, { chosen }, () => {
          advance(advanced())
          return { evidence_id: uuid('7', chosen), version: { id: uuid('8', chosen) } } as never
        }).catch((error: unknown) => {
          // A refused file is dropped, for the operator to choose another.
          if (error instanceof IntakeRequestError && error.status === 409 && chosen === logo) {
            logo = 0
          }
          throw error
        })
      },
    }
    return (
      <BatchSettingsPanel
        key={mount}
        batch={current}
        operatorReview={latest.revision === current.revision ? latest : undefined}
        onDirty={(value) => {
          dirty = value
        }}
        observe={async () => null}
        reload={async () => {
          composing = null
          forget()
          setCurrent(capture())
          setLatest(review())
          setMount((count) => count + 1)
        }}
        ports={ports}
      />
    )
  }

  let connect: (online: boolean) => void
  render(<Host />)
  await settle()

  /** Another client's save of the settings, as the server takes one. */
  const theirs = (overrides: SettingsOverrides) =>
    advance(savedSettings(batch, settingsSave(batch, overrides)))

  function theirSupplier(change: { name?: string; description?: string }) {
    const supplier = supplierOf(batch)
    if (supplier) {
      const value = { ...supplier.value, ...change }
      const { draft_id, kind } = supplier
      theirs({ drafts: [{ draft_id, kind, value } as CaptureReferenceDraftDto] })
    }
  }

  function press(name: string) {
    const button = screen.queryByRole<HTMLButtonElement>('button', { name })
    if (button && !button.matches(':disabled')) {
      fireEvent.click(button)
      return true
    }
    return false
  }

  /** The operator gives a field a value, which ends what was kept of its draft. */
  function give(name: Field, value: string) {
    given[name].add(value)
    unitOf(name).forEach((each) => delete permitted[each])
    if (name === 'absent') {
      fireEvent.click(input(name)!)
    } else {
      fireEvent.change(input(name)!, { target: { value } })
    }
  }

  function putBack(name: Field, before: string) {
    const unit = unitOf(name)
    const revert = reverted.has(name) || unit.some((each) => unanswered.includes(each))
    delete typed[name]
    delete opened[name]
    // A kept draft put back shows what it was kept over, and sends that if it was saved meanwhile.
    unit.forEach((each) => given[each].add(permitted[each] ?? valueOf(each)))
    const keptOver = permitted[name]
    give(name, before)
    // A supplier's fields go back together, once none of them is edited.
    if (keptOver !== undefined && unit.length === 1) {
      expect([name, valueOf(name)]).toEqual([name, keptOver])
    }
    if (revert) {
      unit.forEach((each) => {
        reverted.add(each)
        typed[each] = valueOf(each)
      })
    }
  }

  function endComposing() {
    if (composing) {
      const field = input(composing)!
      composing = null
      fireEvent.compositionEnd(field)
    }
  }

  const open = (name: Field) => input(name)?.matches(':enabled') ?? false

  function type(name: Field) {
    if (!open(name)) {
      return
    }
    letters += 1
    const value = name === 'absent' ? String(!input(name)!.checked) : `${valueOf(name)}·${letters}`
    opened[name] ??= valueOf(name)
    if (name === 'absent' && value === opened[name]) {
      putBack(name, value)
      return
    }
    typed[name] = value
    give(name, value)
  }

  const events: Record<string, () => Promise<void> | void> = {
    type: () => type(composing ?? pick(FIELDS)),
    undo() {
      const name = pick(FIELDS)
      const before = opened[name]
      if (composing || before === undefined || !open(name)) {
        return
      }
      trace.push(`${name} undone`)
      putBack(name, before)
    },
    compose() {
      if (composing) {
        endComposing()
        return
      }
      const name = pick(TEXTS)
      if (open(name)) {
        composing = name
        fireEvent.compositionStart(input(name)!)
      }
    },
    logo() {
      const field = screen.queryByLabelText('Supplier logo (optional)')
      if (field?.matches(':enabled')) {
        const file = new File(['png'], String((letters += 1)), { type: 'image/png' })
        fireEvent.change(field, { target: { files: [file] } })
        logo = letters
        SUPPLIER.forEach((each) => delete permitted[each])
      }
    },
    async idle() {
      await act(() => vi.advanceTimersByTimeAsync(500))
    },
    answer() {
      const replies = pending
      pending = []
      replies.forEach((each) => each())
    },
    'answer one': () => pending.shift()?.(),
    batch: () => {
      if (!dirty) {
        act(() => follow(capture()))
      }
    },
    review: () => act(() => read(review())),
    keep() {
      const drafts = { ...typed, logo }
      if (press('Keep my edits and save them over the newer version')) {
        pressed = drafts
        reviewed = null
      }
    },
    retry: () => void press('Retry the same save'),
    discard: () => {
      if (random() < 0.3) {
        press('Reload saved values and discard my edits')
      }
    },
    connection() {
      connected = !connected
      act(() => connect(connected))
      if (!connected && random() < 0.3) {
        // The click takes focus, which ends composing.
        endComposing()
        if (press('Discard unsent settings edits')) {
          forget()
        }
      }
    },
  }
  const others: typeof events = {
    'their title': () => theirs({ title: `Their title ${batch.revision}` }),
    'their note': () => theirs({ notes: { batch: `Their note ${batch.revision}`, order: null } }),
    'their instructions': () => {
      advance(advanced())
      instructions = { text: `Their text ${batch.revision}`, version: batch.revision }
    },
    'their rename': () => theirSupplier({ name: `Their supplier ${batch.revision}` }),
    'their description': () => theirSupplier({ description: `Theirs ${batch.revision}` }),
    'their supplier': () => {
      const next = supplierOf(batch)
        ? null
        : company(Number(batch.revision) + 1, `Their new ${batch.revision}`)
      theirs(naming(batch, next))
    },
    'their lot': () => advance(advanced()),
  }

  function look() {
    FIELDS.forEach((name) => shown[name].add(valueOf(name)))
  }

  async function step(name: string) {
    trace.push(name)
    await (events[name] ?? others[name])()
    await settle()
    look()
    const keep = screen.queryByRole<HTMLButtonElement>('button', { name: /^Keep my edits/ })
    if (!keep || !keep.disabled) {
      pressed = null
    }
    seen[name] = (seen[name] ?? 0) + 1
    expect(faults).toEqual([])
    for (const each of FIELDS) {
      if (typed[each] !== undefined) {
        expect([each, valueOf(each)]).toEqual([each, typed[each]])
      }
    }
    if (alone) {
      expect(screen.queryByText(/another change was saved first/)).toBeNull()
    }
  }

  look()
  FIELDS.forEach((name) => given[name].delete(''))
  try {
    const names = [
      ...Object.keys(events),
      ...(alone ? [] : Object.keys(others)),
      ...['type', 'type', 'type', 'idle', 'idle', 'answer', 'answer', 'answer', 'keep', 'keep'],
    ]
    for (let count = 0; count < STEPS; count += 1) {
      await step(pick(names))
    }
    if (composing) {
      await step('compose')
    }
    if (!connected) {
      await step('connection')
    }
    answering = true
    const ending = ['idle', 'answer', 'keep', 'answer', 'answer', 'retry', 'batch', 'review']
    for (let round = 1; round < 10; round += 1) {
      // A clean page still takes one more round of reads.
      const clean = !dirty
      for (const name of ending) {
        await step(name)
      }
      if (clean) {
        break
      }
      // A refused save waits for the operator's next change to it.
      if (round % 3 === 0) {
        const waiting = FIELDS.filter((each) => typed[each] !== undefined)
        // Only a logo can be waiting, which a change to its supplier sends again.
        for (const name of waiting.length > 0 ? waiting : (['supplier'] as const)) {
          type(name)
        }
      }
    }
    expect(dirty).toBe(false)
    expect(Object.fromEntries(FIELDS.map((name) => [name, valueOf(name)]))).toEqual(stored())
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
    const first = Number(process.env.CAPTURE_SETTINGS_FIRST_SEED ?? 1)
    const seen: Record<string, number> = {}
    try {
      for (let seed = first; seed < first + runs(HARNESS); seed += 1) {
        executed.add(seed, STEPS)
        await sequence(seed, seen)
      }
    } finally {
      executed.report()
    }
    if (fullCorpus()) {
      expect(Object.keys(seen)).toHaveLength(20)
    }
  },
)
