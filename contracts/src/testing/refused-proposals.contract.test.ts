import { assert, test } from 'vitest'
import { validate, validationIssues } from '../index.ts'
import { TEST_IDS } from './ids.ts'
import { followRefusal, refusedProposals, type KnownSources } from './refused-proposals.ts'

const known: KnownSources = {
  lotId: TEST_IDS.lot,
  observationSetVersion: '1',
  observation: { id: TEST_IDS.observation, revision: '2' },
  photo: {
    evidenceId: TEST_IDS.evidence,
    versionId: TEST_IDS.version,
    sha256: 'c'.repeat(64),
  },
  maker: 'Motorola',
}
const [identity, facts, counted, uncounted] = refusedProposals(known)
const issuesOf = (args: unknown) => validationIssues('SessionStageProposeArgs', args)
const named = (args: unknown) => issuesOf(args).map((issue) => `${issue.path} ${issue.rule}`)

test('an identity’s first refusal names its own faults and no other output’s fields', () => {
  assert.deepEqual(named(identity), [
    '/proposal/relies_on/sources/1/revision required',
    '/proposal/sources minItems',
    '/proposal/markings/0/observation_id required',
    '/proposal/markings/0 additionalProperties',
    '/proposal/markings/0/text type',
    '/proposal/candidates/0 additionalProperties',
    '/proposal/maker/name required',
    '/proposal/maker additionalProperties',
  ])
})

test('a facts record is told only what a facts record lacks', () => {
  assert.deepEqual(named(facts), [
    '/proposal/sources minItems',
    '/proposal/quantity/value type',
    '/proposal/nos_signals type',
  ])
})

test('a photo named by version alone is asked for the rest of that reference', () => {
  assert.deepEqual(named(uncounted).slice(0, 4), [
    '/proposal/relies_on/sources/1/evidence_id required',
    '/proposal/relies_on/sources/1/sha256 required',
    '/proposal/sources/0/evidence_id required',
    '/proposal/sources/0/sha256 required',
  ])
  // The field an identity never carries is asked for by neither, and refused when it is there.
  assert.ok(!named(uncounted).some((issue) => issue.includes('quantity')))
  assert.strictEqual(named(counted)[0], '/proposal additionalProperties')
  assert.ok(!issuesOf(counted)[0].reason.includes('quantity'))
})

test('following each refusal to the letter reaches an accepted proposal', () => {
  for (const [index, sent] of refusedProposals(known).entries()) {
    let args = sent
    let rounds = 0
    for (let issues = issuesOf(args); issues.length; issues = issuesOf(args)) {
      rounds += 1
      assert.ok(rounds <= 5, `proposal ${index} is still refused: ${JSON.stringify(issues)}`)
      args = followRefusal(args, issues, known)
    }
    validate('SessionStageProposeArgs', args)
    assert.strictEqual(args.proposal.schema_version, sent.proposal.schema_version)
  }
})

test('a refusal nothing the session read can answer fails the follower', () => {
  const ask = (rule: string, reason = '') => [{ path: '/proposal/note', rule, reason }]
  assert.throws(() => followRefusal(identity, ask('required'), known), /asks for note/)
  assert.throws(() => followRefusal(identity, ask('additionalProperties'), known), /which fields/)
  assert.throws(() => followRefusal(identity, ask('pattern'), known), /no correction for pattern/)
  assert.throws(() => followRefusal(identity, ask('type', 'Use: null.'), known), /a null/)
})
