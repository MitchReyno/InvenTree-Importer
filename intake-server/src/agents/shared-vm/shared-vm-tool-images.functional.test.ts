import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pairedCertificates } from '#test/support/vm-pairing.ts'
import { offerGuest } from '#test/support/vm-lanes.ts'
import { sha256Hex, testCleanup, type TestHooks } from '@invimport/test-kit'
import { freePort } from '@invimport/test-kit/io'
import { evidenceRequest } from './evidence/evidence-request.ts'
import { evidenceFormatHeader } from './evidence/evidence-release.ts'
import { stageToolImage } from './evidence/stage-evidence.ts'
import { startMcpProxy } from '#/agents/shared-vm/mcp-proxy.ts'
import { ResearchReapPendingError } from '#/agents/reap-pending.ts'
import {
  evidenceReplyLimit,
  guestEvidenceReplyLimit,
  protocol,
  RunnerFrameError,
} from '#/agents/shared-vm/frames.ts'
import { startSessionBridge } from '#/agents/shared-vm/coordinator.ts'
import type { SessionTurn } from '#/agents/session/session-adapters.ts'
import type { SessionDriverContext } from '#/agents/session/session-runner.service.ts'

useSystemClock()

describe('shared-vm-tool-images', () => {
  const evidenceId = '11111111-1111-4111-8111-111111111111'
  const versionId = '22222222-2222-4222-8222-222222222222'

  interface ToolImage {
    bytes: Buffer
    mediaType: string
  }

  /**
   * A trusted reply of an image tool: its result fields, the one image it describes in `images`,
   * and that image as the MCP image item after the text item.
   */
  function toolImageReply(
    id: number | string,
    fields: Record<string, unknown>,
    image: ToolImage,
    listed: Record<string, unknown>[] = [
      {
        width: 640,
        height: 480,
        media_type: image.mediaType,
        sha256: sha256Hex(image.bytes),
        scale: 1,
      },
    ],
  ) {
    const structured = { ok: true, images: listed, ...fields }
    return JSON.stringify({
      jsonrpc: '2.0',
      id,
      result: {
        content: [
          { type: 'text', text: JSON.stringify(structured) },
          { type: 'image', mimeType: image.mediaType, data: image.bytes.toString('base64') },
        ],
        structuredContent: structured,
        isError: false,
      },
    })
  }

  function toolCall(id: number | string, name: string, args: Record<string, unknown> = {}) {
    return JSON.stringify({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: { name, arguments: args },
    })
  }

  const grid = { bytes: Buffer.from('grid-png-bytes'), mediaType: 'image/png' }
  const gridFields = {
    grid: { region: { x: 0, y: 0, width: 640, height: 480 }, scale: 1, step: 50 },
  }
  const logoSheet = { bytes: Buffer.from('logo-sheet-jpeg-bytes'), mediaType: 'image/jpeg' }
  const logoFields = { candidates: [{ manufacturer: 'Example', score: 0.91 }] }

  async function stagingDir(t: TestHooks) {
    const dir = await mkdtemp(join(tmpdir(), 'bench-tool-image-test-'))
    testCleanup(t).after(() => rm(dir, { recursive: true, force: true }))
    return dir
  }

  test('the image tools negotiate the evidence frame as their own kind; other tools do not', () => {
    for (const name of ['inspect_region', 'preview_images', 'match_logo']) {
      assert.deepEqual(evidenceRequest(toolCall('t-1', name)), { id: 't-1', kind: 'tool_image' })
    }
    assert.deepEqual(evidenceRequest(toolCall(2, 'fetch_evidence')), { id: 2, kind: 'fetch' })
    for (const name of ['read_guide', 'propose_images', 'read_batch']) {
      assert.strictEqual(evidenceRequest(toolCall(3, name)), undefined, name)
    }
    const notification = JSON.stringify({
      jsonrpc: '2.0',
      method: 'tools/call',
      params: { name: 'inspect_region' },
    })
    assert.strictEqual(
      evidenceRequest(notification),
      undefined,
      'a call without an id is not a request',
    )
  })

  test('a grid and a logo sheet are staged as files in file delivery', async (t) => {
    const dir = await stagingDir(t)
    const directory = async () => dir
    for (const [id, fields, image] of [
      [1, gridFields, grid],
      [2, logoFields, logoSheet],
    ] as const) {
      const staged = JSON.parse(
        await stageToolImage(id, toolImageReply(id, fields, image), directory, 'file'),
      ).result
      const [file] = staged.structuredContent.local_files
      assert.strictEqual(staged.structuredContent.local_files.length, 1)
      assert.strictEqual(file.sha256, sha256Hex(image.bytes))
      assert.strictEqual(file.media_type, image.mediaType)
      assert.strictEqual(file.byte_length, image.bytes.length)
      assert.deepEqual(await readFile(file.path), image.bytes)
      assert.strictEqual((await stat(file.path)).mode & 0o777, 0o600)
      // The tool's own fields and the image description reach the agent unchanged.
      for (const [key, value] of Object.entries(fields)) {
        assert.deepEqual(staged.structuredContent[key], value)
      }
      assert.strictEqual(staged.structuredContent.images[0].sha256, sha256Hex(image.bytes))
      assert.strictEqual(staged.structuredContent.source, undefined)
      assert.deepEqual(JSON.parse(staged.content[0].text), staged.structuredContent)
      assert.strictEqual(staged.content.length, 2)
      assert.strictEqual(staged.content[1].type, 'text')
      assert.match(staged.content[1].text, /local_files/)
      assert.match(staged.content[1].text, /no citation/)
      assert.match(staged.content[1].text, /don't load it into a script/)
      assert.match(
        staged.content[1].text,
        /underlying evidence photo, call fetch_evidence with a region, or inspect_region/,
      )
    }
  })

  test('inline delivery keeps the image and still stages its file', async (t) => {
    const dir = await stagingDir(t)
    const body = toolImageReply(4, logoFields, logoSheet)
    const staged = JSON.parse(await stageToolImage(4, body, async () => dir, 'inline')).result
    assert.deepEqual(staged.content[1], JSON.parse(body).result.content[1])
    assert.deepEqual(await readFile(staged.structuredContent.local_files[0].path), logoSheet.bytes)
  })

  test('a tool image must match its listing, be alone, and grant no citation', async (t) => {
    const dir = await stagingDir(t)
    const directory = async () => dir
    const listing = {
      width: 640,
      height: 480,
      media_type: 'image/png',
      sha256: sha256Hex(grid.bytes),
      scale: 1,
    }
    const withSource = JSON.parse(toolImageReply(5, gridFields, grid))
    withSource.result.structuredContent.source = { kind: 'media_version', version_id: 'v' }
    const twoImages = JSON.parse(toolImageReply(5, gridFields, grid, [listing, listing]))
    twoImages.result.content.push(twoImages.result.content[1])
    const failed = JSON.parse(toolImageReply(5, gridFields, grid))
    failed.result.isError = true
    const refusals: [string, string][] = [
      [
        'a digest the bytes do not have',
        toolImageReply(5, gridFields, grid, [
          { ...listing, sha256: sha256Hex(Buffer.from('other')) },
        ]),
      ],
      [
        'another media type',
        toolImageReply(5, gridFields, grid, [{ ...listing, media_type: 'image/jpeg' }]),
      ],
      ['no listing', toolImageReply(5, gridFields, grid, [])],
      ['a source', JSON.stringify(withSource)],
      ['two images', JSON.stringify(twoImages)],
      ['an error result with an image', JSON.stringify(failed)],
      ['another call', toolImageReply(6, gridFields, grid)],
    ]
    for (const [name, body] of refusals) {
      await expect(stageToolImage(5, body, directory, 'inline'), name).rejects.toThrow(
        /invalid_tool_image_file/,
      )
    }
    assert.deepEqual(await readdir(dir), [], 'a refusal stages no file')
  })

  test('a tool reply without an image is passed through', async () => {
    const unused = async () => {
      throw new Error('unexpected write')
    }
    const refusal = JSON.stringify({
      jsonrpc: '2.0',
      id: 7,
      result: {
        content: [{ type: 'text', text: '{"ok":false,"error":"image_budget_exhausted"}' }],
        structuredContent: { ok: false, error: 'image_budget_exhausted' },
        isError: true,
      },
    })
    assert.strictEqual(await stageToolImage(7, refusal, unused, 'file'), refusal)
  })

  /** One guest-proxy request for `mcp`, answered by `reply`; returns the response and every relay request. */
  async function proxied(mcp: string, reply: Record<string, unknown>) {
    const requests: Record<string, unknown>[] = []
    const proxy = await startMcpProxy(
      async (message) => {
        requests.push(message)
        return 'releaseId' in message ? { ok: true } : reply
      },
      true,
      'file',
    )
    try {
      const response = await fetch(proxy.toolUrl, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + proxy.capability },
        body: mcp,
      })
      const text = await response.text()
      return { status: response.status, text, requests }
    } finally {
      await proxy.close()
    }
  }

  test('the guest proxy stages a tool image without confirming any release', async () => {
    const { status, text, requests } = await proxied(toolCall(8, 'inspect_region'), {
      status: 200,
      body: toolImageReply(8, gridFields, grid),
    })
    assert.strictEqual(status, 200)
    const result = JSON.parse(text).result
    assert.strictEqual(result.structuredContent.local_files[0].sha256, sha256Hex(grid.bytes))
    assert.ok(!text.includes(grid.bytes.toString('base64')))
    assert.strictEqual(requests.length, 1, 'no release acknowledgement follows a tool image')
  })

  test('the guest proxy refuses a tool image reply that carries a release receipt', async () => {
    const { status, requests } = await proxied(toolCall(9, 'match_logo'), {
      status: 200,
      body: toolImageReply(9, logoFields, logoSheet),
      releaseId: 'not-for-tool-images',
    })
    assert.strictEqual(status, 502)
    assert.strictEqual(requests.length, 1)
  })

  test("the guest proxy leaves an unrelated tool's reply untouched", async () => {
    const body = toolImageReply(10, {}, grid)
    const { status, text, requests } = await proxied(toolCall(10, 'read_guide'), {
      status: 200,
      body,
    })
    assert.strictEqual(status, 200)
    assert.strictEqual(text, body)
    assert.strictEqual(requests.length, 1)
  })

  /** A tool-capable Claude guest's greeting, as the paired supervisor sends it. */
  const CLAUDE_TOOL_GUEST = {
    ready: protocol,
    reapProof: true,
    terminalProbe: true,
    builtinTools: true,
    evidenceFiles: true,
    evidenceRelease: 1,
    turnPolicy: true,
    claudeSubscription: true,
    codexSubscription: false,
    providerStatus: true,
    modelCatalog: true,
  }

  /**
   * A `/7` fetch_evidence reply delivering `image` as a JPEG, in the tool server's shape
   * (`tools/server.ts` `toolResult`, `tools/image-delivery.service.ts` `fetchEvidenceImage`, which
   * names the recorded view as `view_seq` for a `/7` input).
   */
  function fetchReply(id: number, image: Buffer, viewSeq = String(id + 900)) {
    const digest = sha256Hex(image)
    const structured = {
      ok: true,
      id: versionId,
      pages: [{ page: 1, width: 8160, height: 6144 }],
      pending_inbox: 0,
      view_seq: viewSeq,
      source: {
        kind: 'media_version',
        evidence_id: evidenceId,
        version_id: versionId,
        sha256: digest,
      },
      delivered: {
        page: 1,
        width: 8160,
        height: 6144,
        scale: 1,
        media_type: 'image/jpeg',
        sha256: digest,
      },
    }
    return JSON.stringify({
      jsonrpc: '2.0',
      id,
      result: {
        content: [
          { type: 'text', text: JSON.stringify(structured) },
          { type: 'image', mimeType: 'image/jpeg', data: image.toString('base64') },
        ],
        structuredContent: structured,
        isError: false,
      },
    })
  }

  /**
   * A Claude tool turn through a real coordinator: the tool server answers `fetch_evidence` with
   * `fetchBody` and any other tool with `otherBody`, and the test drives the paired guest's side.
   */
  async function bridgeTurn(
    t: TestHooks,
    replies: { fetchBody: string; otherBody?: string },
    options: { evidenceImage?: 'original' | 'preview'; greeting?: Record<string, unknown> } = {},
  ) {
    const root = await mkdtemp(join(tmpdir(), 'bench-tool-image-bridge-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    await pairedCertificates(root)

    const tools = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        const name = JSON.parse(Buffer.concat(chunks).toString()).params.name
        if (name === 'fetch_evidence') {
          res.writeHead(200, { [evidenceFormatHeader]: 'current' }).end(replies.fetchBody)
          return
        }
        res.writeHead(200).end(replies.otherBody ?? '')
      })
    })
    tools.listen(0, '127.0.0.1')
    await once(tools, 'listening')
    testCleanup(t).after(() => tools.close())
    const address = tools.address()
    assert.ok(address && typeof address === 'object')

    const port = await freePort()
    const bridge = await startSessionBridge(join(root, 'bench-coordinator'), port, {
      evidenceImage: options.evidenceImage,
      protectedHosts: [],
    })
    testCleanup(t).after(() => bridge.close())
    // Greets once the turn starts it.
    const { greeted } = await offerGuest(
      t,
      { port, root },
      'claude',
      'tools',
      options.greeting ?? CLAUDE_TOOL_GUEST,
    )

    const manifest = {
      profile_id: 'shared-vm-agent/4',
      agent: { provider: 'claude', authentication: 'subscription', model: 'haiku' },
    } as unknown as SessionDriverContext['manifest']
    const turn = {
      instructions: 'i',
      text: 't',
      tools: [],
      toolUrl: 'http://127.0.0.1:' + address.port + '/mcp',
      capability: 'c',
    } as unknown as SessionTurn
    const released: string[] = []
    const context: SessionDriverContext = {
      identity: {
        attemptId: '00000000-0000-4000-8000-000000000001',
        turn: '1',
        lineage: '00000000-0000-4000-8000-000000000002',
      },
      manifest,
      cwd: '/unused',
      signal: AbortSignal.timeout(10_000),
      recordChild: async () => {},
      // In the runner's place (`session-runner.service.ts` records the photo release).
      releaseView: async (viewSeq) => {
        released.push(viewSeq)
      },
    }
    const running = bridge.driver(turn, context)
    const { frames } = await greeted
    // The guest reads the turn's opening before it calls tools.
    await frames.read()
    return { frames, running, released }
  }

  test('the coordinator carries a montage over the normal frame limit and prepares no release for it', async (t) => {
    // A montage whose base64 is larger than an ordinary 4 MiB frame.
    const montage = { bytes: Buffer.alloc(3_600_000, 23), mediaType: 'image/png' }
    const montageBody = toolImageReply(11, { crops: [{ name: 'front' }] }, montage)
    assert.ok(Buffer.byteLength(montageBody) > 4 * 1024 * 1024)
    assert.ok(Buffer.byteLength(montageBody) < evidenceReplyLimit)
    const { frames, running, released } = await bridgeTurn(t, {
      fetchBody: fetchReply(12, Buffer.from('fetched'), '912'),
      otherBody: montageBody,
    })

    await frames.send({ mcp: toolCall(11, 'preview_images') })
    const montageReply = await frames.read(guestEvidenceReplyLimit)
    assert.strictEqual(montageReply.status, 200)
    assert.strictEqual(montageReply.body, montageBody)
    assert.strictEqual(montageReply.releaseId, undefined)
    assert.strictEqual(montageReply.evidenceFormat, undefined)
    // A fetched image in the same turn still gets its release envelope.
    await frames.send({ mcp: toolCall(12, 'fetch_evidence', { evidence_id: evidenceId }) })
    const fetchedReply = await frames.read(guestEvidenceReplyLimit)
    assert.strictEqual(typeof fetchedReply.releaseId, 'string')
    assert.deepEqual(released, [], 'no view is released before the guest acknowledges')
    // The guest's acknowledgement releases the fetched view and nothing for the montage.
    await frames.send({ releaseId: fetchedReply.releaseId })
    assert.deepEqual(await frames.read(), { ok: true })
    assert.deepEqual(released, ['912'])
    await frames.send({ done: true })
    await running
  })

  // An image whose base64 reply is just over the preview mode's evidence frame.
  const LARGE_IMAGE = Buffer.alloc(Math.ceil((evidenceReplyLimit * 3) / 4) + 1024, 31)

  test('in original mode the coordinator carries a fetched reply over the preview limit', async (t) => {
    const fetchBody = fetchReply(13, LARGE_IMAGE)
    assert.ok(Buffer.byteLength(fetchBody) > evidenceReplyLimit)
    const { frames, running } = await bridgeTurn(t, { fetchBody }, { evidenceImage: 'original' })

    await frames.send({ mcp: toolCall(13, 'fetch_evidence', { evidence_id: evidenceId }) })
    const reply = await frames.read(guestEvidenceReplyLimit)
    assert.strictEqual(reply.status, 200)
    assert.strictEqual(reply.body, fetchBody)
    assert.strictEqual(typeof reply.releaseId, 'string')
    await frames.send({ done: true })
    await running
  })

  test('in preview mode the coordinator refuses a fetched reply over the evidence frame', async (t) => {
    // A transport-boundary check: in preview mode the tool server bounds each image to 1.25 MiB, so
    // only a misbehaving server sends a reply this size.
    // Without a terminal probe the coordinator fails the turn at once rather than awaiting a probe.
    const { frames, running } = await bridgeTurn(
      t,
      { fetchBody: fetchReply(14, LARGE_IMAGE) },
      { evidenceImage: 'preview', greeting: { ...CLAUDE_TOOL_GUEST, terminalProbe: false } },
    )

    // The worker isn't confirmed gone, so the turn stays unsettled, with the limit as its cause.
    const settled = running.then(
      () => assert.fail('the turn ended'),
      (error: unknown) => error,
    )

    await frames.send({ mcp: toolCall(14, 'fetch_evidence', { evidence_id: evidenceId }) })
    await expect(frames.read(guestEvidenceReplyLimit)).rejects.toThrow(/runner_disconnected/)
    const error = await settled
    assert.ok(error instanceof ResearchReapPendingError, String(error))
    assert.strictEqual(error.interruption?.code, 'agent_frame_capacity')
    const { cause } = error
    assert.ok(cause instanceof RunnerFrameError, String(cause))
    assert.strictEqual(cause.code, 'runner_frame_limit')
    assert.strictEqual(cause.context?.limit_bytes, evidenceReplyLimit)
  })
})
