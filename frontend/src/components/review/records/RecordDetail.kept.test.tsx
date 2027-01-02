import { useState } from 'react'
import { act, screen, waitFor } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import { describe, expect, it, vi, type Mock } from 'vitest'
import {
  DEFAULT_DECISION_SETTINGS,
  projectRecords,
  type BatchRecordDto,
  type CaptureObservationDto,
  type CaptureSnapshotDto,
} from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { captureLot, nextCapture } from '@invimport/contracts/testing'
import type { MediaClient } from '#/media/types'
import type { CaptureObserve } from '#/capture/types'
import { recordCatalogue } from '#/components/capture/fixtures/record-catalogue'
import { BatchCommandsProvider, type ApiClients } from '#/context'
import { useDirtySources } from '#/operator/useDirtySources'
import { batchCommands } from '#/test/batch-commands'
import { deferred } from '#/test/deferred'
import { ReadsBatch } from '#/test/live-batch'
import { maker, observationOf } from '#/test/inventree-picks'
import { flagsClient, problemFlag } from '#/test/lot-flags'
import { picker, pickOption } from '#/test/picker'
import { chooses, emptied, id, partA, partB, partC, readBatch, ref } from '#/test/records-stage'
import { render } from '#/test/render'
import { RecordDetail } from './RecordDetail'
import type { RecordSave } from './draft'

const LOT = id(101)

const recordsOf = (capture: CaptureSnapshotDto) =>
  projectRecords({
    capture,
    processing: undefined,
    lotGroups: null,
    settings: DEFAULT_DECISION_SETTINGS,
  }).records

/** The record as Records answers for the batch, which must have it. */
function recordIn(capture: CaptureSnapshotDto, key: string) {
  const record = recordsOf(capture).find((item) => item.key === key)
  expect(record, `${key} of ${recordsOf(capture).map((item) => item.key)}`).toBeDefined()
  return record!
}

/** Another operator takes the Part's new values away. */
const cleared = chooses(readBatch, partA, { mode: 'unset' })

const started = chooses(readBatch, partC, readBatch.parts.find((part) => part.id === partA)!.choice)

/** The lot once merged with another (`recordLineage`, capture/operator-commands.service.ts). */
const retired = nextCapture(readBatch, { events: 1, batch: 1 }, (read) => ({
  ...read,
  lots: [
    ...read.lots.map((lot) =>
      lot.id === LOT || lot.id === id(102) ? { ...lot, retired: true } : lot,
    ),
    captureLot({
      id: id(109),
      label: 'Lots 1 and 2',
      contribution_key: id(209),
      part_subject_id: partA,
      quantity: { mode: 'set', value: '10' },
    }),
  ],
}))

const excluded = nextCapture(readBatch, { events: 1, batch: 1 }, (read) => ({
  ...read,
  lots: read.lots.map((lot) =>
    lot.id === LOT
      ? { ...lot, excluded: { reason: 'Counted twice', at: '2026-12-20T10:00:00.000Z' } }
      : lot,
  ),
}))

type State = { batch: CaptureSnapshotDto; record: BatchRecordDto; dropped?: boolean }

type Form = {
  before: State
  /** What another operator or session made of it, as the page then reads it. */
  after: State
  begin: (user: UserEvent) => Promise<unknown>
  /** A control that only this form has. */
  control: () => HTMLElement | null
  /** Something of the operator's that only the form holds. */
  work: () => HTMLElement | null
  why: RegExp
  clients?: ApiClients
}

const type = (label: string, text: string) => ({
  begin: async (user: UserEvent) => user.type(screen.getByLabelText(label), text),
  work: () => screen.queryByDisplayValue(new RegExp(`${text}$`)),
  control: () => screen.queryByLabelText(label),
})

const pick = (label: string, option: string) => ({
  begin: (user: UserEvent) => pickOption(user, label, option),
  work: () => screen.queryByText(option),
  control: () => screen.queryByRole('combobox', { name: label }),
})

