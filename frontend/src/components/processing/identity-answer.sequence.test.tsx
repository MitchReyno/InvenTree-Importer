import { act, cleanup, fireEvent } from '@testing-library/react'
import { executedTuples, runs } from '@invimport/test-kit'
import { afterEach, expect, test } from 'vitest'
import type { BatchRecordDto, CaptureSnapshotDto, FieldQuestionDto } from '@invimport/contracts'
import type { CaptureEdit } from '#/capture/types'
import { forgetSent } from '#/records/sent-answers'
import { deferred } from '#/test/deferred'
import { IDENTITY_IDS, identityBatch, identityId, identityRef } from '#/test/identity-batch'
import { render } from '#/test/render'
import { ExamineView } from './ExamineView'

/*
 * Checked over random sequences of opening, editing, sending, accepted and refused saves, changed
 * and closed questions, reloads and discards, on a lot after the ones Examine lists at first:
 *
 * 1. Until an answer is saved or discarded, its form is on screen with what was typed.
 * 2. Leaving the page is guarded for exactly that long.
 *
 * What the batch around it does here is what `Batch.tsx` does: a save that is accepted reloads
 * Processing, before or after the form hears of it; a refused one does not; and Processing is
 * never reloaded for news from elsewhere while something is unsaved (`retrySavedValues`). The
 * server refuses an identity whose question closed or changed since (`checkFieldBasis`, called in
 * intake-server `capture.service.ts`), so only a save it could accept is accepted here.
 */

const lotId = IDENTITY_IDS.lot
const AGENT = { mpn: 'LTST-C191KRKT', maker: 'Lite-On' }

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

/** The answer's lot comes last of seven, so Examine leaves it out until asked to show the rest. */
function sevenLots(): CaptureSnapshotDto {
  const batch = identityBatch()
  const others = Array.from({ length: 6 }, (_, index) => ({
    ...batch.lots[0],
    id: identityId(400 + index),
    label: `Lot ${index}`,
  }))
  const lots = [...others, batch.lots[0]].map((lot, index) => ({
    ...lot,
    evidence_observation_ids: [identityId(500 + index)],
  }))
  const evidence_observations = lots.map((lot, index) => ({
    id: identityId(500 + index),
    evidence_version_id: identityId(600),
    page: 1,
    region: {
      kind: 'pixels',
      x: 0,
      y: 0,
      width: 10,
      height: 10,
      source_width: 768,
      source_height: 512,
    },
    readings: { markings: ['LED'] },
    visible_count: null,
    status: 'active',
    lot_id: lot.id,
    suggested_lot_ids: [],
  }))
  return { ...batch, lots, evidence_observations } as unknown as CaptureSnapshotDto
}

const FIELDS = ['mpn', 'manufacturer'] as const

type Asking = { fields: readonly (typeof FIELDS)[number][]; basis: string }

const questionsOf = ({ fields, basis }: Asking) =>
  fields.map((field): FieldQuestionDto => ({
    lot_id: lotId,
    field,
    prompt: 'Which?',
    step: { id: field, prompt: 'Which?', assumption: 'Left as it is.', answer: { kind: 'text' } },
    identity: { options: [], mpn: AGENT.mpn, manufacturer: AGENT.maker },
    basis: basis.repeat(64),
  }))

const recordsOf = ({ fields }: Asking) =>
  [
    {
      key: `stock_item:${lotId}`,
      type: 'stock_item',
      fields: [],
      part_ids: [],
      lot_ids: [lotId],
      asked: fields.map((field) => ({ field, line: 'question' })),
    },
    {
      key: `part:${lotId}`,
      type: 'part',
      fields: [],
      part_ids: [],
      lot_ids: [lotId],
      confirm_all: {
        kind: 'start_part',
        label: 'Red LED',
        lot_ids: [lotId],
        spec: { name: 'Red LED', category: identityRef(IDENTITY_IDS.category, 'category', '81') },
      },
    },
  ] as unknown as BatchRecordDto[]

// Looked up directly: role queries over seven lots take most of a second a run.
const shown = <T extends HTMLElement>(selector: string, matches: (item: T) => boolean) =>
  [...document.querySelectorAll<T>(selector)].find(
    (item) => !item.closest('[hidden]') && matches(item),
  )

/** The first by that name: the MPN and manufacturer lines open the same form. */
const button = (name: string | RegExp) =>
  shown<HTMLButtonElement>('button', (item) => {
    const own = item.getAttribute('aria-label') ?? item.textContent
    return typeof name === 'string' ? own === name : name.test(own)
  })

const typed = (name: string) =>
  shown<HTMLInputElement>('label input', (item) => item.closest('label')!.textContent === name)

const canPress = (name: string | RegExp) => button(name)?.disabled === false

