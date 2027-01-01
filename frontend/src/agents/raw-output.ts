import type { RawOutputReader } from '#/components/agents/RawOutputDialog'

/** The client's raw output reads, when it has both; a client without them offers no button. */
export function rawOutputReader(
  client: Partial<RawOutputReader> | undefined,
): RawOutputReader | undefined {
  if (!client?.rawOutput || !client.rawOutputTurn) {
    return undefined
  }
  return { rawOutput: client.rawOutput, rawOutputTurn: client.rawOutputTurn }
}
