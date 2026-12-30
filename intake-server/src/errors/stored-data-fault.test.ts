import { DecodeError } from '@invimport/contracts/json'
import { validate } from '@invimport/contracts'
import { assert, describe, test } from 'vitest'
import { CaptureError, failDamaged as captureDamaged } from '#/capture/model.ts'
import { ProcessingError, failDamaged as processingDamaged } from '#/processing/model.ts'
import { verifyBytes } from '#/digest.ts'
import {
  isStoredDataFault,
  refusedForDamage,
  StoredDataDamaged,
  StoredDataRefusal,
} from './stored-data-fault.ts'

function thrownBy(run: () => unknown): unknown {
  try {
    run()
  } catch (error) {
    return error
  }
  return assert.fail('expected a throw')
}

describe('stored-data-fault', () => {
  test('every check of stored data throws a fault, whichever class carries it', () => {
    for (const fault of [
      new StoredDataDamaged('run_authority_missing'),
      thrownBy(() => captureDamaged('retained_preparation_corrupt')),
      thrownBy(() => processingDamaged('retained_question_binding_invalid')),
      thrownBy(() => verifyBytes(Buffer.from('a'), Buffer.alloc(32))),
      thrownBy(() => validate('Health', {})),
    ]) {
      assert.isTrue(isStoredDataFault(fault), String(fault))
    }
  })

  test('a module’s fault keeps the class its readers catch', () => {
    assert.instanceOf(
      thrownBy(() => captureDamaged('retained_preparation_corrupt')),
      CaptureError,
    )
    assert.instanceOf(
      thrownBy(() => processingDamaged('retained_question_binding_invalid')),
      ProcessingError,
    )
  })

  test('only a refusal for damage, or one given in its place, counts as refused for damage', () => {
    const fault = new DecodeError('retained_bytes_corrupt')
    const refused = new StoredDataRefusal(fault)
    const after = (cause: unknown) =>
      new ProcessingError('credential_unavailable', 503, undefined, { cause })

    assert.isTrue(refusedForDamage(refused))
    assert.isTrue(refusedForDamage(after(refused)))
    assert.isFalse(refusedForDamage(after(fault)))
    assert.isFalse(refusedForDamage(after(new Error('connection_lost'))))
    assert.isFalse(refusedForDamage(new ProcessingError('processing_capacity')))
  })

  test('a refusal, a limit and a failure are not faults', () => {
    for (const error of [
      new ProcessingError('retained_evidence_required', 422),
      new CaptureError(409, 'capture_capacity'),
      new StoredDataRefusal(new DecodeError('retained_bytes_corrupt')),
      new Error('connection_lost'),
      undefined,
    ]) {
      assert.isFalse(isStoredDataFault(error), String(error))
    }
  })
})
