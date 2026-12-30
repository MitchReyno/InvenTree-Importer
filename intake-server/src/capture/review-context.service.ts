import { DecodeError } from '@invimport/contracts/json'
import type { PoolClient } from 'pg'
import { selectDispositions, selectLatestInstructions } from './instructions.repository.ts'
import { selectLineage, selectRetirements } from './lot-history.repository.ts'

export interface IssueDispositionRecord {
  id: string
  subjectId: string
  code: string
  dependencyDigest: string
  reason: string
  actorId: string
  createdAt: string
}

export interface RetiredLotRecord {
  lotId: string
  action: 'split' | 'merge'
  revision: string
  successorLotIds: string[]
}

export interface InstructionRecord {
  id: string
  groupId: string | null
  version: string
  text: string
  actorId: string
  createdAt: string
}

/** Capture-owned review facts: lineage, retirement and recorded warning dispositions. */
export interface CaptureReviewContext {
  retiredLotIds: ReadonlySet<string>
  retired: RetiredLotRecord[]
  /** Successor lot → its direct predecessors, sorted. */
  predecessors: ReadonlyMap<string, string[]>
  /** Subject → dispositions, newest first. */
  dispositions: ReadonlyMap<string, IssueDispositionRecord[]>
}

export const EMPTY_REVIEW_CONTEXT: CaptureReviewContext = {
  retiredLotIds: new Set(),
  retired: [],
  predecessors: new Map(),
  dispositions: new Map(),
}

interface LineageEdge {
  predecessorLotId: string
  successorLotId: string
  action: 'split' | 'merge'
}

interface RetirementRecord {
  lotId: string
  revision: bigint
}

function appendTo<V>(map: Map<string, V[]>, key: string, value: V) {
  const existing = map.get(key)
  if (existing) {
    existing.push(value)
  } else {
    map.set(key, [value])
  }
}

function retiredRecords(
  retirements: RetirementRecord[],
  lineage: LineageEdge[],
): RetiredLotRecord[] {
  return retirements.map((retirement) => {
    const edges = lineage.filter((edge) => edge.predecessorLotId === retirement.lotId)
    if (!edges.length) {
      throw new DecodeError('capture_retirement_without_lineage')
    }
    return {
      lotId: retirement.lotId,
      action: edges[0].action,
      revision: retirement.revision.toString(),
      successorLotIds: edges.map((edge) => edge.successorLotId).sort(),
    }
  })
}

export async function loadReviewContext(
  client: PoolClient,
  batchId: string,
): Promise<CaptureReviewContext> {
  const lineage = await selectLineage(client, batchId)
  const retirements = await selectRetirements(client, batchId)
  const dispositionRows = await selectDispositions(client, batchId)

  const predecessors = new Map<string, string[]>()
  for (const edge of lineage) {
    appendTo(predecessors, edge.successorLotId, edge.predecessorLotId)
  }
  const dispositions = new Map<string, IssueDispositionRecord[]>()
  for (const row of dispositionRows) {
    appendTo(dispositions, row.subjectId, {
      id: row.id,
      subjectId: row.subjectId,
      code: row.code,
      dependencyDigest: row.dependencyDigest.toString('hex'),
      reason: row.reason,
      actorId: row.actorId,
      createdAt: row.createdAt.toISOString(),
    })
  }
  return {
    retiredLotIds: new Set(retirements.map((row) => row.lotId)),
    retired: retiredRecords(retirements, lineage),
    predecessors,
    dispositions,
  }
}

/** Latest instruction per batch (null group) and evidence group. */
export async function latestInstructions(
  client: PoolClient,
  batchId: string,
): Promise<InstructionRecord[]> {
  const rows = await selectLatestInstructions(client, batchId)
  return rows.map((row) => ({
    id: row.id,
    groupId: row.groupId,
    version: row.version.toString(),
    text: row.text,
    actorId: row.actorId,
    createdAt: row.createdAt.toISOString(),
  }))
}
