import type { DevConfig } from '#/config.ts'
import { IntakeError } from '#/errors/intake-error.ts'
import type { FieldQuestionDto } from '@invimport/contracts'

/** An unexpected failure inside Capture's routes; the original error is its cause. */
export class CaptureFailed extends IntakeError {
  readonly code = 'capture_failed'
}

/**
 * A refusal with a stable public code; routes publish it without a stack or cause. `fields` names
 * the stock fields a `stock_field_changed` refusal is about.
 */
export class CaptureError extends IntakeError {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    public readonly fields?: readonly string[],
    options?: { cause?: unknown },
  ) {
    super(code, options)
  }
}

/** A field answer or identity edit refused because its question changed; it carries the current ones. */
export class FieldQuestionChangedError extends CaptureError {
  constructor(public readonly questions: readonly FieldQuestionDto[]) {
    super(409, 'field_question_changed')
  }
}

/** An identity answer refused because several companies the batch has read have the name it gave. */
export class ManufacturerAmbiguousError extends CaptureError {
  constructor(public readonly companies: readonly { pk: string; name: string }[]) {
    super(409, 'manufacturer_ambiguous')
  }
}

export function fail(code: string, status = 422, fields?: readonly string[]): never {
  throw new CaptureError(status, code, fields)
}

export type CaptureBinding = Pick<DevConfig, 'actorId' | 'targetId' | 'targetContextId'>
