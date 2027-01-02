import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createServerQueryClient } from '#/queries/client'
import { serverQueryKey } from '#/queries/scope'
import { fixtureScope } from '#/test/render'
import { expect, test, vi } from 'vitest'
import {
  type ManualWorkspaceDto,
  type ProcessingAnswerReceiptDto,
  type ProcessingQuestionV2Dto,
  type ProcessingSnapshotDto,
} from '@invimport/contracts'
import type { ProcessingClient } from '#/processing/types'
import { render } from '#/test/render'
import { ManualWorkspace } from './ManualWorkspace'
import { ApiClientsProvider, BatchCommandsProvider } from '#/context'
import { batchCommands } from '#/test/batch-commands'
import { deferred } from '#/test/deferred'
import { pushLine } from '#/test/pushed-line'
import { cancelVerified, freshReads } from '#/queries/fresh-reads'
import {
  a,
  b,
  batch,
  batchId,
  context,
  d,
  installOperatorReviewTest,
  manualClient,
  operatorClient,
  operatorReview,
  partId,
  renderReview,
  stream,
  workspace,
} from '#/test/operator-review'

installOperatorReviewTest()

test('the lot detail ends in its action footer and holds the lot edits', async () => {
  renderReview()
  const details = await screen.findByRole('region', { name: 'Decision' })
  const footer = within(details).getByRole('region', { name: 'Lot actions' })

  expect(within(footer).getByRole('button', { name: 'Mark reviewed' })).toHaveAttribute(
    'aria-keyshortcuts',
    'R',
  )
  expect(within(footer).getByRole('button', { name: 'Exclude…' })).toBeEnabled()
  expect(screen.getAllByRole('button', { name: 'Edit lot details' })).toEqual([
    within(details).getByRole('button', { name: 'Edit lot details' }),
  ])
  expect(screen.queryByLabelText('Human capture context')).toBeNull()
})

test('lot details show the new Part maker, MPN, package and date code', async () => {
  const ref = (id: string, model: string) => ({
    observation_id: id,
    target_context_id: context,
    model,
    pk: 1,
  })

  renderReview({
    batch: {
      ...batch,
      observations: [
        ...batch.observations,
        { ...batch.observations[0], id: 'yageo', label: 'Yageo' },
        { ...batch.observations[0], id: 'pkg', label: 'Package' },
      ],
      parts: [
        {
          ...batch.parts[0],
          choice: {
            mode: 'create',
            spec: {
              name: '10k resistor',
              category: ref('cat', 'category'),
              parameters: [
                {
                  template: ref('pkg', 'parameter_template'),
                  category_mapping: ref('cm', 'category_parameter'),
                  value: '0603',
                },
              ],
              manufacturer: { company: ref('yageo', 'company'), mpn: 'RC0603FR-0710KL' },
              supplier: null,
              tags: [],
            },
          },
        },
      ],
    } as unknown as typeof batch,
  })
  const details = await screen.findByRole('region', { name: 'Decision' })

  const value = (label: string) =>
    within(details).getByText(label, { selector: 'dt' }).nextElementSibling

  expect(value('Manufacturer')).toHaveTextContent('Yageo')
  expect(value('MPN')).toHaveTextContent('RC0603FR-0710KL')
  expect(value('Package')).toHaveTextContent('0603')
  expect(within(details).queryByText('Date code', { selector: 'dt' })).toBeNull()
})

test('lot details name the operator as the source of their own values', async () => {
  renderReview()
  const details = await screen.findByRole('region', { name: 'Decision' })
  const quantity = within(details).getByText('Quantity', { selector: 'dt' }).nextElementSibling!
  expect(quantity.querySelector('[title="You · Your edit"]')).toHaveTextContent('✎You')
})

