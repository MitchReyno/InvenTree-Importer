import type {
  AgentSettingsDto,
  BatchAttentionDto,
  SessionFailureDto,
  AgentSessionDto,
  CaptureSnapshotDto,
  ProcessingAnswerDto,
  ProcessingQuestionDto,
  ProcessingSnapshotDto,
  SessionHistoryEntryDto,
  SessionStateDto,
} from '@invimport/contracts'
import { continuationAdvice } from '@invimport/contracts'
import { useState } from 'react'
import { createAnswerOutcomes, sentAnswerValues } from '#/processing/answer-outcomes'
import { GlobalStyle } from '#/components/GlobalStyle'
import { Masthead } from '#/components/masthead/Masthead'
import { ServerStateProvider } from '#/components/query/ServerStateProvider'
import { AgentSessions } from '#/components/agents/AgentSessions'
import { fixtureActivity, fixtureBrief, fixtureHistory } from './session-history'
import { dateCodeFigures, packetLabelFigures, wornSuffixFigures } from './question-figures'
import { sessionList, sessionRow, withDisplay } from '#/test/agent-sessions'
import { heyyySessions } from '#/components/agents/fixtures/heyyy'
import { modelCatalog } from '#/test/model-catalog'
import {
  AGENT_LOT,
  continuationFor,
  EMPTY_CAPTURE,
  OPERATOR_LOT,
} from '@invimport/contracts/testing'
import { ProcessingWorkspace } from '#/components/processing/ProcessingWorkspace'
import { Main, PageContent } from '#/components/AppLayout'
import { useInstructionDelivery } from '#/processing/instruction-delivery'
import { useHashRoute } from '#/navigation/useHashRoute'
import { lotFromQuery, parseBatchRoute } from '#/navigation/batch-route'
import { ApiClientsProvider } from '#/context'
import { RefreshSignal } from '#/components/operations/RefreshSignal'

/** Owned browser fixture: synthetic clients only, no API, provider or InvenTree traffic. */
const scope = {
  origin: location.origin,
  actorId: '30000000-0000-4000-8000-000000000003',
  targetId: 'b0000000-0000-4000-8000-00000000000b',
  targetContextId: '40000000-0000-4000-8000-000000000004',
}
const batchId = '10000000-0000-4000-8000-000000000001'
/** `?read-delay-ms=5000` holds each Processing read, to show a slow refresh. */
const READ_DELAY_MS = Number(new URLSearchParams(location.search).get('read-delay-ms') ?? '0')

/** `?groups`: one Research session serving all three lots, and an Images lot waiting for a session. */
const groups = new URLSearchParams(location.search).has('groups')

const lot = (n: number) => `50000000-0000-4000-8000-00000000000${n}`

const id = (n: number) => `60000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`

/** `?examined`: packet A's two label readings, and Examine's identity and facts for the lot. */
const examined = new URLSearchParams(location.search).has('examined')
const labelReading = id(90)
const countReading = id(91)
const labelPage = { evidence_id: id(93), version_id: id(92) }

const examinedObservations = [
  { id: labelReading, words: ['YAGEO', 'RC0603FR-0710KL'], confidence: 'high', lines: [1, 2] },
  { id: countReading, words: ['QTY 100'], confidence: 'medium', lines: [3, 3] },
].map((reading) => ({
  id: reading.id,
  revision: '1',
  supersedes_observation_id: null,
  agent_session_id: null,
  evidence_version_id: labelPage.version_id,
  page: 1,
  region: { kind: 'lines', from_line: reading.lines[0], to_line: reading.lines[1] },
  readings: { markings: reading.words, source_kind: 'label', confidence: reading.confidence },
  visible_count: null,
  status: 'active',
  origin: 'agent',
  operator_edited: false,
  lot_id: lot(1),
  suggested_lot_ids: [],
}))

// As the server takes them (`examineRefusals` checks it): facts rely on quantity alone, an identity
// on identity, and both on their lot's observation set.
const examinedReliance = (field: 'identity' | 'quantity') => ({
  fields: [field],
  sources: [
    { kind: 'observation_set', lot_id: lot(1), version: '1' },
    { kind: 'evidence_observation', evidence_observation_id: labelReading, revision: '1' },
    { kind: 'evidence_observation', evidence_observation_id: countReading, revision: '1' },
  ],
})

const cites = (...observations: string[]) =>
  observations.map((observation) => ({
    kind: 'evidence_observation',
    evidence_observation_id: observation,
  }))

