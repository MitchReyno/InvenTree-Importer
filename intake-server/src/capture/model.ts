import type { DevConfig } from '#/config.ts'
import { IntakeError } from '#/errors/intake-error.ts'

/**
 * A refusal with a stable public code; routes publish it without a stack or cause. `fields` names
 * the stock fields a `stock_field_changed` refusal is about.
 */
export class CaptureError extends IntakeError {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    public readonly fields?: readonly string[],
  ) {
    super(code)
  }
}

export function fail(code: string, status = 422, fields?: readonly string[]): never {
  throw new CaptureError(status, code, fields)
}

export type CaptureBinding = Pick<DevConfig, 'actorId' | 'targetId' | 'targetContextId'>
