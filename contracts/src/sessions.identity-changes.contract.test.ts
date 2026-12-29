import { assert, describe, test } from 'vitest'
import { validate } from './index.ts'
import { RevisionChangeKind } from './sessions.ts'
import { processingJob } from './testing/index.ts'

const id = (n: number) => `6a2b9c4d-1e3f-4a5b-8c6d-${n.toString(16).padStart(12, '0')}`

const relies_on = {
  fields: ['identity'],
  sources: [{ kind: 'proposal', proposal_id: id(2) }],
}

describe('a revision’s identity changes', () => {
  test('a hold names its lot', () => {
    validate('RevisionChange', { kind: 'identity_hold', lot_id: id(10) })
    assert.throws(() => validate('RevisionChange', { kind: 'identity_hold' }))
    assert.include(
      RevisionChangeKind.anyOf.map((kind) => kind.const),
      'identity_hold',
    )
  })

  test('an open question or flag to decide on is a change of its own', () => {
    const question = { kind: 'open_question', lot_id: id(10), question_id: id(3) }
    validate('RevisionChange', question)
    validate('RevisionChange', { ...question, identity_revision: '3' })
    validate('RevisionChange', { kind: 'open_flag', lot_id: id(10), flag_id: id(8) })
    assert.throws(() => validate('RevisionChange', { ...question, identity_revision: '0' }))
    assert.throws(() => validate('RevisionChange', { kind: 'open_question', lot_id: id(10) }))
    assert.throws(() => validate('RevisionChange', { kind: 'open_flag', lot_id: id(10) }))
  })

  test('an identity can stay at its revision with nothing changed', () => {
    const change = { kind: 'identity', lot_id: id(10), from: '3', to: '3', fields: [] }
    validate('RevisionChange', change)
    // An operator's SKU is an alias, and a mark that a field is undetermined names the field.
    validate('RevisionChange', { ...change, to: '4', fields: ['aliases', 'mpn'] })
    assert.throws(() => validate('RevisionChange', { ...change, fields: ['other_identifiers'] }))
  })
})

describe('keep_output', () => {
  const set = (path: unknown[], value: unknown = 'x') => ({ op: 'set', path, value })
  const keep = (patch: unknown[]) => ({ proposal_id: id(1), patch })

  test('names the output, with or without a patch and what it relies on', () => {
    validate('SessionKeepOutputArgs', { proposal_id: id(1) })
    validate('SessionKeepOutputArgs', keep([]))
    validate('SessionKeepOutputArgs', {
      ...keep([
        set(['images', 0, 'recipe', 'light', 'contrast_clip_permille'], 5),
        { op: 'remove', path: ['sources', 99] },
      ]),
      relies_on,
    })
    assert.throws(() => validate('SessionKeepOutputArgs', { patch: [] }))
    assert.throws(() => validate('SessionKeepOutputArgs', { proposal_id: id(1), reason: 'x' }))
  })

  test('keeps the reliance within any output’s limits', () => {
    const cited = (count: number) => ({
      proposal_id: id(1),
      relies_on: {
        ...relies_on,
        sources: Array.from({ length: count }, (_, n) => ({
          kind: 'proposal',
          proposal_id: id(n),
        })),
      },
    })
    validate('SessionKeepOutputArgs', cited(200))
    assert.throws(() => validate('SessionKeepOutputArgs', cited(201)))
    assert.throws(() => validate('SessionKeepOutputArgs', cited(0)))
  })

  test('takes at most 64 operations', () => {
    const operations = (count: number) =>
      keep(Array.from({ length: count }, () => set(['summary'])))
    validate('SessionKeepOutputArgs', operations(64))
    assert.throws(() => validate('SessionKeepOutputArgs', operations(65)))
  })

  test('takes a path of 1 to 8 members and indexes', () => {
    validate('SessionKeepOutputArgs', keep([set(Array.from({ length: 8 }, () => 'a'))]))
    for (const path of [
      [],
      Array.from({ length: 9 }, () => 'a'),
      ['Summary'],
      [-1],
      [100],
      [1.5],
    ]) {
      assert.throws(() => validate('SessionKeepOutputArgs', keep([set(path)])))
    }
  })

  test('sets a value and removes without one', () => {
    validate('SessionKeepOutputArgs', keep([set(['summary'], null)]))
    assert.throws(() => validate('SessionKeepOutputArgs', keep([{ op: 'set', path: ['summary'] }])))
    assert.throws(() =>
      validate('SessionKeepOutputArgs', keep([{ op: 'remove', path: ['summary'], value: 'x' }])),
    )
    assert.throws(() =>
      validate('SessionKeepOutputArgs', keep([{ op: 'move', path: ['summary'] }])),
    )
  })
})

