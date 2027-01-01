import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { cancelRun, snapshot } from '#/execution/authority.service.ts'
import { attachmentOperations } from '#/execution/media-plan.ts'
import { PHOTO_BYTES } from '#test/support/executor-run.ts'
import {
  fakeExecutor,
  journalCreate,
  journalUpload,
  MEDIA_PLAN,
  photoReceipt,
  RUN,
} from '#test/support/fake-executor.ts'
import {
  authorizeAttachmentRequest,
  checkpointAttachment,
  recordAttachmentVerification,
  type AttachmentJournalContext,
} from './attachment-journal.service.ts'
import { selectAttachmentRecovery } from './attachment-recovery.service.ts'

const [operation] = attachmentOperations(MEDIA_PLAN)
const ARTIFACT = operation!.artifactKey
const LINE = MEDIA_PLAN.operations[0]!.operationKey
const UPLOAD = testId('8', 1)
const LOST = {
  outcome: 'transport_loss',
  status: null,
  bytes: null,
  certainty: 'unknown',
  remotePk: null,
} as const

/** A media run whose item exists, and the journal of its one photo. */
function journal(changes: Partial<AttachmentJournalContext> = {}) {
  const db = fakeExecutor({ plan: MEDIA_PLAN })
  journalCreate(db.tables, LINE, { id: testId('9', 1) })
  const context: AttachmentJournalContext = {
    pool: db.pool,
    runId: RUN.runId,
    operation: operation!,
    recoveryId: null,
    health: async () => undefined,
    ...changes,
  }
  const authorize = (
    kind: Parameters<typeof authorizeAttachmentRequest>[1] = 'create_attachment',
    recoveryId = context.recoveryId,
  ) => authorizeAttachmentRequest({ ...context, recoveryId }, kind, { kind })
  const recover = () => selectAttachmentRecovery(db.client, RUN.runId, ARTIFACT, RUN.actorId)
  const upload = async () => (await snapshot(db.client, RUN.runId)).attachments[0]!
  return { ...db, context, authorize, recover, upload }
}

describe('attachment-journal.service', () => {
  test('a request is journalled before it may be sent, once', async () => {
    const { authorize, tables } = journal()

    const intent = await authorize('get_stock')

    assert.deepInclude(tables.executor_attachment_intent![0], {
      id: intent!.id,
      kind: 'get_stock',
      attempt: 1,
      request_bytes: intent!.bytes,
    })
    await expect(authorize('get_stock')).rejects.toThrow('selected_attachment_recovery_required')
  })

  test('only the approved file, for a confirmed item, while the run holds its source', async () => {
    const changed = journal({ operation: { ...operation!, byteSize: '6' } })
    const itemless = journal()
    itemless.tables.executor_effect![0]!.certainty = 'unknown'
    const released = journal()
    released.tables.executor_guard![0]!.active_run = null

    await expect(changed.authorize()).rejects.toThrow('attachment_approval_scope_changed')
    await expect(itemless.authorize()).rejects.toThrow('attachment_destination_not_confirmed')
    await expect(released.authorize()).rejects.toThrow('source_not_owned')
  })

  test('a cancellation stops requests, except for a recovery selected after it', async () => {
    const { authorize, client, recover, tables } = journal()
    const early = await recover()
    await cancelRun(client, RUN.runId, RUN.actorId)
    const late = await recover()

    assert.isNull(await authorize())
    assert.isNull(await authorize('create_attachment', early))
    assert.lengthOf(tables.executor_attachment_intent!, 0)
    assert.isNotNull(await authorize('create_attachment', late))
  })

  test('an upload that may have been stored is never sent again', async () => {
    const { authorize, recover, tables } = journal()
    journalUpload(tables, UPLOAD)
    const look = await recover()

    await expect(authorize()).rejects.toThrow('attachment_create_not_recoverable')
    await expect(authorize('create_attachment', look)).rejects.toThrow(
      'attachment_verification_is_read_only',
    )
    assert.isNotNull(await authorize('lookup_attachment', look))
  })

  test('an upload never sent is retried once per recovery', async () => {
    const { authorize, recover, tables } = journal()
    journalUpload(tables, UPLOAD, { certainty: 'none' })
    const repair = await recover()

    await expect(authorize()).rejects.toThrow('selected_attachment_recovery_required')
    await expect(authorize('create_attachment', testId('8', 9))).rejects.toThrow(
      'attachment_recovery_authority_missing',
    )
    await authorize('create_attachment', repair)
    assert.deepInclude(tables.executor_attachment_intent!.at(-1), {
      attempt: 2,
      recovery_id: repair,
    })
  })

  test('an outcome is kept even when the run was cancelled meanwhile', async () => {
    const { authorize, client, context, tables, upload } = journal()
    const intent = await authorize()
    await cancelRun(client, RUN.runId, RUN.actorId)

    await checkpointAttachment(context, intent!.id, 'create_attachment', LOST)

    assert.strictEqual(tables.executor_attachment_result![0]!.outcome, 'transport_loss')
    assert.strictEqual((await upload()).certainty, 'unknown')
  })

  test('only an upload has an effect, and a matching download confirms it', async () => {
    const { authorize, context, recover, tables, upload } = journal()
    const read = await authorize('get_stock')
    await checkpointAttachment(context, read!.id, 'get_stock', { ...LOST, certainty: 'none' })
    assert.lengthOf(tables.executor_attachment_effect!, 0)

    journalUpload(tables, UPLOAD)
    const file = await authorize('download_attachment', await recover())
    await checkpointAttachment(context, file!.id, 'download_attachment', {
      outcome: 'response',
      status: 200,
      bytes: Buffer.concat([Buffer.from(`${JSON.stringify(photoReceipt())}\n`), PHOTO_BYTES]),
      certainty: 'none',
      remotePk: null,
    })
    await recordAttachmentVerification(
      context,
      file!.id,
      UPLOAD,
      'matches',
      '8101',
      {
        artifactKey: ARTIFACT,
        stockPk: '7101',
        digest: operation!.blobDigest,
        byteSize: operation!.byteSize,
        mediaType: 'image/png',
      },
      Buffer.from(operation!.blobDigest, 'hex'),
    )

    assert.deepInclude(await upload(), { certainty: 'confirmed', remotePk: '8101' })
  })
})