const same = (key: string, batch = readBatch) => ({ batch, record: recordIn(batch, key) })

const company = same('company:manufacturer:12')
const template = same('parameter_template:201')
const part = same(`part:${partA}`)
const stock = same(`stock_item:${LOT}`)

/**
 * Only a value an agent gave a new Part, which the operator hasn't set, still uses it. Records then
 * lists it with nothing to change (`acceptedPartSpec`, contracts/src/records-projection.ts).
 */
const agentsOnly = ({ record }: State, mapped: NonNullable<BatchRecordDto['mapped']>): State => ({
  batch: emptied(emptied(readBatch, partA), partB),
  record: { ...record, target: null, mapped },
})

const without = ({ batch, record }: State, field: keyof BatchRecordDto): State => {
  const { [field]: _gone, ...rest } = record
  return { batch, record: rest as BatchRecordDto }
}

const { choice: chosenA } = readBatch.parts.find((item) => item.id === partA)!

/** A new Part with no supplier yet, which an agent proposed a new one for. */
const unsourced = chooses(readBatch, partA, {
  mode: 'create',
  spec: { ...(chosenA.mode === 'create' ? chosenA.spec : undefined!), supplier: null },
})

const proposing: State = {
  batch: unsourced,
  // As the projection lists it for as long as the Part has no supplier (contracts/src/records-projection.ts).
  record: {
    key: `company:proposed:supplier:${partA}`,
    type: 'company',
    label: 'Digi Key for Carbon film resistor',
    state: 'choose',
    target: null,
    fields: [],
    part_ids: [partA],
    lot_ids: recordIn(unsourced, `part:${partA}`).lot_ids,
    decision: { code: 'company_proposed_new', detail: 'Digi Key is not in InvenTree.' },
    proposed: { role: 'supplier', name: 'Digi Key', reason: null, number: 'DK-1', likely: null },
  },
}

const fetching: State = {
  ...part,
  record: {
    ...part.record,
    datasheet_fetch: { lot_id: LOT, url: 'https://example.com/mcu.pdf' },
  },
}

const drafted = nextCapture(readBatch, { events: 1, batch: 1 }, (read) => ({
  ...read,
  catalogue_drafts: [
    {
      draft_id: id(951),
      kind: 'manufacturer' as const,
      value: { name: 'Kemet' },
      version: '1',
      actor_id: read.actor_id,
      created_at: '2026-12-11T00:00:00.000Z',
    },
  ],
}))

const drafting = same(`company:manufacturer:draft:${id(951)}`, drafted)

/** The batch leaves a retired draft out (`readCatalogueDrafts`, capture/catalogue-drafts.service.ts). */
const undrafted = nextCapture(drafted, { events: 1, batch: 1 }, (read) => ({
  ...read,
  catalogue_drafts: [],
}))