/** Examine's records for packet A: a sure identity, a count its sources disagree on, and gaps. */
const examinedProposals = [
  {
    id: id(94),
    message_id: id(96),
    currentness: { state: 'current' },
    value: {
      schema_version: 'examine-facts/1',
      subject_id: lot(1),
      summary: 'About 100 on cut tape; no date code.',
      relies_on: examinedReliance('quantity'),
      sources: [{ kind: 'media_version', ...labelPage, sha256: 'c'.repeat(64) }],
      quantity: {
        value: '100',
        basis: 'Printed on the packet label.',
        confidence: 'medium',
        sources: cites(countReading),
        alternatives: [{ value: '50', confidence: 'low', sources: cites(labelReading) }],
      },
      packaging: { value: { kind: 'Cut tape', seal: 'sealed' }, confidence: 'low' },
      date_code: { determined: false, why: 'The label has no date code.' },
    },
  },
  {
    id: id(95),
    message_id: id(96),
    currentness: { state: 'current' },
    value: {
      schema_version: 'examine-identity/2',
      subject_id: lot(1),
      summary: 'Yageo RC0603FR-0710KL from the packet label.',
      relies_on: examinedReliance('identity'),
      sources: [{ kind: 'media_version', ...labelPage, sha256: 'c'.repeat(64) }],
      markings: [{ observation_id: labelReading, text: ['YAGEO', 'RC0603FR-0710KL'] }],
      candidates: [
        {
          mpn: 'RC0603FR-0710KL',
          confidence: 'high',
          reason: 'The full part number is printed on the label.',
          sources: cites(labelReading, countReading),
        },
      ],
      maker: { name: 'Yageo', method: 'text', confidence: 'high', sources: cites(labelReading) },
    },
  },
]

const names = ['10 kΩ resistor 0603 — packet A', 'ATmega328P microcontroller', 'LM358 op-amp tube']

const batch = {
  ...EMPTY_CAPTURE,
  id: batchId,
  source_id: '20000000-0000-4000-8000-000000000002',
  actor_id: scope.actorId,
  target_context_id: scope.targetContextId,
  title: 'Mouser 3381-22 + bench bag',
  revision: '7',
  archived: false,
  updated_at: '2026-11-06T09:00:00Z',
  defaults: { location: { mode: 'unset' } },
  parts: [],
  lots: names.map((label, index) => ({
    id: lot(index + 1),
    label,
    ...(examined && index === 0
      ? {
          ...AGENT_LOT,
          evidence_observation_ids: [labelReading, countReading],
          observation_set_version: '1',
        }
      : OPERATOR_LOT),
    revision: '1',
    contribution_key: id(80 + index),
    part_subject_id: null,
    quantity: { mode: 'unknown' },
    location: { mode: 'inherit' },
  })),
  notes: [],
  observations: [],
  ...(examined ? { evidence_observations: examinedObservations } : {}),
  cursor: { stream_id: '70000000-0000-4000-8000-000000000007', sequence: '0' },
} as unknown as CaptureSnapshotDto

/** The states the server lets a current attempt be cancelled from. */
const CANCELLABLE = new Set([
  'queued',
  'running',
  'waiting_for_user',
  'waiting_for_login',
  'waiting_for_capacity',
  'interrupted',
])

function job(n: number, stage: string, state: string, subject: string | null, extra = {}) {
  return {
    id: id(n),
    subject_id: subject,
    stage,
    revision: '1',
    state,
    attempt_id: id(n + 20),
    input_sha256: 'a'.repeat(64),
    attempt_number: '1',
    qualification: 'fixture_only',
    can_cancel: CANCELLABLE.has(state),
    proposals: [],
    questions: [],
    ...extra,
  }
}

/** A one-step question answered in words. */
const question = (n: number, subject: string, prompt: string, assumption: string) => ({
  id: id(n + 40),
  job_id: id(n),
  attempt_id: id(n + 20),
  input_sha256: 'a'.repeat(64),
  revision: '1',
  state: 'open',
  subject_id: subject,
  schema_version: 'bench-intake-question/2',
  fields: ['markings'],
  reason: 'The marking is worn.',
  steps: [{ id: 'answer', prompt, assumption, answer: { kind: 'text' } }],
})

/** Questions answered in this fixture; an answer is accepted and the next read shows it. */
const answered = new Set<string>()

/** How long the fixture's lead session takes to read an answer from its inbox. */
const READ_AFTER_MS = 8000

/** Each answer given here, with when the lead session read it. */
const given = new Map<string, { input: ProcessingAnswerDto; at: string; readAt?: string }>()

const askedState = (questionId: string) => (answered.has(questionId) ? 'answered' : 'open')

