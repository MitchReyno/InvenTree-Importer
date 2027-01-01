import { randomUUID } from 'node:crypto'
import { canonical } from '@invimport/contracts/json'
import { MEDIA_SOURCE_MAX_BYTES } from '@invimport/contracts/media'
import { sha256, verifyBytes } from '#/db/authority.ts'
import { requireRunProfile, type ApplyDependencies } from '#/execution/apply.service.ts'
import { loadRun } from '#/execution/authority.service.ts'
import { selectDeploymentOrigin } from '#/execution/deployments.repository.ts'
import { isEffectsPlan } from '#/execution/effects/effects-plan.ts'
import { journalResponse } from '#/execution/journal-response.ts'
import { inventoryBody, recordGone, responseObject, responsePk } from '#/execution/response.ts'
import type { RecordFileRequestKind } from '#/execution/schema.ts'
import { executorTransaction as transaction } from '#/execution/transaction.ts'
import { LIST_BODY_MAX_BYTES } from '#/inventory/match-reads.ts'
import { inventoryTransport, qualifiedAttachmentPath } from '#/inventory/transport.ts'
import { decodeRecordBasis } from './basis.ts'
import { keepDueArchive, keepDueFiles } from './due-files.service.ts'
import { buildArchive, decodeEvidenceArchive } from './evidence-archive.ts'
import { log } from '#/events/log.ts'
import type { BlobStore } from '#/media/blobs/blob-store.service.ts'
import {
  attachmentOn,
  listedAs,
  RECORD_READS,
  recordFileMultipart,
  type FoundAttachment,
} from './file-wire.ts'
import {
  insertFileCheck,
  insertFileIntent,
  insertFileResult,
  selectFileBytes,
} from './record-files.repository.ts'
import { latestFiles, runFiles, sendOrder, type JournalledFile } from './record-files.service.ts'
import { Refusal } from '#/errors/refusal.ts'

/** What the runner gives the child beside the run: facts only Review's tables hold. */
export interface RecordFilesInput {
  requestId: string
  round: string
  approvedAt: string
  /** The basis the preparation kept, checked here against the plan's digest. */
  basis: string
  /** The list of the order's archive, checked in the same way; null for a round without one. */
  archive: string | null
}

export interface RecordFilesResult {
  /**
   * `sent`: every file was tried, or a reply said to stop. `gave_way`: it was told to stop.
   * `unavailable`: the deployment no longer is the plan's, so nothing more may be sent.
   */
  ended: 'sent' | 'gave_way' | 'not_settled' | 'unavailable'
}

/** The failures that say this deployment isn't the one the plan was approved for. */
const UNAVAILABLE = ['apply_disabled', 'apply_profile_mismatch', 'external_epoch_mismatch']

export type RecordFilesDependencies = Omit<ApplyDependencies, 'mediaStore'> & {
  /** Opens the stored photos and documents. Only an archive needs them. */
  openMediaStore?: () => Promise<Pick<BlobStore, 'read'>>
}

type Transport = ReturnType<typeof inventoryTransport>
type Reply = { status: number; bytes: Buffer; intentId: string }

/**
 * Sends a settled round's provenance files and its order's archive, one request at a time. It reads
 * the round's effects and never writes them, takes no lock on the run or its source, and keeps its
 * own journal.
 */
export async function sendRecordFiles(
  deps: RecordFilesDependencies,
  runId: string,
  input: RecordFilesInput,
  transport: Transport = inventoryTransport(deps.profile),
): Promise<RecordFilesResult> {
  try {
    return await sendAll(deps, runId, input, transport)
  } catch (error) {
    const code = error instanceof Error ? error.message : ''
    if (code === 'apply_stopping') {
      return { ended: 'gave_way' }
    }
    const otherDeployment = error instanceof Refusal && error.code === 'deployment_binding_mismatch'
    if (otherDeployment || UNAVAILABLE.includes(code)) {
      return { ended: 'unavailable' }
    }
    throw error
  }
}

