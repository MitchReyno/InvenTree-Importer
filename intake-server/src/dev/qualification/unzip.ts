import { crc32 } from 'node:zlib'

export interface UnzippedFile {
  name: string
  bytes: Buffer
  flags: number
  method: number
  date: number
}

function requireZip(whole: boolean) {
  if (!whole) {
    throw new Error('zip_damaged')
  }
}

/**
 * Reads an uncompressed zip as an unzip tool does: from its end, through its directory, to each
 * file. Throws for one that is cut short or changed.
 */
export function unzip(zip: Buffer): UnzippedFile[] {
  const end = zip.length - 22
  requireZip(end >= 0 && zip.readUInt32LE(end) === 0x06054b50)
  let at = zip.readUInt32LE(end + 16)
  // The directory ends where the end begins.
  requireZip(at + zip.readUInt32LE(end + 12) === end)
  return Array.from({ length: zip.readUInt16LE(end + 10) }, () => {
    requireZip(zip.readUInt32LE(at) === 0x02014b50)
    const local = zip.readUInt32LE(at + 42)
    const nameEnd = at + 46 + zip.readUInt16LE(at + 28)
    const name = zip.subarray(at + 46, nameEnd)
    requireZip(zip.readUInt32LE(local) === 0x04034b50)
    // The two headers agree on everything they both hold.
    requireZip(zip.subarray(local + 4, local + 30).equals(zip.subarray(at + 6, at + 32)))
    requireZip(zip.subarray(local + 30, local + 30 + name.length).equals(name))
    const start = local + 30 + name.length
    const bytes = zip.subarray(start, start + zip.readUInt32LE(at + 24))
    requireZip(zip.readUInt32LE(at + 16) === crc32(bytes))
    const [flags, method, date] = [8, 10, 14].map((offset) => zip.readUInt16LE(at + offset))
    at = nameEnd
    return {
      name: name.toString('utf8'),
      bytes: Buffer.from(bytes),
      flags: flags!,
      method: method!,
      date: date!,
    }
  })
}
