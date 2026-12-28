import { readBounded, type Frames } from '#/agents/shared-vm/frames.ts'
import { evidenceFormatHeader, type TurnEvidenceReleases } from './evidence-release.ts'
import { evidenceRequest } from './evidence-request.ts'

/**
 * Sends a guest the tool server's answer to its MCP call, in a larger frame when the answer may
 * carry an image. Only a fetched image can become citable, so only its reply names a release; a
 * preview's or an image tool's images get none.
 */
export async function sendToolReply(
  frames: Pick<Frames, 'send'>,
  mcp: string,
  response: Response,
  releases: TurnEvidenceReleases,
  imageMaxBytes: number,
) {
  const evidence = evidenceRequest(mcp)
  const maxBytes = evidence && imageMaxBytes
  const body = response.body
    ? await readBounded(response.body as unknown as AsyncIterable<Uint8Array>, maxBytes)
    : ''
  const release =
    evidence?.kind === 'fetch' && response.status === 200
      ? releases.prepare(evidence.id, body, response.headers.get(evidenceFormatHeader))
      : {}
  await frames.send({ status: response.status, body, ...release }, maxBytes)
}