const forms: Record<string, Form> = {
  'a field of a new Part': {
    before: part,
    after: same(`part:${partA}`, cleared),
    ...type('Name', ' 1%'),
    why: /This Part is no longer a new one to create\./,
  },
  'a company part': {
    before: same(`manufacturer_part:${partA}`),
    after: { batch: cleared, record: recordIn(readBatch, `manufacturer_part:${partA}`) },
    ...type('MPN', '-X'),
    why: /The Part this is for is no longer a new one to create\./,
  },
  'a parameter': {
    before: same(`parameter:${partA}:201`),
    after: { batch: cleared, record: recordIn(readBatch, `parameter:${partA}:201`) },
    ...type('Composition', ' film'),
    why: /The Part no longer has this parameter to change\./,
  },
  'another company for every Part': {
    before: company,
    after: agentsOnly(company, { model: 'company', pk: '12' }),
    ...pick('Use another manufacturer', 'Vishay (#601)'),
    why: /No Part has this company chosen any more\./,
  },
  'another template for every Part': {
    before: template,
    after: agentsOnly(template, { model: 'parameter_template', pk: '201' }),
    ...pick('Use another template', 'Resistor type'),
    why: /No Part has this template chosen any more\./,
  },
  'stock details': {
    before: stock,
    after: { batch: retired, record: stock.record },
    ...type('Packaging', 'Tube'),
    why: /This lot was retired or excluded\./,
  },
  'stock details, of a lot then excluded': {
    before: stock,
    after: { batch: excluded, record: stock.record },
    ...type('Packaging', 'Tube'),
    why: /This lot was retired or excluded\./,
  },
  'a new Part’s start': {
    before: same(`part:${partC}`),
    after: same(`part:${partC}`, started),
    ...type('New Part name', 'Film 47R'),
    why: /A Part has been chosen or started since\./,
  },
  'a proposed company’s choice': {
    before: proposing,
    after: { batch: chooses(unsourced, partA, chosenA), record: proposing.record },
    ...pick('Use another supplier', 'DigiKey (#602)'),
    why: /This company is no longer proposed\./,
  },
  'a catalogue draft': {
    before: drafting,
    after: { batch: undrafted, record: drafting.record },
    ...type('Name', ' Electronics'),
    why: /This record is no longer a draft\./,
  },
  'a datasheet fetch not confirmed': {
    before: fetching,
    after: without(fetching, 'datasheet_fetch'),
    begin: async (user) => {
      await user.click(screen.getByRole('button', { name: 'Fetch PDF' }))
      await screen.findByRole('button', { name: 'Stop trying' })
    },
    work: () => screen.queryByRole('button', { name: 'Try again' }),
    control: () => screen.queryByRole('button', { name: 'Fetch PDF' }),
    why: /Records no longer offers this datasheet to fetch\./,
    clients: {
      media: {
        fetchDatasheet: async () => {
          throw new IntakeRequestError(503, 'unavailable')
        },
      } as unknown as MediaClient,
    },
  },
}

/** The record as `RecordsStage` shows it, with the page's own account of unsaved work. */
function open({
  before,
  clients,
  observe,
}: Pick<Form, 'before' | 'clients'> & { observe?: CaptureObserve }) {
  const save = vi.fn<RecordSave>(async () => true)
  const told = vi.fn()
  const editOrUnknown = vi.fn(async () => null)
  const commands = batchCommands({ editOrUnknown, ...(observe ? { observe } : {}) })

  let show: (state: State) => void = () => {}

  function Stage() {
    const [state, setState] = useState(before)
    const drafts = useDirtySources(told)
    show = setState
    return (
      <BatchCommandsProvider value={commands}>
        <ReadsBatch batch={state.batch} />
        <RecordDetail
          {...state}
          save={save}
          disabled={state.dropped === true}
          dirty={drafts.dirty}
          reportFor={drafts.forSource}
        />
      </BatchCommandsProvider>
    )
  }

  render(<Stage />, { clients })
  return { save, editOrUnknown, told, show: (state: State) => act(() => show(state)) }
}

const notice = (why: RegExp) =>
  screen.queryAllByRole('alert').filter((item) => why.test(item.textContent))

const discard = () => screen.getByRole('button', { name: 'Discard this change' })

/** The batch and Records are read apart, so one can be ahead of the other for a while. */
const orders: [string, (form: Form) => State][] = [
  ['the batch', ({ before, after }) => ({ batch: after.batch, record: before.record })],
  ['Records', ({ before, after }) => ({ batch: before.batch, record: after.record })],
]

const cases = Object.entries(forms).flatMap(([name, form]) =>
  orders.map(([first, order]) => {
    const between = order(form)
    // Some forms turn on one of the two reads, so the other changes nothing for them.
    const changes = JSON.stringify(between) !== JSON.stringify(form.before)
    return { name, first, form, between, changes }
  }),
)

/** Whether the page was last told of unsaved work, named or not. */
const unsaved = (told: Mock) => told.mock.lastCall?.[0]

