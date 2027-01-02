import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  applyRecordChange,
  type BatchRecordDto,
  type CaptureEditDto,
  type CaptureSnapshotDto,
  type RecordChangeDto,
} from '@invimport/contracts'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { BatchCommandsProvider } from '#/context'
import { specOf } from '#/records/model'
import { batchCommands } from '#/test/batch-commands'
import { ReadsBatch } from '#/test/live-batch'
import { pickOption, pickerText } from '#/test/picker'
import { render } from '#/test/render'
import { batch, entry, open, partA, partB, records, ref } from '#/test/records-stage'
import { RecordsStage } from './RecordsStage'

type User = ReturnType<typeof userEvent.setup>
type Operation = RecordChangeDto['operation']

const part = { kind: 'part', part_subject_id: partA } as const
const carbon = {
  template: ref(903, 'parameter_template'),
  category_mapping: ref(905, 'category_parameter'),
  value: 'Carbon',
}
const composition = { kind: 'parameter', part_subject_id: partA, template_pk: '201' } as const
const supplierPart = { kind: 'supplier_part', part_subject_id: partA } as const
const maker = { company: ref(909, 'company'), mpn: 'CF-47' }
const manufacturerPart: BatchRecordDto = {
  ...records.records.find((record) => record.type === 'supplier_part')!,
  key: `manufacturer_part:${partA}`,
  type: 'manufacturer_part',
  label: 'CF-47 · Carbon film resistor',
  target: { kind: 'manufacturer_part', part_subject_id: partA },
}

/** A manufacturer is proposed only while its Part has none (`contracts/src/records-projection.ts`). */
function proposedFor(batch: CaptureSnapshotDto): BatchRecordDto[] {
  return specOf(batch, partA)?.manufacturer
    ? []
    : [
        entry({
          key: 'company:proposed:manufacturer:vsy',
          type: 'company',
          label: 'VSY',
          state: 'choose',
          part_ids: [partA],
          proposed: {
            role: 'manufacturer',
            name: 'VSY',
            reason: 'The reel label reads VSY',
            number: 'R-10',
            likely: null,
          },
        }),
      ]
}

const yageo = { company: ref(909, 'company'), sku: 'S-47' }

const change = (target: RecordChangeDto['target'], operation: Operation): RecordChangeDto => ({
  kind: 'record',
  target,
  operation,
})

function applied(batch: CaptureSnapshotDto, edit: RecordChangeDto): CaptureSnapshotDto {
  const { specs } = applyRecordChange(batch, edit)
  return {
    ...batch,
    revision: String(Number(batch.revision) + 1),
    parts: batch.parts.map((item) =>
      specs.has(item.id)
        ? { ...item, choice: { mode: 'create', spec: specs.get(item.id)! } }
        : item,
    ),
  } as CaptureSnapshotDto
}

/**
 * Review with one save refused for its revision, as the server does when `elsewhere` was saved
 * first; loading current values brings that in. With `lost`, that save was stored and only its
 * answer was lost. Later saves are applied, checking each edit's base as the server does.
 */
function Stage({
  elsewhere,
  lost,
  start,
  later,
  sent,
}: {
  elsewhere: RecordChangeDto[]
  later: RecordChangeDto[]
  lost: boolean
  start: CaptureSnapshotDto
  sent: (operation: Operation) => void
}) {
  const [current, setCurrent] = useState(start)
  const [refused, setRefused] = useState<RecordChangeDto | null>(null)
  const [loaded, setLoaded] = useState(false)

  async function edit(edit: CaptureEditDto['change']) {
    if (edit.kind !== 'record') {
      return false
    }
    sent(edit.operation)
    if (!loaded) {
      setRefused(edit)
      return false
    }
    const saved = applied(current, edit)
    setCurrent(saved)
    return saved
  }

  function load() {
    setLoaded(true)
    setCurrent((value) =>
      [...(lost && refused ? [refused] : []), ...elsewhere].reduce(applied, value),
    )
  }

  return (
    <BatchCommandsProvider
      value={batchCommands({
        edit,
        editOrUnknown: async (change) => (await edit(change)) || (lost && !loaded ? null : false),
        observe: vi.fn(async () => null),
      })}
    >
      <ReadsBatch batch={current} />
      <button onClick={() => setCurrent((value) => later.reduce(applied, value))}>
        Another tab saves
      </button>
      <button onClick={load}>The page reads again</button>
      <RecordsStage
        batch={current}
        client={{
          read: async () => ({
            ...records,
            revision: current.revision,
            records: [...records.records, manufacturerPart, ...proposedFor(current)].map(
              (record): BatchRecordDto => {
                const sharing = record.key === 'company:supplier:12'
                return sharing ? { ...record, part_ids: [partA, partB] } : record
              },
            ),
          }),
        }}
        onDirtyChange={vi.fn()}
        reload={async () => {
          load()
          return true
        }}
      />
    </BatchCommandsProvider>
  )
}

