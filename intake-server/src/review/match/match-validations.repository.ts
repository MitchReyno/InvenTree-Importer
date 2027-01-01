import type { PoolClient } from 'pg'
import { and, eq } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { sha256 } from '#/digest.ts'
import type { MatchReadReceipt } from '#/review/model.ts'
import {
  manualListReadIntents,
  manualListReadResults,
  manualMatchValidations,
} from '#/review/schema.ts'

type ValidationRow = typeof manualMatchValidations.$inferInsert

export function insertMatchValidation(
  client: PoolClient,
  scope: { batchId: string; commandId: string },
  lotId: string,
  validation: { search: { kind: ValidationRow['kind'] } },
  result: ValidationRow['result'],
  pin: {
    generation: ValidationRow['searchGeneration']
    identityRevision: ValidationRow['identityRevision']
    outcomeRevision: ValidationRow['outcomeRevision']
    keysDigest: ValidationRow['keysDigest']
  },
  local: Buffer,
  findings: Buffer,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(manualMatchValidations)
      .values({
        prepareCommandId: scope.commandId,
        batchId: scope.batchId,
        lotId,
        kind: validation.search.kind,
        result,
        searchGeneration: pin.generation,
        identityRevision: pin.identityRevision,
        outcomeRevision: pin.outcomeRevision,
        keysDigest: pin.keysDigest,
        localBytes: local,
        localDigest: sha256(local),
        findingsBytes: findings,
        findingsDigest: sha256(findings),
      }),
  )
}

export function insertMatchFindingPage(
  client: PoolClient,
  scope: { commandId: string },
  lotId: string,
  number: number,
  page: Buffer,
) {
  return client.query(
    `INSERT INTO public.manual_match_finding_page
          (prepare_command_id,lot_id,page,findings_bytes,findings_digest)
         VALUES ($1,$2,$3,$4,$5)`,
    [scope.commandId, lotId, number, page, sha256(page)],
  )
}

export function selectMatchValidations(
  client: PoolClient,
  batchId: string,
  prepareCommandId: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select()
      .from(manualMatchValidations)
      .where(
        and(
          eq(manualMatchValidations.batchId, batchId),
          eq(manualMatchValidations.prepareCommandId, prepareCommandId),
        ),
      ),
  )
}

/** Each validation's digests, with whether its retained local bytes still match. */
export function selectValidationManifest(client: PoolClient, batchId: string, commandId: string) {
  return client.query<{
    lot_id: string
    kind: string
    result: string
    search_generation: string
    identity_revision: string
    outcome_revision: string
    keys: string
    local: string
    findings: string
    local_valid: boolean
    findings_bytes: Buffer
  }>(
    `SELECT lot_id,kind,result,search_generation::text,identity_revision::text,outcome_revision::text,
        encode(keys_digest,'hex') AS keys, encode(local_digest,'hex') AS local, local_digest=sha256(local_bytes) AS local_valid,
        encode(findings_digest,'hex') AS findings, findings_bytes
      FROM manual_match_validation WHERE batch_id=$1 AND prepare_command_id=$2 ORDER BY lot_id`,
    [batchId, commandId],
  )
}

/** Whose read a preparation journals: a lot's, a catalogue draft's, a new Part's or the order's. */
export interface ListReadScope {
  batchId: string
  commandId: string
  subjectKind: 'lot' | 'catalogue_draft' | 'part' | 'purchase_order'
  subjectId: string
}

/**
 * One preparation's list reads for one kind of subject, in each subject's order. One that was never
 * answered has no outcome.
 */
export function selectSubjectListReads(
  client: PoolClient,
  batchId: string,
  commandId: string,
  subjectKind: ListReadScope['subjectKind'],
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        subjectId: manualListReadIntents.lotId,
        sequence: manualListReadIntents.sequence,
        intentBytes: manualListReadIntents.intentBytes,
        intentDigest: manualListReadIntents.intentDigest,
        outcome: manualListReadResults.outcome,
        receiptBytes: manualListReadResults.receiptBytes,
        receiptDigest: manualListReadResults.receiptDigest,
      })
      .from(manualListReadIntents)
      .leftJoin(manualListReadResults, eq(manualListReadResults.intentId, manualListReadIntents.id))
      .where(
        and(
          eq(manualListReadIntents.batchId, batchId),
          eq(manualListReadIntents.prepareCommandId, commandId),
          eq(manualListReadIntents.subjectKind, subjectKind),
        ),
      )
      .orderBy(manualListReadIntents.lotId, manualListReadIntents.sequence),
  )
}

/** Each of a lot's list reads' receipt digests, with whether its retained bytes still match. */
export function selectListReadReceipts(client: PoolClient, batchId: string, commandId: string) {
  return client.query<MatchReadReceipt & { lot_id: string; valid: boolean }>(
    `SELECT i.lot_id,i.id,i.sequence,encode(i.intent_digest,'hex') AS intent,r.outcome,
            encode(r.receipt_digest,'hex') AS result,
            (i.intent_digest=sha256(i.intent_bytes) AND r.receipt_digest=sha256(r.receipt_bytes)) AS valid
     FROM manual_list_read_intent i LEFT JOIN manual_list_read_result r ON r.intent_id=i.id
     WHERE i.batch_id=$1 AND i.prepare_command_id=$2 AND i.subject_kind='lot'
     ORDER BY i.lot_id,i.sequence`,
    [batchId, commandId],
  )
}

export function insertListReadIntent(
  client: PoolClient,
  intentId: string,
  scope: ListReadScope,
  readSequence: number,
  bytes: Buffer,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(manualListReadIntents)
      .values({
        id: intentId,
        batchId: scope.batchId,
        prepareCommandId: scope.commandId,
        subjectKind: scope.subjectKind,
        lotId: scope.subjectId,
        sequence: readSequence,
        intentBytes: bytes,
        intentDigest: sha256(bytes),
      }),
  )
}

export function insertListReadResult(
  client: PoolClient,
  intentId: string,
  receipt: { outcome: 'found' | 'empty' | 'unavailable' },
  receiptBytes: Buffer,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(manualListReadResults)
      .values({
        intentId,
        outcome: receipt.outcome,
        receiptBytes,
        receiptDigest: sha256(receiptBytes),
      }),
  )
}
