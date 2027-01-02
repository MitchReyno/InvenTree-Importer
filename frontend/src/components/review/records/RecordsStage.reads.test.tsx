import { act, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import userEvent from '@testing-library/user-event'
import type {
  BatchRecordDto,
  BatchRecordsDto,
  CaptureSnapshotDto,
  ExistingPartHoldingsDto,
} from '@invimport/contracts'
import {
  applyRecordChange,
  DEFAULT_DECISION_SETTINGS,
  effectiveSettingsIntent,
  projectRecords,
  type CaptureEditDto,
} from '@invimport/contracts'
import { describe, expect, it, vi } from 'vitest'
import { fixtureScope, render } from '#/test/render'
import { deferred } from '#/test/deferred'
import { createServerQueryClient } from '#/queries/client'
import { serverQueryKey } from '#/queries/scope'
import { splitLot } from '#/test/split-lot'
import { RecordsStage } from './RecordsStage'
import type { ProcessingClient } from '#/processing/types'
import { CompanyDecision } from './CompanyDecision'
import { BatchCommandsProvider, WriteGateContext } from '#/context'
import { createWriteGate } from '#/lifecycle/write-gate'
import { batchCommands } from '#/test/batch-commands'
import { ReadsBatch } from '#/test/live-batch'
import { picker, pickOption } from '#/test/picker'
import {
  batch,
  context,
  entry,
  open,
  partA,
  partC,
  readBatch,
  records,
  ref,
} from '#/test/records-stage'
import {
  confirmedTolerance,
  DIGIKEY,
  holdings,
  LOT_1,
  makerPart,
  PART,
  partBatch,
  partRecord,
  tolerance,
} from '#/test/existing-part'

/** Saves move the revision as the server does; the first save can be refused as a 412. */
function LiveStage({
  conflictFirst = false,
  renamedElsewhere,
  failReadAfterSave = false,
  slowReadAfterSave,
  extra = [],
  start = batch,
}: {
  conflictFirst?: boolean
  /** A name another client saves, which loading current values brings in. */
  renamedElsewhere?: string
  /** The records read for any revision after the first fails once. */
  failReadAfterSave?: boolean
  /** Holds the records read for any later revision until this promise settles. */
  slowReadAfterSave?: Promise<void>
  /** Records beside the usual ones. */
  extra?: BatchRecordDto[]
  start?: CaptureSnapshotDto
}) {
  const [failing, setFailing] = useState(failReadAfterSave)
  const [current, setCurrent] = useState(start)
  const [refused, setRefused] = useState(conflictFirst)

  async function edit(change: CaptureEditDto['change']) {
    if (refused) {
      return false
    }
    if (change.kind !== 'record') {
      return false
    }
    const { specs } = applyRecordChange(current, change)
    const saved = {
      ...current,
      revision: String(Number(current.revision) + 1),
      parts: current.parts.map((item) =>
        specs.has(item.id)
          ? { ...item, choice: { mode: 'create', spec: specs.get(item.id)! } }
          : item,
      ),
    } as CaptureSnapshotDto
    setCurrent(saved)
    return saved
  }

  return (
    <BatchCommandsProvider value={batchCommands({ edit, observe: vi.fn(async () => null) })}>
      <ReadsBatch batch={current} />
      <button
        onClick={() =>
          setCurrent((value) => ({ ...value, revision: String(Number(value.revision) + 1) }))
        }
      >
        Another tab saves
      </button>
      <RecordsStage
        batch={current}
        client={{
          read: vi.fn(async () => {
            if (slowReadAfterSave && current.revision !== batch.revision) {
              await slowReadAfterSave
            }
            if (failing && current.revision !== batch.revision) {
              setFailing(false)
              throw new Error('records read failed')
            }
            return {
              ...records,
              revision: current.revision,
              records: [...records.records, ...extra],
            }
          }),
        }}
        onDirtyChange={vi.fn()}
        reload={async () => {
          setRefused(false)
          setCurrent((value) => {
            const next = { ...value, revision: String(Number(value.revision) + 1) }
            if (!renamedElsewhere) {
              return next
            }
            const { specs } = applyRecordChange(value, {
              kind: 'record',
              target: { kind: 'part', part_subject_id: partA },
              operation: { op: 'set_name', value: renamedElsewhere, base: 'Carbon film resistor' },
            })
            return {
              ...next,
              parts: value.parts.map((item) =>
                item.id === partA
                  ? { ...item, choice: { mode: 'create', spec: specs.get(partA)! } }
                  : item,
              ),
            } as CaptureSnapshotDto
          })
          return true
        }}
      />
    </BatchCommandsProvider>
  )
}

describe('RecordsStage with saves that move the revision', () => {
  it('keeps other unsaved sections of a Part when one section saves', async () => {
    const user = userEvent.setup()
    render(<LiveStage />)
    await open(user, /^Parts/, 'Carbon film resistor')
    const name = screen.getByLabelText('Name')
    await user.clear(name)
    await user.type(name, 'Carbon resistor')
    const description = screen.getByLabelText('Description')
    await user.clear(description)
    await user.type(description, 'Axial, 1/4 W')
    await user.click(screen.getByRole('button', { name: 'Save name' }))

    await waitFor(() => expect(screen.getByRole('button', { name: 'Save name' })).toBeDisabled())
    expect(screen.getByLabelText('Name')).toHaveValue('Carbon resistor')
    expect(screen.getByLabelText('Description')).toHaveValue('Axial, 1/4 W')
    expect(screen.getByRole('button', { name: 'Save description' })).toBeEnabled()
  })

  it('retries a draft after a conflict by loading current values without losing it', async () => {
    const user = userEvent.setup()
    render(<LiveStage conflictFirst />)
    await open(user, /^Supplier parts/, 'S-47 · Carbon film resistor')
    const sku = screen.getByLabelText('SKU')
    await user.clear(sku)
    await user.type(sku, 'S-48')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await user.click(
      await screen.findByRole('button', { name: 'Load current values, keep this draft' }),
    )
    expect(screen.getByLabelText('SKU')).toHaveValue('S-48')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled())
    expect(screen.getByLabelText('SKU')).toHaveValue('S-48')
  })

  it('shows tags and a description as saved once a normalised save is accepted', async () => {
    const user = userEvent.setup()
    render(<LiveStage />)
    await open(user, /^Parts/, 'Carbon film resistor')
    const tags = screen.getByLabelText('Tags')
    await user.clear(tags)
    await user.type(tags, 'THT,Bin 4, THT')
    await user.click(screen.getByRole('button', { name: 'Save tags' }))
    await waitFor(() => expect(screen.getByLabelText('Tags')).toHaveValue('THT, Bin 4'))
    expect(screen.getByRole('button', { name: 'Save tags' })).toBeDisabled()

    const description = screen.getByLabelText('Description')
    await user.clear(description)
    await user.type(description, '  Axial,   1/4 W  ')
    await user.click(screen.getByRole('button', { name: 'Save description' }))
    await waitFor(() => expect(screen.getByLabelText('Description')).toHaveValue('Axial, 1/4 W'))
    expect(screen.getByRole('button', { name: 'Save description' })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: /^Companies/ }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('brings another client’s change into a clean field when current values load', async () => {
    const user = userEvent.setup()
    render(<LiveStage conflictFirst renamedElsewhere="Resistor, carbon" />)
    await open(user, /^Parts/, 'Carbon film resistor')
    const tags = screen.getByLabelText('Tags')
    await user.clear(tags)
    await user.type(tags, 'THT')
    await user.click(screen.getByRole('button', { name: 'Save tags' }))
    await user.click(
      await screen.findByRole('button', { name: 'Load current values, keep this draft' }),
    )

    await waitFor(() => expect(screen.getByLabelText('Name')).toHaveValue('Resistor, carbon'))
    expect(screen.getByRole('button', { name: 'Save name' })).toBeDisabled()
    expect(screen.getByLabelText('Tags')).toHaveValue('THT')
  })

  it('keeps drafts when the read after a save fails, and reads again on request', async () => {
    const user = userEvent.setup()
    render(<LiveStage failReadAfterSave />)
    await open(user, /^Parts/, 'Carbon film resistor')
    const description = screen.getByLabelText('Description')
    await user.clear(description)
    await user.type(description, 'Axial')
    const name = screen.getByLabelText('Name')
    await user.clear(name)
    await user.type(name, 'Carbon resistor')
    await user.click(screen.getByRole('button', { name: 'Save name' }))

    expect(await screen.findByText(/Records may be out of date/)).toBeInTheDocument()
    expect(screen.getByLabelText('Description')).toHaveValue('Axial')
    await user.click(screen.getByRole('button', { name: 'Load current values' }))
    await waitFor(() =>
      expect(screen.queryByText(/Records may be out of date/)).not.toBeInTheDocument(),
    )
    expect(screen.getByLabelText('Description')).toHaveValue('Axial')
  })

  it('treats a padded SKU or parameter value as saved once the trimmed value is accepted', async () => {
    const user = userEvent.setup()
    render(<LiveStage />)
    await open(user, /^Supplier parts/, 'S-47 · Carbon film resistor')
    const sku = screen.getByLabelText('SKU')
    await user.clear(sku)
    await user.type(sku, ' S-48 ')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.getByLabelText('SKU')).toHaveValue('S-48'))
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()

    await open(user, /^Parts/, 'Carbon film resistor')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    const value = screen.getByLabelText('Composition')
    await user.clear(value)
    await user.type(value, ' Metal film ')
    await user.click(screen.getByRole('button', { name: 'Save Composition' }))
    await waitFor(() => expect(screen.getByLabelText('Composition')).toHaveValue('Metal film'))
    expect(screen.getByRole('button', { name: 'Save Composition' })).toBeDisabled()
  })

  it('does not warn that records are out of date while a save’s new read arrives', async () => {
    const user = userEvent.setup()

    let arrive = () => {}

    const slow = new Promise<void>((resolve) => {
      arrive = resolve
    })
    render(<LiveStage slowReadAfterSave={slow} />)
    await open(user, /^Parts/, 'Carbon film resistor')
    const name = screen.getByLabelText('Name')
    await user.clear(name)
    await user.type(name, 'Carbon resistor')
    await user.click(screen.getByRole('button', { name: 'Save name' }))

    await waitFor(() => expect(picker('Move to category')).toBeDisabled())
    // Its edit compares the newest read itself, so it needn't wait for Records.
    expect(screen.getByLabelText('Name')).toBeEnabled()
    expect(screen.getByLabelText('Composition')).toBeEnabled()
    // This sends what Records shows, which can be old.
    expect(screen.getByRole('button', { name: 'Remove Composition' })).toBeDisabled()
    expect(screen.queryByText(/Records may be out of date/)).not.toBeInTheDocument()
    arrive()
    await waitFor(() => expect(picker('Move to category')).toBeEnabled())
  })

  it('lets another company be picked, but not the proposed one used, while a newer read arrives', async () => {
    const user = userEvent.setup()
    const proposed = entry({
      key: 'company:proposed:manufacturer:vsy',
      type: 'company',
      label: 'VSY',
      state: 'choose',
      part_ids: [partA],
      decision: { code: 'company_proposed_new', detail: 'Use an existing company.' },
      proposed: {
        role: 'manufacturer',
        name: 'VSY',
        reason: 'The reel label reads VSY',
        number: 'R-10',
        likely: { reference: ref(910, 'company'), label: 'Vishay', why: 'Alike' },
      },
    })
    // One is proposed only while the Part has none.
    const start = structuredClone(batch)
    const { choice } = start.parts.find((item) => item.id === partA)!
    if (choice.mode === 'create') {
      choice.spec.manufacturer = null
    }
    render(<LiveStage slowReadAfterSave={new Promise(() => {})} extra={[proposed]} start={start} />)
    await open(user, /^Companies/, 'VSY')
    expect(screen.getByRole('button', { name: 'Use Vishay (#601)' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: 'Another tab saves' }))
    expect(screen.getByRole('button', { name: 'Use Vishay (#601)' })).toBeDisabled()
    expect(picker('Use another manufacturer')).toBeEnabled()
  })

  it('ignores an unknown record type in the route', async () => {
    render(
      <BatchCommandsProvider
        value={batchCommands({ edit: vi.fn(), observe: vi.fn(async () => null) })}
      >
        <RecordsStage
          batch={batch}
          client={{ read: vi.fn(async () => records) }}
          onDirtyChange={vi.fn()}
          initialType="bogus"
        />
      </BatchCommandsProvider>,
    )
    expect(await screen.findByRole('navigation', { name: 'Record types' })).toBeInTheDocument()
  })
})

