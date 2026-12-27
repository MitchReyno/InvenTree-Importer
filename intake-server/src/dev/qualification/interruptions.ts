import type { ManualRunDto } from '@invimport/contracts'
import { approve, command, filesEnded, finished, isSettled, openBatch, readRun } from './batch.ts'
import { applyChild, processes, type Processes } from './apply-child.ts'
import { behindStandIn, type FrontDoor } from './front-door.ts'
import { checkProvenance, checkRun, effectsOf } from './read-back.ts'
import type { RoundTools } from './rounds.ts'
import { until } from './wait.ts'

/** A batch of stock for a Part InvenTree has. */
async function stockBatch(
  { app, files, records, stamp }: RoundTools,
  part: string,
  { title, lots }: { title: string; lots: number },
) {
  const { location } = records
  const batch = await openBatch(app, { title: `Qualification ${stamp}: ${title}`, location, lots })
  const value = await batch.observe('part', part)
  await batch.edit({ kind: 'part', id: batch.partId, choice: { mode: 'set', value } })
  for (const lotId of batch.lotIds) {
    await files.images(batch.id, lotId, false)
  }
  return batch
}

const each = (kind: 'create_stock' | 'link_stock_barcode' | 'stock_attachment', lots: number) =>
  Array.from({ length: lots }, () => kind)

const stockEffects = (lots: number) => [
  ...each('create_stock', lots),
  ...each('link_stock_barcode', lots),
  ...each('stock_attachment', lots),
]

/**
 * While the server answers with a version `/5` doesn't support, an approved run waits, says why and
 * sends nothing. It starts by itself once the version is right again.
 */
export async function versionHold(tools: RoundTools, part: string, frontDoor: FrontDoor) {
  const { app, report, finish = (runId) => finished(app, runId) } = tools
  const batch = await stockBatch(tools, part, { title: 'unsupported version', lots: 1 })
  const runId = await approve(app, batch)
  await behindStandIn(frontDoor, async (server) => {
    await command(app, runId, 'start')
    const waiting = await until(
      'the run saying why it waits',
      () => readRun(app, runId),
      (run) => run.dispatch_waiting !== undefined || isSettled(run),
    )
    report.check(
      'the run waits, saying the version isn’t supported',
      { waiting: 'server_version_unsupported', certainty: 'none' },
      { waiting: waiting.dispatch_waiting ?? null, certainty: waiting.effect_certainty },
    )
    report.check('nothing was sent while it waited', [], server.writes)
  })
  checkRun(report, await finish(runId), stockEffects(1))
}

/** Enough files that the child is still sending them when the first is attached. */
const LOTS = 8

/**
 * Kills the apply child once it has attached some of a round's files, and has **Try again** send
 * the rest. Each record must end with one file, whichever request the crash cut short.
 */
export async function crashedFiles(
  tools: RoundTools,
  part: string,
  { runnerPid, system = processes }: { runnerPid: number; system?: Processes },
) {
  const { app, report, users } = tools
  const batch = await stockBatch(tools, part, { title: 'files cut short', lots: LOTS })
  const runId = await approve(app, batch)
  await command(app, runId, 'start')

  let killed = false
  const cut = await until(
    'the provenance files ending',
    async () => {
      const run = await readRun(app, runId)
      if (!killed && partlySent(run)) {
        const child = applyChild(await system.list(), runnerPid)
        if (child) {
          system.kill(child)
          killed = true
        }
      }
      return run
    },
    (run) => isSettled(run) && filesEnded(run),
    { forMs: 300_000, everyMs: 20 },
  )
  checkRun(report, cut, stockEffects(LOTS))
  const { ended, attached = 0, total = 0 } = cut.record_files ?? {}
  if (!killed || ended !== 'interrupted' || attached >= total) {
    const seen = `killed: ${killed}, ended: ${ended}, ${attached} of ${total} attached`
    report.notChecked('a round whose files a crash cut short', `the crash missed them (${seen})`)
    return
  }
  report.check('the round says its files were interrupted', 'interrupted', ended)
  report.note('files attached before the crash', `${attached} of ${total}`)

  await command(app, runId, 'attach-record-files')
  const done = await until('Try again ending', () => readRun(app, runId), filesEnded)
  report.check('Try again wrote nothing else', LOTS, effectsOf(done, 'create_stock').length)
  await checkProvenance(report, users, done)
}

function partlySent({ record_files: files }: ManualRunDto) {
  return files?.state === 'sending' && files.attached > 0 && files.attached < files.total
}
