import type {
  MatchBindingDto,
  MatchIdentityDto,
  MatchOutcomeDto,
  SealedMatchDto,
} from '@invimport/contracts'
import { canonicalRecord } from '@invimport/contracts/json'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import { fakeTables, type Row } from '#test/support/fake-tables.ts'
import { LOT, PROPOSAL, partCandidate, UNBOUND } from '#test/support/match-results.ts'
import { matchGate } from './gate.service.ts'
import { decisionModes, IDENTIFY_MODES, outcomeRecord } from './outcome.ts'
import { sealedMatchFor } from '#/processing/match-outcome.ts'

const [AMENDMENT, NOTE] = [testId('b', 2), testId('b', 3)]
const KEYS = sha256('keys')
const CLEAR = outcomeRecord(LOT, 1n, { kind: 'clear' }, decisionModes('new_part', undefined))
const BOUND: MatchBindingDto = { ...UNBOUND, part_pk: '144' }

interface Setup {
  match?: Row
  identity?: Partial<MatchIdentityDto>
  outcome?: MatchOutcomeDto | null
  /** The binding Capture gives the lot now. */
  binding?: MatchBindingDto
  /** Proposals that went stale, or were published under an outcome the lot has left. */
  stale?: string[]
  moved?: string[]
  /** Research's identity work waits to be applied. */
  working?: boolean
  /** A `match` notice of this outcome revision waits for the session. */
  noticed?: string
  /** The keys the latest settled search had. */
  searched?: Buffer
}

/** A lot whose first search found nothing, so both its stages may run, with `setup` changed. */
async function gate(
  { match, identity, outcome = CLEAR, binding = UNBOUND, stale = [], moved = [], ...setup }: Setup,
  stage: 'research' | 'images' = 'research',
  sealed?: SealedMatchDto,
  work?: Parameters<typeof matchGate>[4],
) {
  const bytes = Buffer.from(canonicalRecord(outcome ?? {}))
  const { pool } = fakeTables(
    {
      processing_match: [
        {
          lot_id: LOT,
          batch_id: testId('c', 2),
          search_generation: '1',
          settled_generation: '1',
          outcome_revision: outcome ? outcome.revision : '0',
          state: 'clear',
          waits: [],
          identity_bytes: Buffer.from(
            canonicalRecord({ kind: 'examine', proposal_id: PROPOSAL, ...identity }),
          ),
          binding: UNBOUND,
          question_id: null,
          updated_at: '2026-01-01 00:00:00+00',
          identity_revision: '1',
          ...match,
        },
      ],
      // The session has acknowledged no mode
      processing_attempt_mode: [],
      processing_match_outcome: outcome
        ? [
            {
              lot_id: LOT,
              revision: outcome.revision,
              generation: '1',
              outcome_bytes: bytes,
              outcome_digest: sha256(bytes),
              target_part_pk: null,
              covered_bytes: Buffer.from('{}'),
              question_id: null,
              identity_revision: '1',
              keys_digest: KEYS,
              recorded_at: '2026-01-01 00:00:00+00',
            },
          ]
        : [],
    },
    [
      // `selectIdentityWorkPending`
      {
        match: 'FROM public.processing_identity_work w',
        reply: () => [{ pending: setup.working === true }],
      },
      // `selectReliesOnMovedOutcome`
      {
        match: 'WITH RECURSIVE relied(id)',
        reply: ([ids]) => [{ moved: (ids as string[]).some((id) => moved.includes(id)) }],
      },
      // `selectFailingProposals`
      {
        match: 'processing_proposal_stale',
        reply: ([, ids]) =>
          (ids as string[]).filter((id) => stale.includes(id)).map((id) => ({ root: id, id })),
      },
      // `selectBinding` and `selectKeysDigest`
      { match: 'SELECT public.processing_match_binding($1)', reply: () => [{ binding }] },
      {
        match: 'SELECT keys_digest FROM public.processing_match_search',
        reply: () => [{ keys_digest: setup.searched ?? KEYS }],
      },
      // `selectPendingMatchItems`
      {
        match: "c.change->>'lot_id'=$2",
        reply: () =>
          setup.noticed
            ? [
                {
                  id: testId('6', 1),
                  seq: '1',
                  change: {
                    kind: 'match',
                    lot_id: LOT,
                    to: setup.noticed,
                    generation: '1',
                    identity_revision: '1',
                    mode: CLEAR.research,
                  },
                },
              ]
            : [],
      },
      // `selectDoubtfulIdentityBatch`: Examine doubted nothing
      { match: "bool_or(value.v ? 'undetermined')", reply: () => [] },
    ],
  )
  const answer = await matchGate(await pool.connect(), LOT, stage, sealed, work)
  return answer.allowed ? 'allowed' : answer.reason
}

