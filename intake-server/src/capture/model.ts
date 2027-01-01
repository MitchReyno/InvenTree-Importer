import type { DevConfig } from '#/config.ts'
import { IntakeError } from '#/errors/intake-error.ts'
import { Refusal, type RefusalOptions } from '#/errors/refusal.ts'
import type { FieldQuestionDto } from '@invimport/contracts'

/** An unexpected failure inside Capture's routes; the original error is its cause. */
export class CaptureFailed extends IntakeError {
  readonly code = 'capture_failed'
}

/**
 * A refusal with a stable public code; routes publish it without a stack or cause. `fields` names
 * the stock fields a `stock_field_changed` refusal is about.
 */
export class CaptureError extends Refusal {
  constructor(
    statusCode: number,
    code: string,
    public readonly fields?: readonly string[],
    options?: RefusalOptions,
  ) {
    super(statusCode, code, { details: { fields }, ...options })
  }
}

/** A field answer or identity edit refused because its question changed; it carries the current ones. */
export class FieldQuestionChangedError extends CaptureError {
  constructor(public readonly questions: readonly FieldQuestionDto[]) {
    super(409, 'field_question_changed', undefined, { details: { questions } })
  }
}

/** An edit refused because several companies the batch has read have the name it gave. */
export class CompanyAmbiguousError extends CaptureError {
  constructor(public readonly companies: readonly { pk: string; name: string }[]) {
    super(409, 'company_ambiguous', undefined, { details: { companies } })
  }
}

export function fail(code: string, status = 422, fields?: readonly string[]): never {
  throw new CaptureError(status, code, fields)
}

/** Throws that stored data is damaged: the refusal's class, so readers that go on without it still can. */
export function failDamaged(code: string): never {
  throw new CaptureError(409, code, undefined, { damaged: true })
}

export type CaptureBinding = Pick<DevConfig, 'actorId' | 'targetId' | 'targetContextId'>
