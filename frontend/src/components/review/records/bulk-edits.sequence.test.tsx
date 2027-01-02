import { useRef, useState } from 'react'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { executedTuples, fullCorpus, runs } from '@invimport/test-kit'
import { expect, test, vi } from 'vitest'
import {
  applyRecordChange,
  DEFAULT_DECISION_SETTINGS,
  projectRecords,
  type BatchRecordDto,
  type CaptureObservationDto,
  type CaptureSnapshotDto,
  type RecordRefDto,
} from '@invimport/contracts'
import { nextCapture } from '@invimport/contracts/testing'
import { BatchCommandsProvider } from '#/context'
import { recordCatalogue } from '#/components/capture/fixtures/record-catalogue'
import { partName } from '#/records/model'
import { batchCommands } from '#/test/batch-commands'
import { deferred } from '#/test/deferred'
import { maker, observationOf, template } from '#/test/inventree-picks'
import { chooses, emptied, id, partA, partB, readBatch as shared, ref } from '#/test/records-stage'
import { render } from '#/test/render'
import { RecordDetail } from './RecordDetail'
import type { RecordSave } from './draft'

/*
 * Random orders of picks, their reads ending, other operators' saves, the page reading the batch
 * and Records each in its own time, Keep mine, taking the new Parts and saving. Some changes reach
 * the page in the click itself. Checked in the two forms that change every Part using a record:
 *
 * 1. A save changes only Parts the page listed when the choice was picked, or named in a question
 *    the operator kept.
 * 2. Nothing can be saved, kept or taken while a pick is being read.
 * 3. With nothing chosen or left out, nothing is asked.
 * 4. The page is told of unsaved changes exactly while there is an edit or a read, so a record that
 *    Records drops stays open for one, even when it goes with the click. So does its form when
 *    only an agent's value still uses the record, with the Parts that can be left out of it, and
 *    nothing in it can then be saved.
 */

const HARNESS = 'frontend/bulk-edits'
const STEPS = 24
const DISCARD = 'Discard this change'

