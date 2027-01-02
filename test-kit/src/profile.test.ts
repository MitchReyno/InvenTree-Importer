import { assert, expect, test } from 'vitest'

import {
  CI_COUNTS,
  DEEP_COUNTS,
  fullCorpus,
  runs,
  scaled,
  seedsFrom,
  selectedProfile,
} from './profile.ts'

test('TEST_PROFILE names the profile, whatever CI says', () => {
  assert.strictEqual(selectedProfile({ TEST_PROFILE: 'quick', CI: 'true' }), 'quick')
  assert.strictEqual(selectedProfile({ TEST_PROFILE: 'ci' }), 'ci')
  assert.strictEqual(selectedProfile({ TEST_PROFILE: 'deep' }), 'deep')
})

test('with no TEST_PROFILE, CI selects ci and its absence quick', () => {
  assert.strictEqual(selectedProfile({ CI: 'true' }), 'ci')
  assert.strictEqual(selectedProfile({ CI: '1', TEST_PROFILE: '' }), 'ci')
  assert.strictEqual(selectedProfile({}), 'quick')
  assert.strictEqual(selectedProfile({ CI: '' }), 'quick')
})

test('an unknown TEST_PROFILE fails rather than picking one', () => {
  for (const value of ['Quick', 'full', ' ci', 'deep ']) {
    expect(() => selectedProfile({ TEST_PROFILE: value })).toThrow(
      expect.objectContaining({
        message: `test_profile_unknown: TEST_PROFILE is "${value}", not quick, ci or deep`,
      }),
    )
  }
})

test('ci runs the pinned count, deep ten times it, quick about a tenth but at least five', () => {
  assert.strictEqual(scaled(3000, 'ci'), 3000)
  assert.strictEqual(scaled(3000, 'deep'), 30000)
  assert.strictEqual(scaled(3000, 'quick'), 300)
  assert.strictEqual(scaled(151, 'quick'), 16)
  assert.strictEqual(scaled(30, 'quick'), 5)
  // Quick never runs more than ci.
  assert.strictEqual(scaled(4, 'quick'), 4)
  assert.strictEqual(scaled(1, 'quick'), 1)
})

test('the ci table keeps the pinned counts of every harness', () => {
  assert.deepEqual(CI_COUNTS, {
    'intake/raw-output-property': 400,
    'intake/raw-output-property-fc': 400,
    'intake/fresh-batch-start': 5,
    'intake/turn-error': 3000,
    'intake/child-lifecycle': 2000,
    'intake/child-differential': 600,
    'intake/child-differential-production': 30,
    'intake/synthetic-lead': 150,
    'intake/synthetic-lead-fc': 150,
    'intake/continuation': 10,
    'intake/continuation-groups': 2,
    'intake/stock-line-sequence': 4,
    'intake/capture-stock-details': 250,
    'intake/capture-catalogue-drafts': 150,
    'intake/crashed-turns': 6,
    'intake/raw-output-storage': 1,
    'intake/raw-output-connection': 3,
    'intake/match-sweep-schedule': 400,
    'intake/match-identity': 160,
    'intake/facts-identity': 4,
    'intake/field-outcomes': 4,
    'intake/value-notices': 4,
    'intake/check-list-sequence': 12,
    'intake/catalogue-lookup': 6,
    'intake/sign-in-refresh': 60,
    'intake/access-checks': 60,
    'intake/claude-turns': 400,
    'intake/dispatch-wait': 10,
    'intake/brief-database-failures': 100,
    'intake/brief-inbox-reads': 30,
    'intake/attempt-watch': 60,
    'intake/lot-claim': 4,
    'intake/session-starts': 400,
    'intake/chat-handover': 6,
    'intake/examine-lead-evidence': 4,
    'intake/header-questions': 2,
    'intake/record-files-pass': 8,
    'intake/answers-sequence': 12,
    'intake/last-found-deleted': 200,
    'intake/gone-with-its-part': 200,
    'intake/released-rounds': 2,
    'intake/wanted-files': 2,
    'intake/stale-amendments': 4,
    'intake/answerable-questions': 6,
    'intake/operator-lot-questions': 6,
    'intake/operator-identifiers': 3,
    'intake/operator-corrections': 40,
    'intake/operator-identity': 250,
    'intake/kept-reads': 3000,
    'intake/dropped-finished-work': 4,
    'intake/finished-lot-notices': 4,
    'intake/stale-lots': 4,
    'intake/counting-outputs': 3,
    'intake/region-edits': 10,
    'intake/region-edits-stored': 10,
    'test-kit/cleanup-scope': 300,
    'contracts/sources-summary': 300,
    'contracts/confirmed-origins': 200,
    'contracts/lot-fields-levels': 300,
    'frontend/session-history': 60,
    'frontend/pushed-lines': 40,
    'frontend/write-gate': 120,
    'frontend/credential-check': 200,
    'frontend/chatgpt-sign-in': 200,
    'frontend/media-upload': 160,
    'frontend/evidence-selection': 60,
    'frontend/retained-command': 10,
    'frontend/agents-page': 300,
    'frontend/identity-answer': 10,
    'frontend/refused-actions': 40,
    'frontend/capture-settings-order': 8,
    'frontend/processing-follows-batch': 20,
    'frontend/picks-during-changes': 30,
    'frontend/typed-edits-survive-changes': 12,
    'frontend/lot-edit-fields': 15,
    'frontend/record-edits': 60,
    'frontend/settings-merge-order': 200,
    'frontend/bulk-edits': 18,
    'frontend/page-access': 300,
    'frontend/existing-part-changes': 12,
    'frontend/previewed-changes': 150,
    'frontend/region-choice': 2000,
    'frontend/agent-messages': 100,
    'frontend/picker-highlight': 80,
    'frontend/saved-value-edits': 150,
    'frontend/session-chat': 200,
  })
  assert.strictEqual(runs('intake/synthetic-lead', { TEST_PROFILE: 'ci' }), 150)
  assert.strictEqual(runs('intake/synthetic-lead', { TEST_PROFILE: 'quick' }), 15)
  assert.strictEqual(runs('intake/synthetic-lead', { TEST_PROFILE: 'deep' }), 1500)
})