describe.each(cases)('$name, with $first read first', ({ form, between, changes }) => {
  it('stays with its unsaved work once it can’t be saved, until that is discarded', async () => {
    const user = userEvent.setup()
    const { told, save, show } = open(form)
    await form.begin(user)
    expect(form.work()).not.toBeNull()
    expect(unsaved(told)).toBe(true)
    show(between)
    expect(notice(form.why)).toHaveLength(changes ? 1 : 0)
    expect(form.work()).not.toBeNull()
    expect(unsaved(told)).toBe(true)
    show(form.after)
    expect(notice(form.why)).toHaveLength(1)
    expect(form.work()).not.toBeNull()
    expect(unsaved(told)).toBe(true)
    for (const button of screen.queryAllByRole('button', {
      name: /^(Save|Start|Use|Try|Retire)/,
    })) {
      expect(button, button.textContent).toBeDisabled()
    }
    await user.click(discard())
    expect(form.work()).toBeNull()
    expect(notice(form.why)).toHaveLength(0)
    expect(unsaved(told)).toBe(false)
    expect(screen.getByRole('heading', { level: 2 })).toHaveFocus()
    expect(save).not.toHaveBeenCalled()
  })

  it('goes with nothing unsaved, and gives the title the focus it had', () => {
    const { show, told } = open(form)
    act(() => form.control()!.focus())
    show(between)
    if (changes) {
      expect(form.control()).toBeNull()
    }
    show(form.after)
    expect(form.control()).toBeNull()
    expect(screen.getByRole('heading', { level: 2 })).toHaveFocus()
    expect(notice(form.why)).toHaveLength(0)
    expect(told).not.toHaveBeenCalledWith(true)
    expect(screen.queryByRole('button', { name: 'Discard this change' })).toBeNull()
  })
})

it('keeps a template’s chosen mapping and the Parts left out of it', async () => {
  const user = userEvent.setup()
  const { show } = open({ before: template })
  await pickOption(user, 'Use another template', 'Resistor type')
  await pickOption(user, 'Mapping in Resistors', 'Category 81 / template 202')
  await user.click(screen.getByRole('checkbox', { name: 'Exclude Ceramic capacitor' }))
  const gone = agentsOnly(template, { model: 'parameter_template', pk: '201' })
  for (const state of [{ batch: gone.batch, record: template.record }, gone]) {
    show(state)
    expect(screen.getByText('Category 81 / template 202')).toBeVisible()
    expect(screen.getByRole('checkbox', { name: 'Exclude Ceramic capacitor' })).toBeChecked()
  }
})

it('stays closed when a fetch it was discarded with fails later', async () => {
  const user = userEvent.setup()
  const fetched = deferred<never>()
  const media = { fetchDatasheet: () => fetched.promise } as unknown as MediaClient
  const { told, show } = open({ before: fetching, clients: { media } })
  await user.click(screen.getByRole('button', { name: 'Fetch PDF' }))
  show(without(fetching, 'datasheet_fetch'))
  await user.click(discard())
  told.mockClear()
  await act(async () => fetched.reject(new IntakeRequestError(503, 'unavailable')))
  expect(screen.queryByRole('region', { name: 'Datasheet file' })).toBeNull()
  expect(told).not.toHaveBeenCalled()
})