function stage({
  elsewhere = [],
  lost = false,
  start = batch,
  later = [],
}: {
  elsewhere?: RecordChangeDto[]
  lost?: boolean
  start?: CaptureSnapshotDto
  later?: RecordChangeDto[]
} = {}) {
  const sent = vi.fn<(operation: Operation) => void>()
  render(<Stage elsewhere={elsewhere} lost={lost} start={start} later={later} sent={sent} />)
  return sent
}

const load = async (user: User) =>
  user.click(await screen.findByRole('button', { name: 'Load current values, keep this draft' }))

/** The page reads what an unanswered save made of the batch. */
async function readAfterLost(user: User) {
  await screen.findByText(/Not known whether/)
  await user.click(screen.getByRole('button', { name: 'The page reads again' }))
  expect(screen.queryByText(/Not known whether/)).toBeNull()
}

const changed = (label: string) =>
  screen.findByRole('group', { name: `${label} changed since you started editing` })

async function retype(user: User, label: string, value: string) {
  const field = screen.getByLabelText(label)
  await user.clear(field)
  await user.type(field, value)
}

describe('a value saved elsewhere while the operator had a draft over it', () => {
  it.each([
    {
      name: 'name',
      record: [/^Parts/, 'Carbon film resistor'] as const,
      label: 'Name',
      save: 'Save name',
      elsewhere: change(part, {
        op: 'set_name',
        value: 'Resistor, carbon',
        base: 'Carbon film resistor',
      }),
      now: 'Resistor, carbon',
      mine: { op: 'set_name', value: 'Mine', base: 'Resistor, carbon' },
    },
    {
      name: 'tags',
      record: [/^Parts/, 'Carbon film resistor'] as const,
      label: 'Tags',
      save: 'Save tags',
      elsewhere: change(part, { op: 'set_tags', tags: ['THT'], base: ['SMD'] }),
      now: 'THT',
      mine: { op: 'set_tags', tags: ['Mine'], base: ['THT'] },
    },
    {
      name: 'description',
      record: [/^Parts/, 'Carbon film resistor'] as const,
      label: 'Description',
      save: 'Save description',
      elsewhere: change(part, { op: 'set_description', value: 'Axial', base: 'Through-hole' }),
      now: 'Axial',
      mine: { op: 'set_description', value: 'Mine', base: 'Axial' },
    },
    {
      name: 'parameter',
      record: [/^Parts/, 'Carbon film resistor'] as const,
      label: 'Composition',
      save: 'Save Composition',
      elsewhere: change(composition, {
        op: 'set_parameter',
        ...carbon,
        value: 'Metal',
        base: carbon,
      }),
      now: 'Metal',
      mine: {
        op: 'set_parameter',
        ...carbon,
        value: 'Mine',
        base: { ...carbon, value: 'Metal' },
      },
    },
    {
      name: 'supplier part',
      record: [/^Supplier parts/, 'S-47 · Carbon film resistor'] as const,
      label: 'SKU',
      group: 'Supplier and SKU',
      save: 'Save',
      elsewhere: change(supplierPart, { op: 'set_sku', ...yageo, sku: 'S-99', base: yageo }),
      now: 'S-99',
      mine: { op: 'set_sku', ...yageo, sku: 'Mine', base: { ...yageo, sku: 'S-99' } },
    },
    {
      name: 'manufacturer part',
      record: [/^Manufacturer parts/, 'CF-47 · Carbon film resistor'] as const,
      label: 'MPN',
      group: 'Manufacturer and MPN',
      save: 'Save',
      elsewhere: change(
        { kind: 'manufacturer_part', part_subject_id: partA },
        { op: 'set_mpn', ...maker, mpn: 'CF-99', base: maker },
      ),
      now: 'CF-99',
      mine: { op: 'set_mpn', ...maker, mpn: 'Mine', base: { ...maker, mpn: 'CF-99' } },
    },
  ])('$name: nothing replaces it until the operator keeps theirs', async (field) => {
    const user = userEvent.setup()
    const sent = stage({ elsewhere: [field.elsewhere] })
    await open(user, field.record[0], field.record[1])
    await retype(user, field.label, 'Mine')
    await user.click(screen.getByRole('button', { name: field.save }))
    await load(user)

    const choice = await changed(field.group ?? field.label)
    expect(choice).toHaveTextContent('Changed since you started editing')
    expect(choice).toHaveTextContent(field.now)
    expect(screen.getByLabelText(field.label)).toHaveValue('Mine')
    expect(screen.getByRole('button', { name: field.save })).toBeDisabled()

    sent.mockClear()
    await user.click(within(choice).getByRole('button', { name: 'Keep mine' }))
    await user.click(screen.getByRole('button', { name: field.save }))
    expect(sent).toHaveBeenCalledExactlyOnceWith(field.mine)
    await waitFor(() => expect(screen.getByRole('button', { name: field.save })).toBeDisabled())
    expect(screen.getByLabelText(field.label)).toHaveValue('Mine')
    expect(choice).not.toBeInTheDocument()
  })

  it('takes the new value when asked, sending nothing', async () => {
    const user = userEvent.setup()
    const sent = stage({
      elsewhere: [change(part, { op: 'set_tags', tags: ['THT'], base: ['SMD'] })],
    })
    await open(user, /^Parts/, 'Carbon film resistor')
    await retype(user, 'Tags', 'Mine')
    await user.click(screen.getByRole('button', { name: 'Save tags' }))
    await load(user)
    sent.mockClear()
    await user.click(
      within(await changed('Tags')).getByRole('button', { name: 'Use the saved one' }),
    )
    expect(screen.getByLabelText('Tags')).toHaveValue('THT')
    expect(screen.getByRole('button', { name: 'Save tags' })).toBeDisabled()
    expect(sent).not.toHaveBeenCalled()
  })

  it('asks nothing about the operator’s own save whose answer was lost', async () => {
    const user = userEvent.setup()
    const sent = stage({ lost: true })
    await open(user, /^Supplier parts/, 'S-47 · Carbon film resistor')
    await retype(user, 'SKU', 'Mine')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await user.type(screen.getByLabelText('SKU'), ' too')
    await readAfterLost(user)

    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled())
    expect(screen.queryByText(/Changed since you started editing/)).not.toBeInTheDocument()
    sent.mockClear()
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(sent).toHaveBeenCalledExactlyOnceWith({
      op: 'set_sku',
      ...yageo,
      sku: 'Mine too',
      base: { ...yageo, sku: 'Mine' },
    })
  })

  it('asks about a value the server refused here, once someone else saves it', async () => {
    const user = userEvent.setup()
    stage({
      elsewhere: [change(supplierPart, { op: 'set_sku', ...yageo, sku: 'Mine', base: yageo })],
    })
    await open(user, /^Supplier parts/, 'S-47 · Carbon film resistor')
    await retype(user, 'SKU', 'Mine')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByRole('button', { name: 'Load current values, keep this draft' })
    await user.type(screen.getByLabelText('SKU'), ' too')
    await load(user)
    expect(await changed('Supplier and SKU')).toHaveTextContent('now Yageo, Mine')
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  })
})

