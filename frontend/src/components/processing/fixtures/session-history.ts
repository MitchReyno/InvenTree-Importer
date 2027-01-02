import type {
  BatchActivityDto,
  BriefEntryDto,
  ProcessingJobDto,
  RevisionChangeKindDto,
  RevisionSourceDto,
  SessionBriefDto,
  SessionHistoryAttemptDto,
  SessionHistoryBriefDto,
  SessionHistoryDto,
  SessionHistoryEntryDto,
  SessionAskArgsV2Dto,
} from '@invimport/contracts'
import { imageSizes } from '@invimport/contracts/media'

/** The batch's stream doesn't move while the proof is open. */
const STREAM_CURSOR = { stream_id: '90000000-0000-4000-8000-0000000000aa', sequence: '1' }

/** Session histories for the Processing fixture page, so the drawer and session page show. */

type Ids = { batchId: string; id: (n: number) => string; lot: (n: number) => string }
type Entry = SessionHistoryEntryDto
/**
 * The Images session's newest attempt as the page shows it; failed on the agent VM unless a
 * variant says otherwise, as a host crash does.
 */
type ImagesAttempt = Pick<SessionHistoryAttemptDto, 'state' | 'session_state' | 'failure'> &
  Partial<Pick<SessionHistoryAttemptDto, 'profile_id' | 'runs_on' | 'web'>>
const FAILED_IMAGES: ImagesAttempt = { state: 'failed', session_state: 'failed' }

const at = (minute: number) => `2026-11-06T08:${String(minute).padStart(2, '0')}:00.000Z`

function attempt(ids: Ids, n: number, number: number, extra: Partial<SessionHistoryAttemptDto>) {
  return {
    id: ids.id(n),
    number,
    state: 'running',
    session_state: 'running',
    queued_at: at(number === 1 ? 0 : 10),
    started_because: number === 1 ? 'first' : null,
    profile_id: 'shared-vm-agent/4',
    runs_on: 'agent_vm',
    selection: { provider: 'claude', authentication: 'subscription', model: 'claude-opus-5-5' },
    actual_model: 'claude-opus-5-5',
    web: { public_pages: true, prefer_datasheets: true },
    ...extra,
  } as SessionHistoryAttemptDto
}

/** The failed Images job's three attempts, newest first: two refused setups, then an overload. */
function retriedAttempts(ids: Ids, images: ImagesAttempt): SessionHistoryAttemptDto[] {
  const refused = (n: number) => ({
    id: ids.id(n),
    category: 'configuration' as const,
    summary: 'The native session configuration was not accepted.',
    recovery: 'Check the supported CLI version and configuration.',
    details_available: false,
    failed_at: '2026-11-06T01:10:00.000Z',
    cause: { code: 'agent_admission_unavailable' as const, provider: 'claude' as const },
  })

  return [
    attempt(ids, 24, 3, images),
    attempt(ids, 42, 2, {
      state: 'superseded',
      session_state: 'failed',
      ended: { at: '2026-11-06T07:25:00.000Z', source: 'transition' },
      failure: refused(93),
    }),
    attempt(ids, 41, 1, {
      state: 'superseded',
      session_state: 'failed',
      ended: { at: '2026-11-06T07:15:00.000Z', source: 'transition' },
      failure: refused(94),
    }),
  ]
}

function photoLink(ids: Ids) {
  return {
    kind: 'capture_evidence' as const,
    evidence_id: ids.id(70),
    version_id: ids.id(71),
    page: 1,
    label: 'Bench bag spill',
  }
}

function agentEntry(
  attemptId: string,
  number: number,
  seq: number,
  minute: number,
  summary: string,
  details: Entry['details'],
  links: Entry['links'] = [],
): Entry {
  return {
    id: `outbox:${attemptId}:${seq}`,
    at: at(minute),
    who: 'agent',
    attempt: number,
    summary,
    links,
    details,
  }
}

function photoView(ids: Ids, attemptId: string, number: number, seq: number, minute: number) {
  return agentEntry(
    attemptId,
    number,
    seq,
    minute,
    'Prepared Bench bag spill for the agent',
    {
      kind: 'photo_view',
      view: {
        evidence_id: ids.id(70),
        version_id: ids.id(71),
        page: 1,
        delivered: { width: 576, height: 768, media_type: 'image/png', sha256: 'd'.repeat(64) },
      },
      // A tall photo, which its entry shows whole.
      crop: { attempt_id: attemptId, seq: String(seq), sizes: imageSizes(576, 768) },
    },
    [photoLink(ids)],
  )
}

