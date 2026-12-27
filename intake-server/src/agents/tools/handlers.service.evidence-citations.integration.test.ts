import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import sharp from 'sharp'
import { validate, type CaptureSnapshotDto } from '@invimport/contracts'
import { sha256Hex } from '@invimport/test-kit'
import { processingFixture } from '#test/support/processing.ts'
import { lotSession, leadSession, seedPhoto } from '#test/support/sessions.ts'
import { BlobStore } from '#/media/blobs/blob-store.service.ts'
import { readMediaStoreIdentity } from '#/media/blobs/store-identity.service.ts'
import { transaction } from '#/db/database.ts'
import {
  issueSessionCapability,
  revokeSessionCapability,
} from '#/agents/tools/capability.service.ts'
import { sessionTools } from '#/agents/tools/handlers.service.ts'
import { recordPhotoRelease } from '#/agents/tools/photo-release.service.ts'
import { SESSION_IMAGE_BUDGET_BYTES } from '#/agents/tools/session-tool-context.ts'

useSystemClock()

describe('session-evidence-citations', () => {
  /** A lot the lead forms from one item it reads on the photo's 32×24 preview. */
  async function formedLot(
    fixture: Awaited<ReturnType<typeof processingFixture>>,
    tools: ReturnType<typeof sessionTools>,
    token: string,
    batch: CaptureSnapshotDto,
    versionId: string,
  ) {
    const recorded = await tools.record_observation(token, {
      base_revision: batch.revision,
      evidence_version_id: versionId,
      page: 1,
      region: {
        kind: 'pixels',
        x: 0,
        y: 0,
        width: 16,
        height: 12,
        source_width: 32,
        source_height: 24,
      },
      readings: { markings: ['10K'], confidence: 'high' },
    })
    assert.ok(recorded.result.ok, JSON.stringify(recorded.result))
    const formed = await tools.propose_lot(token, {
      base_revision: recorded.result.revision,
      label: 'Resistor 10K',
      observation_ids: [recorded.result.id],
    })
    assert.ok(formed.result.ok, JSON.stringify(formed.result))
    const { id } = formed.result
    const read = (await fixture.http(`/batches/${batch.id}`)).value as CaptureSnapshotDto
    return read.lots.find((lot) => lot.id === id)!
  }

  for (const mode of ['manifest', 'notice', 'lead'] as const) {
    test(`${mode}: fetched source cites original bytes and needs a released view`, async () => {
      const fixture = await processingFixture()
      const root = await realpath(await mkdtemp(join(tmpdir(), 'citation-test-')))
      try {
        const capture = await fixture.seedCapture()
        const original = await sharp({
          create: { width: 64, height: 48, channels: 3, background: 'red' },
        })
          .png()
          .toBuffer()
        const preview = await sharp(original).resize(32, 24).png({ compressionLevel: 9 }).toBuffer()
        const store = await BlobStore.initialize(
          join(root, 'blobs'),
          await readMediaStoreIdentity(fixture.db.pool),
        )
        await transaction(fixture.db.pool, async (client) => {
          await store.publish(client, original)
          await store.publish(client, preview)
        })
        const photo = await seedPhoto(
          fixture,
          capture.batch.id,
          { width: 32, height: 24 },
          'Test photo',
          0,
          { original, preview },
        )
        if (mode === 'manifest') {
          await fixture.db.pool.query(
            'INSERT INTO media_subject_link(id,batch_id,evidence_id,subject_id,linked,revision,actor_id) VALUES($1,$2,$3,$4,true,1,$5)',
            [
              randomUUID(),
              capture.batch.id,
              photo.evidence,
              capture.packetA.id,
              fixture.identity.actor,
            ],
          )
        }
        const session =
          mode === 'lead'
            ? await leadSession(fixture, capture)
            : await lotSession(fixture, capture, capture.packetA)
        if (mode !== 'manifest') {
          await fixture.db.pool.query(
            "INSERT INTO agent_session_inbox(id,session_lineage_id,seq,kind,payload,idempotency_key) VALUES($1,$2,1,'evidence',$3,$4)",
            [
              randomUUID(),
              session.job,
              { evidence_id: photo.evidence, version_id: photo.version },
              photo.version,
            ],
          )
        }
        const token = await transaction(fixture.runner.pool, (client) =>
          issueSessionCapability(client, session.attempt),
        )
        const context = {
          pool: fixture.runner.pool,
          writerPool: fixture.writer.pool,
          config: fixture.config,
          store,
          evidenceDelivery: 'inline' as const,
          statusIntervalMs: 0,
          imageBudget: new Map<string, number>(),
          cropCacheDir: join(root, 'crops'),
        }
        const tools = sessionTools(context)
        const args = { evidence_id: photo.evidence, version_id: photo.version }
        const source = {
          kind: 'media_version' as const,
          evidence_id: photo.evidence,
          version_id: photo.version,
          sha256: sha256Hex(original),
        }
        // The lead publishes a lot's facts, which rest on the observations that formed it; a lot's
        // own session publishes its Research.
        const lot =
          mode === 'lead'
            ? await formedLot(fixture, tools, token, capture.batch, photo.version)
            : capture.packetA
        const proposal = (cited = source) => ({
          proposal: {
            subject_id: lot.id,
            summary: 'A resistor from the picture',
            sources: [cited],
            ...(mode === 'lead'
              ? {
                  schema_version: 'examine-facts/1',
                  condition: { value: 'Opened packet', confidence: 'medium' },
                  relies_on: {
                    fields: ['quantity'],
                    sources: [
                      cited,
                      {
                        kind: 'observation_set',
                        lot_id: lot.id,
                        version: lot.observation_set_version,
                      },
                    ],
                  },
                }
              : {
                  schema_version: 'research/1',
                  relies_on: { fields: ['identity'], sources: [cited] },
                }),
          },
        })
        const refused = async (handlers: typeof tools, args = proposal()) => {
          const output = await handlers.propose(token, args)
          assert.strictEqual(
            !output.result.ok && output.result.error,
            'source_not_delivered',
            JSON.stringify(output.result),
          )
        }
        const accepted = async (handlers: typeof tools) => {
          const output = await handlers.propose(token, proposal())
          assert.strictEqual(output.result.ok, true, JSON.stringify(output.result))
        }
        const views = async () =>
          (
            await fixture.db.pool.query<{ version: string }>(
              "SELECT payload->>'version_id' AS version FROM agent_session_outbox WHERE session_id=$1 AND kind='photo_view'",
              [session.attempt],
            )
          ).rows.map((row) => row.version)
        await refused(tools)
        const fetched = await tools.fetch_evidence(token, args)
        validate('SessionToolResult', fetched.result)
        assert.strictEqual(fetched.images?.length, 1)
        assert.ok(fetched.result.ok)
        if (!fetched.result.ok) {
          throw new Error('expected fetched evidence')
        }
        assert.deepEqual(fetched.result.source, source)
        assert.notStrictEqual(source.sha256, sha256Hex(preview))
        // The view is not yet handed to the provider, so nothing may cite it.
        await refused(tools)
        await recordPhotoRelease(
          fixture.runner.pool,
          session.attempt,
          String(fetched.result.view_seq),
        )
        await refused(tools, proposal({ ...source, sha256: sha256Hex(preview) }))
        await accepted(tools)
        // The release is retained, so it outlives the worker that recorded it.
        const restarted = sessionTools({ ...context })
        await accepted(restarted)
        context.imageBudget.set(sha256Hex(Buffer.from(token)), SESSION_IMAGE_BUDGET_BYTES)
        const exhausted = await restarted.fetch_evidence(token, args)
        assert.strictEqual(exhausted.images, undefined)
        assert.ok(exhausted.result.ok && exhausted.result.source === undefined)
        const fileBudget = new Map([[sha256Hex(Buffer.from(token)), SESSION_IMAGE_BUDGET_BYTES]])
        const filed = sessionTools({
          ...context,
          evidenceDelivery: 'file',
          imageBudget: fileBudget,
        })
        const viewsBefore = await views()
        const deliveredAnyway = await filed.fetch_evidence(token, args)
        const viewsAfter = await views()
        assert.strictEqual(deliveredAnyway.images?.length, 1)
        assert.strictEqual(
          deliveredAnyway.result.ok && deliveredAnyway.result.source !== undefined,
          true,
        )
        assert.strictEqual(
          fileBudget.get(sha256Hex(Buffer.from(token))),
          SESSION_IMAGE_BUDGET_BYTES,
        )
        assert.strictEqual(viewsAfter.length, viewsBefore.length + 1)
        const unsetBudget = new Map([[sha256Hex(Buffer.from(token)), SESSION_IMAGE_BUDGET_BYTES]])
        const unset = sessionTools({
          ...context,
          evidenceDelivery: undefined,
          imageBudget: unsetBudget,
        })
        const byDefault = await unset.fetch_evidence(token, args)
        assert.strictEqual(byDefault.images?.length, 1)
        assert.strictEqual(
          unsetBudget.get(sha256Hex(Buffer.from(token))),
          SESSION_IMAGE_BUDGET_BYTES,
        )
        context.imageBudget.clear()
        const cropped = await restarted.fetch_evidence(token, {
          ...args,
          page: 1,
          region: {
            x: 0,
            y: 0,
            width: 16,
            height: 12,
            source_width: 32,
            source_height: 24,
          },
        })
        assert.ok(cropped.result.ok)
        if (cropped.result.ok) {
          assert.deepEqual(cropped.result.source, source)
        }
        assert.strictEqual(cropped.images?.length, 1)
        await accepted(restarted)
        const read = await fixture.http(`/batches/${capture.batch.id}/processing`)
        assert.strictEqual(read.status, 200, 'a delivered citation keeps Processing readable')
        if (mode === 'notice') {
          const emptyStore = await BlobStore.initialize(
            join(root, 'empty-blobs'),
            await readMediaStoreIdentity(fixture.db.pool),
          )
          const missingContext = {
            ...context,
            store: emptyStore,
            imageBudget: new Map(),
          }
          const missing = sessionTools(missingContext)
          const viewed = await views()
          await expect(missing.fetch_evidence(token, args)).rejects.toThrow()
          assert.deepEqual(await views(), viewed)
          const foreign = await fixture.seedCapture()
          const foreignPhoto = await seedPhoto(
            fixture,
            foreign.batch.id,
            { width: 32, height: 24 },
            'Other batch',
            0,
            { original, preview },
          )
          await fixture.db.pool.query(
            "INSERT INTO agent_session_inbox(id,session_lineage_id,seq,kind,payload,idempotency_key) VALUES($1,$2,2,'evidence',$3,$4)",
            [
              randomUUID(),
              session.job,
              { evidence_id: foreignPhoto.evidence, version_id: foreignPhoto.version },
              foreignPhoto.version,
            ],
          )
          const foreignResult = await tools.fetch_evidence(token, {
            evidence_id: foreignPhoto.evidence,
            version_id: foreignPhoto.version,
          })
          assert.strictEqual(foreignResult.result.ok, false)
          assert.deepEqual(await views(), viewed)
        }
        const outside = await tools.fetch_evidence(token, {
          evidence_id: randomUUID(),
          version_id: photo.version,
        })
        assert.strictEqual(outside.result.ok, false)
        if (mode === 'notice') {
          const read = store.read.bind(store)
          store.read = async (sha: string) => {
            const bytes = await read(sha)
            await transaction(fixture.runner.pool, (client) =>
              revokeSessionCapability(client, session.attempt),
            )
            return bytes
          }
          const viewed = await views()
          const revokedContext = { ...context, imageBudget: new Map() }
          const revoked = await sessionTools(revokedContext).fetch_evidence(token, args)
          assert.strictEqual(revoked.result.ok, false)
          assert.strictEqual(revoked.images, undefined)
          assert.deepEqual(await views(), viewed)
        }
      } finally {
        await fixture.dispose()
        await rm(root, { recursive: true, force: true })
      }
    })
  }
})
