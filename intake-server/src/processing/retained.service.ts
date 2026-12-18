import {
  validate,
  webPageUrlAccepted,
  type SessionInputDto,
  type RetainedSessionProposalDto,
  type SessionAskArgsDto,
  type SessionAskArgsV2Dto,
  type SessionEnvelopeDto,
} from '@invimport/contracts'
import { deliveredSourceCheck, proposalCitations } from './provenance.ts'
import { canonicalRecord } from '@invimport/contracts/json'
import { fail, unseal } from './model.ts'
interface MessageSeal {
  attemptId: string
  jobId: string
  commandId: string
  manifestDigest: Buffer
  envelopeBytes: Buffer
  envelopeDigest: Buffer
  disposition: string
}

/** A retained question's sealed message, with the stored spec bytes and their digest. */
export type RetainedQuestionSeal = MessageSeal & { specBytes: Buffer; specDigest: Buffer }

/** A session message's bytes, bound to its job, attempt, command and opening manifest. */
function acceptedSessionMessage(seal: MessageSeal): SessionEnvelopeDto {
  const value = unseal(seal.envelopeBytes, seal.envelopeDigest)
  validate('SessionEnvelope', value)
  const envelope = value as SessionEnvelopeDto
  const parentMatches =
    envelope.attempt_id === seal.attemptId &&
    envelope.job_id === seal.jobId &&
    envelope.command_id === seal.commandId &&
    envelope.input_sha256 === seal.manifestDigest.toString('hex')
  if (!parentMatches || seal.disposition !== 'accepted') {
    fail('retained_message_binding_invalid')
  }
  return envelope
}

/** A job may hold earlier-profile and session attempts; each message's own bytes decide. */
export function isSessionMessage(seal: Pick<MessageSeal, 'envelopeBytes' | 'envelopeDigest'>) {
  const value = unseal(seal.envelopeBytes, seal.envelopeDigest) as { schema_version?: unknown }
  return value.schema_version === 'bench-intake-session/1'
}

/** Batch media version identity used to validate session proposal citations. */
export interface BatchMediaVersion {
  versionId: string
  evidenceId: string
  digest: string
}

export function retainedSessionProposal(
  seal: MessageSeal & { valueBytes: Buffer; valueDigest: Buffer },
  subjectId: string | null,
  manifest: SessionInputDto,
  /** For the lead job (no subject): the batch's lots a proposal may be about. */
  batchLots: ReadonlySet<string> = new Set(),
  /** Batch versions a session may have been delivered after opening, through an evidence notice. */
  batchVersions: readonly BatchMediaVersion[] = [],
): RetainedSessionProposalDto {
  const envelope = acceptedSessionMessage(seal)
  const value = unseal(seal.valueBytes, seal.valueDigest)
  validate('RetainedSessionProposal', value)
  const proposal = value as RetainedSessionProposalDto
  if (
    envelope.kind !== 'proposal' ||
    // Sealed with canonicalRecord, which keeps a typed output's numbers, such as datasheet pages.
    canonicalRecord(envelope.payload) !== canonicalRecord(proposal) ||
    (subjectId === null ? !batchLots.has(proposal.subject_id) : proposal.subject_id !== subjectId)
  ) {
    fail('retained_proposal_binding_invalid')
  }
  const delivered = deliveredSourceCheck(
    { batchId: manifest.batch_id, notes: manifest.notes, media: manifest.media },
    batchVersions,
  )
  // Only top-level sources can be web pages: agent-reported, never delivered evidence.
  const cited = proposalCitations(proposal)
  const citationsHold = cited.every((source) =>
    source.kind === 'web_page' ? webPageUrlAccepted(source.url) : delivered(source),
  )
  if (!citationsHold) {
    fail('retained_proposal_binding_invalid')
  }
  return proposal
}

export function retainedSessionQuestion(
  seal: RetainedQuestionSeal,
  subjectId: string | null,
  /** For the lead job: the batch's subjects a question may be about, besides the whole batch. */
  batchSubjects: ReadonlySet<string> = new Set(),
): SessionAskArgsDto | SessionAskArgsV2Dto {
  const envelope = acceptedSessionMessage(seal)
  const value = unseal(seal.specBytes, seal.specDigest)
  const stepped =
    typeof value === 'object' &&
    value !== null &&
    'schema_version' in value &&
    value.schema_version === 'bench-intake-question/2'
  validate(stepped ? 'SessionAskArgsV2' : 'SessionAskArgs', value)
  // Validated above against the version the stored bytes name.
  const ask = value as SessionAskArgsDto | SessionAskArgsV2Dto
  if (
    envelope.kind !== 'question' ||
    canonicalRecord(envelope.payload) !== canonicalRecord(ask) ||
    (subjectId === null
      ? ask.subject_id !== null && !batchSubjects.has(ask.subject_id)
      : ask.subject_id !== subjectId)
  ) {
    fail('retained_question_binding_invalid')
  }
  return ask
}
