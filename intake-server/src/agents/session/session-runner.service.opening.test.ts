import type { ProcessingInputV7Dto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { autoTagsNote } from '#test/support/auto-tags.ts'
import { sessionPrincipal } from '#test/support/session-principals.ts'
import {
  openingText,
  sessionToolNames,
  STAGE_IMAGES_SESSION_TOOLS,
  STAGE_LEAD_SESSION_TOOLS,
  STAGE_RESEARCH_SESSION_TOOLS,
  STATUS_GUIDANCE,
} from './session-runner.service.ts'

describe('how a session opens', () => {
  const ATTEMPT = testId('a', 1)
  const manifest = (stage: 'examine' | 'research' | 'images') =>
    sessionPrincipal({ stage }).manifest

  /** Research's input for a batch with Auto tags on. */
  const tagging = () => {
    const input = manifest('research')
    return {
      ...input,
      notes: [...input.notes, autoTagsNote(input.batch_id)],
    } as ProcessingInputV7Dto
  }

  const opening = (input: ProcessingInputV7Dto, pending = 0) =>
    JSON.parse(openingText(input, pending, false, ATTEMPT)) as Record<string, unknown> & {
      instructions: string
    }

  test('each stage is offered its own tools', () => {
    assert.strictEqual(sessionToolNames(manifest('examine')), STAGE_LEAD_SESSION_TOOLS)
    assert.strictEqual(sessionToolNames(manifest('research')), STAGE_RESEARCH_SESSION_TOOLS)
    assert.strictEqual(sessionToolNames(manifest('images')), STAGE_IMAGES_SESSION_TOOLS)
  })

  test('every stage can ask, publish, flag and read its guide, and only a lot’s stages its brief', () => {
    const shared = ['ask', 'close_question', 'fetch_evidence', 'flag', 'propose', 'read_inbox']
    for (const stage of ['examine', 'research', 'images'] as const) {
      const tools = sessionToolNames(manifest(stage))
      assert.includeMembers(tools, [...shared, 'read_guide', 'reply', 'status'], stage)
      assert.strictEqual(tools.includes('read_batch'), stage === 'examine', stage)
      assert.strictEqual(tools.includes('read_lot'), stage !== 'examine', stage)
      assert.strictEqual(tools.includes('keep_output'), stage !== 'examine', stage)
    }
  })

  test('only Research, and only with Auto tags on, is told of tags and given their tool', () => {
    const tagged = tagging()
    assert.deepEqual(sessionToolNames(tagged), [...STAGE_RESEARCH_SESSION_TOOLS, 'read_tags'])
    assert.include(opening(tagged).instructions, 'suggest the few tags')
    for (const stage of ['examine', 'images'] as const) {
      const other = { ...manifest(stage), notes: tagged.notes } as ProcessingInputV7Dto
      assert.notInclude(sessionToolNames(other), 'read_tags', stage)
      assert.notMatch(opening(other).instructions, /\btags?\b/i, stage)
    }
    assert.notMatch(opening(manifest('research')).instructions, /\btags?\b/i)
  })

  test('only the lead can form lots', () => {
    const forming = ['propose_lot', 'regroup']
    assert.includeMembers(sessionToolNames(manifest('examine')), forming)
    for (const stage of ['research', 'images'] as const) {
      assert.isFalse(sessionToolNames(manifest(stage)).some((tool) => forming.includes(tool)))
    }
  })

  test('a resumed session is told only what is waiting', () => {
    const text = openingText(manifest('research'), 3, true, ATTEMPT)
    assert.strictEqual(text, 'You have 3 new inbox item(s). Call read_inbox and continue.')
  })

  test('a resumed session is told which lots Match released and it has stored nothing for', () => {
    const lots = [testId('c', 1), testId('c', 2)]
    for (const pending of [0, 2]) {
      const text = openingText(manifest('images'), pending, true, ATTEMPT, lots)
      assert.ok(text.startsWith(`You have ${pending} new inbox item(s).`), text)
      assert.include(text, `Match has released ${lots.join(', ')}`)
    }
  })

  test('a stage session opens with its brief, not a list of evidence', () => {
    const input = manifest('research')
    const first = opening(input, 2)
    assert.include(first, { stage: 'research', pending_inbox: 2 })
    assert.strictEqual(first.subject_id, input.subject_id)
    assert.isObject(first.brief)
    assert.notProperty(first, 'evidence')
    assert.include(first.instructions, STATUS_GUIDANCE)
  })

  test('the operator’s guidance comes after every rule, and only when there is some', () => {
    const plain = manifest('research')
    const guided = { ...plain, stage_instructions: 'Prefer metric sizes.' }
    assert.notInclude(opening(plain).instructions, 'Operator guidance for this step')
    const { instructions } = opening(guided)
    // The guidance is the last sentence: it ends by saying which rules win, and nothing follows.
    assert.match(instructions, /Operator guidance for this step:[^.]*\.[^.]*\bwins?\.$/)
  })

  test('the description style is named only when the operator saved one', () => {
    const plain = manifest('research')
    const styled = { ...plain, part_description_style: 'Maker, type, value' }
    assert.notInclude(opening(plain).instructions, 'part_description_style')
    assert.include(opening(styled).instructions, 'part_description_style')
    assert.strictEqual(opening(styled).part_description_style, 'Maker, type, value')
  })
})
