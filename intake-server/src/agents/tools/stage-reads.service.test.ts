import { createHash } from 'node:crypto'
import type { PoolClient } from 'pg'
import type {
  CaptureObservationDto,
  ProcessingInputV7Dto,
  SessionReadVocabularyArgsDto,
} from '@invimport/contracts'
import { validate } from '@invimport/contracts'
import { canonicalRecord } from '@invimport/contracts/json'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, beforeEach, describe, test, vi } from 'vitest'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { ToolRefusal } from './refusal.ts'
import { readGuide, readVocabulary, VOCABULARY_PAGE_SIZE } from './stage-reads.service.ts'

// A guide and catalogue of the test's own, in place of the shipped guide and a stored batch.
const held = vi.hoisted(() => ({
  observations: [] as CaptureObservationDto[],
  guides: { 'shared-vm-agent/4': {} as Record<string, string> },
}))
vi.mock('#/capture/capture.service.ts', async (original) => ({
  ...(await original<object>()),
  observationsInTransaction: async () => held.observations,
}))
vi.mock('#/processing/stage-policy.service.ts', async (original) => ({
  ...(await original<object>()),
  stageGuides: held.guides,
}))

async function refusal(work: Promise<unknown>) {
  const error = await work.then(
    () => undefined,
    (caught: unknown) => caught,
  )
  assert.isTrue(error instanceof ToolRefusal)

  return error as ToolRefusal
}

describe('reading a stage’s guide', () => {
  const digest = (text: string) => createHash('sha256').update(text).digest()

  const section = (name: string, text: string) => ({
    section: name,
    title: `About ${name}`,
    text_bytes: Buffer.from(text),
    text_digest: digest(text),
  })

  const guide = [section('sources', 'Read the label first.'), section('parts', 'Name the part.')]

  /** What `stageGuides` holds for these sections in this order. */
  const seal = (rows: typeof guide) =>
    digest(
      canonicalRecord(
        rows.map((row) => ({
          section: row.section,
          title: row.title,
          text_sha256: row.text_digest.toString('hex'),
        })),
      ),
    ).toString('hex')

  async function read(rows: typeof guide, input: { section?: string } = {}, stage = 'research') {
    const { pool } = fakePool([{ match: /guide/, reply: () => rows }])
    const manifest = { profile_id: 'shared-vm-agent/4', stage } as ProcessingInputV7Dto

    return readGuide(await pool.connect(), manifest, input)
  }

  beforeEach(() => {
    held.guides['shared-vm-agent/4'] = { research: seal(guide) }
  })

  test('with no section named it lists them in order, and with one gives its text', async () => {
    assert.deepEqual(await read(guide), {
      sections: [
        { section: 'sources', title: 'About sources' },
        { section: 'parts', title: 'About parts' },
      ],
    })
    assert.deepEqual(await read(guide, { section: 'parts' }), {
      section: { section: 'parts', title: 'About parts', text: 'Name the part.' },
    })
  })

  test('a section it doesn’t have is refused, naming those it does', async () => {
    const refused = await refusal(read(guide, { section: 'photos' }))
    assert.strictEqual(refused.code, 'validation_failed')
    assert.include(refused.message, 'sources, parts')
    assert.strictEqual(refused.listIssues()?.[0].path, '/section')
  })

  test('a guide changed since its profile was sealed is never served', async () => {
    const [first, second] = guide
    const altered = { ...first, text_bytes: Buffer.from('Skip the label.') }
    const changes = {
      dropped: [first],
      reordered: [second, first],
      added: [...guide, section('more', 'Extra.')],
      altered: [altered, second],
      renamed: [{ ...first, title: 'Other' }, second],
    }
    for (const [change, rows] of Object.entries(changes)) {
      const error = await read(rows).catch((caught: Error) => caught)
      assert.propertyVal(error, 'message', 'stage_guide_invalid', change)
    }
    const unsealed = await read(guide, {}, 'images').catch((caught: Error) => caught)
    assert.propertyVal(unsealed, 'message', 'stage_guide_invalid')
  })
})