/** The first lot's stock item, the record that holds a lot's questions. */
const { lot_ids: resistorLots } = records.records.find(
  (item) => item.label === 'Carbon film resistor',
)!
const stockItem = {
  key: `stock_item:${resistorLots[0]}`,
  type: 'stock_item',
  label: 'Resistor bag',
  state: 'choose',
  target: null,
  fields: [{ name: 'quantity', value: null, origin: { kind: 'operator' } }],
  part_ids: [partA],
  lot_ids: [resistorLots[0]],
  decision: null,
} as BatchRecordsDto['records'][number]

describe('CompanyDecision', () => {
  it('offers the likely existing match with its reason and says why it can’t create one', async () => {
    const user = userEvent.setup()
    const useExisting = vi.fn()
    render(
      <CompanyDecision
        role="manufacturer"
        proposed={{ name: 'GCT', reason: 'Packet logo reads GCT.' }}
        likely={{ label: 'Global Connector Technology', reason: 'GCT is its trading name.' }}
        scope="Applies to USB-C socket, used by 1 lot."
        onUseLikely={useExisting}
        note="This deployment can’t create manufacturers: it isn’t set up to add catalogue records to InvenTree. Use an existing company or pick another."
      />,
    )
    const decision = screen.getByRole('region', { name: 'Proposed new manufacturer: GCT' })
    expect(decision).toHaveTextContent('Needs a decision')
    expect(decision).toHaveTextContent('GCT is its trading name.')
    expect(decision).toHaveTextContent('This deployment can’t create manufacturers')
    expect(within(decision).queryByRole('button', { name: /^Create GCT/ })).toBeNull()
    expect(decision).toHaveTextContent('Applies to USB-C socket, used by 1 lot.')
    await user.click(
      within(decision).getByRole('button', { name: 'Use Global Connector Technology' }),
    )
    expect(useExisting).toHaveBeenCalled()
  })

  it('a first visit shows the records’ skeleton, not a loading line, until the read lands', async () => {
    const read = deferred<BatchRecordsDto>()
    render(
      <RecordsStage
        batch={batch}
        client={{ read: vi.fn(() => read.promise) }}
        onDirtyChange={vi.fn()}
      />,
      { commands: { edit: vi.fn(async () => true), observe: vi.fn(async () => null) } },
    )

    expect(screen.queryByText(/Reading records/)).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Loading')
    await act(async () => {
      read.resolve(records)
      await read.promise
    })
    expect(await screen.findByRole('navigation', { name: 'Record types' })).toBeVisible()
  })

  it('a return visit shows the cached records at once, with edits waiting for the read', async () => {
    const user = userEvent.setup()
    const read = deferred<BatchRecordsDto>()
    const cache = createServerQueryClient()
    cache.setQueryData(serverQueryKey(fixtureScope, 'records', batch.id, batch.revision), records)
    render(
      <RecordsStage
        batch={batch}
        client={{ read: vi.fn(() => read.promise) }}
        onDirtyChange={vi.fn()}
      />,
      { cache, commands: { edit: vi.fn(async () => true), observe: vi.fn(async () => null) } },
    )

    await open(user, /^Parts/, 'Carbon film resistor')
    const detail = screen.getByRole('region', { name: 'Carbon film resistor' })
    expect(within(detail).getByLabelText('Name')).toBeDisabled()
    await act(async () => {
      read.resolve(records)
      await read.promise
    })
    await waitFor(() => expect(within(detail).getByLabelText('Name')).toBeEnabled())
  })

  it('Send waits for the records read as well as Processing’s, since it names its session from them', async () => {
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
        ],
      })),
      session: vi.fn(),
      chat,
    } as unknown as ProcessingClient
    const read = deferred<BatchRecordsDto>()
    const cache = createServerQueryClient()
    cache.setQueryData(serverQueryKey(fixtureScope, 'records', batch.id, batch.revision), records)
    render(
      <RecordsStage
        batch={batch}
        client={{ read: vi.fn(() => read.promise) }}
        onDirtyChange={vi.fn()}
      />,
      {
        cache,
        clients: { processing },
        commands: { edit: vi.fn(async () => true), observe: vi.fn(async () => null) },
      },
    )
    await open(user, /^Parts/, 'Carbon film resistor')
    const detail = screen.getByRole('region', { name: 'Carbon film resistor' })
    const category = within(detail).getByRole('row', { name: 'Category as saved' })
    await user.click(await within(category).findByRole('button', { name: 'Ask Research' }))
    const send = within(detail).getByRole('button', { name: 'Send to Research' })
    await waitFor(() => expect(processing.read).toHaveBeenCalled())
    expect(send).toHaveAttribute('aria-disabled', 'true')
    await user.click(send)
    expect(chat).not.toHaveBeenCalled()

    await act(async () => {
      read.resolve(records)
      await read.promise
    })
    await waitFor(() => expect(send).not.toHaveAttribute('aria-disabled'))
    await user.click(send)
    await waitFor(() => expect(chat).toHaveBeenCalledOnce())
  })

  it('reads a record’s field questions on their own, without Processing’s snapshot', async () => {
    const user = userEvent.setup()
    const lotId = stockItem.lot_ids[0]
    const processing = {
      read: vi.fn(),
      fieldQuestions: vi.fn(async () => ({
        questions: [
          {
            lot_id: lotId,
            field: 'quantity',
            prompt: 'How many resistors are in the bag?',
            step: {
              id: 'quantity',
              prompt: 'How many?',
              assumption: 'Held until answered.',
              answer: { kind: 'number' },
            },
            basis: 'b'.repeat(64),
          },
        ],
      })),
      session: vi.fn(),
    } as unknown as ProcessingClient
    const asked = {
      ...records,
      records: [
        ...records.records,
        { ...stockItem, asked: [{ field: 'quantity', line: 'holds_approval' }] },
      ],
    } as BatchRecordsDto
    render(
      <RecordsStage
        batch={batch}
        client={{ read: vi.fn(async () => asked) }}
        onDirtyChange={vi.fn()}
      />,
      {
        clients: { processing },
        commands: { edit: vi.fn(async () => true), observe: vi.fn(async () => null) },
      },
    )
    await open(user, /^Stock items/, stockItem.label)
    const detail = screen.getByRole('region', { name: stockItem.label })
    const lines = within(detail).getByRole('table')
    expect(await within(lines).findByText('How many resistors are in the bag?')).toBeTruthy()
    await user.click(within(lines).getByRole('button', { name: /^Answer Quantity/ }))
    expect(within(lines).getByRole('button', { name: 'Save answer' })).toBeTruthy()
    expect(processing.read).not.toHaveBeenCalled()
    // A typed answer is an unsaved change of this record, so another can't open over it.
    await user.type(within(lines).getByRole('textbox', { name: 'Your answer' }), '45')
    await user.click(screen.getByRole('button', { name: /^Companies/ }))
    expect(screen.getByRole('alert')).toHaveTextContent('Save or discard this record’s changes')
    expect(within(lines).getByRole('textbox', { name: 'Your answer' })).toHaveValue('45')
  })

  it('sends an identity answer as the record edit with the question’s basis', async () => {
    const user = userEvent.setup()
    const lotId = stockItem.lot_ids[0]
    const basis = 'd'.repeat(64)

    const question = (field: 'mpn' | 'manufacturer', label: string) => ({
      lot_id: lotId,
      field,
      prompt: `Which ${field}?`,
      step: {
        id: field,
        prompt: 'Which?',
        assumption: 'Held until answered.',
        answer: {
          kind: 'choice',
          options: [
            { id: '0', label: `Keep ${label}` },
            { id: '1', label: `${label}-ALT` },
          ],
          other: true,
        },
      },
      identity: { options: [{ value: label }, { value: `${label}-ALT` }] },
      basis,
    })

    const processing = {
      read: vi.fn(),
      fieldQuestions: vi.fn(async () => ({
        questions: [question('mpn', 'CF-47B'), question('manufacturer', 'Vishay')],
      })),
      session: vi.fn(),
    } as unknown as ProcessingClient
    const asked = {
      ...records,
      records: [
        ...records.records,
        { ...stockItem, asked: [{ field: 'mpn', line: 'holds_stages' }] },
      ],
    } as BatchRecordsDto
    const edit = vi.fn(async () => true)
    render(
      <RecordsStage
        batch={batch}
        client={{ read: vi.fn(async () => asked) }}
        onDirtyChange={vi.fn()}
      />,
      { clients: { processing }, commands: { edit, observe: vi.fn(async () => null) } },
    )
    await open(user, /^Stock items/, stockItem.label)
    await user.click(await screen.findByRole('button', { name: /^Answer MPN/ }))
    const answer = screen.getByRole('group', { name: 'Answer: identity' })
    await user.click(within(answer).getByRole('button', { name: 'Keep CF-47B' }))
    await user.click(within(answer).getByRole('button', { name: 'Keep Vishay' }))
    await user.click(within(answer).getByRole('button', { name: 'Confirm identity' }))
    await waitFor(() =>
      expect(edit).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'record',
          target: { kind: 'manufacturer_part', part_subject_id: partA },
          operation: expect.objectContaining({ op: 'set_mpn', mpn: 'CF-47B' }),
        }),
        undefined,
        { field_basis: { lot_id: lotId, basis, manufacturer_name: 'Vishay' } },
        expect.any(Function),
        expect.any(String),
      ),
    )
  })

  it('sends no Ask from records read at another revision', async () => {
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
        ],
      })),
      session: vi.fn(),
      chat,
    } as unknown as ProcessingClient
    const newer = { ...records, revision: String(Number(batch.revision) + 1) }
    render(
      <RecordsStage
        batch={batch}
        client={{ read: vi.fn(async () => newer) }}
        onDirtyChange={vi.fn()}
      />,
      {
        clients: { processing },
        commands: { edit: vi.fn(async () => true), observe: vi.fn(async () => null) },
      },
    )
    await open(user, /^Parts/, 'Carbon film resistor')
    const detail = screen.getByRole('region', { name: 'Carbon film resistor' })
    const category = within(detail).getByRole('row', { name: 'Category as saved' })
    await user.click(await within(category).findByRole('button', { name: 'Ask Research' }))
    const send = within(detail).getByRole('button', { name: 'Send to Research' })
    await waitFor(() => expect(processing.read).toHaveBeenCalled())
    await user.click(send)
    expect(send).toHaveAttribute('aria-disabled', 'true')
    expect(chat).not.toHaveBeenCalled()
  })

  it('requests targeted existing values only for the selected late record and visible location paths', async () => {
    const user = userEvent.setup()
    const sixtyCompanies: BatchRecordDto[] = Array.from({ length: 60 }, (_, index) => ({
      key: `company:supplier:${index + 1}`,
      type: 'company',
      label: `Supplier ${index + 1}`,
      state: 'exists',
      target: null,
      fields: [{ name: 'name', value: `Supplier ${index + 1}`, origin: { kind: 'operator' } }],
      part_ids: [],
      lot_ids: [],
      decision: null,
      mapped: { model: 'company', pk: String(index + 1) },
    }))
    const batchRecords: BatchRecordsDto = {
      batch_id: batch.id,
      revision: batch.revision,
      counts: [
        { type: 'company', new: 0, existing: 60, decide: 0 },
        { type: 'part', new: 0, existing: 0, decide: 0 },
      ],
      records: sixtyCompanies,
    }
    const existingLookup = vi.fn(async (_batchId, body: { revision: string; keys: string[] }) => ({
      target_context_id: context,
      truncated: false,
      records: body.keys.map((key) => ({
        key,
        status: 'found' as const,
        fields: [
          { name: 'name', value: 'Sixtieth Supplier Live' },
          { name: 'description', value: 'Live description' },
        ],
      })),
    }))
    render(
      <RecordsStage
        batch={batch}
        client={{ read: vi.fn(async () => batchRecords), existingLookup }}
        onDirtyChange={vi.fn()}
      />,
      {
        commands: { edit: vi.fn(async () => true), observe: vi.fn(async () => null) },
      },
    )

    expect(await screen.findByRole('button', { name: 'Supplier 60' })).toBeVisible()
    // Empty demand on cold open makes zero targeted lookups.
    expect(existingLookup).toHaveBeenCalledTimes(0)

    // Opening the 60th mapped company requests only that key.
    await user.click(screen.getByRole('button', { name: 'Supplier 60' }))
    expect(await screen.findByText('Sixtieth Supplier Live')).toBeVisible()
    expect(existingLookup).toHaveBeenCalledTimes(1)
    expect(existingLookup).toHaveBeenCalledWith(batch.id, {
      revision: batch.revision,
      keys: ['company:supplier:60'],
    })

    // Switching to a filter that hides the selected company still keeps its detail demand.
    await user.click(screen.getByRole('button', { name: /^New,/ }))
    expect(screen.getByText('Sixtieth Supplier Live')).toBeVisible()
    expect(existingLookup).toHaveBeenCalledTimes(1)
  })

  it('after the page needs an update, keeps values read, marked last checked, and reads no more', async () => {
    const user = userEvent.setup()
    const companies: BatchRecordDto[] = ['1', '2'].map((pk) => ({
      key: `company:supplier:${pk}`,
      type: 'company',
      label: `Supplier ${pk}`,
      state: 'exists',
      target: null,
      fields: [{ name: 'name', value: `Supplier ${pk}`, origin: { kind: 'operator' } }],
      part_ids: [],
      lot_ids: [],
      decision: null,
      mapped: { model: 'company', pk },
    }))
    const existingLookup = vi.fn(async (_batchId, body: { revision: string; keys: string[] }) => ({
      target_context_id: context,
      truncated: false,
      records: body.keys.map((key) => ({
        key,
        status: 'found' as const,
        fields: [{ name: 'name', value: `${key} live` }],
      })),
    }))
    const gate = createWriteGate()
    render(
      <WriteGateContext.Provider value={gate}>
        <RecordsStage
          batch={batch}
          client={{
            read: vi.fn(async () => ({
              batch_id: batch.id,
              revision: batch.revision,
              counts: [{ type: 'company' as const, new: 0, existing: 2, decide: 0 }],
              records: companies,
            })),
            existingLookup,
          }}
          onDirtyChange={vi.fn()}
        />
      </WriteGateContext.Provider>,
      { commands: { edit: vi.fn(async () => true), observe: vi.fn(async () => null) } },
    )

    await user.click(await screen.findByRole('button', { name: 'Supplier 1' }))
    expect(await screen.findByText('company:supplier:1 live')).toBeVisible()
    act(() => gate.latch('update_required'))
    expect(screen.getByText('company:supplier:1 live')).toBeVisible()
    expect(
      screen.getByText(/^Last checked at .+ Reload the page to read InvenTree again\.$/),
    ).toBeVisible()

    await user.click(screen.getByRole('button', { name: 'Supplier 2' }))
    expect(
      await screen.findByText(
        /InvenTree can’t be read until this page is reloaded, so this record’s/,
      ),
    ).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Read InvenTree again' })).toBeNull()
    expect(existingLookup).toHaveBeenCalledOnce()
  })

  it('after the page needs an update, labels a record read as not found with its last check', async () => {
    const user = userEvent.setup()
    const company: BatchRecordDto = {
      key: 'company:supplier:1',
      type: 'company',
      label: 'Supplier 1',
      state: 'exists',
      target: null,
      fields: [{ name: 'name', value: 'Supplier 1', origin: { kind: 'operator' } }],
      part_ids: [],
      lot_ids: [],
      decision: null,
      mapped: { model: 'company', pk: '1' },
    }
    const existingLookup = vi.fn(async (_batchId, body: { revision: string; keys: string[] }) => ({
      target_context_id: context,
      truncated: false,
      records: body.keys.map((key) => ({ key, status: 'not_found' as const })),
    }))
    const gate = createWriteGate()
    render(
      <WriteGateContext.Provider value={gate}>
        <RecordsStage
          batch={batch}
          client={{
            read: vi.fn(async () => ({
              batch_id: batch.id,
              revision: batch.revision,
              counts: [{ type: 'company' as const, new: 0, existing: 1, decide: 0 }],
              records: [company],
            })),
            existingLookup,
          }}
          onDirtyChange={vi.fn()}
        />
      </WriteGateContext.Provider>,
      { commands: { edit: vi.fn(async () => true), observe: vi.fn(async () => null) } },
    )

    await user.click(await screen.findByRole('button', { name: 'Supplier 1' }))
    expect(await screen.findByText('This record was not found in InvenTree.')).toBeVisible()
    act(() => gate.latch('update_required'))
    expect(screen.queryByText('This record was not found in InvenTree.')).toBeNull()
    expect(
      screen.getByText('This record was not in InvenTree when it was last checked.'),
    ).toBeVisible()
    expect(
      screen.getByText(/^Last checked at .+ Reload the page to read InvenTree again\.$/),
    ).toBeVisible()
  })

  it('after the page needs an update, labels a record InvenTree couldn’t give with its last check', async () => {
    const user = userEvent.setup()
    const company: BatchRecordDto = {
      key: 'company:supplier:1',
      type: 'company',
      label: 'Supplier 1',
      state: 'exists',
      target: null,
      fields: [{ name: 'name', value: 'Supplier 1', origin: { kind: 'operator' } }],
      part_ids: [],
      lot_ids: [],
      decision: null,
      mapped: { model: 'company', pk: '1' },
    }
    const existingLookup = vi.fn(async (_batchId, body: { revision: string; keys: string[] }) => ({
      target_context_id: context,
      truncated: false,
      records: body.keys.map((key) => ({ key, status: 'unavailable' as const })),
    }))
    const gate = createWriteGate()
    render(
      <WriteGateContext.Provider value={gate}>
        <RecordsStage
          batch={batch}
          client={{
            read: vi.fn(async () => ({
              batch_id: batch.id,
              revision: batch.revision,
              counts: [{ type: 'company' as const, new: 0, existing: 1, decide: 0 }],
              records: [company],
            })),
            existingLookup,
          }}
          onDirtyChange={vi.fn()}
        />
      </WriteGateContext.Provider>,
      { commands: { edit: vi.fn(async () => true), observe: vi.fn(async () => null) } },
    )

    await user.click(await screen.findByRole('button', { name: 'Supplier 1' }))
    expect(
      await screen.findByText(/InvenTree could not be read, so this record’s current values/),
    ).toBeVisible()
    act(() => gate.latch('update_required'))
    expect(
      screen.getByText(/InvenTree could not be read, so this record’s current values/),
    ).toBeVisible()
    expect(
      screen.getByText(/^Last checked at .+ Reload the page to read InvenTree again\.$/),
    ).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Read InvenTree again' })).toBeNull()
  })

  it('gates Ask Processing reads on eligible details and skips them on ordinary lists and archived batches', async () => {
    const user = userEvent.setup()
    const processingRead = vi.fn(async () => ({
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
    }))
    const processing = {
      read: processingRead,
      session: vi.fn(),
      chat: vi.fn(async () => ({ id: 'inbox' })),
    } as unknown as ProcessingClient

    const view = render(
      <RecordsStage
        batch={batch}
        client={{ read: vi.fn(async () => records) }}
        onDirtyChange={vi.fn()}
      />,
      {
        clients: { processing },
        commands: { edit: vi.fn(async () => true), observe: vi.fn(async () => null) },
      },
    )

    // Cold ordinary list makes zero Processing reads for Ask.
    await user.click(await screen.findByRole('button', { name: /^Parts/ }))
    expect(await screen.findByRole('button', { name: 'Carbon film resistor' })).toBeVisible()
    expect(processingRead).toHaveBeenCalledTimes(0)

    // Opening a detail with an agent-attributed field triggers Processing read and shows Ask.
    await user.click(screen.getByRole('button', { name: 'Carbon film resistor' }))
    await waitFor(() => expect(processingRead).toHaveBeenCalledTimes(1))
    expect((await screen.findAllByRole('button', { name: 'Ask Research' })).length).toBeGreaterThan(
      0,
    )

    // Archived batch makes zero Processing reads even when opening the same detail.
    view.unmount()
    processingRead.mockClear()
    render(
      <RecordsStage
        batch={{ ...batch, archived: true }}
        client={{ read: vi.fn(async () => records) }}
        onDirtyChange={vi.fn()}
      />,
      {
        clients: { processing },
        commands: { edit: vi.fn(async () => true), observe: vi.fn(async () => null) },
      },
    )
    await user.click(await screen.findByRole('button', { name: /^Parts/ }))
    await user.click(await screen.findByRole('button', { name: 'Carbon film resistor' }))
    expect(processingRead).toHaveBeenCalledTimes(0)
    expect(screen.queryByRole('button', { name: 'Ask Research' })).not.toBeInTheDocument()
  })
})

