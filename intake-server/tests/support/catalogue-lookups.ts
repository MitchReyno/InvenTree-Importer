import { catalogueLookupServer } from '#/agents/catalogue-lookup/serve.service.ts'
import { lookupReaders } from '#/agents/catalogue-lookup/readers.service.ts'
import type { ListOperation, MatchListOperation, ReadOperation } from '#/inventory/transport.ts'
import type { Batch } from './lot-pipeline.ts'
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

/** Rows of `/api/company/`, as far as they are read (`company_search.json`, `company_read.json`). */
const COMPANIES = [
  { pk: 61, name: 'National Instruments', is_manufacturer: true, is_supplier: false },
  { pk: 62, name: 'National Semiconductor', is_manufacturer: true, is_supplier: false },
  { pk: 63, name: 'Rockby Electronics', is_manufacturer: false, is_supplier: true },
].map((row) => ({ ...row, description: '', email: '' }))

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  })

/** The rows a search keeps: it needs each word in one of the fields InvenTree searches. */
function searchedRows<Row>(rows: readonly Row[], search: string, text: (row: Row) => string) {
  const words = search.toLowerCase().split(/[\s,]+/)
  return rows.filter((row) => words.every((word) => text(row).toLowerCase().includes(word)))
}

const page = <Row>(found: readonly Row[], limit: number) =>
  json({ count: found.length, next: null, previous: null, results: found.slice(0, limit) })

/**
 * InvenTree's category and company lists and details. A search needs each word in one of the
 * `search_fields`: a category's name, path or description (`CategoryMixin`, part/api.py), and a
 * company's name or description (`CompanyMixin`, company/api.py). `pause` runs before each answer.
 */
export function inventreeCatalogue(targetContextId: string) {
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

  const read = ({ kind, pk }: ReadOperation) =>
    answer(`${kind} ${pk}`, () => {
      const [rows, model]: [readonly { pk: number }[], string] =
        kind === 'get_company' ? [COMPANIES, 'Company'] : [TREE, 'PartCategory']
      const row = rows.find((item) => String(item.pk) === pk)
      // `company_read_missing.json`; a category's differs only in the model's name.
      return row ? json(row) : json({ detail: `No ${model} matches the given query.` }, 404)
    })

  const readers = lookupReaders({
    targetContextId,
    list: ({ kind, search = '', limit }: ListOperation) =>
      answer(`${kind} ${search}`, () =>
        page(
          searchedRows(TREE, search, ({ pathstring }) => pathstring),
          limit,
        ),
      ),
    matchList: (operation: MatchListOperation) => {
      if (operation.kind !== 'list_companies') {
        throw new Error(`unexpected ${operation.kind}`)
      }
      const { kind, search = '', limit } = operation
      return answer(`${kind} ${search}`, () =>
        page(
          searchedRows(COMPANIES, search, ({ name }) => name),
          limit,
        ),
      )
    },
    read,
  })
  return { asked, readers, state }
}

export interface LookupRow {
  id: string
  attempt_id: string
  state: string
  model: string
  pk: string | null
  observation_id: string | null
}

/** A running Research session of the batch's crystal lot, beside a web process that answers it. */
export async function researchSession(batch: Batch) {
  const { fixture } = batch
  const { row, lot } = await successorOf(batch, '16 mhz crystal', 'research')
  const token = await running(fixture, row.attempt_id)
  const target = inventreeCatalogue(fixture.config.targetContextId)
  const session = tools(batch)
  const web = () => catalogueLookupServer(fixture.api.pool, fixture.config, target.readers)

  const rows = async () =>
    (
      await fixture.db.pool.query<LookupRow>(
        `SELECT id,attempt_id,state,model,pk,observation_id FROM agent_catalogue_lookup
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
