import { expect, test } from 'vitest'
import { validate } from '@invimport/contracts'
import { KEYS, MADE, partIssues, partNodes, partPreview, partRun } from './existing-part-round'

test('the existing Part round’s fixtures are shapes the server can send', () => {
  const read = {
    'the preview': () => validate('ManualPreview', partPreview),
    'its tree': () =>
      validate('PreparationTree', {
        preparation_id: partPreview.id,
        plan_version: 'bench-effects-plan/5',
        nodes: partNodes,
        complete: true,
      }),
    'a round that made every change': () => validate('ManualRun', partRun(MADE)),
    'a round of a drafted maker': () => validate('ManualRun', partRun({}, { drafted: true })),
    'its issues': () =>
      validate('ManualPreparationResult', { status: 'blocked', issues: partIssues }),
  }
  for (const [name, check] of Object.entries(read)) {
    expect(check, name).not.toThrow()
  }
  const keys = partRun({}, { drafted: true }).supported_effects!.map((item) => item.operation_key)
  expect(keys).toEqual([
    KEYS.maker,
    KEYS.tolerance,
    KEYS.grade,
    KEYS.manufacturerPart,
    KEYS.supplierPart,
  ])
})
