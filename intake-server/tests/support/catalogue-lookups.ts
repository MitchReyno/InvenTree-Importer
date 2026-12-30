import { catalogueLookupServer } from '#/agents/catalogue-lookup/serve.service.ts'
import { lookupReaders } from '#/agents/catalogue-lookup/readers.service.ts'
import type { ListOperation, MatchListOperation, ReadOperation } from '#/inventory/transport.ts'
import { COMPANY_SEARCHED } from '#test/fixtures/inventree-1.5.0-catalogue-fake.ts'
import { byName, found } from '#test/fixtures/inventree-1.5.0-search.ts'
import type { Batch } from './lot-pipeline.ts'
import { successorOf } from './stage-briefs.ts'
import { result, tools } from './stage-outputs.ts'
import { running } from './stage-sessions.ts'
import { snapshotOf } from './batch-routes.ts'

/** Rows of `/api/part/category/`, as far as they are read (`category_list_for_parent.json`). */
const TREE = [
  { pk: 5, parent: null, pathstring: 'ICs', structural: true },
  { pk: 12, parent: 5, pathstring: 'ICs/Memory', structural: false },
  { pk: 33, parent: null, pathstring: 'Modules', structural: true },
  { pk: 34, parent: 33, pathstring: 'Modules/Memory', structural: false },
  { pk: 39, parent: null, pathstring: 'Discretes', structural: true },
  { pk: 40, parent: 39, pathstring: 'Discretes/Diodes', structural: false },
].map((row) => ({
  ...row,
  name: row.pathstring.split('/').at(-1)!,
  description: '',
}))

/** `CategoryMixin.search_fields`, part/api.py. */
const CATEGORY_SEARCHED = ['name', 'description', 'pathstring']

/** Rows of `/api/company/`, as far as they are read (`company_search.json`, `company_read.json`). */
const COMPANIES = [
  { pk: 61, name: 'National Instruments', is_manufacturer: true, is_supplier: false },
  { pk: 62, name: 'National Semiconductor', is_manufacturer: true, is_supplier: false },
  { pk: 63, name: 'Rockby Electronics', is_manufacturer: false, is_supplier: true },
].map((row) => ({ ...row, description: '', website: '', tax_id: '', email: '' }))

/** Rows of `/api/parameter/template/`, as far as they are read (`template_read.json`). */
const TEMPLATES = [
  { pk: 71, name: 'Terminal Count', units: '', model_type: null, enabled: true },
  { pk: 72, name: 'Access Time', units: 'ns', model_type: 'part.part', enabled: true },
  { pk: 73, name: 'Access Mode', units: '', model_type: null, enabled: false },
  { pk: 74, name: 'Mounting Type', units: '', model_type: null, enabled: true },
].map((row) => ({
  ...row,
  description: '',
  checkbox: false,
  choices: '',
  selectionlist: null,
  unique: 0,
}))

/** `TemplateFilter`'s view, `search_fields` in common/api.py. */
const TEMPLATE_SEARCHED = ['name', 'description']

/** Rows of `/api/part/category/parameters/` (`category_parameter_list.json`). */
const LINKS = [
  { pk: 81, category: 12, template: 71 },
  { pk: 82, category: 5, template: 74 },
  { pk: 83, category: 12, template: 73 },
  { pk: 84, category: 40, template: 72 },
]

/** Rows of `/api/tag/`, as far as they are read (`TagSerializer`, common/serializers.py). */
const TAGS = [
  { pk: 91, name: 'Memory' },
  { pk: 92, name: 'Surface mount' },
  { pk: 93, name: 'Through hole' },
]

/** `TagList.search_fields`, common/api.py. */
const TAG_SEARCHED = ['name']

const linkRow = (link: (typeof LINKS)[number]) => ({
  ...link,
  template_detail: TEMPLATES.find(({ pk }) => pk === link.template)!,
  default_value: '',
})

/**
 * A category's links with those of the categories above it. A category InvenTree doesn't have
 * isn't filtered by, so every link is listed (`fixtures/README.md`).
 */
function linksOf(category: string) {
  const kept = new Set<number>()
  let row = TREE.find(({ pk }) => String(pk) === category)
  while (row) {
    kept.add(row.pk)
    const { parent } = row
    row = TREE.find(({ pk }) => pk === parent)
  }
  return LINKS.filter((link) => kept.size === 0 || kept.has(link.category)).map(linkRow)
}

/** Each record's rows and InvenTree's name for it, by the kind of read. */
const RECORDS: Partial<Record<ReadOperation['kind'], [readonly { pk: number }[], string]>> = {
  get_category: [TREE, 'PartCategory'],
  get_company: [COMPANIES, 'Company'],
  get_parameter_template: [TEMPLATES, 'ParameterTemplate'],
  get_category_parameter: [LINKS.map(linkRow), 'PartCategoryParameterTemplate'],
}

const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  })

const page = <Row>(found: readonly Row[], limit: number) =>
  json({ count: found.length, next: null, previous: null, results: found.slice(0, limit) })

/**
 * InvenTree's category, template, link, company and tag lists, and the details of all but tags, searched as `inventree-1.5.0-search.ts` does.
 * `pause` runs before each answer.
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
      const [rows, model] = RECORDS[kind]!
      const row = rows.find((item) => String(item.pk) === pk)
      // `company_read_missing.json`; a category's differs only in the model's name.
      return row ? json(row) : json({ detail: `No ${model} matches the given query.` }, 404)
    })

  const readers = lookupReaders({
    targetContextId,
    list: ({ kind, search = '', limit }: ListOperation) =>
      answer(`${kind} ${search}`, () => page(found(TREE, CATEGORY_SEARCHED, search), limit)),
    matchList: (operation: MatchListOperation) => {
      switch (operation.kind) {
        case 'list_companies': {
          const { kind, search = '', limit } = operation
          return answer(`${kind} ${search}`, () =>
            page(found(COMPANIES, COMPANY_SEARCHED, search).sort(byName), limit),
          )
        }
        case 'search_parameter_templates': {
          const { kind, search, limit } = operation
          return answer(`${kind} ${search}`, () =>
            page(found(TEMPLATES, TEMPLATE_SEARCHED, search).sort(byName), limit),
          )
        }
        case 'list_tags': {
          const { kind, search = '', limit } = operation
          return answer(`${kind} ${search}`, () =>
            page(found(TAGS, TAG_SEARCHED, search).sort(byName), limit),
          )
        }
        case 'list_category_parameters': {
          const { kind, category } = operation
          return answer(`${kind} ${category}`, () => page(linksOf(category), 100))
        }
        default:
          throw new Error(`unexpected ${operation.kind}`)
      }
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
  async function asking(args: object, tool: 'read_vocabulary' | 'read_tags' = 'read_vocabulary') {
    const before = (await rows()).length
    let settled = false
    const answer = result(session[tool](token, args)).finally(() => {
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

  /** The same for `read_tags`. */
  async function lookTags(args: object, server = web()) {
    const { answer } = await asking(args, 'read_tags')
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
    lookTags,
    observations: async () => (await snapshotOf(fixture, batch.batchId)).observations,
  }
}
