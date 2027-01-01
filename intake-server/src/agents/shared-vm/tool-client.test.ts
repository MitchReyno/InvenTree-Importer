import { createHash } from 'node:crypto'
import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ProcessingInputV7Dto } from '@invimport/contracts'
import { evidenceReplyLimit, guestEvidenceReplyLimit, Frames } from '#/agents/shared-vm/frames.ts'
import { evidenceRequest } from './evidence/evidence-request.ts'
import { INBOX_READ_FAILED } from './turns/turn-faults.ts'
import { ResearchReapPendingError } from '#/agents/reap-pending.ts'
import { isolatedToolTurnAt } from '#/agents/shared-vm/tool-client.ts'
import type { SessionDriverContext } from '#/agents/session/session-runner.service.ts'

useSystemClock()

describe('shared-vm-tool-client', () => {
  const evidenceId = '11111111-1111-4111-8111-111111111111'
  const versionId = '22222222-2222-4222-8222-222222222222'

  /**
   * Relays one turn from a fake tool worker that sends `requests`, answering each with `answer`.
   * Returns what reached the coordinator and what the worker read back, read as the tool worker
   * reads it.
   */
  async function relay(
    requests: Record<string, unknown>[],
    answer: (operation: Record<string, unknown>) => Record<string, unknown> = () => ({ ok: true }),
  ) {
    const received: Record<string, unknown>[] = []
    const root = await mkdtemp(join(tmpdir(), 'tool-client-'))
    const socketPath = join(root, 'worker.sock')
    const worker = createServer((socket: Socket) => {
      const frames = new Frames(socket)
      void (async () => {
        await frames.read()
        for (const request of requests) {
          await frames.send({ request })
          received.push(
            await frames.read(evidenceRequest(request.mcp) ? guestEvidenceReplyLimit : undefined),
          )
        }
        await frames.send({ outcome: 'done' })
      })().catch(() => socket.destroy())
    })
    worker.listen(socketPath)
    await once(worker, 'listening')
    const forwarded: Record<string, unknown>[] = []
    try {
      // The relay forwards the manifest unread apart from its provider, so this stand-in names only
      // that; a full sealed input would add nothing the relay checks.
      const manifest = { agent: { provider: 'claude' } } as unknown as ProcessingInputV7Dto
      const context: SessionDriverContext = {
        manifest,
        cwd: root,
        signal: AbortSignal.timeout(5000),
        identity: { attemptId: 'a', turn: '1', lineage: 'l' },
      }
      await isolatedToolTurnAt(socketPath, {
        route: 'claude',
        version_id: '1'.repeat(32),
        run_id: '00000000-0000-4000-8000-000000000000',
      })(context, { text: 'Opening', instructions: 'Rules', tools: [] }, async (operation) => {
        forwarded.push(operation)
        return answer(operation)
      })
      return { forwarded, received }
    } finally {
      worker.close()
      await rm(root, { recursive: true, force: true })
    }
  }

  test("a tool worker's effort report reaches the coordinator through the supervisor", async () => {
    const { forwarded } = await relay([{ sentEffort: 'max' }])
    assert.deepEqual(forwarded, [{ sentEffort: 'max' }])
  })

  test("a failed inbox read's reply reaches the tool worker as the coordinator sent it", async () => {
    const { received } = await relay([{ nextDelivery: true }], () => INBOX_READ_FAILED)
    assert.deepEqual(received, [INBOX_READ_FAILED])
  })

  test('a tool worker gone without a result is unconfirmed, with how its frame ended', async () => {
    const root = await mkdtemp(join(tmpdir(), 'tool-client-'))
    const socketPath = join(root, 'worker.sock')
    const worker = createServer((socket: Socket) => {
      // A frame's header, then nothing.
      socket.end(Buffer.from([0, 0, 0, 9]))
    })
    worker.listen(socketPath)
    await once(worker, 'listening')
    try {
      const context = {
        manifest: { agent: { provider: 'claude' } } as unknown as ProcessingInputV7Dto,
        cwd: root,
        signal: AbortSignal.timeout(5000),
        identity: { attemptId: 'a', turn: '1', lineage: 'l' },
      }
      const error = await isolatedToolTurnAt(socketPath, {
        route: 'claude',
        version_id: '1'.repeat(32),
        run_id: '00000000-0000-4000-8000-000000000000',
      })(context, { text: 'Opening', instructions: 'Rules', tools: [] }, async () => ({})).then(
        () => assert.fail('the turn ended'),
        (value: unknown) => value,
      )
      assert.ok(error instanceof ResearchReapPendingError, String(error))
      assert.match(String(error.cause), /runner_frame_truncated/)
    } finally {
      worker.close()
      await rm(root, { recursive: true, force: true })
    }
  })

  test('a tool worker operation outside the turn operations is refused', async () => {
    await expect(relay([{ settings: {} }])).rejects.toThrow(/tool_worker_refused/)
  })

  test('a montage reply over the normal frame limit reaches an image tool call in the worker', async () => {
    // Larger than an ordinary 4 MiB frame, within the evidence frame.
    const body = 'm'.repeat(5 * 1024 * 1024)
    const mcp = (name: string) =>
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name } })
    const { received } = await relay(
      [{ mcp: mcp('preview_images') }, { mcp: mcp('match_logo') }, { mcp: mcp('inspect_region') }],
      () => ({ status: 200, body }),
    )
    assert.deepEqual(
      received.map((reply) => reply.body === body),
      [true, true, true],
    )
    // Any other tool keeps the ordinary frame, so the same reply is refused.
    await expect(
      relay([{ mcp: mcp('read_guide') }], () => ({ status: 200, body })),
    ).rejects.toThrow(/runner_frame_limit/)
  })

  test('a fetched original larger than the preview limit reaches the worker', async () => {
    // The coordinator sends a reply this size only with INTAKE_VM_EVIDENCE_IMAGE=original.
    const image = Buffer.alloc(Math.ceil((evidenceReplyLimit * 3) / 4) + 1024, 31)
    const result = {
      ok: true,
      id: versionId,
      pages: [{ page: 1, width: 8160, height: 6144 }],
      pending_inbox: 0,
      source: {
        kind: 'media_version',
        evidence_id: evidenceId,
        version_id: versionId,
        sha256: 'a'.repeat(64),
      },
      delivered: {
        page: 1,
        width: 8160,
        height: 6144,
        scale: 1,
        media_type: 'image/jpeg',
        sha256: createHash('sha256').update(image).digest('hex'),
      },
    }
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      result: {
        content: [
          { type: 'text', text: JSON.stringify(result) },
          { type: 'image', mimeType: 'image/jpeg', data: image.toString('base64') },
        ],
        structuredContent: result,
        isError: false,
      },
    })
    assert.ok(body.length > evidenceReplyLimit)
    const fetch = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'fetch_evidence', arguments: { evidence_id: evidenceId } },
    })
    const { received } = await relay([{ mcp: fetch }], () => ({
      status: 200,
      body,
      evidenceFormat: 'current',
      releaseId: 'r1',
    }))
    assert.strictEqual(received[0]?.body, body)
  })
})
