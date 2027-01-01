import { assert, describe, test, type TestContext } from 'vitest'
import type { CompanyPartChoiceDto, ManualRunDto } from '@invimport/contracts'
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

/**
 * A plan's file steps, by what each sends where. A Part's file is the same whatever it is labelled,
 * as for a claim, and a manufacturer part's is not.
 */
function fileSteps(plan: EffectsPlan) {
  const photos = new Map(
    plan.attachments.map((file) => [stockAttachmentKey(file.artifactKey), file.blobDigest]),
  )
  return new Map(
    plan.effects
      .filter(({ kind }) => FILES.includes(kind))
      .map(({ operationKey, kind, input }) => {
        const label = kind === 'manufacturer_datasheet' ? input.comment : ''
        const digest = photos.get(operationKey) ?? input.blob_sha256
        return [operationKey, `${kind} ${label} ${digest}`]
      }),
  )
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

  const names = Object.keys(pdfs) as (keyof typeof pdfs)[]
  const choosePdf = async (name: keyof typeof pdfs) => {
    await selectDatasheet(fixture, batchId, a, pdfs[name])
    return `Part has ${name}`
  }

  /** One change of mind, by its name. */
  const change = async (random: ReturnType<typeof generator>) => {
    const lot = random.pick([a, b])!
    const who = lot === a ? 'A' : 'B'
    switch (random.pick(['pdf', 'maker', 'photos', 'file'] as const)!) {
      case 'pdf': {
        return choosePdf(random.pick(names)!)
      }
      case 'maker': {
        const chosen = makers.get(lot) ? null : yageo
        await maker(lot, chosen)
        return `${who} ${chosen ? 'chose' : 'cleared'} the manufacturer part`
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
  return { ...batch, change, choosePdf }
}

describe('wanted-by.service', () => {
  // The rule for files: a lot wants what preparing it now would send. It may also want the whole
  // document of anything cut from one (#1859), and never less.
  for (let seed = 1; seed <= runs('intake/wanted-files'); seed += 1) {
    test(`a lot wants a file when preparing it would send that one, seed ${seed}`, async (t) => {
      const batch = await filesBatch(t)
      const { fixture, a, b, change, choosePdf, plan, prepared } = batch
      const random = generator(seed)
      const lose = async () => {
        const preview = await prepared([a, b])
        const runId = await batch.approved(preview)
        await loseSends(fixture.db.pool, batch, runId, (kind) => FILES.includes(kind))
        return { runId, steps: fileSteps(await plan(preview)) }
      }
      const sends = async (lot: string) =>
        new Set(fileSteps(await plan(await prepared([lot]))).values())

      // The first round adds the manufacturer part, so the second has one InvenTree has.
      await lose()
      const { runId, steps } = await lose()
      assert.sameMembers([...new Set([...steps.values()].map((name) => name.split(' ')[0]))], FILES)
      const history: string[] = []
      for (let step = 0; step < 5; step += 1) {
        // Each seed first swaps the pages for a picture of one, which brings no document.
        history.push(step ? await change(random) : await choosePdf('a picture of a page'))
        const { value } = await fixture.http(`/runs/${runId}`)
        const results = (value as ManualRunDto).supported_effects!
        for (const lot of [a, b]) {
          const sent = await sends(lot)
          for (const [key, name] of steps) {
            const result = results.find(({ operation_key }) => operation_key === key)!
            const said = `seed ${seed}: ${history.join('; ')}: ${name} for ${lot === a ? 'A' : 'B'}`
            const isWanted = Boolean(result.wanted_by?.includes(lot))
            if (!name.includes(FULL_DATASHEET_COMMENT) || sent.has(name)) {
              assert.strictEqual(isWanted, sent.has(name), said)
            }
          }
        }
      }
    })
  }
})
