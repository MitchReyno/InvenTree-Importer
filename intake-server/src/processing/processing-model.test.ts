import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { validate } from '@invimport/contracts'
import { processingSubjectScope, sealed, unseal } from '#/processing/model.ts'
import { manualInputFixture } from '#test/support/processing-input.ts'
import { decodeMediaInputs, scopeMediaInputs } from '#/media/inputs.service.ts'
import { sha256 } from '#/db/authority.ts'

useSystemClock()

describe('processing-model', () => {
  test('lot media closure includes exactly the lot and its linked Part', () => {
    const capture = manualInputFixture()
    const linkedPartId = randomUUID()
    const unrelatedPartId = randomUUID()
    capture.parts = [linkedPartId, unrelatedPartId].map((id) => ({
      id,
      label: 'Part',
      revision: '1',
      choice: { mode: 'unset' as const },
    }))
    capture.lots[0].part_subject_id = linkedPartId
    assert.deepEqual(
      processingSubjectScope(capture, capture.lots[0].id),
      [capture.lots[0].id, linkedPartId].sort(),
    )
    assert.deepEqual(processingSubjectScope(capture, linkedPartId), [linkedPartId])
  })

  test('processing contracts reject extra authority, numeric quantities and native permission handles', () => {
    const base = {
      schema_version: 'bench-intake-answer/2',
      expected_question_revision: '1',
      expected_capture_revision: '12',
      attempt_id: randomUUID(),
      input_sha256: 'a'.repeat(64),
      steps: [{ step_id: 'count', value: { kind: 'number', value: '17', basis: 'counted' } }],
    }
    assert.doesNotThrow(() => validate('ProcessingAnswer', base))
    assert.throws(
      () => validate('ProcessingAnswer', { ...base, actor_id: randomUUID() }),
      /invalid_contract/,
    )
    assert.throws(
      () =>
        validate('ProcessingAnswer', {
          ...base,
          steps: [{ step_id: 'count', value: { kind: 'number', value: 17, basis: 'counted' } }],
        }),
      /invalid_contract/,
    )
    assert.throws(
      () =>
        validate('ProcessingAnswer', {
          ...base,
          steps: [
            { step_id: 'count', value: { kind: 'native_permission', handle: 'old-process:allow' } },
          ],
        }),
      /invalid_contract/,
    )
  })

  test('a media scope with nothing relevant writes empty context, and keeps only a selected Part attachment', () => {
    const batchId = randomUUID()
    const partId = randomUUID()
    const lotId = randomUUID()
    const snapshot = (mode: 'selected' | 'declined' | 'unset') => ({
      batch_id: batchId,
      revision: '3',
      evidence: [],
      groups: [],
      derivations: [],
      attachments: [
        {
          id: randomUUID(),
          subject_id: partId,
          mode,
          version_id: mode === 'selected' ? randomUUID() : null,
          destination: 'part_attachment' as const,
        },
        {
          id: randomUUID(),
          subject_id: lotId,
          mode: 'declined' as const,
          version_id: null,
          destination: 'lot_attachment' as const,
        },
      ],
    })
    const manifest = (mode: 'selected' | 'declined' | 'unset') => {
      const inputs = scopeMediaInputs(snapshot(mode), [partId, lotId])
      const decoded = decodeMediaInputs(inputs.bytes, inputs.digest)
      assert.deepEqual(decoded, inputs)
      return JSON.parse(inputs.bytes.toString('utf8'))
    }
    const destinations = {
      declined: ['lot_attachment'],
      unset: ['lot_attachment'],
      selected: ['part_attachment', 'lot_attachment'],
    }
    for (const mode of ['declined', 'unset', 'selected'] as const) {
      const sealed = manifest(mode)
      assert.strictEqual(sealed.version, 'media-inputs/3')
      assert.deepEqual(sealed.context, { groups: [], evidenceNotes: [] })
      assert.deepEqual(
        sealed.attachments.map((selection: { destination: string }) => selection.destination),
        destinations[mode],
      )
    }
  })

  test('documents sealed before integers were allowed still seal to and verify as the same bytes', () => {
    // Bytes and digest written by the string-only sealer, kept fixed so a serializer change shows.
    const legacy = Buffer.from(
      '{"alpha":null,"flags":[true,false],"nested":{"y":{"x":[]}},"zeta":[{"a":"one","b":"two"},[],{}],' +
        '"é key":"quote \\" backslash \\\\ newline \\n tab \\t","Ω":"snowman ☃ emoji 😀 nul \\u0000"}',
      'utf8',
    )
    const digest = Buffer.from(
      '126250dc8ce6864548ff447179c0a85204336211067bc5826209a4bdc1129d25',
      'hex',
    )
    const document = {
      zeta: [{ b: 'two', a: 'one' }, [], {}],
      alpha: null,
      'é key': 'quote " backslash \\ newline \n tab \t',
      flags: [true, false],
      Ω: 'snowman ☃ emoji 😀 nul \u0000',
      nested: { y: { x: [] } },
    }

    const resealed = sealed(document)
    assert.deepEqual(resealed.bytes, legacy)
    assert.deepEqual(resealed.digest, digest)
    assert.deepEqual(unseal(legacy, digest), document)
  })

  test('a sealed document keeps safe integers and refuses fractions and unsafe integers', () => {
    const figure = { region: { x: 1840, y: 0, width: 300, height: 160 }, at: [10000, -5] }
    const retained = sealed(figure)
    assert.strictEqual(
      retained.bytes.toString('utf8'),
      '{"at":[10000,-5],"region":{"height":160,"width":300,"x":1840,"y":0}}',
    )
    assert.deepEqual(unseal(retained.bytes, retained.digest), figure)

    assert.throws(() => sealed({ x: 0.5 }))
    assert.throws(() => sealed({ x: Number.MAX_SAFE_INTEGER + 1 }))
    for (const text of ['{"x":0.5}', '{"x":9007199254740993}', '{"x":1e3}', '{"x":-0}']) {
      const bytes = Buffer.from(text, 'utf8')
      assert.throws(
        () => unseal(bytes, sha256(bytes)),
        /noncanonical_retained_input|unsafe_json_number/,
        text,
      )
    }
  })
})