/** The Research session for the LM358 tube: two attempts, older entries on a second page. */
/** The Research session's step instructions, as Settings › Agents saved them before it was queued. */
const RESEARCH_INSTRUCTIONS =
  'Open the manufacturer’s own datasheet before any distributor page. Record the datasheet revision and date.'

/** The entries of the brief the LM358 Research session's second attempt started from. */
function researchBriefEntries(ids: Ids): BriefEntryDto[] {
  return [
    { kind: 'step_guidance', source: 'human', stage: 'research', text: RESEARCH_INSTRUCTIONS },
    {
      kind: 'note',
      source: 'human',
      note_id: ids.id(66),
      subject_id: ids.lot(3),
      evidence_id: null,
      group_id: null,
      text: 'Tube of 40 from the bench drawer.',
      text_sha256: 'a'.repeat(64),
      actor_id: ids.id(67),
      created_at: at(2),
    },
  ]
}

function researchBriefSections(entries: readonly BriefEntryDto[]): SessionBriefDto['sections'] {
  return [
    { name: 'batch', count: 0 },
    { name: 'human', count: entries.length },
    { name: 'asked', count: 0 },
    { name: 'evidence', count: 0 },
    { name: 'match', count: 0 },
    { name: 'identity', count: 0 },
    { name: 'observations', count: 0 },
    { name: 'vocabulary', count: 0 },
  ]
}

/** The brief a fixture session's attempt started from; only the LM358 Research session has one. */
export function fixtureBrief(ids: Ids) {
  return async (
    _batch: string,
    _job: string,
    attemptId: string,
  ): Promise<SessionHistoryBriefDto> => {
    const entries = researchBriefEntries(ids)
    return {
      attempt_id: attemptId,
      at: at(10),
      brief: {
        schema_version: 'bench-intake-brief/1',
        stage: 'research',
        lot_id: ids.lot(3),
        revision: '7',
        sections: researchBriefSections(entries),
        entries,
      },
    }
  }
}