describe('a new parameter added elsewhere first', () => {
  it('is shown before this one replaces it', async () => {
    const user = userEvent.setup()
    const type = {
      template: ref(904, 'parameter_template'),
      category_mapping: ref(906, 'category_parameter'),
    }
    const sent = stage({
      elsewhere: [
        change(
          { kind: 'parameter', part_subject_id: partA, template_pk: '202' },
          { op: 'set_parameter', ...type, value: 'Radial', base: null },
        ),
      ],
    })
    await open(user, /^Parts/, 'Carbon film resistor')
    await pickOption(user, 'Add a parameter', 'Resistor type')
    await pickOption(user, 'Mapping in this category', 'Category 81 / template 202')
    await user.type(screen.getByLabelText('Value'), 'Axial')
    await user.click(screen.getByRole('button', { name: 'Add parameter' }))
    await load(user)

    const choice = await changed('Resistor type')
    expect(choice).toHaveTextContent('now Radial')
    expect(screen.getByRole('button', { name: 'Add parameter' })).toBeDisabled()
    sent.mockClear()
    await user.click(within(choice).getByRole('button', { name: 'Keep mine' }))
    await user.click(screen.getByRole('button', { name: 'Add parameter' }))
    expect(sent).toHaveBeenCalledExactlyOnceWith({
      op: 'set_parameter',
      ...type,
      value: 'Axial',
      base: { ...type, value: 'Radial' },
    })
  })
})

