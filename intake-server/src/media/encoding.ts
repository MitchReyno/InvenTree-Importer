import { prepareMediaTransaction } from './transaction.ts'
import type { PoolClient } from 'pg'
import { strictJson } from '@invimport/contracts/json'
import { idempotent, type CommandScope } from '#/db/authority.ts'
import { canonicalMedia } from './input-manifest.ts'

export { canonicalMedia } from './input-manifest.ts'

/** Existing command authority retains exact media JSON strings; callers validate parsed outputs. */
export async function idempotentMedia(
  client: PoolClient,
  scope: CommandScope,
  input: unknown,
  work: () => Promise<unknown>,
): Promise<unknown> {
  await prepareMediaTransaction(client)
  const retained = await idempotent(
    client,
    scope,
    {
      media_encoding: 'media-json/1',
      bytes: canonicalMedia(input),
    },
    async () => ({
      media_encoding: 'media-json/1',
      bytes: canonicalMedia(await work()),
    }),
  )
  if (!retained || typeof retained !== 'object' || Array.isArray(retained)) {
    throw new Error('media_command_authority_invalid')
  }
  const envelope = retained as Record<string, unknown>
  if (
    Object.keys(envelope).sort().join(',') !== 'bytes,media_encoding' ||
    envelope.media_encoding !== 'media-json/1' ||
    typeof envelope.bytes !== 'string'
  ) {
    throw new Error('media_command_authority_invalid')
  }
  return strictJson(envelope.bytes)
}
