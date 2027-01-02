import type { ConnectionStatusDto } from '@invimport/contracts'
import { RECORD_FILE_MODELS } from '#/execution/record-files/model.ts'
import { responsePk } from '#/execution/response.ts'
import type { AppApi } from './app-api.ts'
import { inventreeUser, record, rows, token, basic, type InventreeUser } from './inventree-user.ts'
import type { FrontDoor } from './front-door.ts'
import { crashedFiles, versionHold } from './interruptions.ts'
import type { Processes } from './apply-child.ts'
import { requireLocalWrites, type LocalApp, type LocalCredentials } from './local-app.ts'
import { lotFiles } from './lot-files.ts'
import { completesItself, largestFile, lostReplies, missingNumbers, twoRounds } from './orders.ts'
import type { QualificationReport } from './report.ts'
import {
  draftedTemplate,
  existingPartRound,
  newPartRound,
  type KnownRecords,
  type RoundTools,
} from './rounds.ts'
import {
  checkDeleted,
  checkFiles,
  checkHiddenRecords,
  checkTakenName,
  makeRecords,
  type Accounts,
  type MadeRecords,
} from './server-checks.ts'

/** The one record of that name, among those the seed made. */
async function seeded(user: InventreeUser, path: string, name: string) {
  const found = rows(await user.get(path), name).filter((row) => row.name === name)
  if (found.length !== 1) {
    throw new Error(`the seed's "${name}" was found ${found.length} times`)
  }
  return responsePk(found[0]!.pk)
}

const search = (path: string, name: string, more = '') =>
  `/api/${path}/?search=${encodeURIComponent(name)}&limit=100&offset=0${more}`

/** Finds the seed's records, and makes the two suppliers the seed has none of. */
export async function knownRecords(writer: InventreeUser, stamp: string): Promise<KnownRecords> {
  const makeSupplier = async (name: string) => {
    const supplier = { name: `Qualification ${name} ${stamp}`, is_supplier: true }
    const made = await writer.send('POST', '/api/company/', supplier)
    return responsePk(record(made, 201, 'a supplier').pk)
  }

  return {
    // A leaf: InvenTree refuses a Part in a category that only holds others.
    category: await seeded(writer, search('part/category', 'Comparators'), 'Comparators'),
    template: await seeded(writer, search('parameter/template', 'Resistance'), 'Resistance'),
    supplier: await seeded(writer, search('company', 'Seed Supply'), 'Seed Supply'),
    location: await seeded(writer, search('stock/location', 'Seed Bench'), 'Seed Bench'),
    otherMaker: await seeded(writer, search('company', 'Seed Passives'), 'Seed Passives'),
    otherSupplier: await makeSupplier('supplier'),
    unknownSeller: await makeSupplier('seller'),
  }
}

export interface Qualification {
  app: AppApi
  local: LocalApp
  credentials: LocalCredentials
  report: QualificationReport
  stamp: string
  /** The password of the account the checks make and remove. */
  password: string
  say: (line: string) => void
  /** InvenTree's transport, its front door and this machine's processes, replaced only by tests. */
  send?: typeof fetch
  frontDoor?: Omit<FrontDoor, 'say'>
  system?: Processes
}

/** Runs a section that needs something an earlier one made, or says it wasn't made. */
function using<T>(
  report: QualificationReport,
  title: string,
  value: T | undefined,
  missing: string,
  check: (value: T) => Promise<void>,
) {
  return report.section(title, async () => {
    if (value === undefined) {
      report.notChecked('everything here', missing)
    } else {
      await check(value)
    }
  })
}

/** Every check, in the order that lets a later one use what an earlier one made. */
export async function qualify(given: Qualification): Promise<boolean> {
  const { app, local, credentials, report, stamp, password, say, send, system } = given
  requireLocalWrites(await app.get<ConnectionStatusDto>('/connection-status'))
  const accounts: Accounts = {
    writer: inventreeUser(token(credentials.writer), send),
    reader: inventreeUser(token(credentials.reader), send),
    admin: inventreeUser(basic('admin', credentials.adminPassword), send),
    signIn: (authorization) => inventreeUser(authorization, send),
  }
  const { version, apiVersion } = record(await accounts.reader.get('/api/'), 200, 'InvenTree')
  report.note('InvenTree', { version, apiVersion })
  const records = await knownRecords(accounts.writer, stamp)

  let made: MadeRecords | undefined
  await report.section('Making records on the server', async () => {
    made = await makeRecords(accounts, { stamp, ...records })
    report.check(
      'one of each record that takes a file',
      RECORD_FILE_MODELS.length,
      Object.keys(made).length,
    )
  })
  // Last, the one that deletes two of them.
  for (const [title, check] of [
    ['Files on each kind of record', (each) => checkFiles(report, accounts, each, stamp)],
    ['A file name that is taken', (each) => checkTakenName(report, accounts, each)],
    [
      'Records the writer may not view',
      (each) => checkHiddenRecords(report, accounts, each, { stamp, password }),
    ],
    ['Deleted company parts', (each) => checkDeleted(report, accounts, each)],
  ] as [string, (each: MadeRecords) => Promise<void>][]) {
    await using(report, title, made, 'the records weren’t made', check)
  }

  const { writer, reader, admin } = accounts
  const frontDoor = { ...given.frontDoor, say }
  const tools: RoundTools = {
    app,
    files: lotFiles(app, stamp),
    // These two alone: each file is downloaded with every user given.
    users: { writer, reader },
    report,
    records,
    stamp,
  }
  await report.section('A drafted template', () => draftedTemplate(tools))
  let part: string | undefined
  await report.section('A round that makes a new Part', async () => {
    part = await newPartRound(tools)
  })
  for (const [title, check] of [
    ['A round that changes that Part', (on) => existingPartRound(tools, on)],
    [
      'A round while InvenTree’s version isn’t supported',
      (on) => versionHold(tools, on, frontDoor),
    ],
    [
      'A round whose provenance files a crash cuts short',
      (on) => crashedFiles(tools, on, { ...local, system }),
    ],
    [
      'Two rounds of one purchase order',
      async (on) => largestFile(tools, await twoRounds(tools, on)),
    ],
    ['Lots with no supplier part number', (on) => missingNumbers(tools, on)],
    ['An order InvenTree completes by itself', (on) => completesItself(tools, on, { admin, say })],
    ['A purchase order whose replies are lost', (on) => lostReplies(tools, on, frontDoor)],
  ] as [string, (on: string) => Promise<void>][]) {
    await using(report, title, part, 'the new Part wasn’t made', check)
  }
  return report.finish()
}
