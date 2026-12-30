import type { ProcessingQuestionDto } from '@invimport/contracts'

type Closure = NonNullable<ProcessingQuestionDto['closure']>

const REASONS: Record<Closure['reason'], string> = {
  answered_by_change: 'a change answered it',
  invalid: 'it no longer applies',
  redundant: 'it is no longer needed',
}

/** How the session that asked a question closed it, with the note it gave. */
export function closureWords({ reason, note }: Closure) {
  return `Closed by the agent because ${REASONS[reason]}${note ? `: ${note}` : '.'}`
}

/** Whether a question was asked under an earlier identity of its lot than the one it has now. */
export function askedBeforeIdentity(
  { identity_revision: asked }: Pick<ProcessingQuestionDto, 'identity_revision'>,
  now: string | undefined,
) {
  return asked !== undefined && now !== undefined && BigInt(asked) < BigInt(now)
}