/** The read's answer summary for a question answered in this fixture. */
function answerSummary(question: ProcessingQuestionDto) {
  const answer = given.get(question.id)
  if (!answer) {
    return {}
  }
  return {
    revision: '2',
    answer: {
      answer_id: id(95),
      answered_at: answer.at,
      values: sentAnswerValues(question, answer.input),
      effects: [{ kind: 'note', subject_id: question.subject_id }],
      delivery: answer.readAt
        ? { state: 'read', read_at: answer.readAt }
        : { state: 'waiting', read_at: null },
    },
    session_history: true,
  }
}

/** The answer as the lead session's history lists it, once given. */
function examineAnswerEntry(): SessionHistoryEntryDto | undefined {
  const question = steppedQuestion() as unknown as ProcessingQuestionDto
  const answer = given.get(question.id)
  if (!answer) {
    return undefined
  }
  const steps = answer.input.steps
  const summary = sentAnswerValues(question, answer.input)
  return {
    id: 'inbox:2',
    at: answer.at,
    who: 'operator',
    read: answer.readAt !== undefined,
    summary: `You answered: ${summary.map((value) => value.text).join(' · ')}`,
    links: [{ kind: 'question', question_id: question.id, label: 'About the 10 kΩ packets' }],
    details: {
      kind: 'answer',
      answer: {
        question_id: question.id,
        answer_id: id(95),
        steps: steps.map((step, index) => ({
          step_id: step.step_id,
          value:
            step.value.kind === 'choice' && 'option_id' in step.value
              ? { ...step.value, label: summary[index]?.text ?? step.value.option_id }
              : step.value,
        })),
      },
      effects: [{ kind: 'note', subject_id: lot(1) }],
    },
  } as SessionHistoryEntryDto
}

/** The lead session's three related steps about two resistor packets. */
const steppedQuestion = () => ({
  id: id(45),
  job_id: id(5),
  attempt_id: id(25),
  input_sha256: 'a'.repeat(64),
  revision: '1',
  state: askedState(id(45)),
  subject_id: lot(1),
  session_history: true,
  schema_version: 'bench-intake-question/2',
  fields: ['identity', 'quantity'],
  title: 'About the 10 kΩ packets',
  reason: 'Same MPN on both labels, but the date codes differ (2341 and 2407).',
  asked_at: '2026-11-06T09:02:00.000Z',
  figures: packetLabelFigures,
  steps: [
    {
      id: 'same_part',
      prompt: 'Are packets A and B the same Part?',
      assumption: 'Treating them as the same Part.',
      answer: {
        kind: 'choice',
        options: [
          { id: 'same', label: 'Yes, same Part', detail: 'RES-0144, two lots' },
          { id: 'different', label: 'No, different Parts' },
        ],
        other: true,
      },
    },
    {
      id: 'left',
      prompt: 'How many are left in packet B?',
      assumption: 'An estimated 380, from the “~380 left” label.',
      answer: {
        kind: 'number',
        suggestions: [
          { value: '380', detail: '“~380 left”, as written on packet B' },
          { value: '400', detail: 'The 500 ordered, less the 100 used' },
        ],
      },
    },
    {
      id: 'place',
      prompt: 'Where should packet B go?',
      assumption: 'Drawer R3, with packet A.',
      answer: {
        kind: 'choice',
        options: [
          { id: 'r3', label: 'Drawer R3', detail: 'with packet A' },
          { id: 'r4', label: 'Drawer R4' },
        ],
        other: true,
      },
    },
  ],
})

/** Research's one-step choice between two variants. */
const choiceQuestion = () => ({
  id: id(46),
  job_id: id(6),
  attempt_id: id(26),
  input_sha256: 'a'.repeat(64),
  revision: '1',
  state: askedState(id(46)),
  subject_id: lot(2),
  schema_version: 'bench-intake-question/2',
  fields: ['identity'],
  reason: 'The top marking is worn; “P” and “PB” both fit what is legible.',
  asked_at: '2026-11-06T09:03:00.000Z',
  figures: wornSuffixFigures,
  steps: [
    {
      id: 'variant',
      prompt: 'Which ATmega328P variant is this?',
      assumption: 'Working on ATmega328P-AU.',
      answer: {
        kind: 'choice',
        options: [
          { id: 'p', label: 'ATmega328P-AU', detail: 'matches slip line 3' },
          { id: 'pb', label: 'ATmega328PB-AU' },
        ],
        other: true,
      },
    },
  ],
})

