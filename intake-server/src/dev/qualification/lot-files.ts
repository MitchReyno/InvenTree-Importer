import sharp from 'sharp'
import type {
  MediaEditDto,
  MediaLitViewRecipeDto,
  MediaReceiptDto,
  MediaSnapshotDto,
} from '@invimport/contracts'
import { atRevision, type AppApi } from './app-api.ts'
import { sha256 } from '#/digest.ts'
import { until } from './wait.ts'

/** The versions confirmed for InvenTree: a crop of each photo, and the PDF itself. */
export interface ChosenVersions {
  partImage?: string
  stockImage: string
  datasheet?: string
}

/** Puts a round's photos and PDF in its batch and confirms them, as the operator does. */
export interface LotFiles {
  images(batchId: string, lotId: string, partImage: boolean): Promise<ChosenVersions>
  /** The PDF the lot's Part gets as its datasheet. Resolves with its version. */
  datasheet(batchId: string, lotId: string, partId: string): Promise<string>
}

/** `stamp` keeps this run's files apart from any other's. */
export function lotFiles(app: AppApi, stamp: string): LotFiles {
  let made = 0

  const media = (batchId: string) => app.get<MediaSnapshotDto>(`/batches/${batchId}/media`)

  const command = (batchId: string, change: MediaEditDto['change']) =>
    atRevision(
      () => media(batchId),
      async (expected_revision) => {
        await app.send(`/batches/${batchId}/media/commands`, { expected_revision, change })
      },
    )

  /** An original of the batch once it is decoded, linked to the lot. */
  async function original(batchId: string, lotId: string, label: string, bytes: Buffer) {
    const receipt = await atRevision(
      () => media(batchId),
      (revision) => app.upload<MediaReceiptDto>(batchId, revision, label, bytes),
    )
    const { version } = await until(
      `${label} being decoded`,
      async () => {
        const { evidence } = await media(batchId)
        const found = evidence.find(({ id }) => id === receipt.evidence_id)
        return { version: found?.versions.find(({ id }) => id === receipt.version.id) }
      },
      (read) => read.version !== undefined && read.version.state !== 'queued',
    )
    if (version!.state !== 'ready') {
      throw new Error(`${label} was not decoded: ${version!.state}`)
    }
    const link = { evidence_id: receipt.evidence_id, subject_id: lotId, linked: true }
    await command(batchId, { kind: 'link', ...link })
    return version!
  }

  async function photo(batchId: string, lotId: string): Promise<MediaLitViewRecipeDto> {
    made += 1
    const version = await original(
      batchId,
      lotId,
      `Photo ${made}`,
      await picture(`${stamp} ${made}`),
    )
    const [page] = version.pages
    return {
      version: 'bench-intake-view/2',
      source_version_id: version.id,
      source_digest: version.digest,
      page: 1,
      page_width: page!.width,
      page_height: page!.height,
      view: {
        region: { x: 0, y: 0, width: page!.width, height: page!.height },
        quarter_turns: 0,
        straighten_millidegrees: 0,
      },
      light: {
        white_balance: false,
        contrast_clip_permille: null,
        gamma_thousandths: null,
        sharpen: false,
      },
    }
  }

  return {
    async images(batchId, lotId, partImage) {
      const part_image = partImage ? await photo(batchId, lotId) : null
      const stock_images = [await photo(batchId, lotId)]
      await command(batchId, { kind: 'select_images', subject_id: lotId, part_image, stock_images })
      const crops = await until(
        'the crops being made',
        async () => (await media(batchId)).derivations,
        (made) => made.length > 0 && made.every(({ state }) => state !== 'queued'),
      )

      const cropOf = (photo: MediaLitViewRecipeDto) => {
        const crop = crops.find((each) => each.recipe.source_version_id === photo.source_version_id)
        if (!crop?.version_id) {
          throw new Error(`a crop was not made: ${crop?.state ?? 'none'}`)
        }
        return crop.version_id
      }

      return {
        partImage: part_image ? cropOf(part_image) : undefined,
        stockImage: cropOf(stock_images[0]!),
      }
    },
    async datasheet(batchId, lotId, partId) {
      made += 1
      const version = await original(
        batchId,
        lotId,
        `Datasheet ${made}`,
        onePagePdf(`${stamp} ${made}`),
      )
      await command(batchId, {
        kind: 'select_attachment',
        subject_id: partId,
        mode: 'selected',
        version_id: version.id,
        destination: 'part_attachment',
      })
      return version.id
    },
  }
}

/** A plain picture in a colour of the label's own. */
export function picture(label: string) {
  const [r, g, b] = sha256(label)
  const background = { r: r!, g: g!, b: b! }
  return sharp({ create: { width: 640, height: 480, channels: 3, background } })
    .png()
    .toBuffer()
}

/** One page saying which it is. */
export function onePagePdf(label: string) {
  const text = `BT /F1 24 Tf 60 700 Td (Qualification datasheet ${label}) Tj ET\n`
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${text.length} >>\nstream\n${text}endstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let bytes = '%PDF-1.7\n'
  const offsets = objects.map((object, index) => {
    const offset = bytes.length
    bytes += `${index + 1} 0 obj\n${object}\nendobj\n`
    return `${String(offset).padStart(10, '0')} 00000 n \n`
  })
  const table = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join('')}`
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n`
  return Buffer.from(`${bytes}${table}${trailer}startxref\n${bytes.length}\n%%EOF\n`, 'latin1')
}
