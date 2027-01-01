import sharp from 'sharp'
import { viewLayout } from '@invimport/contracts/media'
import {
  checkedGridInput,
  checkedLogoMatchInput,
  checkedPreviewInput,
  MEDIA_TOOLCHAIN,
  type GridInput,
  type GridResult,
  type LogoMatchInput,
  type LogoMatchResult,
  type PreviewInput,
  type PreviewResult,
} from '@invimport/media-decoder/protocol'
import type { SessionImageOperations } from '#/agents/tools/image-tools.service.ts'

const pngCache = new Map<string, Promise<Buffer>>()

function cachedPng(width: number, height: number): Promise<Buffer> {
  const key = `${width}x${height}`
  let pending = pngCache.get(key)
  if (!pending) {
    pending = sharp({
      create: { width, height, channels: 3, background: '#406080' },
    })
      .png({ compressionLevel: 1 })
      .toBuffer()
    pngCache.set(key, pending)
  }
  return pending
}

function regionFits(
  region: { x: number; y: number; width: number; height: number },
  width: number,
  height: number,
) {
  return (
    region.x >= 0 &&
    region.y >= 0 &&
    region.width >= 1 &&
    region.height >= 1 &&
    region.x + region.width <= width &&
    region.y + region.height <= height
  )
}

const NICE_STEPS = [5, 10, 20, 25, 50, 100, 200, 250, 500, 1000]
const LINES_ACROSS = 18
const OVERVIEW_SPAN_FACTOR = 1.6

function niceStep(span: number) {
  const raw = span / LINES_ACROSS
  return NICE_STEPS.find((step) => step >= raw) ?? NICE_STEPS.at(-1)!
}

function multiples(from: number, to: number, every: number) {
  const values: number[] = []
  for (let value = (Math.floor(from / every) + 1) * every; value < to; value += every) {
    values.push(value)
  }
  return values
}

function clippedRegion(input: GridInput) {
  const requested = input.region ?? { x: 0, y: 0, width: input.width, height: input.height }
  const x0 = Math.max(0, requested.x)
  const y0 = Math.max(0, requested.y)
  const x1 = Math.min(input.width, requested.x + requested.width)
  const y1 = Math.min(input.height, requested.y + requested.height)
  if (x1 <= x0 || y1 <= y0) {
    return null
  }
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
}

/**
 * In-process `SessionImageOperations` fake for tests whose claim is tool rules, budgets, citations
 * or session coordination rather than pixel rendering. Validates inputs with the real protocol checks,
 * returns fixed valid PNGs within budget and records each call kind.
 */
export function fakeImageOperations(calls: string[] = []): SessionImageOperations {
  return {
    grid: async (input: GridInput): Promise<GridResult> => {
      calls.push('grid')
      checkedGridInput(input)
      const region = clippedRegion(input)
      if (!region) {
        return { state: 'malformed', toolchain: MEDIA_TOOLCHAIN }
      }
      const width = input.preview_width
      const scale = width / region.width
      const height = Math.max(1, Math.round(region.height * scale))
      const span = Math.max(region.width, region.height) * (input.region ? 1 : OVERVIEW_SPAN_FACTOR)
      const step = input.step ?? niceStep(span)
      const bytes = await cachedPng(width, height)
      return {
        state: 'ready',
        toolchain: MEDIA_TOOLCHAIN,
        image: { width, height, bytes },
        region,
        scale,
        step,
        x_labels: multiples(region.x, region.x + region.width, step),
        y_labels: multiples(region.y, region.y + region.height, step),
        boxes: input.boxes.map((entry) => ({
          name: entry.name,
          drawn_label: entry.name,
          box: entry.box,
          aspect: entry.box.width / entry.box.height,
          margins: null,
          clips: false,
          off_centre: [],
        })),
      }
    },
    preview: async (input: PreviewInput): Promise<PreviewResult> => {
      calls.push('preview')
      checkedPreviewInput(input)
      const crops: Extract<PreviewResult, { state: 'ready' }>['crops'] = []
      for (const crop of input.crops) {
        const page = input.pages[crop.page]
        if (
          !page ||
          crop.recipe.source_version_id !== page.source_version_id ||
          crop.recipe.source_digest !== page.source_digest ||
          crop.recipe.page !== page.page ||
          crop.recipe.page_width !== page.width ||
          crop.recipe.page_height !== page.height
        ) {
          return { state: 'malformed', toolchain: MEDIA_TOOLCHAIN }
        }
        let layout: ReturnType<typeof viewLayout>
        try {
          layout = viewLayout(crop.recipe, 'full')
        } catch {
          return { state: 'malformed', toolchain: MEDIA_TOOLCHAIN }
        }
        crops.push({
          state: 'rendered',
          label: crop.label,
          width: layout.width,
          height: layout.height,
          flags: [],
          white_balance_gains: null,
        })
      }
      const bytes = await cachedPng(360, 360)
      return {
        state: 'ready',
        toolchain: MEDIA_TOOLCHAIN,
        montage: { width: 360, height: 360, bytes },
        crops,
      }
    },
    logo: async (input: LogoMatchInput): Promise<LogoMatchResult> => {
      calls.push('logo')
      checkedLogoMatchInput(input)
      if (!regionFits(input.view.region, input.width, input.height)) {
        return { state: 'malformed', toolchain: MEDIA_TOOLCHAIN }
      }
      const bytes = await cachedPng(256, 256)
      return {
        state: 'ready',
        toolchain: MEDIA_TOOLCHAIN,
        sheet: { width: 256, height: 256, bytes },
        candidates: [],
      }
    },
  }
}
