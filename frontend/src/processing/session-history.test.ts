import type { SessionHistoryEntryDto } from '@invimport/contracts'
import { describe, expect, it } from 'vitest'
import {
  railMarks,
  citedSources,
  conversation,
  dayStarts,
  type ConversationItem,
  drawerItems,
  earlierAttemptsOf,
  groupEntries,
  mergeNewestPage,
  shownUnder,
  viewedPhotos,
} from './session-history'
import { readRange } from './history-range'
import {
  agent,
  attemptHeader,
  at,
  chat,
  H,
  briefRef,
  history,
  input,
  observation,
  photoView,
  proposal,
  question,
  reply,
  status,
} from '#/test/session-history'

const summaries = (items: { summary: string }[]) => items.map((item) => item.summary)

const ids = (items: { id: string }[]) => items.map((item) => item.id)

describe('refreshing the newest page', () => {
  const older = [status(3, 3, 'three'), status(2, 2, 'two'), status(1, 1, 'one')]

  it('keeps loaded older entries, replacing those the new page holds, without duplicates', () => {
    const loaded = mergeNewestPage(undefined, history(older))
    const changed = status(3, 3, 'three, now resolved again')
    const refreshed = mergeNewestPage(
      loaded,
      history([status(4, 4, 'four'), changed], { before: 'c3' }),
    )

    expect(ids(refreshed.entries)).toEqual(ids([status(4, 4, ''), ...older]))
    expect(refreshed.entries[1].summary).toBe('three, now resolved again')
    // Older pages were loaded to the start, so nothing remains to load.
    expect(refreshed.before).toBeUndefined()
  })

  it('takes the newest page’s stream cursor', () => {
    const cursor = (sequence: string) => ({ stream_id: H.batch, sequence })

    const loaded = mergeNewestPage(undefined, history(older, { stream_cursor: cursor('7') }))
    const refreshed = mergeNewestPage(
      loaded,
      history([status(4, 4, 'four'), older[0]], { before: 'c3', stream_cursor: cursor('9') }),
    )
    expect(refreshed.stream_cursor).toEqual(cursor('9'))
  })

  it('keeps the entry one new entry pushed off the newest page', () => {
    const first = mergeNewestPage(undefined, history(older.slice(0, 2), { before: 'c2' }))
    const refreshed = mergeNewestPage(
      first,
      history([status(4, 4, 'four'), older[0]], { before: 'c3' }),
    )

    expect(ids(refreshed.entries)).toEqual(ids([status(4, 4, ''), older[0], older[1]]))
    expect(refreshed.before).toBe('c2')
  })

  it('drops older entries when more than a page arrived, and Load older continues from it', () => {
    const first = mergeNewestPage(undefined, history(older, {}))
    const burst = [status(6, 6, 'six'), status(5, 5, 'five')]
    const refreshed = mergeNewestPage(first, history(burst, { before: 'c5' }))

    expect(ids(refreshed.entries)).toEqual(ids(burst))
    expect(refreshed.before).toBe('c5')
  })

  it('keeps older entries when a late commit lands at the page boundary', () => {
    const loaded = mergeNewestPage(
      undefined,
      history([
        status(10, 10, 'ten'),
        status(6, 6, 'six'),
        status(4, 4, 'four'),
        status(3, 3, 'three'),
      ]),
    )
    const refreshed = mergeNewestPage(
      loaded,
      history([status(10, 10, 'ten'), status(6, 6, 'six'), status(5, 5, 'five')], { before: 'c5' }),
    )

    expect(refreshed.entries.map((entry) => entry.summary)).toEqual([
      'ten',
      'six',
      'five',
      'four',
      'three',
    ])
    expect(refreshed.before).toBeUndefined()
  })

  it('takes the newest metadata on every read', () => {
    const first = mergeNewestPage(undefined, history(older))
    const failed = attemptHeader({ state: 'failed', session_state: 'failed' })
    const refreshed = mergeNewestPage(first, history(older, { attempts: [failed] }))

    expect(refreshed.session.attempts[0].state).toBe('failed')
  })

  it('measures the newest page by its stored rows, not the web reads derived from them', () => {
    const cited = proposal(4, 4)
    const first = mergeNewestPage(undefined, history([...cited, older[0]], { before: 'c3' }))
    const refreshed = mergeNewestPage(
      first,
      history([status(5, 5, 'five'), ...cited], { before: 'c4' }),
    )

    expect(ids(refreshed.entries)).toEqual(ids([status(5, 5, ''), ...cited, older[0]]))
  })
})

