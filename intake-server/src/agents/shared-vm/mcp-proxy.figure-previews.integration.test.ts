import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { readFile, stat } from 'node:fs/promises'
import { PassThrough } from 'node:stream'
import { join } from 'node:path'
import sharp from 'sharp'
import { sha256Hex } from '@invimport/test-kit'
import { fakeRenderer, figureQuestion } from '#test/support/question-figures.ts'
import { FIGURE_PREVIEW_MAX_BYTES } from '#/agents/tools/handlers.service.ts'
import { recordPhotoRelease } from '#/agents/tools/photo-release.service.ts'
import { startSessionToolServer } from '#/agents/tools/server.ts'
import { TurnEvidenceReleases } from '#/agents/shared-vm/evidence/evidence-release.ts'
import { evidenceRequest } from '#/agents/shared-vm/evidence/evidence-request.ts'
import { startMcpProxy } from '#/agents/shared-vm/mcp-proxy.ts'
import { evidenceReplyLimit, Frames } from '#/agents/shared-vm/frames.ts'
import { withFigureSession, refusal, fetched, consumer } from '#test/support/figure-session.ts'

useSystemClock()

describe('preview pictures over the VM relay', () => {
  /** Deterministic noise, which JPEG can't compress much. */
  function noise(width: number, height: number, seed: number) {
    const pixels = Buffer.alloc(width * height * 3)
    let state = seed >>> 0 || 1
    for (let at = 0; at < pixels.length; at += 1) {
      state ^= state << 13
      state ^= state >>> 17
      state ^= state << 5
      pixels[at] = state & 0xff
    }
    return pixels
  }

  /**
   * A noise PNG whose agent delivery (JPEG at quality 90, as the tool server sends a preview) falls
   * within `[min, max]` bytes, found by searching its width.
   */
  async function noiseOfDeliveredSize(min: number, max: number, seed: number) {
    const height = 1200
    let low = 100
    let high = 2500
    for (let step = 0; step < 24 && low <= high; step += 1) {
      const width = Math.floor((low + high) / 2)
      const pixels = noise(width, height, seed)
      const raw = { raw: { width, height, channels: 3 as const } }
      const size = (
        await sharp(pixels, raw)
          .flatten({ background: '#ffffff' })
          .jpeg({ quality: 90, mozjpeg: true })
          .toBuffer()
      ).length
      if (size < min) {
        low = width + 1
      } else if (size > max) {
        high = width - 1
      } else {
        return sharp(pixels, raw).png().toBuffer()
      }
    }
    throw new Error('no_noise_width_in_range')
  }

  /** One JSON-RPC tool call to the session tool server, as the coordinator relays it. */
  async function rawToolCall(url: string, token: string, id: number, name: string, args: unknown) {
    const mcp = JSON.stringify({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: { name, arguments: args },
    })
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: mcp,
    })
    return { mcp, status: response.status, body: await response.text() }
  }

  test('five near-limit preview pictures cross the VM relay in file and inline delivery, and more is refused', async () => {
    await withFigureSession(async (setup) => {
      const { tools, token, lot, photoFigure } = setup
      const options: { preview?: Buffer } = {
        preview: await noiseOfDeliveredSize(1_100_000, 1_240_000, 11),
      }
      const stop = consumer(setup, fakeRenderer(options))
      const server = await startSessionToolServer({
        pool: setup.fixture.runner.pool,
        config: setup.fixture.config,
        store: setup.store,
        cropCacheDir: join(setup.root, 'server-crops'),
        statusIntervalMs: 0,
      })
      try {
        const fetch = await rawToolCall(server.url, token, 1, 'fetch_evidence', {
          evidence_id: setup.photo.evidence,
          version_id: setup.photo.version,
        })
        assert.strictEqual(fetch.status, 200)
        const { view_seq: view } = JSON.parse(fetch.body).result.structuredContent
        await recordPhotoRelease(setup.context.pool, setup.session.attempt, view)
        const five = Array.from({ length: 5 }, (_, n) => photoFigure({ label: `Lead ${n + 1}` }))
        const call = await rawToolCall(server.url, token, 2, 'ask', figureQuestion(lot, five, true))
        assert.strictEqual(call.status, 200)
        const reply = JSON.parse(call.body)
        assert.strictEqual(reply.result.isError, false, call.body.slice(0, 400))
        const images = reply.result.content.filter(
          (item: { type: string }) => item.type === 'image',
        )
        assert.strictEqual(images.length, 5)
        const total = images.reduce(
          (sum: number, item: { data: string }) => sum + Buffer.from(item.data, 'base64').length,
          0,
        )
        assert.ok(total > 5_400_000 && total <= FIGURE_PREVIEW_MAX_BYTES, String(total))

        // The relay gives an ask preview the evidence frame but never a citation receipt.
        assert.deepEqual(evidenceRequest(call.mcp), { id: 2, kind: 'preview' })
        assert.throws(
          () => new TurnEvidenceReleases().prepare(2, call.body, 'current'),
          /invalid_evidence_file/,
        )
        const wire = new PassThrough()
        const frames = new Frames(wire)
        await expect(frames.send({ status: 200, body: call.body })).rejects.toThrow(
          /runner_frame_limit/,
        )
        const [framed] = await Promise.all([
          frames.read(evidenceReplyLimit),
          frames.send({ status: 200, body: call.body }, evidenceReplyLimit),
        ])
        assert.strictEqual(framed.body, call.body)

        for (const delivery of ['file', 'inline'] as const) {
          const requests: Record<string, unknown>[] = []
          const proxy = await startMcpProxy(async (message) => {
            requests.push(message)
            return { status: 200, body: framed.body }
          }, delivery)
          try {
            const response = await globalThis.fetch(proxy.toolUrl, {
              method: 'POST',
              headers: { authorization: 'Bearer ' + proxy.capability },
              body: call.mcp,
            })
            assert.strictEqual(response.status, 200, delivery)
            const staged = (await response.json()).result
            const files = staged.structuredContent.local_files as {
              figure: number
              path: string
              sha256: string
            }[]
            assert.deepEqual(
              files.map((file) => file.figure),
              [1, 2, 3, 4, 5],
            )
            for (const [index, file] of files.entries()) {
              assert.strictEqual(sha256Hex(await readFile(file.path)), file.sha256)
              assert.strictEqual(file.sha256, reply.result.structuredContent.preview[index].sha256)
              assert.strictEqual((await stat(file.path)).mode & 0o777, 0o600)
            }
            assert.strictEqual(staged.structuredContent.source, undefined)
            assert.strictEqual(
              staged.content.filter((item: { type: string }) => item.type === 'image').length,
              delivery === 'inline' ? 5 : 0,
            )
            await proxy.flush()
            assert.strictEqual(requests.length, 1, 'no release is acknowledged for a preview')
          } finally {
            await proxy.close()
          }
        }

        // Five pictures over the aggregate limit are refused as correctable, sending nothing.
        options.preview = await noiseOfDeliveredSize(1_262_000, 1_305_000, 23)
        await fetched(setup, setup.photo)
        const run = sha256Hex(Buffer.from(token))
        const spent = setup.context.imageBudget.get(run) ?? 0
        const over = await tools.ask(
          token,
          figureQuestion(
            lot,
            Array.from({ length: 5 }, (_, n) => photoFigure({ label: `Over ${n + 1}` })),
            true,
          ),
        )
        assert.strictEqual(refusal(over).error, 'validation_failed')
        assert.match(refusal(over).message, /too large to send together/)
        assert.strictEqual(over.images, undefined)
        assert.strictEqual(setup.context.imageBudget.get(run) ?? 0, spent)
      } finally {
        await server.close()
        await stop()
      }
    })
  })
})
