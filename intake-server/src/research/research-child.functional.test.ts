import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe } from 'vitest'
import { controlledResearchSession } from '#/research/child-transport.ts'
import { restrictedResearchRunner } from '#/research/adapter.ts'
import type { ProcessingEnvelopeDto } from '@invimport/contracts'
import { researchInputFixture } from '#test/support/research-input.ts'
import { validateProposalSources } from '#/processing/provenance.ts'

useSystemClock()

describe('research-child', () => {
  const fixtureScript = new URL('../../tests/fixtures/research-protocol-child.cjs', import.meta.url)

  test(
    'stalled publication cannot prevent actual child reap on deadline or cancellation',
    { timeout: 5000 },
    async () => {
      for (const cancel of [false, true]) {
        const fixture = researchInputFixture()
        const controller = new AbortController()
        let release: () => void = () => assert.fail('callback not initialized')
        const blocked = new Promise<void>((resolve) => {
          release = resolve
        })
        let reaped = false
        let callbackSettled = false
        const publications: string[] = []
        const runner = restrictedResearchRunner({
          signal: controller.signal,
          sessionTimeoutMs: cancel ? 2000 : 150,
          createSession: async () => {
            const session = child('proposal')
            return {
              messages: session.messages,
              send: session.send,
              async close() {
                await session.close()
                reaped = true
              },
            }
          },
          createBroker: async () => ({
            call: async () => assert.fail('no broker call'),
            close() {},
          }),
        })
        const running = runner.run(fixture.input, async (message) => {
          publications.push(message.kind)
          if (cancel) {
            controller.abort()
          }
          await blocked
          callbackSettled = true
        })
        const settled = running.then(
          () => 'resolved',
          (error: unknown) => error,
        )
        let guard: ReturnType<typeof setTimeout> | undefined
        try {
          const result = await Promise.race([
            settled,
            new Promise<string>((resolve) => {
              guard = setTimeout(() => resolve('still pending'), 500)
            }),
          ])
          assert.match(String(result), /research_cancelled/)
          assert.strictEqual(reaped, true, 'physical cleanup precedes callback release')
          assert.strictEqual(callbackSettled, false)
          assert.deepEqual(publications, ['proposal'])
        } finally {
          clearTimeout(guard)
          release()
          await settled
        }
        assert.strictEqual(
          callbackSettled,
          true,
          'an already-started callback remains an uncertain effect',
        )
        assert.deepEqual(publications, ['proposal'])
      }
    },
  )

  function child(mode: string, timeoutMs = 2000, artifactIndex = 0) {
    return controlledResearchSession({
      qualification: 'fixture_only',
      script: fixtureScript,
      args: [mode, String(artifactIndex)],
      timeoutMs,
    })
  }

  test(
    'controlled Node child is reaped before question/terminal and transports exact PNG/PDF bytes',
    { timeout: 10000 },
    async () => {
      for (const selected of [0, 1]) {
        const fixture = researchInputFixture()
        const artifact = fixture.artifacts[selected]
        // Each test input contains both artifacts; the broker proves exact version identity and bytes.
        let reads = 0
        let closed = false
        const messages: ProcessingEnvelopeDto[] = []
        const runner = restrictedResearchRunner({
          createSession: async () => {
            const session = child('evidence-proposal', 2000, selected)
            return {
              send: session.send,
              messages: session.messages,
              async close() {
                await session.close()
                closed = true
              },
            }
          },
          createBroker: async () => ({
            async call(tool, args) {
              assert.strictEqual(tool, 'read_evidence')
              const request = args as {
                version_id: string
                sha256: string
                offset: string
                length: string
              }
              const requested = fixture.artifacts.find(
                (value) => value.versionId === request.version_id,
              )!
              assert.ok(requested)
              assert.strictEqual(request.sha256, requested.digest)
              const offset = Number(request.offset)
              const bytes = requested.bytes.subarray(offset, offset + Number(request.length))
              reads += 1
              return {
                evidence_id: requested.evidenceId,
                version_id: requested.versionId,
                sha256: requested.digest,
                byte_size: String(requested.bytes.length),
                media_type: requested.mediaType,
                offset: request.offset,
                bytes_base64: bytes.toString('base64'),
              }
            },
            close() {},
          }),
        })
        await runner.run(fixture.input, async (message) => {
          if (message.kind === 'terminal') {
            assert.strictEqual(closed, true)
          }
          messages.push(message)
        })
        assert.strictEqual(reads, 1)
        assert.deepEqual(
          messages.map((message) => message.kind),
          ['proposal', 'terminal'],
        )
        const result = messages[0]
        assert.strictEqual(result.kind, 'proposal')
        if (result.kind === 'proposal' && 'sources' in result.payload) {
          assert.deepEqual(result.payload.sources, [
            {
              kind: 'media_version',
              evidence_id: artifact.evidenceId,
              version_id: artifact.versionId,
              sha256: artifact.digest,
            },
          ])
        }
      }
    },
  )

  test(
    'controlled child question is emitted only after confirmed close',
    { timeout: 5000 },
    async () => {
      const fixture = researchInputFixture()
      let reaped = false
      const runner = restrictedResearchRunner({
        createSession: async () => {
          const session = child('evidence-question')
          return {
            send: session.send,
            messages: session.messages,
            async close() {
              await session.close()
              reaped = true
            },
          }
        },
        createBroker: async () => ({
          async call(_tool, args) {
            const request = args as { version_id: string; offset: string }
            const artifact = fixture.artifacts.find(
              (value) => value.versionId === request.version_id,
            )!
            return {
              evidence_id: artifact.evidenceId,
              version_id: artifact.versionId,
              sha256: artifact.digest,
              byte_size: String(artifact.bytes.length),
              media_type: artifact.mediaType,
              offset: request.offset,
              bytes_base64: artifact.bytes.toString('base64'),
            }
          },
          close() {},
        }),
      })
      const emitted: ProcessingEnvelopeDto[] = []
      await runner.run(fixture.input, async (message) => {
        assert.strictEqual(reaped, true)
        emitted.push(message)
      })
      assert.deepEqual(
        emitted.map((message) => message.kind),
        ['question'],
      )
    },
  )

  test(
    'controlled child ignores parent synthetic environment and TERM escalation confirms its exact PID gone',
    { timeout: 5000 },
    async () => {
      const previous = process.env.BENCH_RESEARCH_TEST_CANARY
      process.env.BENCH_RESEARCH_TEST_CANARY = 'synthetic-parent-only'
      const environment = child('environment')
      try {
        const result = await environment.messages[Symbol.asyncIterator]().next()
        const observed = result.value as { keys: string[]; canary: string | null }
        assert.strictEqual(observed.canary, null)
        assert.deepEqual(
          observed.keys,
          process.platform === 'darwin' ? ['LANG', '__CF_USER_TEXT_ENCODING'] : ['LANG'],
        )
      } finally {
        await environment.close()
        if (previous === undefined) {
          delete process.env.BENCH_RESEARCH_TEST_CANARY
        } else {
          process.env.BENCH_RESEARCH_TEST_CANARY = previous
        }
      }
      const stubborn = child('ignore-term')
      const ready = await stubborn.messages[Symbol.asyncIterator]().next()
      const pid = (ready.value as { pid: number }).pid
      await stubborn.close()
      {
        let thrown: unknown = undefined
        let didThrow = false
        try {
          ;(() => process.kill(pid, 0))()
        } catch (error) {
          didThrow = true
          thrown = error
        }
        assert.strictEqual(didThrow, true)
        assert.strictEqual(
          ((error: unknown) => (error as NodeJS.ErrnoException).code === 'ESRCH')(thrown),
          true,
        )
      }
    },
  )

  test(
    'malformed, partial, oversized and excessive child frames fail boundedly and close',
    { timeout: 10000 },
    async () => {
      for (const mode of [
        'malformed',
        'invalid-utf8',
        'partial',
        'oversized-frame',
        'oversized-stderr',
        'frame-flood',
      ]) {
        const session = child(mode)
        try {
          const iterator = session.messages[Symbol.asyncIterator]()
          await expect(async () => {
            while (!(await iterator.next()).done) {
              /* Drain bounded diagnostic fixtures. */
            }
          }, mode).rejects.toThrow(/research_(protocol_invalid|capacity)/)
        } finally {
          await session.close()
        }
      }
    },
  )

  test(
    'controlled child lifetime and explicit cancellation terminate only their own process',
    { timeout: 5000 },
    async () => {
      const controller = new AbortController()
      const session = controlledResearchSession({
        qualification: 'fixture_only',
        script: fixtureScript,
        args: ['ignore-term'],
        signal: controller.signal,
        timeoutMs: 2000,
      })
      const iterator = session.messages[Symbol.asyncIterator]()
      const ready = await iterator.next()
      const pid = (ready.value as { pid: number }).pid
      controller.abort()
      await expect(() => iterator.next()).rejects.toThrow(/research_cancelled/)
      await session.close()
      {
        let thrown: unknown = undefined
        let didThrow = false
        try {
          ;(() => process.kill(pid, 0))()
        } catch (error) {
          didThrow = true
          thrown = error
        }
        assert.strictEqual(didThrow, true)
        assert.strictEqual(
          ((error: unknown) => (error as NodeJS.ErrnoException).code === 'ESRCH')(thrown),
          true,
        )
      }
      const timed = child('ignore-term', 100)
      try {
        const timedIterator = timed.messages[Symbol.asyncIterator]()
        await expect(async () => {
          while (!(await timedIterator.next()).done) {
            /* Await the owned deadline. */
          }
        }).rejects.toThrow(/research_protocol_interrupted/)
      } finally {
        await timed.close()
      }
    },
  )

  test(
    'a media-only Auto tags input never makes the child cite the requested-automation note',
    { timeout: 5000 },
    async () => {
      const fixture = researchInputFixture((capture) => {
        capture.notes = []
        capture.settings_intent = {
          value: {
            supplier: { absent: false, selection: { mode: 'unset' } },
            order: { reference: { mode: 'auto' }, purchase_date: { mode: 'auto' } },
            shared_tags: { manual: [], auto: true },
          },
          default_location_draft: null,
          version: '2',
          actor_id: capture.actor_id,
          created_at: '2026-11-05T00:00:00Z',
        } as never
      })
      assert.strictEqual(fixture.manifest.notes.length, 1, 'only the requested-automation note')
      const messages: ProcessingEnvelopeDto[] = []
      const runner = restrictedResearchRunner({
        createSession: async () => child('proposal'),
        createBroker: async () => ({ call: async () => assert.fail('no broker call'), close() {} }),
      })
      await runner.run(fixture.input, async (message) => {
        messages.push(message)
      })
      const result = messages.find((message) => message.kind === 'proposal')
      assert.ok(result && result.kind === 'proposal')
      assert.doesNotThrow(() => validateProposalSources(fixture.manifest, result.payload))
    },
  )
})
