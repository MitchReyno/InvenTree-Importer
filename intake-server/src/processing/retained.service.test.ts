import { assert, describe, test } from 'vitest'
import { validate, type SessionAskArgsV2Dto } from '@invimport/contracts'
import { ProcessingError, sealed } from './model.ts'
import {
  isSessionMessage,
  retainedSessionQuestion,
  type RetainedQuestionSeal,
} from './retained.service.ts'

describe('isSessionMessage', () => {
  test('stored bytes that hold no object are no session message', () => {
    const { bytes, digest } = sealed(null)

    assert.isFalse(isSessionMessage({ envelopeBytes: bytes, envelopeDigest: digest }))
  })
})

describe('retained session question', () => {
  const id = (n: number) => `6b2d4c10-83fa-4e5d-9c21-${n.toString(16).padStart(12, '0')}`
  const LOT = id(1)
  const OTHER_LOT = id(2)
  const JOB = id(3)
  const ATTEMPT = id(4)
  const COMMAND = id(5)
  const MANIFEST_DIGEST = Buffer.alloc(32, 7)

  function ask(subjectId: string | null): SessionAskArgsV2Dto {
    const args: SessionAskArgsV2Dto = {
      schema_version: 'bench-intake-question/2',
      subject_id: subjectId,
      reason: 'The label is torn where the count is printed.',
      fields: ['quantity'],
      steps: [
        {
          id: 'count',
          prompt: 'How many are in the packet?',
          assumption: 'Treating the packet as full.',
          answer: { kind: 'number' },
        },
      ],
    }
    validate('SessionAskArgsV2', args)
    return args
  }

  /**
   * A question's stored message and spec, sealed as the `ask` tool seals them
   * (`sealSessionEnvelope` in `src/agents/tools/session-messages.service.ts` and the `ask` handler
   * in `src/agents/tools/handlers.service.ts`): the envelope carries the ask as its
   * payload, and the spec is the ask's own canonical bytes.
   */
  function stored(envelopeAsk: SessionAskArgsV2Dto, spec: unknown = envelopeAsk) {
    const envelope = sealed({
      schema_version: 'bench-intake-session/1',
      job_id: JOB,
      attempt_id: ATTEMPT,
      command_id: COMMAND,
      input_sha256: MANIFEST_DIGEST.toString('hex'),
      sequence: '1',
      kind: 'question',
      payload: envelopeAsk,
    })
    const specSeal = sealed(spec)
    const seal: RetainedQuestionSeal = {
      attemptId: ATTEMPT,
      jobId: JOB,
      commandId: COMMAND,
      manifestDigest: MANIFEST_DIGEST,
      envelopeBytes: envelope.bytes,
      envelopeDigest: envelope.digest,
      disposition: 'accepted',
      specBytes: specSeal.bytes,
      specDigest: specSeal.digest,
    }
    return seal
  }

  function refusal(read: () => unknown) {
    try {
      read()
    } catch (error) {
      return error instanceof ProcessingError ? error.code : (error as Error).message
    }
    return null
  }

  test("a stored /2 question reads back as asked, by its lot's job and by the lead's", () => {
    const aboutLot = ask(LOT)
    assert.deepEqual(retainedSessionQuestion(stored(aboutLot), LOT), aboutLot)

    // The lead's job has no subject: its question is about the batch or one of its subjects.
    const aboutBatch = ask(null)
    assert.deepEqual(retainedSessionQuestion(stored(aboutBatch), null), aboutBatch)
    assert.deepEqual(retainedSessionQuestion(stored(aboutLot), null, new Set([LOT])), aboutLot)
  })

  test('a stored spec that is not a /2 question is refused as outside the contract', () => {
    const current = ask(LOT)
    const unversioned = {
      kind: 'quantity',
      subject_id: LOT,
      prompt: 'How many are in the packet?',
      reason: current.reason,
      fields: current.fields,
      assumption: 'Treating the packet as full.',
    }
    const { schema_version: _version, ...withoutVersion } = current

    for (const spec of [unversioned, withoutVersion, { ...current, steps: [] }]) {
      assert.strictEqual(
        refusal(() => retainedSessionQuestion(stored(current, spec), LOT)),
        'invalid_contract',
      )
    }
    assert.deepEqual(retainedSessionQuestion(stored(current, { ...current }), LOT), current)
  })

  test("a question outside its job's subject, or unlike its message, is refused", () => {
    const aboutLot = ask(LOT)
    const reads: [string, () => unknown][] = [
      ["another lot's job", () => retainedSessionQuestion(stored(aboutLot), OTHER_LOT)],
      ['a lead whose batch lacks the lot', () => retainedSessionQuestion(stored(aboutLot), null)],
      [
        'a spec that differs from the message',
        () => retainedSessionQuestion(stored(aboutLot, { ...aboutLot, reason: 'Edited.' }), LOT),
      ],
    ]

    for (const [name, read] of reads) {
      assert.strictEqual(refusal(read), 'retained_question_binding_invalid', name)
    }
  })
})
