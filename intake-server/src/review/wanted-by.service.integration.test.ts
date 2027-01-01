import { assert, describe, test, type TestContext } from 'vitest'
import type { CompanyPartChoiceDto, ManualRunDto } from '@invimport/contracts'
import { randomUUID } from 'node:crypto'
import { existingPartChangeKey } from '#/execution/effects/existing-part-changes.ts'
import { dismissDuplicateParts, snapshotOf } from '#test/support/batch-routes.ts'
import { previewedCommands } from '#test/support/previewed-commands.ts'
import { FULL_DATASHEET_COMMENT } from '@invimport/contracts/media'
import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import { stockAttachmentKey } from '#/execution/effects/stock-steps.ts'
import { runs } from '@invimport/test-kit'
import { useSystemClock } from '#test/support/clocks.ts'
import { generator } from '#test/support/continuation.ts'
import { PART_144 } from '#test/support/existing-part-batch.ts'
import { loseSends } from '#test/support/losing-rounds.ts'
import { releasedBatch } from '#test/support/released-batch.ts'
import { REFUSED_PRICE } from '#test/support/rounds.ts'
import {
  confirmImages,
  crops,
  seedCrop,
  seedOriginal,
  seedPages,
} from '#test/support/stage-images.ts'
import { selectAttachment, selectDatasheet } from '#test/support/stage-preparation.ts'

useSystemClock()

const FILES = ['part_attachment', 'manufacturer_datasheet', 'stock_attachment']
const LOST = [...FILES, 'add_supplier_part']

/**
 * A plan's file steps and its supplier parts, by what each sends where. A Part's file is the same whatever it is labelled,
 * as for a claim, and a manufacturer part's is not.
 */
function fileSteps(plan: EffectsPlan) {
  const photos = new Map(
    plan.attachments.map((file) => [stockAttachmentKey(file.artifactKey), file.blobDigest]),
  )
  const suppliers = (plan.existingPartChanges ?? []).flatMap((change) => {
    if (change.kind !== 'add_supplier_part') {
      return []
    }
    const maker = change.manufacturerPart ? 'of a maker' : 'alone'
    return [[existingPartChangeKey(change), `add_supplier_part ${change.sku} ${maker}`] as const]
  })
  const files = plan.effects
    .filter(({ kind }) => FILES.includes(kind))
    .map(({ operationKey, kind, input }) => {
      const label = kind === 'manufacturer_datasheet' ? input.comment : ''
      const digest = photos.get(operationKey) ?? input.blob_sha256
      return [operationKey, `${kind} ${label} ${digest}`] as const
    })
  return new Map([...files, ...suppliers])
}

