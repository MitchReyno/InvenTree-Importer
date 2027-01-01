import { useState } from 'react'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { executedTuples, fullCorpus, runs } from '@invimport/test-kit'
import { expect, test, vi } from 'vitest'
import {
  applyRecordChange,
  recordScope,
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
import { observationOf, supplier, template } from '#/test/inventree-picks'
import { picker } from '#/test/picker'
import { entry, id, partA, partB, readBatch as readable, records } from '#/test/records-stage'
import { render } from '#/test/render'
import { RecordDetail } from './RecordDetail'
import type { Save } from './draft'

/*
 * Random orders of picks, their reads ending, other operators' saves, the page reading the batch
 * and Records each in its own time, Keep mine, taking the new Parts and saving. Some changes reach
 * the page in the click itself. Checked in the two forms that change every Part using a record:
 *
 * 1. A save changes only Parts the page listed when the choice was picked, or named in a question
 *    the operator kept.
 * 2. Nothing can be saved, kept or taken while a pick is being read.
 * 3. With nothing chosen or left out, nothing is asked.
 */

const HARNESS = 'frontend/bulk-edits'
const STEPS = 24

const generator = (seed: number) => {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = Math.imul(state ^ (state >>> 15), state | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

const COMPANY: RecordRefDto = { kind: 'company', role: 'supplier', pk: '12' }
const TEMPLATE: RecordRefDto = { kind: 'parameter_template', pk: '201' }

const forms = {
  company: {
    target: COMPANY,
    label: 'Use another supplier',
    found: [supplier('700', 'Mouser'), supplier('701', 'Farnell')],
  },
  template: {
    target: TEMPLATE,
    label: 'Use another template',
    found: [template('700', 'Tolerance'), template('701', 'Material')],
  },
}

const mapping = readable.observations.find((item) => item.model === 'category_parameter')!

/** With a mapping for each template InvenTree has, which a move to it needs. */
const readBatch: CaptureSnapshotDto = {
  ...readable,
  observations: [
    ...readable.observations,
    ...forms.template.found.flatMap(({ pk, name }, row) =>
      [
        { category_id: '81', label: 'Resistors' },
        { category_id: '82', label: 'Capacitors' },
      ].map(({ category_id, label }, column) => ({
        ...mapping,
        id: id(990 + row * 2 + column),
        pk: String(390 + row * 2 + column),
        label: `${label} · ${name}`,
        mapping: { kind: 'category_parameter' as const, category_id, template_id: pk },
      })),
    ),
  ],
}
const given = readBatch.parts

/** Another operator's save that makes the Part use the record, or stop. */
function toggled(batch: CaptureSnapshotDto, partId: string) {
  const mine = given.find((part) => part.id === partId)!
  const now = batch.parts.find((part) => part.id === partId)!
  const choice = now.choice.mode === 'create' ? { mode: 'unset' as const } : mine.choice
  return nextCapture(batch, { events: 1, batch: 1, parts: { [partId]: 1 } }, (read) => ({
    ...read,
    parts: read.parts.map((part) => (part.id === partId ? { ...part, choice } : part)),
  }))
}

const usedBy = (batch: CaptureSnapshotDto, target: RecordRefDto) => {
  try {
    return recordScope(batch, target).partIds
  } catch {
    return []
  }
}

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

  let showRecord: (record: BatchRecordDto) => void = () => {}

  const reads: { pk: string; end: (found: boolean) => void }[] = []
  /** The Parts the operator has agreed to change. */
  let agreed = new Set<string>()
  /** Kept outside `save`, whose errors the form handles. */
  const unseen: string[] = []
  /** Left out for as long as the edit lasts, even while the Part doesn't use the record. */
  const leftOut = new Set<string>()
  let saved = 0
  const first = records.records.find(
    (item) => JSON.stringify(item.target) === JSON.stringify(form.target),
  )!

  const save: Save = async (change) => {
    saved += 1
    if (change.kind !== 'record' || !('base_parts' in change.operation)) {
      throw new Error('another edit was sent')
    }
    const { base_parts } = change.operation
    unseen.push(...(base_parts ?? []).filter((part) => !agreed.has(part)))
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
          const observation = observationOf(
            form.found.find((item) => item.pk === pk)!,
            server,
          )
          const held = server.observations.some((item) => item.id === observation.id)
          if (!held) {
            server = nextCapture(server, { events: 1 }, (read) => ({
              ...read,
              observations: [...read.observations, observation],
            }))
            show()
          }
          answer.resolve(observation)
        },
      })
      return answer.promise
    },
  })

  function Page() {
    const [batch, setBatch] = useState(server)
    const [record, setRecord] = useState(first)
    draw = setBatch
    showRecord = setRecord
    return (
      <BatchCommandsProvider value={commands}>
        <RecordDetail
          batch={batch}
          record={record}
          save={save}
          disabled={false}
          reportFor={reportFor}
        />
      </BatchCommandsProvider>
    )
  }

  const report = vi.fn()

  const reportFor = () => report

  render(<Page />, { clients: { catalogue: recordCatalogue(form.found, readBatch) } })

  const button = (name: string) => screen.queryByRole<HTMLButtonElement>('button', { name })

  const ready = (name: string) => button(name)?.disabled === false

  const question = () => screen.queryByRole('group', { name: /^Parts using this/ })

  /** The Parts the page names, in `where`. */
  const named = (where: string) =>
    given.filter((part) => where.includes(partName(readBatch, part.id))).map((part) => part.id)

  const listed = () => named(screen.queryByText(/^Applies to/)?.textContent ?? '')

  const chosen = () =>
    !picker(form.label).closest('[class*="control"]')!.textContent!.startsWith('Choose')

  const reading = () => screen.queryByText(/^Reading /) !== null

  const boxes = () => screen.queryAllByRole<HTMLInputElement>('checkbox')

  const edited = () => chosen() || leftOut.size > 0

  const begun = () => edited() || reading()

  const unmapped = () =>
    screen
      .queryAllByRole<HTMLInputElement>('combobox', { name: /^Mapping in/ })
      .find(
        (box) =>
          !box.disabled && box.closest('[class*="control"]')!.textContent!.startsWith('No mapping'),
      )

  const others = () => {
    server = toggled(server, pickFrom([partA, partB]))
  }

  const steps: Record<string, { when: () => boolean; do: () => Promise<void> | void }> = {
    pick: {
      when: () => usedBy(server, form.target).length > 0 && listed().length > 0,
      do: async () => {
        const name = pickFrom(form.found).name
        fireEvent.keyDown(picker(form.label), { key: 'ArrowDown' })
        const option = await screen.findByRole('option', { name: new RegExp(`^${name}`) })
        const before = begun()
        const seen = listed()
        const withClick = random() < 0.4
        await act(async () => {
          fireEvent.click(option)
          if (withClick) {
            others()
            show()
          }
        })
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
        const options = await screen.findAllByRole('option', { name: / · / })
        await act(async () => void fireEvent.click(options[0]!))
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
      do: () =>
        act(async () =>
          showRecord(entry({ ...first, part_ids: [...usedBy(server, form.target)] })),
        ),
    },
    keep: {
      when: () => ready('Keep mine'),
      do: () => {
        named(question()!.textContent!).forEach((id) => agreed.add(id))
        return act(async () => void fireEvent.click(button('Keep mine')!))
      },
    },
    take: {
      when: () => ready('Take the new value'),
      do: () => {
        leftOut.clear()
        return act(async () => void fireEvent.click(button('Take the new value')!))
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
      await take()
      expect(unseen, 'changed without being shown').toEqual([])
      if (!edited()) {
        expect(question(), 'asked with nothing begun').toBeNull()
      }
      if (reading()) {
        for (const closed of ['Save', 'Keep mine', 'Take the new value']) {
          expect(ready(closed), `${closed} during a read`).toBe(false)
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
      expect(taken.size).toBe(name === 'template' ? 11 : 9)
      expect(saves).toBeGreaterThan(0)
    }
    executed.report()
  },
)
