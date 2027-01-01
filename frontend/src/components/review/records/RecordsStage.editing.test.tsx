import { useState } from 'react'
import { act, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { listedOptions, pickOption, picker, pickerText, searchAndPick } from '#/test/picker'
import type {
  BatchRecordsDto,
  CaptureObservationDto,
  CaptureSnapshotDto,
} from '@invimport/contracts'
import { batchRecords } from '@invimport/contracts/testing'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { deferred } from '#/test/deferred'
import { supplier } from '#/test/inventree-picks'
import { recordCatalogue } from '#/components/capture/fixtures/record-catalogue'
import { QueryClient } from '@tanstack/react-query'
import { serverQueryKey } from '#/queries/scope'
import { fixtureScope, render } from '#/test/render'
import { parseBatchRoute } from '#/navigation/batch-route'
import { RecordsStage } from './RecordsStage'
import type { ProcessingClient } from '#/processing/types'
import { ApiClientsProvider, BatchCommandsProvider } from '#/context'
import { clearPending, holdRequest } from '#/processing/pending-messages'
import { forgetSent, keepSent, sentKey, useSentAnswer } from '#/records/sent-answers'
import { batchCommands } from '#/test/batch-commands'
import {
  batch,
  chooses,
  entry,
  id,
  open,
  partA,
  partB,
  partC,
  readBatch,
  records,
  ref,
  research,
} from '#/test/records-stage'

function stage(edit = vi.fn(async () => true)) {
  const onDirtyChange = vi.fn()
  render(
    <BatchCommandsProvider value={batchCommands({ edit, observe: vi.fn(async () => null) })}>
      <RecordsStage
        batch={batch}
        client={{ read: vi.fn(async () => records) }}
        onDirtyChange={onDirtyChange}
      />
    </BatchCommandsProvider>,
  )
  return { edit, onDirtyChange }
}

/** Injected component rules whose selector matches `element`. */
function matchingRules(element: Element) {
  const rules = [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules])

  return rules.filter(
    (rule): rule is CSSStyleRule =>
      rule instanceof CSSStyleRule && element.matches(rule.selectorText),
  )
}

function stageWith(read: BatchRecordsDto) {
  render(
    <BatchCommandsProvider
      value={batchCommands({ edit: vi.fn(async () => true), observe: vi.fn(async () => null) })}
    >
      <RecordsStage
        batch={batch}
        client={{ read: vi.fn(async () => read) }}
        onDirtyChange={vi.fn()}
      />
    </BatchCommandsProvider>,
  )
}

/** Part A's one parameter, as the batch holds it. */
const carbon = {
  template: ref(903, 'parameter_template'),
  category_mapping: ref(905, 'category_parameter'),
  value: 'Carbon',
}

