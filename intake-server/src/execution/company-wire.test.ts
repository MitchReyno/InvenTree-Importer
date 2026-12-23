import { assert, describe, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import { companyMultipart, partImageMultipart } from './company-wire.ts'
import type { MediaPlanEvidence } from './media-plan.ts'

const bytes = Buffer.from([0x89, 0x50, 0x0d, 0x0a, 0xff])
const logo = {
  blobDigest: sha256(bytes).toString('hex'),
  byteSize: '5',
  mediaType: 'image/png',
} as MediaPlanEvidence

/** The form the body holds, as an HTTP server reads it. */
const form = ({ body, contentType }: { body: Buffer; contentType: string }) =>
  new Response(new Uint8Array(body), { headers: { 'content-type': contentType } }).formData()

describe('company-wire', () => {
  test('a company is sent with its fields and the exact logo', async () => {
    const wire = companyMultipart('op', { name: 'Acme', is_supplier: true }, logo, bytes)
    const parsed = await form(wire)
    const image = parsed.get('image') as File

    assert.deepEqual([...parsed.keys()], ['name', 'is_supplier', 'image'])
    assert.deepEqual([parsed.get('name'), parsed.get('is_supplier')], ['Acme', 'true'])
    assert.deepEqual([image.name, image.type], ['bench-op.png', 'image/png'])
    assert.isTrue(Buffer.from(await image.arrayBuffer()).equals(bytes))
    assert.strictEqual(wire.digest, sha256(wire.body).toString('hex'))
  })

  test('a Part image is one file and no field, named for its type', async () => {
    const wire = partImageMultipart('op', { ...logo, mediaType: 'image/jpeg' }, bytes)
    const parsed = await form(wire)

    assert.deepEqual([...parsed.keys()], ['image'])
    assert.strictEqual((parsed.get('image') as File).name, 'bench-op.jpg')
  })

  test('the same operation always frames the same bytes, and another does not', () => {
    const digest = (key: string) => partImageMultipart(key, logo, bytes).digest

    assert.strictEqual(digest('op'), digest('op'))
    assert.notStrictEqual(digest('op'), digest('other'))
  })

  test('bytes that are not the approved file are never sent', () => {
    const changed = Buffer.from([1, 2, 3, 4, 5])

    assert.throws(
      () => companyMultipart('op', {}, logo, changed),
      'approved_company_logo_bytes_changed',
    )
    assert.throws(
      () => partImageMultipart('op', logo, changed),
      'approved_part_image_bytes_changed',
    )
    assert.throws(
      () => partImageMultipart('op', { ...logo, byteSize: '6' }, bytes),
      'approved_part_image_bytes_changed',
    )
  })
})