describe('the drawer', () => {
  it('groups observations, naming the photo when they share one', () => {
    const inOnePhoto = [
      observation(3, 3, { id: H.part, text: 'LED' }),
      observation(2, 2, { id: H.failure, text: '16.000' }),
      observation(1, 1),
    ]
    const inAnother = observation(4, 4, {
      id: H.proposal,
      evidence: H.evidence2,
      version: H.version2,
    })

    expect(summaries(drawerItems(inOnePhoto))).toEqual([
      'Recorded 3 observations in Bench bag spill',
    ])
    expect(summaries(drawerItems([inAnother, ...inOnePhoto]))).toEqual([
      'Recorded 4 observations in 2 photos',
    ])
  })

  it('folds a run of photo views and web reads into one line, and keeps chat in its place', () => {
    const entries = [
      ...proposal(6, 6, {
        pages: ['https://a.example/1', 'https://b.example/2', 'https://c.example/3'],
      }),
      photoView(5, 5),
      photoView(4, 4, { evidence: H.evidence2, version: H.version2 }),
      chat(1, 3, 'Check the PB datasheet'),
      ...proposal(2, 2, { pages: [] }),
    ]
    const items = drawerItems(entries)

    expect(items.map((item) => item.summary)).toEqual([
      'Researched ATmega328P-AU',
      'Check the PB datasheet',
      'Read 3 web pages · viewed 2 photos',
      'Researched ATmega328P-AU',
    ])
    expect(items[2].kind).toBe('elided')
  })

  it('says one photo or one page in the singular', () => {
    const items = drawerItems([photoView(2, 2), ...proposal(1, 1).slice(1)])

    expect(items.map((item) => item.summary)).toEqual(['Read 1 web page · viewed 1 photo'])
  })
})