function researchPages(ids: Ids) {
  const first = ids.id(23)
  const second = ids.id(33)
  const lotLink = { kind: 'lot' as const, lot_id: ids.lot(3), label: 'LM358 op-amp tube' }
  const datasheet = 'https://www.ti.com/lit/ds/symlink/lm358.pdf'
  const listing = 'https://www.mouser.com/ProductDetail/595-LM358P'
  const proposalId = `outbox:${second}:3`
  const datasheetPage = {
    kind: 'web_page' as const,
    url: datasheet,
    title: 'LM358 datasheet (TI)',
  }
  const media = {
    kind: 'media_version' as const,
    evidence_id: ids.id(70),
    version_id: ids.id(71),
    sha256: 'e'.repeat(64),
  }
  const proposal = agentEntry(
    second,
    2,
    3,
    14,
    'Researched LM358P op-amp tube · provisional',
    {
      kind: 'proposal',
      proposal_id: ids.id(60),
      proposal: {
        schema_version: 'research/1',
        subject_id: ids.lot(3),
        summary: 'LM358P dual op-amp, DIP-8, Texas Instruments',
        sources: [media, datasheetPage, { kind: 'web_page', url: listing }],
        relies_on: {
          fields: ['identity'],
          sources: [
            media,
            {
              kind: 'evidence_observation',
              evidence_observation_id: ids.id(46),
              revision: '2',
            },
          ],
        },
        manufacturer: {
          company: {
            choice: 'proposed_new',
            name: 'Texas Instruments',
            reason: 'The tube print carries TI’s logo.',
            confidence: 'high',
            sources: [media, datasheetPage],
          },
          mpn: 'LM358P',
          confidence: 'high',
          sources: [media, datasheetPage],
        },
        description: {
          text: 'Dual op-amp, 3–32 V supply, DIP-8',
          confidence: 'high',
          sources: [datasheetPage],
        },
        parameters: [
          {
            name: 'Supply voltage',
            value: '3–32 V',
            template: null,
            category_mapping: null,
            confidence: 'medium',
            sources: [datasheetPage],
            alternatives: [
              {
                value: '3–30 V',
                confidence: 'low',
                sources: [{ kind: 'web_page', url: listing }],
              },
            ],
            chosen_because: 'The datasheet outranks the listing.',
          },
        ],
      },
      currentness: { state: 'provisional', question_ids: [ids.id(61)] },
      cited_observations: [
        {
          id: ids.id(46),
          revision: '2',
          region: {
            kind: 'pixels',
            x: 820,
            y: 440,
            width: 300,
            height: 200,
            source_width: 4000,
            source_height: 3000,
          },
          readings: { markings: ['LM358P'], confidence: 'high' },
        },
      ],
    },
    [
      lotLink,
      photoLink(ids),
      { kind: 'external_url', url: datasheet, label: 'LM358 datasheet (TI)' },
      { kind: 'external_url', url: listing, label: 'www.mouser.com' },
      { kind: 'question', question_id: ids.id(61), label: 'How many are in the tube?' },
    ],
  )

  const webRead = (index: number, url: string, label: string): Entry => ({
    ...proposal,
    id: `${proposalId}:web:${index}`,
    summary: `Read ${label}`,
    links: [{ kind: 'external_url', url, label }],
    details: { kind: 'web_read', url, proposal_entry_id: proposalId },
  })

  const revision = (
    source: RevisionSourceDto,
    change: RevisionChangeKindDto,
    seq: number,
    reason: string,
  ): Entry => ({
    id: `inbox:${seq + 1}`,
    at: at(7 + seq),
    who: 'app',
    read: true,
    summary: `Revision: ${reason}`,
    links: [],
    details: {
      kind: 'revision',
      fields: ['identity'],
      reason,
      revision_source: source,
      change_kinds: [change],
    },
  })

  const newest: Entry[] = [
    agentEntry(second, 2, 5, 17, 'Checking whether the tube holds 50 or 40', {
      kind: 'status',
      text: 'Checking whether the tube holds 50 or 40',
    }),
    agentEntry(second, 2, 4, 16, 'Replied: The TI print code matches; I’ll check the count next.', {
      kind: 'reply',
      inbox_item_id: ids.id(62),
      text: 'The TI print code matches; I’ll check the count next.',
    }),
    {
      id: 'inbox:4',
      at: at(15),
      who: 'operator',
      read: true,
      summary: 'Is the TI print code the same as the datasheet?',
      links: [],
      details: { kind: 'chat', text: 'Is the TI print code the same as the datasheet?' },
    },
    proposal,
    webRead(2, listing, 'www.mouser.com'),
    webRead(1, datasheet, 'LM358 datasheet (TI)'),
    photoView(ids, second, 2, 2, 12),
    revision(
      { kind: 'match' },
      'match',
      2,
      'Match found no Part for this lot; work out its Part values.',
    ),
    revision(
      { kind: 'operator', actor_id: ids.id(67) },
      'reading',
      1,
      'The tube label reads LM358P, not LM358N',
    ),
  ]
  const older: Entry[] = [
    agentEntry(first, 1, 3, 6, 'Reading the tube label', {
      kind: 'status',
      text: 'Reading the tube label',
    }),
    photoView(ids, first, 1, 2, 4),
    photoView(ids, first, 1, 1, 3),
    {
      id: 'inbox:1',
      at: at(1),
      who: 'operator',
      read: true,
      summary: 'Instruction: Prefer manufacturer datasheets over distributor pages.',
      links: [],
      details: {
        kind: 'instruction',
        instruction_id: ids.id(63),
        text: 'Prefer manufacturer datasheets over distributor pages.',
        group_id: null,
        saved_at: at(0),
        relayed: false,
      },
    },
  ]
  const session = {
    job_id: ids.id(3),
    batch_id: ids.batchId,
    stage: 'research' as const,
    subject_id: ids.lot(3),
    current_attempt_id: second,
    // Newest first, as the read lists them.
    attempts: [
      attempt(ids, 33, 2, {}),
      attempt(ids, 23, 1, {
        state: 'failed',
        session_state: 'failed',
        ended: { at: at(8), source: 'transition' },
        failure: {
          id: ids.id(64),
          category: 'provider_network',
          summary: 'The provider connection or protocol failed.',
          recovery: 'Check provider availability, then start a fresh session.',
          details_available: false,
          failed_at: '2026-11-06T01:10:00.000Z',
        },
      }),
    ],
    inbox_acked_seq: '4',
    // A running session isn't replaced (`startFreshEligibility`).
    start_fresh: { allowed: false, reason: 'session_not_replaceable' },
  }
  return {
    newest: {
      session,
      entries: newest,
      before: 'older-page',
      stream_cursor: STREAM_CURSOR,
      // The second attempt started from a brief, which its divider is followed by.
      briefs: [
        {
          attempt_id: second,
          at: at(10),
          stage: 'research',
          sections: researchBriefSections(researchBriefEntries(ids)),
        },
      ],
    } as SessionHistoryDto,
    older: { session, entries: older, stream_cursor: STREAM_CURSOR } as SessionHistoryDto,
  }
}

