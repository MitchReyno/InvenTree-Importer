import { assert, describe, test } from 'vitest'
import type { MatchContributionHitDto, MatchOutcomeDto } from '@invimport/contracts'
import {
  LOT,
  lotCandidate,
  matchResult,
  partCandidate,
  PROPOSAL,
} from '#test/support/match-results.ts'
import {
  acceptedInactive,
  chosenImages,
  checksTarget,
  coveredOf,
  decidedTarget,
  decisionModes,
  foundFor,
  IDENTIFY_MODES,
  nextStep,
  operatorsChoice,
  partInactive,
  restsOnClaim,
  outcomeRecord,
  outcomeTarget,
  questionCoveredOf,
  verdictOf,
  type MatchStanding,
} from './outcome.ts'

describe('outcome', () => {
  function decided(
    decision: 'add_stock' | 'new_part' | 'already_imported',
    covered: string,
  ): MatchStanding {
    const outcome = outcomeRecord(
      LOT,
      2n,
      { kind: 'decision', decision },
      decisionModes(decision, partCandidate()),
    )
    return {
      identity: { kind: 'examine', proposal_id: PROPOSAL },
      outcome: { outcome, covered, targetPartPk: decision === 'add_stock' ? '144' : null },
    }
  }

  test('the operator’s choice over what was found stands until its Part can’t be used or more is found', () => {
    const other = partCandidate({ part: { pk: '200', name: 'Other', has_image: true } })
    const part = (state: 'active' | 'inactive' | 'gone') => ({
      capture_part: { pk: '144', name: '10k', has_image: true, state },
    })
    for (const candidates of [[], [other]]) {
      const covered = coveredOf({ candidates })
      assert.isTrue(operatorsChoice({ covered, targetPartPk: '144' }))
      const { outcome, ...lot } = decided('add_stock', covered)
      const standing = { ...lot, captureTarget: '144', outcome: { ...outcome!, chosen: true } }
      const accepted = (inactiveAccepted: boolean) =>
        nextStep(matchResult({ candidates, ...part('inactive') }), {
          ...standing,
          outcome: { ...standing.outcome, inactiveAccepted },
        })
      const step = (state: 'active' | 'inactive' | 'gone', found = candidates) =>
        nextStep(matchResult({ candidates: found, ...part(state) }), standing)
      const questionKind = candidates.length ? 'candidates' : 'target_lost'

      assert.deepEqual(step('active'), { kind: 'keep' })
      assert.deepEqual(step('gone'), { kind: 'question', questionKind })
      assert.deepEqual(accepted(false), { kind: 'question', questionKind })
      assert.deepEqual(accepted(true), { kind: 'keep' }, 'they knew')
      const more = [...candidates, partCandidate()]
      assert.deepEqual(step('active', more), { kind: 'question', questionKind: 'candidates' })
    }
    const covered = coveredOf({ candidates: [partCandidate()] })
    assert.isFalse(operatorsChoice({ covered, targetPartPk: '144' }))
    assert.isFalse(operatorsChoice({ covered: '[]', targetPartPk: null }))
  })

  test('a found Part that became inactive since it was chosen is asked about once', () => {
    const candidates = [partCandidate()]
    const { outcome, ...lot } = decided('add_stock', coveredOf({ candidates }))
    const step = (inactiveAccepted: boolean, inactive?: string[], captureTarget = '144') =>
      nextStep(matchResult({ candidates, ...(inactive ? { inactive } : {}) }), {
        ...{ ...lot, captureTarget, outcome: { ...outcome!, inactiveAccepted } },
      })

    assert.deepEqual(step(false), { kind: 'keep' })
    assert.deepEqual(step(false, ['145']), { kind: 'keep' }, 'another Part')
    assert.deepEqual(step(false, ['144']), { kind: 'question', questionKind: 'candidates' })
    assert.deepEqual(step(true, ['144']), { kind: 'keep' })

    const own = { pk: '200', name: 'Other', has_image: true, state: 'inactive' as const }
    const asked = { inactive: ['144'], capture_part: own }
    for (const [pk, inactive] of [
      ['144', true],
      ['200', true],
      ['145', false],
      [null, false],
    ] as const) {
      assert.strictEqual(partInactive(asked, pk), inactive, String(pk))
      assert.strictEqual(acceptedInactive(asked, pk), inactive, String(pk))
    }
    assert.isTrue(acceptedInactive(undefined, '144'), 'chosen in Capture, with no question')
    const shown = matchResult({ candidates })
    assert.notStrictEqual(
      questionCoveredOf({ ...shown, inactive: ['144'] }),
      questionCoveredOf(shown),
      'an open question is asked afresh, saying so',
    )
    // The lot is on the Part that was found, or no longer is.
    const on = { pk: '144', name: 'RES-0144', has_image: true, state: 'inactive' as const }
    const unplaced = { ...shown, inactive: ['144'] }
    assert.notStrictEqual(
      questionCoveredOf({ ...unplaced, capture_part: on }),
      questionCoveredOf(unplaced),
      'its first line says where the lot is',
    )
  })

  test('a lot left out for a round’s claim is asked about once nothing claims it', () => {
    const own = { pk: '200', name: 'Other', has_image: true, state: 'active' as const }
    const contribution = { readable: false as const }
    const claimed = coveredOf({ candidates: [], contribution })
    const { outcome } = decided('already_imported', claimed)
    assert.isTrue(restsOnClaim(outcome!))
    assert.isFalse(
      restsOnClaim({ ...outcome!, covered: coveredOf({ candidates: [partCandidate()] }) }),
    )
    assert.isFalse(restsOnClaim(decided('new_part', claimed).outcome!))

    const base = decided('already_imported', claimed)
    const standing = { ...base, recorded: outcome! }
    const asked = (questionKind: 'candidates' | 'target_lost' | 'unresolved') =>
      ({ kind: 'question', questionKind, leftOut: 'round_over' }) as const
    assert.deepEqual(nextStep(matchResult({ contribution }), standing), { kind: 'keep' })
    const stock = { readable: true, stock: 'created' } as MatchContributionHitDto
    assert.deepEqual(nextStep(matchResult({ contribution: stock }), standing), { kind: 'keep' })
    assert.deepEqual(nextStep(matchResult(), standing), asked('unresolved'))
    assert.deepEqual(nextStep(matchResult({ capture_part: own }), standing), asked('target_lost'))
    const found = matchResult({ candidates: [partCandidate()] })
    assert.deepEqual(nextStep(found, standing), asked('candidates'))
  })

  test('work never starts on a lot left out, which is asked about once the answer no longer holds', () => {
    const { outcome, identity } = decided('already_imported', coveredOf({ candidates: [] }))
    const holds = { decidedFor: 'examine' as const, pinned: true }
    const step = (
      recorded: Partial<NonNullable<MatchStanding['recorded']>>,
      standing: Partial<MatchStanding> = {},
      result = matchResult(),
    ) =>
      nextStep(result, {
        ...{ identity, outcome, recorded: { ...outcome!, ...holds, ...recorded } },
        ...standing,
      })
    const asked = (leftOut: string) => ({ kind: 'question', questionKind: 'unresolved', leftOut })
    const gone = { outcome: undefined } as unknown as MatchStanding

    assert.deepEqual(step({}), { kind: 'keep' })
    assert.deepEqual<unknown>(step({}, { withoutPhotos: true }), asked('photos_left'))
    assert.deepEqual(step({ decidedFor: 'operator' }, { withoutPhotos: true }), { kind: 'keep' })
    for (const result of [matchResult(), matchResult({ searched: 'local_only', keys: [] })]) {
      assert.deepEqual<unknown>(step({ pinned: false }, gone, result), asked('identity_changed'))
      assert.deepEqual<unknown>(step({}, gone, result), asked('reopened'))
    }
    assert.deepEqual<unknown>(step({}, {}, matchResult({ candidates: [partCandidate()] })), {
      kind: 'question',
      questionKind: 'candidates',
      leftOut: 'found_changed',
    })

    // Once asked, a repeat search that finds the same leaves the question.
    const openQuestion = { kind: 'unresolved' as const, covered: questionCoveredOf(matchResult()) }
    assert.deepEqual(step({ pinned: false }, { ...gone, openQuestion }), { kind: 'keep_question' })
  })

  test('a question follows the lot’s Part in Capture only where its candidates don’t offer it', () => {
    const own = { pk: '144', name: '10k', has_image: true, state: 'active' as const }
    const found = matchResult({ candidates: [partCandidate()] })
    assert.strictEqual(questionCoveredOf({ ...found, capture_part: own }), questionCoveredOf(found))
    const other = matchResult({ capture_part: own })
    assert.notStrictEqual(questionCoveredOf(other), questionCoveredOf(matchResult()))
    assert.deepEqual(foundFor(other, '144'), other)
    assert.deepEqual(foundFor(other, undefined), matchResult(), 'Capture has moved on')
  })

  function identifying(identity: MatchStanding['identity']): MatchStanding {
    const outcome = outcomeRecord(LOT, 1n, { kind: 'identify' }, IDENTIFY_MODES)
    return {
      identity,
      outcome: { outcome, covered: coveredOf(matchResult()), targetPartPk: null },
    }
  }

  test('a kept choice’s Images follows what its Part’s read says of its picture', () => {
    const waiting = { stage: 'images', mode: 'waiting' } as const
    const stock = (part_image: boolean) => ({ stage: 'images', mode: 'stock', part_image }) as const
    const kept = (images: MatchOutcomeDto['images'], chosen = true): MatchStanding => {
      const standing = decided('add_stock', '[]')
      const { basis, research } = standing.outcome!.outcome
      const outcome = outcomeRecord(LOT, 2n, basis, { research, images })
      return { ...standing, outcome: { ...standing.outcome!, outcome, chosen } }
    }
    const read = (has_image: boolean, pk = '144', state: 'inactive' | 'gone' = 'inactive') => ({
      capture_part: { pk, name: '10k', has_image, state },
    })
    assert.deepEqual(chosenImages(kept(waiting), read(true)), stock(false))
    assert.deepEqual(chosenImages(kept(waiting), read(false)), stock(true))
    assert.deepEqual(chosenImages(kept(stock(false)), read(false)), stock(true))
    assert.isUndefined(chosenImages(kept(stock(false)), read(true)), 'nothing changed')
    assert.isUndefined(chosenImages(kept(waiting), {}), 'it wasn’t read')
    assert.isUndefined(chosenImages(kept(waiting), read(false, '144', 'gone')), 'it is gone')
    assert.isUndefined(chosenImages(kept(waiting), read(true, '145')), 'another Part')
    assert.isUndefined(chosenImages(kept(waiting, false), read(true)), 'an answer, not a choice')
  })

  test('decisions set the modes: add stock, fill what is missing, new Part and already imported', () => {
    assert.deepEqual(decisionModes('add_stock', partCandidate()), {
      research: { stage: 'research', mode: 'skipped' },
      images: { stage: 'images', mode: 'stock', part_image: false },
    })
    // Only the Part image missing: Research is skipped, Images takes the Part image too.
    const imageOnly = partCandidate({
      part: { pk: '144', name: 'R', has_image: false },
      missing: [{ kind: 'part_image' }],
    })
    assert.deepEqual(decisionModes('fill_gaps', imageOnly), {
      research: { stage: 'research', mode: 'skipped' },
      images: { stage: 'images', mode: 'stock', part_image: true },
    })
    const gaps = partCandidate({
      missing: [{ kind: 'datasheet' }, { kind: 'parameter', template: '202' }],
    })
    assert.deepEqual(decisionModes('fill_gaps', gaps).research, {
      stage: 'research',
      mode: 'gaps',
      fields: ['datasheet', 'parameters'],
    })
    assert.deepEqual(decisionModes('new_part', undefined), {
      research: { stage: 'research', mode: 'full' },
      images: { stage: 'images', mode: 'full' },
    })
    assert.strictEqual(decisionModes('already_imported', undefined).images.mode, 'skipped')
  })

  test('settling follows the rules: equivalent results keep, a lost target asks, a clear one clears', () => {
    const found = matchResult({ candidates: [partCandidate()], verdict: 'exact' })
    const covered = coveredOf(found)
    assert.deepEqual(nextStep(found, decided('add_stock', covered)), { kind: 'keep' })
    // New stock with the lot's batch code is a change the decision didn't cover.
    const withStock = matchResult({
      candidates: [partCandidate({ stock: [{ pk: '9001', batch: '2407', quantity: '500' }] })],
    })
    assert.deepEqual(nextStep(withStock, decided('add_stock', covered)), {
      kind: 'question',
      questionKind: 'candidates',
    })
    assert.deepEqual(nextStep(matchResult(), decided('add_stock', covered)), {
      kind: 'question',
      questionKind: 'target_lost',
    })
    assert.deepEqual(nextStep(matchResult(), decided('new_part', covered)), { kind: 'keep' })
    const none: MatchStanding = { identity: { kind: 'examine', proposal_id: PROPOSAL } }
    assert.deepEqual(nextStep(matchResult(), none), { kind: 'clear' })
    assert.deepEqual(nextStep(matchResult({ searched: 'unavailable' }), none), {
      kind: 'unavailable',
    })
    assert.deepEqual(nextStep(matchResult({ contribution: { readable: false } }), none), {
      kind: 'question',
      questionKind: 'contribution',
    })
    // An operator's lot with nothing strong is asked about; an Examine lot without a key is
    // identified by Research first.
    const weak = matchResult({ searched: 'local_only', keys: [{ kind: 'mpn', mpn: '1N4148' }] })
    assert.deepEqual(nextStep(weak, { identity: { kind: 'operator', revision: '1' } }), {
      kind: 'question',
      questionKind: 'unresolved',
    })
    assert.deepEqual(nextStep(weak, none), { kind: 'identify' })
    // A question already open on the same candidates is kept.
    assert.deepEqual(
      nextStep(found, {
        ...none,
        openQuestion: { kind: 'candidates', covered: questionCoveredOf(found) },
      }),
      {
        kind: 'keep_question',
      },
    )
  })

  test('a Part that stops being purchaseable asks afresh, and keeps a decision made', () => {
    const before = matchResult({ candidates: [partCandidate()], verdict: 'exact' })
    const after = matchResult({
      candidates: [partCandidate({ company_parts_apply: false })],
      verdict: 'exact',
    })
    assert.notStrictEqual(questionCoveredOf(after), questionCoveredOf(before))
    assert.strictEqual(coveredOf(after), coveredOf(before))
  })

  test('a lost target stays asked about, weak operator keys ask, and a new identity re-clears', () => {
    const found = matchResult({ candidates: [partCandidate()], verdict: 'exact' })
    const added = decided('add_stock', coveredOf(found)).outcome!.outcome
    // A question opened after add stock leaves the decision recorded but not in force.
    const asking: MatchStanding = {
      identity: { kind: 'examine', proposal_id: PROPOSAL },
      recorded: { outcome: added, covered: '[]' },
      openQuestion: { kind: 'target_lost', covered: questionCoveredOf(matchResult()) },
    }
    assert.deepEqual(nextStep(matchResult(), asking), { kind: 'keep_question' })
    const operator = { kind: 'operator' as const, revision: '2' }
    const clearOutcome = outcomeRecord(
      LOT,
      1n,
      { kind: 'clear' },
      decisionModes('new_part', undefined),
    )
    const cleared: MatchStanding = {
      identity: operator,
      outcome: { outcome: clearOutcome, covered: coveredOf(matchResult()), targetPartPk: null },
    }
    const weak = matchResult({ searched: 'local_only', keys: [{ kind: 'mpn', mpn: '1N4148' }] })
    assert.deepEqual(nextStep(weak, cleared), { kind: 'question', questionKind: 'unresolved' })
    // The outcome stands for the identity it was decided for.
    assert.deepEqual(nextStep(matchResult(), cleared), { kind: 'keep' })
    // Under a new identity no outcome carries over: it is decided afresh, a decision included.
    const renewed: MatchStanding = {
      identity: operator,
      recorded: { outcome: clearOutcome, covered: '[]' },
    }
    assert.deepEqual(nextStep(matchResult(), renewed), { kind: 'clear' })
    assert.deepEqual(
      nextStep(found, { identity: operator, recorded: { outcome: added, covered: '[]' } }),
      {
        kind: 'question',
        questionKind: 'candidates',
      },
    )
  })

  test('what a Part lacks is part of what a decision covers', () => {
    const imageless = matchResult({
      candidates: [
        partCandidate({
          part: { pk: '144', name: 'R', has_image: false },
          missing: [{ kind: 'part_image' }],
        }),
      ],
    })
    assert.notStrictEqual(
      coveredOf(imageless),
      coveredOf(matchResult({ candidates: [partCandidate()] })),
    )
    // A missing supplier Part alone sets no mode, so it doesn't change what is covered.
    assert.strictEqual(
      coveredOf(
        matchResult({ candidates: [partCandidate({ missing: [{ kind: 'supplier_part' }] })] }),
      ),
      coveredOf(matchResult({ candidates: [partCandidate()] })),
    )
  })

  test('identify mode: a weak-key lot is identified, then cleared, asked about or kept', () => {
    const weak = matchResult({ searched: 'local_only', keys: [] })
    const base = { kind: 'examine' as const, proposal_id: PROPOSAL }
    const amended = { ...base, amendments: [LOT] }
    // A replacing amendment's question isn't settled away by a search, even a clear one.
    assert.deepEqual(
      nextStep(matchResult(), {
        identity: base,
        openQuestion: {
          kind: 'conflict',
          covered: questionCoveredOf(matchResult()),
          identity: base,
          amendment: 'current',
        },
      }),
      { kind: 'keep_question' },
    )
    // Once Examine's identity is another one, the new identity is searched afresh.
    assert.deepEqual(
      nextStep(matchResult(), {
        identity: { kind: 'examine', proposal_id: LOT },
        openQuestion: {
          kind: 'conflict',
          covered: questionCoveredOf(matchResult()),
          identity: base,
          amendment: 'current',
        },
      }),
      { kind: 'clear' },
    )
    // A contribution hit is asked about before any identification.
    assert.deepEqual(
      nextStep(matchResult({ searched: 'local_only', contribution: { readable: false } }), {
        identity: base,
      }),
      {
        kind: 'question',
        questionKind: 'contribution',
      },
    )
    // The same identity searched again stays in identify mode.
    assert.deepEqual(nextStep(weak, identifying(base)), { kind: 'keep' })
    // An amendment that still leaves nothing to search with is the operator's to decide.
    assert.deepEqual(nextStep(weak, identifying(amended)), {
      kind: 'question',
      questionKind: 'unresolved',
    })
    // Searched on the identified keys: nothing found is a clear verdict, a candidate asks.
    assert.deepEqual(nextStep(matchResult(), identifying(amended)), { kind: 'clear' })
    assert.deepEqual(
      nextStep(matchResult({ candidates: [partCandidate()] }), identifying(amended)),
      {
        kind: 'question',
        questionKind: 'candidates',
      },
    )
  })

  test('the verdict is a duplicate, then an exact Part, then anything found', () => {
    const possible = partCandidate({ verdict: 'possible' })

    assert.strictEqual(verdictOf([], undefined), 'none')
    assert.strictEqual(verdictOf([lotCandidate], undefined), 'possible')
    assert.strictEqual(verdictOf([possible, partCandidate()], undefined), 'exact')
    assert.strictEqual(
      verdictOf([partCandidate(), partCandidate({ verdict: 'duplicate' })], undefined),
      'duplicate',
    )
    assert.strictEqual(verdictOf([], { readable: false }), 'duplicate')
  })

  test('a question is asked again when a figure it shows changes, though a decision would stand', () => {
    const stock = (quantity: string) =>
      matchResult({
        candidates: [partCandidate({ stock: [{ pk: '9001', batch: '2407', quantity }] })],
      })

    assert.strictEqual(coveredOf(stock('500')), coveredOf(stock('400')))
    assert.notStrictEqual(questionCoveredOf(stock('500')), questionCoveredOf(stock('400')))
    // The order candidates came in says nothing.
    const both = [partCandidate(), lotCandidate]
    assert.strictEqual(
      questionCoveredOf(matchResult({ candidates: both })),
      questionCoveredOf(matchResult({ candidates: [...both].reverse() })),
    )
  })

  test('only add stock and fill gaps bind a lot to an existing Part', () => {
    const outcome = (basis: Parameters<typeof outcomeRecord>[2], targetPartPk: string | null) => {
      const decision = basis.kind === 'decision' ? basis.decision : 'new_part'
      return {
        outcome: outcomeRecord(LOT, 1n, basis, decisionModes(decision, partCandidate())),
        targetPartPk,
      }
    }
    const added = outcome({ kind: 'decision', decision: 'add_stock' }, '144')
    const fresh = outcome({ kind: 'decision', decision: 'new_part' }, null)
    const left = outcome({ kind: 'decision', decision: 'already_imported' }, null)
    const clear = outcome({ kind: 'clear' }, null)

    assert.deepEqual([added, fresh, left, clear, undefined].map(outcomeTarget), [
      '144',
      null,
      null,
      null,
      null,
    ])
    assert.deepEqual(
      [added, fresh, clear].map((outcome) => decidedTarget(outcome, ['144'])),
      [{ kind: 'existing', pk: '144' }, { kind: 'new_part', declined: ['144'] }, { kind: 'clear' }],
    )
    // A lot left out may be bound to anything.
    assert.deepEqual(
      [added, left, clear].map((item) => checksTarget(item.outcome)),
      [true, false, true],
    )
  })

  test('a target the operator changed in Capture is decided afresh', () => {
    const found = matchResult({ candidates: [partCandidate()] })
    const standing = decided('add_stock', coveredOf(found))

    assert.deepEqual(nextStep(found, { ...standing, captureTarget: '144' }), { kind: 'keep' })
    for (const captureTarget of ['145', null]) {
      assert.deepEqual(nextStep(found, { ...standing, captureTarget }), {
        kind: 'question',
        questionKind: 'candidates',
      })
    }
    // Bound to an existing Part before anything was decided, with nothing found.
    assert.deepEqual(
      nextStep(matchResult(), { identity: standing.identity, captureTarget: '145' }),
      { kind: 'question', questionKind: 'target_lost' },
    )
  })

  test("the operator's own chosen Part stands while Capture still selects it", () => {
    const standing = decided('add_stock', coveredOf(matchResult()))
    const outcome = { ...standing.outcome!, chosen: true }

    assert.deepEqual(nextStep(matchResult(), { ...standing, outcome, captureTarget: '144' }), {
      kind: 'keep',
    })
    // Even a lot with nothing to search by isn't asked what it is.
    const unsearchable = matchResult({ searched: 'local_only', keys: [] })
    assert.deepEqual(
      nextStep(unsearchable, {
        identity: { kind: 'operator', revision: '1' },
        outcome: { ...outcome, covered: coveredOf(unsearchable) },
        captureTarget: '144',
      }),
      { kind: 'keep' },
    )
    // Changed since, it was their change, so losing it isn't asked about.
    assert.deepEqual(
      nextStep(matchResult(), {
        identity: standing.identity,
        recorded: { outcome: outcome.outcome, covered: '[]', chosen: true },
        captureTarget: null,
      }),
      { kind: 'clear' },
    )
  })

  test('a lot already left out as imported stays out while the hit is the same', () => {
    const found = matchResult({ contribution: { readable: false } })
    const outcome = {
      outcome: outcomeRecord(
        LOT,
        1n,
        { kind: 'decision', decision: 'already_imported' },
        decisionModes('already_imported', undefined),
      ),
      covered: coveredOf(found),
      targetPartPk: null,
    }
    const identity = { kind: 'examine' as const, proposal_id: PROPOSAL }

    assert.deepEqual(nextStep(found, { identity, outcome }), { kind: 'keep' })
    assert.deepEqual(nextStep(found, { identity, outcome: { ...outcome, covered: '[]' } }), {
      kind: 'question',
      questionKind: 'contribution',
    })
  })

  test('an open question asked for another identity is asked again', () => {
    const found = matchResult({ candidates: [partCandidate()] })
    const openQuestion = {
      kind: 'candidates' as const,
      covered: questionCoveredOf(found),
      pinned: false,
    }

    assert.deepEqual(
      nextStep(found, { identity: { kind: 'examine', proposal_id: PROPOSAL }, openQuestion }),
      { kind: 'question', questionKind: 'candidates' },
    )
  })

  test('a question whose amendment went stale is never kept, whatever the search finds', () => {
    const identity = { kind: 'operator' as const, revision: '1' }
    const found = matchResult({ searched: 'local_only', keys: [] })
    const asked = (amendment: 'current' | 'stale' | undefined) =>
      nextStep(found, {
        identity,
        openQuestion: {
          kind: 'unresolved',
          covered: questionCoveredOf(found),
          identity,
          ...(amendment ? { amendment } : {}),
        },
      })

    assert.deepEqual(asked(undefined), { kind: 'keep_question' })
    assert.deepEqual(asked('current'), { kind: 'keep_question' })
    assert.deepEqual(asked('stale'), { kind: 'question', questionKind: 'unresolved' })
  })

  test("an amendment's question lapses once the lot is searched under another Capture binding", () => {
    const identity = { kind: 'examine' as const, proposal_id: PROPOSAL }
    const asked = (bindingHeld: boolean) =>
      nextStep(matchResult(), {
        identity,
        openQuestion: {
          kind: 'conflict',
          covered: questionCoveredOf(matchResult()),
          identity,
          amendment: 'current',
          bindingHeld,
        },
      })

    assert.deepEqual(asked(true), { kind: 'keep_question' })
    assert.deepEqual(asked(false), { kind: 'clear' })
  })

  test('a question asked for the same identity is asked again once the lot is searched under another Capture binding', () => {
    const identity = { kind: 'examine' as const, proposal_id: PROPOSAL, amendments: [LOT] }
    const found = matchResult({ searched: 'local_only', keys: [] })
    const asked = (bindingHeld: boolean) =>
      nextStep(found, {
        identity,
        openQuestion: { kind: 'unresolved', covered: questionCoveredOf(found), bindingHeld },
      })

    assert.deepEqual(asked(true), { kind: 'keep_question' })
    assert.deepEqual(asked(false), { kind: 'question', questionKind: 'unresolved' })
  })

  test('an outcome whose modes do not fit its basis is refused', () => {
    assert.throws(() => outcomeRecord(LOT, 1n, { kind: 'clear' }, IDENTIFY_MODES))
    assert.throws(() =>
      outcomeRecord(LOT, 1n, { kind: 'identify' }, decisionModes('new_part', undefined)),
    )
  })
})
