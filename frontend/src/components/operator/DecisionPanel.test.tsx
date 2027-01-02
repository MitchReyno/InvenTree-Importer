import { EMPTY_CAPTURE, OPERATOR_LOT } from '@invimport/contracts/testing'
import { useCallback, useState } from 'react'
import type { CaptureSnapshotDto, ProcessingSnapshotDto } from '@invimport/contracts'
import { act, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { DirtyReport, UnsavedChange } from '#/navigation/unsaved-changes'
import { openQuestionsByLot } from '#/operator/review-model'
import { flagsClient, problemFlag } from '#/test/lot-flags'
import { render } from '#/test/render'
import { DecisionPanel, recordLinks } from './DecisionPanel'
import { batchCommands } from '#/test/batch-commands'
import { BatchCommandsProvider } from '#/context'

const batch = { ...EMPTY_CAPTURE, id: 'b' } as unknown as CaptureSnapshotDto
const lot = {
  ...OPERATOR_LOT,
  id: 'l',
  label: 'Packet A',
} as unknown as CaptureSnapshotDto['lots'][number]

describe('recordLinks', () => {
  it('shows a stock item as existing only once a round added it', () => {
    const stateOf = (facts: object) =>
      recordLinks(batch, lot, undefined, facts as never, { value: '', provenance: 'unset' }).find(
        (link) => link.kind === 'Stock item',
      )?.state

    const round = { round_number: '2', run_id: null, live: true }
    expect(stateOf({ approved: true })).toBe('exists')
    expect(stateOf({ approved: true, last_round: { ...round, outcome: 'made' } })).toBe('exists')
    expect(stateOf({ approved: true, last_round: { ...round, outcome: 'waiting' } })).toBe('new')
    expect(stateOf({ approved: false })).toBe('new')
  })

  it('shows a location made at approval as new, not as existing', () => {
    const links = recordLinks(batch, lot, undefined, undefined, {
      value: 'New location Shelf 3 · created only after approval',
      provenance: 'inherited',
    })

    expect(links.find((link) => link.kind === 'Location')?.state).toBe('new')
  })

  it('shows a chosen location as existing and a missing one as to choose', () => {
    const chosen = recordLinks(batch, lot, undefined, undefined, {
      value: 'Shelf 3',
      provenance: 'human',
    })
    const missing = recordLinks(batch, lot, undefined, undefined, {
      value: 'Not selected',
      provenance: 'unset',
    })

    expect(chosen.find((link) => link.kind === 'Location')?.state).toBe('exists')
    expect(missing.find((link) => link.kind === 'Location')?.state).toBe('choose')
  })
})

describe('the inline answer', () => {
  const question = {
    id: 'c0000000-0000-4000-8000-0000000000b1',
    job_id: 'c0000000-0000-4000-8000-0000000000b2',
    attempt_id: 'c0000000-0000-4000-8000-0000000000b3',
    input_sha256: 'b'.repeat(64),
    revision: '1',
    state: 'open',
    subject_id: 'l',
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

  const reading = (questions: object[]) =>
    ({
      batch_id: 'b',
      capture_revision: '4',
      jobs: [{ stage: 'examine', questions }],
    }) as unknown as ProcessingSnapshotDto

  const panelBatch = {
    ...EMPTY_CAPTURE,
    id: 'b',
    revision: '4',
    archived: false,
    lots: [
      {
        ...OPERATOR_LOT,
        id: 'l',
        label: 'Packet B',
        quantity: { mode: 'set', value: '17' },
        location: { mode: 'inherit' },
        part_subject_id: null,
      },
    ],
    parts: [],
    defaults: { location: { mode: 'clear' } },
    observations: [],
    notes: [],
  } as unknown as CaptureSnapshotDto

  /** A question that arrives while the first is answered, which the lot's approval waits for. */
  const blocking = {
    ...question,
    id: 'c0000000-0000-4000-8000-0000000000c1',
    blocks_approval: true,
    steps: [{ ...question.steps[0], prompt: 'Is it sealed?', answer: { kind: 'text' } }],
  }

  /** The panel as Review shows it on a Processing read of these questions. */
  const panel = (
    questions: object[] | null,
    {
      answerQuestion = async () => {},
      onDirtyChange,
    }: { answerQuestion?: () => Promise<void>; onDirtyChange?: DirtyReport } = {},
  ) => (
    <BatchCommandsProvider
      value={batchCommands({ edit: async () => true, reload: async () => {} })}
    >
      <DecisionPanel
        batch={panelBatch}
        lot={panelBatch.lots[0]}
        part={undefined}
        workspace={{ lots: [], preparations: [], runs: [] } as never}
        activeLotIds={['l']}
        disabled={false}
        inspect={() => {}}
        processing={questions ? reading(questions) : undefined}
        openQuestion={
          questions ? (openQuestionsByLot(reading(questions), panelBatch).get('l') ?? null) : null
        }
        answerQuestion={answerQuestion}
        onDirtyChange={onDirtyChange}
      />
    </BatchCommandsProvider>
  )

  it('shows a question its session closed, with its reason, and not another lot’s', () => {
    const closed = (more: object) => ({
      ...question,
      state: 'superseded',
      closure: {
        reason: 'invalid',
        note: 'The reel is a different part.',
        closed_at: '2026-12-30T00:00:00.000Z',
      },
      ...more,
    })

    render(panel([closed({}), closed({ id: blocking.id, subject_id: 'other' })]))
    const notice = screen.getByText(/^How many/).closest('[data-closed-question]')
    expect(notice).toHaveTextContent(
      'Closed by the agent because it no longer applies: The reel is a different part.',
    )
    expect(document.querySelectorAll('[data-closed-question]')).toHaveLength(1)
    expect(screen.queryByRole('button', { name: 'Answer here' })).toBeNull()
  })

  it('waits for the lot editor, and the lot editor waits for it', async () => {
    const user = userEvent.setup()
    render(panel([question]))
    await user.click(screen.getByRole('button', { name: 'Edit lot values' }))
    await user.click(screen.getByRole('button', { name: 'Answer here' }))
    const lotForm = screen.getByRole('form', { name: 'Edit Packet B' })

    const answerField = () =>
      screen.getAllByLabelText('Quantity').find((field) => !lotForm.contains(field))!

    await user.type(answerField(), '9')
    expect(lotForm.querySelector('fieldset')).toBeDisabled()
    await user.clear(answerField())
    expect(lotForm.querySelector('fieldset')).not.toBeDisabled()
    await user.type(within(lotForm).getByLabelText('Quantity'), '1')
    expect(screen.getByRole('button', { name: 'Send answer' })).toBeDisabled()
  })

  it('names each value’s source with a short chip whose details say why', async () => {
    const user = userEvent.setup()
    render(panel([]))
    const unset = screen.getAllByRole('button', {
      name: 'Source: Not set, Needs a value. Show details.',
    })
    expect(unset[0]).toHaveTextContent('?Not set')

    await user.click(unset[0])
    const details = await screen.findByRole('dialog', { name: 'Existing Part source' })
    expect(details).toHaveTextContent('Existing Part · No Part proposal')
    expect(details).toHaveTextContent('Nothing has set this value yet.')
  })

  it('keeps its draft when a later read no longer lists the question', async () => {
    const user = userEvent.setup()
    const view = render(panel([question]))
    await user.click(screen.getByRole('button', { name: 'Answer here' }))
    await user.type(screen.getByLabelText('Quantity'), '9')
    view.rerender(panel([]))
    expect(screen.getByLabelText('Quantity')).toHaveValue('9')
    expect(screen.getByText(/superseded or its saved context changed/)).toBeVisible()
  })

  it('sends the answer being typed when a question that holds approval arrives, then offers that one', async () => {
    const user = userEvent.setup()
    const answerQuestion = vi.fn(async () => {})
    const view = render(panel([question], { answerQuestion }))
    await user.click(screen.getByRole('button', { name: 'Answer here' }))
    await user.type(screen.getByLabelText('Quantity'), '9')

    view.rerender(panel([question, blocking], { answerQuestion }))
    expect(screen.queryByText(/superseded/)).toBeNull()
    expect(screen.getByText(/Another question/)).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Answer here' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Send answer' }))
    expect(answerQuestion).toHaveBeenCalledExactlyOnceWith(
      question.id,
      expect.objectContaining({ steps: [expect.objectContaining({ step_id: 'count' })] }),
      expect.any(String),
    )

    view.rerender(panel([{ ...question, state: 'answered' }, blocking], { answerQuestion }))
    await user.click(screen.getByRole('button', { name: 'Answer here' }))
    expect(screen.getByRole('form', { name: 'Pinned application question' })).toHaveTextContent(
      'Is it sealed?',
    )
  })

  it('offers the question that holds approval once the other answer is discarded', async () => {
    const user = userEvent.setup()
    const view = render(panel([question]))
    await user.click(screen.getByRole('button', { name: 'Answer here' }))
    await user.type(screen.getByLabelText('Quantity'), '9')
    view.rerender(panel([question, blocking]))
    await user.clear(screen.getByLabelText('Quantity'))
    await user.click(screen.getByRole('button', { name: 'Answer here' }))
    expect(screen.getByRole('form', { name: 'Pinned application question' })).toHaveTextContent(
      'Is it sealed?',
    )
  })

  it('still refuses an answer whose question was superseded as another arrived', async () => {
    const user = userEvent.setup()
    const answerQuestion = vi.fn(async () => {})
    const view = render(panel([question], { answerQuestion }))
    await user.click(screen.getByRole('button', { name: 'Answer here' }))
    await user.type(screen.getByLabelText('Quantity'), '9')
    view.rerender(panel([{ ...question, state: 'superseded' }, blocking], { answerQuestion }))
    expect(screen.getByText(/superseded or its saved context changed/)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Send answer' })).toBeDisabled()
    expect(answerQuestion).not.toHaveBeenCalled()
  })

  const answerForm = () => screen.queryByRole('form', { name: 'Pinned application question' })

  it.each([
    ['superseded', [{ ...question, state: 'superseded' }]],
    ['answered elsewhere', [{ ...question, state: 'answered', revision: '2' }]],
    ['no longer read', []],
  ])(
    'closes once a draft is discarded for a question %s, and keeps the focus on the lot',
    async (_why, now) => {
      const user = userEvent.setup()
      const view = render(panel([question]))
      await user.click(screen.getByRole('button', { name: 'Answer here' }))
      await user.type(screen.getByLabelText('Quantity'), '9')
      view.rerender(panel(now))
      expect(answerForm()).toBeVisible()
      await user.click(screen.getByRole('button', { name: 'Discard unsaved answer' }))
      expect(answerForm()).toBeNull()
      expect(screen.getByRole('heading', { name: 'Packet B' })).toHaveFocus()
    },
  )

  it('closes with nothing typed once its question has closed', async () => {
    const user = userEvent.setup()
    const view = render(panel([question]))
    await user.click(screen.getByRole('button', { name: 'Answer here' }))
    view.rerender(panel([{ ...question, state: 'superseded' }]))
    expect(answerForm()).toBeNull()
  })

  it('stays open while Processing isn’t read, and for a question still open once discarded', async () => {
    const user = userEvent.setup()
    const view = render(panel([question]))
    await user.click(screen.getByRole('button', { name: 'Answer here' }))
    view.rerender(panel(null))
    expect(answerForm()).toBeVisible()
    view.rerender(panel([question]))
    await user.type(screen.getByLabelText('Quantity'), '9')
    await user.click(screen.getByRole('button', { name: 'Discard unsaved answer' }))
    expect(answerForm()).toBeVisible()
  })

  it('settles after a value is changed on a lot with a flag', async () => {
    const user = userEvent.setup()
    const renders = { count: 0 }
    let named: readonly UnsavedChange[] = []

    /** Keeps the named changes as `Batch` does, so each new list renders the panel again. */
    function Parent() {
      renders.count += 1
      if (renders.count > 200) {
        throw new Error('The panel never stops rendering')
      }
      const [changes, setChanges] = useState<readonly UnsavedChange[]>([])
      named = changes
      const report = useCallback<DirtyReport>((dirty, next = []) => {
        setChanges(dirty ? next : [])
      }, [])
      return panel([], { onDirtyChange: report })
    }

    render(<Parent />, { clients: { processing: flagsClient('b', [problemFlag('l')]).processing } })
    await screen.findByRole('group', { name: 'Problem' })
    await user.click(screen.getByRole('button', { name: 'Edit lot values' }))
    await user.type(screen.getByLabelText('Exact pieces'), '1')
    const settled = renders.count
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
    expect(renders.count).toBe(settled)
    expect(named.map((change) => change.label)).toEqual(['Packet B · quantity'])
  })
})

