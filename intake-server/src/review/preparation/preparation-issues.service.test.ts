import { createHash } from 'node:crypto'
import type { PreparationIssuePageDto } from '@invimport/contracts'
import type { PoolClient } from 'pg'
import { assert, describe, expect, test } from 'vitest'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { issue } from '#/review/model.ts'
import { blockedPreparation, readPreparationIssues } from './preparation-issues.service.ts'

const LOTS = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222']
const RUN = '33333333-3333-4333-8333-333333333333'
const binding = { actorId: 'actor', targetId: 'target', targetContextId: 'context' }

/** The page table; `readable` are the runs the actor may see. */
function pages(readable: string[] = []) {
  const stored = new Map<string, { page_bytes: Buffer; page_digest: Buffer }>()
  const fake = fakePool([
    { match: /^(BEGIN|COMMIT|ROLLBACK)/, reply: () => [] },
    {
      match: 'INSERT INTO manual_preparation_issue_page',
      reply: ([id, , bytes, digest]) => {
        stored.set(id as string, { page_bytes: bytes as Buffer, page_digest: digest as Buffer })
        return []
      },
    },
    {
      match: 'FROM manual_preparation_issue_page',
      reply: ([id, ...scope]) =>
        stored.has(id as string) && scope.join() === 'actor,target,context'
          ? [stored.get(id as string)!]
          : [],
    },
    { match: 'from "executor_run"', reply: () => readable.map((id) => [id]) },
  ])
  return {
    stored,
    blocked: (issues: Parameters<typeof blockedPreparation>[2]) =>
      blockedPreparation(fake.pool as unknown as PoolClient, 'batch', issues),
    read: (id: string, reader = binding) => readPreparationIssues(fake.pool, reader, id),
  }
}

const many = (count: number, lot: string, code = 'missing_location') =>
  Array.from({ length: count }, (_, index) => issue(code, `Issue ${index}`, lot))

/** Every issue reachable from the first page of groups, following each link. */
async function followed(store: ReturnType<typeof pages>, first: string) {
  const messages: string[] = []
  const counts: number[] = []
  const sizes: number[] = []
  for (let id: string | null = first; id;) {
    const page: PreparationIssuePageDto = await store.read(id)
    assert(page.kind === 'groups')
    for (const group of page.groups) {
      counts.push(group.count)
      for (let next: string | null = group.details; next;) {
        const details: PreparationIssuePageDto = await store.read(next)
        assert(details.kind === 'details')
        sizes.push(details.issues.length)
        messages.push(...details.issues.map((item) => `${item.lot_id}:${item.message}`))
        next = details.next
      }
    }
    id = page.next
  }
  return { messages, counts, sizes }
}

describe('preparation-issues.service', () => {
  test('up to a hundred issues stay inline and store nothing', async () => {
    const store = pages()
    const issues = many(100, LOTS[0]!)

    assert.deepEqual(await store.blocked(issues), { status: 'blocked', issues })
    assert.strictEqual(store.stored.size, 0)
  })

  test('past that, every issue is kept in order behind groups of one lot and code', async () => {
    const store = pages()
    const issues = [...many(81, LOTS[0]!), ...many(40, LOTS[1]!), issue('other', 'Alone', LOTS[0]!)]
    const result = await store.blocked(issues)
    const { messages, counts, sizes } = await followed(store, result.issue_groups!)

    assert.deepEqual(
      result.issues.map((item) => item.message),
      ['Preparation blocked by 122 issues.'],
    )
    assert.deepEqual(counts, [81, 40, 1])
    assert.deepEqual(sizes, [40, 40, 1, 40, 1])
    assert.deepEqual(
      messages,
      issues.map((item) => `${item.lot_id}:${item.message}`),
    )
  })

  test('more groups than one page holds are linked too', async () => {
    const store = pages()
    const issues = Array.from({ length: 101 }, (_, index) =>
      // Fifty codes on each lot, since a code holds no digits, and one on the batch.
      issue(
        `code_${'x'.repeat(index % 50)}`,
        `Issue ${index}`,
        LOTS[Math.floor(index / 50)] ?? null,
      ),
    )
    const { counts } = await followed(store, (await store.blocked(issues)).issue_groups!)

    assert.lengthOf(counts, 101)
  })

  test('a page names only the runs its reader may see', async () => {
    const issues = [issue('history', 'Earlier run.', LOTS[0]!, RUN), ...many(100, LOTS[0]!)]
    const runOf = async (readable: string[]) => {
      const store = pages(readable)
      const groups = await store.read((await store.blocked(issues)).issue_groups!)
      assert(groups.kind === 'groups')
      const details = await store.read(groups.groups[0]!.details)
      assert(details.kind === 'details')
      return details.issues[0]!.run_id
    }

    assert.strictEqual(await runOf([RUN]), RUN)
    assert.isNull(await runOf([]))
  })

  test('a page out of reach is a 404, and damaged bytes are refused', async () => {
    const store = pages()
    const { issue_groups: id } = await store.blocked(many(101, LOTS[0]!))

    const missing = { code: 'preparation_issue_page_missing', statusCode: 404 }
    await expect(store.read(RUN)).rejects.toMatchObject(missing)
    for (const change of [{ actorId: 'x' }, { targetId: 'x' }, { targetContextId: 'x' }]) {
      await expect(store.read(id!, { ...binding, ...change })).rejects.toMatchObject(missing)
    }
    store.stored.get(id!)!.page_digest = createHash('sha256').update('other').digest()
    await expect(store.read(id!)).rejects.toThrow('retained_bytes_corrupt')
  })
})