describe('a new Part that was started, but whose answer was lost', () => {
  const before = same(`part:${partC}`)

  /** The batch once Part C is a new one of this name, in Resistors. */
  const startedAs = (name: string) =>
    chooses(readBatch, partC, {
      mode: 'create',
      spec: {
        name,
        category: ref(901, 'category'),
        parameters: [],
        manufacturer: null,
        supplier: null,
        tags: [],
      },
    })

  async function start() {
    const user = userEvent.setup()
    const page = open({ before })
    page.save.mockResolvedValue(null)
    await user.type(screen.getByLabelText('New Part name'), ' Film 47R ')
    await pickOption(user, 'Existing category', 'Resistors')
    await user.click(screen.getByRole('button', { name: 'Start a new Part' }))
    expect(page.save).toHaveBeenCalledOnce()
    expect(page.told).toHaveBeenLastCalledWith(true)
    return page
  }

  it.each(['the batch', 'Records'])(
    'is not unsaved once it is read, with %s first',
    async (first) => {
      const { told, show } = await start()
      const after = same(`part:${partC}`, startedAs('Film 47R'))
      show(
        first === 'the batch'
          ? { batch: after.batch, record: before.record }
          : { batch: before.batch, record: after.record },
      )
      show(after)
      expect(screen.queryByLabelText('New Part name')).toBeNull()
      expect(screen.queryByRole('button', { name: 'Discard this change' })).toBeNull()
      expect(told).toHaveBeenLastCalledWith(false)
    },
  )

  it('stays unsaved when another Part was started instead', async () => {
    const { told, show } = await start()
    show(same(`part:${partC}`, startedAs('Film 10R')))
    expect(screen.getByLabelText('New Part name')).toHaveValue(' Film 47R ')
    expect(discard()).toBeVisible()
    expect(unsaved(told)).toBe(true)
  })
})

it('carries on with the work once it can be saved again', async () => {
  const user = userEvent.setup()
  const { editOrUnknown, show } = open({ before: part })
  await user.type(screen.getByLabelText('Name'), ' 1%')
  show(same(`part:${partA}`, cleared))
  expect(screen.getByLabelText('Name')).toBeDisabled()
  const choice = readBatch.parts.find((item) => item.id === partA)!.choice
  show(same(`part:${partA}`, chooses(cleared, partA, choice)))
  expect(screen.queryByRole('button', { name: 'Discard this change' })).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Save name' }))
  expect(editOrUnknown).toHaveBeenCalledOnce()
  expect(editOrUnknown.mock.calls[0]).toContainEqual(
    expect.objectContaining({
      operation: { op: 'set_name', value: 'Carbon film resistor 1%', base: 'Carbon film resistor' },
    }),
  )
})

it('shows the record a pick was reading when the form closed, once it is read', async () => {
  const user = userEvent.setup()
  const kemet = maker('700', 'Kemet')
  const reading = deferred<CaptureObservationDto | null>()
  const observed = observationOf(kemet, readBatch)
  const { told, show } = open({
    before: company,
    clients: { catalogue: recordCatalogue([kemet], readBatch) },
    observe: () => reading.promise,
  })
  await pickOption(user, 'Use another manufacturer', /Kemet/)
  const gone = agentsOnly(company, { model: 'company', pk: '12' })
  show(gone)
  expect(screen.getByText(/^Reading /)).toBeVisible()
  const observations = [...gone.batch.observations, observed]
  show({ ...gone, batch: { ...gone.batch, observations } })
  await act(async () => reading.resolve(observed))
  expect(screen.queryByText(/^Reading /)).toBeNull()
  expect(picker('Use another manufacturer').closest('[class*="control"]')).toHaveTextContent(
    'Kemet',
  )
  expect(unsaved(told)).toBe(true)
})

it('closes a form whose only work was a read that failed', async () => {
  const reading = deferred<CaptureObservationDto | null>()
  const { told, show } = open({
    before: company,
    clients: { catalogue: recordCatalogue([maker('700', 'Kemet')], readBatch) },
    observe: () => reading.promise,
  })
  await pickOption(userEvent.setup(), 'Use another manufacturer', /Kemet/)
  show(agentsOnly(company, { model: 'company', pk: '12' }))
  await act(async () => reading.resolve(null))
  expect(screen.queryByLabelText('Use another manufacturer')).toBeNull()
  expect(told).toHaveBeenLastCalledWith(false)
})

describe.each(Object.entries(forms))('%s, in a record the batch no longer has', (_name, form) => {
  const dropped = { ...form.before, dropped: true }

  it('stays with its unsaved work, under the record’s own notice', async () => {
    const { told, show } = open(form)
    await form.begin(userEvent.setup())
    show(dropped)
    expect(form.work()).not.toBeNull()
    expect(unsaved(told)).toBe(true)
    // The page's own notice says why, and discards everything in the record.
    expect(notice(form.why)).toHaveLength(0)
    expect(screen.queryByRole('button', { name: 'Discard this change' })).toBeNull()
  })

  it('goes with nothing unsaved', () => {
    const { show } = open(form)
    show(dropped)
    expect(form.control()).toBeNull()
  })
})