test('an AI lot credits Examine only for its estimate, not for an inherited quantity', async () => {
  renderReview({
    batch: {
      ...batch,
      lots: batch.lots.map((item) =>
        item.id === b
          ? {
              ...item,
              origin: 'agent',
              quantity: { mode: 'inherit' },
              estimated_quantity: '40',
            }
          : item,
      ),
    } as unknown as typeof batch,
  })
  const details = await screen.findByRole('region', { name: 'Decision' })

  const value = (label: string) =>
    within(details).getByText(label, { selector: 'dt' }).nextElementSibling!

  expect(value('Quantity')).not.toHaveTextContent('Examine')
  expect(value('Examine estimate')).toHaveTextContent('40')
  expect(value('Examine estimate').querySelector('[title="Examine · Estimated"]')).toBeVisible()
})

test('lot details show the records the lot becomes', async () => {
  renderReview()
  const details = await screen.findByRole('region', { name: 'Decision' })

  expect(within(details).getByLabelText('Stock item Packet B: new')).toHaveAttribute(
    'href',
    `#${batchId}/review/records`,
  )
  expect(within(details).getByLabelText(/^Part .*: (exists|new|choose)$/)).toBeVisible()
  expect(within(details).getByLabelText(/^Location .*: (exists|choose)$/)).toBeVisible()
})

test('each problem offers its fix, on the lot or on the screen that owns it', async () => {
  const user = userEvent.setup()

  const blocking = (code: string, message: string) => ({
    code,
    severity: 'blocking' as const,
    message,
    subject_id: b,
    lot_id: b,
    run_id: null,
    dependency_digest: null,
    disposition: null,
  })

  renderReview({
    review: {
      ...operatorReview,
      lots: operatorReview.lots.map((item) =>
        item.lot_id === b
          ? {
              ...item,
              issues: [
                ...item.issues,
                blocking('quantity_required', 'Choose an exact positive quantity for this lot.'),
                blocking('part_choice_required', 'Choose the Part for this lot.'),
              ],
            }
          : item,
      ),
    },
  })
  const problems = await screen.findByRole('region', { name: 'Blocking: 2 blocking problems' })

  expect(within(problems).getByRole('link', { name: 'Decide in Records' })).toHaveAttribute(
    'href',
    `#${batchId}/review/records`,
  )
  expect(
    within(screen.getByRole('region', { name: /^Warning: 1 warning/ })).getByRole('link', {
      name: 'Add evidence in Capture',
    }),
  ).toHaveAttribute('href', `#${batchId}/capture`)
  await user.click(within(problems).getByRole('button', { name: 'Set the quantity' }))
  expect(await screen.findByLabelText('Exact pieces')).toBeVisible()
})

test('switching between Workspace and Table keeps the same selection and filter', async () => {
  const user = userEvent.setup()
  renderReview()
  await user.click(await screen.findByRole('checkbox', { name: 'Select Packet B' }))
  await user.click(screen.getByRole('checkbox', { name: 'Select Bag half' }))
  await user.click(screen.getByRole('button', { name: 'Table' }))
  const table = await screen.findByRole('region', { name: 'Lot table' })

  expect(within(table).getByRole('checkbox', { name: 'Select Packet B' })).toBeChecked()
  expect(within(table).getByRole('checkbox', { name: 'Select Bag half' })).toBeChecked()
  expect(within(table).getByRole('checkbox', { name: 'Select Packet A' })).not.toBeChecked()

  await user.click(within(table).getByRole('checkbox', { name: 'Select Packet B' }))
  await user.click(screen.getByRole('button', { name: /^Changed/ }))
  await user.click(screen.getByRole('button', { name: 'Workspace' }))

  expect(screen.getByRole('checkbox', { name: 'Select Bag half' })).toBeChecked()
  expect(location.hash).toContain('filter=changed')
  expect(screen.queryByRole('checkbox', { name: 'Select Packet B' })).not.toBeInTheDocument()
})

test('opening on the first lot keeps an editor named in the URL', async () => {
  history.replaceState(null, '', `#${batchId}/review/lots?edit=${a}`)
  renderReview()

  await waitFor(() => expect(location.hash).toBe(`#${batchId}/review/lots/${b}?edit=${a}`))
})