/** Research's question about the LM358 tube, with one picture. */
const dateCodeQuestion = () => ({
  id: id(47),
  job_id: id(3),
  attempt_id: id(23),
  input_sha256: 'a'.repeat(64),
  revision: '1',
  state: askedState(id(47)),
  subject_id: lot(3),
  schema_version: 'bench-intake-question/2',
  fields: ['identity'],
  reason: 'The tube’s date code is half rubbed off.',
  asked_at: '2026-11-06T09:04:00.000Z',
  figures: dateCodeFigures,
  steps: [
    {
      id: 'date_code',
      prompt: 'Is the date code 2348 or 2346?',
      assumption: 'Working on 2348.',
      answer: {
        kind: 'choice',
        options: [
          { id: '2348', label: '2348' },
          { id: '2346', label: '2346' },
        ],
        other: true,
      },
    },
  ],
})

const snapshot = () =>
  ({
    batch_id: batchId,
    capture_revision: batch.revision,
    runner_status: 'native_unverified',
    archived: false,
    cursor: batch.cursor,
    jobs: [
      // TODO(#1053): two lot-level Examine jobs beside the lead, which the server never queues.
      job(1, 'examine', 'ready', lot(1)),
      job(2, 'examine', 'waiting_for_user', lot(2), {
        questions: [
          question(2, lot(2), 'Is the last letter of the marking a P?', 'Assuming ATmega328P'),
        ],
        session_state: 'waiting_input',
        chat_eligible: true,
        latest_status: {
          text: 'Waiting for the marking answer',
          at: '2026-11-06T09:04:00.000Z',
        },
      }),
      job(3, 'research', 'running', lot(3), {
        session_state: 'running',
        chat_eligible: true,
        latest_status: {
          text: 'Checking the LM358 datasheet',
          at: '2026-11-06T09:06:00.000Z',
        },
        questions: [dateCodeQuestion()],
      }),
      job(4, 'images', imagesState, lot(1), {
        session_state: imagesState,
        chat_eligible: true,
        attempt_number: '3',
        start_fresh: { allowed: true },
        ...(imagesCrash ? { questions: [unreadAnswer()] } : {}),
      }),
      job(5, 'examine', 'running', null, {
        ...(examined ? { proposals: examinedProposals } : {}),
        session_state: 'running',
        chat_eligible: true,
        latest_status: {
          text: 'Checking whether packet A’s two photos show one bag',
          at: '2026-11-06T09:05:00.000Z',
        },
        questions: [steppedQuestion()].map((question) => ({
          ...question,
          ...answerSummary(question as unknown as ProcessingQuestionDto),
        })),
      }),
      job(6, 'research', 'running', lot(2), {
        ...(groups ? { attempt_id: id(23) } : {}),
        session_state: 'running',
        chat_eligible: true,
        latest_status: {
          text: 'Comparing the ATmega328P and PB datasheets',
          at: '2026-11-06T09:05:30.000Z',
        },
        questions: [choiceQuestion()],
      }),
      ...(groups
        ? [
            job(7, 'research', 'running', lot(1), {
              attempt_id: id(23),
              session_state: 'running',
              chat_eligible: true,
            }),
            { ...job(8, 'images', 'unclaimed', lot(2)), attempt_id: undefined },
          ]
        : []),
    ],
  }) as unknown as ProcessingSnapshotDto

const selection = {
  provider: 'claude',
  authentication: 'subscription',
  model: 'claude-opus-5-5',
} as const

const savedSettings: AgentSettingsDto = {
  revision: '2',
  providers: {
    claude: { enabled: true, authentication: 'subscription', default_model: selection.model },
    codex: { enabled: false, authentication: 'subscription', default_model: 'gpt-6.1-sol' },
  },
  default_provider: 'claude',
  stage_selections: {},
  stage_instructions: {},
  session_concurrency: 3,
  lots_per_session: { research: 5, images: 8 },
  new_batch_instructions: '',
  part_description_style: '',
  auto_tags_default: false,
  low_confidence: 'provisional',
  important_fields: ['quantity'],
  web: { public_pages: true, prefer_datasheets: true },
}

/** `?models=gone`: Images saved with a model Claude's current list no longer offers. */
const modelGone = new URLSearchParams(location.search).get('models') === 'gone'
const stepSettings: AgentSettingsDto = modelGone
  ? {
      ...savedSettings,
      stage_selections: { images: { provider: 'claude', model: 'claude-opus-4-6' } },
    }
  : savedSettings

function session(n: number, stage: string, subject: string | null, extra: object) {
  return sessionRow({
    attempt_id: id(n + 20),
    batch_id: batchId,
    job_id: id(n),
    subject_id: subject,
    stage: stage as AgentSessionDto['stage'],
    state: 'running',
    selection,
    settings_revision: '2',
    queued_at: '2026-11-06T08:00:00.000Z',
    started_at: '2026-11-06T08:01:00.000Z',
    state_since: '2026-11-06T08:01:00.000Z',
    progress: 'responding',
    occupies_lane: true,
    session_state: 'running',
    ...extra,
  })
}