it('keeps only the forms with unsaved work in a record the batch no longer has', async () => {
  const { batch, record } = same(`part:${partC}`)
  const offering = {
    batch,
    record: {
      ...record,
      datasheet_fetch: { lot_id: record.lot_ids[0]!, url: 'https://example.com/mcu.pdf' },
    },
  }
  const media = { fetchDatasheet: vi.fn() } as unknown as MediaClient
  const { show } = open({ before: offering, clients: { media } })
  await userEvent.type(screen.getByLabelText('New Part name'), 'Film 47R')
  show({ ...offering, dropped: true })
  expect(screen.getByLabelText('New Part name')).toHaveValue('Film 47R')
  expect(screen.queryByRole('region', { name: 'Datasheet file' })).toBeNull()
})

it('settles no flag for a lot that is excluded, and keeps the reason', async () => {
  const user = userEvent.setup()
  // The server still settles the flags of a lot that is excluded (`processing/flags/lot-flags.service.ts`).
  const { processing } = flagsClient(readBatch.id, [problemFlag(LOT)])
  const { show } = open({ before: stock, clients: { processing } })
  await user.click(await screen.findByRole('button', { name: 'Resolve' }))
  await user.type(screen.getByLabelText('How did you settle it?'), 'It is 0805')
  for (const state of [
    { ...stock, batch: excluded },
    { ...stock, batch: excluded, dropped: true },
  ]) {
    show(state)
    expect(screen.getByLabelText('How did you settle it?')).toHaveValue('It is 0805')
    expect(screen.getByRole('button', { name: 'Resolve problem' })).toBeDisabled()
  }
})

it('never offers one datasheet’s retry for another', async () => {
  const user = userEvent.setup()
  const fetchDatasheet = vi.fn<NonNullable<MediaClient['fetchDatasheet']>>(async () => {
    throw new IntakeRequestError(503, 'unavailable')
  })
  const other = {
    ...fetching,
    record: {
      ...fetching.record,
      datasheet_fetch: { lot_id: LOT, url: 'https://example.com/other.pdf' },
    },
  }
  const { show } = open({
    before: fetching,
    clients: { media: { fetchDatasheet } as unknown as MediaClient },
  })
  await user.click(screen.getByRole('button', { name: 'Fetch PDF' }))
  await screen.findByRole('button', { name: 'Stop trying' })
  show(without(fetching, 'datasheet_fetch'))
  show(other)
  expect(screen.getByRole('link', { name: /mcu\.pdf/ })).toBeVisible()
  expect(screen.getByRole('button', { name: 'Try again' })).toBeDisabled()
  expect(screen.getByText(/can’t be fetched again from here/)).toBeVisible()
  await user.click(discard())
  expect(screen.getByRole('link', { name: /other\.pdf/ })).toBeVisible()
  expect(screen.getByRole('heading', { level: 2 })).toHaveFocus()
  await user.click(screen.getByRole('button', { name: 'Fetch PDF' }))
  expect(fetchDatasheet.mock.lastCall![1]).toMatchObject({ url: 'https://example.com/other.pdf' })
})