describe('close_question', () => {
  const close = { question_id: id(3), reason: 'invalid' }

  test('gives a reason, and a note of at most 500 characters', () => {
    for (const reason of ['answered_by_change', 'invalid', 'redundant']) {
      validate('SessionCloseQuestionArgs', { ...close, reason })
    }
    validate('SessionCloseQuestionArgs', { ...close, note: 'n'.repeat(500) })
    for (const wrong of [{ reason: 'done' }, { note: 'n'.repeat(501) }, { note: ' ' }]) {
      assert.throws(() => validate('SessionCloseQuestionArgs', { ...close, ...wrong }))
    }
    assert.throws(() => validate('SessionCloseQuestionArgs', { question_id: id(3) }))
  })
})

describe('a tool’s result', () => {
  const result = { ok: true, pending_inbox: 0, id: id(1) }
  const closure = { reason: 'redundant', note: null, closed_at: '2026-12-29T01:02:03.000Z' }

  test('says an identity was unchanged, what was kept and how a question closed', () => {
    validate('SessionToolResult', { ...result, unchanged: true })
    validate('SessionToolResult', { ...result, kept_from: id(2) })
    validate('SessionToolResult', { ...result, closure })
    assert.throws(() => validate('SessionToolResult', { ...result, unchanged: false }))
    assert.throws(() => validate('SessionToolResult', { ...result, kept_from: 'P1' }))
    assert.throws(() =>
      validate('SessionToolResult', { ...result, closure: { ...closure, reason: 'done' } }),
    )
  })
})

describe('an answer', () => {
  test('can say which identity its question was asked under and which the lot has now', () => {
    const answer = {
      question_id: id(3),
      answer_id: id(9),
      steps: [{ step_id: 'count', value: { kind: 'text', text: '12' } }],
    }
    validate('SessionAnswerPayload', answer)
    validate('SessionAnswerPayload', { ...answer, identity: { asked_under: '3', now: '4' } })
    assert.throws(() =>
      validate('SessionAnswerPayload', { ...answer, identity: { asked_under: '3' } }),
    )
  })
})

describe('what is retained', () => {
  const closure = {
    reason: 'answered_by_change',
    note: 'The label gives it',
    closed_at: '2026-12-29T01:02:03.000Z',
  }
  const question = {
    id: id(3),
    job_id: id(4),
    attempt_id: id(5),
    input_sha256: 'a'.repeat(64),
    revision: '1',
    state: 'superseded',
    subject_id: id(10),
    schema_version: 'bench-intake-question/2',
    fields: ['identity'],
    reason: 'The label is worn',
    steps: [{ id: 'mpn', prompt: 'Which?', assumption: '74HC00', answer: { kind: 'text' } }],
  }
  const proposal = {
    id: id(1),
    message_id: id(6),
    value: {
      schema_version: 'research/1',
      subject_id: id(10),
      summary: 'A quad NAND gate',
      relies_on,
      sources: [{ kind: 'note', note_id: id(7), text_sha256: 'b'.repeat(64) }],
    },
  }

  test('a question keeps the identity it was asked under and how it closed', () => {
    validate('ProcessingQuestion', question)
    validate('ProcessingQuestion', { ...question, identity_revision: '3', closure })
    assert.throws(() => validate('ProcessingQuestion', { ...question, identity_revision: '0' }))
    assert.throws(() => validate('ProcessingQuestion', { ...question, closure: { note: 'x' } }))
  })

  test('a kept output names its source, its identity and the members its patch changed', () => {
    const job = (kept: object) =>
      processingJob({ stage: 'research', proposals: [{ ...proposal, ...kept }] as never })
    assert.deepInclude(
      job({ kept_from: id(2), kept_under: '4', patched_fields: ['name', 'notes'] }).proposals[0],
      {
        kept_from: id(2),
        kept_under: '4',
        patched_fields: ['name', 'notes'],
      },
    )
    assert.doesNotThrow(() => job({ kept_from: id(2), patched_fields: [] }))
    assert.doesNotThrow(() => job({}))
    assert.throws(() => job({ kept_from: id(2), patched_fields: ['name', 'name'] }))
  })
})