describe('moving a Part to another category', () => {
  const capacitors = ref(902, 'category')

  it('waits when the category was changed elsewhere', async () => {
    const user = userEvent.setup()
    // Two moves elsewhere leave the Part in a category the operator never saw it in.
    const third = {
      ...batch.observations.find((item) => item.label === 'Capacitors')!,
      id: 'ffffffff-0000-4000-8000-000000000001',
      pk: '83',
      label: 'Inductors',
    }
    const start = {
      ...batch,
      observations: [...batch.observations, third],
    } as unknown as CaptureSnapshotDto
    const inductors = { ...capacitors, observation_id: third.id, pk: '83' }
    const sent = stage({
      start,
      elsewhere: [
        change(part, {
          op: 'set_category',
          reference: inductors,
          parameter_mappings: [],
          drop_parameters: ['201'],
          base: ref(901, 'category'),
          base_dropped: [carbon],
        }),
      ],
    })
    await open(user, /^Parts/, 'Carbon film resistor')
    await pickOption(user, 'Move to category', 'Capacitors')
    await user.click(screen.getByRole('checkbox', { name: 'Drop Composition' }))
    await user.click(screen.getByRole('button', { name: 'Save category' }))
    await load(user)

    const choice = await changed('Category')
    expect(choice).toHaveTextContent('now Inductors')
    expect(screen.getByRole('button', { name: 'Save category' })).toBeDisabled()
    sent.mockClear()
    await user.click(within(choice).getByRole('button', { name: 'Keep mine' }))
    await user.click(screen.getByRole('button', { name: 'Save category' }))
    expect(sent).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ op: 'set_category', reference: capacitors, base: inductors }),
    )
  })

  it('waits when a parameter it drops was changed elsewhere', async () => {
    const user = userEvent.setup()
    const metal = { ...carbon, value: 'Metal' }
    const sent = stage({
      elsewhere: [
        change(composition, { op: 'set_parameter', ...carbon, value: 'Metal', base: carbon }),
      ],
    })
    await open(user, /^Parts/, 'Carbon film resistor')
    await pickOption(user, 'Move to category', 'Capacitors')
    await user.click(screen.getByRole('checkbox', { name: 'Drop Composition' }))
    await user.click(screen.getByRole('button', { name: 'Save category' }))
    await load(user)

    const choice = await changed('Composition')
    expect(choice).toHaveTextContent('now Metal')
    expect(screen.getByRole('button', { name: 'Save category' })).toBeDisabled()
    sent.mockClear()
    await user.click(within(choice).getByRole('button', { name: 'Keep mine' }))
    await user.click(screen.getByRole('button', { name: 'Save category' }))
    expect(sent).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ drop_parameters: ['201'], base_dropped: [metal] }),
    )
  })
})

