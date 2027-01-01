// Records with distinct shapes for record-edit tests; every other pk keeps the defaults.
const CATEGORY_NAMES: Record<string, string> = { '82': 'Capacitors' }
const TEMPLATE_NAMES: Record<string, string> = { '202': 'Resistor type' }
const CATEGORY_PARAMETERS: Record<string, { category: string; template: string }> = {
  '311': { category: '81', template: '202' },
  '312': { category: '82', template: '201' },
  '313': { category: '82', template: '202' },
}
const COMPANY_ROLES: Record<string, { is_manufacturer: boolean; is_supplier: boolean }> = {
  '601': { is_manufacturer: true, is_supplier: false },
  '602': { is_manufacturer: false, is_supplier: true },
}

/**
 * Names the detail reads give records no test seeded. The `/5` lists don't hold those records, so
 * the `/5` creates refuse to say whether such a name is free.
 */
export const UNSEEDED_NAMES = {
  category: ['Resistors', ...Object.values(CATEGORY_NAMES)],
  template: ['Resistance', ...Object.values(TEMPLATE_NAMES)],
  company: /^Company [1-9][0-9]*$/,
}

/** What a catalogue detail read answers for a record no test seeded. */
export function unseededCatalogue(family: string, pk: string): Record<string, unknown> {
  if (family === 'part/category') {
    const name = CATEGORY_NAMES[pk] ?? 'Resistors'
    return { pk, name, description: '', parent: null, pathstring: name, structural: false }
  }
  if (family === 'parameter/template') {
    const name = TEMPLATE_NAMES[pk] ?? 'Resistance'
    // The rules `template_create_plain.json` recorded for a template that restricts nothing.
    const rules = { units: '', choices: '', checkbox: false, selectionlist: null }
    return { pk, name, model_type: 'part.part', enabled: true, ...rules }
  }
  if (family === 'part/category/parameters') {
    const link = CATEGORY_PARAMETERS[pk] ?? { category: '81', template: '201' }
    return { pk, ...link, default_value: '' }
  }
  const roles = COMPANY_ROLES[pk] ?? { is_manufacturer: true, is_supplier: true }
  return { pk, name: `Company ${pk}`, ...roles }
}