test('going back to the list is remembered when Review remounts after a save', async () => {
  const user = userEvent.setup()
  const first = renderReview()
  // The back button shows only on narrow screens; the choice it makes is what is tested.
  await user.click(await screen.findByText('← Physical lots and selection'))
  expect(location.hash).toBe(`#${batchId}/review/lots`)
  first.unmount()

  renderReview()
  await screen.findByRole('checkbox', { name: 'Select Packet A' })
  expect(location.hash).toBe(`#${batchId}/review/lots`)
})

test('going back to the list survives filter changes and the editor before a remount', async () => {
  const user = userEvent.setup()
  const first = renderReview()
  await user.click(await screen.findByText('← Physical lots and selection'))
  await user.click(screen.getByRole('button', { name: /^Changed/ }))
  await user.click(screen.getByRole('button', { name: 'Add physical lot' }))
  first.unmount()

  renderReview()
  await screen.findByRole('button', { name: /^Changed/ })
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(location.hash).toMatch(new RegExp(`^#${batchId}/review/lots\\?`))
  expect(location.hash).toContain('filter=changed')
})

test('a blocked return to the list is not remembered as the operator’s choice', async () => {
  const user = userEvent.setup()
  const first = renderReview()
  await user.click(await screen.findByRole('button', { name: 'Show Packet A' }))
  await user.click(screen.getByRole('button', { name: 'Edit lot values' }))
  const quantity = screen.getByLabelText('Exact pieces')
  await user.clear(quantity)
  await user.type(quantity, '123')
  await user.click(screen.getByText('← Physical lots and selection'))
  expect(location.hash).toContain(`/review/lots/${a}`)
  await user.click(screen.getByRole('button', { name: 'Discard lot edits' }))
  first.unmount()

  history.replaceState(history.state, '', `#${batchId}/review/lots`)
  renderReview()
  await waitFor(() => expect(location.hash).toBe(`#${batchId}/review/lots/${b}`))
})

test('a lot answers its open question in place, queued to the asking session', async () => {
  const user = userEvent.setup()
  const question = {
    id: 'c0000000-0000-4000-8000-0000000000a1',
    job_id: 'c0000000-0000-4000-8000-0000000000a2',
    attempt_id: 'c0000000-0000-4000-8000-0000000000a3',
    input_sha256: 'a'.repeat(64),
    revision: '1',
    state: 'open',
    subject_id: b,
    schema_version: 'bench-intake-question/2',
    fields: ['quantity'],
    reason: 'The label is torn.',
    steps: [
      {
        id: 'count',
        prompt: 'How many are in Packet B?',
        assumption: 'Ten, as the label says.',
        answer: { kind: 'number' },
      },
    ],
  }
  const snapshot = {
    batch_id: batchId,
    capture_revision: batch.revision,
    jobs: [
      {
        id: question.job_id,
        stage: 'examine',
        subject_id: b,
        proposals: [],
        questions: [question],
      },
    ],
  } as unknown as ProcessingSnapshotDto
  const processing = {
    read: vi.fn(async () => snapshot),
    answer: vi.fn(async () => ({ status: 'accepted' })),
  } as unknown as ProcessingClient
  const { reload } = renderReview({ processing })
  await user.click(await screen.findByRole('button', { name: 'Show Packet B' }))
  const details = screen.getByRole('region', { name: 'Decision' })
  await user.click(await within(details).findByRole('button', { name: 'Answer here' }))
  await user.type(within(details).getByLabelText('Quantity'), '17')
  await user.click(within(details).getByRole('button', { name: 'Send answer' }))
  await waitFor(() =>
    expect(processing.answer).toHaveBeenCalledWith(
      batchId,
      question.id,
      expect.objectContaining({
        steps: [{ step_id: 'count', value: { kind: 'number', value: '17', basis: 'counted' } }],
      }),
      expect.any(String),
    ),
  )
  await waitFor(() => expect(processing.read).toHaveBeenCalledTimes(2))
  // The answer changed the lot, so Review adopts the new capture.
  expect(reload).toHaveBeenCalledTimes(1)
})