describe('a save that was stored though its answer was lost', () => {
  const type = {
    template: ref(904, 'parameter_template'),
    category_mapping: ref(906, 'category_parameter'),
  }

  it('leaves no category move to send again', async () => {
    const user = userEvent.setup()
    stage({ lost: true })
    await open(user, /^Parts/, 'Carbon film resistor')
    await pickOption(user, 'Move to category', 'Capacitors')
    await user.click(screen.getByRole('checkbox', { name: 'Drop Composition' }))
    await user.click(screen.getByRole('button', { name: 'Save category' }))
    await load(user)
    await waitFor(() => expect(pickerText('Move to category')).toBe('Keep Capacitors'))
    expect(screen.queryByText(/Changed since you started editing/)).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /^Companies/ }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('leaves no company to use again', async () => {
    const user = userEvent.setup()
    const start = structuredClone(batch)
    const { choice } = start.parts.find((item) => item.id === partA)!
    if (choice.mode === 'create') {
      choice.spec.manufacturer = null
    }
    stage({ lost: true, start })
    await open(user, /^Companies/, 'VSY')
    await pickOption(user, 'Use another manufacturer', 'Vishay (#601)')
    await user.click(screen.getByRole('button', { name: 'Use this manufacturer' }))
    await readAfterLost(user)
    await waitFor(() => expect(screen.queryByRole('region', { name: 'VSY' })).toBeNull())
    expect(screen.queryByText(/can’t be saved/)).toBeNull()
  })

  it('leaves no new parameter to add again', async () => {
    const user = userEvent.setup()
    stage({ lost: true })
    await open(user, /^Parts/, 'Carbon film resistor')
    await pickOption(user, 'Add a parameter', 'Resistor type')
    await pickOption(user, 'Mapping in this category', 'Category 81 / template 202')
    await user.type(screen.getByLabelText('Value'), 'Axial')
    await user.click(screen.getByRole('button', { name: 'Add parameter' }))
    await readAfterLost(user)
    expect(await screen.findByLabelText('Resistor type')).toHaveValue('Axial')
    expect(screen.queryByLabelText('Value')).not.toBeInTheDocument()
    expect(screen.queryByText(/Changed since you started editing/)).not.toBeInTheDocument()
  })

  it('lets a new parameter’s value change after it, without asking', async () => {
    const user = userEvent.setup()
    const sent = stage({ lost: true })
    await open(user, /^Parts/, 'Carbon film resistor')
    await pickOption(user, 'Add a parameter', 'Resistor type')
    await pickOption(user, 'Mapping in this category', 'Category 81 / template 202')
    await user.type(screen.getByLabelText('Value'), 'Axial')
    await user.click(screen.getByRole('button', { name: 'Add parameter' }))
    await user.type(screen.getByLabelText('Value'), ' 5 mm')
    await readAfterLost(user)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add parameter' })).toBeEnabled())
    expect(screen.queryByText(/Changed since you started editing/)).not.toBeInTheDocument()
    sent.mockClear()
    await user.click(screen.getByRole('button', { name: 'Add parameter' }))
    expect(sent).toHaveBeenCalledExactlyOnceWith({
      op: 'set_parameter',
      ...type,
      value: 'Axial 5 mm',
      base: { ...type, value: 'Axial' },
    })
  })
})

describe('a new parameter kept over another tab’s', () => {
  it('asks again when the value it sent before is saved later', async () => {
    const user = userEvent.setup()
    const type = {
      template: ref(904, 'parameter_template'),
      category_mapping: ref(906, 'category_parameter'),
    }
    const target = { ...composition, template_pk: '202' }
    const theirs = { ...type, value: 'Film' }
    stage({
      elsewhere: [change(target, { op: 'set_parameter', ...theirs, base: null })],
      later: [change(target, { op: 'set_parameter', ...type, value: 'Axial', base: theirs })],
    })
    await open(user, /^Parts/, 'Carbon film resistor')
    await pickOption(user, 'Add a parameter', 'Resistor type')
    await pickOption(user, 'Mapping in this category', 'Category 81 / template 202')
    await user.type(screen.getByLabelText('Value'), 'Axial')
    await user.click(screen.getByRole('button', { name: 'Add parameter' }))
    await load(user)
    await user.click(
      within(await changed('Resistor type')).getByRole('button', { name: 'Keep mine' }),
    )
    await user.type(screen.getByLabelText('Value'), ' 5 mm')
    await user.click(screen.getByRole('button', { name: 'Another tab saves' }))

    expect(await changed('Resistor type')).toHaveTextContent('Axial')
    expect(screen.getByRole('button', { name: 'Add parameter' })).toBeDisabled()
  })
})

describe('an edit across Parts another Part joined', () => {
  /** Part B starts with no supplier or parameter, so it joins only when saved elsewhere. */
  const start = structuredClone(batch)
  const other = start.parts.find((item) => item.id === partB)!.choice
  if (other.mode === 'create') {
    other.spec.supplier = null
    other.spec.parameters = []
  }

  it('waits before changing the supplier of a Part that began using it since', async () => {
    const user = userEvent.setup()
    const sent = stage({
      start,
      elsewhere: [
        change(
          { kind: 'supplier_part', part_subject_id: partB },
          { op: 'set_sku', ...yageo, sku: 'S-100', base: null },
        ),
      ],
    })
    await open(user, /^Companies/, 'Yageo')
    await pickOption(user, 'Use another supplier', 'DigiKey (#602)')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(sent).toHaveBeenLastCalledWith(expect.objectContaining({ base_parts: [partA] }))
    await load(user)

    const choice = await changed('Parts using this supplier')
    expect(choice).toHaveTextContent('also used by Ceramic capacitor')
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
    sent.mockClear()
    await user.click(within(choice).getByRole('button', { name: 'Keep mine' }))
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(sent).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ base_parts: [partA, partB] }),
    )
  })

  it('waits before mapping the template of a Part that began using it since', async () => {
    const user = userEvent.setup()
    const sent = stage({
      start,
      elsewhere: [
        change(
          { ...composition, part_subject_id: partB },
          {
            op: 'set_parameter',
            template: carbon.template,
            category_mapping: ref(907, 'category_parameter'),
            value: 'Ceramic',
            base: null,
          },
        ),
      ],
    })
    await open(user, /^Parameter templates/, 'Composition')
    await pickOption(user, 'Use another template', 'Resistor type')
    await pickOption(user, 'Mapping in Resistors', 'Category 81 / template 202')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await load(user)
    const choice = await changed('Parts using this template')
    expect(choice).toHaveTextContent('also used by Ceramic capacitor')
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()

    await user.click(within(choice).getByRole('button', { name: 'Keep mine' }))
    await pickOption(user, 'Mapping in Capacitors', 'Category 82 / template 202')
    sent.mockClear()
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(sent).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ op: 'map_template', base_parts: [partA, partB] }),
    )
  })
})