test('deep overrides keep lowered harnesses at their original deep floor', () => {
  assert.deepEqual(DEEP_COUNTS, {
    'intake/fresh-batch-start': 160,
    'intake/continuation': 300,
    'intake/continuation-groups': 40,
    'intake/stock-line-sequence': 120,
    'intake/capture-stock-details': 3000,
    'intake/capture-catalogue-drafts': 3000,
    'intake/operator-corrections': 4000,
    'intake/operator-identity': 4000,
    'frontend/capture-settings-order': 140,
    'frontend/settings-merge-order': 4000,
  })
  assert.strictEqual(runs('intake/fresh-batch-start', { TEST_PROFILE: 'quick' }), 5)
  assert.strictEqual(runs('intake/fresh-batch-start', { TEST_PROFILE: 'ci' }), 5)
  assert.strictEqual(runs('intake/fresh-batch-start', { TEST_PROFILE: 'deep' }), 160)
  assert.strictEqual(runs('intake/continuation', { TEST_PROFILE: 'ci' }), 10)
  assert.strictEqual(runs('intake/continuation', { TEST_PROFILE: 'deep' }), 300)
  assert.strictEqual(runs('intake/continuation-groups', { TEST_PROFILE: 'ci' }), 2)
  assert.strictEqual(runs('intake/continuation-groups', { TEST_PROFILE: 'deep' }), 40)
  assert.strictEqual(runs('intake/stock-line-sequence', { TEST_PROFILE: 'ci' }), 4)
  assert.strictEqual(runs('intake/stock-line-sequence', { TEST_PROFILE: 'deep' }), 120)
  assert.strictEqual(runs('intake/capture-stock-details', { TEST_PROFILE: 'quick' }), 25)
  assert.strictEqual(runs('intake/capture-stock-details', { TEST_PROFILE: 'ci' }), 250)
  assert.strictEqual(runs('intake/capture-stock-details', { TEST_PROFILE: 'deep' }), 3000)
  assert.strictEqual(runs('intake/capture-catalogue-drafts', { TEST_PROFILE: 'quick' }), 15)
  assert.strictEqual(runs('intake/capture-catalogue-drafts', { TEST_PROFILE: 'ci' }), 150)
  assert.strictEqual(runs('intake/capture-catalogue-drafts', { TEST_PROFILE: 'deep' }), 3000)
  for (const [harness, deepCount] of Object.entries(DEEP_COUNTS)) {
    const ciCount = CI_COUNTS[harness as keyof typeof CI_COUNTS]
    assert.ok(
      deepCount >= ciCount * 10,
      `${harness}: deep floor ${deepCount} must be at least 10x ci (${ciCount * 10})`,
    )
  }
})

test('a pinned seed list is cut short in quick, kept in ci and extended in deep', () => {
  const pinned = [11, 12, 13, 14, 15, 16, 17, 18, 19, 20]
  assert.deepEqual(seedsFrom('frontend/retained-command', pinned, { TEST_PROFILE: 'ci' }), pinned)
  assert.deepEqual(
    seedsFrom('frontend/retained-command', pinned, { TEST_PROFILE: 'quick' }),
    [11, 12, 13, 14, 15],
  )
  const deep = seedsFrom('frontend/retained-command', pinned, { TEST_PROFILE: 'deep' })
  assert.strictEqual(deep.length, 100)
  assert.deepEqual(deep.slice(0, 10), pinned)
  assert.strictEqual(new Set(deep).size, 100, 'deep seeds repeat')
  expect(() => seedsFrom('frontend/retained-command', [1, 2], { TEST_PROFILE: 'ci' })).toThrow(
    expect.objectContaining({
      message: 'test_profile_pinned: frontend/retained-command lists 2 seeds, not 10',
    }),
  )
})

test('reach checks apply from the ci corpus up', () => {
  assert.strictEqual(fullCorpus({ TEST_PROFILE: 'quick' }), false)
  assert.strictEqual(fullCorpus({ TEST_PROFILE: 'ci' }), true)
  assert.strictEqual(fullCorpus({ TEST_PROFILE: 'deep' }), true)
})
