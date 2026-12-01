import { eq, getTableColumns } from 'drizzle-orm'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import {
  processingQuestions,
  processingAttempts,
  processingInputs,
  processingMessages,
} from './schema.ts'
import type { PoolClient } from 'pg'
import {
  validate,
  webPageUrlAccepted,
  type SessionInputDto,
  type RetainedSessionProposalDto,
  type SessionAskArgsDto,
  type SessionAskArgsV2Dto,
  type SessionEnvelopeDto,
  type ProcessingEnvelopeDto,
  type ProcessingQuestionSpecDto,
  type ProcessingProposalDto,
  type ProcessingInputDto,
} from '@invimport/contracts'
import { deliveredSourceCheck, proposalCitations, validateProposalSources } from './provenance.ts'
import { canonical, canonicalRecord } from '@invimport/contracts/json'
import { decodeProposal, decodeQuestionSpec, fail, unseal } from './model.ts'

interface MessageSeal {
  attemptId: string
  jobId: string
  commandId: string
  manifestDigest: Buffer
  envelopeBytes: Buffer
  envelopeDigest: Buffer
  disposition: string
}

function acceptedProducer(seal: MessageSeal): ProcessingEnvelopeDto {
  const value = unseal(seal.envelopeBytes, seal.envelopeDigest)
  validate('ProcessingEnvelope', value)
  // Runtime validation above establishes this union; the following checks establish its authority.
  const envelope = value as ProcessingEnvelopeDto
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

/** A retained question's sealed message, with the stored spec bytes and their digest. */
export type RetainedQuestionSeal = MessageSeal & { specBytes: Buffer; specDigest: Buffer }

export function retainedQuestionSpec(
  seal: RetainedQuestionSeal,
  subjectId: string,
): ProcessingQuestionSpecDto {
  const envelope = acceptedProducer(seal)
  const spec = decodeQuestionSpec(seal.specBytes, seal.specDigest)
  const completePayloadMatches =
    envelope.kind === 'question' &&
    canonical(envelope.payload) === canonical(spec) &&
    spec.subject_id === subjectId
  if (!completePayloadMatches) {
    fail('retained_question_binding_invalid')
  }

  return spec
}

export function retainedProposalValue(
  seal: MessageSeal & { valueBytes: Buffer; valueDigest: Buffer },
  subjectId: string,
  manifest: ProcessingInputDto,
): ProcessingProposalDto {
  const envelope = acceptedProducer(seal)
  const proposal = decodeProposal(seal.valueBytes, seal.valueDigest)
  const completePayloadMatches =
    envelope.kind === 'proposal' &&
    canonical(envelope.payload) === canonical(proposal) &&
    proposal.subject_id === subjectId
  if (!completePayloadMatches) {
    fail('retained_proposal_binding_invalid')
  }

  validateProposalSources(manifest, proposal)
  return proposal
}

export async function loadRetainedQuestionSpec(
  client: PoolClient,
  questionId: string,
  subjectId: string,
) {
  const questions = await executeDatabaseQuery(
    queryDatabase(client)
      .select({
        ...getTableColumns(processingQuestions),
        commandId: processingAttempts.commandId,
        manifestDigest: processingInputs.manifestDigest,
        envelopeBytes: processingMessages.envelopeBytes,
        envelopeDigest: processingMessages.envelopeDigest,
        disposition: processingMessages.disposition,
      })
      .from(processingQuestions)
      .innerJoin(processingAttempts, eq(processingAttempts.id, processingQuestions.attemptId))
      .innerJoin(processingInputs, eq(processingInputs.id, processingQuestions.inputId))
      .innerJoin(processingMessages, eq(processingMessages.id, processingQuestions.messageId))
      .where(eq(processingQuestions.id, questionId)),
  )
  const question = questions[0] ?? fail('question_not_found', 404)
  return retainedQuestionSpec(question, subjectId)
}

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
