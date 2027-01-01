import {
  LOT_STOCK_FIELDS,
  lotStockSelections,
  stockFactConfirm,
  type AskedField,
  type CaptureEditDto,
  type CaptureLotStockDto,
  type CaptureSnapshotDto,
  type FieldAnswerDto,
} from '@invimport/contracts'
import { fail } from '#/capture/model.ts'

/**
 * The capture edit Review's Confirm sends for the answered value: the lot's quantity, or its stock
 * field with the lot's own selections as the base. An option stands for the value at its index in
 * the field's model; a typed value is checked as Review's edit checks it.
 */
export function fieldAnswerChange(
  capture: CaptureSnapshotDto,
  input: FieldAnswerDto,
  asked: AskedField,
): CaptureEditDto['change'] {
  const answer = input.answer
  const step = asked.question.step.answer
  const typed = step.kind !== 'choice' || step.other
  let value: unknown
  if (answer.kind === 'choice') {
    const offered = step.kind === 'choice' && step.options.some(({ id }) => id === answer.option_id)
    value = offered ? asked.values[Number(answer.option_id)]?.value : undefined
  } else if (typed && answer.kind === 'number' && input.field === 'quantity') {
    value = answer.value
  } else if (typed && answer.kind === 'text' && input.field !== 'quantity') {
    value = input.field === 'packaging' ? { kind: answer.text, seal: 'unknown' } : answer.text
  }
  if (value === undefined) {
    return fail('invalid_field_answer')
  }
  if (input.field === 'quantity') {
    return { kind: 'lot', id: input.lot_id, quantity: { mode: 'set', value: value as string } }
  }
  const confirmed = stockFactConfirm(input.field, value)
  if (!confirmed || 'blocked' in confirmed.confirm) {
    return fail('invalid_field_answer')
  }
  const change = confirmed.confirm
  const own = lotStockSelections(capture.stock, input.lot_id)
  const base: Record<string, unknown> = {}
  for (const field of LOT_STOCK_FIELDS) {
    if (change[field] !== undefined) {
      base[field] = own[field]
    }
  }
  return {
    kind: 'lot',
    id: input.lot_id,
    stock: { ...change, base: base as CaptureLotStockDto },
  }
}