const generator = (seed: number) => {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = Math.imul(state ^ (state >>> 15), state | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

const COMPANY: RecordRefDto = { kind: 'company', role: 'manufacturer', pk: '12' }
const TEMPLATE: RecordRefDto = { kind: 'parameter_template', pk: '201' }

const forms = {
  company: {
    target: COMPANY,
    model: 'company' as const,
    label: 'Use another manufacturer',
    found: [maker('700', 'Kemet'), maker('701', 'Murata')],
  },
  template: {
    target: TEMPLATE,
    model: 'parameter_template' as const,
    label: 'Use another template',
    found: [template('700', 'Tolerance'), template('701', 'Material')],
  },
}

const specOf = (partId: string) => {
  const { choice } = shared.parts.find((part) => part.id === partId)!
  return choice.mode === 'create' ? choice.spec : undefined!
}

/** With one maker for both new Parts. */
const readable = chooses(shared, partB, {
  mode: 'create',
  spec: { ...specOf(partB), manufacturer: { company: ref(909, 'company'), mpn: 'CC-100' } },
})

const mapping = readable.observations.find((item) => item.model === 'category_parameter')!

/** With a mapping for each template InvenTree has, which a move to it needs. */
const readBatch = nextCapture(readable, { events: 4 }, (read) => ({
  ...read,
  observations: [
    ...read.observations,
    ...forms.template.found.flatMap(({ pk }, row) =>
      ['81', '82'].map((category_id, column) => ({
        ...mapping,
        id: id(990 + row * 2 + column),
        pk: String(390 + row * 2 + column),
        // As `decodeInventoryObservation` names it (intake-server/src/capture/read.ts).
        label: `Category ${category_id} / template ${pk}`,
        mapping: { kind: 'category_parameter' as const, category_id, template_id: pk },
      })),
    ),
  ],
}))

const given = readBatch.parts

/** Another operator's save that makes the Part use the record, or stop. */
function toggled(batch: CaptureSnapshotDto, partId: string) {
  const mine = given.find((part) => part.id === partId)!
  const now = batch.parts.find((part) => part.id === partId)!
  const uses = now.choice.mode === 'create' && now.choice.spec.manufacturer !== null
  return uses ? emptied(batch, partId) : chooses(batch, partId, mine.choice)
}

/** Plain lookups, because `ByRole` checks visibility and would dominate this test's time. */
const controls = <T extends HTMLElement = HTMLInputElement>(selector: string) => [
  ...document.body.querySelectorAll<T>(selector),
]

const nameOf = (control: HTMLInputElement | HTMLButtonElement) =>
  control.getAttribute('aria-label') ?? control.labels?.[0]?.textContent ?? ''

/** The record as the server's Records answer gives it, or none once no Part uses it. */
const recordIn = (capture: CaptureSnapshotDto, target: RecordRefDto) =>
  projectRecords({
    capture,
    processing: undefined,
    lotGroups: null,
    settings: DEFAULT_DECISION_SETTINGS,
  }).records.find((item) => JSON.stringify(item.target) === JSON.stringify(target))

async function run(seed: number, form: (typeof forms)[keyof typeof forms]) {
  const random = generator(seed)

  const pickFrom = <T,>(items: readonly T[]) => items[Math.floor(random() * items.length)]!

  const trace: string[] = []
  let server = random() < 0.5 ? readBatch : toggled(readBatch, pickFrom([partA, partB]))
  let page = server

  let draw: (batch: CaptureSnapshotDto) => void = () => {}

  const show = () => {
    page = server
    draw(server)
  }

  /** Records' answer: the record, and the batch revision it was read at. */
  type Answer = { record: BatchRecordDto | undefined; revision: string }

  let showRecord: (answer: Answer) => void = () => {}

  const reads: { pk: string; end: (found: boolean) => void }[] = []
  /** The Parts the operator has agreed to change. */
  let agreed = new Set<string>()
  /** Kept outside `save`, whose errors the form handles. */
  const unseen: string[] = []
  /** Left out for as long as the edit lasts, even while the Part doesn't use the record. */
  const leftOut = new Set<string>()
  let saved = 0
  let kept = 0
  const first = recordIn(server, form.target)!
  /** Once no Part has it chosen, Records lists it with nothing to change for an agent's value. */
  const agentUses = random() < 0.5
  const { pk } = form.target as { pk: string }
  const unchosen: BatchRecordDto | undefined = agentUses
    ? { ...first, target: null, mapped: { model: form.model, pk } }
    : undefined

  const save: RecordSave = async (change) => {
    saved += 1
    if (change.kind !== 'record' || !('base_parts' in change.operation)) {
      throw new Error('another edit was sent')
    }
    const { base_parts } = change.operation
    unseen.push(...(base_parts ?? []).filter((part) => !agreed.has(part)))
    // An edit names the revision the page read, and a newer one refuses it (capture.service.ts).
    if (page.revision !== server.revision) {
      return false
    }
    try {
      const { specs } = applyRecordChange(server, change)
      // Each Part it changes is raised in one command (intake-server/src/capture/capture.service.ts).
      server = nextCapture(
        server,
        {
          events: 1,
          batch: 1,
          parts: Object.fromEntries([...specs.keys()].map((part) => [part, 1])),
        },
        (read) => ({
          ...read,
          parts: read.parts.map((part) =>
            specs.has(part.id)
              ? { ...part, choice: { mode: 'create' as const, spec: specs.get(part.id)! } }
              : part,
          ),
        }),
      )
      leftOut.clear()
      // The page takes what its save stored; Records answers for it in its own time.
      show()
      return true
    } catch {
      return false
    }
  }

  const commands = batchCommands({
    observe: async (_model, pk) => {
      const answer = deferred<CaptureObservationDto | null>()
      reads.push({
        pk,
        end: (found) => {
          if (!found) {
            return answer.resolve(null)
          }
          const inventree = form.found.find((item) => item.pk === pk)!
          // Each read is kept as its own (`observe`, intake-server/src/capture/routes.ts).
          const observation = { ...observationOf(inventree, server), id: id(3000 + (kept += 1)) }
          server = nextCapture(server, { events: 1 }, (read) => ({
            ...read,
            observations: [...read.observations, observation],
          }))
          // The page adds it to the batch it has, whatever else was saved since.
          page = { ...page, observations: [...page.observations, observation] }
          draw(page)
          answer.resolve(observation)
        },
      })
      return answer.promise
    },
  })

  function Page() {
    const [batch, setBatch] = useState(server)
    const [{ record, revision }, setAnswer] = useState<Answer>({
      record: first,
      revision: server.revision,
    })
    const [unsaved, setUnsaved] = useState(false)
    draw = setBatch
    showRecord = setAnswer
    report = setUnsaved
    // As `RecordsStage`: a record its answer no longer has is kept only while unsaved, and nothing is
    // edited for one, or while the answer is for another revision of the batch.
    const last = useRef(first)
    last.current = record ?? last.current
    const dropped = record === undefined
    return (
      <BatchCommandsProvider value={commands}>
        {(!dropped || unsaved) && (
          <RecordDetail
            batch={batch}
            record={last.current}
            dropped={dropped}
            save={save}
            disabled={dropped || revision !== batch.revision}
            reportFor={reportFor}
          />
        )}
      </BatchCommandsProvider>
    )
  }

  let report: (unsaved: boolean) => void = () => {}

  const reported = vi.fn((unsaved: boolean) => report(unsaved))

  const reportFor = () => reported

  render(<Page />, { clients: { catalogue: recordCatalogue(form.found, readBatch) } })

  const field = () => controls('[role=combobox]').find((box) => nameOf(box) === form.label)

  const isOpen = () => field() !== undefined

  const button = (name: string) =>
    controls<HTMLButtonElement>('button').find((item) => item.textContent === name) ?? null

  const ready = (name: string) => button(name)?.disabled === false

  const question = () =>
    controls<HTMLElement>('[role=group][aria-label^="Parts using this"]')[0] ?? null

  /** The Parts the page names, in `where`. */
  const named = (where: string) =>
    given.filter((part) => where.includes(partName(readBatch, part.id))).map((part) => part.id)

  const listed = () => named(screen.queryByText(/^Applies to/)?.textContent ?? '')

  const chosen = () =>
    isOpen() && !field()!.closest('[class*="control"]')!.textContent!.startsWith('Choose')

  const reading = () => screen.queryByText(/^Reading /) !== null

  const boxes = () => controls('input[type=checkbox]')

  const edited = () => chosen() || leftOut.size > 0

  const begun = () => edited() || reading()

  const unmapped = () =>
    controls('[role=combobox]')
      .filter((box) => nameOf(box).startsWith('Mapping in'))
      .find(
        (box) =>
          !box.disabled && box.closest('[class*="control"]')!.textContent!.startsWith('No mapping'),
      )

  const offered = () => controls<HTMLElement>('[role=option]')

  const others = () => {
    server = toggled(server, pickFrom([partA, partB]))
  }

  const showRecords = () =>
    showRecord({ record: recordIn(server, form.target) ?? unchosen, revision: server.revision })

  const steps: Record<string, { when: () => boolean; do: () => Promise<void> | void }> = {
    pick: {
      when: () => field()?.disabled === false,
      do: async () => {
        const name = pickFrom(form.found).name
        fireEvent.keyDown(field()!, { key: 'ArrowDown' })
        const option = await waitFor(() => {
          const match = offered().find((item) => item.textContent.startsWith(name))
          expect(match).toBeDefined()
          return match!
        })
        const before = begun()
        const seen = listed()
        const withClick = random() < 0.4
        await act(async () => {
          fireEvent.click(option)
          if (withClick) {
            others()
            show()
            showRecords()
          }
        })
        expect(isOpen(), 'the form closed on a pick being read').toBe(true)
        // A later choice stands on the Parts the first was made over.
        if (!before) {
          agreed = new Set(seen)
        }
      },
    },
    leaveOut: {
      when: () => boxes().some((box) => !box.disabled),
      do: async () => {
        const before = begun()
        const seen = listed()
        const box = pickFrom(boxes().filter((item) => !item.disabled))
        const [part] = named(box.closest('label')!.textContent!)
        if (box.checked) {
          leftOut.delete(part!)
        } else {
          leftOut.add(part!)
        }
        await act(async () => void fireEvent.click(box))
        if (!before) {
          agreed = new Set(seen)
        }
      },
    },
    map: {
      when: () => unmapped() !== undefined,
      do: async () => {
        fireEvent.keyDown(unmapped()!, { key: 'ArrowDown' })
        const option = await waitFor(() => {
          const match = offered().find((item) => item.textContent.startsWith('Category '))
          expect(match).toBeDefined()
          return match!
        })
        await act(async () => void fireEvent.click(option))
      },
    },
    found: { when: () => reads.length > 0, do: () => act(async () => reads.shift()!.end(true)) },
    unread: { when: () => reads.length > 0, do: () => act(async () => reads.shift()!.end(false)) },
    others: {
      when: () => true,
      do: () =>
        act(async () => {
          others()
          if (random() < 0.5) {
            show()
          }
        }),
    },
    refresh: { when: () => page !== server, do: () => act(async () => show()) },
    records: {
      when: () => true,
      do: () => act(async () => showRecords()),
    },
    keep: {
      when: () => ready('Keep mine'),
      do: () => {
        named(question()!.textContent!).forEach((id) => agreed.add(id))
        return act(async () => void fireEvent.click(button('Keep mine')!))
      },
    },
    take: {
      when: () => ready('Use the saved one'),
      do: () => {
        leftOut.clear()
        return act(async () => void fireEvent.click(button('Use the saved one')!))
      },
    },
    discard: {
      when: () => button(DISCARD) !== null,
      do: async () => {
        await act(async () => void fireEvent.click(button(DISCARD)!))
        expect(isOpen(), 'the form stayed once discarded').toBe(false)
      },
    },
    save: {
      when: () => ready('Save'),
      do: async () => {
        await act(async () => void fireEvent.click(button('Save')!))
        await waitFor(() => expect(button('Saving…')).toBeNull())
      },
    },
  }

  try {
    for (let step = 0; step < STEPS; step += 1) {
      const open = Object.entries(steps).filter(([, { when }]) => when())
      const [name, { do: take }] = pickFrom(open)
      trace.push(name)
      const kept = begun() && ['others', 'refresh', 'records'].includes(name)
      await take()
      if (kept) {
        expect(isOpen(), 'the form closed on an unsaved change').toBe(true)
      }
      if (!isOpen()) {
        leftOut.clear()
      }
      if (begun() && form.model === 'parameter_template') {
        expect(boxes(), 'the Parts that can be left out went').not.toEqual([])
      }
      expect(unseen, 'changed without being shown').toEqual([])
      expect(reported).toHaveBeenLastCalledWith(begun())
      if (!edited()) {
        expect(question(), 'asked with nothing begun').toBeNull()
      }
      if (reading() || button(DISCARD)) {
        for (const closed of ['Save', 'Keep mine', 'Use the saved one']) {
          expect(ready(closed), `${closed} during a read, or with nothing to change`).toBe(false)
        }
      }
    }
  } catch (error) {
    throw new Error(`seed ${seed} failed after: ${trace.join(', ')}`, { cause: error })
  } finally {
    cleanup()
  }
  return { trace, saved }
}

test.each(Object.entries(forms))(
  'the %s form never changes a Part the operator was not shown',
  async (name, form) => {
    const taken = new Set<string>()
    let saves = 0
    const executed = executedTuples(HARNESS, name)
    for (let seed = 1; seed <= runs(HARNESS); seed += 1) {
      executed.add(seed, STEPS)
      const { trace, saved } = await run(seed, form)
      trace.forEach((step) => taken.add(step))
      saves += saved
    }
    if (fullCorpus()) {
      expect(taken.size).toBe(name === 'template' ? 12 : 10)
      expect(saves).toBeGreaterThan(0)
    }
    executed.report()
  },
)