describe('an existing Part’s changes', () => {
  const read = async () => ({
    ...records,
    revision: partBatch.revision,
    records: [partRecord([tolerance()])],
  })

  function stage(existingPart: () => Promise<ExistingPartHoldingsDto>, displayOnly: boolean) {
    return (
      <RecordsStage
        batch={partBatch}
        client={{ read, existingPart }}
        onDirtyChange={vi.fn()}
        initialType="part"
        initialRecord={partA}
        displayOnly={displayOnly}
      />
    )
  }

  it('are compared with what InvenTree holds, read as the record opens', async () => {
    const existingPart = vi.fn(async () => holdings())
    render(stage(existingPart, false))
    expect(await screen.findByText('InvenTree has 5%.')).toBeVisible()
    expect(screen.getByLabelText('New value for Tolerance')).toBeEnabled()
    expect(existingPart).toHaveBeenCalledExactlyOnceWith(partBatch.id, '144')
  })

  it('ask InvenTree nothing while the page only shows what it last read', async () => {
    const existingPart = vi.fn(async () => holdings())
    render(stage(existingPart, true))
    expect(await screen.findByLabelText('New value for Tolerance')).toBeDisabled()
    expect(existingPart).not.toHaveBeenCalled()
  })

  it('keeps an unsaved one, and the guard, when a read has the record no more', async () => {
    let now = [partRecord([tolerance()])]
    const dirty = vi.fn()
    // The server refuses one the batch maps no more, as `existing_part_not_used`.
    const existingPart = vi.fn(async () => holdings())

    const page = (revision: string) => (
      <RecordsStage
        batch={{ ...partBatch, revision }}
        client={{ read: async () => ({ ...records, revision, records: now }), existingPart }}
        onDirtyChange={dirty}
        initialType="part"
        initialRecord={partA}
      />
    )

    const view = render(page('9'))
    await userEvent.type(await screen.findByLabelText('New value for Tolerance'), '2%')
    now = []
    view.rerender(page('10'))
    const gone = await screen.findByText(/isn’t one of this batch’s records any more/)
    expect(gone).toHaveTextContent(/shown as it was last read.*Copy any unsaved change you still/)
    expect(screen.queryByRole('button', { name: 'Read InvenTree again' })).toBeNull()
    expect(existingPart).toHaveBeenCalledOnce()
    expect(screen.getByLabelText('New value for Tolerance')).toHaveValue('2%')
    expect(screen.getByRole('button', { name: 'Confirm Tolerance' })).toBeDisabled()
    expect(dirty).toHaveBeenLastCalledWith(true)
    await userEvent.click(screen.getByRole('button', { name: 'Discard changes' }))
    expect(screen.queryByLabelText('New value for Tolerance')).toBeNull()
    expect(screen.getByText(/^Choose a record/)).toBeVisible()
    expect(dirty).toHaveBeenLastCalledWith(false)
    expect(screen.getByRole('region', { name: 'Parts' })).toHaveFocus()
  })

  it('keeps what a lot was bought as, unsaved, when the lot is retired and its record goes', async () => {
    const dirty = vi.fn()
    const option = { pack_size: '1', placeholder: false, from_other_lot: false }
    // The server refuses a retired lot (`askedForLot`, review/purchase-order/lot-bought-as.service.ts).
    const boughtAs = vi.fn(async () => ({
      state: 'read' as const,
      supplier_name: 'DigiKey',
      basis: { part: { pk: '144' }, supplier: { pk: DIGIKEY.pk }, numbers: ['X-1'] },
      options: [
        { ...option, choice: { pk: '1' }, number: 'M-CT' },
        { ...option, choice: { pk: '2' }, number: 'M-ND' },
      ],
      outcome: 'unclear' as const,
      found: null,
      chosen: null,
    }))
    const settings_intent = {
      value: {
        ...effectiveSettingsIntent(partBatch),
        supplier: {
          absent: false,
          selection: { mode: 'existing' as const, reference: DIGIKEY },
        },
        purchase_order: {
          enabled: true,
          draft_id: context,
          receiving: 'link' as const,
          missing_sku: 'ask' as const,
        },
      },
      default_location_draft: null,
      version: '2',
      actor_id: partBatch.actor_id,
      created_at: '2026-12-20T10:00:00.000Z',
    }

    const page = (revision: string, retired: boolean) => {
      const capture = {
        ...partBatch,
        settings_intent,
        revision,
        lots: retired ? splitLot(partBatch.lots, LOT_1) : partBatch.lots,
      }

      const read = async () => ({
        ...records,
        ...projectRecords({
          capture,
          processing: undefined,
          lotGroups: null,
          settings: DEFAULT_DECISION_SETTINGS,
        }),
      })

      return (
        <RecordsStage
          batch={capture}
          client={{ read, boughtAs }}
          onDirtyChange={dirty}
          initialType="stock_item"
          initialRecord={LOT_1}
        />
      )
    }

    const view = render(page('9', false))
    await screen.findByRole('combobox', { name: 'This lot was bought as' })
    await pickOption(userEvent.setup(), 'This lot was bought as', /M-ND/)
    view.rerender(page('10', true))
    await screen.findByText(/isn’t one of this batch’s records any more/)
    expect(screen.getByText(/M-ND/)).toBeVisible()
    expect(dirty).toHaveBeenLastCalledWith(true)
    expect(boughtAs).toHaveBeenCalledOnce()
  })

  it.each([
    ['a field', () => screen.findByLabelText('New Part name')],
    ['the way back', () => screen.findByRole('link', { name: 'Records' })],
  ])('gives the list the focus %s had when a read has its record no more', async (_what, held) => {
    const capture = (excluded: boolean) => ({
      ...readBatch,
      revision: excluded ? '10' : '9',
      // A Part only excluded lots use isn't listed (contracts/src/records-projection.ts).
      lots: readBatch.lots.map((lot) =>
        excluded && lot.part_subject_id === partC
          ? { ...lot, excluded: { reason: 'Counted twice', at: '2026-12-20T10:00:00.000Z' } }
          : lot,
      ),
    })

    const page = (now: CaptureSnapshotDto) => (
      <RecordsStage
        batch={now}
        client={{
          read: async () => ({
            ...records,
            ...projectRecords({
              capture: now,
              processing: undefined,
              lotGroups: null,
              settings: DEFAULT_DECISION_SETTINGS,
            }),
          }),
        }}
        onDirtyChange={vi.fn()}
        initialType="part"
        initialRecord={partC}
      />
    )

    const view = render(page(capture(false)))
    const focused = await held()
    act(() => focused.focus())
    view.rerender(page(capture(true)))
    expect(await screen.findByText(/^Choose a record/)).toBeVisible()
    expect(screen.getByRole('region', { name: 'Parts' })).toHaveFocus()
  })

  it('says no unsaved change stays when the record is gone and values are still to load', async () => {
    let now = { ...records, revision: '9', records: [partRecord([tolerance()])] }

    const page = (revision: string) => (
      <RecordsStage
        batch={{ ...partBatch, revision }}
        client={{ read: async () => now, existingPart: async () => holdings() }}
        onDirtyChange={vi.fn()}
        initialType="part"
        initialRecord={partA}
      />
    )

    const view = render(page('9'))
    await userEvent.type(await screen.findByLabelText('New value for Tolerance'), '2%')
    now = { ...records, revision: '11', records: [] }
    view.rerender(page('10'))
    await screen.findByText(/isn’t one of this batch’s records any more/)
    expect(screen.getByText(/^Records may be out of date/)).not.toHaveTextContent(/stay/)
  })

  it('applies nothing of a record that is gone, and gives the list the focus once it closes', async () => {
    let now = [
      partRecord([confirmedTolerance(), makerPart()], {
        fills: [
          {
            kind: 'parameter',
            label: 'Voltage rating',
            lot_id: LOT_1,
            part_pk: PART.pk,
            template_pk: '214',
            state: 'ready',
            detail: 'One approval fills in Voltage rating on RES-0144.',
            confirmed: { value: '16V', source: { kind: 'operator' } },
          },
        ],
        match_target: {
          decision: 'fill_gaps',
          part_pk: PART.pk,
          name: PART.name,
          lot_ids: [LOT_1],
        },
      }),
    ]

    const page = (revision: string) => (
      <RecordsStage
        batch={{ ...partBatch, revision }}
        client={{
          read: async () => ({ ...records, revision, records: now }),
          existingPart: async () => holdings(),
        }}
        onDirtyChange={vi.fn()}
        initialType="part"
        initialRecord={partA}
      />
    )

    const view = render(page('9'))
    await screen.findByText('InvenTree has 5%.')
    await userEvent.type(screen.getByLabelText('MPN'), 'RC0603')
    expect(screen.getAllByText(/One approval/)).not.toHaveLength(0)
    now = []
    view.rerender(page('10'))
    await screen.findByText(/isn’t one of this batch’s records any more/)
    expect(screen.queryByText(/One approval/)).toBeNull()
    expect(screen.queryByLabelText('New value for Tolerance')).toBeNull()
    expect(screen.getByLabelText('MPN')).toHaveValue('RC0603')
    await userEvent.click(screen.getByRole('button', { name: 'Discard manufacturer part' }))
    await waitFor(() => expect(screen.getByRole('region', { name: 'Parts' })).toHaveFocus())
  })

  it('shows no empty section for a record that is gone when its unsaved change is elsewhere', async () => {
    const fill = {
      kind: 'parameter',
      label: 'Voltage rating',
      lot_id: LOT_1,
      part_pk: PART.pk,
      template_pk: '214',
      state: 'needs_confirmation',
      detail: 'Enter the value to fill, or leave it empty.',
    } as const
    let now = [
      partRecord([confirmedTolerance()], {
        fills: [fill],
        match_target: {
          decision: 'fill_gaps',
          part_pk: PART.pk,
          name: PART.name,
          lot_ids: [LOT_1],
        },
      }),
    ]

    const page = (revision: string) => (
      <RecordsStage
        batch={{ ...partBatch, revision }}
        client={{
          read: async () => ({ ...records, revision, records: now }),
          existingPart: async () => holdings(),
        }}
        onDirtyChange={vi.fn()}
        initialType="part"
        initialRecord={partA}
      />
    )

    const view = render(page('9'))
    await screen.findByText('InvenTree has 5%.')
    await userEvent.type(screen.getByLabelText('Voltage rating to fill'), '16V')
    now = []
    view.rerender(page('10'))
    await screen.findByText(/isn’t one of this batch’s records any more/)
    expect(screen.getByLabelText('Voltage rating to fill')).toHaveValue('16V')
    expect(screen.queryByRole('region', { name: 'Changes to RES-0144' })).toBeNull()
  })

  it('focuses the record’s title once its changes are discarded to open another', async () => {
    render(stage(async () => holdings(), false))
    await userEvent.type(await screen.findByLabelText('New value for Tolerance'), '2%')
    await userEvent.click(screen.getByRole('button', { name: /^RES-0144/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Discard changes' }))
    expect(screen.getByRole('heading', { name: 'RES-0144', level: 2 })).toHaveFocus()
  })
})
