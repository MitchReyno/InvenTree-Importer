import { newestAttachmentsPath } from '#/inventory/transport.ts'
import type { RecordFileModel } from '#/execution/record-files/model.ts'
import { recordGone, responsePk, type GoneModel } from '#/execution/response.ts'
import { basic, digestOf, record, rows, type InventreeUser, type Reply } from './inventree-user.ts'
import type { QualificationReport } from './report.ts'

/** What InvenTree 1.7 must do for provenance files, asked of the server without the app. */

export interface Accounts {
  writer: InventreeUser
  reader: InventreeUser
  admin: InventreeUser
  /** A user signing in with a password, for the account these checks make. */
  signIn(authorization: string): InventreeUser
}

interface Model {
  name: RecordFileModel
  path: string
  gone: GoneModel
  /** Every ruleset of InvenTree 1.7.8 that lets a user view it (`users/ruleset.py`). */
  rulesets: string[]
}

const MODELS: Record<RecordFileModel, Model> = {
  part: { name: 'part', path: 'part', gone: 'Part', rulesets: ['part', 'build'] },
  manufacturerpart: {
    name: 'manufacturerpart',
    path: 'company/part/manufacturer',
    gone: 'ManufacturerPart',
    rulesets: ['part', 'purchase_order'],
  },
  supplierpart: {
    name: 'supplierpart',
    path: 'company/part',
    gone: 'SupplierPart',
    rulesets: ['part', 'purchase_order'],
  },
  stockitem: {
    name: 'stockitem',
    path: 'stock',
    gone: 'StockItem',
    rulesets: ['stock', 'build'],
  },
  company: {
    name: 'company',
    path: 'company',
    gone: 'Company',
    rulesets: ['purchase_order', 'sales_order', 'return_order'],
  },
  purchaseorder: {
    name: 'purchaseorder',
    path: 'order/po',
    gone: 'PurchaseOrder',
    rulesets: ['purchase_order'],
  },
}

export interface MadeRecord extends Model {
  pk: string
}

export type MadeRecords = Record<RecordFileModel, MadeRecord>

const urlOf = ({ path, pk }: MadeRecord) => `/api/${path}/${pk}/`

/** One record of each kind that gets a provenance file, made as the writer. */
export async function makeRecords(
  { writer }: Accounts,
  { stamp, category, location }: { stamp: string; category: string; location: string },
): Promise<MadeRecords> {
  const make = async (
    name: RecordFileModel,
    body: Record<string, unknown>,
  ): Promise<MadeRecord> => {
    const model = MODELS[name]
    const made = record(
      await writer.send('POST', `/api/${model.path}/`, body),
      201,
      `creating a ${name}`,
    )
    // InvenTree answers a stock create with a list of the one item.
    const { pk } = Array.isArray(made) ? (made[0] as Record<string, unknown>) : made
    return { ...model, pk: responsePk(pk) }
  }

  // Not the names or numbers a round uses, which Match and the catalogue checks would find.
  const name = `Qualification server ${stamp}`
  const company = await make('company', { name, is_manufacturer: true, is_supplier: true })
  const part = await make('part', { name, description: 'For the qualification', category })
  const numbered = { part: part.pk, MPN: `QS-${stamp}` }
  return {
    company,
    part,
    manufacturerpart: await make('manufacturerpart', { ...numbered, manufacturer: company.pk }),
    supplierpart: await make('supplierpart', {
      part: part.pk,
      supplier: company.pk,
      SKU: `SS-${stamp}`,
    }),
    stockitem: await make('stockitem', { part: part.pk, quantity: '1', location }),
    purchaseorder: await make('purchaseorder', {
      supplier: company.pk,
      supplier_reference: `Q-${stamp}`,
      description: 'For the qualification',
    }),
  }
}