/**
 * `?images=interrupted`: the Images session's host CLI stopped, so it settled `interrupted`
 * (`session-runner.ts` settles an unwrapped `agent_process_failed` so);
 * `?images=vm-crash`: the same crash on a VM, which settles `failed`. Every read gives the
 * advice for the session's continuation now (`shownFailure`); the stored diagnostic keeps the
 * writer's own text.
 */
const imagesVariant = new URLSearchParams(location.search).get('images')
const imagesCrash =
  imagesVariant === 'interrupted'
    ? {
        state: 'interrupted' as const,
        // A host profile: `runsOn` and `sealedWeb` in `agents/tools/history.service.ts` give these.
        host: { profile_id: 'native-agent/3', runs_on: 'host' as const, web: null },
      }
    : imagesVariant === 'vm-crash'
      ? {
          state: 'failed' as const,
          host: undefined,
        }
      : null
const imagesState = imagesCrash?.state ?? 'failed'

/** Under a crash variant, the Images session's answered question it hadn't read when it stopped. */
function unreadAnswer() {
  const prompt = 'Is the bag label the part’s own?'
  return {
    ...question(4, lot(1), prompt, 'Treating the label as the part’s own.'),
    state: 'answered',
    revision: '2',
    answer: {
      answer_id: id(97),
      answered_at: '2026-11-07T01:40:00.000Z',
      values: [{ step_id: 'answer', prompt, text: 'Yes, it came off the reel', truncated: false }],
      effects: [],
      delivery: { state: 'waiting', read_at: null },
    },
    session_history: true,
  }
}

const providerFailure: SessionFailureDto = {
  id: id(90),
  category: 'validation',
  summary: 'The provider refused the request as invalid.',
  details_available: true,
  attempt_id: id(24),
  lineage_id: id(4),
  turn: '2',
  timestamp: '2026-11-07T01:42:00.000Z',
  correlation_id: id(91),
  code: 'agent_turn_failed',
  stage: 'turn',
  provider: 'claude',
  model: 'claude-opus-5-5',
  cli_version: '2.1.319',
  provider_session_id: null,
  causes: [],
  recovery:
    "Start a fresh session, as the same conversation is likely to be refused again. If that is refused too, check the step's model and settings.",
  truncated: false,
  // The provider's own reason, as an oversized image would be refused.
  provider_error: { kind: 'invalid_request', result: 'error_during_execution', http_status: 400 },
}

const failure: SessionFailureDto = imagesCrash
  ? {
      ...providerFailure,
      category: 'interrupted',
      summary: 'The provider CLI stopped before the turn finished.',
      code: imagesCrash.state === 'interrupted' ? 'agent_process_failed' : 'agent_turn_failed',
      causes:
        imagesCrash.state === 'interrupted'
          ? []
          : [{ code: 'agent_process_failed', summary: 'The Claude process stopped unexpectedly.' }],
      // As `sessionFailure` stores a CLI crash; reads replace it with the advice for now.
      recovery:
        'If the session can be resumed, resume it. Otherwise, run the step again. If the CLI stops the same way, review what the session was doing.',
      provider_error: undefined,
    }
  : providerFailure

/**
 * The failure as the server's reads give it now: an interruption's advice is its session's
 * continuation's (`recoveryFor` in `agents/failures/failure-model.ts`), so it follows the fixture's pause.
 */
function shownFailure(): SessionFailureDto {
  if (failure.category !== 'interrupted') {
    return failure
  }
  const continuation = continuationOf(imagesState, imagesState)
  return { ...failure, recovery: continuationAdvice(continuation) ?? failure.recovery }
}

/** A failure as the list and history reads summarise it (`SessionFailureSummary`). */
function failureSummary(failure: SessionFailureDto) {
  const { id, category, summary, recovery, details_available, timestamp } = failure
  return { id, category, summary, recovery, details_available, failed_at: timestamp }
}

const stepCounts = { questions: 0, failed: 0, jobs: 0, ready: 0, running: 0 }

