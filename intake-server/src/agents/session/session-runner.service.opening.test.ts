import type { SessionInputDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { sessionPrincipal } from '#test/support/session-principals.ts'
import {
  LEAD_SESSION_TOOLS,
  openingText,
  SESSION_TOOLS,
  sessionToolNames,
  STAGE_IMAGES_SESSION_TOOLS,
  STAGE_LEAD_SESSION_TOOLS,
  STAGE_RESEARCH_SESSION_TOOLS,
  STATUS_GUIDANCE,
} from './session-runner.service.ts'

describe('how a session opens', () => {
  const ATTEMPT = testId('a', 1)
  const manifest = (stage: 'examine' | 'research' | 'images', input: 6 | 7 = 7) =>
    sessionPrincipal({ stage, input }).manifest

  const opening = (input: SessionInputDto, pending = 0) =>
    JSON.parse(openingText(input, pending, false, ATTEMPT)) as Record<string, unknown> & {
      instructions: string
    }

  test('each stage is offered its own tools', () => {
    assert.strictEqual(sessionToolNames(manifest('examine')), STAGE_LEAD_SESSION_TOOLS)
    assert.strictEqual(sessionToolNames(manifest('research')), STAGE_RESEARCH_SESSION_TOOLS)
    assert.strictEqual(sessionToolNames(manifest('images')), STAGE_IMAGES_SESSION_TOOLS)
    assert.strictEqual(sessionToolNames(manifest('examine', 6)), LEAD_SESSION_TOOLS)
    assert.strictEqual(sessionToolNames(manifest('research', 6)), SESSION_TOOLS)
  })

  test('only the lead can form lots', () => {
    const forming = ['propose_lot', 'regroup']
    assert.includeMembers(sessionToolNames(manifest('examine')), forming)
    for (const stage of ['research', 'images'] as const) {
      assert.isFalse(sessionToolNames(manifest(stage)).some((tool) => forming.includes(tool)))
    }
  })

  test('a resumed session is told only what is waiting', () => {
    const text = openingText(manifest('research'), 3, true)
    assert.strictEqual(text, 'You have 3 new inbox item(s). Call read_inbox and continue.')
  })

  test('a stage session opens with its brief, and can’t without its attempt', () => {
    const input = manifest('research')
    const first = opening(input, 2)
    assert.include(first, { stage: 'research', pending_inbox: 2 })
    assert.strictEqual(first.subject_id, input.subject_id)
    assert.isObject(first.brief)
    assert.notProperty(first, 'evidence')
    assert.throws(() => openingText(input, 0, false), 'session_attempt_required')
  })

  test('an earlier session opens with its evidence in place of a brief', () => {
    const first = opening(manifest('research', 6))
    assert.isArray(first.evidence)
    assert.notProperty(first, 'brief')
    assert.include(first.instructions, STATUS_GUIDANCE)
  })

  test('the lead’s own instructions go to the lead alone', () => {
    const lead = /You are this batch’s Examine lead session/
    for (const input of [6, 7] as const) {
      assert.match(opening(manifest('examine', input)).instructions, lead)
      assert.notMatch(opening(manifest('research', input)).instructions, lead)
    }
  })

  test('the operator’s guidance comes after every rule, and only when there is some', () => {
    for (const input of [6, 7] as const) {
      const plain = manifest('research', input)
      const guided = { ...plain, stage_instructions: 'Prefer metric sizes.' }
      assert.notInclude(opening(plain).instructions, 'Operator guidance for this step')
      const { instructions } = opening(guided)
      // The guidance is the last sentence: it ends by saying which rules win, and nothing follows.
      assert.match(instructions, /Operator guidance for this step:[^.]*\.[^.]*\bwins?\.$/)
    }
  })

  test('the description style is named only when the operator saved one', () => {
    for (const input of [6, 7] as const) {
      const plain = manifest('research', input)
      const styled = { ...plain, part_description_style: 'Maker, type, value' }
      assert.notInclude(opening(plain).instructions, 'part_description_style')
      assert.include(opening(styled).instructions, 'part_description_style')
      assert.strictEqual(opening(styled).part_description_style, 'Maker, type, value')
    }
  })
})
