import { assert, test } from 'vitest'
import { sha256Hex } from '@invimport/test-kit'
import { checkedInput, type DecodeInput } from './decoder-protocol.ts'

const bytes = Buffer.from('source')
const digest = sha256Hex(bytes)
const region = {
  version: 'documentary-rotated-region/1' as const,
  source_version_id: '00000000-0000-4000-8000-000000000001',
  source_digest: digest,
  page: 1,
  source_width: 64,
  source_height: 48,
  center_x_micro: '32000000',
  center_y_micro: '24000000',
  width_micro: '20000000',
  height_micro: '12000000',
  rotation_millidegrees: 0,
  output_width: 20,
  output_height: 12,
  aspect_ratio: null,
}

function input(recipe?: unknown): DecodeInput {
  return {
    version: 'media-decode/1',
    digest,
    bytes,
    recipe: recipe as DecodeInput['recipe'],
  }
}

test('a decode takes no recipe or a rotated region of the bytes it was sent', () => {
  assert.doesNotThrow(() => checkedInput(input()))
  assert.doesNotThrow(() => checkedInput(input(region)))
  assert.throws(
    () => checkedInput(input({ ...region, source_digest: 'b'.repeat(64) })),
    /invalid_decode_recipe/,
  )
  assert.throws(() => checkedInput({ ...input(), digest: 'b'.repeat(64) }), /invalid_decode_input/)
})

test('a recipe version the decoder does not know is refused before any pixels are read', () => {
  const unknown = {
    version: 'documentary-crop/1',
    source_version_id: region.source_version_id,
    source_digest: digest,
    page: 1,
    source_width: 64,
    source_height: 48,
    x: 3,
    y: 4,
    width: 20,
    height: 12,
    quarter_turns: 1,
  }
  assert.throws(() => checkedInput(input(unknown)), /invalid_media_recipe/)
})
