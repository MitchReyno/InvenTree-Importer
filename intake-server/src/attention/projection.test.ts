import { assert, test, describe } from 'vitest'
import {
  validate,
  type BatchRecordsDto,
  type ManualWorkspaceDto,
  type OperatorReviewDto,
  type FieldQuestionDto,
  type LotFlagDto,
  type ProcessingSnapshotDto,
} from '@invimport/contracts'
import { processingJob } from '@invimport/contracts/testing'
import { projectAttention } from '#/attention/projection.ts'

describe('projection', () => {
  const batch = '00000000-0000-4000-8000-0000000000b1'
  const lot = (n: number) => `00000000-0000-4000-8000-00000000010${n}`
  const id = (n: number) => `00000000-0000-4000-8000-00000000020${n}`
  const digest = 'a'.repeat(64)
  const cursor = { stream_id: id(9), sequence: '1' }

  /** A one-step text question. */
  function question(
    n: number,
    state: 'open' | 'answered' | 'superseded',
    assumption = 'Continuing as read.',
  ) {
    return {
      id: id(n),
      job_id: id(n),
      attempt_id: id(n),
      input_sha256: digest,
      revision: '1',
      state,
      subject_id: lot(1),
      schema_version: 'bench-intake-question/2' as const,
      fields: ['identity' as const],
      reason: 'Unclear',
      steps: [
        { id: 'answer', prompt: `Question ${n}?`, assumption, answer: { kind: 'text' as const } },
      ],
    }
  }

  /** A question in three steps: a choice, a number and a text step. */
  function steppedQuestion(n: number, subjectId: string) {
    return {
      id: id(n),
      job_id: id(n),
      attempt_id: id(n),
      input_sha256: digest,
      revision: '1',
      state: 'open' as const,
      subject_id: subjectId,
      schema_version: 'bench-intake-question/2' as const,
      fields: ['identity' as const, 'quantity' as const],
      title: 'Same Part, how many and where',
      reason: 'Two packets look alike.',
      steps: [
        {
          id: 'same',
          prompt: 'Same Part?',
          assumption: 'Same Part.',
          answer: {
            kind: 'choice' as const,
            options: [
              { id: 'yes', label: 'Yes' },
              { id: 'no', label: 'No' },
            ],
            other: false,
          },
        },
        {
          id: 'left',
          prompt: 'How many?',
          assumption: 'About 380.',
          answer: { kind: 'number' as const },
        },
        {
          id: 'where',
          prompt: 'Where?',
          assumption: 'Drawer R4.',
          answer: { kind: 'text' as const },
        },
      ],
    }
  }

  const noWork = {
    questions: 0,
    failed: 0,
    jobs: 0,
    ready: 0,
    running: 0,
    waiting: 0,
    queued: 0,
    ready_lots: 0,
  }

  function job(n: number, stage: string, questions: ReturnType<typeof question>[]) {
    return {
      id: id(n),
      subject_id: lot(1),
      stage,
      revision: '1',
      state: 'waiting_for_user',
      attempt_id: id(n),
      input_sha256: digest,
      attempt_number: '1',
      qualification: 'fixture_only',
      proposals: [],
      questions,
    }
  }

  const processing = {
    runner_status: 'fixture_only',
    batch_id: batch,
    capture_revision: '7',
    jobs: [
      job(1, 'examine', [question(1, 'open', 'Assuming 10kΩ'), question(2, 'answered')]),
      job(3, 'research', [question(3, 'open')]),
    ],
    cursor,
  } as unknown as ProcessingSnapshotDto

  function operatorLot(
    n: number,
    state: 'unreviewed' | 'reviewed' | 'changed_after_review',
    issues = 0,
  ) {
    return {
      lot_id: lot(n),
      label: `Lot ${n}`,
      part_subject_id: null,
      shared_lot_ids: [],
      review_state: state,
      approved: false,
      issues: Array.from({ length: issues }, (_, index) => ({
        code: 'part_choice_required',
        severity: index === 0 ? 'blocking' : 'warning',
        message: `Choose the Part for lot ${n}`,
        subject_id: lot(n),
        lot_id: lot(n),
        run_id: null,
        dependency_digest: null,
        disposition: null,
      })),
      predecessor_lot_ids: [],
    }
  }

  const review = {
    batch_id: batch,
    revision: '7',
    lots: [
      operatorLot(1, 'unreviewed', 2),
      operatorLot(2, 'changed_after_review'),
      operatorLot(3, 'reviewed'),
      operatorLot(4, 'reviewed'),
    ],
    retired_lots: [],
    instructions: [],
    cursor,
  } as unknown as OperatorReviewDto

  function run(n: number, state: string, certainty: string) {
    const ids = { run_id: id(n), preparation_id: id(n) }
    return { ...ids, state, effect_certainty: certainty, operations: [{ certainty }] }
  }

  const manual = {
    batch_id: batch,
    revision: '7',
    supported: true,
    capability: null,
    lots: [
      { lot_id: lot(3), reviewed: true, issues: [] },
      { lot_id: lot(4), reviewed: true, issues: [] },
      { lot_id: lot(1), reviewed: false, issues: [] },
    ],
    runs: [
      run(5, 'settled_complete', 'confirmed'),
      run(6, 'recovery_required', 'unknown'),
      run(7, 'stopping', 'unknown'),
    ],
    preparations: [],
    preparations_truncated: false,
    cursor,
  } as unknown as ManualWorkspaceDto

  function record(key: string, state: 'new' | 'choose', decision: string | null) {
    const type = key.slice(0, key.indexOf(':'))
    return {
      key,
      type,
      label: `Record ${key}`,
      state,
      target: null,
      fields: [],
      part_ids: [],
      lot_ids: [lot(1)],
      decision: decision ? { code: decision, detail: `Decide ${key}` } : null,
    }
  }

  // Two lots share the undecided Part: one record decision, not one per lot.
  const records = {
    batch_id: batch,
    revision: '7',
    counts: [],
    records: [
      record(`part:${id(8)}`, 'choose', 'part_choice_required'),
      record(`stock_item:${lot(1)}`, 'choose', 'quantity_required'),
      record(`stock_item:${lot(2)}`, 'new', null),
    ],
  } as unknown as BatchRecordsDto

  test('counts each tab from the same reads the screens use', () => {
    const attention = projectAttention({ batchId: batch, processing, review, manual, records })

    validate('BatchAttention', attention)
    assert.deepEqual(attention.processing, {
      questions: 2,
      failed: 0,
      running: 0,
      lots: 4,
      paused: false,
      steps: {
        examine: { ...noWork, questions: 1, jobs: 1, waiting: 1 },
        research: { ...noWork, questions: 1, jobs: 1, waiting: 1 },
        images: noWork,
      },
    })
    assert.deepEqual(attention.review, {
      to_check: 2,
      changed_after_review: 1,
      needs_answer: 1,
      to_decide: 2,
      records: 3,
    })
    assert.deepEqual(attention.changes, { ready: 2, failed: 1, uncertain: 1, to_queue: 0, runs: 3 })
    assert.strictEqual(attention.revision, '7')
  })

  test('routes each item to the screen that owns it', () => {
    const { items } = projectAttention({ batchId: batch, processing, review, manual, records })
    const byKey = Object.fromEntries(items.map((item) => [item.key, item]))

    assert.deepEqual(byKey[`question:${id(1)}`], {
      key: `question:${id(1)}`,
      group: 'question',
      tab: 'processing',
      title: 'Question 1?',
      detail: 'Assuming 10kΩ',
      question: { steps: [{ kind: 'text', assumption: 'Assuming 10kΩ' }] },
      route: `${batch}/processing/examine/${id(1)}`,
    })
    assert.strictEqual(byKey[`question:${id(3)}`].route, `${batch}/processing/research/${id(3)}`)
    assert.strictEqual(byKey[`question:${id(2)}`], undefined)
    assert.strictEqual(byKey[`changed:${lot(2)}`].route, `${batch}/review/lots/${lot(2)}`)
    assert.strictEqual(byKey[`changed:${lot(2)}`].group, 'changed_lot')
    assert.deepEqual(byKey[`decision:part:${id(8)}`], {
      key: `decision:part:${id(8)}`,
      group: 'decision',
      tab: 'review',
      title: `Decide part:${id(8)}`,
      detail: `Record part:${id(8)}`,
      route: `${batch}/review/records/part/${id(8)}`,
    })
    assert.strictEqual(
      byKey[`decision:stock_item:${lot(1)}`].route,
      `${batch}/review/records/stock_item/${lot(1)}`,
    )
    assert.strictEqual(byKey[`decision:stock_item:${lot(2)}`], undefined)
    assert.strictEqual(byKey[`result:${id(6)}`].route, `${batch}/changes/added/${id(6)}`)
    assert.strictEqual(byKey[`result:${id(7)}`].group, 'result')
    assert.strictEqual(byKey[`result:${id(5)}`], undefined)
  })

  test('a round that only left changes out has nothing to recover, so it says that', () => {
    const manualOf = (run: object) => ({
      ...manual,
      runs: [
        {
          run_id: id(6),
          preparation_id: id(6),
          state: 'settled_incomplete',
          effect_certainty: 'mixed',
          operations: [{}],
          ...run,
        },
      ],
    })
    const effect = (fields: object) => ({
      supported_effects: [{ certainty: 'none', recovery_action: null, ...fields }],
    })
    const read = (run: object) => {
      const attention = projectAttention({
        batchId: batch,
        processing,
        review,
        manual: manualOf(run) as unknown as ManualWorkspaceDto,
        records,
      })
      const title = attention.items.find((item) => item.group === 'result')?.title
      return { title, failed: attention.changes.failed }
    }
    const check = (verification: string | null) =>
      effect({ certainty: 'confirmed', recovery_action: 'verify_effect', verification })

    for (const run of [
      effect({ rejected: true }),
      effect({ conflict: 'create_not_made' }),
      // Any confirmed record can be checked again, which recovers nothing.
      check(null),
      check('matches'),
    ]) {
      assert.deepEqual(read(run), { title: 'Some changes weren’t made', failed: 1 })
    }
    const kept = effect({ certainty: 'none', conflict: 'record_kept_as_found' })
    assert.deepEqual(read(kept), { title: undefined, failed: 0 })
    const settled = effect({ rejected: true, needs_nobody: true })
    assert.deepEqual(read(settled), { title: undefined, failed: 0 })
    for (const run of [
      effect({ recovery_action: 'resume_effect' }),
      effect({ recovery_action: 'resend_tags' }),
      check('missing_or_changed'),
      check('unavailable'),
      { ...effect({ rejected: true }), state: 'recovery_required' },
    ]) {
      assert.deepEqual(read(run), { title: 'A run needs recovery', failed: 1 })
    }
  })

  test('a round needs nobody once later rounds took up all it fell short in', () => {
    const again = { prepared_again: { round_number: '2', run_id: id(7) } }
    const refused = { certainty: 'none', recovery_action: null, rejected: true }
    const kept = { certainty: 'none', recovery_action: null, conflict: 'record_kept_as_found' }
    const made = { certainty: 'confirmed', recovery_action: null }
    const listed = (...effects: object[]) => {
      const run = {
        run_id: id(6),
        state: 'settled_incomplete',
        effect_certainty: 'mixed',
        operations: [{ certainty: 'none' }],
        dispatch_state: 'finished',
        supported_effects: effects,
      }
      const attention = projectAttention({
        batchId: batch,
        processing,
        review,
        manual: { ...manual, runs: [run] } as unknown as ManualWorkspaceDto,
        records,
      })
      const items = attention.items.filter((item) => item.group === 'result').length
      assert.strictEqual(attention.changes.failed, items)
      return items
    }

    assert.strictEqual(listed(made, { ...refused, ...again }), 0)
    assert.strictEqual(listed(made, { ...refused, ...again }, kept), 0)
    assert.strictEqual(listed(made, { ...refused, ...again }, refused), 1)
    assert.strictEqual(listed({ ...refused, ...again }, { ...made, certainty: 'unknown' }), 1)
    assert.strictEqual(
      listed({ ...refused, ...again }, { certainty: 'none', recovery_action: 'resume_effect' }),
      1,
    )
  })

  test('a run whose dispatch is running needs nobody yet, whatever it hasn’t heard back', () => {
    const read = (dispatch_state: string, state: string) => {
      const run = {
        run_id: id(6),
        state,
        effect_certainty: 'mixed',
        operations: [],
        dispatch_state,
      }
      const attention = projectAttention({
        batchId: batch,
        processing,
        review,
        manual: { ...manual, runs: [run] } as unknown as ManualWorkspaceDto,
        records,
      })
      const { failed, uncertain, runs } = attention.changes
      const listed = attention.items.filter((item) => item.group === 'result').length
      return { listed, failed, uncertain, runs }
    }

    const nobody = { listed: 0, failed: 0, uncertain: 0, runs: 1 }
    assert.deepEqual(read('running', 'running'), nobody)
    assert.deepEqual(read('running', 'stopping'), nobody)
    assert.deepEqual(read('interrupted', 'recovery_required'), {
      listed: 1,
      failed: 1,
      uncertain: 0,
      runs: 1,
    })
  })

  test('an approved round nobody queued is listed, and counts as neither failed nor uncertain', () => {
    const queued = (n: number, taken: boolean) => ({
      run_id: id(n),
      state: 'queued',
      dispatch_state: 'not_requested',
      effect_certainty: 'none',
      operations: [],
      supported_effects: taken ? [] : [{ certainty: 'none', recovery_action: null }],
    })
    // The first round's one refused step went to the second.
    const taken = {
      run_id: id(6),
      state: 'settled_incomplete',
      dispatch_state: 'finished',
      effect_certainty: 'none',
      operations: [],
      supported_effects: [
        {
          certainty: 'none',
          rejected: true,
          recovery_action: null,
          prepared_again: { round_number: '2', run_id: id(7) },
        },
      ],
    }
    for (const runs of [[queued(6, false)], [taken, queued(7, true)]]) {
      const { changes, items } = projectAttention({
        batchId: batch,
        processing,
        review,
        manual: { ...manual, runs } as unknown as ManualWorkspaceDto,
        records,
      })
      assert.deepEqual([changes.failed, changes.uncertain, changes.to_queue], [0, 0, 1])
      const listed = items.filter((item) => item.group === 'result')
      assert.deepEqual(
        listed.map(({ title, route }) => [title, route]),
        [['A round is approved but not queued', `${batch}/changes/added/${runs.at(-1)!.run_id}`]],
      )
    }
  })

  test('orders items by tab and keeps counts exact when items are truncated', () => {
    const many = {
      ...processing,
      jobs: Array.from({ length: 3 }, (_, jobIndex) => ({
        ...processing.jobs[0],
        id: `00000000-0000-4000-8000-0000000003${String(jobIndex).padStart(2, '0')}`,
        questions: Array.from({ length: 90 }, (_, index) => ({
          ...processing.jobs[0].questions[0],
          id: `00000000-0000-4000-8000-${String(jobIndex * 100 + index).padStart(12, '0')}`,
          state: 'open' as const,
        })),
      })),
    } as ProcessingSnapshotDto
    const attention = projectAttention({
      batchId: batch,
      processing: many,
      review,
      manual,
      records,
    })

    assert.strictEqual(attention.processing.questions, 270)
    // Step counts stay exact although the item list is cut at 200.
    assert.strictEqual(attention.processing.steps.examine.questions, 270)
    assert.strictEqual(attention.items.length, 200)
    assert.strictEqual(attention.items_truncated, true)
    validate('BatchAttention', attention)
  })

  test('a failed or interrupted attempt needs the operator in its step', () => {
    const withFailed = {
      ...processing,
      jobs: [
        ...processing.jobs,
        { ...job(4, 'examine', []), state: 'failed' },
        { ...job(5, 'research', []), state: 'interrupted' },
        { ...job(6, 'research', []), state: 'succeeded' },
      ],
    } as unknown as ProcessingSnapshotDto
    const attention = projectAttention({
      batchId: batch,
      processing: withFailed,
      review,
      manual,
      records,
    })
    const failed = attention.items.filter((item) => item.group === 'failed_job')

    validate('BatchAttention', attention)
    assert.deepEqual(attention.processing, {
      questions: 2,
      failed: 2,
      running: 0,
      lots: 4,
      paused: false,
      steps: {
        examine: { ...noWork, questions: 1, failed: 1, jobs: 2, waiting: 1 },
        // The interrupted Research job a message resumes waits for the operator.
        research: { ...noWork, questions: 1, jobs: 3, waiting: 2 },
        images: noWork,
      },
    })
    assert.deepEqual(
      failed.map((item) => [item.title, item.route]),
      [
        ['An Examine attempt failed', `${batch}/processing/examine`],
        ['A Research attempt was interrupted', `${batch}/processing/research`],
      ],
    )
  })

  test('a lot that failed before a session took it is not called a failed attempt', () => {
    const waited = processingJob(
      { subject_id: lot(1), stage: 'research', state: 'failed' },
      { ended: true },
    )
    const attention = projectAttention({
      batchId: batch,
      processing: { ...processing, jobs: [waited] } as ProcessingSnapshotDto,
      review,
      manual,
      records,
    })

    const [failed] = attention.items.filter((item) => item.group === 'failed_job')
    assert.strictEqual(failed?.title, 'A Research session couldn’t start')
  })

  test('works without processing, as in setups with no runner', () => {
    const attention = projectAttention({
      batchId: batch,
      processing: undefined,
      review,
      manual,
      records,
    })

    assert.strictEqual(attention.processing.questions, 0)
    assert.strictEqual(attention.items[0].tab, 'review')
  })

  test('lot issues and approved lots are not decisions or work to check', () => {
    const status = (code: string) => ({
      code,
      severity: 'blocking',
      message: code,
      subject_id: null,
      lot_id: lot(5),
      run_id: null,
      dependency_digest: null,
      disposition: null,
    })
    const approved = {
      ...operatorLot(5, 'unreviewed'),
      approved: true,
      issues: [status('original_contribution_already_approved'), status('quantity_required')],
    }
    const archived = {
      ...operatorLot(6, 'unreviewed'),
      issues: ['batch_archived', 'source_history_unsettled', 'media_not_ready'].map(status),
    }
    const withStatus = {
      ...review,
      lots: [...review.lots, approved, archived],
    } as OperatorReviewDto
    const manualWithApproved = {
      ...manual,
      lots: [...manual.lots, { lot_id: lot(5), reviewed: true, issues: [] }],
    } as ManualWorkspaceDto
    const attention = projectAttention({
      batchId: batch,
      processing,
      review: withStatus,
      manual: manualWithApproved,
      records,
    })

    // Decisions come from records; lot issues, blocking or not, add none.
    assert.strictEqual(attention.review.to_decide, 2)
    assert.strictEqual(attention.review.to_check, 3)
    assert.strictEqual(attention.changes.ready, 2)
    assert.deepEqual(
      attention.items.filter((item) => item.group === 'decision').map((item) => item.key),
      [`decision:part:${id(8)}`, `decision:stock_item:${lot(1)}`],
    )
  })

  test('a record whose id needs encoding still has a valid route', () => {
    const withDraft = {
      ...records,
      records: [record(`location:draft:${id(5)}`, 'choose', 'location_draft_parent_invalid')],
    } as unknown as BatchRecordsDto
    const attention = projectAttention({
      batchId: batch,
      processing,
      review,
      manual,
      records: withDraft,
    })

    validate('BatchAttention', attention)
    const item = attention.items.find((entry) => entry.group === 'decision')
    assert.strictEqual(item?.route, `${batch}/review/records/location/draft%3A${id(5)}`)
  })

  test('a record waiting with no decision reads as needing one, not unsupported', () => {
    const waiting = {
      ...records,
      records: [record('location:unavailable', 'choose', null)],
    } as unknown as BatchRecordsDto
    const attention = projectAttention({
      batchId: batch,
      processing,
      review,
      manual,
      records: waiting,
    })

    assert.strictEqual(
      attention.items.find((entry) => entry.group === 'decision')?.title,
      'Needs a decision',
    )
  })

  test('each step reports its attempts, how many are ready and how many are running', () => {
    const states = ['running', 'ready', 'running', 'queued']
    const jobs = states.map((state, index) => ({ ...job(10 + index, 'research', []), state }))
    const attention = projectAttention({
      batchId: batch,
      processing: { ...processing, jobs } as unknown as ProcessingSnapshotDto,
      review,
      manual,
      records,
    })

    validate('BatchAttention', attention)
    assert.strictEqual(attention.processing.running, 2)
    assert.deepEqual(attention.processing.steps.research, {
      ...noWork,
      jobs: 4,
      ready: 1,
      running: 2,
      queued: 1,
      ready_lots: 1,
    })
  })

  test('questions are listed oldest first across jobs, with untimed questions last', () => {
    const timed = (n: number, askedAt?: string) => ({
      ...question(n, 'open'),
      ...(askedAt ? { asked_at: askedAt } : {}),
    })
    const { items } = projectAttention({
      batchId: batch,
      processing: {
        ...processing,
        jobs: [
          job(1, 'examine', [timed(1, '2026-11-08T04:00:00.000Z'), timed(2)]),
          job(3, 'research', [timed(3, '2026-11-08T03:00:00.000Z')]),
        ],
      } as unknown as ProcessingSnapshotDto,
      review,
      manual,
      records,
    })
    assert.deepEqual(
      items.filter((item) => item.group === 'question').map((item) => item.title),
      ['Question 3?', 'Question 1?', 'Question 2?'],
    )
  })

  test('an excluded lot asks nothing of Review', () => {
    const excluded = {
      ...review,
      lots: review.lots.map((lot) => ({
        ...lot,
        review_state: 'changed_after_review' as const,
        excluded: { reason: 'Bent leads', at: '2026-11-08T05:00:00.000Z' },
      })),
    } as unknown as OperatorReviewDto
    const result = projectAttention({
      batchId: batch,
      processing,
      review: excluded,
      manual,
      records,
    })
    assert.strictEqual(result.review.to_check, 0)
    assert.strictEqual(result.review.changed_after_review, 0)
    assert.strictEqual(
      result.items.some((item) => item.group === 'changed_lot'),
      false,
    )
  })

  test('counts lots needing an answer as the Review queue does: an open question on the lot or its Part', () => {
    const part = id(7)
    const onPart = (n: number, state: 'open' | 'answered') => ({
      ...question(n, state),
      subject_id: part,
    })
    const withPart = {
      ...review,
      lots: [
        { ...operatorLot(1, 'unreviewed'), part_subject_id: null },
        { ...operatorLot(2, 'reviewed'), part_subject_id: part },
        { ...operatorLot(3, 'reviewed'), part_subject_id: part },
        {
          ...operatorLot(4, 'reviewed'),
          part_subject_id: part,
          excluded: { reason: 'Bent leads', at: '2026-11-08T05:00:00.000Z' },
        },
      ],
    } as unknown as OperatorReviewDto
    const asked = (questions: ReturnType<typeof question>[]) =>
      ({ ...processing, jobs: [job(1, 'research', questions)] }) as unknown as ProcessingSnapshotDto

    const open = projectAttention({
      batchId: batch,
      processing: asked([onPart(1, 'open'), question(2, 'answered')]),
      review: withPart,
      manual,
      records,
    })
    validate('BatchAttention', open)
    // Lots 2 and 3 share the Part; the excluded lot 4 waits on nothing; lot 1's question is answered.
    assert.strictEqual(open.review.needs_answer, 2)

    const none = projectAttention({
      batchId: batch,
      processing: undefined,
      review,
      manual,
      records,
    })
    assert.strictEqual(none.review.needs_answer, 0)

    // A stepped question counts against its lot or Part through the shared subject.
    const stepped = projectAttention({
      batchId: batch,
      processing: {
        ...processing,
        jobs: [{ ...job(1, 'research', []), questions: [steppedQuestion(5, part)] }],
      } as unknown as ProcessingSnapshotDto,
      review: withPart,
      manual,
      records,
    })
    validate('BatchAttention', stepped)
    assert.strictEqual(stepped.review.needs_answer, 2)
    const item = stepped.items.find((entry) => entry.key === `question:${id(5)}`)!
    assert.strictEqual(item.title, 'Same Part, how many and where')
    assert.deepEqual(item.question, {
      steps: [
        { kind: 'choice', options: 2, assumption: 'Same Part.' },
        { kind: 'number', assumption: 'About 380.' },
        { kind: 'text', assumption: 'Drawer R4.' },
      ],
    })
  })

  test('an asked field is listed for its lot in Review and counted as an open question', () => {
    const asked = (lotId: string, field: 'quantity' | 'packaging') => ({
      lot_id: lotId,
      field,
      prompt: `What is the lot’s ${field}?`,
      read_as: [],
      step: {
        id: field,
        prompt: `What is the lot’s ${field}?`,
        assumption: 'Uses 50 until answered',
        answer: { kind: 'number' as const },
      },
      basis: digest,
    })
    const idle = { ...processing, jobs: [] } as unknown as ProcessingSnapshotDto
    const fieldQuestions = [
      asked(lot(2), 'quantity'),
      asked(lot(2), 'packaging'),
    ] as unknown as FieldQuestionDto[]

    const read = projectAttention({
      batchId: batch,
      processing: idle,
      fieldQuestions,
      review,
      manual,
      records,
    })
    validate('BatchAttention', read)
    assert.deepEqual(
      read.items.filter((item) => item.group === 'question'),
      ['quantity', 'packaging'].map((field) => ({
        key: `field:${lot(2)}:${field}`,
        group: 'question',
        tab: 'review',
        title: `What is the lot’s ${field}?`,
        detail: 'Uses 50 until answered',
        question: { steps: [{ kind: 'number' as const, assumption: 'Uses 50 until answered' }] },
        route: `${batch}/review/lots/${lot(2)}`,
      })),
    )
    // Two fields on one lot: two questions, one lot needing an answer.
    assert.strictEqual(read.processing.questions, 2)
    assert.strictEqual(read.processing.steps.examine.questions, 2)
    assert.strictEqual(read.review.needs_answer, 1)

    const answered = projectAttention({
      batchId: batch,
      processing: idle,
      fieldQuestions: [],
      review,
      manual,
      records,
    })
    assert.strictEqual(answered.processing.questions, 0)
    assert.strictEqual(answered.review.needs_answer, 0)
  })

  test('each lot job counts toward its step, so failed or replaced work is never done', () => {
    const states = ['ready', 'ready', 'superseded', 'failed', 'cancelled']
    const jobs = states.map((state, index) => ({ ...job(10 + index, 'research', []), state }))
    const attention = projectAttention({
      batchId: batch,
      processing: { ...processing, jobs } as unknown as ProcessingSnapshotDto,
      review,
      manual,
      records,
    })

    // Each job is one lot's current attempt; nothing replaces a failed, superseded or cancelled one.
    assert.deepEqual(attention.processing.steps.research, {
      ...noWork,
      failed: 1,
      jobs: 5,
      ready: 2,
      // Both ready jobs are lot 1's, so one lot is ready.
      ready_lots: 1,
    })
  })

  test('a retired lot’s superseded job leaves its step, so the step can still reach done', () => {
    const retired = lot(9)
    const jobs = [
      { ...job(10, 'research', []), state: 'ready' },
      { ...job(11, 'research', []), subject_id: retired, state: 'superseded' },
      { ...job(12, 'research', []), subject_id: null, state: 'ready' },
    ]
    const attention = projectAttention({
      batchId: batch,
      processing: { ...processing, jobs } as unknown as ProcessingSnapshotDto,
      review: {
        ...review,
        retired_lots: [
          {
            lot_id: retired,
            label: 'Old bag',
            action: 'split',
            retired_revision: '5',
            successor_lot_ids: [lot(1)],
          },
        ],
      } as unknown as OperatorReviewDto,
      manual,
      records,
    })

    validate('BatchAttention', attention)
    // The ready job with no subject is no lot's, so only lot 1 is ready.
    assert.deepEqual(attention.processing.steps.research, {
      ...noWork,
      jobs: 2,
      ready: 2,
      ready_lots: 1,
    })
  })

  test('each step counts work waiting for the operator, queued work and ready lots, and the batch says whether it is paused', () => {
    const part = id(7)
    const onLot = (n: number, subject: string, state: string, stage = 'research') => ({
      ...job(n, stage, []),
      subject_id: subject,
      state,
    })
    const jobs = [
      onLot(10, lot(1), 'ready'),
      onLot(11, lot(2), 'running'),
      onLot(12, lot(3), 'waiting_for_user'),
      onLot(13, lot(4), 'waiting_for_login'),
      onLot(14, part, 'ready'),
      onLot(15, lot(1), 'queued', 'images'),
      onLot(16, lot(2), 'waiting_for_capacity', 'images'),
      {
        ...job(17, 'examine', [question(17, 'open'), question(18, 'open')]),
        subject_id: null,
        state: 'ready',
      },
    ]
    const attention = projectAttention({
      batchId: batch,
      processing: { ...processing, jobs, paused: true } as unknown as ProcessingSnapshotDto,
      review,
      manual,
      records,
    })

    validate('BatchAttention', attention)
    assert.strictEqual(attention.processing.lots, 4)
    assert.strictEqual(attention.processing.paused, true)
    // The Part's ready job is work done, but no lot's.
    assert.deepEqual(attention.processing.steps.research, {
      ...noWork,
      jobs: 5,
      ready: 2,
      running: 1,
      waiting: 2,
      ready_lots: 1,
    })
    assert.deepEqual(attention.processing.steps.images, { ...noWork, jobs: 2, queued: 2 })
    assert.deepEqual(attention.processing.steps.examine, {
      ...noWork,
      jobs: 1,
      ready: 1,
      questions: 2,
    })

    const running = projectAttention({ batchId: batch, processing, review, manual, records })
    assert.strictEqual(running.processing.paused, false)
  })

  test('lots and stage counts come from the Match work’s snapshot, not a Review read taken apart', () => {
    // Review has already seen a merge the Records snapshot hasn't, so they disagree on the lots.
    const steps = {
      examine: { ...noWork, jobs: 1, ready: 1 },
      research: noWork,
      images: noWork,
    }
    const quiet = { questions: 0, waiting_questions: 0, searching: 0, unavailable: 0, unsettled: 0 }
    const hold = { choice: 0, other: 0 }
    const attention = projectAttention({
      batchId: batch,
      processing,
      review,
      manual,
      records,
      stageWork: { lots: 2, archived: true, steps },
      matchWork: {
        examine: { ...quiet, searching: 2, unsettled: 2 },
        research: quiet,
        open_questions: 0,
        held: { research: hold, images: hold },
      },
    })

    validate('BatchAttention', attention)
    assert.strictEqual(attention.processing.lots, 2)
    assert.deepEqual(attention.processing.steps, steps)
    assert.strictEqual(attention.processing.batch_archived, true)
  })

  function flag(n: number, lotId: string, more: Partial<LotFlagDto> = {}): LotFlagDto {
    return {
      id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
      lot_id: lotId,
      kind: 'problem',
      fields: ['quantity'],
      text: `Problem ${n}.`,
      stage: 'research',
      raised_at: '2026-12-20T03:00:00.000Z',
      ...more,
    }
  }

  const project = (sources: Partial<Parameters<typeof projectAttention>[0]>) => {
    const attention = projectAttention({
      batchId: batch,
      processing,
      review,
      manual,
      records,
      ...sources,
    })
    validate('BatchAttention', attention)
    return attention
  }

  const problems = (sources: Partial<Parameters<typeof projectAttention>[0]>) =>
    project(sources).items.filter((item) => item.group === 'problem')

  test('an open problem needs the operator on its lot, and a suggestion never does', () => {
    const flags = [flag(1, lot(1)), flag(2, lot(1), { kind: 'suggestion' })]
    assert.deepEqual(problems({ flags }), [
      {
        key: `problem:${flags[0].id}`,
        group: 'problem',
        tab: 'review',
        title: 'Problem 1.',
        detail: 'Lot 1',
        route: `${batch}/review/lots/${lot(1)}?settle=problem`,
      },
    ])
    assert.deepEqual(problems({}), [])
  })

  test('a problem on an approved, excluded or retired lot asks nothing', () => {
    const settled = {
      ...review,
      lots: [
        { ...operatorLot(1, 'reviewed'), approved: true },
        {
          ...operatorLot(2, 'reviewed'),
          excluded: { reason: 'Bent leads', at: '2026-11-08T05:00:00.000Z' },
        },
        operatorLot(3, 'reviewed'),
      ],
    } as unknown as OperatorReviewDto
    const flags = [1, 2, 3, 4].map((n) => flag(n, lot(n)))
    assert.deepEqual(
      problems({ review: settled, flags }).map((item) => item.detail),
      ['Lot 3'],
    )
  })

  test('a question that holds a lot is listed once, before an older one that does not', () => {
    const holds = { ...question(2, 'open'), blocks_approval: true, asked_at: '2026-11-08T05:00Z' }
    const older = { ...question(1, 'open'), asked_at: '2026-11-08T03:00Z' }
    const { items } = project({
      processing: {
        ...processing,
        jobs: [job(1, 'examine', [older, holds])],
      } as unknown as ProcessingSnapshotDto,
    })
    assert.deepEqual(
      items.filter((item) => item.group === 'question').map((item) => item.title),
      ['Question 2?', 'Question 1?'],
    )
  })

  test('eight problems on each of many lots hide no other group, nor any lot', () => {
    const lots = Array.from({ length: 40 }, (_, n) => ({
      ...operatorLot(1, 'reviewed'),
      lot_id: `00000000-0000-4000-8000-0000000a00${String(n).padStart(2, '0')}`,
      label: `Reel ${n}`,
    }))
    const flags = lots.flatMap((item, n) =>
      Array.from({ length: 8 }, (_, k) => flag(n * 8 + k, item.lot_id)),
    )
    const attention = project({
      review: { ...review, lots: [...review.lots, ...lots] } as unknown as OperatorReviewDto,
      flags,
    })
    assert.strictEqual(attention.items.length, 200)
    assert.strictEqual(attention.items_truncated, true)

    const count = (group: string) => attention.items.filter((item) => item.group === group).length
    assert.deepEqual(
      ['question', 'changed_lot', 'decision', 'result'].map(count),
      ['question', 'changed_lot', 'decision', 'result'].map(
        (group) => project({}).items.filter((item) => item.group === group).length,
      ),
    )
    const shown = attention.items.filter((item) => item.group === 'problem')
    assert.strictEqual(new Set(shown.map((item) => item.detail)).size, 40)
    // Each lot's oldest come first.
    assert.deepEqual(
      shown.slice(0, 2).map((item) => item.title),
      ['Problem 0.', 'Problem 8.'],
    )
  })
})
