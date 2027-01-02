import { act, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { render } from '#/test/render'
import { parseBatchRoute } from '#/navigation/batch-route'
import { RecordsStage } from './RecordsStage'
import { BatchCommandsProvider } from '#/context'
import { batchCommands } from '#/test/batch-commands'
import { ReadsBatch } from '#/test/live-batch'
import { batch, entry, id, open, partA, records } from '#/test/records-stage'
import { stage, stageWith } from '#/test/records-page'

/** Injected component rules whose selector matches `element`. */
function matchingRules(element: Element) {
  const rules = [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules])

  return rules.filter(
    (rule): rule is CSSStyleRule =>
      rule instanceof CSSStyleRule && element.matches(rule.selectorText),
  )
}

describe('RecordsStage, what it shows', () => {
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
        <ReadsBatch batch={batch} />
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
})
