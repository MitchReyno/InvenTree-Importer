import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { LIVE_TOPICS } from '@invimport/contracts'
import { inStreamOrder } from '#/db/authority.ts'
import { EVENT_KIND_TOPICS, isEventKind } from '#/live/topics.ts'
import { describe } from 'node:test'

describe('event-kinds', () => {
  const SOURCE = join(import.meta.dirname, '..')

  async function sourceFiles(directory: string): Promise<string[]> {
    const entries = await readdir(directory, { withFileTypes: true, recursive: true })
    return entries
      .filter(
        (entry) => entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts'),
      )
      .map((entry) => join(entry.parentPath, entry.name))
  }

  /** The kind argument of each `appendEvent(client, stream, kind, payload)` call in `text`. */
  function appendedKinds(text: string) {
    const kinds: string[] = []
    for (const call of text.matchAll(/appendEvent\(/g)) {
      let depth = 0
      let argument = ''
      const parts: string[] = []
      for (const character of text.slice(call.index + call[0].length)) {
        if (depth === 0 && (character === ',' || character === ')')) {
          parts.push(argument.trim())
          argument = ''
          if (character === ')' || parts.length === 3) {
            break
          }
          continue
        }
        if ('([{'.includes(character)) {
          depth++
        }
        if (')]}'.includes(character)) {
          depth--
        }
        argument += character
      }
      kinds.push(parts[2])
    }
    return kinds
  }

  test('every event a server write appends has a kind with topics, and none is cast into one', async () => {
    const checked: string[] = []
    for (const file of await sourceFiles(SOURCE)) {
      if (file.endsWith(join('db', 'authority.ts'))) {
        continue
      }
      for (const kind of appendedKinds(await readFile(file, 'utf8'))) {
        const where = `${relative(SOURCE, file)}: ${kind}`
        // A cast would defeat the type that keeps an unmapped kind out of the journal.
        assert.doesNotMatch(kind, /\bas\b|<\w+>/, where)
        const literal = /^'([a-z_]+)'$/.exec(kind)
        if (literal) {
          assert.ok(isEventKind(literal[1]), `unmapped kind at ${where}`)
        }
        checked.push(where)
      }
    }
    assert.ok(checked.length > 40, `found only ${checked.length} appends`)
  })

  /**
   * The tables that writers publishing a `sessions`-topic kind change. A `sessions` hint refetches
   * the session and Processing reads only, so the families it skips must not read these.
   */
  const SESSIONS_WRITER_TABLES = [
    'agent_session',
    'agent_session_outbox',
    'agent_session_inbox',
    'agent_session_inbox_release',
    'agent_session_inbox_withdrawal',
    'agent_session_cursor',
    'agent_session_ack',
    'agent_session_failure',
    'agent_slot',
  ]

  const SESSIONS_WRITER_SYMBOLS = [
    'agentSessions',
    'agentSessionOutbox',
    'agentSessionInbox',
    'agentSessionCursors',
    'agentSessionAcks',
    'agentSlots',
  ]

  /**
   * Reads of families a `sessions` hint does not refetch. This scans each family's own files; a read
   * reached through another family is checked at runtime instead (Records' Processing read, in
   * `src/agents/agent-hints.integration.test.ts`, which holds the session tables locked).
   */
  const SKIPPED_FAMILIES = ['capture', 'media', 'records', 'review', 'operator-review']

  /**
   * Reads allowed to name a session table: a session history's photo-view image, served by its
   * immutable outbox sequence; no reconciled read caches it.
   */
  const ALLOWED = new Set([join('media', 'previews.repository.ts')])

  test('no read a `sessions` hint skips depends on a table that a `sessions` writer changes', async () => {
    const tablePattern = new RegExp(`\\b(${SESSIONS_WRITER_TABLES.join('|')})\\b(?!_id)`)
    const symbolPattern = new RegExp(`\\b(${SESSIONS_WRITER_SYMBOLS.join('|')})\\b`)
    const overlaps: string[] = []
    for (const family of SKIPPED_FAMILIES) {
      const files = await sourceFiles(join(SOURCE, family))
      // A scan that finds nothing would pass without checking the family.
      assert.ok(files.length > 0, `no source files in ${family}`)
      for (const file of files) {
        const path = relative(SOURCE, file)
        if (ALLOWED.has(path)) {
          continue
        }
        const text = await readFile(file, 'utf8')
        const match = tablePattern.exec(text) ?? symbolPattern.exec(text)
        if (match) {
          overlaps.push(`${path}: ${match[0]}`)
        }
      }
    }
    assert.deepEqual(overlaps, [])
  })

  test('`sessions` and `status` are the only kind groups the audit narrows, and every topic has a kind', () => {
    const topics = new Set(Object.values(EVENT_KIND_TOPICS).flat())
    assert.deepEqual([...topics].sort(), [...LIVE_TOPICS].sort())
    // Only status lines are `status`: they change no command input.
    assert.deepEqual(
      Object.entries(EVENT_KIND_TOPICS)
        .filter(([, kindTopics]) => (kindTopics as readonly string[]).includes('status'))
        .map(([kind]) => kind),
      ['session_status'],
    )
    for (const [kind, kindTopics] of Object.entries(EVENT_KIND_TOPICS)) {
      assert.equal(kindTopics.length, 1, kind)
    }
  })

  test('multi-stream publication takes stream heads in stream-ID order', () => {
    const publications = [
      {
        batchId: '00000000-0000-4000-8000-000000000001',
        streamId: 'f0000000-0000-4000-8000-000000000000',
      },
      {
        batchId: '00000000-0000-4000-8000-000000000002',
        streamId: '0f000000-0000-4000-8000-000000000000',
      },
      {
        batchId: '00000000-0000-4000-8000-000000000003',
        streamId: 'a0000000-0000-4000-8000-000000000000',
      },
    ]
    assert.deepEqual(
      inStreamOrder(publications).map((publication) => publication.batchId.at(-1)),
      ['2', '3', '1'],
    )
    // The input order is left as it was.
    assert.equal(publications[0].batchId.at(-1), '1')
  })
})
