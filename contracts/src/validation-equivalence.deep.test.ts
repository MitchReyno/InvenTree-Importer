import { selectedProfile } from '@invimport/test-kit'
import { assert, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import type { ValidateFunction } from 'ajv/dist/2020.js'
import { schemas, validationIssues } from './index.ts'
import { copyValidationIssues, listableInFull } from './validation-issues.ts'
import { sharedValidationSchemas } from './validation-schemas.ts'
import { ajv, corpus, rejects } from '../tests/support/schema-corpus.ts'
import type { Json, SchemaNode } from '../tests/support/schema-corpus.ts'

// Deep: compiles every contract's inlined schema, too slow for the local loop. `test:deep` runs it.

/**
 * The `deep` profile compares the whole corpus. The others compare every sample, so every union
 * branch, every edit of a contract's first sample, and one in this many of the other edits.
 */
const WHOLE_CORPUS = selectedProfile() === 'deep'
const EDIT_STEP = WHOLE_CORPUS ? 1 : 101
/** Well under what each run compares, about 1.4 million and 118,000, so a shrunken corpus fails. */
const LEAST_COMPARED = WHOLE_CORPUS ? 1_000_000 : 80_000
/** The same for refusals whose issue lists are compared: about 24,000 and 700. */
const LEAST_REFUSALS_LISTED = WHOLE_CORPUS ? 15_000 : 500

/**
 * Issue lists come from the inlined schema by construction, so they are compared for contracts
 * where a shared schema would report differently and for the production callers'.
 */
const ISSUE_CONTRACTS = new Set<string>([
  'RevisionChange',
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

const rewritten = sharedValidationSchemas(schemas)
const rewrittenAjv = ajv()
for (const schema of rewritten.shared) {
  rewrittenAjv.addSchema(schema)
}
const fixture = JSON.parse(
  readFileSync(new URL('../tests/fixtures/capture-snapshot.json', import.meta.url), 'utf8'),
) as Json

let comparedInAll = 0
let refusalsListedInAll = 0

// A case for each contract, so none shares another's deadline.
test.for(Object.keys(schemas) as (keyof typeof schemas)[])(
  'validate and validationIssues treat %s exactly as its inlined schema does',
  (name) => {
    // An instance keeps the code it compiles, and one for every contract nears V8's limit for code.
    const inlined: ValidateFunction = ajv().compile(schemas[name])
    // A contract the rewrite leaves out has no shared form; production compiles it apart.
    const fromShared = Object.hasOwn(rewritten.schemas, name)
      ? rewrittenAjv.compile(rewritten.schemas[name] as SchemaNode)
      : inlined
    const comparesIssues = ISSUE_CONTRACTS.has(name)
    const listing = comparesIssues ? ajv({ allErrors: true }).compile(schemas[name]) : inlined
    const unreached = new Set(
      REQUIRED_ACCEPTED.filter(([contract]) => contract === name).map(([, feature]) => feature),
    )

    let compared = 0
    let acceptedValues = 0
    let refusalsListed = 0
    for (const value of corpus(schemas[name], fixture, (value) => inlined(value), EDIT_STEP)) {
      const accepted = inlined(value)
      // Built only on a mismatch: serialising every value would dominate the test's time.
      const label = () => `${name} for ${JSON.stringify(value).slice(0, 200)}`
      if (fromShared(value) !== accepted) {
        assert.fail(`shared result differs: ${label()}`)
      }
      if (rejects(name, value) === accepted) {
        assert.fail(`validate differs: ${label()}`)
      }
      if (comparesIssues && compared % ISSUE_SAMPLE === 0) {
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
        refusalsListed += accepted ? 0 : 1
      }
      if (accepted) {
        acceptedValues += 1
        for (const feature of unreached) {
          if (JSON.stringify(value).includes(feature)) {
            unreached.delete(feature)
          }
        }
      }
      compared += 1
    }
    comparedInAll += compared
    refusalsListedInAll += refusalsListed
    // A wrong reference could otherwise hide behind rejections.
    assert.isAbove(acceptedValues, 0, 'no accepted value')
    // A shared reference in these branches is only checked by a valid payload that reaches it.
    assert.deepEqual([...unreached], [])
    if (comparesIssues) {
      assert.isAbove(refusalsListed, 0, 'no refusal had its issues compared')
    }
  },
)

test('the contracts together compare as many values as the profile should', () => {
  assert.isAbove(comparedInAll, LEAST_COMPARED)
  assert.isAbove(refusalsListedInAll, LEAST_REFUSALS_LISTED)
})

test('every contract named for a closer check is registered', () => {
  const named = [...ISSUE_CONTRACTS, ...REQUIRED_ACCEPTED.map(([contract]) => contract)]
  assert.deepEqual(
    named.filter((name) => !Object.hasOwn(schemas, name)),
    [],
  )
})

test('every contract lists the faults of a refused value', () => {
  // The listing validators compile on a contract's first refusal, which costs too much for `test`.
  for (const name of Object.keys(schemas) as (keyof typeof schemas)[]) {
    assert.isNotEmpty(validationIssues(name, undefined), name)
  }
})
