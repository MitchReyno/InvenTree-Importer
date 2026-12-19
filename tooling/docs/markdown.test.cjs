const assert = require('node:assert/strict')
const test = require('node:test')
const { parse, resolveLink } = require('./markdown.cjs')

test('count visible words once, retain duplicate headings and explicit anchors', () => {
  const doc = parse(
    '# A **test**\n\n## A test\n\n<a id="legacy"></a>\n\n[read me][ref] and `two words`\n\n[ref]: sibling.md#a-test-1\n\n```\nexample body\n```',
  )
  assert.deepEqual([...doc.anchors], ['a-test', 'a-test-1', 'legacy'])
  assert.equal(doc.words, 9)
  assert.equal(doc.examples, 2)
  assert.deepEqual(
    doc.links.map((l) => l.url),
    ['sibling.md#a-test-1'],
  )
})
test('decode fragments, do not follow non-local links or escape the checkout', () => {
  assert.deepEqual(resolveLink('a/b.md', '../foo%20bar.md?raw#%C3%A8'), {
    path: 'foo bar.md',
    anchor: 'è',
  })
  assert.equal(resolveLink('a.md', 'https://example.org'), null)
  for (const url of ['../outside.md', '%2e%2e/foo', '%xx', 'file:///private/file']) {
    assert.throws(() => resolveLink('a.md', url))
  }
})
