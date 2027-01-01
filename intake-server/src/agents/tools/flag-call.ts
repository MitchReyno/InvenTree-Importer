import type { ProcessingFieldDto, SessionFlagArgsDto, SessionFlagDto } from '@invimport/contracts'
import { storableText } from '#/db/storable-text.ts'
import { ToolRefusal } from './refusal.ts'

/** What a `flag` call asks for: a flag to raise, or one to withdraw. */
export type FlagCall =
  | { withdraw: string }
  | {
      withdraw?: undefined
      kind: SessionFlagDto['kind']
      lotId: string
      fields: ProcessingFieldDto[]
      text: string
    }

export function refuseFlag(path: string, rule: string, reason: string): never {
  throw new ToolRefusal('validation_failed', reason, [{ path, rule, reason }])
}

/** Reads the arguments the schema can't tie together: a whole flag, or `withdraw` alone. */
export function flagCall(args: SessionFlagArgsDto): FlagCall {
  const { withdraw, kind, lot_id: lotId, fields, text } = args
  if (withdraw !== undefined) {
    const extra = (['kind', 'lot_id', 'fields', 'text'] as const).find(
      (name) => args[name] !== undefined,
    )
    if (extra) {
      refuseFlag(`/${extra}`, 'not_allowed', 'To withdraw a flag, pass only withdraw.')
    }
    return { withdraw }
  }
  if (!kind || !lotId || !fields || text === undefined) {
    const missing = (['kind', 'lot_id', 'fields', 'text'] as const).find(
      (name) => args[name] === undefined,
    )!
    refuseFlag(`/${missing}`, 'required', 'To raise a flag, pass kind, lot_id, fields and text.')
  }
  if (!storableText(text)) {
    refuseFlag('/text', 'schema', 'Text must not hold NUL or unpaired surrogates.')
  }
  // Sorted, so the same fields in another order are the same flag.
  return { kind, lotId, fields: [...fields].sort(), text }
}
