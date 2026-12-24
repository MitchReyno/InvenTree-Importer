import { Box3, Group, Mesh, Vector3, type BufferGeometry } from 'three'
import { afterEach, expect, test } from 'vitest'
import { createOutlineKit } from './outline-kit'
import {
  addDipLegs,
  at,
  axialLeads,
  bentLead,
  box,
  cylinder,
  leadJoint,
  pick,
  pinRing,
  radialLeads,
  sleeveStripe,
} from './shapes'

const kit = createOutlineKit('light')
afterEach(() => kit.dispose())

const bounds = (geometry: BufferGeometry) => {
  geometry.computeBoundingBox()

  return geometry.boundingBox!
}

/** A size or place, rounded past the drawing's own rounding. */
const rounded = (vector: Vector3) => vector.toArray().map((value) => Number(value.toFixed(2)) + 0)

const size = (geometry: BufferGeometry) => rounded(bounds(geometry).getSize(new Vector3()))

const extent = (group: Group) => new Box3().setFromObject(group)

test('boxes and cylinders are the size asked for, and are placed where asked', () => {
  expect(size(box(1, 2, 3))).toEqual([1, 2, 3])
  expect(size(cylinder(0.5, 4))).toEqual([1, 4, 1])
  expect(rounded(at(new Mesh(), 1, 2, 3).position)).toEqual([1, 2, 3])
})

test('a stripe goes only part of the way round', () => {
  expect(size(sleeveStripe(1, 2, Math.PI))).toEqual([1, 2, 2])
})

test('a pick reaches the first and the last', () => {
  const colours = ['red', 'green', 'blue']
  expect(pick(colours, () => 0)).toBe('red')
  expect(pick(colours, () => 0.999)).toBe('blue')
})

test('a bent lead runs between its two points', () => {
  const { min, max } = bounds(bentLead(kit, [0, 0], [3, 4], 0.01).geometry)
  expect(min.x).toBeCloseTo(0, 1)
  expect(min.y).toBeCloseTo(0, 1)
  expect(max.x).toBeCloseTo(3, 1)
  expect(max.y).toBeCloseTo(4, 1)
  expect(rounded(leadJoint(kit, 3, 4).position)).toEqual([3, 4, 0])
})

test('leads leave both ends of an axial part, and hang from a radial one', () => {
  const axial = new Group()
  axialLeads(kit, axial, 2)
  expect(axial.children.map((lead) => lead.position.y)).toEqual([2, -2])

  const radial = new Group()
  radialLeads(kit, radial, 0.5, 1, [2, 3])
  const { min, max } = extent(radial)
  expect(max.y).toBeCloseTo(1)
  // The longer lead marks the positive side.
  expect(min.y).toBeCloseTo(-2)
  expect(radial.children.map((lead) => lead.position.x)).toEqual([-0.5, 0.5])
})

test('a package has its legs in two even rows', () => {
  const group = new Group()
  addDipLegs(kit, group, 14, 1)
  // Each leg is a shoulder and a pin.
  expect(group.children).toHaveLength(28)
  const { min, max } = extent(group)
  expect(min.x).toBeCloseTo(-max.x)
  expect(min.z).toBeCloseTo(-max.z)
})

test('a ring of pins hangs below the base, evenly spaced', () => {
  const group = new Group()
  pinRing(kit, group, 8, 0.7, 0.05, 1.2)
  expect(group.children).toHaveLength(8)
  expect(extent(group).max.y).toBeCloseTo(0)
  expect(extent(group).min.y).toBeCloseTo(-1.2)
  group.children.forEach(({ position }, index) => {
    const angle = (index * Math.PI) / 4
    expect(position.x).toBeCloseTo(0.7 * Math.cos(angle))
    expect(position.z).toBeCloseTo(0.7 * Math.sin(angle))
  })
})
