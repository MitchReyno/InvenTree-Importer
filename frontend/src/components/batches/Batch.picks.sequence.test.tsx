import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  applyRecordChange,
  type BatchRecordsDto,
  type CaptureEditDto,
  type CaptureObservationDto,
  type CapturePartSpecDto,
  type CaptureSnapshotDto,
  type CatalogueRecordDto,
  type InventoryModelDto,
} from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { executedTuples, fullCorpus, runs } from '@invimport/test-kit'
import { afterEach, expect, test, vi } from 'vitest'
import type { Client } from '#/capture/client'
import { category } from '#/components/capture/fixtures/category-catalogue'
import { recordCatalogue } from '#/components/capture/fixtures/record-catalogue'
import type { ManualClient } from '#/manual/types'
import { createServerQueryClient } from '#/queries/client'
import { serverQueryKey } from '#/queries/scope'
import type { RecordsClient } from '#/records/useBatchRecords'
import { supplier } from '#/test/inventree-picks'
import { picker, pickerText } from '#/test/picker'
import {
  afterEvent,
  open,
  partA,
  partB,
  partC,
  id,
  readBatch,
  records,
  ref,
} from '#/test/records-stage'
import { fixtureScope, render } from '#/test/render'
import { Batch } from './Batch'

/*
 * Checked over random orders of picks, their reads answering or failing, other operators' changes,
 * background and asked-for reloads landing in any order, and saves whose replies are late:
 *
 * 1. The newest pick that could be read is the one shown, until it is saved or given up.
 * 2. A change to several Parts is saved only over Parts the page had shown when it was made.
 * 3. A Part's category is saved only over the one shown when its move was made.
 * 4. The operator's own name stays as typed, before its save, during it and after.
 * 5. Once every read has answered, the page catches up with the server.
 */

const HARNESS = 'frontend/picks-during-changes'
const STEPS = 24
const DURING = ['found', 'pick held', 'put back']
/** The option that keeps what the form showed. */
const AS_SHOWN = { bulk: 'Not chosen', part: 'Keep ' }
/** What one seed may take on a slow runner. */
const RUN_MS = 6000

const MOUSER = supplier('700', 'Mouser')
const FARNELL = supplier('701', 'Farnell')
const FUSES = category('77', 'Fuses')
const RELAYS = category('78', 'Relays')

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

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)))

const button = (name: string | RegExp) => screen.queryByRole<HTMLButtonElement>('button', { name })

const usable = (control: HTMLElement | null): control is HTMLElement =>
  control !== null &&
  !control.hasAttribute('disabled') &&
  control.getAttribute('aria-disabled') !== 'true'

const specIn = (batch: CaptureSnapshotDto, part: string): CapturePartSpecDto | null => {
  const choice = batch.parts.find((item) => item.id === part)!.choice
  return choice.mode === 'create' ? choice.spec : null
}

const pkOf = (reference: object | undefined) =>
  reference && 'pk' in reference ? (reference.pk as string) : null

const usersOfYageo = (batch: CaptureSnapshotDto) =>
  batch.parts
    .map((part) => part.id)
    .filter((part) => pkOf(specIn(batch, part)?.supplier?.company) === '12')

const withSpec = (batch: CaptureSnapshotDto, part: string, spec: CapturePartSpecDto) =>
  ({
    ...batch,
    parts: batch.parts.map((item) =>
      item.id === part ? { ...item, choice: { mode: 'create', spec } } : item,
    ),
  }) as CaptureSnapshotDto

/** A reference as the page's own target holds it. */
const held = (n: number, model: 'category' | 'company') => ({
  ...ref(n, model),
  target_context_id: fixtureScope.targetContextId,
})

/** Part A uses Yageo; Parts B and C could. None has parameters, which a move would ask about. */
const START = [partB, partC].reduce(
  (batch, part) =>
    withSpec(batch, part, {
      ...specIn(readBatch, partB)!,
      name: part === partB ? 'Ceramic capacitor' : 'Film 47R',
      parameters: [],
      supplier: { company: held(911, 'company'), sku: 'DK-1' },
    } as CapturePartSpecDto),
  withSpec(readBatch, partA, { ...specIn(readBatch, partA)!, parameters: [] }),
)

