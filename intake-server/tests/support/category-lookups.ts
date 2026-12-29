import { catalogueReader } from '#/capture/catalogue.ts'
import { categoryLookupServer } from '#/agents/category-lookup/serve.service.ts'
import type { ListOperation, ReadOperation } from '#/inventory/transport.ts'
import type { formedBatch } from './lot-pipeline.ts'
import { successorOf } from './stage-briefs.ts'
import { result, tools } from './stage-outputs.ts'
import { running } from './stage-sessions.ts'
import { snapshotOf } from './batch-routes.ts'

/** Rows of `/api/part/category/`, as far as they are read (`category_list_for_parent.json`). */
const TREE = [
  { pk: 5, pathstring: 'ICs', structural: true },
  { pk: 12, pathstring: 'ICs/Memory', structural: false },
  { pk: 34, pathstring: 'Modules/Memory', structural: false },
  { pk: 40, pathstring: 'Discretes/Diodes', structural: false },
].map((row) => ({
  ...row,
  name: row.pathstring.split('/').at(-1)!,
  description: '',
  parent: null,
}))

const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status })

/**
 * InvenTree's category list and detail. A search needs each word in the name, path or description
 * (`search_fields` of `CategoryMixin`, part/api.py). `pause` runs before each answer.
 */
export function inventreeCategories(targetContextId: string) {
  const asked: string[] = []
  const state = { down: false, pause: async () => {} }

  const answer = async (request: string, body: () => Response) => {
    asked.push(request)
    await state.pause()
    if (state.down) {
      throw new Error('connect ECONNREFUSED')
    }
    return body()
  }

  const reader = catalogueReader({
    targetContextId,
    list: ({ kind, search = '', limit }: ListOperation) =>
      answer(`${kind} ${search}`, () => {
        const words = search.toLowerCase().split(/[\s,]+/)
        const found = TREE.filter(({ pathstring }) =>
          words.every((word) => pathstring.toLowerCase().includes(word)),
        )
        const results = found.slice(0, limit)
        return json({ count: found.length, next: null, previous: null, results })
      }),
    read: ({ kind, pk }: ReadOperation) =>
      answer(`${kind} ${pk}`, () => {
        const row = TREE.find((item) => String(item.pk) === pk)
        return row ? json(row) : json({ detail: 'Not found.' }, 404)
      }),
  })
  return { asked, reader, state }
}

type Batch = Awaited<ReturnType<typeof formedBatch>>
export interface LookupRow {
  id: string
  attempt_id: string
  state: string
  category_pk: string | null
  observation_id: string | null
}

/** A running Research session of the batch's crystal lot, beside a web process that answers it. */
export async function researchSession(batch: Batch) {
  const { fixture } = batch
  const { row, lot } = await successorOf(batch, '16 mhz crystal', 'research')
  const token = await running(fixture, row.attempt_id)
  const target = inventreeCategories(fixture.config.targetContextId)
  const session = tools(batch)
  const web = () => categoryLookupServer(fixture.api.pool, fixture.config, target.reader)

  const rows = async () =>
    (
      await fixture.db.pool.query<LookupRow>(
        `SELECT id,attempt_id,state,category_pk,observation_id FROM agent_category_lookup
         ORDER BY created_at,id`,
      )
    ).rows

  /** Starts the tool call and resolves once its request is waiting, with the call still open. */
  async function asking(args: object) {
    const before = (await rows()).length
    let settled = false
    const answer = result(session.read_vocabulary(token, args)).finally(() => {
      settled = true
    })
    while (!settled && (await rows()).length === before) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    return { answer }
  }

  /** Calls the tool, with the web process answering while it waits. */
  async function look(args: object, server = web()) {
    const { answer } = await asking(args)
    await server.pass()
    await server.idle()
    return answer
  }

  return {
    attemptId: row.attempt_id,
    jobId: row.job_id,
    lot,
    token,
    session,
    target,
    web,
    rows,
    asking,
    look,
    observations: async () => (await snapshotOf(fixture, batch.batchId)).observations,
  }
}