describe('reading the vocabulary', () => {
  const CONTEXT = testId('c', 1)
  const config = { targetContextId: CONTEXT } as ProcessingConfig

  const observed = (
    id: number,
    label: string,
    model: CaptureObservationDto['model'] = 'category',
  ): CaptureObservationDto => ({
    id: testId('9', id),
    model,
    pk: String(id),
    target_context_id: CONTEXT,
    label,
    observed_at: '2026-11-06T09:00:00.000Z',
  })

  async function read(input: SessionReadVocabularyArgsDto = {}) {
    validate('SessionReadVocabularyArgs', input)

    return (await readVocabulary({} as PoolClient, config, testId('b', 1), input)).vocabulary
  }

  const labels = async (input: SessionReadVocabularyArgsDto) =>
    (await read(input)).entries.map(({ label }) => label)

  /** Enough categories for two full pages and one more. */
  const many = Array.from({ length: VOCABULARY_PAGE_SIZE * 2 + 1 }, (_, index) =>
    observed(index + 1, `Category ${String(index).padStart(3, '0')}`),
  )

  test('a search is matched as written, whatever its case', async () => {
    held.observations = [observed(1, 'Diodes (SMD)'), observed(2, 'ΟΔΟΣ'), observed(3, 'Relays')]
    assert.deepEqual(await labels({ search: 'diodes' }), ['Diodes (SMD)'])
    assert.deepEqual(await labels({ search: '(smd)' }), ['Diodes (SMD)'])
    assert.deepEqual(await labels({ search: '.' }), [])
    assert.deepEqual(await labels({ search: 'οδος' }), ['ΟΔΟΣ'])
  })

  test('one kind can be asked for', async () => {
    held.observations = [observed(1, 'Diodes'), observed(2, 'Diodes Incorporated', 'company')]
    assert.deepEqual(await labels({ kind: 'company' }), ['Diodes Incorporated'])
    assert.deepEqual(await labels({ kind: 'company', search: 'relay' }), [])
  })

  test('the pages of a list hold every record once', async () => {
    held.observations = many
    const seen: string[] = []
    let token: string | undefined
    const sizes: number[] = []
    do {
      const page = await read(token ? { page_token: token } : {})
      assert.strictEqual(page.total, many.length)
      seen.push(...page.entries.map(({ label }) => label))
      sizes.push(page.entries.length)
      token = page.next_page_token
    } while (token)
    assert.deepEqual(sizes, [VOCABULARY_PAGE_SIZE, VOCABULARY_PAGE_SIZE, 1])
    assert.deepEqual(
      seen,
      many.map(({ label }) => label),
    )
  })

  test('a list that fills its page exactly has no next one', async () => {
    held.observations = many.slice(0, VOCABULARY_PAGE_SIZE)
    assert.notProperty(await read(), 'next_page_token')
  })

  test('a token is good only for the search it came with', async () => {
    held.observations = many
    const { next_page_token: token } = await read({ search: 'category' })
    assert.isNotEmpty(await labels({ search: 'category', page_token: token }))
    for (const input of [{}, { search: 'Category 0' }, { kind: 'category' as const }]) {
      const refused = await refusal(read({ ...input, page_token: token }))
      assert.strictEqual(refused.code, 'validation_failed')
    }
  })

  test('a token is stale once the matching records change', async () => {
    held.observations = many
    const { next_page_token: token } = await read()
    held.observations = many.slice(1)
    assert.strictEqual((await refusal(read({ page_token: token }))).code, 'stale')
  })

  test('a token the tool didn’t issue is refused', async () => {
    held.observations = many
    const issued = (await read()).next_page_token!
    const cursor = JSON.parse(Buffer.from(issued, 'base64url').toString()) as { offset: number }
    const forged = (more: object) =>
      Buffer.from(canonicalRecord({ ...cursor, ...more })).toString('base64url')
    assert.strictEqual(forged({}), issued)
    const tokens = [
      'bm90IGpzb24',
      forged({ offset: 1 }),
      forged({ offset: 0 }),
      forged({ offset: VOCABULARY_PAGE_SIZE * 3 }),
      forged({ extra: 1 }),
      forged({ list: 'x' }),
      Buffer.from(JSON.stringify(cursor, null, 1)).toString('base64url'),
    ]
    for (const page_token of tokens) {
      assert.strictEqual((await refusal(read({ page_token }))).code, 'validation_failed')
    }
  })
})
