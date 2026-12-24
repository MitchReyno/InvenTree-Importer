import { Group } from 'three'
import { expect, test } from 'vitest'
import { createPart } from './part-model'

test('a part drifts plainly unless its builder says otherwise', () => {
  const group = new Group()
  expect(createPart(group)).toMatchObject({
    group,
    scale: 1,
    layFlat: false,
    facesViewer: false,
    animate: undefined,
  })

  const animate = () => undefined

  expect(createPart(group, { scale: 0.85, layFlat: true, animate })).toMatchObject({
    scale: 0.85,
    layFlat: true,
    animate,
  })
})
