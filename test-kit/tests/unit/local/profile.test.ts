import assert from 'node:assert/strict'
import { test } from 'vitest'

import {
  CI_COUNTS,
  fullCorpus,
  runs,
  scaled,
  seedsFrom,
  selectedProfile,
} from '../../../src/profile.ts'

test('TEST_PROFILE names the profile, whatever CI says', () => {
  assert.equal(selectedProfile({ TEST_PROFILE: 'quick', CI: 'true' }), 'quick')
  assert.equal(selectedProfile({ TEST_PROFILE: 'ci' }), 'ci')
  assert.equal(selectedProfile({ TEST_PROFILE: 'deep' }), 'deep')
})

test('with no TEST_PROFILE, CI selects ci and its absence quick', () => {
  assert.equal(selectedProfile({ CI: 'true' }), 'ci')
  assert.equal(selectedProfile({ CI: '1', TEST_PROFILE: '' }), 'ci')
  assert.equal(selectedProfile({}), 'quick')
  assert.equal(selectedProfile({ CI: '' }), 'quick')
})

test('an unknown TEST_PROFILE fails rather than picking one', () => {
  for (const value of ['Quick', 'full', ' ci', 'deep ']) {
    assert.throws(() => selectedProfile({ TEST_PROFILE: value }), {
      message: `test_profile_unknown: TEST_PROFILE is "${value}", not quick, ci or deep`,
    })
  }
})

test('ci runs the pinned count, deep ten times it, quick about a tenth but at least five', () => {
  assert.equal(scaled(3000, 'ci'), 3000)
  assert.equal(scaled(3000, 'deep'), 30000)
  assert.equal(scaled(3000, 'quick'), 300)
  assert.equal(scaled(151, 'quick'), 16)
  assert.equal(scaled(30, 'quick'), 5)
  // Quick never runs more than ci.
  assert.equal(scaled(4, 'quick'), 4)
  assert.equal(scaled(1, 'quick'), 1)
})

test('the ci table keeps the counts the harnesses ran before profiles', () => {
  assert.deepEqual(CI_COUNTS, {
    'intake/raw-output-property': 400,
    'intake/raw-output-property-fc': 400,
    'intake/fresh-batch-start': 16,
    'intake/turn-error': 3000,
    'intake/child-lifecycle': 2000,
    'intake/child-differential': 600,
    'intake/child-differential-production': 30,
    'intake/synthetic-lead': 150,
    'intake/synthetic-lead-fc': 150,
    'intake/continuation': 30,
    'intake/continuation-groups': 4,
    'intake/raw-output-storage': 1,
    'intake/match-sweep-schedule': 400,
    'test-kit/cleanup-scope': 300,
    'frontend/write-gate': 120,
    'frontend/personal-claude-credential': 6,
    'frontend/chatgpt-sign-in': 11,
    'frontend/media-upload': 160,
    'frontend/retained-command': 8,
    'frontend/agents-page': 300,
  })
  assert.equal(runs('intake/synthetic-lead', { TEST_PROFILE: 'ci' }), 150)
  assert.equal(runs('intake/synthetic-lead', { TEST_PROFILE: 'quick' }), 15)
})

test('a pinned seed list is cut short in quick, kept in ci and extended in deep', () => {
  const pinned = [11, 12, 13, 14, 15, 16, 17, 18]
  assert.deepEqual(seedsFrom('frontend/retained-command', pinned, { TEST_PROFILE: 'ci' }), pinned)
  assert.deepEqual(
    seedsFrom('frontend/retained-command', pinned, { TEST_PROFILE: 'quick' }),
    [11, 12, 13, 14, 15],
  )
  const deep = seedsFrom('frontend/retained-command', pinned, { TEST_PROFILE: 'deep' })
  assert.equal(deep.length, 80)
  assert.deepEqual(deep.slice(0, 8), pinned)
  assert.equal(new Set(deep).size, 80, 'deep seeds repeat')
  assert.throws(() => seedsFrom('frontend/retained-command', [1, 2], { TEST_PROFILE: 'ci' }), {
    message: 'test_profile_pinned: frontend/retained-command lists 2 seeds, not 8',
  })
})

test('reach checks apply from the ci corpus up', () => {
  assert.equal(fullCorpus({ TEST_PROFILE: 'quick' }), false)
  assert.equal(fullCorpus({ TEST_PROFILE: 'ci' }), true)
  assert.equal(fullCorpus({ TEST_PROFILE: 'deep' }), true)
})
