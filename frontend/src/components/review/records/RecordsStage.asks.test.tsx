import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { render } from '#/test/render'
import { RecordsStage } from './RecordsStage'
import type { ProcessingClient } from '#/processing/types'
import { ApiClientsProvider, BatchCommandsProvider } from '#/context'
import { clearPending, holdRequest } from '#/processing/pending-messages'
import { batchCommands } from '#/test/batch-commands'
import { batch, entry, id, open, partA, records, research } from '#/test/records-stage'

describe('RecordsStage, asking about a record', () => {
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
})
