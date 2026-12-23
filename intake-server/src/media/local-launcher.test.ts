import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, beforeEach, describe, expect, test } from 'vitest'
import { decoderSlots, localSlots, reserveLocalDecoder } from './local-launcher.ts'

describe('local-launcher', () => {
  let directory: string
  let file: string

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'local-launcher-'))
    file = join(directory, 'slots')
  })

  afterEach(() => rmSync(directory, { recursive: true, force: true }))

  test('one slot is the default and two the most', () => {
    assert.deepEqual([undefined, '1', '2'].map(decoderSlots), [1, 1, 2])
    for (const setting of ['', '0', '3', '1.0', ' 1']) {
      assert.throws(() => decoderSlots(setting), 'invalid_decoder_slot_count')
    }
  })

  test("the host's setting is read from its file, or is one without it", async () => {
    assert.strictEqual(await localSlots(directory), 1)
    writeFileSync(file, '2\n', { mode: 0o600 })
    assert.strictEqual(await localSlots(directory), 2)
    for (const text of ['3', '', '2222']) {
      writeFileSync(file, text)
      await expect(localSlots(directory), text).rejects.toThrow('invalid_decoder_slot_count')
    }
  })

  test('a setting others can write, a link or a directory is refused', async () => {
    writeFileSync(file, '2')
    chmodSync(file, 0o622)
    await expect(localSlots(directory)).rejects.toThrow('unsafe_local_decoder_configuration')
    rmSync(file)
    mkdirSync(file)
    await expect(localSlots(directory)).rejects.toThrow('unsafe_local_decoder_configuration')
    rmSync(file, { recursive: true })
    symlinkSync(join(directory, 'real'), file)
    await expect(localSlots(directory)).rejects.toMatchObject({ code: 'ELOOP' })
  })

  test('no decoder is reserved through a directory others can enter', async () => {
    chmodSync(directory, 0o755)

    await expect(reserveLocalDecoder('image', 'decode', directory)).rejects.toThrow(
      'private_decoder_launcher_directory_required',
    )
  })
})