/** What the batch header counts: the three agent questions, the failed Images job and two Review decisions. */
const attention = {
  batch_id: batchId,
  revision: batch.revision,
  processing: {
    questions: 3,
    failed: 1,
    running: 2,
    steps: {
      examine: { ...stepCounts, questions: 1, jobs: 2, ready: 1, running: 1 },
      research: { ...stepCounts, questions: 2, jobs: 2, running: 2 },
      images: { ...stepCounts, failed: 1, jobs: 1 },
    },
  },
  review: { to_check: 3, changed_after_review: 0, needs_answer: 2, to_decide: 2, records: 4 },
  changes: { ready: 0, failed: 0, uncertain: 0, to_queue: 0, runs: 0 },
  items: [
    {
      key: 'question:stepped',
      group: 'question',
      tab: 'processing',
      title: 'About the 10 kΩ packets',
      detail: null,
      question: { steps: [{ kind: 'choice', options: 2, assumption: 'Assuming the same Part' }] },
      route: `${batchId}/processing/examine/${id(45)}`,
    },
    {
      key: 'question:choice',
      group: 'question',
      tab: 'processing',
      title: 'Which ATmega328P variant is this?',
      detail: null,
      question: { steps: [{ kind: 'choice', options: 2, assumption: 'Assuming the P variant' }] },
      route: `${batchId}/processing/research/${id(46)}`,
    },
    {
      key: 'question:date-code',
      group: 'question',
      tab: 'processing',
      title: 'Is the date code 2348 or 2346?',
      detail: null,
      question: { steps: [{ kind: 'choice', options: 2, assumption: 'Working on 2348.' }] },
      route: `${batchId}/processing/research/${id(47)}`,
    },
    {
      key: 'failed:images',
      group: 'failed_job',
      tab: 'processing',
      title: 'Images failed for 10 kΩ resistor 0603 — packet A',
      detail: null,
      route: `${batchId}/processing/images`,
    },
    {
      key: 'decision:location',
      group: 'decision',
      tab: 'review',
      title: 'Choose a location for the LM358 tube',
      detail: 'Two drawers match',
      route: `${batchId}/review/records`,
    },
    {
      key: 'decision:part',
      group: 'decision',
      tab: 'review',
      title: 'Reuse RES-0144 for packet A?',
      detail: null,
      route: `${batchId}/review/records`,
    },
  ],
  items_truncated: false,
} as unknown as BatchAttentionDto

/** Paused batches; Pause all and Resume change it, and the next list read shows it. */
const paused = new Set<string>()

/** Every lot of a running session continues as it does, held or not (`decideContinuation`). */
const RUNNING = { continuation: { action: 'running' as const, needs: [] } }

/** The Research group's lots as the Agents read lists them: the op-amp waits on Match. */
const groupLots = [
  { job_id: id(3), lot_id: lot(3), state: 'running', membership: 'active', held: true, ...RUNNING },
  {
    job_id: id(7),
    lot_id: lot(1),
    state: 'running',
    membership: 'active',
    held: false,
    ...RUNNING,
  },
  {
    job_id: id(6),
    lot_id: lot(2),
    state: 'running',
    membership: 'active',
    held: false,
    ...RUNNING,
  },
] as const satisfies AgentSessionDto['lots']

const fixtureSessions = () => {
  const rows = [
    session(4, 'images', lot(1), {
      state: imagesState,
      session_state: imagesState,
      // The history read's host profile, which the list reads from the same attempt.
      ...(imagesCrash?.host
        ? { runs_on: imagesCrash.host.runs_on, web: imagesCrash.host.web }
        : {}),
      occupies_lane: false,
      progress: 'settled',
      finished_at: failure.timestamp,
      state_since: failure.timestamp,
      failure: {
        ...failureSummary(shownFailure()),
        cause: imagesCrash
          ? { code: 'agent_process_failed', provider: 'claude' }
          : {
              code: 'agent_turn_failed',
              provider: 'claude',
              provider_error: failure.provider_error,
            },
      },
      attempt_number: 3,
      start_fresh: { allowed: true },
      earlier_attempt_count: 2,
      earlier_attempts: [2, 1].map((number) => ({
        attempt_id: id(40 + number),
        job_id: id(4),
        number,
        occupies_slot: false,
        state: 'superseded' as const,
        session_state: 'failed' as const,
        queued_at: '2026-11-06T07:00:00.000Z',
        ended_at: `2026-11-06T07:${number}5:00.000Z`,
        failure: {
          ...failureSummary(failure),
          // Under a crash variant, the refused setups the history lists for these attempts
          // (`session-history.ts`), not the newest attempt's crash.
          ...(imagesCrash
            ? {
                category: 'configuration' as const,
                summary: 'The native session configuration was not accepted.',
                recovery: 'Check the supported CLI version and configuration.',
              }
            : {}),
          id: id(92 + number),
          cause: {
            code: 'agent_admission_unavailable' as const,
            provider: 'claude' as const,
          },
        },
      })),
    }),
    session(3, 'research', lot(3), {
      ...(groups ? { lots: groupLots } : {}),
      latest_status: {
        text: 'Comparing two supplier listings',
        at: '2026-11-06T08:05:00.000Z',
      },
    }),
    session(2, 'examine', lot(2), {
      state: 'waiting_for_user',
      occupies_lane: false,
      session_state: 'waiting_input',
      latest_status: { text: 'Asked about the last letter', at: '2026-11-06T08:04:00.000Z' },
    }),
  ]
    .map((item) => (paused.has(item.batch_id) ? { ...item, paused: true as const } : item))
    .map((item) => ({
      ...item,
      continuation: continuationOf(item.state, item.session_state),
      ...(item.lots
        ? {
            lots: item.lots.map((lot) => ({
              ...lot,
              continuation: continuationOf(lot.state, item.session_state),
            })),
          }
        : {}),
    }))
  const list = sessionList({
    paused_batch_ids: [...paused],
    sessions: rows,
    counts: { needs_attention: 2, working: 1, waiting: 1, queued: 0, done_today: 0, all: 3 },
    totals: { slots_in_use: 1, queued: 0, waiting: 1 },
    batches: [
      {
        batch_id: batchId,
        archived: false,
        sessions: 3,
        matching: 3,
        first_started_at: '2026-11-06T08:01:00.000Z',
      },
    ],
  })
  return withDisplay(list, {
    titles: { [batchId]: batch.title },
    labels: Object.fromEntries(batch.lots.map((item) => [item.id, item.label])),
    live: batch.lots.map((item) => item.id),
  })
}