test('a warning cannot be dismissed while an inline answer is unsaved', async () => {
  const user = userEvent.setup()
  const question = {
    id: 'c0000000-0000-4000-8000-0000000000c1',
    job_id: 'c0000000-0000-4000-8000-0000000000c2',
    attempt_id: 'c0000000-0000-4000-8000-0000000000c3',
    input_sha256: 'c'.repeat(64),
    revision: '1',
    state: 'open',
    subject_id: b,
    schema_version: 'bench-intake-question/2',
    fields: ['quantity'],
    reason: 'Torn label.',
    steps: [
      {
        id: 'count',
        prompt: 'How many?',
        assumption: 'Ten, as the label says.',
        answer: { kind: 'number' },
      },
    ],
  }
  const snapshot = {
    batch_id: batchId,
    capture_revision: batch.revision,
    jobs: [
      {
        id: question.job_id,
        stage: 'examine',
        subject_id: b,
        proposals: [],
        questions: [question],
      },
    ],
  } as unknown as ProcessingSnapshotDto
  renderReview({
    processing: {
      read: vi.fn(async () => snapshot),
      answer: vi.fn(),
    } as unknown as ProcessingClient,
  })
  await user.click(await screen.findByRole('button', { name: 'Show Packet B' }))
  const details = screen.getByRole('region', { name: 'Decision' })
  await user.click(await within(details).findByRole('button', { name: 'Answer here' }))
  await user.type(within(details).getByLabelText('Quantity'), '9')
  expect(screen.getByRole('button', { name: 'Dismiss…' })).toBeDisabled()
})

test('Needs answer lists only lots with an open question, in the Workspace and the Table', async () => {
  const user = userEvent.setup()
  const snapshot = {
    batch_id: batchId,
    jobs: [
      {
        id: 'job',
        stage: 'examine',
        subject_id: a,
        proposals: [],
        questions: [{ id: 'q', state: 'open', subject_id: a }],
      },
    ],
  } as unknown as ProcessingSnapshotDto
  renderReview({ processing: { read: vi.fn(async () => snapshot) } as unknown as ProcessingClient })
  const chip = await screen.findByRole('button', { name: 'Needs answer, 1' })
  await user.click(chip)
  const queue = screen.getByRole('region', { name: 'Physical lot review queue' })

  expect(within(queue).getByRole('button', { name: 'Show Packet A' })).toBeInTheDocument()
  expect(within(queue).queryByRole('button', { name: 'Show Packet B' })).not.toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: 'Table' }))
  expect(screen.getByRole('checkbox', { name: 'Select Packet A' })).toBeInTheDocument()
  expect(screen.queryByRole('checkbox', { name: 'Select Packet B' })).not.toBeInTheDocument()
})

test('Needs answer says when open questions are unknown rather than counting none', async () => {
  const user = userEvent.setup()
  renderReview()
  await user.click(await screen.findByRole('button', { name: 'Needs answer, not counted yet' }))

  expect(screen.getByText(/Open questions have not been read/)).toBeInTheDocument()
})

test('a lot with an open question links to it even when no problem asks for an answer', async () => {
  const user = userEvent.setup()
  const snapshot = {
    batch_id: batchId,
    jobs: [
      {
        id: 'job',
        stage: 'examine',
        subject_id: b,
        proposals: [],
        questions: [{ id: 'q-b', state: 'open', subject_id: b }],
      },
    ],
  } as unknown as ProcessingSnapshotDto
  renderReview({ processing: { read: vi.fn(async () => snapshot) } as unknown as ProcessingClient })
  await user.click(await screen.findByRole('button', { name: 'Needs answer, 1' }))
  await user.click(screen.getByRole('button', { name: 'Show Packet B' }))

  const links = await screen.findAllByRole('link', { name: 'Answer the open question' })
  expect(links[0]).toHaveAttribute('href', `#${batchId}/processing/examine/q-b`)
})