/** Each model's file is found again in its list, and downloads with the bytes that were sent. */
export async function checkFiles(
  report: QualificationReport,
  { writer, reader }: Accounts,
  made: MadeRecords,
  stamp: string,
) {
  const name = `provenance-${stamp}.json`
  for (const each of Object.values(made)) {
    const earlier = await attach(writer, each, `earlier-${stamp}.json`, Buffer.from('{}'))
    // Not ASCII alone, and with a trailing newline, so a rewritten file can't pass.
    const bytes = Buffer.from(`${JSON.stringify({ record: each.name, value: '10 kΩ' })}\n`)
    const sent = await attach(writer, each, name, bytes)
    const listed = rows(
      await writer.get(newestAttachmentsPath(each.name, each.pk)),
      `${each.name}'s files`,
    )
    report.check(
      `the files on a ${each.name} are in its list, newest first`,
      // Of one day's files, the later ID is first (`InvenTreeOrderingFilter`, InvenTree/filters.py).
      [sent.pk, earlier.pk],
      listed.map((row) => responsePk(row.pk)),
    )
    for (const [who, user] of [
      ['writer', writer],
      ['reader', reader],
    ] as const) {
      report.check(
        `a ${each.name}'s JSON file downloads with the bytes sent, as the ${who}`,
        { status: 200, digest: digestOf(bytes) },
        downloaded(await user.get(sent.path)),
      )
    }
  }
}

const downloaded = (reply: Reply) => ({ status: reply.status, digest: digestOf(reply.bytes) })

async function attach(user: InventreeUser, to: MadeRecord, name: string, bytes: Buffer) {
  const fields = { model_type: to.name, model_id: to.pk, comment: 'Qualification' }
  const reply = record(await user.attach(fields, name, bytes), 201, `attaching to a ${to.name}`)
  if (typeof reply.attachment !== 'string') {
    throw new Error(`attaching to a ${to.name} answered no file`)
  }
  return { pk: responsePk(reply.pk), path: reply.attachment }
}

/** The digits of the longest ID allowed for. */
const LONG_ID = 7

/**
 * A second file under a taken name keeps the whole name and gets a suffix. InvenTree limits the
 * path's whole length, so a longer file name stands in for the digits a new stack's IDs lack.
 */
export async function checkTakenName(
  report: QualificationReport,
  { writer }: Accounts,
  { manufacturerpart }: MadeRecords,
) {
  const padding = 'x'.repeat(Math.max(0, LONG_ID - manufacturerpart.pk.length))
  // As long as a provenance file's name: `provenance-<8>-<12>.json`.
  const stem = `provenance-01234567-0123456789ab${padding}`
  const files = [Buffer.from('{"copy":1}'), Buffer.from('{"copy":2}')]
  const stored: string[] = []
  for (const bytes of files) {
    const { path } = await attach(writer, manufacturerpart, `${stem}.json`, bytes)
    stored.push(path)
    report.check(
      'each file under one name keeps its own bytes',
      { status: 200, digest: digestOf(bytes) },
      downloaded(await writer.get(path)),
    )
  }
  const names = stored.map((path) => path.slice(path.lastIndexOf('/') + 1))
  report.check('the first file keeps its name', `${stem}.json`, names[0])
  report.note('the second file’s path, whose length counts as for a seven-digit ID', stored[1])
  report.check(
    'the second is stored whole, with `_` and seven characters',
    true,
    new RegExp(`^${stem}_\\w{7}\\.json$`).test(names[1]!),
  )
}

const permissions = (view: boolean) => ({
  can_view: view,
  can_add: view,
  can_change: view,
  can_delete: false,
})

/** What the account the checks make is called, and its group. */
export const accountName = (stamp: string) => `qualification-${stamp}`

/**
 * As a writer that may view everything but one kind of record, that kind's attachments must list
 * empty with a 200 while the record's own read is a 403. The account is made for this and removed.
 */
