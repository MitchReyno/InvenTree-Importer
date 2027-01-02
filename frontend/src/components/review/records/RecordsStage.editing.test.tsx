import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { listedOptions, pickOption, picker, pickerText, searchAndPick } from '#/test/picker'
import { describe, expect, it, vi } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { render } from '#/test/render'
import { RecordsStage } from './RecordsStage'
import { BatchCommandsProvider } from '#/context'
import { batchCommands } from '#/test/batch-commands'
import { ReadsBatch } from '#/test/live-batch'
import {
  batch,
  entry,
  id,
  open,
  partA,
  partB,
  partC,
  readBatch,
  records,
  ref,
} from '#/test/records-stage'
import { recordSaved, stage } from '#/test/records-page'

/** Part A's one parameter, as the batch holds it. */
const carbon = {
  template: ref(903, 'parameter_template'),
  category_mapping: ref(905, 'category_parameter'),
  value: 'Carbon',
}

/** Saves each edit without the page reading the batch again, so every edit is over the first one. */
const saved = async () => true

describe('RecordsStage, editing a record', () => {
  it('maps a shared company to another in the same role, stating every Part it reaches', async () => {
    const user = userEvent.setup()
    const { edit } = stage()
    await open(user, /^Companies/, 'Yageo')
    const detail = screen.getByRole('region', { name: 'Yageo' })

    expect(detail).toHaveTextContent(
      'Applies to 2 Parts (Carbon film resistor, Ceramic capacitor), used by 3 lots.',
    )
    expect(detail).toHaveTextContent('Only an existing supplier can be chosen here.')
    await user.click(picker('Use another supplier', detail))
    expect(listedOptions()).not.toContain('Vishay (#601)')
    await user.keyboard('{Escape}')
    await searchAndPick(user, 'Use another supplier', 'digi', 'DigiKey (#602)', detail)
    await user.click(within(detail).getByRole('button', { name: 'Save' }))

    expect(edit).toHaveBeenCalledWith({
      kind: 'record',
      target: { kind: 'company', role: 'supplier', pk: '12' },
      operation: {
        op: 'map_to_existing',
        reference: ref(911, 'company'),
        base_parts: [partA, partB],
      },
    })
  })

  it('choosing the current category again keeps its mappings', async () => {
    const user = userEvent.setup()
    stage()
    await open(user, /^Parts/, 'Carbon film resistor')
    const detail = screen.getByRole('region', { name: 'Carbon film resistor' })
    await pickOption(user, 'Move to category', 'Capacitors', detail)
    await pickOption(user, 'Composition in Capacitors', 'Category 82 / template 201', detail)
    await pickOption(user, 'Move to category', 'Capacitors', detail)
    expect(pickerText('Composition in Capacitors', detail)).toBe('Category 82 / template 201')
  })

  it('keeps the draft when a save is refused, for an explicit retry', async () => {
    const user = userEvent.setup()
    const { onDirtyChange } = stage(vi.fn(async () => false))
    await open(user, /^Companies/, 'Yageo')
    const detail = screen.getByRole('region', { name: 'Yageo' })
    await pickOption(user, 'Use another supplier', 'DigiKey (#602)', detail)
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)
    await user.click(within(detail).getByRole('button', { name: 'Save' }))

    expect(pickerText('Use another supplier', detail)).toBe('DigiKey (#602)')
    expect(within(detail).getByRole('button', { name: 'Save' })).toBeEnabled()
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)
  })

  it('maps a template batch-wide, naming a Part whose category has no mapping', async () => {
    const user = userEvent.setup()
    const { edit } = stage()
    await open(user, /^Parameter templates/, 'Composition')
    const detail = screen.getByRole('region', { name: 'Composition' })
    await pickOption(user, 'Use another template', 'Resistor type', detail)
    await pickOption(user, 'Mapping in Resistors', 'Category 81 / template 202', detail)
    await user.click(within(detail).getByRole('button', { name: 'Save' }))

    expect(detail).toHaveTextContent('No category mapping fits “Ceramic capacitor”.')
    expect(edit).not.toHaveBeenCalled()

    await user.click(within(detail).getByRole('checkbox', { name: 'Exclude Ceramic capacitor' }))
    await user.click(within(detail).getByRole('button', { name: 'Save' }))
    expect(edit).toHaveBeenCalledWith({
      kind: 'record',
      target: { kind: 'parameter_template', pk: '201' },
      operation: {
        op: 'map_template',
        template: ref(904, 'parameter_template'),
        category_mappings: [ref(906, 'category_parameter')],
        exclude_parts: [partB],
        base_parts: [partA, partB],
      },
    })
  })

  it('edits a Part’s name and clears its description; each field shows who proposed it', async () => {
    const user = userEvent.setup()
    const { lastChange } = stage()
    await open(user, /^Parts/, 'Carbon film resistor')
    const detail = screen.getByRole('region', { name: 'Carbon film resistor' })

    expect(detail).toHaveTextContent('Applies to Carbon film resistor, used by 2 lots.')
    expect(within(detail).getByRole('link', { name: 'Lot 1' })).toHaveAttribute(
      'href',
      expect.stringContaining(`/review/lots/${id(101)}`),
    )
    expect(
      within(within(detail).getByRole('row', { name: /Category/ })).getByTitle(
        'Research · Proposed',
      ),
    ).toBeInTheDocument()
    expect(
      within(within(detail).getByRole('row', { name: /Name/ })).getByTitle('You · Your edit'),
    ).toBeInTheDocument()
    expect(within(detail).queryByRole('button', { name: /^Ask/ })).not.toBeInTheDocument()

    const name = within(detail).getByLabelText('Name')
    await user.clear(name)
    await user.type(name, ' Carbon resistor ')
    await user.click(within(detail).getByRole('button', { name: 'Save name' }))
    expect(lastChange()).toEqual({
      kind: 'record',
      target: { kind: 'part', part_subject_id: partA },
      operation: { op: 'set_name', value: 'Carbon resistor', base: 'Carbon film resistor' },
    })

    await user.clear(within(detail).getByLabelText('Description'))
    await user.click(within(detail).getByRole('button', { name: 'Save description' }))
    expect(lastChange()).toEqual({
      kind: 'record',
      target: { kind: 'part', part_subject_id: partA },
      operation: { op: 'set_description', value: null, base: 'Through-hole' },
    })
  })

  it('starts a new Part for a Part that needs a decision', async () => {
    const user = userEvent.setup()
    const { edit } = stage()
    await open(user, /^Parts/, 'Unknown resistor')
    const detail = screen.getByRole('region', { name: 'Unknown resistor' })

    expect(detail).toHaveTextContent('Needs a decision')
    await user.type(within(detail).getByLabelText('New Part name'), 'Wirewound resistor')
    await pickOption(user, 'Existing category', 'Resistors', detail)
    await user.click(within(detail).getByRole('button', { name: 'Start a new Part' }))

    await waitFor(() =>
      expect(edit).toHaveBeenCalledWith({
        kind: 'part',
        id: partC,
        choice: {
          mode: 'create',
          spec: {
            name: 'Wirewound resistor',
            category: ref(901, 'category'),
            parameters: [],
            manufacturer: null,
            supplier: null,
            tags: [],
          },
        },
      }),
    )
  })

  it('edits a supplier SKU once for every lot using the Part', async () => {
    const user = userEvent.setup()
    const { lastChange } = stage()
    await open(user, /^Supplier parts/, 'S-47 · Carbon film resistor')
    const detail = screen.getByRole('region', { name: 'S-47 · Carbon film resistor' })

    expect(detail).toHaveTextContent('Applies to Carbon film resistor, used by 2 lots.')
    const sku = within(detail).getByLabelText('SKU')
    await user.clear(sku)
    await user.type(sku, ' S-48 ')
    await user.click(within(detail).getByRole('button', { name: 'Save' }))
    expect(lastChange()).toEqual({
      kind: 'record',
      target: { kind: 'supplier_part', part_subject_id: partA },
      operation: {
        op: 'set_sku',
        company: ref(909, 'company'),
        sku: 'S-48',
        base: { company: ref(909, 'company'), sku: 'S-47' },
      },
    })
  })

  it('moves a Part to another category, mapping or dropping each parameter', async () => {
    const user = userEvent.setup()
    const { edit } = stage(saved)
    await open(user, /^Parts/, 'Carbon film resistor')
    const detail = screen.getByRole('region', { name: 'Carbon film resistor' })
    await pickOption(user, 'Move to category', 'Capacitors', detail)
    await user.click(within(detail).getByRole('button', { name: 'Save category' }))
    expect(detail).toHaveTextContent('Map or drop every parameter of “Carbon film resistor”')
    expect(edit).not.toHaveBeenCalled()

    await pickOption(user, 'Composition in Capacitors', 'Category 82 / template 201', detail)
    await user.click(within(detail).getByRole('button', { name: 'Save category' }))
    expect(edit).toHaveBeenCalledWith({
      kind: 'record',
      target: { kind: 'part', part_subject_id: partA },
      operation: {
        op: 'set_category',
        reference: ref(902, 'category'),
        parameter_mappings: [
          { template_pk: '201', category_mapping: ref(907, 'category_parameter') },
        ],
        drop_parameters: [],
        base: ref(901, 'category'),
        base_dropped: [],
      },
    })

    // An accepted save clears the choice; choose the category again to drop instead.
    await pickOption(user, 'Move to category', 'Capacitors', detail)
    await user.click(within(detail).getByRole('checkbox', { name: 'Drop Composition' }))
    await user.click(within(detail).getByRole('button', { name: 'Save category' }))
    expect(edit).toHaveBeenLastCalledWith({
      kind: 'record',
      target: { kind: 'part', part_subject_id: partA },
      operation: {
        op: 'set_category',
        reference: ref(902, 'category'),
        parameter_mappings: [],
        drop_parameters: ['201'],
        base: ref(901, 'category'),
        base_dropped: [carbon],
      },
    })
  })

  it('edits, removes and adds parameters, and replaces tags', async () => {
    const user = userEvent.setup()
    const { edit, lastChange } = stage(saved)
    await open(user, /^Parts/, 'Carbon film resistor')
    const detail = screen.getByRole('region', { name: 'Carbon film resistor' })
    const target = { kind: 'parameter', part_subject_id: partA, template_pk: '201' }

    const value = within(detail).getByLabelText('Composition')
    await user.clear(value)
    await user.type(value, 'Metal film')
    await user.click(within(detail).getByRole('button', { name: 'Save Composition' }))
    expect(lastChange()).toEqual({
      kind: 'record',
      target,
      operation: {
        op: 'set_parameter',
        template: ref(903, 'parameter_template'),
        category_mapping: ref(905, 'category_parameter'),
        value: 'Metal film',
        base: carbon,
      },
    })
    await user.click(within(detail).getByRole('button', { name: 'Remove Composition' }))
    expect(edit).toHaveBeenLastCalledWith({
      kind: 'record',
      target,
      operation: { op: 'remove_parameter', base: carbon },
    })

    await pickOption(user, 'Add a parameter', 'Resistor type', detail)
    await pickOption(user, 'Mapping in this category', 'Category 81 / template 202', detail)
    await user.type(within(detail).getByLabelText('Value'), 'Axial')
    await user.click(within(detail).getByRole('button', { name: 'Add parameter' }))
    expect(lastChange()).toEqual({
      kind: 'record',
      target: { kind: 'parameter', part_subject_id: partA, template_pk: '202' },
      operation: {
        op: 'set_parameter',
        template: ref(904, 'parameter_template'),
        category_mapping: ref(906, 'category_parameter'),
        value: 'Axial',
        base: null,
      },
    })

    const tags = within(detail).getByLabelText('Tags')
    await user.clear(tags)
    await user.type(tags, 'THT, Bin 4, THT')
    await user.click(within(detail).getByRole('button', { name: 'Save tags' }))
    expect(lastChange()).toEqual({
      kind: 'record',
      target: { kind: 'part', part_subject_id: partA },
      operation: { op: 'set_tags', tags: ['THT', 'Bin 4'], base: ['SMD'] },
    })
  })

  it('keeps offering the retry when loading current values fails', async () => {
    const user = userEvent.setup()
    const reload = vi.fn(async () => false)
    render(
      <BatchCommandsProvider
        value={batchCommands({ edit: vi.fn(async () => false), observe: vi.fn(async () => null) })}
      >
        <RecordsStage
          batch={batch}
          client={{ read: vi.fn(async () => records) }}
          onDirtyChange={vi.fn()}
          reload={reload}
        />
      </BatchCommandsProvider>,
    )
    await open(user, /^Companies/, 'Yageo')
    await pickOption(user, 'Use another supplier', 'DigiKey (#602)')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    const retry = await screen.findByRole('button', {
      name: 'Load current values, keep this draft',
    })
    await user.click(retry)

    expect(reload).toHaveBeenCalledOnce()
    expect(
      screen.getByRole('button', { name: 'Load current values, keep this draft' }),
    ).toBeInTheDocument()
    expect(pickerText('Use another supplier')).toBe('DigiKey (#602)')
  })

  it('maps a proposed new manufacturer to its likely match or another, on every Part using it', async () => {
    const user = userEvent.setup()
    const edit = vi.fn(async () => true)
    const proposedCompany = entry({
      key: 'company:proposed:manufacturer:vsy',
      type: 'company',
      label: 'VSY',
      state: 'choose',
      part_ids: [partA],
      lot_ids: [id(101), id(102)],
      decision: {
        code: 'company_proposed_new',
        detail:
          'This deployment can’t create manufacturers: it isn’t set up to add catalogue records to InvenTree. Use an existing company or pick another.',
      },
      proposed: {
        role: 'manufacturer',
        name: 'VSY',
        reason: 'The reel label reads VSY',
        number: 'R-10',
        likely: {
          reference: ref(910, 'company'),
          label: 'Vishay',
          why: 'One name contains the other',
        },
      },
    })
    // A new company is proposed only while its Part has none.
    const withoutMaker = structuredClone(batch)
    const [choice] = withoutMaker.parts.map((part) => part.choice)
    if (choice.mode === 'create') {
      choice.spec.manufacturer = null
    }
    render(
      <BatchCommandsProvider value={batchCommands({ edit, observe: vi.fn(async () => null) })}>
        <ReadsBatch batch={withoutMaker} />
        <RecordsStage
          batch={withoutMaker}
          client={{
            read: vi.fn(async () => ({
              ...records,
              records: [...records.records, proposedCompany],
            })),
          }}
          onDirtyChange={vi.fn()}
        />
      </BatchCommandsProvider>,
    )
    await open(user, /^Companies/, 'VSY')
    const detail = screen.getByRole('region', { name: 'VSY' })
    expect(detail).toHaveTextContent('Proposed because: The reel label reads VSY')
    expect(detail).toHaveTextContent('This deployment can’t create manufacturers')
    expect(detail).toHaveTextContent(
      'Sets the manufacturer of Carbon film resistor to the chosen company, with part number R-10.',
    )
    await user.click(within(detail).getByRole('button', { name: 'Use Vishay (#601)' }))
    expect(edit).toHaveBeenLastCalledWith({
      kind: 'record',
      target: { kind: 'manufacturer_part', part_subject_id: partA },
      operation: { op: 'set_mpn', company: ref(910, 'company'), mpn: 'R-10', base: null },
    })

    await pickOption(user, 'Use another manufacturer', 'Yageo (#12)', detail)
    await user.click(within(detail).getByRole('button', { name: 'Use this manufacturer' }))
    expect(edit.mock.lastCall?.slice(0, 1)).toEqual([
      {
        kind: 'record',
        target: { kind: 'manufacturer_part', part_subject_id: partA },
        operation: { op: 'set_mpn', company: ref(909, 'company'), mpn: 'R-10', base: null },
      },
    ])
  })

  it('offers only templates a Part can use, and saves a description on one trimmed line', async () => {
    const user = userEvent.setup()
    const { lastChange } = stage()
    await open(user, /^Parameter templates/, 'Composition')
    expect(
      within(screen.getByLabelText('Use another template')).queryByRole('option', {
        name: 'Legacy note',
      }),
    ).not.toBeInTheDocument()

    await open(user, /^Parts/, 'Carbon film resistor')
    const description = screen.getByLabelText('Description')
    await user.clear(description)
    await user.type(description, '  Axial,   1/4 W  ')
    await user.click(screen.getByRole('button', { name: 'Save description' }))
    expect(lastChange()).toEqual({
      kind: 'record',
      target: { kind: 'part', part_subject_id: partA },
      operation: { op: 'set_description', value: 'Axial, 1/4 W', base: 'Through-hole' },
    })
  })

  it('holds every other save while one is in flight', async () => {
    const user = userEvent.setup()

    let finish: (saved: CaptureSnapshotDto) => void = () => {}

    const edit = vi.fn(
      () =>
        new Promise<CaptureSnapshotDto>((resolve) => {
          finish = resolve
        }),
    )
    const { lastChange } = stage(edit)
    await open(user, /^Parts/, 'Carbon film resistor')
    const name = screen.getByLabelText('Name')
    await user.clear(name)
    await user.type(name, 'Carbon resistor')
    const tags = screen.getByLabelText('Tags')
    await user.clear(tags)
    await user.type(tags, 'THT')
    await user.click(screen.getByRole('button', { name: 'Save name' }))

    expect(screen.getByRole('button', { name: 'Save tags' })).toBeDisabled()
    finish(recordSaved(readBatch, lastChange()!))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save tags' })).toBeEnabled())
    expect(edit).toHaveBeenCalledTimes(1)
  })
})
