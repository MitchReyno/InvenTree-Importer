import { expect, test } from 'vitest'
import { validate } from '@invimport/contracts'
import { LOST, kept, refusal } from './catalogue-round'
import {
  KEYS,
  MADE,
  partIssues,
  partNodes,
  partPreview,
  partRun,
  type Results,
} from './existing-part-round'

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
    'a round with files for its manufacturer part': () =>
      validate('ManualRun', partRun(MADE, { files: true })),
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

test('a round works out what is ruled out and offered, as the server does', () => {
  const supplierPart = (results: Results) => partRun(results).supported_effects!.at(-1)!

  expect(supplierPart({ manufacturerPart: refusal() }).not_sent_because).toBe('not_made')
  expect(supplierPart({ manufacturerPart: kept('8101') }).not_sent_because).toBe('kept_as_found')
  expect(supplierPart({ tolerance: { conflict: 'part_locked' } }).not_sent_because).toBeUndefined()
  expect(supplierPart({ manufacturerPart: MADE.manufacturerPart }).recovery_action).toBe(
    'resume_effect',
  )
  expect(supplierPart({ manufacturerPart: LOST }).recovery_action).toBeNull()
  expect(() => partRun({ tolerance: { certainty: 'unknown', rejected: true } })).toThrow(
    'a refusal is never unknown',
  )
})

test('a change no round can send can be answered by hand, once its round is over', () => {
  const answers = (results: Results) => {
    const [tolerance] = partRun(results).supported_effects!
    return tolerance!.hand_answers
  }

  const refused = { ...MADE, tolerance: refusal('data') }
  expect(answers(refused)).toEqual(['done', 'nothing_to_do'])
  expect(answers({ ...refused, supplierPart: LOST })).toBeUndefined()
  expect(answers({ ...MADE, tolerance: kept('3001') })).toBeUndefined()
  expect(answers(MADE)).toBeUndefined()
})

test('the stock is added once each change is made or over, as the server goes on', () => {
  expect(partRun(MADE)).toMatchObject({ state: 'settled_complete', confirmed_stock_ids: ['7101'] })
  const short = { ...MADE, tolerance: refusal('data') }
  expect(partRun(short)).toMatchObject({
    state: 'settled_incomplete',
    confirmed_stock_ids: ['7101'],
  })
  expect(partRun({})).toMatchObject({ state: 'settled_incomplete', confirmed_stock_ids: [] })
  const lost = { ...MADE, supplierPart: LOST }
  expect(partRun(lost)).toMatchObject({ state: 'recovery_required', confirmed_stock_ids: [] })
})
