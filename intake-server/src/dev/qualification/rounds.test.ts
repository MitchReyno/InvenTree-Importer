import { assert, describe, expect, test } from 'vitest'
import { qualificationWorld } from '#test/support/qualification-world.ts'
import { draftedTemplate, existingPartRound, newPartRound, plain } from './rounds.ts'

describe('rounds', () => {
  test('a new Part and then a change to it are read back, each check passing', async (t) => {
    const { tools, wrong, report } = qualificationWorld(t)
    const part = await newPartRound(tools)
    await existingPartRound(tools, part)
    assert.deepEqual(wrong(), [])
    assert.isAbove(report.findings().length, 40)
  })

  test('a file InvenTree changed is a failure for both rounds’ media', async (t) => {
    const { tools, wrong } = qualificationWorld(t, {}, { downloads: Buffer.from('other') })
    await newPartRound(tools)
    const names = wrong().map(([, name]) => name)
    for (const kind of [
      'part_attachment',
      'manufacturer_datasheet',
      'stock_attachment',
      'part_image',
    ]) {
      assert.include(names, `the ${kind} downloads with the approved bytes, as the reader`)
    }
  })

  test('a photo sent as it was uploaded, not as it was cropped, is a failure', async (t) => {
    const { tools, wrong } = qualificationWorld(t, { uncropped: true })
    await newPartRound(tools)
    assert.deepEqual(
      wrong().map(([, name]) => name),
      ['stock_attachment', 'part_image'].flatMap((kind) =>
        ['writer', 'reader'].map(
          (who) => `the ${kind} downloads with the approved bytes, as the ${who}`,
        ),
      ),
    )
  })

  test('lots are prepared again while Match and the decoder are still working', async (t) => {
    const { tools, simulated } = qualificationWorld(t, { blocked: [['image_not_ready'], ['x']] })
    await newPartRound(tools)
    const tries = simulated.requests.filter(({ path }) => path.endsWith('/preparations'))
    assert.strictEqual(tries.length, 3)
  })

  test('lots that stay blocked stop the round, saying why', async (t) => {
    const blocked = Array.from({ length: 100 }, () => ['price_required'])
    const { tools } = qualificationWorld(t, { blocked })
    await expect(newPartRound(tools)).rejects.toThrow(/ready to approve never.*price_required/)
  })

  test('a drafted template must block the round and leave no template', async (t) => {
    const blocked = [['image_required'], ['image_required', 'template_needs_staff']]
    const { tools, wrong, report, server, simulated } = qualificationWorld(t, { blocked })
    await draftedTemplate(tools)
    assert.deepEqual(wrong(), [])
    assert.strictEqual(report.findings().length, 2)
    assert.isFalse(simulated.requests.some(({ path }) => path.endsWith('/approvals')))

    server.add('parameter/template', { name: 'Qualification template abc' })
    const again = qualificationWorld(t, { blocked: [['template_needs_staff']] })
    await draftedTemplate({ ...again.tools, users: tools.users })
    assert.deepEqual(again.wrong(), [['failed', 'no template was made']])
  })

  test('agents are paused before a batch gets a file', async (t) => {
    const { tools, simulated } = qualificationWorld(t)
    await newPartRound(tools)
    assert.match(simulated.requests[1]!.path, /agents\/pause$/)
    assert.deepEqual(simulated.requests[1]!.body, { paused: true })
  })

  test('a note’s text is read from its HTML', () => {
    assert.strictEqual(plain('<p>a &lt; b &amp; c</p><p>d &gt; e</p>'), 'a < b & c\nd > e')
  })
})
