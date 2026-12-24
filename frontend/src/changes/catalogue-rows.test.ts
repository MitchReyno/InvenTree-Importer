import { describe, expect, it } from 'vitest'
import type { PreparationNodeDto } from '@invimport/contracts'
import {
  DRAFTS,
  NODE_KEYS,
  catalogueNodes,
  cataloguePreview,
} from '#/components/changes/fixtures/catalogue-round'
import { byType, categoryTree, flatten, type TreeItem } from './model'
import { draftIdOf, withCatalogueDetails } from './catalogue-rows'

const rows = withCatalogueDetails(catalogueNodes, cataloguePreview)

const detailOf = (label: string, nodes = rows) => nodes.find((node) => node.label === label)?.detail

const withNode = (key: string, value: Partial<PreparationNodeDto>) =>
  catalogueNodes.map((node) => (node.key === key ? { ...node, ...value } : node))

describe('new catalogue records’ rows', () => {
  it('say where a category goes and whether that is new too', () => {
    expect(detailOf('Memory')).toBe('Under Integrated circuits')
    expect(detailOf('EPROM')).toBe('Under Memory (new)')
    const alone = withNode(NODE_KEYS.memory, { parent_key: null })
    expect(detailOf('Memory', withCatalogueDetails(alone, cataloguePreview))).toBe('Top level')
  })

  it('say which of the records a link joins are new too', () => {
    expect(detailOf('Access time in EPROM')).toBe('Its parameter and category are new too')
    expect(detailOf('Supply voltage in EPROM')).toBe('Its category is new too')
    const joined = catalogueNodes.map((node) =>
      node.label === 'EPROM' || node.label === 'Access time'
        ? { ...node, state: 'exists' as const }
        : node,
    )
    expect(
      detailOf('Access time in EPROM', withCatalogueDetails(joined, cataloguePreview)),
    ).toBeFalsy()
  })

  it('keep a template’s units, choices and checkbox', () => {
    expect(detailOf('Access time')).toBe('Units: ns')
    expect(detailOf('Grade')).toBe('Choices: Commercial, Industrial, Military')
    expect(detailOf('Windowed')).toBe('Checkbox')
  })

  it('note a name InvenTree has in another case on that record’s row only', () => {
    const noted = rows.filter((node) => node.detail?.includes('differs only in case'))
    expect(noted.map((node) => [node.label, node.detail])).toEqual([
      ['SEEQ', 'InvenTree already has “Seeq”, which differs only in case'],
    ])
  })

  it('leave a label a link’s records can’t be read from, and existing records, as they are', () => {
    const renamed = withNode(NODE_KEYS.supplyLink, { label: 'Supply voltage' })
    expect(detailOf('Supply voltage', withCatalogueDetails(renamed, cataloguePreview))).toBeNull()
    expect(detailOf('Integrated circuits')).toBeNull()
    expect(withCatalogueDetails(catalogueNodes, {})).toHaveLength(catalogueNodes.length)
  })

  it('name the draft of a new record, and none for an existing one', () => {
    expect(draftIdOf({ key: NODE_KEYS.maker })).toBe(DRAFTS.maker)
    expect(draftIdOf({ key: 'category:81' })).toBeNull()
  })
})

describe('new catalogue records in both views', () => {
  it('have a section each By type, before the records that use them', () => {
    expect(byType(rows).map(({ title, nodes }) => [title, nodes.length])).toEqual([
      ['Stock items', 1],
      ['Parts', 1],
      ['Categories', 3],
      ['Parameter templates', 3],
      ['Template links', 4],
      ['Companies', 2],
      ['Manufacturer parts', 1],
      ['Supplier parts', 1],
      ['Parameters', 4],
      ['Locations', 1],
    ])
  })

  it('nest under their categories, with new templates and companies after them', () => {
    const outline = ({ node, children }: TreeItem): unknown =>
      children.length ? [node.label, children.map(outline)] : node.label

    const tree = categoryTree(rows)
    expect(tree.map(({ node }) => node.label)).toEqual([
      'Integrated circuits',
      'Access time',
      'Grade',
      'Windowed',
      'SEEQ',
    ])
    expect(tree[0].children.map(outline)).toEqual([
      [
        'Memory',
        [
          [
            'EPROM',
            [
              'Access time in EPROM',
              'Grade in EPROM',
              'Windowed in EPROM',
              'Supply voltage in EPROM',
              [
                '27C256 EPROM',
                [
                  'Access time: 150 ns',
                  'Grade: Commercial',
                  'Windowed: True',
                  'Supply voltage: 5 V',
                  'DQ27C256-15 · SEEQ',
                  'DS-27C256 · DigiKey',
                  '27C256 EPROMs (tube) · 12 · Drawer 43',
                ],
              ],
            ],
          ],
        ],
      ],
    ])
    // Every new record is in the tree; only the existing supplier and location are left out.
    expect(flatten(tree)).toHaveLength(rows.length - 2)
  })
})
