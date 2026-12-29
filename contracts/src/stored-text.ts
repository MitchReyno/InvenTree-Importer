import type { CapturePartSpecDto } from './capture-catalogue.ts'

/**
 * Text as InvenTree 1.7.8 stores it (`CleanMixin.clean_string`, InvenTree/mixins.py): trimmed,
 * without control characters or direction marks. Only notes keep line breaks. A tab becomes
 * spaces, as the server would join the words around it. A no-break space becomes a plain one, and
 * lines lose their trailing spaces, which Markdown reads as a tag: the server refuses both.
 */
export function storedText(text: string, multiline = false) {
  const cleaned = text
    .replaceAll('\t', multiline ? '    ' : ' ')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e]/gu, '')
    .replaceAll('\u00a0', ' ')
  return (multiline ? cleaned.replace(/(?<! ) +\n/g, '\n') : cleaned.replaceAll('\n', '')).trim()
}

/** A new Part as a plan holds it. A description that holds nothing InvenTree keeps is left out. */
export function storedPartSpec<Spec extends CapturePartSpecDto>(spec: Spec): Spec {
  const { description: typed, manufacturer, supplier, ...rest } = spec
  const description = storedText(typed ?? '')
  return {
    ...rest,
    name: storedText(spec.name),
    ...(description ? { description } : {}),
    parameters: spec.parameters.map((item) => ({ ...item, value: storedText(item.value) })),
    manufacturer: manufacturer && { ...manufacturer, mpn: storedText(manufacturer.mpn) },
    supplier: supplier && { ...supplier, sku: storedText(supplier.sku) },
  } as Spec
}
