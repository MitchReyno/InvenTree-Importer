import { assert, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import type { ValidateFunction } from 'ajv/dist/2020.js'
import { schemas, validationIssues } from './index.ts'
import { copyValidationIssues, listableInFull } from './validation-issues.ts'
import { sharedValidationSchemas } from './validation-schemas.ts'
import { ajv, corpus, rejects } from '../tests/support/schema-corpus.ts'
import type { Json, SchemaNode } from '../tests/support/schema-corpus.ts'

// Deep: compares every contract over its generated corpus, too slow for the local loop.
// `test:deep` runs it, and the required contracts job runs both commands.
/**
 * Issue lists come from the inlined schema by construction, so they are compared for contracts
 * where a shared schema would report differently and for the production callers'.
 */
const ISSUE_CONTRACTS = new Set<string>([
  'RevisionChange',
  'SessionProposeArgs',
  'SessionStageProposeArgs',
  'SessionReadGuideArgs',
  'AgentSessionQuery',
  'AgentSessionCursor',
  'AgentCatalogModel',
  'CaptureSnapshot',
  'ProcessingInputV7',
])

/** Listing every fault costs far more than checking, so issues are compared for one value in this many. */
const ISSUE_SAMPLE = 5

/**
 * Accepted payloads each contract must include, for branches a wrong reference could otherwise
 * hide in: a `question` on attention items, and an NSN match on a candidate.
 */
const REQUIRED_ACCEPTED: [string, string][] = [
  ['AttentionItem', '"question":{'],
  ['BatchAttention', '"question":{'],
  ['MatchCandidate', '5962-01-123-4567'],
  // An unreadable contribution, whose flipped form must be refused.
  ['BatchMatch', '"readable":false'],
  // A populated activity, so its entry references are checked.
  ['BatchActivity', '"id":"outbox:'],
  // A crop region, whose numeric bounds a wrong reference would change.
  ['MediaEdit', '"kind":"select_images"'],
  // The at-least-one-field rule beside the facts' properties, and a field not determined.
  ['ExamineFactsV1', '"determined":false'],
  // An MPN with the evidence its dependency requires.
  ['ResearchIdentityV1', '"mpn_evidence":{'],
]

test('validate and validationIssues behave exactly as validators compiled from the inlined schemas', () => {
  const rewritten = sharedValidationSchemas(schemas)
  const rewrittenAjv = ajv()
  for (const schema of rewritten.shared) {
    rewrittenAjv.addSchema(schema)
  }
  const fixture = JSON.parse(
    readFileSync(
      new URL('../tests/fixtures/legacy-capture-snapshot.json', import.meta.url),
      'utf8',
    ),
  ) as Json

  let compared = 0
  let issueValues = 0
  const withAcceptedSample = new Set<string>()
  const acceptedWithFeature = new Set<string>()
  for (const name of Object.keys(schemas) as (keyof typeof schemas)[]) {
    // An instance keeps the code it compiles, and one for every contract nears V8's limit for code.
    const inlined: ValidateFunction = ajv().compile(schemas[name])
    // A contract the rewrite leaves out has no shared form; production compiles it apart.
    const fromShared = Object.hasOwn(rewritten.schemas, name)
      ? rewrittenAjv.compile(rewritten.schemas[name] as SchemaNode)
      : inlined
    const listing = ISSUE_CONTRACTS.has(name)
      ? ajv({ allErrors: true }).compile(schemas[name])
      : inlined
    for (const value of corpus(schemas[name], fixture, (value) => inlined(value))) {
      const accepted = inlined(value)
      // Built only on a mismatch: serialising every value would dominate the test's time.
      const label = () => `${name} for ${JSON.stringify(value).slice(0, 200)}`
      if (fromShared(value) !== accepted) {
        assert.fail(`shared result differs: ${label()}`)
      }
      if (rejects(name, value) === accepted) {
        assert.fail(`validate differs: ${label()}`)
      }
      if (ISSUE_CONTRACTS.has(name) && compared % ISSUE_SAMPLE === 0) {
        const reported = listableInFull(value) ? listing : inlined
        reported(value)
        const expectedIssues = accepted
          ? []
          : copyValidationIssues(schemas[name], reported.errors ?? [], value)
        const issues = validationIssues(name, value)
        if ((issues.length === 0) !== accepted) {
          assert.fail(`a refusal names no fault: ${label()}`)
        }
        if (!isDeepStrictEqual(issues, expectedIssues)) {
          assert.deepEqual(issues, expectedIssues, `issues: ${label()}`)
        }
        issueValues += 1
      }
      if (accepted) {
        withAcceptedSample.add(name)
        for (const [contract, feature] of REQUIRED_ACCEPTED) {
          if (contract === name && JSON.stringify(value).includes(feature)) {
            acceptedWithFeature.add(`${contract} ${feature}`)
          }
        }
      }
      compared += 1
    }
  }
  assert.ok(compared > 100_000, `compared ${compared} values`)
  assert.ok(issueValues > 1_000, `compared issues for ${issueValues} values`)
  // A shared reference in these branches is only checked by a valid payload that reaches it.
  assert.deepEqual(
    REQUIRED_ACCEPTED.map(([contract, feature]) => `${contract} ${feature}`).filter(
      (required) => !acceptedWithFeature.has(required),
    ),
    [],
  )
  // Every contract must see an accepted value, so a wrong reference cannot hide behind rejections.
  assert.deepEqual(
    Object.keys(schemas).filter((name) => !withAcceptedSample.has(name)),
    [],
  )
})

test('every contract lists the faults of a refused value', () => {
  // The listing validators compile on a contract's first refusal, which costs too much for `test`.
  for (const name of Object.keys(schemas) as (keyof typeof schemas)[]) {
    assert.isNotEmpty(validationIssues(name, undefined), name)
  }
})
