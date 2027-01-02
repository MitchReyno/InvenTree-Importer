// The Records page over the shared batch, for its component tests.

import type { BatchRecordsDto } from '@invimport/contracts'
import { vi } from 'vitest'
import { render } from './render'
import { RecordsStage } from '#/components/review/records/RecordsStage'
import { BatchCommandsProvider } from '#/context'
import { batchCommands } from './batch-commands'
import { batch, records } from './records-stage'

export function stage(edit = vi.fn(async () => true)) {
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