describe('a Part a template map left out', () => {
  it('is asked about once the map would reach it', async () => {
    const user = userEvent.setup()
    const link = {
      draft_id: '0b6f9a52-4e1d-4c1a-9f65-0000000009a1',
      kind: 'category_parameter',
    } as const
    const start = structuredClone(batch) as CaptureSnapshotDto
    const other = start.parts.find((item) => item.id === partB)!.choice
    if (other.mode !== 'create') {
      throw new Error('Part B is being created')
    }
    const drafted = { ...other.spec.parameters[0], category_mapping: link }
    other.spec.parameters = [drafted]
    const sent = stage({
      start,
      elsewhere: [
        change(
          { ...composition, part_subject_id: partB },
          {
            op: 'set_parameter',
            ...drafted,
            category_mapping: ref(907, 'category_parameter'),
            base: drafted,
          },
        ),
      ],
    })
    await open(user, /^Parameter templates/, 'Composition')
    expect(screen.getByText(/^Left out: Ceramic capacitor/)).toBeVisible()
    await pickOption(user, 'Use another template', 'Resistor type')
    await pickOption(user, 'Mapping in Resistors', 'Category 81 / template 202')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(sent).toHaveBeenLastCalledWith(
      expect.objectContaining({ exclude_parts: [partB], base_parts: [partA] }),
    )
    await load(user)

    expect(await changed('Parts using this template')).toHaveTextContent(
      'also used by Ceramic capacitor',
    )
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  })
})

describe('a template choice the operator empties again', () => {
  it('is no unsaved change', async () => {
    const user = userEvent.setup()
    stage()
    await open(user, /^Parameter templates/, 'Composition')
    const exclude = screen.getByRole('checkbox', { name: 'Exclude Ceramic capacitor' })
    await user.click(exclude)
    await user.click(exclude)
    await pickOption(user, 'Use another template', 'Resistor type')
    await pickOption(user, 'Use another template', 'Not chosen')

    await user.click(screen.getByRole('button', { name: /^Parts/ }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Carbon film resistor' })).toBeVisible()
  })
})