describe('gate.service', () => {
  test('a settled lot’s stages may run, though the Research that gave a note went stale', async () => {
    assert.strictEqual(await gate({}), 'allowed')
    assert.strictEqual(await gate({}, 'images'), 'allowed')
    assert.strictEqual(
      await gate({ identity: { notes: [NOTE] }, stale: [NOTE], moved: [NOTE] }),
      'allowed',
    )
  })

  test('nothing runs while a search, or Research’s work on the identity, is pending', async () => {
    assert.strictEqual(await gate({ match: { search_generation: '2' } }), 'searching')
    assert.strictEqual(await gate({ working: true }), 'searching')
  })

  test('a stage waits while Match asks, holds the lot or holds that stage', async () => {
    assert.strictEqual(await gate({ match: { state: 'question' } }), 'held')
    assert.strictEqual(await gate({ match: { state: 'held' } }), 'held')
    assert.strictEqual(await gate({ match: { waits: ['images'] } }, 'images'), 'held')
    assert.strictEqual(await gate({ match: { waits: ['images'] } }), 'allowed')
    assert.strictEqual(await gate({ outcome: null }), 'held')
  })

  test('an amendment that is stale, or moved on from, holds the lot', async () => {
    const identity = { amendments: [AMENDMENT] }

    assert.strictEqual(await gate({ identity }), 'allowed')
    assert.strictEqual(await gate({ identity, stale: [AMENDMENT] }), 'held')
    assert.strictEqual(await gate({ identity, moved: [AMENDMENT] }), 'held')
  })

  test('an outcome counts only for the binding, identity and keys it was decided for', async () => {
    assert.strictEqual(await gate({ binding: BOUND }), 'binding_changed')
    assert.strictEqual(await gate({ match: { identity_revision: '2' } }), 'identity_changed')
    assert.strictEqual(await gate({ searched: sha256('other keys') }), 'identity_changed')
  })

  test('a stage the outcome skips does not run', async () => {
    const outcome = outcomeRecord(
      LOT,
      1n,
      { kind: 'decision', decision: 'add_stock' },
      decisionModes('add_stock', partCandidate()),
    )

    assert.strictEqual(await gate({ outcome }), 'skipped')
    assert.strictEqual(await gate({ outcome }, 'images'), 'allowed')
  })

  test('Images waits while Research identifies the lot', async () => {
    const outcome = outcomeRecord(LOT, 1n, { kind: 'identify' }, IDENTIFY_MODES)

    assert.strictEqual(await gate({ outcome }), 'allowed')
    assert.strictEqual(await gate({ outcome }, 'images'), 'held')
  })

  test('sealed work runs only under the outcome and binding it was sealed with', async () => {
    const sealed = sealedMatchFor(CLEAR, 'research', UNBOUND)
    const later = outcomeRecord(LOT, 2n, { kind: 'clear' }, decisionModes('new_part', undefined))

    assert.strictEqual(await gate({}, 'research', sealed), 'allowed')
    assert.strictEqual(await gate({ outcome: later }, 'research', sealed), 'outcome_changed')
    assert.strictEqual(
      await gate({}, 'research', sealedMatchFor(CLEAR, 'research', BOUND)),
      'binding_changed',
    )
    assert.strictEqual(
      await gate({}, 'research', sealedMatchFor(null, 'research')),
      'outcome_changed',
    )
  })

  test('a session behind the outcome goes on once a notice of it waits, if its binding may', async () => {
    const work = { attemptId: testId('a', 1), lineageId: testId('e', 1) }
    const later = (decision: 'clear' | 'new_part') =>
      outcomeRecord(
        LOT,
        2n,
        decision === 'clear' ? { kind: 'clear' } : { kind: 'decision', decision },
        decisionModes('new_part', undefined),
      )
    const sealed = sealedMatchFor(CLEAR, 'research', UNBOUND)
    const resume = (setup: Setup) => gate(setup, 'research', sealed, work)
    // Match knows of the draft the lot is on now
    const draft = { ...UNBOUND, part_subject_id: testId('f', 1) }
    const drafted = { binding: draft, match: { binding: draft } }

    assert.strictEqual(await resume({ outcome: later('clear') }), 'outcome_changed')
    assert.strictEqual(await resume({ outcome: later('clear'), noticed: '1' }), 'outcome_changed')
    assert.strictEqual(await resume({ outcome: later('clear'), noticed: '2' }), 'allowed')
    // A New Part decision gives the lot a draft; no other outcome explains a new binding.
    assert.strictEqual(
      await resume({ outcome: later('new_part'), noticed: '2', ...drafted }),
      'allowed',
    )
    assert.strictEqual(
      await resume({ outcome: later('clear'), noticed: '2', ...drafted }),
      'binding_changed',
    )
  })

  test('a lot Match has never seen runs only work that sealed no Match state', async () => {
    const { pool } = fakeTables({ processing_match: [] })
    const client = await pool.connect()

    assert.deepEqual(await matchGate(client, LOT, 'research'), { allowed: true })
    assert.deepEqual(await matchGate(client, LOT, 'research', sealedMatchFor(null, 'research')), {
      allowed: false,
      reason: 'held',
    })
  })
})
