import { assert, test, describe } from 'vitest'
import type { CaptureObservationDto } from '@invimport/contracts'
import { catalogueVocabulary } from '#/processing/vocabulary.ts'

describe('vocabulary', () => {
  const context = '7c3e1d04-92ab-4f6e-b81d-000000000001'
  const earlier = '7c3e1d04-92ab-4f6e-b81d-000000000002'

  function observation(
    id: number,
    model: CaptureObservationDto['model'],
    label: string,
    targetContextId = context,
  ): CaptureObservationDto {
    return {
      id: `7c3e1d04-92ab-4f6e-b81d-${id.toString(16).padStart(12, '0')}`,
      model,
      pk: String(id),
      target_context_id: targetContextId,
      label,
      observed_at: '2026-11-26T01:02:03.000Z',
    }
  }

  test('the vocabulary is the current context’s catalogue records, by kind then label', () => {
    const entries = catalogueVocabulary(
      [
        observation(10, 'company', 'Diodes Incorporated'),
        observation(11, 'category', 'Rectifiers'),
        observation(12, 'category', 'Diodes'),
        observation(13, 'parameter_template', 'Forward Voltage'),
        // A Part or a location is not vocabulary.
        observation(14, 'part', '1N4148'),
        observation(15, 'location', 'Drawer 3'),
        // A record read in an earlier target context can't be cited.
        observation(16, 'category', 'Diodes', earlier),
      ],
      context,
    )
    assert.deepEqual(
      entries.map((entry) => [entry.reference.model, entry.label, entry.reference.pk]),
      [
        ['category', 'Diodes', '12'],
        ['category', 'Rectifiers', '11'],
        ['parameter_template', 'Forward Voltage', '13'],
        ['company', 'Diodes Incorporated', '10'],
      ],
    )
    assert.ok(entries.every((entry) => entry.reference.target_context_id === context))
  })

  test('a category keeps its path, and one last read as parent-only is left out', () => {
    const read = (id: number, pk: string, structural: boolean) => ({
      ...observation(id, 'category', 'Memory'),
      pk,
      path: `ICs/Memory ${pk}`,
      structural,
    })
    const entries = catalogueVocabulary(
      [
        read(20, '1', false),
        read(21, '2', false),
        read(22, '2', true),
        read(23, '3', true),
        read(24, '4', true),
        read(25, '4', false),
      ],
      context,
    )
    assert.deepEqual(
      entries.map((entry) => [entry.reference.pk, entry.path]),
      [
        ['1', 'ICs/Memory 1'],
        ['4', 'ICs/Memory 4'],
      ],
    )
  })

  test('a template no Part can use is left out, and so is a read from when none could', () => {
    const read = (id: number, pk: string, enabled: boolean): CaptureObservationDto => ({
      ...observation(id, 'parameter_template', `Template ${pk}`),
      pk,
      mapping: { kind: 'parameter_template', model_type: null, enabled },
    })
    const entries = catalogueVocabulary(
      [
        read(30, '1', true),
        read(31, '2', true),
        read(32, '2', false),
        read(33, '3', false),
        read(34, '4', false),
        read(35, '4', true),
      ],
      context,
    )
    assert.deepEqual(
      entries.map(({ reference }) => reference.observation_id),
      [observation(30, 'category', '').id, observation(35, 'category', '').id],
    )
  })
})