/** Two lots of one Part that chose every kind of file, and ways to choose again for each. */
async function filesBatch(t: TestContext) {
  const batch = await releasedBatch(t)
  const { fixture, batchId, a, b, accepted, companyPart, company, price } = batch
  const book = await seedOriginal(fixture, batchId, 'application/pdf')
  const pdfs = {
    pages: await seedPages(fixture, batchId, book),
    'other pages': await seedPages(fixture, batchId, book, 7),
    'a picture of a page': { version: await seedCrop(fixture, batchId, book) },
    book,
    'another book': await seedOriginal(fixture, batchId, 'application/pdf'),
    none: 'unset' as const,
  }
  const yageo = { company: await company(PART_144.maker), number: 'MPN-1' }
  const photos = new Map<string, string[]>()
  const makers = new Map<string, CompanyPartChoiceDto | null>()

  const maker = async (lot: string, choice: CompanyPartChoiceDto | null) => {
    const base = makers.get(lot) ?? null
    makers.set(lot, choice)
    await accepted(companyPart('manufacturer', choice, { lot_id: lot, base }))
  }
  const choosePhotos = (lot: string, which: number[]) =>
    confirmImages(
      fixture,
      batchId,
      lot,
      null,
      which.map((index) => photos.get(lot)![index]!),
    )
  const file = (lot: string, index: number | null) =>
    selectAttachment(
      fixture,
      batchId,
      { kind: 'lot', id: lot },
      index === null ? 'unset' : { version: photos.get(lot)![index]! },
    )

  for (const lot of [a, b]) {
    photos.set(lot, await crops(fixture, batchId, lot, 2))
    await choosePhotos(lot, [0, 1])
    await price(REFUSED_PRICE, lot)
  }
  await selectDatasheet(fixture, batchId, a, pdfs.pages)
  await maker(a, yageo)
  const mouser = { company: await company(PART_144.supplier), number: 'SKU-1' }
  await accepted(companyPart('supplier', mouser))

  /** The lot goes to a Part of the batch's own that is the same one in InvenTree, with no file yet. */
  const move = async (lot: string) => {
    const { lots, parts, revision } = await snapshotOf(fixture, batchId)
    const subjectOf = (all: typeof lots) => all.find(({ id }) => id === lot)!.part_subject_id
    const { choice } = parts.find(({ id }) => id === subjectOf(lots))!
    await previewedCommands(fixture.db.pool, fixture.config).restructure(batchId, randomUUID(), {
      expected_revision: revision,
      change: {
        kind: 'move_lots',
        lot_ids: [lot],
        destination: { kind: 'new', label: `Part ${revision}` },
      },
    })
    const now = subjectOf((await snapshotOf(fixture, batchId)).lots)
    await accepted({ kind: 'part', id: now, choice })
    await batch.decide(lot)
  }

  const names = Object.keys(pdfs) as (keyof typeof pdfs)[]
  const choosePdf = async (name: keyof typeof pdfs) => {
    await selectDatasheet(fixture, batchId, a, pdfs[name])
    return `Part has ${name}`
  }

  /** One change of mind, by its name. */
  const change = async (random: ReturnType<typeof generator>) => {
    const lot = random.pick([a, b])!
    const who = lot === a ? 'A' : 'B'
    switch (random.pick(['pdf', 'maker', 'photos', 'file', 'move'] as const)!) {
      case 'pdf': {
        return choosePdf(random.pick(names)!)
      }
      case 'maker': {
        const chosen = makers.get(lot) ? null : yageo
        await maker(lot, chosen)
        return `${who} ${chosen ? 'chose' : 'cleared'} the manufacturer part`
      }
      case 'move': {
        await move(lot)
        return `${who} moved to a Part of its own`
      }
      case 'photos': {
        const which = random.pick([[0], [1], [0, 1]])!
        await choosePhotos(lot, which)
        return `${who} has photos ${which.join()}`
      }
      case 'file': {
        const index = random.pick([0, 1, null])!
        await file(lot, index)
        return `${who} has file ${index}`
      }
    }
  }
  return { ...batch, change, choosePdf, move }
}

describe('wanted-by.service', () => {
  // The rule: a step can go again for a lot just when preparing that lot now would send it. Only a
  // whole document may be offered without being sent (#1859).
  for (let seed = 1; seed <= runs('intake/wanted-files'); seed += 1) {
    test(`a step is offered to a lot when preparing it would send that one, seed ${seed}`, async (t) => {
      const batch = await filesBatch(t)
      const { fixture, batchId, a, b, change, choosePdf, move, plan, prepared } = batch
      const random = generator(seed)
      const lose = async () => {
        const preview = await prepared([a, b])
        const runId = await batch.approved(preview)
        await loseSends(fixture.db.pool, batch, runId, (kind) => LOST.includes(kind))
        return { runId, steps: fileSteps(await plan(preview)) }
      }
      const sends = async (lot: string) =>
        new Set(fileSteps(await plan(await prepared([lot]))).values())

      // The first round adds the manufacturer part, so the second has one InvenTree has.
      await lose()
      const { runId, steps } = await lose()
      assert.sameMembers([...new Set([...steps.values()].map((name) => name.split(' ')[0]))], LOST)
      const history: string[] = []
      // Each seed first swaps the pages for a picture of one, which brings no document. Then the lot
      // leaves the Part that has the pages for one with no file.
      const first = [
        () => choosePdf('a picture of a page'),
        () => choosePdf('pages'),
        async () => {
          await move(a)
          return 'A moved to a Part of its own'
        },
      ]
      for (let step = 0; step < 5; step += 1) {
        history.push(await (first[step] ?? (() => change(random)))())
        await dismissDuplicateParts(fixture, batchId, [a, b])
        const { value } = await fixture.http(`/runs/${runId}`)
        const results = (value as ManualRunDto).supported_effects!
        for (const lot of [a, b]) {
          const sent = await sends(lot)
          for (const [key, name] of steps) {
            const result = results.find(({ operation_key }) => operation_key === key)!
            const said = `seed ${seed}: ${history.join('; ')}: ${name} for ${lot === a ? 'A' : 'B'}`
            const isNamed = Boolean(result.wanted_by?.includes(lot))
            const isOffered = isNamed && Boolean(result.may_prepare_again)
            if (!name.includes(FULL_DATASHEET_COMMENT) || sent.has(name)) {
              assert.strictEqual(isOffered, sent.has(name), said)
            }
          }
        }
      }
    })
  }
})
