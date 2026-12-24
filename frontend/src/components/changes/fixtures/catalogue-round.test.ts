import { expect, test } from 'vitest'
import { validate } from '@invimport/contracts'
import {
  LOT,
  LOST,
  NOT_MADE,
  kept,
  KEYS,
  PARAMETER_KEY,
  catalogueIssues,
  cataloguePreview,
  catalogueNodes,
  catalogueRun,
  changedBefore,
  earlierRoundIssues,
  priorDraftIssues,
  refusal,
  refusedText,
  valueIssue,
} from './catalogue-round'

test('the catalogue round’s fixtures are shapes the server can send', () => {
  const read = {
    'the preview': () => validate('ManualPreview', cataloguePreview),
    'its tree': () =>
      validate('PreparationTree', {
        preparation_id: cataloguePreview.id,
        plan_version: 'bench-effects-plan/5',
        nodes: catalogueNodes,
        complete: true,
      }),
    'a lost create': () => validate('ManualRun', catalogueRun({ [KEYS.memory]: LOST })),
    'a refusal': () => validate('ManualRun', catalogueRun({ [KEYS.grade]: refusal('choices') })),
    'changed records': () =>
      validate('ManualRun', catalogueRun(changedBefore(PARAMETER_KEY, 'accessTime', 'maker'))),
    'an answered create': () => validate('ManualRun', catalogueRun({ [KEYS.memory]: NOT_MADE })),
    'a kept record': () => validate('ManualRun', catalogueRun({ [KEYS.memory]: kept('612') })),
    'its issues': () =>
      validate('ManualPreparationResult', {
        status: 'blocked',
        issues: [
          ...catalogueIssues,
          ...earlierRoundIssues,
          ...priorDraftIssues,
          refusedText.issue,
          valueIssue,
        ],
      }),
  }
  for (const [name, check] of Object.entries(read)) {
    expect(check, name).not.toThrow()
  }
  expect(cataloguePreview.selected_lot_ids).toEqual([LOT])
})
