import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type {
  BatchRecordDto,
  BatchRecordsDto,
  CaptureSnapshotDto,
  RecordExistingLookupRequestDto,
  RecordExistingValuesDto,
} from '@invimport/contracts'
import { describe, expect, it, vi } from 'vitest'
import { render } from '#/test/render'
import { RecordsStage } from './RecordsStage'
import type { ProcessingClient } from '#/processing/types'
import { ApiClientsProvider, BatchCommandsProvider } from '#/context'
import { batchCommands } from '#/test/batch-commands'
import {
  batch,
  context,
  entry,
  id,
  observations,
  open,
  operatorOrigin,
  partA,
  records,
} from '#/test/records-stage'

describe('Descriptions on records', () => {
  const COMPANY_TEXT = 'Interconnect manufacturer: USB, board-to-board and card-edge connectors'
  const LONG_TEXT = 'Surface-mount chip resistors, '.repeat(9).trim()

  function stageRecords(
    read: BatchRecordsDto,
    existingRecords: RecordExistingValuesDto['records'] = [],
    snapshot: CaptureSnapshotDto = batch,
  ) {
    const existingLookup = vi.fn(
      async (_batchId: string, body: RecordExistingLookupRequestDto) => ({
        target_context_id: id(1),
        records: existingRecords.filter((record) => body.keys.includes(record.key)),
        truncated: false,
      }),
    )
    const edit = vi.fn(async () => true)
    render(
      <BatchCommandsProvider value={batchCommands({ edit, observe: vi.fn(async () => null) })}>
        <RecordsStage
          batch={snapshot}
          client={{ read: vi.fn(async () => read), existingLookup }}
          onDirtyChange={vi.fn()}
        />
      </BatchCommandsProvider>,
    )
    return { edit, existingLookup }
  }

  function withRecords(...extra: BatchRecordDto[]) {
    const read = structuredClone(records)
    read.records.push(...extra)
    return read
  }

  it('shows an existing company’s InvenTree description read-only, with its source and count', async () => {
    const user = userEvent.setup()
    const read = structuredClone(records)
    Object.assign(
      read.records.find((record) => record.key === 'company:supplier:12')!,
      {
        mapped: { model: 'company', pk: '12' },
      },
    )
    stageRecords(read, [
      {
        key: 'company:supplier:12',
        status: 'found',
        fields: [
          { name: 'name', value: 'Global Connector Technology' },
          { name: 'description', value: COMPANY_TEXT },
        ],
      },
    ])
    await open(user, /^Companies/, 'Yageo')
    const detail = screen.getByRole('region', { name: 'Yageo' })
    const description = await within(detail).findByRole('group', { name: 'Company description' })

    expect(description).toHaveTextContent(COMPANY_TEXT)
    expect(description).toHaveTextContent('71 / 500')
    expect(within(description).queryByRole('textbox')).not.toBeInTheDocument()

    await user.click(
      within(description).getByRole('button', {
        name: 'Source: InvenTree, Existing. Show details.',
      }),
    )
    const details = await screen.findByRole('dialog', { name: 'Company description source' })
    expect(details).toHaveTextContent(`Company description · ${COMPANY_TEXT}`)
    expect(details).toHaveTextContent('The description saved on this record in InvenTree.')
  })

  function mappedYageo() {
    const read = structuredClone(records)
    Object.assign(
      read.records.find((record) => record.key === 'company:supplier:12')!,
      {
        mapped: { model: 'company', pk: '12' },
      },
    )
    return read
  }

  it('says when an existing record has no description in InvenTree', async () => {
    const user = userEvent.setup()
    stageRecords(mappedYageo(), [
      {
        key: 'company:supplier:12',
        status: 'found',
        fields: [
          { name: 'name', value: 'Yageo' },
          { name: 'description', value: null },
        ],
      },
    ])
    await open(user, /^Companies/, 'Yageo')
    const description = await within(screen.getByRole('region', { name: 'Yageo' })).findByRole(
      'group',
      { name: 'Company description' },
    )

    expect(description).toHaveTextContent('No description')
    expect(description).toHaveTextContent('0 / 500')
  })

  it.each([
    [
      'could not be read',
      [{ key: 'company:supplier:12', status: 'unavailable' as const }],
      /couldn’t be read/,
    ],
    [
      'was not found',
      [{ key: 'company:supplier:12', status: 'not_found' as const }],
      /wasn’t found in InvenTree/,
    ],
    ['was left out of the read', [], /wasn’t in this read/],
  ])('shows a disabled description when the record %s', async (_state, existingRecords, reason) => {
    const user = userEvent.setup()
    const { edit } = stageRecords(mappedYageo(), existingRecords)
    await open(user, /^Companies/, 'Yageo')
    const field = await within(screen.getByRole('region', { name: 'Yageo' })).findByRole(
      'textbox',
      { name: 'Company description' },
    )

    expect(field).toHaveAttribute('aria-disabled', 'true')
    expect(field).toHaveAttribute('readonly')
    expect(field).toHaveAccessibleDescription(reason)
    expect(edit).not.toHaveBeenCalled()
  })

  it('shows a disabled description when the InvenTree read fails', async () => {
    const user = userEvent.setup()
    render(
      <BatchCommandsProvider
        value={batchCommands({ edit: vi.fn(async () => true), observe: vi.fn(async () => null) })}
      >
        <RecordsStage
          batch={batch}
          client={{
            read: vi.fn(async () => mappedYageo()),
            existingLookup: vi.fn(async () => Promise.reject(new Error('down'))),
          }}
          onDirtyChange={vi.fn()}
        />
      </BatchCommandsProvider>,
    )
    await open(user, /^Companies/, 'Yageo')
    const field = await within(screen.getByRole('region', { name: 'Yageo' })).findByRole(
      'textbox',
      { name: 'Company description' },
    )

    expect(field).toHaveAccessibleDescription(/couldn’t be read/)
  })

  it('shows a disabled description when no InvenTree read is configured', async () => {
    const user = userEvent.setup()
    const edit = vi.fn(async () => true)
    render(
      <BatchCommandsProvider value={batchCommands({ edit, observe: vi.fn(async () => null) })}>
        <RecordsStage
          batch={batch}
          client={{ read: vi.fn(async () => mappedYageo()) }}
          onDirtyChange={vi.fn()}
        />
      </BatchCommandsProvider>,
    )
    await open(user, /^Companies/, 'Yageo')
    const field = await within(screen.getByRole('region', { name: 'Yageo' })).findByRole(
      'textbox',
      { name: 'Company description' },
    )

    expect(field).toHaveAttribute('aria-disabled', 'true')
    expect(field).toHaveAccessibleDescription(/isn’t read in this setup/)
    expect(edit).not.toHaveBeenCalled()
  })

  it('shows an existing description over its limit in the bad tone without blocking anything', async () => {
    const user = userEvent.setup()
    const read = withRecords(
      entry({
        key: 'category:901',
        type: 'category',
        label: 'Resistors',
        part_ids: [partA],
        mapped: { model: 'category', pk: '901' },
      }),
    )
    stageRecords(read, [
      {
        key: 'category:901',
        status: 'found',
        fields: [
          { name: 'name', value: 'Resistors' },
          { name: 'description', value: LONG_TEXT },
        ],
      },
    ])
    await open(user, /^Categories/, 'Resistors')
    const detail = screen.getByRole('region', { name: 'Resistors' })
    const description = await within(detail).findByRole('group', { name: 'Category description' })

    const count = within(description).getByText(/ \/ 250/)
    expect(count).toHaveTextContent(`${Array.from(LONG_TEXT).length} / 250 · over the limit`)
    expect(count).toHaveAttribute('data-over', 'true')
    expect(within(detail).queryByRole('alert')).not.toBeInTheDocument()
  })

  it('edits a new Part’s description with its count, and holds a save over the limit', async () => {
    const user = userEvent.setup()
    const { edit } = stageRecords(records)
    await open(user, /^Parts/, 'Carbon film resistor')
    const detail = screen.getByRole('region', { name: 'Carbon film resistor' })
    const field = within(detail).getByRole('textbox', { name: 'Description' })

    expect(field).toHaveValue('Through-hole')
    expect(within(detail).getByText('12 / 250')).toBeInTheDocument()

    await user.clear(field)
    await user.click(field)
    await user.paste('x'.repeat(251))
    expect(within(detail).getByText('251 / 250 · over the limit')).toBeInTheDocument()
    expect(field).toHaveAttribute('aria-invalid', 'true')
    expect(within(detail).getByRole('button', { name: 'Save description' })).toBeDisabled()
    expect(edit).not.toHaveBeenCalled()
  })

  it('shows descriptions the app cannot store yet as disabled fields that explain why', async () => {
    const user = userEvent.setup()
    const proposed = entry({
      key: 'company:proposed:manufacturer:vsy',
      type: 'company',
      label: 'VSY',
      state: 'choose',
      part_ids: [partA],
      proposed: { role: 'manufacturer', name: 'VSY', reason: null, number: null, likely: null },
    })
    const { edit } = stageRecords(withRecords(proposed))

    await open(user, /^Supplier parts/, 'S-47 · Carbon film resistor')
    const supplier = screen.getByRole('textbox', { name: 'Supplier part description' })
    expect(supplier).toHaveAttribute('aria-disabled', 'true')
    expect(supplier).toHaveAttribute('readonly')
    expect(supplier).toHaveAccessibleDescription(/not stored yet/)
    await user.type(supplier, 'Thick film')
    expect(supplier).toHaveValue('')

    await open(user, /^Companies/, 'VSY')
    const company = screen.getByRole('textbox', { name: 'Company description' })
    expect(company).toHaveAttribute('aria-disabled', 'true')
    expect(company).toHaveAccessibleDescription(/not stored yet/)
    expect(edit).not.toHaveBeenCalled()
  })

  it('shows the description entered with a new location in Capture', async () => {
    const user = userEvent.setup()
    const draftId = id(600)
    const snapshot = {
      ...batch,
      reference_drafts: [
        {
          draft_id: draftId,
          kind: 'location',
          value: { name: 'Bench bin B3', description: 'Left of the scope', parent: null },
          version: '1',
          actor_id: id(2),
          created_at: '2026-11-09T00:00:00Z',
        },
      ],
    } as unknown as CaptureSnapshotDto
    const location = entry({
      key: `location:draft:${draftId}`,
      type: 'location',
      label: 'Bench bin B3',
      state: 'new',
      lot_ids: [id(101)],
    })
    stageRecords(withRecords(location), [], snapshot)
    await open(user, /^Locations/, 'Bench bin B3')
    const description = within(screen.getByRole('region', { name: 'Bench bin B3' })).getByRole(
      'group',
      { name: 'Location description' },
    )

    expect(description).toHaveTextContent('Left of the scope')
    expect(description).toHaveTextContent('17 / 250')
    expect(within(description).queryByRole('textbox')).not.toBeInTheDocument()

    await user.click(within(description).getByRole('button', { name: /^Source: You/ }))
    expect(
      await screen.findByRole('dialog', { name: 'Location description source' }),
    ).toHaveTextContent('Entered with this new location in Capture.')
  })

  const drawer = entry({
    key: 'location:43',
    type: 'location',
    label: 'Incoming inspection drawer',
    lot_ids: [id(101), id(102), id(103)],
    mapped: { model: 'location', pk: '43' },
  })
  const bin = entry({
    key: 'location:44',
    type: 'location',
    label: 'Bench bin B3',
    lot_ids: [id(104)],
    mapped: { model: 'location', pk: '44' },
  })
  const locationValues: RecordExistingValuesDto['records'] = [
    {
      key: 'location:43',
      status: 'found',
      fields: [
        { name: 'name', value: 'Incoming inspection drawer' },
        { name: 'description', value: 'Parts waiting for check-in' },
        { name: 'path', value: 'Workshop › Incoming inspection drawer' },
      ],
    },
    {
      key: 'location:44',
      status: 'found',
      fields: [
        { name: 'name', value: 'B3' },
        { name: 'description', value: 'Small parts kept at the bench' },
        { name: 'path', value: 'Workshop › Bench › Bins › B3' },
      ],
    },
  ]

  it('lists Locations with their path, why each is used and their stock count', async () => {
    const user = userEvent.setup()
    stageRecords(withRecords(drawer, bin), locationValues)
    await user.click(await screen.findByRole('button', { name: /^Locations/ }))
    const list = screen.getByRole('region', { name: 'Locations' })

    const row = (name: string) => within(list).getByRole('button', { name })

    expect(row('Incoming inspection drawer')).toHaveTextContent('batch default · 3 stock items')
    expect(row('Bench bin B3')).toHaveTextContent('from 1 lot override · 1 stock item')
    expect(await within(list).findByText('Workshop › Bench › Bins › B3')).toBeVisible()
    expect(row('Bench bin B3')).toHaveAccessibleDescription(/from 1 lot override/)
  })

  it('shows a location’s path, description, type and the stock going there, without editing it', async () => {
    const user = userEvent.setup()
    const { edit } = stageRecords(withRecords(drawer, bin), locationValues)
    await open(user, /^Locations/, 'Bench bin B3')
    const detail = screen.getByRole('region', { name: 'Bench bin B3' })

    expect(await within(detail).findByText('Workshop › Bench › Bins › B3')).toBeVisible()
    expect(within(detail).getByRole('group', { name: 'Location description' })).toHaveTextContent(
      'Small parts kept at the bench',
    )
    const type = within(detail).getByRole('combobox', { name: 'Location type' })
    expect(type).toHaveAttribute('aria-disabled', 'true')
    expect(type).toHaveAccessibleDescription(/aren’t read from InvenTree yet/)
    const stock = within(detail).getByRole('list', { name: 'Stock going here' })
    expect(within(stock).getByRole('link', { name: 'Lot 4' })).toHaveAttribute(
      'href',
      `#${batch.id}/review/lots/${id(104)}`,
    )
    expect(stock).toHaveTextContent('Not known · overrides the batch default')
    expect(detail).toHaveTextContent('Locations are set on lots in Lots, or for the batch')
    expect(edit).not.toHaveBeenCalled()
  })

  it('reads each lot’s quantity from its stock item, keeping an estimate an estimate', async () => {
    const user = userEvent.setup()
    // An AI lot that inherits never takes the batch default of 10, as approval reads it.
    const snapshot = {
      ...batch,
      defaults: { ...batch.defaults, quantity: { mode: 'set', value: '10' } },
      lots: batch.lots.map((item) =>
        item.id === id(104)
          ? { ...item, origin: 'agent', quantity: { mode: 'inherit' }, estimated_quantity: '12' }
          : item,
      ),
    } as unknown as CaptureSnapshotDto

    const stockItem = (lotId: string, value: string | null, estimate = false) =>
      entry({
        key: `stock_item:${lotId}`,
        type: 'stock_item',
        label: 'Stock',
        state: estimate || value === null ? 'choose' : 'new',
        lot_ids: [lotId],
        fields: [
          {
            name: 'quantity',
            value,
            origin: estimate ? { kind: 'estimate', step: 'examine' } : operatorOrigin,
          },
        ],
        decision:
          estimate || value === null
            ? { code: 'quantity_required', detail: 'Set an exact quantity for this lot.' }
            : null,
      })

    const both = entry({ ...bin, lot_ids: [id(104), id(103), id(102)] })
    stageRecords(
      withRecords(
        drawer,
        both,
        stockItem(id(104), '12', true),
        stockItem(id(103), null),
        stockItem(id(102), '7'),
      ),
      locationValues,
      snapshot,
    )
    await open(user, /^Locations/, 'Bench bin B3')
    const stock = within(screen.getByRole('region', { name: 'Bench bin B3' })).getByRole('list', {
      name: 'Stock going here',
    })

    const line = (lot: string) => within(stock).getByRole('link', { name: lot }).closest('li')!

    expect(line('Lot 4')).toHaveTextContent('About 12 pcs · Examine’s estimate, not yet accepted')
    expect(line('Lot 4')).not.toHaveTextContent('10 pcs')
    expect(line('Lot 3')).toHaveTextContent('Quantity needs a decision')
    expect(line('Lot 2')).toHaveTextContent('7 pcs')
  })

  it('says a path is unavailable when InvenTree can’t be read, in the list and the detail', async () => {
    const user = userEvent.setup()
    const read = withRecords(drawer, bin)
    render(
      <BatchCommandsProvider
        value={batchCommands({ edit: vi.fn(async () => true), observe: vi.fn(async () => null) })}
      >
        <RecordsStage
          batch={batch}
          client={{
            read: vi.fn(async () => read),
            existingLookup: vi.fn(async () => Promise.reject(new Error('down'))),
          }}
          onDirtyChange={vi.fn()}
        />
      </BatchCommandsProvider>,
    )
    await user.click(await screen.findByRole('button', { name: /^Locations/ }))
    const list = screen.getByRole('region', { name: 'Locations' })
    await waitFor(() =>
      expect(within(list).getByRole('button', { name: 'Bench bin B3' })).toHaveTextContent(
        'Path unavailable: InvenTree couldn’t be read',
      ),
    )
    await user.click(within(list).getByRole('button', { name: 'Bench bin B3' }))
    const detail = screen.getByRole('region', { name: 'Bench bin B3' })
    expect(detail).toHaveTextContent('Path unavailable: InvenTree couldn’t be read')
    expect(detail).not.toHaveTextContent('PathNot known')
  })

  it('gives a new location its parent’s path, and no path for a decision or no location', async () => {
    const user = userEvent.setup()
    const draftId = id(600)

    const draftBatch = (parent: object | null) =>
      ({
        ...batch,
        defaults: { quantity: { mode: 'unknown' }, location: { mode: 'unset' } },
        settings_intent: { default_location_draft: draftId },
        observations: [
          ...observations,
          {
            id: id(921),
            model: 'location',
            pk: '43',
            target_context_id: context,
            label: 'Incoming inspection drawer',
            observed_at: '2026-11-06T00:00:00.000Z',
          },
        ],
        target_context_id: context,
        reference_drafts: [
          {
            draft_id: draftId,
            kind: 'location',
            value: { name: 'Bench bin B3', description: '', parent },
            version: '1',
            actor_id: id(2),
            created_at: '2026-11-09T00:00:00Z',
          },
        ],
      }) as unknown as CaptureSnapshotDto

    const draft = entry({
      key: `location:draft:${draftId}`,
      type: 'location',
      label: 'Bench bin B3',
      state: 'new',
      lot_ids: [id(101)],
    })
    const none = entry({
      key: 'location:none',
      type: 'location',
      label: 'No location',
      state: 'choose',
      lot_ids: [id(104)],
      decision: { code: 'location_required', detail: 'Set a location for these lots.' },
    })
    const parent = {
      observation_id: id(921),
      target_context_id: context,
      model: 'location',
      pk: '43',
    }
    stageRecords(withRecords(drawer, draft, none), locationValues, draftBatch(parent))
    await user.click(await screen.findByRole('button', { name: /^Locations/ }))
    const list = screen.getByRole('region', { name: 'Locations' })
    expect(
      await within(list).findByText('Workshop › Incoming inspection drawer › Bench bin B3'),
    ).toBeVisible()
    expect(within(list).getByRole('button', { name: 'Bench bin B3' })).toHaveTextContent(
      'batch default',
    )
    await user.click(within(list).getByRole('button', { name: 'No location' }))
    const detail = screen.getByRole('region', { name: 'No location' })
    expect(detail).toHaveTextContent('PathNot known')
    expect(detail).toHaveTextContent('needs a decision')
  })

  it('leaves a new location’s path unknown when its parent is invalid', async () => {
    const user = userEvent.setup()
    const draftId = id(600)
    const snapshot = {
      ...batch,
      defaults: { quantity: { mode: 'unknown' }, location: { mode: 'unset' } },
      settings_intent: { default_location_draft: draftId },
      target_context_id: context,
      reference_drafts: [
        {
          draft_id: draftId,
          kind: 'location',
          value: {
            name: 'Bench bin B3',
            description: '',
            // No retained observation backs this parent.
            parent: {
              observation_id: id(999),
              target_context_id: context,
              model: 'location',
              pk: '43',
            },
          },
          version: '1',
          actor_id: id(2),
          created_at: '2026-11-09T00:00:00Z',
        },
      ],
    } as unknown as CaptureSnapshotDto
    const draft = entry({
      key: `location:draft:${draftId}`,
      type: 'location',
      label: 'Bench bin B3',
      state: 'choose',
      lot_ids: [id(101)],
      decision: {
        code: 'location_draft_parent_invalid',
        detail: 'Choose this new location’s parent again in Capture.',
      },
    })
    stageRecords(withRecords(drawer, draft), locationValues, snapshot)
    await open(user, /^Locations/, 'Bench bin B3')
    const detail = screen.getByRole('region', { name: 'Bench bin B3' })
    expect(detail).toHaveTextContent('PathNot known')
    expect(detail).not.toHaveTextContent('Workshop › Incoming inspection drawer › Bench bin B3')
  })

  it('asks the Inventory session about a location', async () => {
    const user = userEvent.setup()
    const chat = vi.fn(async () => ({ id: 'inbox' }))
    const processing = {
      read: vi.fn(async () => ({
        jobs: [
          {
            id: 'inventory-job',
            stage: 'inventory',
            subject_id: id(104),
            session_state: 'running',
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
            client={{ read: vi.fn(async () => withRecords(drawer, bin)) }}
            onDirtyChange={vi.fn()}
          />
        </BatchCommandsProvider>
      </ApiClientsProvider>,
    )
    await open(user, /^Locations/, 'Bench bin B3')
    const detail = screen.getByRole('region', { name: 'Bench bin B3' })
    await user.click(await within(detail).findByRole('button', { name: 'Ask Inventory' }))
    expect(within(detail).getByLabelText('Message to Inventory')).toHaveValue(
      'Please check the location Bench bin B3.',
    )
    await user.click(within(detail).getByRole('button', { name: 'Send to Inventory' }))
    expect(chat).toHaveBeenCalledWith(
      batch.id,
      'inventory-job',
      { idempotency_key: expect.any(String), text: 'Please check the location Bench bin B3.' },
      expect.any(String),
    )
    // No Inventory session works on the default's lots, so there is no one to ask there.
    await user.click(screen.getByRole('button', { name: 'Incoming inspection drawer' }))
    expect(
      within(screen.getByRole('region', { name: 'Incoming inspection drawer' })).queryByRole(
        'button',
        { name: 'Ask Inventory' },
      ),
    ).not.toBeInTheDocument()
  })

  it('counts a new Part’s description as it will be saved, so a trailing space can still save', async () => {
    const user = userEvent.setup()
    const { edit } = stageRecords(records)
    await open(user, /^Parts/, 'Carbon film resistor')
    const detail = screen.getByRole('region', { name: 'Carbon film resistor' })
    const field = within(detail).getByRole('textbox', { name: 'Description' })

    await user.clear(field)
    await user.click(field)
    await user.paste(`${'x'.repeat(250)} `)
    expect(within(detail).getByText('250 / 250')).toBeInTheDocument()
    expect(field).not.toHaveAttribute('aria-invalid')
    await user.click(within(detail).getByRole('button', { name: 'Save description' }))
    expect(edit).toHaveBeenLastCalledWith({
      kind: 'record',
      target: { kind: 'part', part_subject_id: partA },
      operation: { op: 'set_description', value: 'x'.repeat(250), base: 'Through-hole' },
    })
  })

  it('shows a proposed description over the limit as not supported, never as a saved value', async () => {
    const user = userEvent.setup()
    const proposedText = `${'Thick film chip resistor, '.repeat(10).slice(0, 255)}…`
    const read = structuredClone(records)
    Object.assign(
      read.records.find((record) => record.key === `part:${partA}`)!,
      {
        unsupported: [
          {
            field: 'description',
            value: proposedText,
            why: 'A description must be one line of at most 250 characters.',
            reason: null,
          },
        ],
      },
    )
    stageRecords(read)
    await open(user, /^Parts/, 'Carbon film resistor')
    const detail = screen.getByRole('region', { name: 'Carbon film resistor' })
    const unsupported = within(detail).getByRole('region', { name: 'Not supported yet' })

    expect(unsupported).toHaveTextContent(
      'A description must be one line of at most 250 characters.',
    )
    const proposed = within(unsupported).getByRole('group', { name: 'Proposed description' })
    expect(proposed).toHaveTextContent('256 / 250 · over the limit')
    // The saved description is unchanged and still editable.
    expect(within(detail).getByRole('textbox', { name: 'Description' })).toHaveValue('Through-hole')
  })
})