test('observations in no lot are listed beside the lot Review opens', async () => {
  const unassigned = {
    id: '90000000-0000-4000-8000-000000000001',
    evidence_version_id: '90000000-0000-4000-8000-000000000002',
    page: 1,
    region: { kind: 'lines', from_line: 1, to_line: 2 },
    readings: { markings: ['16 MHz crystal'] },
    visible_count: null,
    status: 'active',
    supersedes_observation_id: null,
    origin: 'agent',
    agent_session_id: '90000000-0000-4000-8000-000000000003',
    operator_edited: false,
    revision: '12',
    lot_id: null,
    suggested_lot_ids: [],
  }
  renderReview({ batch: { ...batch, evidence_observations: [unassigned] } as typeof batch })
  const details = await screen.findByRole('region', { name: 'Decision' })
  expect(within(details).getByRole('heading', { name: /Packet B/ })).toBeVisible()

  const list = screen.getByRole('region', { name: 'Unassigned observations' })
  expect(within(list).getByText('16 MHz crystal')).toBeVisible()
  expect(within(list).getByLabelText('Move 16 MHz crystal to')).toBeInTheDocument()
})

test('after E opens the quick editor, J and K still move between lots with their editors closed', async () => {
  const user = userEvent.setup()
  renderReview()
  await screen.findByRole('button', { name: 'Show Packet A' })
  await waitFor(() => expect(location.hash).toContain(`/review/lots/${b}`))
  await user.keyboard('j')
  await waitFor(() => expect(location.hash).toContain(`/review/lots/${d}`))
  await user.keyboard('e')
  const quantity = await screen.findByLabelText('Exact pieces')
  await waitFor(() => expect(quantity).toHaveFocus())
  quantity.blur()
  await user.keyboard('j')
  await waitFor(() => expect(location.hash).toContain(`/review/lots/${a}`))
  expect(screen.queryByLabelText('Exact pieces')).not.toBeInTheDocument()
  await user.keyboard('k')
  await waitFor(() => expect(location.hash).toContain(`/review/lots/${d}`))
  expect(screen.queryByLabelText('Exact pieces')).not.toBeInTheDocument()
})

test('J with an unsaved quick edit stays on the lot and keeps the edit open', async () => {
  const user = userEvent.setup()
  renderReview()
  await screen.findByRole('button', { name: 'Show Packet A' })
  await waitFor(() => expect(location.hash).toContain(`/review/lots/${b}`))
  await user.keyboard('j')
  await waitFor(() => expect(location.hash).toContain(`/review/lots/${d}`))
  await user.keyboard('e')
  const quantity = await screen.findByLabelText('Exact pieces')
  await waitFor(() => expect(quantity).toHaveFocus())
  await user.clear(quantity)
  await user.type(quantity, '42')
  quantity.blur()
  await user.keyboard('j')
  expect(location.hash).toContain(`/review/lots/${d}`)
  expect(screen.getByLabelText('Exact pieces')).toHaveValue('42')
})

test('a quick edit opened with E closes when the operator leaves the lot’s view and returns', async () => {
  const user = userEvent.setup()
  renderReview()
  await screen.findByRole('button', { name: 'Show Packet A' })
  await waitFor(() => expect(location.hash).toContain(`/review/lots/${b}`))
  await user.keyboard('e')
  const quantity = await screen.findByLabelText('Exact pieces')
  await waitFor(() => expect(quantity).toHaveFocus())
  await user.click(screen.getByRole('button', { name: 'Table' }))
  await user.click(screen.getByRole('button', { name: 'Workspace' }))
  expect(location.hash).toContain(`/review/lots/${b}`)
  expect(screen.queryByLabelText('Exact pieces')).not.toBeInTheDocument()
})