async function run(seed: number, steps: number) {
  const random = generator(seed)

  const pick = <T,>(items: readonly T[]) => items[Math.floor(random() * items.length)]

  const log: string[] = []
  let batch = sevenLots()
  let asking: Asking = { fields: FIELDS, basis: 'a' }
  let mount = 0
  let guarded = false
  let out: {
    change: Parameters<CaptureEdit>[0]
    basis?: string
    reply: ReturnType<typeof reply>
  } | null = null
  // What the operator has given and neither saved nor discarded.
  let answer: typeof AGENT | null = null
  let accepted = 0

  function reply() {
    return deferred<Awaited<ReturnType<CaptureEdit>>>()
  }

  const edit: CaptureEdit = (change, _revision, fieldBasis) => {
    expect(out, 'one save at a time').toBeNull()
    out = { change, basis: fieldBasis?.basis, reply: reply() }
    if (change.kind === 'start_part') {
      expect(change.spec?.manufacturer?.mpn, 'the MPN sent').toBe(answer!.mpn)
      expect(fieldBasis?.lot_id, 'the lot answered').toBe(lotId)
    }
    return out.reply.promise
  }

  const view = () => (
    <ExamineView
      key={mount}
      batch={batch}
      lead={undefined}
      edit={edit}
      records={recordsOf(asking)}
      questions={questionsOf(asking)}
      onDirtyChange={(value) => void (guarded = value)}
    />
  )

  const { rerender } = render(view())

  const reload = () => {
    mount += 1
    rerender(view())
  }

  const differs = () =>
    answer !== null && (answer.mpn !== AGENT.mpn || answer.maker !== AGENT.maker)

  const events: Record<string, { can: () => boolean; act: () => void | Promise<void> }> = {
    'show the rest': {
      can: () => canPress(/more lot/),
      act: () => void fireEvent.click(button(/more lot/)!),
    },
    open: {
      can: () => canPress(/^Answer M/) && !typed('MPN'),
      act: () => {
        if (button(/^Answer M/)!.getAttribute('aria-expanded') !== 'true') {
          fireEvent.click(button(/^Answer M/)!)
        }
        fireEvent.click(button('Check and answer')!)
        answer = { ...AGENT }
      },
    },
    'type an MPN': {
      can: () => typed('MPN')?.disabled === false,
      act: () => {
        answer = { ...answer!, mpn: pick([AGENT.mpn, 'A-1', 'B-2']) }
        fireEvent.change(typed('MPN')!, { target: { value: answer.mpn } })
      },
    },
    'type a manufacturer': {
      can: () => typed('Manufacturer')?.disabled === false,
      act: () => {
        answer = { ...answer!, maker: pick([AGENT.maker, 'Kingbright', 'Osram']) }
        fireEvent.change(typed('Manufacturer')!, { target: { value: answer.maker } })
      },
    },
    check: {
      can: () => canPress(/checked my answer/),
      act: () => void fireEvent.click(button(/checked my answer/)!),
    },
    send: {
      can: () => canPress('Confirm identity'),
      act: async () => {
        await act(async () => void fireEvent.click(button('Confirm identity')!))
        expect(out, 'Confirm sends').not.toBeNull()
      },
    },
    accept: {
      can: () =>
        out !== null &&
        (out.basis === undefined ||
          (asking.fields.length > 0 && out.basis === asking.basis.repeat(64))),
      act: async () => {
        const { change, reply: sent } = out!
        out = null
        const drafts =
          change.kind === 'catalogue_draft' && change.op === 'create' ? change.drafts : []
        batch = {
          ...batch,
          revision: String(Number(batch.revision) + 1),
          catalogue_drafts: [...(batch.catalogue_drafts ?? []), ...drafts],
        } as CaptureSnapshotDto
        if (!drafts.length) {
          // The identity is set, which answers its question.
          answer = null
          accepted += 1
          asking = { fields: [], basis: 'z' }
        }
        const reloadsFirst = random() < 0.5
        if (reloadsFirst) {
          reload()
        }
        await act(async () => sent.resolve(batch))
        if (!reloadsFirst) {
          reload()
        }
      },
    },
    refuse: {
      can: () => out !== null,
      act: async () => {
        const { reply: sent } = out!
        out = null
        await act(async () => sent.resolve(false))
      },
    },
    'change the questions': {
      can: () => true,
      act: () => {
        const fields = pick([FIELDS, FIELDS, ['mpn'], ['manufacturer'], []] as const)
        asking = { fields, basis: pick(['a', 'b', 'c']) }
        rerender(view())
      },
    },
    reload: {
      can: () => !guarded && out === null,
      act: () => {
        reload()
        // An answer nobody changed is only an open form.
        answer = typed('MPN') ? answer : null
      },
    },
    'discard the ended answer': {
      can: () => canPress('Discard my answer'),
      act: () => {
        fireEvent.click(button('Discard my answer')!)
        answer = null
      },
    },
    'discard from the batch': {
      // `Batch.tsx` runs one command at a time, so not while a save is out.
      can: () => out === null && random() < 0.2,
      act: () => {
        act(() => forgetSent(batch.id))
        reload()
        answer = null
      },
    },
  }

  try {
    for (let step = 0; step < steps; step += 1) {
      const name = pick(Object.keys(events).filter((key) => events[key].can()))
      log.push(name)
      await events[name].act()
      const held = differs() || out !== null
      expect(guarded, 'guarded').toBe(held)
      if (held) {
        expect(typed('MPN')?.value, 'the MPN on screen').toBe(answer!.mpn)
        expect(typed('Manufacturer')?.value, 'the maker on screen').toBe(answer!.maker)
      }
      if (!answer) {
        expect(typed('MPN'), 'no form left over').toBeUndefined()
      }
    }
    return accepted
  } catch (error) {
    throw new Error(`seed ${seed}: ${log.join(', ')}`, { cause: error })
  } finally {
    cleanup()
    forgetSent('')
  }
}

afterEach(() => forgetSent(''))

test('random sequences of edits, saves, refusals, changed questions and reloads never lose an answer', async () => {
  const seeds = runs('frontend/identity-answer')
  const executed = executedTuples('frontend/identity-answer', 'default')
  let accepted = 0
  try {
    for (let seed = 1; seed <= seeds; seed += 1) {
      const saved = await run(seed, 40)
      accepted += saved
      executed.add(seed, saved)
    }
    expect(accepted, 'answers saved').toBeGreaterThan(0)
  } finally {
    executed.report()
  }
}, 120_000)