const pauseClient = {
  pause: async (batchId: string, pause: boolean) => {
    if (pause) {
      paused.add(batchId)
    } else {
      paused.delete(batchId)
    }
    return { batch_id: batchId, paused: pause }
  },
  pauseAll: async (pause: boolean) => {
    if (pause) {
      paused.add(batch.id)
    } else {
      paused.clear()
    }
    return { paused: pause, batch_ids: [batch.id] }
  },
}

/**
 * How a session continues as the server's reads give it (`decideContinuation`), with this
 * fixture's pause: no fixture lot is held while its session takes messages, so none goes through
 * a peer, and every job's own attempt is its current one.
 */
function continuationOf(
  attemptState: ProcessingSnapshotDto['jobs'][number]['state'],
  sessionState: SessionStateDto | null | undefined,
  current = true,
) {
  return continuationFor({
    session_state: sessionState ?? null,
    attempt_state: attemptState,
    current,
    paused: paused.has(batch.id),
  })
}

/** Each history attempt's continuation, and its group lots', as the history read gives them. */
function withContinuations(read: ReturnType<typeof fixtureHistory>) {
  return async (batch: string, jobId: string, before?: string) => {
    const page = await read(batch, jobId, before)
    const attempts = page.session.attempts.map((attempt) => {
      const current = attempt.id === page.session.current_attempt_id
      return {
        ...attempt,
        continuation: continuationOf(attempt.state, attempt.session_state, current),
        ...(attempt.lots
          ? {
              lots: attempt.lots.map((lot) => ({
                ...lot,
                continuation: continuationOf(lot.state, attempt.session_state, current),
              })),
            }
          : {}),
      }
    })
    return { ...page, session: { ...page.session, attempts } }
  }
}

/** Under `?groups`, the Research session's attempts list the group's lots, as the history read does. */
function withGroupLots(read: ReturnType<typeof fixtureHistory>) {
  if (!groups) {
    return read
  }
  return async (batch: string, jobId: string, before?: string) => {
    const page = await read(batch, jobId, before)
    return jobId === id(3)
      ? {
          ...page,
          session: {
            ...page.session,
            attempts: page.session.attempts.map((attempt) => ({
              ...attempt,
              lots: [...groupLots],
            })),
          },
        }
      : page
  }
}

/** The history read the proof serves, with the variant's crash and the group's lots. */
export function proofHistory() {
  return withContinuations(
    withGroupLots(
      fixtureHistory({ batchId, id, lot }, examineAnswerEntry, {
        state: imagesState,
        session_state: imagesState,
        ...(imagesCrash
          ? {
              failure: {
                id: failure.id,
                category: failure.category,
                summary: failure.summary,
                recovery: shownFailure().recovery,
                details_available: true,
                failed_at: '2026-11-06T01:10:00.000Z',
                cause: { code: 'agent_process_failed', provider: 'claude' },
              },
              ...(imagesCrash.host ?? {}),
            }
          : {}),
      }),
    ),
  )
}

/** The Processing read the proof serves, as the server gives it under the current pause. */
/** The batch the proof reads, as Capture serves it. */
export function proofBatch(): CaptureSnapshotDto {
  return batch
}