test.each([
  { about: 'the lot’s shared Part', subjectId: partId },
  { about: 'the lot itself', subjectId: b },
])(
  'a stepped question about $about is answered in place on the lot, step by step',
  async ({ subjectId }) => {
    const user = userEvent.setup()
    const question = {
      id: 'c0000000-0000-4000-8000-0000000000d1',
      job_id: 'c0000000-0000-4000-8000-0000000000d2',
      attempt_id: 'c0000000-0000-4000-8000-0000000000d3',
      input_sha256: 'a'.repeat(64),
      revision: '1',
      state: 'open',
      subject_id: subjectId,
      schema_version: 'bench-intake-question/2',
      fields: ['identity'],
      title: 'About the shared resistor',
      reason: 'The two packets carry different date codes.',
      steps: [
        {
          id: 'same',
          prompt: 'Are both packets the same Part?',
          assumption: 'The same Part.',
          answer: {
            kind: 'choice',
            other: false,
            options: [
              { id: 'yes', label: 'Yes, same Part' },
              { id: 'no', label: 'No, different Parts' },
            ],
          },
        },
        { id: 'why', prompt: 'Why?', assumption: 'Same MPN.', answer: { kind: 'text' } },
      ],
    } satisfies ProcessingQuestionV2Dto
    const snapshot = {
      runner_status: 'native_unverified',
      archived: false,
      batch_id: batchId,
      capture_revision: batch.revision,
      jobs: [
        {
          id: question.job_id,
          subject_id: subjectId,
          stage: 'research',
          revision: '1',
          state: 'waiting_for_user',
          attempt_id: question.attempt_id,
          input_sha256: question.input_sha256,
          attempt_number: '1',
          qualification: 'native_unverified',
          can_cancel: true,
          proposals: [],
          questions: [question],
        },
      ],
      cursor: { stream_id: stream, sequence: '1' },
    } satisfies ProcessingSnapshotDto
    const receipt = {
      answer_id: 'c0000000-0000-4000-8000-0000000000d4',
      question_id: question.id,
      attempt_id: question.attempt_id,
      capture_revision: batch.revision,
      command_id: 'c0000000-0000-4000-8000-0000000000d5',
    } satisfies ProcessingAnswerReceiptDto
    const processing = {
      read: vi.fn(async () => snapshot),
      start: vi.fn(),
      cancel: vi.fn(),
      answer: vi.fn(async () => receipt),
    } satisfies ProcessingClient
    renderReview({ processing })
    await user.click(await screen.findByRole('button', { name: 'Show Packet B' }))
    const details = screen.getByRole('region', { name: 'Decision' })
    await user.click(await within(details).findByRole('button', { name: 'Answer here' }))
    expect(within(details).getByText('About the shared resistor')).toBeVisible()
    expect(within(details).getByText('Step 1 of 2')).toBeVisible()
    expect(within(details).getByText('The two packets carry different date codes.')).toBeVisible()
    await user.click(within(details).getByRole('radio', { name: /Yes, same Part/ }))
    await user.click(within(details).getByRole('button', { name: 'Next' }))
    await user.type(within(details).getByLabelText('Your answer'), 'Same MPN and maker')
    await user.click(within(details).getByRole('button', { name: 'Next' }))
    await user.click(within(details).getByRole('button', { name: 'Send 2 answers' }))
    await waitFor(() =>
      expect(processing.answer).toHaveBeenCalledWith(
        batchId,
        question.id,
        expect.objectContaining({ schema_version: 'bench-intake-answer/2' }),
        expect.any(String),
      ),
    )
  },
)