describe('a parameter on its Part', () => {
  const spec = (batch: CaptureSnapshotDto) => {
    const { choice } = batch.parts.find((item) => item.id === partA)!
    return choice.mode === 'create' ? choice.spec : undefined!
  }

  it('keeps its name in the notice once its drafted template has gone too', async () => {
    const template = { draft_id: id(952), kind: 'parameter_template' as const }
    const link = { draft_id: id(953), kind: 'category_parameter' as const }
    const named = nextCapture(readBatch, { events: 2, batch: 2 }, (read) => {
      const made = {
        version: '1',
        actor_id: read.actor_id,
        created_at: '2026-12-11T00:00:00.000Z',
      }
      const value = { name: 'Body size', units: null, choices: [], checkbox: false }
      const { category } = spec(read)
      return {
        ...read,
        catalogue_drafts: [
          { ...template, value, ...made },
          { ...link, value: { category, template }, ...made },
        ],
      }
    })
    const drafted = { template, category_mapping: link, value: '0805' }
    const using = chooses(named, partA, {
      mode: 'create',
      spec: { ...spec(named), parameters: [drafted] },
    })
    const unused = chooses(using, partA, {
      mode: 'create',
      spec: { ...spec(using), parameters: [] },
    })
    const retiredToo = nextCapture(unused, { events: 2, batch: 2 }, (read) => ({
      ...read,
      catalogue_drafts: [],
    }))
    const { show } = open({ before: same(`part:${partA}`, using) })
    await userEvent.type(screen.getByLabelText('Body size (new)'), ' in')
    show(same(`part:${partA}`, unused))
    show(same(`part:${partA}`, retiredToo))
    expect(notice(/Body size \(new\) was removed from this Part\./)).toHaveLength(1)
  })

  const removed = chooses(readBatch, partA, {
    mode: 'create',
    spec: { ...spec(readBatch), parameters: [] },
  })

  it('stays with an unsaved value once removed elsewhere, and says which it was', async () => {
    const user = userEvent.setup()
    const { told, show } = open({ before: part })
    await user.type(screen.getByLabelText('Composition'), ' film')
    show(same(`part:${partA}`, removed))
    expect(notice(/Composition was removed from this Part\./)).toHaveLength(1)
    expect(screen.getByLabelText('Composition')).toHaveValue('Carbon film')
    expect(screen.getByLabelText('Name')).toBeEnabled()
    await user.click(discard())
    expect(screen.queryByLabelText('Composition')).toBeNull()
    expect(told).toHaveBeenLastCalledWith(false)
  })

  it('goes with what was typed for it when the operator removes it here', async () => {
    const user = userEvent.setup()
    const { save, told, show } = open({ before: part })
    save.mockImplementation(async () => {
      show(same(`part:${partA}`, removed))
      return true
    })
    await user.type(screen.getByLabelText('Composition'), ' film')
    await user.click(screen.getByRole('button', { name: 'Remove Composition' }))
    await waitFor(() => expect(screen.queryByLabelText('Composition')).toBeNull())
    expect(told).toHaveBeenLastCalledWith(false)
    expect(screen.queryByRole('button', { name: 'Discard this change' })).toBeNull()
  })

  it('keeps what was typed when its removal is refused', async () => {
    const { save, told } = open({ before: part })
    save.mockResolvedValue(false)
    await userEvent.type(screen.getByLabelText('Composition'), ' film')
    await userEvent.click(screen.getByRole('button', { name: 'Remove Composition' }))
    expect(screen.getByLabelText('Composition')).toHaveValue('Carbon film')
    expect(unsaved(told)).toBe(true)
  })
})

it('keeps the reason typed for a flag whose lot is retired', async () => {
  const user = userEvent.setup()
  const { processing, held } = flagsClient(readBatch.id, [problemFlag(LOT)])
  const { told, show } = open({ before: stock, clients: { processing } })
  await user.click(await screen.findByRole('button', { name: 'Resolve' }))
  await user.type(screen.getByLabelText('How did you settle it?'), 'It is 0805')
  // The server leaves a retired lot's flags out (`processing/flags/lot-flags.service.ts`), which
  // the page can read after the batch.
  held.flags = []
  show({ batch: retired, record: stock.record })
  expect(screen.getByRole('button', { name: 'Resolve problem' })).toBeDisabled()
  expect(screen.getByText(/so your reason can’t be sent/)).toBeVisible()
  expect(screen.getByLabelText('How did you settle it?')).toHaveValue('It is 0805')
  expect(unsaved(told)).toBe(true)
})
