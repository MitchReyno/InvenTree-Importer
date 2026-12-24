import { safeGuestOutput } from '#/agents/guest-credential-output.ts'
import {
  evidenceRequest,
  singleMessage,
  type EvidenceRequestKind,
} from './evidence/evidence-request.ts'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { finished } from 'node:stream/promises'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import {
  stageEvidence,
  stagePreview,
  stageToolImage,
  type EvidenceDelivery,
} from './evidence/stage-evidence.ts'
import { strictJson } from '@invimport/contracts/json'
import { frameLimit, readBounded } from './frames.ts'
import { settled } from '#/events/settled.ts'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerSecret } from '#/redaction/secrets.ts'

function safeToolRequest(body: string, key: string) {
  try {
    return !body.includes(key) && safeGuestOutput(strictJson(body, frameLimit / 2), key)
  } catch {
    return false
  }
}

/** Serializes provider tool responses with their delivery receipts for one guest turn. */
export async function startMcpProxy(
  request: (body: Record<string, unknown>) => Promise<Record<string, unknown>>,
  guestTools: boolean,
  delivery: EvidenceDelivery,
  guestKey?: string,
) {
  const capability = registerSecret(randomBytes(32).toString('hex'), 'session capability')
  let evidenceDir: Promise<string> | undefined
  let closing = false
  let staging: Promise<string> | undefined
  let pendingMcp = Promise.resolve()
  const proxy = createServer(
    settled(
      async (req: IncomingMessage, res: ServerResponse) => {
        try {
          if (
            req.url !== '/mcp' ||
            req.method !== 'POST' ||
            req.headers.authorization !== 'Bearer ' + capability
          ) {
            res.writeHead(403).end()
            return
          }
          const received = await readBounded(req)
          // Check the wire text and decoded JSON before the paired peer sees either.
          if (guestKey && !safeToolRequest(received, guestKey)) {
            res.writeHead(403).end()
            return
          }
          const body = singleMessage(received, frameLimit / 2)
          if (body === undefined) {
            res.writeHead(400).end()
            return
          }

          const deliver = async () => {
            if (closing || res.destroyed) {
              return
            }
            const reply = await request({ mcp: body })
            if (closing || res.destroyed) {
              return
            }
            if (typeof reply.body !== 'string' || typeof reply.status !== 'number') {
              throw new Error('invalid_reply')
            }
            const evidence = guestTools && reply.status === 200 && evidenceRequest(body)
            let responseBody = reply.body

            const stagingDirectory = () =>
              (evidenceDir ??= mkdtemp(join(tmpdir(), 'bench-evidence-')))

            // Only a fetched image is released for citation; the other kinds are staged alike.
            const citable = evidence && evidence.kind === 'fetch'
            if (evidence) {
              // TODO(#1203): the image is written before the reply's release ID is checked.
              staging = stageReply(
                evidence,
                reply.body,
                reply.evidenceFormat,
                stagingDirectory,
                delivery,
              )
              try {
                responseBody = await staging
              } finally {
                staging = undefined
              }
              if (closing || res.destroyed) {
                return
              }
              if (!citable && reply.releaseId !== undefined) {
                throw new Error('invalid_evidence_release')
              }
              if (citable && responseBody !== reply.body && typeof reply.releaseId !== 'string') {
                throw new Error('invalid_evidence_release')
              }
            }
            const written = finished(res, { readable: false, cleanup: true })
            res.writeHead(reply.status, { 'content-type': 'application/json' }).end(responseBody)
            await written
            if (citable && responseBody !== reply.body) {
              const ack = await request({ releaseId: reply.releaseId })
              if (ack.ok !== true) {
                throw new Error('evidence_release_unconfirmed')
              }
            }
          }

          const operation = pendingMcp.then(deliver)
          pendingMcp = operation.catch(() => {})
          await operation
        } catch {
          if (!res.headersSent && !res.destroyed) {
            res.writeHead(502).end()
          } else {
            res.destroy()
          }
        }
      },
      // A failure the handler did not catch ends this request, not the proxy.
      (_error, _req, res) => res.destroy(),
    ),
  )
  proxy.listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  const address = proxy.address()
  if (!address || typeof address === 'string') {
    throw new Error('missing_address')
  }
  return {
    capability,
    toolUrl: 'http://127.0.0.1:' + address.port + '/mcp',
    // A completed provider may return while its final HTTP response is being confirmed.
    flush: () => pendingMcp,
    async close() {
      closing = true
      proxy.close()
      proxy.closeAllConnections()
      await staging?.catch(() => {})
      if (evidenceDir) {
        await rm(await evidenceDir, { recursive: true, force: true })
      }
    },
  }
}

/** Stages an image-bearing reply's images for the guest as its kind requires. */
function stageReply(
  evidence: { id: number | string; kind: EvidenceRequestKind },
  body: string,
  evidenceFormat: unknown,
  directory: () => Promise<string>,
  delivery: EvidenceDelivery,
) {
  switch (evidence.kind) {
    case 'fetch':
      return stageEvidence(evidence.id, body, directory, delivery, evidenceFormat)
    case 'preview':
      return stagePreview(evidence.id, body, directory, delivery)
    case 'tool_image':
      return stageToolImage(evidence.id, body, directory, delivery)
  }
}