test('Manual Review’s read after a command waits through a live update’s cancel and shows nothing', async () => {
  const user = userEvent.setup()
  const cache = createServerQueryClient()
  const manual = manualClient()
  const afterCommand = deferred<ManualWorkspaceDto>()
  const replacement = deferred<ManualWorkspaceDto>()
  render(
    <ApiClientsProvider value={{ operator: operatorClient() }}>
      <BatchCommandsProvider value={batchCommands({})}>
        <ManualWorkspace
          batch={batch}
          client={manual}
          stage="review"
          navigate={vi.fn()}
          operatorReview={operatorReview}
          onDirtyChange={vi.fn()}
        />
      </BatchCommandsProvider>
    </ApiClientsProvider>,
    { cache },
  )
  await user.click(await screen.findByRole('button', { name: 'Table' }))
  await user.click(await screen.findByRole('checkbox', { name: 'Select Packet A' }))
  vi.mocked(manual.workspace)
    .mockReturnValueOnce(afterCommand.promise)
    .mockReturnValueOnce(replacement.promise)
  const reads = vi.mocked(manual.workspace).mock.calls.length
  await user.click(screen.getByRole('button', { name: 'Mark selected reviewed' }))
  await waitFor(() => expect(manual.workspace).toHaveBeenCalledTimes(reads + 1))

  await act(async () => {
    await cancelVerified(cache, { queryKey: serverQueryKey(fixtureScope) }, { silent: true })
    void cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope) })
  })
  await waitFor(() => expect(manual.workspace).toHaveBeenCalledTimes(reads + 2))
  // Still the command's own wait, not a failure.
  expect(screen.getByText('Retaining exact review…')).toBeInTheDocument()
  await act(async () => afterCommand.resolve(workspace))
  expect(screen.getByText('Retaining exact review…')).toBeInTheDocument()

  await act(async () => replacement.resolve(workspace))
  await waitFor(() => expect(screen.queryByText('Retaining exact review…')).not.toBeInTheDocument())
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  expect(screen.queryByText(/Status unavailable/)).not.toBeInTheDocument()
})

test('Mark reviewed sends what is shown while a read a live update overtook waits for its replacement', async () => {
  const user = userEvent.setup()
  const cache = createServerQueryClient()
  const manual = manualClient()
  render(
    <ApiClientsProvider value={{ operator: operatorClient() }}>
      <BatchCommandsProvider value={batchCommands({})}>
        <ManualWorkspace
          batch={batch}
          client={manual}
          stage="review"
          navigate={vi.fn()}
          operatorReview={operatorReview}
          onDirtyChange={vi.fn()}
        />
      </BatchCommandsProvider>
    </ApiClientsProvider>,
    { cache },
  )
  await user.click(await screen.findByRole('button', { name: 'Table' }))
  await user.click(await screen.findByRole('checkbox', { name: 'Select Packet A' }))

  const overtaken = deferred<ManualWorkspaceDto>()
  vi.mocked(manual.workspace)
    .mockReturnValueOnce(overtaken.promise)
    .mockReturnValue(new Promise(() => undefined))

  const again = () => {
    freshReads(cache).noteHint()
    void cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, 'manual', batch.id) })
  }

  act(again)
  act(() => freshReads(cache).noteHint())
  await act(async () => overtaken.resolve({ ...workspace, revision: '99' }))
  // It names a batch this page hasn't loaded, so it isn't shown until it is known to be current.
  // Nor is it kept for a reload, once the writer's second between writes has passed.
  await act(() => new Promise((resolve) => setTimeout(resolve, 1_100)))
  expect(Object.values({ ...sessionStorage }).join()).toContain('"revision"')
  expect(Object.values({ ...sessionStorage }).join()).not.toContain('"revision":"99"')
  expect(screen.queryByText(/Saved capture changed in another client/)).toBeNull()

  await user.click(screen.getByRole('button', { name: 'Mark selected reviewed' }))
  expect(manual.review).toHaveBeenCalledExactlyOnceWith(
    batch.id,
    expect.objectContaining({ expected_batch_revision: batch.revision }),
    expect.any(String),
  )
})