export function proofSnapshot(): ProcessingSnapshotDto {
  const read = snapshot()
  return {
    ...read,
    jobs: read.jobs.map((job) =>
      job.session_state
        ? { ...job, continuation: continuationOf(job.state, job.session_state) }
        : job,
    ),
    ...(paused.has(batch.id) ? { paused: true } : {}),
  }
}

/** The Agents list read the proof serves. */
export const proofSessions = () => fixtureSessions()

/** The proof's Pause and Pause all, as its controls call them. */
export const proofPause = pauseClient

/** The failure details read, as `failure` serves it. */
export const proofFailure = () => shownFailure()

export function ProcessingProof() {
  const view = useHashRoute('overview')
  // The app's own Processing links, such as a lot table pill, open their step here too.
  const linked = parseBatchRoute(view)
  const processingLink =
    linked.kind === 'route' && linked.batchId === batchId && linked.route.tab === 'processing'
      ? {
          step: linked.route.step,
          lot: lotFromQuery(linked.query),
          session: new URLSearchParams(linked.query).get('session'),
          sessionPage: 'sessionJobId' in linked.route ? linked.route.sessionJobId : undefined,
          questionId: 'questionId' in linked.route ? linked.route.questionId : undefined,
        }
      : null
  const page = processingLink?.step ?? view
  const [answerOutcomes] = useState(createAnswerOutcomes)
  const delivery = useInstructionDelivery(batch.id, async () => ({ sessions: 2, woken: 1 }))
  const history = proofHistory()
  const client = {
    read: async () => {
      await new Promise((settle) => setTimeout(settle, READ_DELAY_MS))
      return proofSnapshot()
    },
    failure: async () => shownFailure(),
    start: async () => {
      throw new Error('fixture commands are disabled')
    },
    cancel: async () => {
      throw new Error('fixture commands are disabled')
    },
    // Answers are accepted in memory, so the stepped form can be shown end to end.
    answer: async (_batch: string, questionId: string, input: ProcessingAnswerDto) => {
      answered.add(questionId)
      const answer = { input, at: new Date().toISOString() }
      given.set(questionId, answer)
      // The lead reads its inbox a little later; the next poll shows the tick.
      setTimeout(() => {
        given.set(questionId, { ...answer, readAt: new Date().toISOString() })
      }, READ_AFTER_MS)
      return {
        answer_id: id(95),
        question_id: questionId,
        attempt_id: id(25),
        capture_revision: batch.revision,
        command_id: id(96),
      }
    },
    history,
    brief: fixtureBrief({ batchId, id, lot }),
    batchActivity: fixtureActivity(history, async () =>
      snapshot().jobs.filter((job) => job.session_state),
    ),
    chat: async () => {
      throw new Error('fixture commands are disabled')
    },
    // The crash variants show Start fresh offered; the command itself stays disabled.
    ...(imagesCrash
      ? {
          replaceSession: async () => {
            throw new Error('fixture commands are disabled')
          },
        }
      : {}),
  }

  return (
    <ServerStateProvider scope={scope}>
      <GlobalStyle />
      <Masthead breadcrumb={[{ label: 'Batches', href: '#' }]} />
      <RefreshSignal>
        <PageContent $width="content">
          <Main>
            {page.startsWith('agents-heyyy') ? (
              <AgentSessions
                client={{ sessions: heyyySessions, settings: async () => savedSettings }}
              />
            ) : page.startsWith('agents') ? (
              <AgentSessions
                key={view}
                client={{
                  sessions: async () => fixtureSessions(),
                  failure: async () => shownFailure(),
                  settings: async () => savedSettings,
                  ...pauseClient,
                }}
              />
            ) : (
              <ApiClientsProvider
                value={{
                  agents: {
                    sessions: async () => fixtureSessions(),
                    settings: async () => stepSettings,
                    pause: pauseClient.pause,
                    modelCatalog: async () => modelCatalog(),
                  },
                }}
              >
                <ProcessingWorkspace
                  key={view}
                  batch={batch}
                  client={client as never}
                  view={page as never}
                  focusLotId={processingLink?.lot}
                  sessionPageJobId={processingLink?.sessionPage}
                  questionId={processingLink?.questionId}
                  sessionId={processingLink?.session ?? null}
                  answerOutcomes={answerOutcomes}
                  attention={attention}
                  navigate={() => {}}
                  onDirtyChange={() => {}}
                  onSaved={async () => {}}
                  instructions={{
                    text: 'Keep the two resistor packets apart.',
                    instruct: async () => void delivery.deliver?.(),
                    delivery: delivery.delivery,
                    deliver: delivery.deliver,
                  }}
                />
              </ApiClientsProvider>
            )}
          </Main>
        </PageContent>
      </RefreshSignal>
    </ServerStateProvider>
  )
}