describe('a lot a round has', () => {
  const claim = {
    code: 'original_contribution_already_approved',
    severity: 'blocking',
    message: 'This lot is already approved.',
    subject_id: 'l',
    lot_id: 'l',
    run_id: null,
    dependency_digest: null,
    disposition: null,
  }

  const show = (outcome: string, issues: object[] = [claim]) =>
    render(
      <BatchCommandsProvider
        value={batchCommands({ edit: async () => true, reload: async () => {} })}
      >
        <DecisionPanel
          batch={
            {
              ...EMPTY_CAPTURE,
              id: 'b',
              lots: [plain],
              parts: [],
              observations: [],
              notes: [],
              defaults,
            } as never
          }
          lot={plain}
          part={undefined}
          workspace={{ lots: [], preparations: [], runs: [] } as never}
          operatorLot={
            {
              lot_id: 'l',
              approved: true,
              review_state: 'reviewed',
              shared_lot_ids: [],
              predecessor_lot_ids: [],
              issues,
              last_round: { round_number: '1', run_id: null, outcome, live: true },
            } as never
          }
          activeLotIds={['l']}
          disabled={false}
          inspect={() => {}}
          openQuestion={null}
          answerQuestion={async () => {}}
        />
      </BatchCommandsProvider>,
    )

  const defaults = { location: { mode: 'clear' } }
  const plain = {
    ...OPERATOR_LOT,
    id: 'l',
    label: 'Packet A',
    quantity: { mode: 'set', value: '10' },
    location: { mode: 'inherit' },
    part_subject_id: null,
  } as unknown as CaptureSnapshotDto['lots'][number]

  it.each([
    ['made', /^Round 1 added this lot/],
    ['waiting', /^Round 1 /],
    ['unknown', /^It isn’t known yet/],
  ])('says it once when its round is %s, and calls nothing blocking', (outcome, said) => {
    show(outcome)

    const note = (_: string, element: Element | null) =>
      ['P', 'DIV'].includes(element!.tagName) &&
      said.test(element!.textContent) &&
      element!.textContent.length < 120

    expect(screen.getAllByText(note)).toHaveLength(1)
    expect(screen.queryByText(/blocking|must be fixed/i)).toBeNull()
    expect(screen.queryByText('This lot is already approved.')).toBeNull()
  })

  it('still lists what else blocks it', () => {
    show('made', [claim, { ...claim, code: 'quantity_required', message: 'Enter a quantity.' }])
    expect(screen.getByText(/1 blocking problem/)).toBeVisible()
    expect(screen.getByText('Enter a quantity.')).toBeVisible()
  })
})

