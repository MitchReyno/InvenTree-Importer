import { OPERATOR_LOT, EMPTY_CAPTURE } from '@invimport/contracts/testing'
import { screen } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import type { CaptureSnapshotDto, ProcessingSnapshotDto } from '@invimport/contracts'
import { render } from '#/test/render'
import { LotEvidence } from './LotEvidence'
import { batchCommands } from '#/test/batch-commands'
import { BatchCommandsProvider } from '#/context'

const lot = {
  ...OPERATOR_LOT,
  id: '30000000-0000-4000-8000-000000000003',
  label: 'Opened reel',
  revision: '1',
  contribution_key: '40000000-0000-4000-8000-000000000004',
  part_subject_id: null,
  quantity: { mode: 'inherit' as const },
  location: { mode: 'inherit' as const },
}
const batch = {
  ...EMPTY_CAPTURE,
  id: '10000000-0000-4000-8000-000000000001',
  revision: '7',
  lots: [lot],
  parts: [],
  notes: [],
  observations: [],
  defaults: { quantity: { mode: 'unset' }, location: { mode: 'unset' } },
} as unknown as CaptureSnapshotDto
const source = {
  kind: 'note',
  note_id: '80000000-0000-4000-8000-000000000008',
  text_sha256: 'a'.repeat(64),
}
const processing = {
  capture_revision: '6',
  jobs: [
    {
      id: '50000000-0000-4000-8000-000000000005',
      subject_id: lot.id,
      stage: 'research',
      state: 'ready',
      attempt_number: '1',
      proposals: [
        {
          id: '60000000-0000-4000-8000-000000000006',
          message_id: '70000000-0000-4000-8000-000000000007',
          value: {
            schema_version: 'research/1',
            subject_id: lot.id,
            summary: 'Session estimate',
            sources: [source],
            relies_on: { fields: ['identity'], sources: [source] },
          },
        },
      ],
      questions: [],
    },
  ],
} as unknown as ProcessingSnapshotDto

function show(snapshot: ProcessingSnapshotDto) {
  return render(
    <BatchCommandsProvider value={batchCommands({ edit: vi.fn() })}>
      <LotEvidence
        batch={batch}
        lot={lot}
        part={undefined}
        processing={snapshot}
        editDisabled={false}
      />
    </BatchCommandsProvider>,
  )
}

test('a session proposal is listed as a candidate, with no control that takes its estimate', () => {
  show(processing)

  const candidates = screen.getByRole('region', { name: 'Processing candidates' })
  expect(candidates).toHaveTextContent('Session estimate')
  expect(candidates).toHaveTextContent('research · attempt 1')
  expect(screen.queryByRole('button', { name: /Use estimated quantity/ })).not.toBeInTheDocument()
})

test('no candidates section shows for a lot with no proposal', () => {
  show({ ...processing, jobs: [] })

  expect(screen.queryByRole('region', { name: 'Processing candidates' })).not.toBeInTheDocument()
})

test('a stale candidate is marked stale beside a current one', () => {
  const job = processing.jobs[0]
  const current = job.proposals[0]
  const stale = {
    ...current,
    id: '60000000-0000-4000-8000-000000000008',
    value: { ...current.value, summary: 'Stale estimate' },
    currentness: { state: 'stale', reason: 'source_superseded' },
  }
  const both = {
    ...processing,
    jobs: [{ ...job, proposals: [{ ...current, currentness: { state: 'current' } }, stale] }],
  } as unknown as ProcessingSnapshotDto

  show(both)

  expect(screen.getAllByText('Stale')).toHaveLength(1)
  expect(screen.getByText('Stale estimate')).toBeVisible()
  expect(screen.getByText('Session estimate')).toBeVisible()
})