/**
 * Any other session. The ATmega Examine session (job 2) recorded three observations in one
 * photo, grouped in the drawer; the others have only their status line.
 */
function otherHistory(ids: Ids, jobId: string, images: ImagesAttempt): SessionHistoryDto {
  const attemptId = ids.id(20 + Number(jobId.slice(-2)))

  const observation = (seq: number, reading: string, corrected = false): Entry =>
    agentEntry(
      attemptId,
      1,
      seq,
      seq,
      'Recorded an observation in Bench bag spill',
      {
        kind: 'observation',
        current: {
          id: ids.id(40 + seq),
          evidence_id: ids.id(70),
          evidence_version_id: ids.id(71),
          page: 1,
          region: {
            kind: 'pixels',
            x: 100 * seq,
            y: 80,
            width: 300,
            height: 200,
            source_width: 4000,
            source_height: 3000,
          },
          readings: {
            markings: [reading],
            text: reading,
            source_kind: 'label',
            ...(corrected ? {} : { confidence: 'high' }),
          },
          visible_count: 3,
          status: 'active',
          lot_id: ids.lot(2),
          authorship: { origin: 'agent', operator_edited: corrected },
        },
      },
      [photoLink(ids), { kind: 'map', observation_id: ids.id(40 + seq) }],
    )

  return {
    session: {
      job_id: jobId,
      batch_id: ids.batchId,
      stage: 'examine',
      subject_id: ids.lot(2),
      current_attempt_id: attemptId,
      attempts:
        jobId === ids.id(4)
          ? retriedAttempts(ids, images)
          : [
              attempt(ids, 20 + Number(jobId.slice(-2)), 1, {
                state: 'waiting_for_user',
                session_state: 'waiting_input',
              }),
            ],
      inbox_acked_seq: '0',
      start_fresh:
        jobId === ids.id(4)
          ? { allowed: true }
          : { allowed: false, reason: 'session_not_replaceable' },
    },
    entries: [
      agentEntry(attemptId, 1, 4, 5, 'Asked about the last letter', {
        kind: 'status',
        text: 'Asked about the last letter',
      }),
      ...(jobId === ids.id(2)
        ? [observation(3, 'ATMEGA328P', true), observation(2, '2341'), observation(1, 'AU')]
        : []),
    ],
    stream_cursor: STREAM_CURSOR,
  }
}

/**
 * When the lead asked: storing the question and its history row is one transaction, so both reads
 * give one time (`ask` in `intake-server/src/agents/tools/handlers.service.ts`).
 */
export const PACKET_ASKED_AT = at(15)

/** What the lead asks about two packets, as both Processing and its history give it. */
export const packetQuestion = {
  fields: ['identity', 'quantity'],
  title: 'About the 10 kΩ packets',
  reason: 'Same MPN on both labels, but the date codes differ (2341 and 2407).',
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
} satisfies Pick<SessionAskArgsV2Dto, 'title' | 'reason' | 'fields' | 'steps'>

/**
 * The Examine lead session as the drawer shows it: actions with a message and its reply between
 * them, and the operator's answer once one is given.
 */