describe('RecordsStage', () => {
  it('behind the whole window, backs the breadcrumb and raises the rail, list and record', async () => {
    const user = userEvent.setup()
    document.documentElement.dataset.masthead = 'window'
    try {
      stage()
      const rail = await screen.findByRole('navigation', { name: 'Record types' })
      await user.click(within(rail).getByRole('button', { name: /^Parts/ }))
      const list = screen.getByRole('region', { name: 'Parts' })
      const first = within(list).getAllByRole('button')[0]
      await user.click(first)
      const record = screen.getByRole('region', { name: first.getAttribute('aria-label')! })

      expect(
        getComputedStyle(screen.getByRole('navigation', { name: 'Record' })).backgroundColor,
      ).toContain('masthead-ground')
      expect(getComputedStyle(rail).boxShadow).toContain('shadow')
      expect(getComputedStyle(list).boxShadow).toContain('shadow')
      expect(getComputedStyle(record).boxShadow).toContain('shadow')
      expect(within(record).getAllByRole('table').length).toBeGreaterThan(0)
      for (const table of within(record).getAllByRole('table')) {
        expect(getComputedStyle(table.parentElement!).boxShadow).toBe('none')
      }
    } finally {
      document.documentElement.dataset.masthead = 'bar'
    }
  })

  it('lists types with their counts and decisions waiting', async () => {
    stage()
    const rail = await screen.findByRole('navigation', { name: 'Record types' })
    const parts = within(rail).getByRole('button', { name: /^Parts/ })
    expect(parts).toHaveTextContent('2 new · 0 existing')
    expect(parts).toHaveTextContent('1 to decide')
    expect(within(rail).getByRole('button', { name: /^Companies/ })).not.toHaveTextContent(
      'to decide',
    )
  })

  it('heads the records and filters the chosen type by state', async () => {
    const user = userEvent.setup()
    stage()
    expect(
      await screen.findByRole('heading', { name: 'Every InvenTree record this batch touches' }),
    ).toBeVisible()
    await user.click(screen.getByRole('button', { name: /^Parts/ }))
    const filters = screen.getByRole('group', { name: 'Filter records' })
    const list = screen.getByRole('region', { name: 'Parts' })
    const all = within(list).getAllByRole('button').length
    await user.click(within(filters).getByRole('button', { name: /^Needs a decision/ }))
    const deciding = within(list).getAllByRole('button')
    expect(deciding.length).toBeLessThan(all)
    deciding.forEach((row) =>
      expect(row).toHaveAttribute('aria-description', expect.stringMatching(/^Needs a decision/)),
    )
  })

  it('places a record in its breadcrumb, steps between records and links each lot using it', async () => {
    const user = userEvent.setup()
    stage()
    await user.click(await screen.findByRole('button', { name: /^Parts/ }))
    const list = screen.getByRole('region', { name: 'Parts' })
    const rows = within(list).getAllByRole('button')
    await user.click(rows[0])
    const crumbs = screen.getByRole('navigation', { name: 'Record' })
    expect(crumbs).toHaveTextContent(`Records›Parts›${rows[0].getAttribute('aria-label')}`)
    await user.click(screen.getByRole('button', { name: /^Next record/ }))
    expect(rows[1]).toHaveAttribute('aria-current', 'true')
    expect(screen.getByRole('button', { name: /^Previous record/ })).toBeEnabled()
  })

  it('keeps the whole accent border on a selected first row', async () => {
    const user = userEvent.setup()
    stage()
    await user.click(await screen.findByRole('button', { name: /^Parts/ }))
    const list = screen.getByRole('region', { name: 'Parts' })
    const first = within(list).getAllByRole('button')[0]
    await user.click(first)
    expect(first).toHaveAttribute('aria-current', 'true')

    const clearing = matchingRules(first).filter(
      (rule) => rule.style.getPropertyValue('border-top-color') === 'transparent',
    )
    expect(clearing.map((rule) => rule.selectorText)).toEqual([])
  })

  it('shows Parameters as a Part by template matrix per category, with its legend', async () => {
    const user = userEvent.setup()
    stage()
    await user.click(await screen.findByRole('button', { name: /^Parameters/ }))
    const matrix = screen.getByRole('region', { name: 'Parameters by category' })
    expect(within(matrix).getAllByRole('table').length).toBeGreaterThan(0)
    expect(matrix).toHaveTextContent(/missing/)
  })

  it('says which existing Part a new one does not reuse, and why its category was chosen', async () => {
    const user = userEvent.setup()
    const edit = vi.fn(async () => true)
    const reference = {
      observation_id: id(912),
      target_context_id: batch.target_context_id,
      model: 'part' as const,
      pk: '31',
    }
    const reasoned = {
      ...records,
      records: records.records.map((record) =>
        record.key === `part:${partA}`
          ? {
              ...record,
              reuse: { reference, label: 'RES 10k 5% 0603', reason: 'Different tolerance.' },
              category_reason: {
                reason: '14 existing resistors live here.',
                alternative: { name: 'Thick film', reason: null },
              },
            }
          : record,
      ),
    }
    render(
      <BatchCommandsProvider value={batchCommands({ edit, observe: vi.fn(async () => null) })}>
        <RecordsStage
          batch={batch}
          client={{ read: vi.fn(async () => reasoned) }}
          onDirtyChange={vi.fn()}
        />
      </BatchCommandsProvider>,
    )
    await open(user, /^Parts/, 'Carbon film resistor')
    const detail = screen.getByRole('region', { name: 'Carbon film resistor' })
    expect(detail).toHaveTextContent('Not reusing RES 10k 5% 0603: Different tolerance.')
    expect(detail).toHaveTextContent(
      'Chosen because 14 existing resistors live here. Alternative considered: Thick film.',
    )
    // Reusing replaces this Part's fields, so a field's unsaved draft holds it back.
    const reuse = within(detail).getByRole('button', { name: 'Use RES 10k 5% 0603 instead' })
    const name = within(detail).getByLabelText('Name')
    await user.type(name, ' x')
    expect(reuse).toBeDisabled()
    expect(detail).toHaveTextContent('Save or discard this Part’s changes first.')
    await user.type(name, '{backspace}{backspace}')
    expect(reuse).toBeEnabled()
    await user.click(reuse)
    expect(edit).toHaveBeenCalledWith({
      kind: 'part',
      id: partA,
      choice: { mode: 'set', value: reference },
    })
  })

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

  it('clearing a chosen company releases the unsaved-changes guard', async () => {
    const user = userEvent.setup()
    const { onDirtyChange } = stage()
    await open(user, /^Companies/, 'Yageo')
    const detail = screen.getByRole('region', { name: 'Yageo' })
    await pickOption(user, 'Use another supplier', 'DigiKey (#602)', detail)
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)
    await pickOption(user, 'Use another supplier', 'Not chosen', detail)
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
    expect(pickerText('Use another supplier', detail)).toBe('Choose a supplier…')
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

  it('shows a proposed value’s level and that its sources conflict, in words', async () => {
    const user = userEvent.setup()
    const said = structuredClone(records)
    for (const record of said.records) {
      for (const field of record.fields) {
        if (field.name === 'category' && field.origin.kind === 'step') {
          Object.assign(field.origin, {
            source_kind: 'distributor_page',
            confidence: 'high',
            sources: {
              count: 1,
              kinds: [{ kind: 'web_page', count: 1 }],
              entries: [{ kind: 'web_page', url: 'https://example.com/carbon-film' }],
              conflict: true,
              conflicting: 2,
              others: [
                {
                  value: 'Metal film resistor',
                  from: [
                    {
                      step: 'research',
                      proposal_id: field.origin.proposal_id,
                      alternative: true,
                      sources: [],
                    },
                  ],
                },
              ],
            },
          })
        }
      }
    }
    stageWith(said)
    await open(user, /^Parts/, 'Carbon film resistor')
    const detail = screen.getByRole('region', { name: 'Carbon film resistor' })
    const chip = within(within(detail).getByRole('row', { name: /Category/ })).getByRole('button', {
      name: 'Category: High confidence, sources conflict, 2 different values. Show details.',
    })
    expect(chip).toHaveAttribute('title', 'High confidence · 2 values conflict')
    await user.click(chip)
    const details = await screen.findByRole('dialog', { name: 'Category: confidence and sources' })
    expect(details).toHaveTextContent('Metal film resistor · from Research’s alternative')
  })

  it('shows a mapped record’s current values in InvenTree beside this batch', async () => {
    const user = userEvent.setup()
    const read = structuredClone(records)
    Object.assign(
      read.records.find((record) => record.key === 'company:supplier:12')!,
      {
        mapped: { model: 'company', pk: '12' },
      },
    )
    const existingLookup = vi.fn(async () => ({
      target_context_id: id(1),
      records: [
        {
          key: 'company:supplier:12',
          status: 'found' as const,
          fields: [
            { name: 'name', value: 'Yageo Corporation' },
            { name: 'description', value: null },
          ],
        },
      ],
      truncated: false,
    }))
    render(
      <BatchCommandsProvider
        value={batchCommands({ edit: vi.fn(async () => true), observe: vi.fn(async () => null) })}
      >
        <RecordsStage
          batch={batch}
          client={{ read: vi.fn(async () => read), existingLookup }}
          onDirtyChange={vi.fn()}
        />
      </BatchCommandsProvider>,
    )
    await open(user, /^Companies/, 'Yageo')
    const detail = screen.getByRole('region', { name: 'Yageo' })
    const table = await within(detail).findByRole('table', { name: 'In InvenTree' })
    expect(within(table).getByRole('row', { name: /Name/ })).toHaveTextContent('Yageo Corporation')
    // The description is shown once, as its own read-only field with its count.
    expect(within(table).queryByRole('row', { name: /Description/ })).not.toBeInTheDocument()
    expect(within(detail).getByRole('group', { name: 'Company description' })).toHaveTextContent(
      '0 / 500',
    )
    expect(existingLookup).toHaveBeenCalledWith(batch.id, {
      revision: batch.revision,
      keys: ['company:supplier:12'],
    })
  })

  it('says when InvenTree could not be read, and reads again on request', async () => {
    const user = userEvent.setup()
    const read = structuredClone(records)
    Object.assign(
      read.records.find((record) => record.key === 'company:supplier:12')!,
      {
        mapped: { model: 'company', pk: '12' },
      },
    )
    const existingLookup = vi.fn(async () => ({
      target_context_id: id(1),
      records: [{ key: 'company:supplier:12', status: 'unavailable' as const }],
      truncated: false,
    }))
    render(
      <BatchCommandsProvider
        value={batchCommands({ edit: vi.fn(async () => true), observe: vi.fn(async () => null) })}
      >
        <RecordsStage
          batch={batch}
          client={{ read: vi.fn(async () => read), existingLookup }}
          onDirtyChange={vi.fn()}
        />
      </BatchCommandsProvider>,
    )
    await open(user, /^Companies/, 'Yageo')
    const detail = screen.getByRole('region', { name: 'Yageo' })
    expect(await within(detail).findByText(/InvenTree could not be read/)).toBeVisible()
    await user.click(within(detail).getByRole('button', { name: 'Read InvenTree again' }))
    expect(existingLookup).toHaveBeenCalledTimes(2)
  })

  it('edits a Part’s name and clears its description; each field shows who proposed it', async () => {
    const user = userEvent.setup()
    const { edit } = stage()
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
    expect(edit).toHaveBeenCalledWith({
      kind: 'record',
      target: { kind: 'part', part_subject_id: partA },
      operation: { op: 'set_name', value: 'Carbon resistor', base: 'Carbon film resistor' },
    })

    await user.clear(within(detail).getByLabelText('Description'))
    await user.click(within(detail).getByRole('button', { name: 'Save description' }))
    expect(edit).toHaveBeenLastCalledWith({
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
    const { edit } = stage()
    await open(user, /^Supplier parts/, 'S-47 · Carbon film resistor')
    const detail = screen.getByRole('region', { name: 'S-47 · Carbon film resistor' })

    expect(detail).toHaveTextContent('Applies to Carbon film resistor, used by 2 lots.')
    const sku = within(detail).getByLabelText('SKU')
    await user.clear(sku)
    await user.type(sku, ' S-48 ')
    await user.click(within(detail).getByRole('button', { name: 'Save' }))
    expect(edit).toHaveBeenCalledWith({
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
    const { edit } = stage()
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
    const { edit } = stage()
    await open(user, /^Parts/, 'Carbon film resistor')
    const detail = screen.getByRole('region', { name: 'Carbon film resistor' })
    const target = { kind: 'parameter', part_subject_id: partA, template_pk: '201' }

    const value = within(detail).getByLabelText('Composition')
    await user.clear(value)
    await user.type(value, 'Metal film')
    await user.click(within(detail).getByRole('button', { name: 'Save Composition' }))
    expect(edit).toHaveBeenLastCalledWith({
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
    expect(edit).toHaveBeenLastCalledWith({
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
    expect(edit).toHaveBeenLastCalledWith({
      kind: 'record',
      target: { kind: 'part', part_subject_id: partA },
      operation: { op: 'set_tags', tags: ['THT', 'Bin 4'], base: ['SMD'] },
    })
  })

  it('keeps an unsaved record open until it is saved or discarded', async () => {
    const user = userEvent.setup()
    const { onDirtyChange } = stage()
    await open(user, /^Companies/, 'Yageo')
    await pickOption(user, 'Use another supplier', 'DigiKey (#602)')
    await user.click(screen.getByRole('button', { name: /^Parts/ }))

    expect(screen.getByRole('alert')).toHaveTextContent('Save or discard this record’s changes')
    expect(screen.getByRole('region', { name: 'Yageo' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Discard changes' }))
    expect(pickerText('Use another supplier')).toBe('Choose a supplier…')
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
    await user.click(screen.getByRole('button', { name: /^Parts/ }))
    expect(screen.queryByRole('region', { name: 'Yageo' })).not.toBeInTheDocument()
  })

  it('stops asking for a save or discard once a failed read leaves nothing unsaved', async () => {
    const user = userEvent.setup()
    const slow = deferred<CaptureObservationDto | null>()
    const inventree = recordCatalogue([supplier('700', 'Mouser')], batch)
    render(
      <BatchCommandsProvider value={batchCommands({ observe: () => slow.promise })}>
        <RecordsStage
          batch={batch}
          client={{ read: vi.fn(async () => records) }}
          onDirtyChange={vi.fn()}
        />
      </BatchCommandsProvider>,
      { clients: { catalogue: inventree } },
    )
    await open(user, /^Parts/, 'Carbon film resistor')
    await pickOption(user, 'Supplier', 'Mouser (#700)')
    await user.click(screen.getByRole('button', { name: /^Companies/ }))
    expect(screen.getByText(/Save or discard this record’s changes/)).toBeVisible()
    await act(async () => slow.resolve(null))
    expect(screen.getByText(/could not be read into this batch/)).toBeVisible()
    await waitFor(() =>
      expect(screen.queryByText(/Save or discard this record’s changes/)).toBeNull(),
    )
  })

  it('discards a refused identity answer with its record, and leaves another lot’s', async () => {
    const user = userEvent.setup()
    onTestFinished(() => forgetSent(''))
    const [lot, another] = batch.lots
    const [own, other] = [sentKey(batch.id, lot.id), sentKey(batch.id, another.id)]
    const stock = entry({
      key: `stock_item:${lot.id}`,
      type: 'stock_item',
      label: 'Refused lot',
      lot_ids: [lot.id],
    })
    const refused = {
      answering: { basis: 'a'.repeat(64) },
      edits: { mpn: 'NEW-1', manufacturer: 'Kingbright' },
      makerSet: true,
      sending: false,
    }
    keepSent(own, refused)
    keepSent(other, refused)
    const answers = renderHook(() => [useSentAnswer(own), useSentAnswer(other)])
    stageWith({ ...records, records: [...records.records, stock] })
    await open(user, /^Stock items/, stock.label)
    expect(screen.getByRole('group', { name: 'Answer: identity' })).toBeVisible()
    await user.click(screen.getByRole('button', { name: /^Companies/ }))
    await user.click(screen.getByRole('button', { name: 'Discard changes' }))
    expect(screen.queryByRole('group', { name: 'Answer: identity' })).toBeNull()
    expect(answers.result.current).toEqual([undefined, refused])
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

  it('opens a record a link points to, including the one it first opened', async () => {
    const user = userEvent.setup()
    render(
      <BatchCommandsProvider
        value={batchCommands({ edit: vi.fn(async () => true), observe: vi.fn(async () => null) })}
      >
        <RecordsStage
          batch={batch}
          client={{ read: vi.fn(async () => records) }}
          onDirtyChange={vi.fn()}
          initialType="parameter_template"
          initialRecord="201"
        />
      </BatchCommandsProvider>,
    )
    expect(await screen.findByRole('region', { name: 'Composition' })).toBeInTheDocument()
    await open(user, /^Companies/, 'Yageo')
    expect(screen.getByRole('region', { name: 'Yageo' })).toBeInTheDocument()

    act(() => {
      location.hash = `${batch.id}/review/records/parameter_template/201`
      dispatchEvent(new HashChangeEvent('hashchange'))
    })
    expect(await screen.findByRole('region', { name: 'Composition' })).toBeInTheDocument()
  })

  it('opens a template link’s draft from its address, and again after the page reloads', async () => {
    const user = userEvent.setup()
    // Records lists a link with the templates, but keys it by its own kind.
    const link = entry({
      key: `category_parameter:draft:${id(71)}`,
      type: 'parameter_template',
      label: 'Grade in Resistors (new link)',
      state: 'new',
      catalogue_draft: { draft_id: id(71), kind: 'category_parameter' },
    })

    const stage = (recordId?: string) => (
      <BatchCommandsProvider
        value={batchCommands({ edit: vi.fn(async () => true), observe: vi.fn(async () => null) })}
      >
        <RecordsStage
          batch={batch}
          client={{
            read: vi.fn(async () => ({ ...records, records: [...records.records, link] })),
          }}
          onDirtyChange={vi.fn()}
          initialType="parameter_template"
          initialRecord={recordId}
        />
      </BatchCommandsProvider>
    )

    const first = render(stage())
    await user.click(await screen.findByRole('button', { name: link.label }))
    const parsed = parseBatchRoute(location.hash.slice(1))
    first.unmount()
    render(stage((parsed as { route: { recordId?: string } }).route.recordId))
    expect(await screen.findByRole('region', { name: link.label })).toBeInTheDocument()
  })

  it('sends a lot with no Part to its lot, with the reason', async () => {
    const user = userEvent.setup()
    const lotless = entry({
      key: `stock_item:${id(109)}`,
      type: 'stock_item',
      label: 'Lot 9',
      state: 'choose',
      lot_ids: [id(109)],
      decision: { code: 'part_choice_required', detail: 'Choose the Part for this lot.' },
    })
    render(
      <BatchCommandsProvider
        value={batchCommands({ edit: vi.fn(async () => true), observe: vi.fn(async () => null) })}
      >
        <RecordsStage
          batch={batch}
          client={{
            read: vi.fn(async () => ({ ...records, records: [...records.records, lotless] })),
          }}
          onDirtyChange={vi.fn()}
        />
      </BatchCommandsProvider>,
    )
    await open(user, /^Stock items/, 'Lot 9')
    const detail = screen.getByRole('region', { name: 'Lot 9' })

    expect(detail).toHaveTextContent('Choose the Part for this lot.')
    expect(within(detail).getByRole('link', { name: 'Open this lot' })).toHaveAttribute(
      'href',
      `#${batch.id}/review/lots/${id(109)}`,
    )
  })

  it('shows an AI lot’s estimate as Examine’s, waiting to be accepted on the lot', async () => {
    const user = userEvent.setup()
    const estimated = entry({
      key: `stock_item:${id(110)}`,
      type: 'stock_item',
      label: 'Lot 10',
      state: 'choose',
      lot_ids: [id(110)],
      fields: [{ name: 'quantity', value: '12', origin: { kind: 'estimate', step: 'examine' } }],
      decision: {
        code: 'quantity_required',
        detail: 'Accept or replace the estimated quantity on this lot before approving it.',
      },
    })
    render(
      <BatchCommandsProvider
        value={batchCommands({ edit: vi.fn(async () => true), observe: vi.fn(async () => null) })}
      >
        <RecordsStage
          batch={batch}
          client={{
            read: vi.fn(async () => ({ ...records, records: [...records.records, estimated] })),
          }}
          onDirtyChange={vi.fn()}
        />
      </BatchCommandsProvider>,
    )
    await open(user, /^Stock items/, 'Lot 10')
    const detail = screen.getByRole('region', { name: 'Lot 10' })

    const saved = within(detail).getByRole('row', { name: 'Quantity as saved' })
    expect(saved).toHaveTextContent('12?Examine')
    expect(within(saved).getByTitle('Examine · Estimated')).toBeInTheDocument()
    expect(detail).toHaveTextContent('Accept or replace the estimated quantity')
    expect(within(detail).getByRole('link', { name: 'Open this lot' })).toBeInTheDocument()
  })

  it('asks the proposing step’s session about a field, and shows it was asked', async () => {
    const user = userEvent.setup()
    const chat = vi.fn(async () => ({ id: 'inbox' }))
    const processing = {
      read: vi.fn(async () => ({
        capture_revision: batch.revision,
        jobs: [
          {
            id: 'research-job',
            attempt_id: 'research-attempt',
            stage: 'research',
            subject_id: partA,
            session_state: 'running',
            chat_eligible: true,
          },
          {
            id: 'other-job',
            stage: 'research',
            subject_id: id(99),
            session_state: 'running',
            chat_eligible: true,
          },
        ],
      })),
      session: vi.fn(),
      chat,
    } as unknown as ProcessingClient
    render(
      <ApiClientsProvider value={{ processing }}>
        <BatchCommandsProvider
          value={batchCommands({ edit: vi.fn(async () => true), observe: vi.fn(async () => null) })}
        >
          <RecordsStage
            batch={batch}
            client={{ read: vi.fn(async () => records) }}
            onDirtyChange={vi.fn()}
          />
        </BatchCommandsProvider>
      </ApiClientsProvider>,
    )
    await open(user, /^Parts/, 'Carbon film resistor')
    const detail = screen.getByRole('region', { name: 'Carbon film resistor' })
    const category = within(detail).getByRole('row', { name: 'Category as saved' })
    await user.click(await within(category).findByRole('button', { name: 'Ask Research' }))
    const message = within(detail).getByLabelText('Message to Research')
    expect(message).toHaveValue('Please check the category of Carbon film resistor.')
    await user.click(within(detail).getByRole('button', { name: 'Send to Research' }))

    expect(chat).toHaveBeenCalledWith(
      batch.id,
      'research-job',
      {
        idempotency_key: expect.any(String),
        text: 'Please check the category of Carbon film resistor.',
        attempt_id: 'research-attempt',
      },
      expect.any(String),
      { record_key: expect.any(String), capture_revision: batch.revision },
    )
    expect(await within(category).findByText('Asked Research')).toBeVisible()
    // A field set by the operator has no step to ask.
    expect(
      within(within(detail).getByRole('row', { name: 'Name as saved' })).queryByRole('button', {
        name: /^Ask/,
      }),
    ).not.toBeInTheDocument()
    // Per-field Ask, values and source chips never carry the AI mark.
    expect(detail.querySelector('[data-ai-mark]')).toBeNull()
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
    expect(edit).toHaveBeenLastCalledWith({
      kind: 'record',
      target: { kind: 'manufacturer_part', part_subject_id: partA },
      operation: { op: 'set_mpn', company: ref(909, 'company'), mpn: 'R-10', base: null },
    })
  })

  it('lists values the executor cannot create on the Part, with the agent’s reason', async () => {
    const user = userEvent.setup()
    const withNotes = {
      ...records,
      records: records.records.map((item) =>
        item.key === `part:${partA}`
          ? {
              ...item,
              unsupported: [
                {
                  field: 'category',
                  value: 'Thin-film resistors',
                  why: 'This deployment can’t create categories: it isn’t set up to add catalogue records to InvenTree.',
                  reason: 'The packet says thin film',
                },
              ],
            }
          : item,
      ),
    }
    render(
      <BatchCommandsProvider
        value={batchCommands({ edit: vi.fn(async () => true), observe: vi.fn(async () => null) })}
      >
        <RecordsStage
          batch={batch}
          client={{ read: vi.fn(async () => withNotes) }}
          onDirtyChange={vi.fn()}
        />
      </BatchCommandsProvider>,
    )
    await open(user, /^Parts/, 'Carbon film resistor')
    const detail = screen.getByRole('region', { name: 'Carbon film resistor' })
    const category = within(detail).getByRole('row', { name: 'Category as saved' })
    expect(category).toHaveTextContent(
      'Proposed Thin-film resistors: This deployment can’t create categories: it isn’t set up to add catalogue records to InvenTree. Proposed because: The packet says thin film',
    )
    // The category editor offers the existing categories.
    expect(within(detail).getByLabelText('Move to category')).toBeInTheDocument()
    expect(
      within(detail).queryByRole('region', { name: 'Not supported yet' }),
    ).not.toBeInTheDocument()
  })

  it('Discard also drops an unsent question on a parameter conflict', async () => {
    const user = userEvent.setup()
    const onDirtyChange = vi.fn()
    const disputed = structuredClone(records)
    disputed.records.push(
      entry({
        key: `parameter:${partA}:201`,
        type: 'parameter',
        label: 'Composition: Carbon',
        state: 'new',
        target: { kind: 'parameter', part_subject_id: partA, template_pk: '201' },
        part_ids: [partA],
        lot_ids: [id(101), id(102)],
        fields: [
          {
            name: 'value',
            value: 'Carbon',
            origin: {
              ...research,
              confidence: 'medium',
              alternatives: [{ value: 'Metal film' }],
            },
          },
        ],
      }),
    )
    const processing = {
      read: vi.fn(async () => ({
        capture_revision: batch.revision,
        jobs: [
          {
            id: 'research-job',
            attempt_id: 'research-attempt',
            stage: 'research',
            subject_id: partA,
            session_state: 'running',
            chat_eligible: true,
          },
        ],
      })),
      session: vi.fn(),
      chat: vi.fn(async () => ({ id: 'inbox' })),
    } as unknown as ProcessingClient
    render(
      <ApiClientsProvider value={{ processing }}>
        <BatchCommandsProvider
          value={batchCommands({ edit: vi.fn(async () => true), observe: vi.fn(async () => null) })}
        >
          <RecordsStage
            batch={batch}
            client={{ read: vi.fn(async () => disputed) }}
            onDirtyChange={onDirtyChange}
          />
        </BatchCommandsProvider>
      </ApiClientsProvider>,
    )
    await user.click(await screen.findByRole('button', { name: /^Parameters/ }))
    const conflict = screen.getByRole('group', { name: /Composition: sources disagree/ })
    await user.click(await within(conflict).findByRole('button', { name: 'Ask Research' }))
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)
    await user.click(screen.getByRole('button', { name: /^Companies/ }))
    await user.click(screen.getByRole('button', { name: 'Discard changes' }))
    expect(screen.queryByLabelText('Message to Research')).not.toBeInTheDocument()
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
  })

  it('holds Use <Part> instead back while a question about the Part is unsent', async () => {
    const user = userEvent.setup()
    const reuse = {
      ...records,
      records: records.records.map((record) =>
        record.key === `part:${partA}`
          ? {
              ...record,
              reuse: {
                reference: {
                  observation_id: id(912),
                  target_context_id: batch.target_context_id,
                  model: 'part' as const,
                  pk: '31',
                },
                label: 'RES 10k 5% 0603',
                reason: 'Different tolerance.',
              },
            }
          : record,
      ),
    }
    const processing = {
      read: vi.fn(async () => ({
        capture_revision: batch.revision,
        jobs: [
          {
            id: 'research-job',
            attempt_id: 'research-attempt',
            stage: 'research',
            subject_id: partA,
            session_state: 'running',
            chat_eligible: true,
          },
        ],
      })),
      session: vi.fn(),
      chat: vi.fn(async () => ({ id: 'inbox' })),
    } as unknown as ProcessingClient
    render(
      <ApiClientsProvider value={{ processing }}>
        <BatchCommandsProvider
          value={batchCommands({ edit: vi.fn(async () => true), observe: vi.fn(async () => null) })}
        >
          <RecordsStage
            batch={batch}
            client={{ read: vi.fn(async () => reuse) }}
            onDirtyChange={vi.fn()}
          />
        </BatchCommandsProvider>
      </ApiClientsProvider>,
    )
    await open(user, /^Parts/, 'Carbon film resistor')
    const detail = screen.getByRole('region', { name: 'Carbon film resistor' })
    const button = within(detail).getByRole('button', { name: 'Use RES 10k 5% 0603 instead' })
    expect(button).toBeEnabled()
    await user.click(
      await within(within(detail).getByRole('row', { name: 'Category as saved' })).findByRole(
        'button',
        { name: 'Ask Research' },
      ),
    )
    expect(button).toBeDisabled()
  })

  it('discarding a record also discards its unsent Ask message', async () => {
    const user = userEvent.setup()
    const onDirtyChange = vi.fn()
    const processing = {
      read: vi.fn(async () => ({
        capture_revision: batch.revision,
        jobs: [
          {
            id: 'research-job',
            attempt_id: 'research-attempt',
            stage: 'research',
            subject_id: partA,
            session_state: 'running',
            chat_eligible: true,
          },
        ],
      })),
      session: vi.fn(),
      chat: vi.fn(async () => ({ id: 'inbox' })),
    } as unknown as ProcessingClient
    render(
      <ApiClientsProvider value={{ processing }}>
        <BatchCommandsProvider
          value={batchCommands({ edit: vi.fn(async () => true), observe: vi.fn(async () => null) })}
        >
          <RecordsStage
            batch={batch}
            client={{ read: vi.fn(async () => records) }}
            onDirtyChange={onDirtyChange}
          />
        </BatchCommandsProvider>
      </ApiClientsProvider>,
    )
    await open(user, /^Parts/, 'Carbon film resistor')
    const detail = screen.getByRole('region', { name: 'Carbon film resistor' })
    await user.click(
      await within(within(detail).getByRole('row', { name: 'Category as saved' })).findByRole(
        'button',
        { name: 'Ask Research' },
      ),
    )
    expect(within(detail).getByLabelText('Message to Research')).toHaveFocus()
    await user.type(within(detail).getByLabelText('Message to Research'), ' Please hurry.')
    expect(onDirtyChange).toHaveBeenLastCalledWith(true)

    await user.click(screen.getByRole('button', { name: /^Companies/ }))
    await user.click(screen.getByRole('button', { name: 'Discard changes' }))
    expect(screen.queryByLabelText('Message to Research')).not.toBeInTheDocument()
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
    await user.click(screen.getByRole('button', { name: /^Companies/ }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('offers no Ask on an archived batch, and the batch discard drops an Ask draft', async () => {
    const user = userEvent.setup()
    const processing = {
      read: vi.fn(async () => ({
        capture_revision: batch.revision,
        jobs: [
          {
            id: 'research-job',
            attempt_id: 'research-attempt',
            stage: 'research',
            subject_id: partA,
            session_state: 'running',
            chat_eligible: true,
          },
        ],
      })),
      session: vi.fn(),
      chat: vi.fn(async () => ({ id: 'inbox' })),
    } as unknown as ProcessingClient
    const props = {
      batch,
      client: { read: vi.fn(async () => records) },
      onDirtyChange: vi.fn(),
    }
    const view = render(<RecordsStage {...props} discarded={0} />, {
      commands: { edit: vi.fn(async () => true), observe: vi.fn(async () => null) },
      clients: { processing },
    })
    await open(user, /^Parts/, 'Carbon film resistor')

    const category = () => within(screen.getByRole('row', { name: 'Category as saved' }))

    await user.click(await category().findByRole('button', { name: 'Ask Research' }))
    await user.type(screen.getByLabelText('Message to Research'), ' Soon, please.')

    view.rerender(<RecordsStage {...props} discarded={1} />)
    expect(screen.queryByLabelText('Message to Research')).not.toBeInTheDocument()
    expect(category().getByRole('button', { name: 'Ask Research' })).toBeVisible()

    view.rerender(<RecordsStage {...props} discarded={1} batch={{ ...batch, archived: true }} />)
    expect(category().queryByRole('button', { name: 'Ask Research' })).not.toBeInTheDocument()
  })

  it('offers no Ask for a session that has been cancelled', async () => {
    const user = userEvent.setup()
    const processing = {
      read: vi.fn(async () => ({
        capture_revision: batch.revision,
        jobs: [
          {
            id: 'research-job',
            attempt_id: 'research-attempt',
            stage: 'research',
            subject_id: partA,
            session_state: 'cancelled',
            chat_eligible: false,
          },
        ],
      })),
      session: vi.fn(),
      chat: vi.fn(),
    } as unknown as ProcessingClient
    render(
      <ApiClientsProvider value={{ processing }}>
        <BatchCommandsProvider
          value={batchCommands({ edit: vi.fn(async () => true), observe: vi.fn(async () => null) })}
        >
          <RecordsStage
            batch={batch}
            client={{ read: vi.fn(async () => records) }}
            onDirtyChange={vi.fn()}
          />
        </BatchCommandsProvider>
      </ApiClientsProvider>,
    )
    await open(user, /^Parts/, 'Carbon film resistor')
    await waitFor(() => expect(processing.read).toHaveBeenCalled())
    expect(screen.queryByRole('button', { name: /^Ask/ })).not.toBeInTheDocument()
  })

  it('drops record drafts when the batch discards local edits', async () => {
    const user = userEvent.setup()
    const onDirtyChange = vi.fn()
    const props = {
      batch,
      client: { read: vi.fn(async () => records) },
      onDirtyChange,
    }
    const { rerender } = render(<RecordsStage {...props} discarded={0} />, {
      commands: { edit: vi.fn(async () => true), observe: vi.fn(async () => null) },
    })
    await open(user, /^Companies/, 'Yageo')
    await pickOption(user, 'Use another supplier', 'DigiKey (#602)')
    await user.click(screen.getByRole('button', { name: /^Parts/ }))
    expect(screen.getByRole('alert')).toHaveTextContent('Save or discard this record’s changes')

    rerender(<RecordsStage {...props} discarded={1} />)
    expect(pickerText('Use another supplier')).toBe('Choose a supplier…')
    expect(onDirtyChange).toHaveBeenLastCalledWith(false)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('offers only templates a Part can use, and saves a description on one trimmed line', async () => {
    const user = userEvent.setup()
    const { edit } = stage()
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
    expect(edit).toHaveBeenLastCalledWith({
      kind: 'record',
      target: { kind: 'part', part_subject_id: partA },
      operation: { op: 'set_description', value: 'Axial, 1/4 W', base: 'Through-hole' },
    })
  })

  it('holds every other save while one is in flight', async () => {
    const user = userEvent.setup()

    let finish: (saved: boolean) => void = () => {}

    const edit = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve
        }),
    )
    stage(edit)
    await open(user, /^Parts/, 'Carbon film resistor')
    const name = screen.getByLabelText('Name')
    await user.clear(name)
    await user.type(name, 'Carbon resistor')
    const tags = screen.getByLabelText('Tags')
    await user.clear(tags)
    await user.type(tags, 'THT')
    await user.click(screen.getByRole('button', { name: 'Save name' }))

    expect(screen.getByRole('button', { name: 'Save tags' })).toBeDisabled()
    finish(true)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save tags' })).toBeEnabled())
    expect(edit).toHaveBeenCalledTimes(1)
  })

  it('says when records cannot be read', async () => {
    render(
      <BatchCommandsProvider
        value={batchCommands({ edit: vi.fn(), observe: vi.fn(async () => null) })}
      >
        <RecordsStage
          batch={batch}
          client={{ read: vi.fn(async () => Promise.reject(new Error('down'))) }}
          onDirtyChange={vi.fn()}
        />
      </BatchCommandsProvider>,
    )
    expect(await screen.findByText(/Records are unavailable/)).toBeInTheDocument()
  })

  it('keeps a sent question in reach when records cannot be read', async () => {
    const user = userEvent.setup()
    const chat = vi.fn(async () => ({ item_id: 'item', seq: '5' }))
    const key = `${batch.id}:ask:part:1:name`
    const request = { jobId: 'job', attemptId: 'attempt', text: 'Check the name', key: 'first' }
    holdRequest(key, request, 'unconfirmed')
    onTestFinished(() => clearPending(''))
    render(
      <ApiClientsProvider value={{ processing: { chat } as unknown as ProcessingClient }}>
        <BatchCommandsProvider
          value={batchCommands({ edit: vi.fn(), observe: vi.fn(async () => null) })}
        >
          <RecordsStage
            batch={batch}
            client={{ read: vi.fn(async () => Promise.reject(new Error('down'))) }}
            onDirtyChange={vi.fn()}
          />
        </BatchCommandsProvider>
      </ApiClientsProvider>,
    )
    await screen.findByText(/Records are unavailable/)
    await user.click(screen.getByRole('button', { name: 'Retry this message' }))
    expect(await screen.findByText(/“Check the name” was queued/)).toBeVisible()
    expect(chat).toHaveBeenCalledWith(batch.id, 'job', expect.anything(), 'first', {
      receipt_only: 'true',
    })
  })

  it('keeps a record that Records drops in the click that picks another, until the read ends', async () => {
    const user = userEvent.setup()
    const slow = deferred<CaptureObservationDto | null>()
    const cache = new QueryClient()
    // Another operator leaves both Parts to be chosen again, so nothing uses Yageo.
    const unused = [partA, partB].reduce(
      (now, part) => chooses(now, part, { mode: 'unset' }),
      readBatch,
    )
    const answers = [readBatch, unused].map((read) => batchRecords(read))
    answers.forEach((answer) =>
      cache.setQueryData(
        serverQueryKey(fixtureScope, 'records', answer.batch_id, answer.revision),
        answer,
      ),
    )

    let refresh: (batch: CaptureSnapshotDto) => void = () => {}

    function Page() {
      const [shown, setShown] = useState(readBatch)
      refresh = setShown
      return (
        <RecordsStage
          batch={shown}
          initialType="company"
          initialRecord="supplier:12"
          client={{
            read: async () => answers.find((answer) => answer.revision === shown.revision)!,
          }}
          onDirtyChange={vi.fn()}
        />
      )
    }

    render(<Page />, {
      cache,
      commands: { observe: () => slow.promise },
      clients: { catalogue: recordCatalogue([supplier('700', 'Mouser')], readBatch) },
    })
    await screen.findByRole('region', { name: 'Yageo' })
    await user.click(picker('Use another supplier'))
    const mouser = await screen.findByRole('option', { name: 'Mouser (#700)' })
    act(() => {
      fireEvent.click(mouser)
      refresh(unused)
    })
    expect(await screen.findByText(/^Reading “Mouser”/)).toBeVisible()
    await act(async () => slow.resolve(null))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Yageo' })).toBeNull())
  })
})
