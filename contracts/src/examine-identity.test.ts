import { assert, test } from 'vitest'
import { namesTheItem } from './examine-identity.ts'
import { examineFacts, examineIdentity } from './testing/index.ts'

test('an identity of markings alone does not name the item, and any other output does', () => {
  const reliance = examineIdentity().relies_on
  const markings = examineIdentity({
    relies_on: { ...reliance, fields: ['markings'] },
    candidates: [],
  })

  assert.isFalse(namesTheItem(markings))
  assert.isTrue(namesTheItem(examineIdentity()))
  assert.isTrue(namesTheItem({ ...markings, relies_on: reliance }))
  assert.isTrue(namesTheItem({ ...markings, undetermined: { mpn: { why: 'Worn off.' } } }))
  assert.isTrue(namesTheItem(examineFacts()))
})
