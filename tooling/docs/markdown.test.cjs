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

test('hard breaks separate words while inline formatting inside cells keeps words together', () => {
  assert.equal(parse('one  \ntwo').words, 2)
  assert.equal(parse('one\\\ntwo').words, 2)
  assert.equal(parse('| first | last |\n| --- | --- |\n| foo**bar** | a<br>b |').words, 5)
})

test('embedded HTML contributes visible text, active destinations and anchors only', () => {
  const doc = parse(
    '<p id="one">Two <b>visible</b> words</p><p><a href="b.md">Link</a><img src="i.png" alt="diagram"></p><!-- hidden -->',
  )
  assert.equal(doc.words, 5)
  assert.ok(doc.anchors.has('one'))
  assert.deepEqual(
    doc.links.map((link) => link.url),
    ['b.md', 'i.png'],
  )
})
