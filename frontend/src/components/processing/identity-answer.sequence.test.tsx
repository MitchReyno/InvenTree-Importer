import { act, cleanup, fireEvent } from '@testing-library/react'
import { executedTuples, runs } from '@invimport/test-kit'
import { afterEach, expect, test } from 'vitest'
import {
  editedManufacturer,
  isDraftReference,
  manufacturersNamed,
  type BatchRecordDto,
  type CaptureSnapshotDto,
  type CatalogueDraftDto,
  type FieldQuestionDto,
} from '@invimport/contracts'
import { nextCapture } from '@invimport/contracts/testing'
import type { CaptureEdit, Replan } from '#/capture/types'
import { forgetSent } from '#/records/sent-answers'
import { deferred } from '#/test/deferred'
import {
  IDENTITY_IDS,
  identityBatch,
  identityId,
  identityRef,
  identitySpec,
} from '#/test/identity-batch'
import { render } from '#/test/render'
import { ExamineView } from './ExamineView'

/*
 * Checked over random sequences of opening, editing, sending, accepted and refused saves, changed
 * and closed questions, reloads and discards, on a lot after the ones Examine lists at first:
 *
 * 1. Until an answer is saved or discarded, its form is on screen with what was typed.
 * 2. Leaving the page is guarded for exactly that long.
 * 3. A manufacturer whose name several companies have is saved only as the one the operator chose.
 *
 * What the batch around it does here is what `Batch.tsx` does: a save that is accepted gives
 * Processing the newer batch, before or after the form hears of it; a refused one does not; news
 * from elsewhere is never taken while something is unsaved; and only a discard asked of the batch
 * remounts Processing. The
 * server refuses an identity whose question closed or changed since (`checkFieldBasis`, called in
 * intake-server `capture.service.ts`), and one whose manufacturer isn't the only one its name could
 * be (`checkNamedCompany`, there too), so only a save it could accept is accepted here. A
 * company a session reads joins the server's batch with an event and no new revision (`observe`,
 * there too), and `Batch.tsx` takes what was read since once an answer needs a choice
 * (`takeObservations`). Agents' publishes move the batch's revision on while a draft keeps the one
 * it was made on; the server refuses a save naming an older one (`lockCaptureForEdit`), and
 * `Batch.tsx` has it planned again.
 */

const lotId = IDENTITY_IDS.lot
type Part = CaptureSnapshotDto['parts'][number]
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