export async function checkHiddenRecords(
  report: QualificationReport,
  { admin, signIn }: Accounts,
  made: MadeRecords,
  { stamp, password }: { stamp: string; password: string },
) {
  const name = accountName(stamp)
  // By path, with no ID while a create has had no usable answer.
  const tried = new Map<string, string | null>()

  const make = async (path: string, fields: Record<string, unknown>) => {
    tried.set(path, null)
    const pk = responsePk(record(await admin.send('POST', path, fields), 201, `making ${path}`).pk)
    tried.set(path, pk)
    return pk
  }

  try {
    const group = await make('/api/user/group/', { name })
    const account = { username: name, first_name: '', last_name: '', email: `${name}@localhost` }
    const user = await make('/api/user/', account)
    const change = { is_active: true, group_ids: [Number(group)] }
    record(await admin.send('PATCH', `/api/user/${user}/`, change), 200, 'the account’s group')
    const secret = { password, override_warning: true }
    record(
      await admin.send('PUT', `/api/user/${user}/set-password/`, secret),
      200,
      'the account’s password',
    )
    const rules = rows(
      await admin.get(`/api/user/ruleset/?group=${group}&limit=100&offset=0`),
      'the group’s permissions',
    )
    const limited = signIn(basic(name, password))
    for (const each of Object.values(made)) {
      await allow(admin, rules, () => true)
      const seen = await readAndList(limited, each)
      // Without this, an answer that is empty for another reason would look right.
      report.check(
        `with the permission, a ${each.name} and its files are shown`,
        [200, 200, true],
        [seen.read, seen.list, seen.files > 0],
      )
      await allow(admin, rules, (ruleset) => !each.rulesets.includes(ruleset))
      report.check(
        `without it, a ${each.name}'s files list empty with a 200 and its read is a 403`,
        { read: 403, list: 200, files: 0 },
        await readAndList(limited, each),
      )
    }
  } finally {
    // The account before its group.
    for (const [path, pk] of [...tried].toReversed()) {
      const found = pk === null ? 'no ID to delete' : await removal(admin, `${path}${pk}/`)
      if (found !== 204) {
        report.note(`${name} may be left at ${path}, for an administrator to delete`, found)
      }
    }
  }
}

/** The status a deletion answered, or why it had none. Never throws, so the next is still tried. */
async function removal(admin: InventreeUser, path: string) {
  try {
    return (await admin.send('DELETE', path)).status
  } catch (error) {
    return error instanceof Error ? error.message : 'unknown'
  }
}

async function allow(
  admin: InventreeUser,
  rules: Record<string, unknown>[],
  viewed: (ruleset: string) => boolean,
) {
  for (const rule of rules) {
    const path = `/api/user/ruleset/${responsePk(rule.pk)}/`
    const allowed = permissions(viewed(String(rule.name)))
    record(await admin.send('PATCH', path, allowed), 200, 'a permission')
  }
}

async function readAndList(user: InventreeUser, each: MadeRecord) {
  const read = await user.get(urlOf(each))
  const list = await user.get(newestAttachmentsPath(each.name, each.pk))
  const results = (list.body as { results?: unknown[] } | null)?.results
  return { read: read.status, list: list.status, files: results?.length ?? -1 }
}

/** A deleted company part's read is the exact 404 the apply child takes for a deletion. */
export async function checkDeleted(
  report: QualificationReport,
  { writer, admin }: Accounts,
  made: MadeRecords,
) {
  for (const each of [made.supplierpart, made.manufacturerpart]) {
    const deleted = await admin.send('DELETE', urlOf(each))
    if (deleted.status !== 204) {
      report.notChecked(`a deleted ${each.name}`, `deleting it answered ${deleted.status}`)
      continue
    }
    const reply = await writer.get(urlOf(each))
    report.note(`a deleted ${each.name}'s read`, { status: reply.status, body: reply.body })
    report.check(
      `a deleted ${each.name} is read as deleted`,
      true,
      recordGone(reply.status, reply.bytes, each.gone),
    )
  }
}