type Form = 'bulk' | 'part'

async function sequence(seed: number, form: Form, seen: Record<string, number>) {
  const random = generator(seed)

  const pick = <T,>(values: readonly T[]) => values[Math.floor(random() * values.length)]

  const trace: string[] = []

  const count = (name: string) => {
    seen[name] = (seen[name] ?? 0) + 1
  }

  // Every accepted edit makes the next revision (`lockCaptureForEdit`, `applyEdit` in
  // intake-server/src/capture/capture.service.ts); a read of a record makes none (`observe`).
  let server = START
  let newest = START

  const moveOn = (next: CaptureSnapshotDto) => {
    server = afterEvent(server, next)
  }

  let replies: (() => void)[] = []

  const reply = <T,>(answer: () => T) =>
    new Promise<T>((resolve, reject) => {
      replies.push(() => {
        try {
          resolve(answer())
        } catch (error) {
          reject(error as Error)
        }
      })
    })

  const snapshot = () => {
    const read = server
    return reply(() => {
      newest = BigInt(read.revision) > BigInt(newest.revision) ? read : newest
      return read
    })
  }

  type Read = { label: string; ticket: number; answer: (found: boolean) => void }
  let reads: Read[] = []
  let ticket = 0
  let observations = 0

  /** The newest pick read, and what the page had shown when each pick or "Keep mine" was made. */
  let choice: string | null = null
  let parts = new Set<string>()
  let categories = new Set<string>()
  let shown = START
  let name = specIn(START, partA)!.name
  const faults: string[] = []
  let bulkSaved = false

  const saw = () => {
    usersOfYageo(shown).forEach((part) => parts.add(part))
    categories.add(pkOf(specIn(shown, partA)!.category)!)
  }

  const gaveUp = () => {
    choice = null
    parts = new Set()
    categories = new Set()
  }

  const observe = vi.fn(
    (_batch: string, { model, pk }: { model: InventoryModelDto; pk: string }) =>
      new Promise<CaptureObservationDto>((resolve, reject) => {
        const record = [MOUSER, FARNELL, FUSES, RELAYS].find((item) => item.pk === pk)!
        reads.push({
          label: record.name,
          ticket,
          answer: (found) => {
            if (!found) {
              reject(new IntakeRequestError(503, 'inventory_unavailable'))
              return
            }
            observations += 1
            // As `decodeInventoryObservation` (capture/read.ts) reads each.
            const observation = {
              id: id(3000 + observations),
              pk,
              model,
              label: record.name,
              target_context_id: fixtureScope.targetContextId,
              observed_at: '2026-12-01T00:00:00.000Z',
              mapping:
                model === 'company'
                  ? { kind: 'company', manufacturer: false, supplier: true }
                  : { kind: 'category' },
            } as CaptureObservationDto
            server = afterEvent(
              server,
              { observations: [...server.observations, observation] },
              { edited: false },
            )
            resolve(observation)
          },
        })
      }),
  )

  const edit = vi.fn((_batch: string, { expected_revision, change }: CaptureEditDto) => {
    const refusal = (() => {
      if (expected_revision !== server.revision) {
        return new IntakeRequestError(412, 'revision_conflict')
      }
      if (change.kind !== 'record') {
        throw new Error(`unexpected ${change.kind}`)
      }
      const { operation } = change
      if (operation.op === 'map_to_existing') {
        const unseen = (operation.base_parts ?? []).filter((part) => !parts.has(part))
        if (unseen.length) {
          faults.push(`saved over ${unseen.length} Parts never shown`)
        }
      }
      if (operation.op === 'set_category' && !categories.has(pkOf(operation.base)!)) {
        faults.push('moved from a category never shown')
      }
      try {
        const { specs } = applyRecordChange(server, change)
        moveOn([...specs].reduce((next, [part, spec]) => withSpec(next, part, spec), server))
        bulkSaved ||= operation.op === 'map_to_existing'
        return null
      } catch {
        return new IntakeRequestError(409, 'record_changed')
      }
    })()
    const saved = server
    return reply(() => {
      if (refusal) {
        throw refusal
      }
      newest = BigInt(saved.revision) > BigInt(newest.revision) ? saved : newest
      return saved
    })
  })

  const readRecords = async (): Promise<BatchRecordsDto> => ({
    ...records,
    revision: server.revision,
    records: records.records.map((item) =>
      item.key === 'company:supplier:12' ? { ...item, part_ids: usersOfYageo(server) } : item,
    ),
  })

  const cache = createServerQueryClient()
  const inventree: CatalogueRecordDto[] = [MOUSER, FARNELL, FUSES, RELAYS]
  let first = true
  const view = render(
    <Batch
      id={START.id}
      client={
        {
          read: () => {
            if (first) {
              first = false
              return Promise.resolve(START)
            }
            return snapshot()
          },
          observe,
          edit,
        } as unknown as Client
      }
      manual={{} as ManualClient}
      route={`${START.id}/review/records`}
      onDirtyChange={vi.fn()}
    />,
    {
      cache,
      clients: {
        records: { read: readRecords } as unknown as RecordsClient,
        catalogue: recordCatalogue(inventree, fixtureScope.targetContextId),
      },
    },
  )
  const user = userEvent.setup({ delay: null })
  await (form === 'bulk'
    ? open(user, /^Companies/, 'Yageo')
    : open(user, /^Parts/, 'Carbon film resistor'))

  const label = form === 'bulk' ? 'Use another supplier' : 'Move to category'

  async function choose(record: string) {
    if (!usable(screen.queryByRole('combobox', { name: label }))) {
      return
    }
    await user.click(picker(label))
    await settle()
    const option = screen
      .queryAllByRole('option')
      .find((item) => item.textContent?.startsWith(record))
    if (!option) {
      await user.keyboard('{Escape}')
      return
    }
    const before = observe.mock.calls.length
    const idle = reads.length === 0
    if (idle) {
      shown = newest
    }
    ticket += 1
    saw()
    await user.click(option)
    if (observe.mock.calls.length === before) {
      choice = record === AS_SHOWN[form] ? null : record
    }
  }

  async function press(control: HTMLElement | null) {
    if (usable(control)) {
      fireEvent.click(control)
      return true
    }
    return false
  }

  const invalidate = () => {
    for (const family of ['capture', 'records'] as const) {
      void cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, family, START.id) })
    }
  }

  const answer = async (found: boolean) => {
    const read = pick(reads)
    if (!read) {
      return
    }
    reads = reads.filter((item) => item !== read)
    read.answer(found)
    if (found && read.ticket === ticket) {
      choice = read.label
    }
    await settle()
  }

  const others = () => {
    if (form === 'part') {
      const spec = specIn(server, partA)!
      const to = pkOf(spec.category) === '81' ? 902 : 901
      const moved = held(to, 'category')
      moveOn(withSpec(server, partA, { ...spec, category: moved } as CapturePartSpecDto))
      return
    }
    const part = pick([partB, partC])
    const spec = specIn(server, part)!
    const uses = pkOf(spec.supplier!.company) === '12'
    const company = held(uses ? 911 : 909, 'company')
    moveOn(
      withSpec(server, part, { ...spec, supplier: { company, sku: 'X' } } as CapturePartSpecDto),
    )
  }

  const events: Record<string, () => Promise<unknown> | void> = {
    'pick unread': () =>
      choose(pick(form === 'bulk' ? ['Mouser', 'Farnell'] : ['Fuses', 'Relays'])),
    'pick held': () => choose(form === 'bulk' ? 'DigiKey' : pick(['Capacitors', 'Resistors'])),
    'put back': () => choose(AS_SHOWN[form]),
    found: () => answer(true),
    'not read': () => answer(false),
    others,
    hint: invalidate,
    async land() {
      const reply = pick(replies)
      replies = replies.filter((item) => item !== reply)
      reply?.()
    },
    reload: () => press(button('Load current values')),
    async keep() {
      if (usable(button('Keep mine'))) {
        shown = newest
        saw()
        await press(button('Keep mine'))
      }
    },
    async take() {
      if (await press(button('Take the new value'))) {
        gaveUp()
      }
    },
    async save() {
      const before = edit.mock.calls.length
      await press(button(form === 'bulk' ? 'Save' : 'Save category'))
      if (edit.mock.calls.length > before) {
        count('saves sent')
      }
    },
    type() {
      const box = screen.queryByRole('textbox', { name: 'Name' })
      if (usable(box)) {
        name = `Film ${trace.length}`
        fireEvent.change(box, { target: { value: name } })
      }
    },
    'save name': () => press(button('Save name')),
  }
  const names = Object.keys(events).filter(
    (event) => form === 'part' || !['type', 'save name'].includes(event),
  )

  const check = () => {
    expect(faults).toEqual([])
    if (!screen.queryByRole('combobox', { name: label })) {
      return
    }
    const text = pickerText(label) ?? ''
    const unpicked = /^(Choose a supplier…|Keep )/
    if (choice === null) {
      expect(text).toMatch(unpicked)
    } else if (!text.startsWith(choice)) {
      // Done once saved, or once the Part is in the category chosen.
      expect(text).toMatch(unpicked)
      const held = specIn(newest, partA)!.category
      const inIt = newest.observations.find((item) => item.pk === pkOf(held))?.label
      expect(form === 'bulk' ? bulkSaved : inIt === choice).toBe(true)
      gaveUp()
    }
    const box = screen.queryByRole<HTMLInputElement>('textbox', { name: 'Name' })
    if (box) {
      expect(box.value).toBe(name)
    }
  }

  const step = async (event: string) => {
    trace.push(event)
    try {
      await events[event]()
      await settle()
      await settle()
      if (!reads.length) {
        shown = newest
      }
      check()
      count(event)
    } catch (error) {
      throw new Error(`Seed ${seed} (${form}) failed after [${trace.join(', ')}]`, { cause: error })
    }
  }

  /** What is drawn more often now, as the faults need several of these in a row. */
  const likely = () => {
    if (!reads.length) {
      return choice === null ? ['pick unread', 'pick unread', 'others'] : ['save', 'save', 'land']
    }
    if (form === 'part' && random() < 0.15) {
      return ['type', 'save name']
    }
    if (server.revision === shown.revision) {
      return [...DURING, 'others', 'others', 'others', 'others']
    }
    if (newest.revision !== server.revision) {
      return replies.length ? ['land'] : ['hint', 'reload']
    }
    return [...DURING, 'found', 'found', 'found']
  }

  for (let n = 0; n < STEPS && !bulkSaved; n += 1) {
    await step(pick(random() < 0.3 ? names : likely()))
  }

  while (reads.length) {
    await step('found')
  }
  for (let n = 0; n < 4 && !bulkSaved; n += 1) {
    await step('hint')
    while (replies.length) {
      await step('land')
    }
    await step('reload')
  }
  while (replies.length) {
    await step('land')
  }
  if (!bulkSaved) {
    try {
      expect(newest.revision).toBe(server.revision)
      expect(screen.queryByText(/^Loading current values/)).toBeNull()
      expect(screen.queryByText(/Records may be out of date/)).toBeNull()
    } catch (error) {
      throw new Error(`Seed ${seed} (${form}) never settled after [${trace.join(', ')}]`, {
        cause: error,
      })
    }
  }
  view.unmount()
  cleanup()
  // The page restores the batch it last showed in this tab.
  sessionStorage.clear()
}

test(
  'a pick is saved only over what was shown when it was made, in any order of events',
  { timeout: runs(HARNESS) * RUN_MS + 60_000 },
  async () => {
    const executed = executedTuples(HARNESS, 'default')
    const seen: Record<string, number> = {}
    for (let seed = 1; seed <= runs(HARNESS); seed += 1) {
      executed.add(seed, STEPS)
      await sequence(seed, seed % 2 ? 'bulk' : 'part', seen)
    }
    executed.report()
    if (fullCorpus()) {
      expect(Object.keys(seen)).toHaveLength(15)
    }
  },
)