async function sendAll(
  deps: RecordFilesDependencies,
  runId: string,
  { requestId, round, approvedAt, basis, archive }: RecordFilesInput,
  transport: Transport,
): Promise<RecordFilesResult> {
  const { pool, profile, gate, writer } = deps
  const { plan, planDigest, approvalId } = await loadRun(pool, runId)
  if (!isEffectsPlan(plan) || !plan.recordFiles) {
    throw new Error('record_files_not_planned')
  }
  const [deployment] = await selectDeploymentOrigin(pool, { plan })
  requireRunProfile(profile, plan, deployment.origin)
  if (profile.effectsCapability !== plan.capability) {
    throw new Error('apply_profile_mismatch')
  }

  const health = async () => {
    if (deps.stopped()) {
      throw new Error('apply_stopping')
    }
    await gate.requireClaim(deps.claimToken)
    await writer.check()
    await gate.check(pool, plan)
  }

  await health()
  const checked = decodeRecordBasis(Buffer.from(basis), plan.recordFiles.basisDigest)
  const approval = { runId, approvalId, planDigest, round, approvedAt }
  const kept = await transaction(pool, (client) =>
    keepDueFiles(client, plan, checked, approval, requestId),
  )
  if (!kept) {
    return { ended: 'not_settled' }
  }

  let archiveBuilt: Promise<Buffer | null> | undefined

  /** The archive's zip, built once. A store that can't be read holds up no other file. */
  const archiveBytes = () => {
    archiveBuilt ??= archiveOf(deps, plan.recordFiles?.archiveDigest, archive).catch(
      (error: unknown) => {
        log.error({ event: 'evidence_archive_not_built', run_id: runId, error })
        return null
      },
    )
    return archiveBuilt
  }

  const { heldAlready } = await keepDueArchive(
    pool,
    plan,
    { runId, requestId, batchName: checked.batch.name },
    archiveBytes,
  )

  /** One kept intent, at most one send, then its outcome. A refusal before the send is thrown. */
  async function request(
    file: JournalledFile,
    kind: RecordFileRequestKind,
    specification: Record<string, string>,
    send: () => Promise<Response>,
    maxBytes = 65536,
  ): Promise<Reply | null> {
    await deps.checkpoint?.('before_authorize', kind)
    await health()
    const intentId = randomUUID()
    const requestBytes = Buffer.from(canonical({ kind, ...specification }))
    const intent = { id: intentId, fileId: file.id, runId, kind, requestBytes }
    await transaction(pool, (client) => insertFileIntent(client, intent))
    await deps.checkpoint?.('intent_committed', kind, intentId)

    const settle = async (
      outcome: 'response' | 'transport_loss' | 'proven_not_sent',
      reply: Omit<Reply, 'intentId'> | null,
    ) => {
      const kept = journalResponse(reply?.bytes ?? null)
      await transaction(pool, (client) =>
        insertFileResult(client, intentId, outcome, reply?.status ?? null, kept),
      )
      await deps.checkpoint?.('result_committed', kind, intentId)
    }

    if (kind === 'upload') {
      try {
        await gate.witness(
          intentId,
          Buffer.from(planDigest, 'hex'),
          sha256(requestBytes),
          plan.deploymentId,
        )
        await health()
      } catch (error) {
        await settle('proven_not_sent', null)
        throw error
      }
    }
    let reply: Omit<Reply, 'intentId'>
    try {
      const response = await send()
      reply = { status: response.status, bytes: await inventoryBody(response, maxBytes) }
    } catch {
      await deps.checkpoint?.('response_received', kind, intentId)
      await settle('transport_loss', null)
      return null
    }
    await deps.checkpoint?.('response_received', kind, intentId)
    await settle('response', reply)
    return { ...reply, intentId }
  }

  function check(file: JournalledFile, intentId: string, found: string | null, attached = false) {
    const outcome = found === null ? 'record_deleted' : attached ? 'attached' : 'changed'
    return transaction(pool, (client) =>
      insertFileCheck(client, { intentId, fileId: file.id, outcome, remotePk: found }),
    )
  }

  /**
   * Whether an attachment holds the file's bytes; null when nothing was learnt. `unserved` isn't an
   * answer either: InvenTree has just named the attachment, but its files may be served by something
   * else, which says 404, or from an address the app may not fetch.
   */
  async function holdsFile(file: JournalledFile, { pk, path }: FoundAttachment) {
    if (!sameOrigin(path, profile.origin)) {
      return 'unserved'
    }
    const reply = await request(
      file,
      'download',
      { pk, path },
      () => transport.readPartAttachmentFile(plan, { pk, partPk: file.recordPk, path }),
      MEDIA_SOURCE_MAX_BYTES,
    )
    if (reply?.status === 404) {
      return 'unserved'
    }
    return reply?.status === 200
      ? { holds: sha256(reply.bytes).equals(file.fileDigest), intentId: reply.intentId }
      : null
  }

  /** Whether the record has the file already, by its name and then its bytes. */
  async function find(file: JournalledFile): Promise<'attached' | 'absent' | 'stop'> {
    const { recordModel, recordPk } = file
    const reply = await request(
      file,
      'list',
      { model: recordModel, pk: recordPk },
      () => transport.listNewestAttachments(plan, recordModel, recordPk),
      LIST_BODY_MAX_BYTES,
    )
    const listed = reply?.status === 200 ? readable(() => listedAs(reply.bytes, file)) : null
    if (!listed) {
      return 'stop'
    }
    for (const attachment of listed) {
      const held = await holdsFile(file, attachment)
      if (!held || held === 'unserved') {
        return 'stop'
      }
      if (held.holds) {
        await check(file, held.intentId, attachment.pk, true)
        return 'attached'
      }
    }
    return 'absent'
  }

  async function confirm(file: JournalledFile, pk: string): Promise<'next' | 'stop'> {
    const reply = await request(file, 'read_back', { pk }, () =>
      transport.readPartAttachmentMetadata(plan, pk),
    )
    if (!reply) {
      return 'stop'
    }
    if (recordGone(reply.status, reply.bytes, 'Attachment')) {
      await check(file, reply.intentId, pk)
      return 'next'
    }
    const row = reply.status === 200 ? readable(() => responseObject(reply.bytes)) : null
    if (!row) {
      return 'stop'
    }
    const attachment = attachmentOn(row, file)
    if (!attachment) {
      await check(file, reply.intentId, pk)
      return 'next'
    }
    const held = await holdsFile(file, attachment)
    if (!held) {
      return 'stop'
    }
    if (held === 'unserved') {
      // InvenTree took this file and will take the others, so one try sends them all.
      return 'next'
    }
    await check(file, held.intentId, pk, held.holds)
    return 'next'
  }

  async function storedBytes(file: JournalledFile) {
    const [stored] = await selectFileBytes(pool, file.id)
    return stored.fileBytes
  }

  async function send(file: JournalledFile): Promise<'next' | 'stop'> {
    const { recordModel, recordPk, name } = file
    const { kind, gone } = RECORD_READS[recordModel]
    const record = await request(file, 'read', { model: recordModel, pk: recordPk }, () =>
      transport.readSupported(plan, kind, recordPk),
    )
    if (record && recordGone(record.status, record.bytes, gone)) {
      await check(file, record.intentId, null)
      return 'next'
    }
    const read = record?.status === 200 ? readable(() => responseObject(record.bytes)) : null
    if (!read || readable(() => responsePk(read.pk)) !== recordPk) {
      return 'stop'
    }
    // An archive's name is its bytes', so one an earlier round sent and lost track of is found.
    if (file.state.maybeSent || file.purpose === 'archive') {
      const found = await find(file)
      if (found !== 'absent') {
        return found === 'attached' ? 'next' : 'stop'
      }
    }
    const bytes = file.purpose === 'archive' ? await archiveBytes() : await storedBytes(file)
    if (!bytes) {
      return 'next'
    }
    verifyBytes(bytes, file.fileDigest)
    const { body, contentType, digest } = recordFileMultipart(file, bytes)
    const reply = await request(
      file,
      'upload',
      {
        model: recordModel,
        pk: recordPk,
        name,
        fileDigest: file.fileDigest.toString('hex'),
        multipartDigest: digest,
        contentType,
      },
      () => transport.sendRecordFile(plan, body, contentType),
    )
    if (reply?.status === 400) {
      return 'next'
    }
    const pk =
      reply?.status === 201 ? readable(() => responsePk(responseObject(reply.bytes).pk)) : null
    return pk ? confirm(file, pk) : 'stop'
  }

  for (const file of sendOrder(latestFiles(await runFiles(pool, runId)))) {
    const over = file.state.over || (heldAlready && file.purpose === 'archive')
    if (!over && (await send(file)) === 'stop') {
      break
    }
  }
  return { ended: 'sent' }
}

async function archiveOf(
  { openMediaStore }: RecordFilesDependencies,
  listDigest: string | undefined,
  list: string | null,
) {
  if (!openMediaStore || !listDigest || list === null) {
    throw new Error('evidence_archive_unavailable')
  }
  const decoded = decodeEvidenceArchive(Buffer.from(list), listDigest)
  const store = await openMediaStore()
  return buildArchive(decoded, (digest) => store.read(digest))
}

function readable<T>(read: () => T): T | null {
  try {
    return read()
  } catch {
    return null
  }
}

/** Whether the app may download a file from there, asked before the request is kept. */
function sameOrigin(path: string, origin: string) {
  return readable(() => qualifiedAttachmentPath(path, new URL(origin))) !== null
}