describe('grouping what an agent did', () => {
  const uuid = (n: number) => `30000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

  /** One photo's view, observation and proposal, as an agent working photo by photo sends them. */
  function photoOf(n: number) {
    const photo = { evidence: uuid(100 + n), version: uuid(200 + n) }
    const [published] = proposal(3 * n + 3, n, { pages: [] })
    if (published.details.kind !== 'proposal') {
      throw new Error('expected a proposal')
    }
    const forLot = {
      ...published,
      details: {
        ...published.details,
        proposal: { ...published.details.proposal, subject_id: uuid(300 + n) },
      },
    } as typeof published
    return [
      photoView(3 * n + 1, n, photo),
      observation(3 * n + 2, n, { id: uuid(400 + n), ...photo }),
      forLot,
    ]
  }

  const photos = (count: number) => Array.from({ length: count }, (_, n) => photoOf(n)).flat()

  it('gives a 12-photo batch one row for each thing done, though the actions alternate', () => {
    expect(summaries(groupEntries(photos(12)))).toEqual([
      'Prepared 12 photos for the agent',
      'Recorded 12 observations in 12 photos',
      'Researched 12 lots',
    ])
  })

  it('keeps questions and status lines apart without ending a group, and a message ends it', () => {
    const [view, seen, published] = photoOf(0)
    const entries = [
      view,
      status(50, 1, 'Reading the labels'),
      seen,
      question(51, 2),
      ...photoOf(1),
      published,
      chat(1, 3, 'Check the date code'),
      ...photoOf(2),
    ]

    expect(summaries(groupEntries(entries))).toEqual([
      'Reading the labels',
      'Asked: Which ATmega328P variant is this?',
      'Prepared 2 photos for the agent',
      'Recorded 2 observations in 2 photos',
      'Researched 2 lots',
      'Check the date code',
      ...summaries(photoOf(2)),
    ])
  })

  it.each([
    [['formed', 'formed'], 'Formed 2 lots'],
    [['extended', 'extended'], 'Extended 2 lots'],
    [['unchanged', 'unchanged'], 'Proposed no change to 2 lots'],
    [['formed', 'unchanged'], 'Worked on 2 lots'],
    [[null, null], 'Proposed 2 lots'],
  ] as const)('says what became of a group’s lots: %j', (outcomes, expected) => {
    const entries = outcomes.map((outcome, n) =>
      agent(n + 1, n, {
        kind: 'lot',
        lot: {
          id: uuid(500 + n),
          label: `Packet ${n}`,
          retired: false,
          operator_edited: false,
          observations: [],
          selected_quantity: { mode: 'inherit' },
          estimate: null,
          part_subject_id: null,
        },
        current: true,
        outcome,
        separation_reason: null,
        not_retained: ['separation_reason'],
      }),
    )

    expect(summaries(groupEntries(entries))).toEqual([expected])
  })

  it.each([
    [
      [[{ mpn: 'BC547B', confidence: 'high' }], [{ type: 'Diode', confidence: 'high' }]],
      'Identified 2 lots',
    ],
    [[[{ mpn: 'BC547B', confidence: 'high' }], []], 'Examined 2 lots'],
    [
      [[{ mpn: 'BC547B', confidence: 'high' }], [{ mpn: 'BC557', confidence: 'medium' }]],
      'Examined 2 lots',
    ],
  ])('says it identified lots only when each got a name: %j', (given, expected) => {
    const entries = given.map((candidates, n) => {
      const identity = { schema_version: 'examine-identity/2', subject_id: uuid(600 + n) }
      // The grouping reads only these fields of an identity.
      const details = {
        kind: 'proposal',
        proposal: { ...identity, candidates },
        currentness: { state: 'current' },
      } as unknown as Parameters<typeof agent>[2]
      return agent(n + 1, n, details)
    })

    expect(summaries(groupEntries(entries))).toEqual([expected])
  })

  it('says how many lots in a group wait on a question', () => {
    const waiting = photoOf(1)[2]
    if (waiting.details.kind !== 'proposal') {
      throw new Error('expected a proposal')
    }
    const provisional = {
      ...waiting,
      details: {
        ...waiting.details,
        currentness: { state: 'provisional', question_ids: [H.question] },
      },
    } as typeof waiting

    expect(summaries(groupEntries([photoOf(0)[2], provisional, photoOf(2)[2]]))).toEqual([
      'Researched 3 lots · 1 provisional',
    ])
  })

  it('shows one lot’s newest proposal with how many it replaced', () => {
    const entries = [...proposal(1, 1, { pages: [] }), ...proposal(2, 2, { pages: [] })]

    expect(summaries(groupEntries(entries))).toEqual([
      'Researched ATmega328P-AU · 1 earlier version',
    ])
  })

  it('keeps every entry once, in order, and never across a message, whatever the order', () => {
    for (let seed = 1; seed <= 200; seed += 1) {
      let state = seed

      const next = (below: number) => {
        state = (state * 48271) % 2147483647
        return state % below
      }

      const entries = Array.from({ length: 30 }, (_, n) => {
        const seq = n + 1
        const photo = { evidence: uuid(100 + next(4)), version: uuid(200 + next(4)) }
        const made = [
          () => photoView(seq, n, photo),
          () => observation(seq, n, { id: uuid(400 + n), ...photo }),
          () => proposal(seq, n, { pages: [] })[0],
          () => status(seq, n, `Status ${n}`),
          () => question(seq, n),
          () => chat(seq, n, `Message ${n}`),
        ]
        return made[next(made.length)]()
      })
      const rows = groupEntries(entries).map((row) =>
        (row.kind === 'group' ? row.entries : [row.entry]).map((entry) => entries.indexOf(entry)),
      )
      const where = `seed ${seed}: ${entries.map((entry) => entry.details.kind).join(' ')}`

      const ascending = (values: number[]) => [...values].sort((a, b) => a - b)

      expect(ascending(rows.flat()), where).toEqual(entries.map((_, index) => index))
      expect(
        rows.every((row) => row.join() === ascending(row).join()),
        where,
      ).toBe(true)
      const latest = rows.map((row) => row[row.length - 1])
      expect(latest, where).toEqual(ascending(latest))
      const messages = entries.flatMap((entry, n) => (entry.details.kind === 'chat' ? [n] : []))
      for (const row of rows) {
        const crossed = messages.filter((n) => row[0] < n && n < row[row.length - 1])
        expect(crossed, where).toEqual([])
      }
    }
  })
})

describe('the session page', () => {
  const first = attemptHeader({
    state: 'failed',
    session_state: 'failed',
    ended: { at: at(9), source: 'transition' },
  })
  const second = attemptHeader({
    id: H.attempt2,
    number: 2,
    queued_at: at(10),
    started_because: null,
  })

  it('reads as one conversation in time order with a divider for each attempt', () => {
    const entries = [
      status(1, 11, 'Checking again', { attempt: 2, id: `outbox:${H.attempt2}:1` }),
      input(
        3,
        8,
        {
          kind: 'revision',
          fields: ['identity'],
          reason: 'Top marking reads ATMEGA328PB',
          revision_source: { kind: 'app' },
          change_kinds: ['field'],
        },
        { who: 'app' },
      ),
      reply(3, 7, 'Will do.'),
      chat(2, 6, 'Can you check the marking?'),
      question(2, 4),
      ...proposal(1, 3).slice(1),
    ]
    const held = mergeNewestPage(undefined, history(entries, { attempts: [first, second] }))
    const items = conversation(held)

    expect(
      items.map((item) =>
        item.kind === 'attempt' ? `Attempt ${item.attempt.number}` : item.summary,
      ),
    ).toEqual([
      'Attempt 1',
      'Read ww1.microchip.com',
      'Asked: Which ATmega328P variant is this?',
      'Can you check the marking?',
      'Replied: Will do.',
      'Input revision 3',
      'Attempt 2',
      'Checking again',
    ])
  })

  it('filters to messages, your inputs, photos or web', () => {
    const entries = [
      photoView(4, 5),
      reply(3, 4, 'Sure.'),
      chat(2, 3, 'Hi'),
      input(1, 2, {
        kind: 'instruction',
        instruction_id: H.instruction,
        text: 'Prefer datasheets',
        group_id: null,
        saved_at: at(0),
        relayed: false,
      }),
      ...proposal(2, 1).slice(1),
    ]
    const held = mergeNewestPage(undefined, history(entries))

    const summaries = (filter: Parameters<typeof shownUnder>[1]) =>
      conversation(held)
        .filter((item) => shownUnder(item, filter))
        .flatMap((item) => (item.kind === 'attempt' ? [] : [item.summary]))

    expect(summaries('messages')).toEqual(['Hi', 'Replied: Sure.'])
    expect(summaries('inputs')).toEqual(['Input instruction 1', 'Hi'])
    expect(summaries('photos')).toEqual(['Prepared part of MCU close-up for the agent'])
    expect(summaries('web')).toEqual(['Read ww1.microchip.com'])
  })

  it('shows a divider only where its attempt starts within the loaded entries', () => {
    const held = mergeNewestPage(
      undefined,
      history([status(1, 11, 'Later', { attempt: 2, id: `outbox:${H.attempt2}:1` })], {
        attempts: [first, second],
        before: 'c1',
      }),
    )

    expect(conversation(held).map((item) => item.kind)).toEqual(['attempt', 'entry'])
  })

  it('never groups an attempt’s actions above its own divider', () => {
    const before = photoView(1, 9)
    const after = photoView(1, 11, {}, { attempt: 2, id: `outbox:${H.attempt2}:1` })
    const held = mergeNewestPage(undefined, history([after, before], { attempts: [first, second] }))

    expect(conversation(held).map((item) => item.kind)).toEqual([
      'attempt',
      'entry',
      'attempt',
      'entry',
    ])
  })

  it('lists the photos it viewed and the sources it cited, once each', () => {
    const entries = [photoView(3, 3), photoView(2, 2), ...proposal(1, 1)]

    expect(viewedPhotos(entries)).toEqual([
      expect.objectContaining({ label: 'MCU close-up', views: 2 }),
    ])
    expect(citedSources(entries).map((source) => source.label)).toEqual([
      'MCU close-up',
      'ww1.microchip.com',
    ])
  })

  it('marks the rail: dots on actions, solid between them, dashed across bubbles, now last', () => {
    const items = drawerItems([
      status(3, 4, 'Later'),
      chat(1, 3, 'Hello'),
      status(2, 2, 'B'),
      status(1, 1, 'A'),
    ])
    expect(railMarks(items, true)).toEqual([
      { action: true, line: 'solid', now: false },
      { action: true, line: 'dashed', now: false },
      { action: false, line: 'dashed', now: false },
      { action: true, line: null, now: true },
    ])
    expect(railMarks(items, false).some((mark) => mark.now)).toBe(false)
  })
})

describe('the brief a session started from', () => {
  const first = attemptHeader({ state: 'failed', session_state: 'failed' })
  const second = attemptHeader({ id: H.attempt2, number: 2, queued_at: at(10) })

  const label = (item: ReturnType<typeof conversation>[number]) => {
    if (item.kind === 'attempt') {
      return `Attempt ${item.attempt.number}`
    }
    return item.kind === 'brief' ? `Brief ${item.ref.attempt_id}` : item.summary
  }

  it('is the first item after its attempt’s divider, before rows at the same time', () => {
    const entries = [
      status(1, 10, 'Reading the brief', { attempt: 2, id: `outbox:${H.attempt2}:1` }),
      chat(1, 10, 'Look again'),
      status(1, 2, 'Started'),
    ]
    const page = history(entries, {
      attempts: [first, second],
      briefs: [briefRef(H.attempt2, 10), briefRef(H.attempt, 1)],
    })

    expect(conversation(mergeNewestPage(undefined, page)).map(label)).toEqual([
      'Attempt 1',
      `Brief ${H.attempt}`,
      'Started',
      'Attempt 2',
      `Brief ${H.attempt2}`,
      'Look again',
      'Reading the brief',
    ])
  })

  it('shows only under All, and has no place on the action rail', () => {
    const held = mergeNewestPage(
      undefined,
      history([status(1, 2, 'Started')], { briefs: [briefRef()] }),
    )
    const [brief] = conversation(held)

    expect(brief.kind).toBe('brief')
    expect(shownUnder(brief, 'all')).toBe(true)
    for (const filter of ['messages', 'inputs', 'photos', 'web'] as const) {
      expect(shownUnder(brief, filter)).toBe(false)
    }
    expect(railMarks(conversation(held), false)[0].action).toBe(false)
  })

  it('stays held across a refresh', async () => {
    // As the server pages: attempt 2's brief (queued at 10) lies inside the newest page's span,
    // which ends at a row at 9; attempt 1's (queued at 1) is on the older page.
    const newest = history(
      [
        status(3, 12, 'Later', { attempt: 2, id: `outbox:${H.attempt2}:3` }),
        status(2, 9, 'Earlier'),
      ],
      { attempts: [first, second], briefs: [briefRef(H.attempt2, 10)], before: 'c1' },
    )
    const older = history([status(1, 2, 'Started')], {
      attempts: [first, second],
      briefs: [briefRef(H.attempt, 1)],
    })
    const loaded = await readRange(async (before) => (before ? older : newest), 1, {
      through: undefined,
      further: true,
    })
    expect(loaded.briefs?.map((item) => item.attempt_id)).toEqual([H.attempt2, H.attempt])
    expect(conversation(loaded).map((item) => item.kind)).toEqual([
      'attempt',
      'brief',
      'entry',
      'entry',
      'attempt',
      'brief',
      'entry',
    ])

    // New rows push attempt 2's brief off the newest page; a refresh sharing rows keeps both.
    const pushed = history(
      [
        status(5, 14, 'Newest', { attempt: 2, id: `outbox:${H.attempt2}:5` }),
        status(4, 13, 'Newer', { attempt: 2, id: `outbox:${H.attempt2}:4` }),
        status(3, 12, 'Later', { attempt: 2, id: `outbox:${H.attempt2}:3` }),
      ],
      { attempts: [first, second], before: 'c2' },
    )
    const refreshed = mergeNewestPage(loaded, pushed)
    expect(refreshed.briefs?.map((item) => item.attempt_id)).toEqual([H.attempt2, H.attempt])
    // One sharing none drops the held entries and the briefs that came with them.
    const unrelated = mergeNewestPage(
      loaded,
      history([status(9, 20, 'Elsewhere', { attempt: 2, id: `outbox:${H.attempt2}:9` })], {
        attempts: [first, second],
        before: 'c9',
      }),
    )
    expect(unrelated.briefs).toBeUndefined()
    // A refresh covering the whole history carries every brief itself.
    const whole = mergeNewestPage(
      loaded,
      history([status(9, 20, 'All of it')], { attempts: [first, second] }),
    )
    expect(whole.briefs).toBeUndefined()
  })
})

describe('earlierAttemptsOf', () => {
  const attempts = [1, 2, 3].map((number) =>
    attemptHeader({
      id: `f0000000-0000-4000-8000-00000000000${number}`,
      number,
      queued_at: at(number * 10),
      state: number === 3 ? 'running' : 'failed',
    }),
  )

  const read = (shown: string) => ({
    ...history([], { attempts }).session,
    current_attempt_id: shown,
  })

  it('lists only the attempts before the one shown, newest first', () => {
    // A session kept after its lot moved on: the attempt after it isn't earlier.
    expect(earlierAttemptsOf(read(attempts[1].id)).map((attempt) => attempt.number)).toEqual([1])
    expect(earlierAttemptsOf(read(attempts[2].id)).map((attempt) => attempt.number)).toEqual([2, 1])
    // A step card counts from its own attempt, whatever the read calls current.
    expect(
      earlierAttemptsOf(read(attempts[2].id), attempts[1].id).map((attempt) => attempt.number),
    ).toEqual([1])
  })
})

describe('the dividers and days of a conversation', () => {
  const kinds = (attempts: Parameters<typeof attemptHeader>[0][]) =>
    conversation(
      mergeNewestPage(
        undefined,
        history([status(1, 2, 'Started')], { attempts: attempts.map((a) => attemptHeader(a)) }),
      ),
    ).map(({ kind }) => kind)

  it('gives a lone attempt no divider unless it failed', () => {
    expect(kinds([{}])).toEqual(['entry'])
    expect(kinds([{ state: 'failed', session_state: 'failed' }])).toEqual(['attempt', 'entry'])
    // A page of one retry says which attempt it is, and why it started.
    expect(kinds([{ number: 2, started_because: 'after_failure' }])[0]).toBe('attempt')
  })

  it('marks the first row of each local day', () => {
    const onDay = (seq: number, day: number, hour: number): SessionHistoryEntryDto => ({
      ...status(seq, seq, `Step ${seq}`),
      at: new Date(2026, 10, day, hour).toISOString(),
    })

    const rows = [onDay(1, 6, 9), onDay(2, 6, 23), onDay(3, 7, 0), onDay(4, 9, 12)].map(
      (entry): ConversationItem => ({
        kind: 'entry',
        id: entry.id,
        summary: entry.summary,
        entry,
      }),
    )

    expect([...dayStarts(rows).keys()]).toEqual([0, 2, 3])
  })
})