function examineHistory(ids: Ids, answer: Entry | undefined): SessionHistoryDto {
  const attemptId = ids.id(25)

  const step = (seq: number, minute: number, text: string) =>
    agentEntry(attemptId, 1, seq, minute, text, { kind: 'status', text })

  const entries: Entry[] = [
    step(6, 16, 'Checking whether packet A’s two photos show one bag'),
    ...(answer ? [answer] : []),
    agentEntry(attemptId, 1, 7, 15, 'Asked: About the 10 kΩ packets', {
      kind: 'question',
      question_id: ids.id(45),
      state: answer ? 'answered' : 'open',
      question: {
        schema_version: 'bench-intake-question/2',
        subject_id: ids.lot(1),
        ...packetQuestion,
      },
    } as Entry['details'], [
      { kind: 'question', question_id: ids.id(45), label: 'About the 10 kΩ packets' },
      { kind: 'lot', lot_id: ids.lot(1), label: '10 kΩ resistor 0603 — packet A' },
        // A live lot links to the map too (`lotLinks` in `history-entries.service.ts`).
        { kind: 'map', lot_id: ids.lot(1) },
    ]),
    step(5, 14, 'Formed 10 kΩ resistor 0603, packet B'),
    agentEntry(attemptId, 1, 4, 13, 'Replied: Thanks, I’ll keep them apart.', {
      kind: 'reply',
      inbox_item_id: ids.id(62),
      text: 'Thanks, I’ll keep them apart.',
    }),
    {
      id: 'inbox:1',
      at: at(13),
      who: 'operator',
      read: true,
      summary: 'The two resistor packets are separate purchases.',
      links: [],
      details: { kind: 'chat', text: 'The two resistor packets are separate purchases.' },
    },
    photoView(ids, attemptId, 1, 3, 12),
    step(2, 11, 'Recorded 10 observations in Bench bag spill'),
    step(1, 10, 'Formed 10 kΩ resistor 0603, packet A'),
  ]

  return {
    session: {
      job_id: ids.id(5),
      batch_id: ids.batchId,
      stage: 'examine',
      subject_id: null,
      current_attempt_id: attemptId,
      attempts: [attempt(ids, 25, 1, {})],
      inbox_acked_seq: '1',
      start_fresh: { allowed: false, reason: 'session_not_replaceable' },
    },
    entries,
    stream_cursor: STREAM_CURSOR,
  } as SessionHistoryDto
}

/**
 * The fixture's history read: the Research job pages, the Examine lead with any answer given,
 * every other job one page.
 */
export function fixtureHistory(
  ids: Ids,
  examineAnswer: () => Entry | undefined = () => undefined,
  images: ImagesAttempt = FAILED_IMAGES,
) {
  return async (_batch: string, jobId: string, before?: string) => {
    if (jobId === ids.id(5)) {
      return examineHistory(ids, examineAnswer())
    }
    if (jobId !== ids.id(3)) {
      return otherHistory(ids, jobId, images)
    }
    const pages = researchPages(ids)
    return before ? pages.older : pages.newest
  }
}

/** The recorded actions the batch activity read sends; status lines become notes instead. */
const ACTIONS = new Set(['observation', 'lot', 'regroup', 'proposal', 'question', 'answer'])

/**
 * Processing's recent activity across every session job of the fixture, built the way the server
 * builds it: each job's recorded actions from its history, newest first and at most six, with the
 * job's stage, subject and latest status line from the job itself.
 */
export function fixtureActivity(
  read: ReturnType<typeof fixtureHistory>,
  sessionJobs: () => Promise<readonly ProcessingJobDto[]>,
) {
  return async (batchId: string): Promise<BatchActivityDto> => {
    const jobs = await sessionJobs()
    const histories = await Promise.all(jobs.map((job) => read(batchId, job.id)))
    const entries = histories.flatMap((history, index) => {
      const job = jobs[index]
      return history.entries
        .filter((entry) => ACTIONS.has(entry.details.kind))
        .map((entry) => ({
          job_id: job.id,
          stage: job.stage,
          subject_id: job.subject_id,
          entry,
          agent_note: job.latest_status ?? null,
        }))
    })
    entries.sort((a, b) => b.entry.at.localeCompare(a.entry.at))
    return { entries: entries.slice(0, 6), stream_cursor: STREAM_CURSOR }
  }
}
