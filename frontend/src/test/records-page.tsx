// The Records page over the shared batch, for its component tests.

import {
  applyRecordChange,
  type BatchRecordsDto,
  type CaptureEditDto,
  type CaptureSnapshotDto,
} from '@invimport/contracts'
import { useState } from 'react'
import { vi } from 'vitest'
import { render } from './render'
import { RecordsStage } from '#/components/review/records/RecordsStage'
import { BatchCommandsProvider } from '#/context'
import { batchCommands } from './batch-commands'
import { ReadsBatch } from './live-batch'
import { batch, chooses, readBatch, records } from './records-stage'

/** The batch once a record's edit of one Part is saved (`applyRecordEdit`, capture/capture.service.ts). */
export function recordSaved(read: CaptureSnapshotDto, change: CaptureEditDto['change']) {
  if (change.kind !== 'record') {
    return read
  }
  return [...applyRecordChange(read, change).specs].reduce(
    (saved, [partId, spec]) => chooses(saved, partId, { mode: 'create', spec }),
    read,
  )
}

/** The page, whose saves change its batch. `answer` stands in for the server's. */
export function stage(answer?: () => Promise<CaptureSnapshotDto | boolean>) {
  const onDirtyChange = vi.fn()
  const edit =
    vi.fn<
      (
        change: CaptureEditDto['change'],
        ...rest: unknown[]
      ) => Promise<CaptureSnapshotDto | boolean>
    >()

  function Page() {
    const [current, setCurrent] = useState(readBatch)
    edit.mockImplementation(async (change) => {
      if (answer) {
        return answer()
      }
      const saved = recordSaved(current, change)
      setCurrent(saved)
      return saved
    })
    return (
      <BatchCommandsProvider value={batchCommands({ edit, observe: vi.fn(async () => null) })}>
        <ReadsBatch batch={current} />
        <RecordsStage
          batch={current}
          client={{ read: vi.fn(async () => ({ ...records, revision: current.revision })) }}
          onDirtyChange={onDirtyChange}
        />
      </BatchCommandsProvider>
    )
  }

  render(<Page />)

  /** What the last save sent. */
  const lastChange = () => edit.mock.lastCall?.[0]

  return { edit, lastChange, onDirtyChange }
}

export function stageWith(read: BatchRecordsDto) {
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
