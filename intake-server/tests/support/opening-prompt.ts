const RESUMED =
  /^You have (\d+) new inbox item\(s\)\. Call read_inbox and continue\.(?: Match has released .+)?$/

/**
 * The new inbox items a session turn's first prompt counts, in either form `openingText`
 * (`src/agents/session/session-runner.service.ts`) writes: a resumed turn's sentence, or a fresh turn's
 * JSON opening with `pending_inbox`. Any other text throws, so a new form can't read as none.
 */
export function promptedInbox(text: string): number {
  const resumed = RESUMED.exec(text)
  if (resumed) {
    return Number(resumed[1])
  }
  let opening: unknown
  try {
    opening = JSON.parse(text)
  } catch {
    throw new Error(`unrecognised opening prompt: ${text.slice(0, 80)}`)
  }
  const pending = (opening as { pending_inbox?: unknown } | null)?.pending_inbox
  if (typeof pending !== 'number') {
    throw new Error(`opening prompt without pending_inbox: ${text.slice(0, 80)}`)
  }
  return pending
}
