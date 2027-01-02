import { useState } from 'react'
import { act, fireEvent, renderHook, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { pickOption, picker, pickerText } from '#/test/picker'
import type { CaptureObservationDto, CaptureSnapshotDto } from '@invimport/contracts'
import { batchRecords } from '@invimport/contracts/testing'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { deferred } from '#/test/deferred'
import { supplier } from '#/test/inventree-picks'
import { recordCatalogue } from '#/components/capture/fixtures/record-catalogue'
import { QueryClient } from '@tanstack/react-query'
import { serverQueryKey } from '#/queries/scope'
import { fixtureScope, render } from '#/test/render'
import { RecordsStage } from './RecordsStage'
import { BatchCommandsProvider } from '#/context'
import { forgetSent, keepSent, sentKey, useSentAnswer } from '#/records/sent-answers'
import { batchCommands } from '#/test/batch-commands'
import { batch, chooses, entry, open, partA, partB, readBatch, records } from '#/test/records-stage'
import { stage, stageWith } from '#/test/records-page'

describe('RecordsStage with unsaved work', () => {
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
