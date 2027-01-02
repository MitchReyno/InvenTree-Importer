import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { ManualRunDto, SupportedEffectResultDto } from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import { batch, manualClient, workspace } from '#/test/operator-review'
import { render } from '#/test/render'
import { ManualWorkspace } from './ManualWorkspace'

const RUN = 'f0000000-0000-4000-8000-000000000001'
const NOTE = 'f0000000-0000-4000-8000-000000000002'

type Answers = Pick<SupportedEffectResultDto, 'hand_answers' | 'hand_record'>

const OFFERED: Answers = { hand_answers: ['done', 'nothing_to_do'] }
const SAID: Answers = { hand_record: { answer: 'done', answered_at: '2026-11-08T10:00:00.000Z' } }

const round = (answers: Answers) =>
  ({
    run_id: RUN,
    approval_id: RUN,
    preparation_id: RUN,
    batch_id: batch.id,
    revision: '3',
    round_number: '1',
    approved_at: '2026-11-08T09:30:00.000Z',
    capability: 'owned-fake-effects/5',
    state: 'settled_incomplete',
    effect_certainty: 'confirmed',
    confirmed_stock_ids: ['7101'],
    attributed_stock_ids: [],
    cancellation_requested: false,
    dispatch_state: 'finished',
    operations: [],
    supported_effects: [
      {
        operation_key: NOTE,
        part_subject_id: NOTE,
        kind: 'stock_note',
        label: 'Stock note',
        dependencies: [],
        inputs: { title: 'Import notes' },
        certainty: 'none',
        remote_pks: [],
        verification: null,
        recovery_action: null,
        rejected: true,
        goes_on: { model: 'stockitem', pk: '7101' },
        ...answers,
      },
    ],
    cursor: { stream_id: RUN, sequence: '1' },
  }) as ManualRunDto

async function showRound(answers: Answers, name: string) {
  const client = manualClient()
  vi.mocked(client.workspace).mockResolvedValue({ ...workspace, runs: [round(answers)] })
  render(<ManualWorkspace batch={batch} client={client} stage="results" navigate={vi.fn()} />)
  const button = await screen.findByRole('button', { name })
  await waitFor(() => expect(button).toBeEnabled())
  return { client, button }
}

test.each([
  ['an answer', OFFERED, 'Done in InvenTree: Stock note', 'done'],
  ['taking one back', SAID, 'Take back your answer: Stock note', null],
])('%s is sent for its step of the round as it was read', async (_what, answers, name, answer) => {
  const { client, button } = await showRound(answers, name)
  await userEvent.click(button)
  await waitFor(() =>
    expect(vi.mocked(client.recordByHand).mock.calls).toEqual([
      [RUN, { expected_run_revision: '3', effect_key: NOTE, answer }, expect.any(String)],
    ]),
  )
  expect(client.recover).not.toHaveBeenCalled()
})

test.each([
  ['hand_answer_not_offered', OFFERED, 'Nothing to do: Stock note', /can’t take that answer now/],
  ['hand_record_not_found', SAID, 'Take back your answer: Stock note', /nothing to take back/],
])('a refusal with %s says so', async (code, answers, name, words) => {
  const { client, button } = await showRound(answers, name)
  vi.mocked(client.recordByHand).mockRejectedValue(new IntakeRequestError(409, code))
  await userEvent.click(button)
  expect(await screen.findByRole('alert')).toHaveTextContent(words)
})