/** The answer's lot comes last of six, so Examine leaves it out until asked to show the rest. */
function sixLots(): CaptureSnapshotDto {
  const batch = identityBatch()
  const others = Array.from({ length: 5 }, (_, index) => ({
    ...batch.lots[0],
    id: identityId(400 + index),
    label: `Lot ${index}`,
    contribution_key: identityId(450 + index),
  }))
  const lots = [...others, batch.lots[0]].map((lot, index) => ({
    ...lot,
    evidence_observation_ids: [identityId(500 + index)],
  }))
  const evidence_observations = lots.map((lot, index) => ({
    id: identityId(500 + index),
    evidence_version_id: identityId(600),
    supersedes_observation_id: null,
    origin: 'agent',
    agent_session_id: lot.agent_session_id,
    operator_edited: false,
    revision: '1',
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
  return identityBatch(undefined, { lots, evidence_observations })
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

// Looked up directly: role queries over every lot take most of a second a run.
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

const whichMaker = () =>
  shown<HTMLInputElement>('input[role=combobox]', (item) =>
    [...(item.labels ?? [])].some((label) => label.textContent === 'Which manufacturer'),
  )

const canPress = (name: string | RegExp) => button(name)?.disabled === false

const sentMpn = (change: Parameters<CaptureEdit>[0]) =>
  change.kind === 'start_part' ? change.spec?.manufacturer?.mpn : undefined

/** The batch once `start_part` has started the lot's Part with the identity. */
const withIdentity = (batch: CaptureSnapshotDto, manufacturer: object) =>
  nextCapture(batch, { events: 1, batch: 1, lots: { [lotId]: 1 } }, (read) => {
    const choice = { mode: 'create', spec: identitySpec(manufacturer) } as Part['choice']
    return {
      ...read,
      parts: [{ id: IDENTITY_IDS.part, label: 'Red LED', revision: '1', choice }],
      lots: read.lots.map((lot) =>
        lot.id === lotId
          ? { ...lot, part_subject_id: IDENTITY_IDS.part, operator_edited: true }
          : lot,
      ),
    }
  })

const LIKELY = new Set([
  'type an MPN',
  'type a manufacturer',
  'choose a manufacturer',
  'a session reads a company',
  'send',
  'plan it again',
  'accept',
  'name the companies',
  'refuse',
  'load current values',
])

async function run(seed: number, steps: number) {
  const random = generator(seed)

  const pick = <T,>(items: readonly T[]) => items[Math.floor(random() * items.length)]

  const log: string[] = []
  // The batch as the page holds it, and as the server does.
  let batch = sixLots()
  let server = batch
  let asking: Asking = { fields: FIELDS, basis: 'a' }
  let mount = 0
  let guarded = false
  let out: {
    change: Parameters<CaptureEdit>[0]
    basis?: string
    name?: string | null
    revision: string
    replan: Replan
    reply: ReturnType<typeof reply>
  } | null = null
  // What the operator has given and neither saved nor discarded.
  let answer: typeof AGENT | null = null
  let accepted = 0
  // The company chosen for the name typed, when several have it.
  let chosen: string | null = null
  let choices = 0
  // Sent and refused, so it outlives the form, and may load current values to try again.
  let refused = false

  function reply() {
    return deferred<Awaited<ReturnType<CaptureEdit>>>()
  }

  const checked = (change: Parameters<CaptureEdit>[0], basis?: { lot_id: string }) => {
    if (editedManufacturer(change)) {
      expect(sentMpn(change), 'the MPN sent').toBe(answer!.mpn)
    } else {
      expect(change.kind).toBe('catalogue_draft')
    }
    expect(basis?.lot_id, 'the lot answered').toBe(lotId)
    return change
  }

  const edit: CaptureEdit = (change, revision, basis, replan) => {
    expect(out, 'one save at a time').toBeNull()
    out = {
      change: checked(change, basis),
      basis: basis?.basis,
      name: basis?.manufacturer_name,
      revision: revision ?? batch.revision,
      replan: replan!,
      reply: reply(),
    }
    return out.reply.promise
  }

  const movedOn = (drafts: readonly CatalogueDraftDto[]) =>
    nextCapture(server, { events: 1, batch: 1 }, (read) => ({
      ...read,
      catalogue_drafts: [
        ...read.catalogue_drafts,
        ...drafts.map((draft) => ({
          ...draft,
          version: read.revision,
          actor_id: read.actor_id,
          created_at: '2026-12-01T00:00:00.000Z',
        })),
      ],
    }))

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

  /** The newer batch, as a read or a save's reply brings it. */
  const follow = () => rerender(view())

  const differs = () =>
    answer !== null && (answer.mpn !== AGENT.mpn || answer.maker !== AGENT.maker || chosen !== null)

  /** What the server makes of the manufacturer sent, by the name it was found from. */
  // The question is checked first, and one that moved on is refused whatever the name means.
  const stillAsked = () => asking.fields.length > 0 && out!.basis === asking.basis.repeat(64)

  const makerVerdict = () => {
    const { change, name } = out!
    if (typeof name !== 'string') {
      return 'taken'
    }
    const named = manufacturersNamed(server, name)
    if (named.length > 1) {
      return 'ambiguous'
    }
    const given = editedManufacturer(change)
    const pk = given && !isDraftReference(given) ? given.pk : undefined
    return pk === named[0]?.pk ? 'taken' : 'moved on'
  }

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
        chosen = null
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
        const maker = pick([AGENT.maker, 'Kingbright', 'Osram'])
        chosen = maker === answer!.maker ? chosen : null
        answer = { ...answer!, maker }
        fireEvent.change(typed('Manufacturer')!, { target: { value: maker } })
      },
    },
    'choose a manufacturer': {
      can: () => whichMaker()?.disabled === false,
      act: () => {
        chosen = pick(manufacturersNamed(batch, answer!.maker)).pk
        choices += 1
        fireEvent.keyDown(whichMaker()!, { key: 'ArrowDown' })
        fireEvent.click(shown('[role=option]', (item) => item.textContent.includes(`#${chosen})`))!)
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
        const asks = manufacturersNamed(batch, answer!.maker).length > 1 && chosen === null
        expect(out === null, 'Confirm asks which company first').toBe(asks)
      },
    },
    accept: {
      can: () =>
        out !== null &&
        out.revision === server.revision &&
        stillAsked() &&
        makerVerdict() === 'taken',
      act: async () => {
        const { change, reply: sent } = out!
        out = null
        const drafts =
          change.kind === 'catalogue_draft' && change.op === 'create' ? change.drafts : []
        const given = editedManufacturer(change)
        server = given
          ? withIdentity(server, { company: given, mpn: sentMpn(change)! })
          : movedOn(drafts)
        batch = server
        if (given) {
          const pks = manufacturersNamed(server, answer!.maker).map(({ pk }) => pk)
          const pk = isDraftReference(given) ? undefined : given.pk
          expect(pk, 'the company saved').toBe(pks.length > 1 ? chosen : pks[0])
          // The identity is set, which answers its question.
          answer = null
          chosen = null
          accepted += 1
          asking = { fields: [], basis: 'z' }
        }
        const followsFirst = random() < 0.5
        if (followsFirst) {
          follow()
        }
        await act(async () => sent.resolve(batch))
        if (!followsFirst) {
          follow()
        }
      },
    },
    'name the companies': {
      can: () =>
        out !== null &&
        out.revision === server.revision &&
        stillAsked() &&
        makerVerdict() === 'ambiguous',
      act: async () => {
        const { reply: sent } = out!
        out = null
        batch = { ...batch, observations: server.observations }
        rerender(view())
        await act(async () => sent.resolve(false))
        refused = true
        expect(whichMaker(), 'the companies to choose from').toBeDefined()
      },
    },
    refuse: {
      can: () => out !== null,
      act: async () => {
        const { reply: sent } = out!
        out = null
        await act(async () => sent.resolve(false))
        refused = true
      },
    },
    'an agent publishes': {
      can: () => random() < 0.3,
      act: () => {
        const known = server.catalogue_drafts.length > 0
        const kind = 'manufacturer' as const
        const draft = { draft_id: identityId(700), kind, value: { name: 'Kingbright' } }
        // It may even have drafted the manufacturer the operator is giving.
        server = movedOn(known || random() < 0.7 ? [] : [draft])
      },
    },
    'a session reads a company': {
      // Most tellingly while a save is out, before the server checks it.
      can: () => out !== null || random() < 0.3,
      act: () => {
        const company = server.observations.find(({ model }) => model === 'company')!
        const [pk, label] = pick([
          ['62', 'LITE-ON'],
          ['63', 'Kingbright'],
        ])
        const read = { ...company, id: identityId(800 + Number(pk)), pk, label }
        if (!server.observations.some(({ id }) => id === read.id)) {
          server = nextCapture(server, { events: 1 }, (held) => ({
            ...held,
            observations: [...held.observations, read],
          }))
        }
      },
    },
    'plan it again': {
      can: () =>
        out !== null &&
        (out.revision !== server.revision || (stillAsked() && makerVerdict() === 'moved on')),
      act: async () => {
        const next = out!.replan(server)
        if ('problem' in next) {
          // Several companies have the name now, which only the operator can settle.
          expect(manufacturersNamed(server, answer!.maker).length).toBeGreaterThan(1)
          const { reply: sent } = out!
          out = null
          batch = { ...batch, observations: server.observations }
          rerender(view())
          await act(async () => sent.resolve(false))
          refused = true
          expect(whichMaker(), 'the companies to choose from').toBeDefined()
          return
        }
        out = {
          ...out!,
          change: checked(next.change, next.field_basis),
          basis: next.field_basis?.basis,
          name: next.field_basis?.manufacturer_name,
          revision: server.revision,
        }
      },
    },
    'change the questions': {
      // A Part with a manufacturer has its identity from the operator, which is never asked again.
      can: () => server.parts.length === 0,
      act: () => {
        const fields = pick([FIELDS, FIELDS, ['mpn'], ['manufacturer'], []] as const)
        asking = { fields, basis: pick(['a', 'b', 'c']) }
        rerender(view())
      },
    },
    'take a newer batch': {
      can: () => !guarded && out === null,
      act: () => {
        batch = server
        follow()
        // An answer nobody changed is only an open form.
        answer = typed('MPN') ? answer : null
      },
    },
    'load current values': {
      can: () => refused && out === null,
      act: () => {
        batch = server
        follow()
      },
    },
    'discard the answer': {
      can: () => canPress('Discard my answer'),
      act: () => {
        fireEvent.click(button('Discard my answer')!)
        answer = null
        chosen = null
      },
    },
    'discard from the batch': {
      // `Batch.tsx` runs one command at a time, so not while a save is out.
      can: () => out === null && random() < 0.2,
      act: () => {
        act(() => forgetSent(batch.id))
        batch = server
        reload()
        answer = null
        chosen = null
      },
    },
  }

  try {
    for (let step = 0; step < steps; step += 1) {
      const able = Object.keys(events).filter((key) => events[key].can())
      // Editing, saving and trying again are likelier, so most runs refuse and save an edited answer.
      const likely = able.filter((key) => LIKELY.has(key))
      const name = pick([...able, ...likely, ...likely])
      log.push(name)
      await events[name].act()
      const held = differs() || out !== null
      expect(guarded, 'guarded').toBe(held)
      if (held) {
        expect(typed('MPN')?.value, 'the MPN on screen').toBe(answer!.mpn)
        expect(typed('Manufacturer')?.value, 'the maker on screen').toBe(answer!.maker)
      }
      if (!answer) {
        refused = false
        expect(typed('MPN'), 'no form left over').toBeUndefined()
      }
    }
    return { accepted, choices }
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
  let chosen = 0
  try {
    for (let seed = 1; seed <= seeds; seed += 1) {
      const { accepted: saved, choices } = await run(seed, 40)
      accepted += saved
      chosen += choices
      executed.add(seed, saved)
    }
    expect(accepted, 'answers saved').toBeGreaterThan(0)
    expect(chosen, 'companies chosen').toBeGreaterThan(0)
  } finally {
    executed.report()
  }
})
