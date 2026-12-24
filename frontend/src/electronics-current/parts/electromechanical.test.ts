import type { Mesh, Object3D } from 'three'
import { afterEach, expect, test } from 'vitest'
import { createOutlineKit, type OutlineKit } from '../outline-kit'
import type { PartBuilder } from '../part-model'
import { electromechanicalBuilders, isFlick, stepSpring } from './electromechanical'

const kits: OutlineKit[] = []

afterEach(() => {
  kits.splice(0).forEach((kit) => kit.dispose())
})

const FRAME = 1 / 60
/** A pointer moving fast enough and close enough to flick a part. */
const FLICK = [1, 400] as const

function build(builder: PartBuilder, value = 0.4) {
  const kit = createOutlineKit()
  kits.push(kit)
  const part = builder({ kit, random: () => value })

  /** Runs the part for some seconds of frames. */
  function run(from: number, seconds: number, seed = 0) {
    for (let frame = 0; frame < seconds * 60; frame += 1) {
      part.animate!(from + frame * FRAME, FRAME, seed)
    }
  }

  return { part, run }
}

test('a spring settles on its target', () => {
  const spring = { value: 1, velocity: 0 }
  for (let frame = 0; frame < 180; frame += 1) {
    stepSpring(spring, 0, 120, 6, FRAME)
  }
  expect(spring.value).toBeCloseTo(0, 2)
  expect(spring.velocity).toBeCloseTo(0, 1)
})

test.each([
  ['fast and near', 1, 400, true],
  ['too slow', 1, 150, false],
  ['too far', 0.25, 400, false],
])('a pointer that is %s is a flick: %s', (_case, influence, speed, flick) => {
  expect(isFlick(influence, speed)).toBe(flick)
})

test('a potentiometer’s shaft sweeps back and forth by itself', () => {
  const { part } = build(electromechanicalBuilders.potentiometer)
  const shaft = part.group.children.find((child) => child.type === 'Group')!

  const at = (time: number) => {
    part.animate!(time, FRAME, 0)

    return shaft.rotation.z
  }

  expect(at(0)).toBe(0)
  expect(at(Math.PI / 2 / 0.45)).toBeCloseTo(2.4)
  expect(at((3 * Math.PI) / 2 / 0.45)).toBeCloseTo(-2.4)
})

test('a button’s plunger goes down on a flick and comes back up', () => {
  const { part, run } = build(electromechanicalBuilders.tactileButton)
  const plunger = part.group.children[2]
  part.react!(0.1, 400, 1)
  run(1, 0.1)
  expect(plunger.position.y).toBeCloseTo(0.88)

  part.react!(...FLICK, 1)
  run(1, 0.1)
  expect(plunger.position.y).toBeLessThan(0.8)
  expect(plunger.position.y).toBeGreaterThanOrEqual(0.58 - 1e-9)
  run(1.1, 3)
  expect(plunger.position.y).toBeCloseTo(0.88, 2)
})

/** The switch's lever, the one part of it that turns. */
const lever = (group: Object3D) => group.children.find((child) => child.type === 'Group')!

test('a toggle snaps over on a flick, but not again straight away', () => {
  const { part, run } = build(electromechanicalBuilders.toggleSwitch)
  run(0, 1)
  expect(lever(part.group).rotation.z).toBeCloseTo(0.42, 2)
  part.react!(...FLICK, 1)
  part.react!(...FLICK, 1.3)
  run(1, 2)
  expect(lever(part.group).rotation.z).toBeCloseTo(-0.42, 2)
  part.react!(...FLICK, 3)
  run(3, 0.9)
  expect(lever(part.group).rotation.z).toBeCloseTo(0.42, 2)
})

test('a toggle also turns over by itself every four seconds', () => {
  const { part, run } = build(electromechanicalBuilders.toggleSwitch)
  run(0, 3.9)
  expect(lever(part.group).rotation.z).toBeCloseTo(0.42, 2)
  run(4, 3.9)
  expect(lever(part.group).rotation.z).toBeCloseTo(-0.42, 2)
})

/** Which of a DIP switch's sliders are on, once they have finished moving. */
const slidersOn = (group: Object3D) =>
  group.children
    .filter((child): child is Mesh => Math.abs(child.position.y - 0.58) < 1e-9)
    .map((slider) => Math.round(slider.position.z * 10))

test('a flick moves one DIP slider and maybe its neighbour', () => {
  const { part, run } = build(electromechanicalBuilders.dipSwitch)
  run(0, 1)
  expect(slidersOn(part.group)).toEqual([-3, -3, -3, -3])
  part.react!(...FLICK, 1)
  part.react!(...FLICK, 1.2)
  run(0, 1)
  // The random value picks the second of four, and its neighbour with it.
  expect(slidersOn(part.group)).toEqual([-3, 3, 3, -3])
})

test('a DIP slider also flips by itself now and then', () => {
  const { part, run } = build(electromechanicalBuilders.dipSwitch)
  run(0, 1.3)
  expect(slidersOn(part.group)).toEqual([-3, -3, -3, -3])
  run(1.4, 1)
  expect(slidersOn(part.group).filter((place) => place === 3)).toHaveLength(1)
})