test('a press as a newer read lands sends nothing and says so', async () => {
  const user = userEvent.setup()
  const cache = createServerQueryClient()
  const manual = manualClient()
  render(
    <ApiClientsProvider value={{ operator: operatorClient() }}>
      <BatchCommandsProvider value={batchCommands({})}>
        <ManualWorkspace
          batch={batch}
          client={manual}
          stage="review"
          navigate={vi.fn()}
          operatorReview={operatorReview}
          onDirtyChange={vi.fn()}
        />
      </BatchCommandsProvider>
    </ApiClientsProvider>,
    { cache },
  )
  await user.click(await screen.findByRole('button', { name: 'Table' }))
  await user.click(await screen.findByRole('checkbox', { name: 'Select Packet A' }))
  const mark = screen.getByRole('button', { name: 'Mark selected reviewed' })

  // Pressed as the newer read reaches the cache, before the page draws it.
  const stop = cache.getQueryCache().subscribe((event) => {
    if (event.type === 'updated' && event.action.type === 'success') {
      stop()
      mark.click()
    }
  })
  await act(() =>
    cache.refetchQueries({ queryKey: serverQueryKey(fixtureScope, 'manual', batch.id) }),
  )
  expect(manual.review).not.toHaveBeenCalled()
  // Said where it shows however far the page is scrolled.
  expect(screen.getByText(/Nothing was sent/)).toHaveAttribute('role', 'alert')

  await user.click(screen.getByRole('button', { name: 'Mark selected reviewed' }))
  expect(manual.review).toHaveBeenCalledOnce()
  await waitFor(() => expect(screen.queryByText(/Nothing was sent/)).toBeNull())
})

test('a replacement that doesn’t land in 10 s shows Review unavailable until a read lands', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
    const cache = createServerQueryClient()
    const manual = manualClient()
    const afterCommand = deferred<ManualWorkspaceDto>()
    const replacement = deferred<ManualWorkspaceDto>()
    render(
      <ApiClientsProvider value={{ operator: operatorClient() }}>
        <BatchCommandsProvider value={batchCommands({})}>
          <ManualWorkspace
            batch={batch}
            client={manual}
            stage="review"
            navigate={vi.fn()}
            operatorReview={operatorReview}
            onDirtyChange={vi.fn()}
          />
        </BatchCommandsProvider>
      </ApiClientsProvider>,
      { cache },
    )
    await user.click(await screen.findByRole('button', { name: 'Table' }))
    await user.click(await screen.findByRole('checkbox', { name: 'Select Packet A' }))
    vi.mocked(manual.workspace)
      .mockReturnValueOnce(afterCommand.promise)
      .mockReturnValueOnce(replacement.promise)
    await user.click(screen.getByRole('button', { name: 'Mark selected reviewed' }))
    // A live hint moves the shown workspace's command cutoff, then reconciliation cancels its read.
    await act(async () => {
      freshReads(cache).noteHint()
      await cancelVerified(cache, { queryKey: serverQueryKey(fixtureScope) }, { silent: true })
      void cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope) })
    })

    await act(() => vi.advanceTimersByTimeAsync(10_000))
    expect(await screen.findByText(/Status unavailable/)).toBeInTheDocument()
    const mark = screen.getByRole('button', { name: 'Mark selected reviewed' })
    expect(mark.hasAttribute('disabled') || mark.getAttribute('aria-disabled') === 'true').toBe(
      true,
    )

    await act(async () => replacement.resolve(workspace))
    await waitFor(() => expect(screen.queryByText(/Status unavailable/)).not.toBeInTheDocument())
  } finally {
    vi.useRealTimers()
  }
})

test('a pushed status line shows on the lot its session works on', async () => {
  const user = userEvent.setup()
  const cache = createServerQueryClient()
  const snapshot = {
    batch_id: batchId,
    capture_revision: batch.revision,
    jobs: [
      {
        id: 'job',
        attempt_id: 'attempt',
        stage: 'research',
        state: 'running',
        session_state: 'running',
        subject_id: b,
        proposals: [],
        questions: [],
      },
    ],
  } as unknown as ProcessingSnapshotDto
  const read = vi.fn(async () => snapshot)
  renderReview({ cache, processing: { read } as unknown as ProcessingClient })
  await user.click(await screen.findByRole('button', { name: 'Show Packet B' }))
  await waitFor(() => expect(read).toHaveBeenCalled())

  pushLine(cache, 'attempt', '3', 'Checking the datasheet')
  expect(await screen.findByText(/Checking the datasheet/)).toBeVisible()
})
