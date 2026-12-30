import { canonical, strictJson } from '@invimport/contracts/json'
import { decodeStored, sha256, verifyBytes } from '#/digest.ts'

export const RECORD_BASIS_VERSION = 'bench-record-basis/1'
/** The most the basis table keeps. */
export const MAX_RECORD_BASIS_BYTES = 1048576
/** The most sources one value lists; it says how many more there are. */
export const MAX_VALUE_SOURCES = 8

/** A photo or document of the batch, which a file names and never holds. */
export interface BasisFile {
  version_id: string
  evidence_id: string
  name: string
  sha256: string
  byte_size: string
  media_type: string
  /** Where the app itself fetched it from, and when. */
  fetched_from?: { url: string; cut?: true; query_left_out?: true; at: string }
}

export type BasisSource =
  | { kind: 'photo' | 'document' | 'reading'; version_id: string }
  | { kind: 'note' | 'answer'; id: string }
  | {
      kind: 'web_page'
      /** Null for an address that isn't one. */
      url: string | null
      cut?: true
      query_left_out?: true
      title?: string
    }

interface Given {
  confidence?: 'high' | 'medium' | 'low'
  sources: BasisSource[]
  /** A count, as text. */
  sources_left_out?: string
}

/** A stage's current proposal that holds the same value the operator gave. It isn't its source. */
export interface AgreeingProposal extends Given {
  stage: string
  proposal_id: string
}

/** Who gave one value a step sends. */
export type BasisValue = { field: string } & (
  | ({
      given_by: 'agent'
      stage: string
      proposal_id: string
      /** The agent judged the amount, and the approval took its estimate. */
      estimate?: true
    } & Given)
  /** With no `agrees_with`, none is recorded: Records doesn't compare every value with one. */
  | { given_by: 'operator'; agrees_with?: AgreeingProposal[] }
  /** The app worked it out, nothing records who gave it, or the basis had no room to say. */
  | { given_by: 'app' | 'not_recorded' | 'left_out' }
)

/** What preparation knew of every record its plan may touch; its digest is in the plan. */
export interface RecordBasis {
  version: typeof RECORD_BASIS_VERSION
  made_at: string
  batch: { id: string; name: string }
  lots: { id: string; name: string }[]
  /** Each step's values, by its operation key. A step no file tells of has no entry. */
  values: Record<string, BasisValue[]>
  files: BasisFile[]
  /** The names InvenTree gave the records the plan names by ID, by `<model>:<pk>`. */
  names: Record<string, string>
}

export interface EncodedRecordBasis {
  bytes: Buffer
  digest: Buffer
}

export function encodeRecordBasis(basis: RecordBasis): EncodedRecordBasis {
  const bytes = Buffer.from(canonical(basis))
  return { bytes, digest: sha256(bytes) }
}

/** The basis the approved plan names, or a refusal. */
export function decodeRecordBasis(bytes: Buffer, basisDigest: string): RecordBasis {
  return decodeStored(() => {
    verifyBytes(bytes, Buffer.from(basisDigest, 'hex'))
    const basis = strictJson(bytes.toString('utf8'), MAX_RECORD_BASIS_BYTES) as RecordBasis
    if (basis.version !== RECORD_BASIS_VERSION) {
      throw new Error('record_basis_version_unknown')
    }
    return basis
  })
}
