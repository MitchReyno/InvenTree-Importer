import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import sharp from 'sharp'
import { validate } from '@invimport/contracts'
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
import { TurnEvidenceReleases } from '#/agents/shared-vm/evidence/evidence-release.ts'
import {
  recordMediaDelivery,
  sessionTools,
  SESSION_IMAGE_BUDGET_BYTES,
} from '#/agents/tools/handlers.service.ts'

useSystemClock()

describe('session-evidence-citations', () => {
  for (const mode of ['manifest', 'notice', 'lead', 'original'] as const) {
    test(`${mode}: fetched source cites original bytes and needs actual delivery`, async () => {
      const fixture = await processingFixture()
      const root = await realpath(await mkdtemp(join(tmpdir(), 'citation-test-')))
      try {
        const capture = await fixture.seedCapture()
        const original = await sharp({
          create: { width: 64, height: 48, channels: 3, background: 'red' },
        })
          .png()
          .toBuffer()
        const preview = await sharp(original)
          .resize(mode === 'original' ? 64 : 32, mode === 'original' ? 48 : 24)
          .png({ compressionLevel: 9 })
          .toBuffer()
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
          mode === 'original' ? { width: 64, height: 48 } : { width: 32, height: 24 },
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
            : await lotSession(
                fixture,
                capture,
                capture.packetA,
                mode === 'original'
                  ? {
                      profile: {
                        id: 'shared-vm-agent/3',
                        agent: {
                          provider: 'codex',
                          authentication: 'subscription',
                          model: 'fixture',
                        },
                        settingsRevision: '1',
                      },
                    }
                  : {},
              )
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
          config: fixture.config,
          store,
          evidenceImage: 'original' as const,
          evidenceDelivery: 'inline' as const,
          statusIntervalMs: 0,
          imageBudget: new Map<string, number>(),
          deliveredMedia: new Map(),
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
        const proposal = (cited = source) => ({
          proposal: {
            schema_version: 'bench-intake-proposal/5',
            subject_id: capture.packetA.id,
            summary: 'Quantity from the picture',
            sources: [cited],
            quantity: { value: '20', status: 'estimated' },
            relies_on: { fields: ['quantity'], sources: [cited] },
          },
        })
        assert.strictEqual((await tools.propose(token, proposal())).result.ok, false)
        const fetched = await tools.fetch_evidence(token, args)
        validate('SessionToolResult', fetched.result)
        assert.strictEqual(fetched.images?.length, 1)
        assert.ok(fetched.result.ok)
        if (!fetched.result.ok) {
          throw new Error('expected fetched evidence')
        }
        assert.deepEqual(fetched.result.source, source)
        assert.notStrictEqual(source.sha256, sha256Hex(preview))
        if (mode === 'original') {
          assert.deepEqual(Buffer.from(fetched.images![0]!.base64, 'base64'), original)
          assert.strictEqual(fetched.result.delivered?.scale, 1)
          assert.strictEqual(fetched.result.delivered?.sha256, sha256Hex(original))
          const releases = new TurnEvidenceReleases()
          const { releaseId } = releases.prepare(
            1,
            JSON.stringify({
              id: 1,
              result: {
                content: [{ type: 'image' }],
                structuredContent: fetched.result,
              },
            }),
            'current',
          )
          const confirm = () =>
            releases.confirm(releaseId, (release) =>
              recordMediaDelivery(
                context.deliveredMedia,
                session.job,
                release.version,
                release.page === undefined
                  ? undefined
                  : { attemptId: session.attempt, page: release.page },
              ),
            )
          assert.strictEqual((await tools.propose(token, proposal())).result.ok, false)
          confirm()
          confirm()
          assert.throws(
            () => new TurnEvidenceReleases().confirm(releaseId, () => {}),
            /unknown_evidence_release/,
          )
        }
        const wrong = await tools.propose(
          token,
          proposal({ ...source, sha256: sha256Hex(preview) }),
        )
        assert.deepEqual(
          [wrong.result.ok, !wrong.result.ok && wrong.result.error],
          [false, 'source_not_delivered'],
        )
        assert.strictEqual((await tools.propose(token, proposal())).result.ok, true)
        const restarted = sessionTools({ ...context, deliveredMedia: new Map() })
        assert.strictEqual((await restarted.propose(token, proposal())).result.ok, false)
        context.imageBudget.set(sha256Hex(Buffer.from(token)), SESSION_IMAGE_BUDGET_BYTES)
        const exhausted = await restarted.fetch_evidence(token, args)
        assert.strictEqual(exhausted.images, undefined)
        assert.ok(exhausted.result.ok && exhausted.result.source === undefined)
        const fileBudget = new Map([[sha256Hex(Buffer.from(token)), SESSION_IMAGE_BUDGET_BYTES]])
        const filed = sessionTools({
          ...context,
          evidenceDelivery: 'file',
          imageBudget: fileBudget,
          deliveredMedia: new Map(),
        })
        const viewsBefore = await fixture.db.pool.query<{ views: number }>(
          "SELECT count(*)::int AS views FROM agent_session_outbox WHERE session_id=$1 AND kind='photo_view'",
          [session.attempt],
        )
        const deliveredAnyway = await filed.fetch_evidence(token, args)
        const viewsAfter = await fixture.db.pool.query<{ views: number }>(
          "SELECT count(*)::int AS views FROM agent_session_outbox WHERE session_id=$1 AND kind='photo_view'",
          [session.attempt],
        )
        assert.strictEqual(deliveredAnyway.images?.length, 1)
        assert.strictEqual(
          deliveredAnyway.result.ok && deliveredAnyway.result.source !== undefined,
          true,
        )
        assert.strictEqual(
          fileBudget.get(sha256Hex(Buffer.from(token))),
          SESSION_IMAGE_BUDGET_BYTES,
        )
        assert.strictEqual(viewsAfter.rows[0]!.views, viewsBefore.rows[0]!.views + 1)
        const unsetBudget = new Map([[sha256Hex(Buffer.from(token)), SESSION_IMAGE_BUDGET_BYTES]])
        const unset = sessionTools({
          ...context,
          evidenceDelivery: undefined,
          imageBudget: unsetBudget,
          deliveredMedia: new Map(),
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
            source_width: mode === 'original' ? 64 : 32,
            source_height: mode === 'original' ? 48 : 24,
          },
        })
        assert.ok(cropped.result.ok)
        if (cropped.result.ok) {
          assert.deepEqual(cropped.result.source, source)
        }
        assert.strictEqual(cropped.images?.length, 1)
        assert.strictEqual(
          (await restarted.propose(token, proposal())).result.ok,
          mode !== 'original',
        )
        if (mode === 'original')
          assert.notDeepEqual(Buffer.from(cropped.images![0]!.base64, 'base64'), original)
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
            deliveredMedia: new Map(),
          }
          const missing = sessionTools(missingContext)
          await expect(missing.fetch_evidence(token, args)).rejects.toThrow()
          assert.strictEqual(missingContext.deliveredMedia.size, 0)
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
          assert.strictEqual(
            context.deliveredMedia.get(session.job)?.has(foreignPhoto.version),
            false,
          )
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
          const revokedContext = { ...context, imageBudget: new Map(), deliveredMedia: new Map() }
          const revoked = await sessionTools(revokedContext).fetch_evidence(token, args)
          assert.strictEqual(revoked.result.ok, false)
          assert.strictEqual(revoked.images, undefined)
          assert.strictEqual(revokedContext.deliveredMedia.size, 0)
        }
      } finally {
        await fixture.dispose()
        await rm(root, { recursive: true, force: true })
      }
    })
  }
})