describe('excluding a lot', () => {
  const lot = {
    ...OPERATOR_LOT,
    id: 'l',
    label: 'Packet B',
    quantity: { mode: 'set', value: '17' },
    location: { mode: 'inherit' },
    part_subject_id: null,
  }

  const batchWith = (excluded?: object) =>
    ({
      ...EMPTY_CAPTURE,
      id: 'b',
      revision: '4',
      archived: false,
      lots: [{ ...lot, ...(excluded ? { excluded } : {}) }],
      parts: [],
      defaults: { location: { mode: 'clear' } },
      observations: [],
      notes: [],
    }) as unknown as CaptureSnapshotDto

  const operatorLot = (excluded?: object) =>
    ({
      lot_id: 'l',
      label: 'Packet B',
      part_subject_id: null,
      shared_lot_ids: [],
      review_state: 'needs_review',
      approved: false,
      issues: [],
      predecessor_lot_ids: [],
      ...(excluded ? { excluded } : {}),
    }) as never

  const panel = (edit: (change: unknown) => Promise<boolean>, excluded?: object) => {
    const batch = batchWith(excluded)
    return (
      <BatchCommandsProvider value={batchCommands({ edit: edit as never, reload: async () => {} })}>
        <DecisionPanel
          batch={batch}
          lot={batch.lots[0]}
          part={undefined}
          workspace={{ lots: [], preparations: [], runs: [] } as never}
          operatorLot={operatorLot(excluded)}
          activeLotIds={['l']}
          disabled={false}
          inspect={() => {}}
          markReviewed={() => {}}
        />
      </BatchCommandsProvider>
    )
  }

  it('excludes the lot with a reason', async () => {
    const user = userEvent.setup()
    const changes: unknown[] = []
    render(panel(async (change) => (changes.push(change), true)))
    await user.click(screen.getByRole('button', { name: 'Exclude…' }))
    expect(screen.getByRole('button', { name: 'Exclude this lot' })).toBeDisabled()
    await user.type(screen.getByLabelText('Why leave Packet B out?'), 'Bent leads')
    await user.click(screen.getByRole('button', { name: 'Exclude this lot' }))
    expect(changes).toEqual([{ kind: 'lot_exclusion', lot_id: 'l', reason: 'Bent leads' }])
  })

  it('keeps a typed reason until it is sent or cancelled', async () => {
    const user = userEvent.setup()
    render(panel(async () => false))
    await user.click(screen.getByRole('button', { name: 'Exclude…' }))
    await user.type(screen.getByLabelText('Why leave Packet B out?'), 'Bent leads')
    expect(screen.getByRole('button', { name: 'Exclude…' })).toBeDisabled()
    // An unconfirmed save keeps the reason for an exact retry.
    await user.click(screen.getByRole('button', { name: 'Exclude this lot' }))
    expect(screen.getByLabelText('Why leave Packet B out?')).toHaveValue('Bent leads')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByLabelText('Why leave Packet B out?')).toBeNull()
    expect(screen.getByRole('button', { name: 'Exclude…' })).toBeEnabled()
  })

  it.each([
    ['agent_problem_open', 'What blocks this lot', 'Fix what blocks this lot first'],
    ['quantity_required', '1 blocking problem', 'Fix 1 blocking problem first'],
  ])('counts what blocks a lot only when each is one thing: %s', (code, title, reason) => {
    const batch = batchWith()
    const issues = [{ code, message: 'Settle it.', severity: 'blocking', subject_id: null }]
    render(
      <BatchCommandsProvider
        value={batchCommands({ edit: async () => true, reload: async () => {} })}
      >
        <DecisionPanel
          batch={batch}
          lot={batch.lots[0]}
          part={undefined}
          workspace={{ lots: [], preparations: [], runs: [] } as never}
          operatorLot={{ ...(operatorLot() as object), issues } as never}
          activeLotIds={['l']}
          disabled={false}
          inspect={() => {}}
          markReviewed={() => {}}
        />
      </BatchCommandsProvider>,
    )
    expect(screen.getByRole('region', { name: `Blocking: ${title}` })).toBeVisible()
    expect(screen.getByText(reason)).toBeVisible()
  })

  it('offers no Exclude for a lot an approval already includes', () => {
    const batch = batchWith()
    render(
      <BatchCommandsProvider
        value={batchCommands({ edit: async () => true, reload: async () => {} })}
      >
        <DecisionPanel
          batch={batch}
          lot={batch.lots[0]}
          part={undefined}
          workspace={{ lots: [], preparations: [], runs: [] } as never}
          operatorLot={{ ...(operatorLot() as object), approved: true } as never}
          activeLotIds={['l']}
          disabled={false}
          inspect={() => {}}
          markReviewed={() => {}}
        />
      </BatchCommandsProvider>,
    )
    const footer = screen.getByRole('region', { name: 'Lot actions' })
    expect(within(footer).getByRole('button', { name: 'Exclude…' })).toBeDisabled()
    expect(within(footer).getByText('Already added')).toBeVisible()
  })

  it('doesn’t call a lot added whose receipt can’t be told from another', () => {
    const batch = batchWith()
    const last_round = {
      round_number: '2',
      run_id: null,
      outcome: 'gone',
      conflict: 'order_line_received',
      live: true,
    }
    render(
      <BatchCommandsProvider
        value={batchCommands({ edit: async () => true, reload: async () => {} })}
      >
        <DecisionPanel
          batch={batch}
          lot={batch.lots[0]}
          part={undefined}
          workspace={{ lots: [], preparations: [], runs: [] } as never}
          operatorLot={{ ...(operatorLot() as object), approved: true, last_round } as never}
          activeLotIds={['l']}
          disabled={false}
          inspect={() => {}}
          markReviewed={() => {}}
        />
      </BatchCommandsProvider>,
    )
    const footer = screen.getByRole('region', { name: 'Lot actions' })
    expect(within(footer).getByText('It may be in InvenTree already')).toBeVisible()
  })

  it('says a round has the lot, and adds nothing, while it hasn’t added it', () => {
    const batch = batchWith()
    const last_round = { round_number: '2', run_id: null, outcome: 'waiting', live: true }
    render(
      <BatchCommandsProvider
        value={batchCommands({ edit: async () => true, reload: async () => {} })}
      >
        <DecisionPanel
          batch={batch}
          lot={batch.lots[0]}
          part={undefined}
          workspace={{ lots: [], preparations: [], runs: [] } as never}
          operatorLot={{ ...(operatorLot() as object), approved: true, last_round } as never}
          activeLotIds={['l']}
          disabled={false}
          inspect={() => {}}
          markReviewed={() => {}}
        />
      </BatchCommandsProvider>,
    )
    expect(screen.getByText('Round 2 has this lot and can still add it.')).toBeVisible()
    const footer = screen.getByRole('region', { name: 'Lot actions' })
    expect(within(footer).getByText('Round 2 has this lot')).toBeVisible()
  })

  it('says why an excluded lot is out, and includes it again', async () => {
    const user = userEvent.setup()
    const changes: unknown[] = []
    render(
      panel(async (change) => (changes.push(change), true), {
        reason: 'Bent leads',
        at: '2026-11-08T05:00:00.000Z',
      }),
    )
    const footer = screen.getByRole('region', { name: 'Lot actions' })
    expect(within(footer).getByText('Excluded: Bent leads')).toBeVisible()
    expect(within(footer).getByRole('button', { name: /Mark reviewed/ })).toBeDisabled()
    await user.click(within(footer).getByRole('button', { name: 'Include again' }))
    expect(changes).toEqual([{ kind: 'lot_exclusion', lot_id: 'l', reason: null }])
  })
})
