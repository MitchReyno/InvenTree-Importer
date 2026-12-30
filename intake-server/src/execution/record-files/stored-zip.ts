import { crc32 } from 'node:zlib'

/** A file of a zip, by its name there. */
export interface ZipEntry {
  name: string
  bytes: Buffer
}

const LOCAL_HEADER_BYTES = 30
const DIRECTORY_HEADER_BYTES = 46
const END_BYTES = 22

const VERSION_NEEDED = 20
/** Unix, so the permissions below are read. */
const MADE_BY = (3 << 8) | VERSION_NEEDED
/** Names are UTF-8. */
const UTF8_NAMES = 0x0800
/** 1 January 1980, the first date a zip can hold. */
const FIXED_DATE = 0x0021
/** A regular file, readable by all. */
const FILE_MODE = 0o100644 * 0x10000

const nameBytes = (name: string) => Buffer.from(name, 'utf8')

/** How large `storedZip` makes a zip of files of these sizes. */
export function storedZipSize(files: readonly { name: string; size: number }[]) {
  return files.reduce(
    (total, { name, size }) =>
      total + LOCAL_HEADER_BYTES + DIRECTORY_HEADER_BYTES + 2 * nameBytes(name).length + size,
    END_BYTES,
  )
}

/**
 * A zip of these files, uncompressed and in this order. It says nothing of when or where it was
 * made, so the same files always give the same bytes. For fewer than 65,535 files and under 4 GiB.
 */
export function storedZip(entries: readonly ZipEntry[]): Buffer {
  const files: Buffer[] = []
  const directory: Buffer[] = []
  let offset = 0

  for (const { name, bytes } of entries) {
    const encoded = nameBytes(name)
    const shared = sharedFields(encoded, bytes)

    const local = Buffer.alloc(LOCAL_HEADER_BYTES)
    local.writeUInt32LE(0x04034b50, 0)
    shared.copy(local, 4)
    files.push(local, encoded, bytes)

    const listed = Buffer.alloc(DIRECTORY_HEADER_BYTES)
    listed.writeUInt32LE(0x02014b50, 0)
    listed.writeUInt16LE(MADE_BY, 4)
    shared.copy(listed, 6)
    listed.writeUInt32LE(FILE_MODE, 38)
    listed.writeUInt32LE(offset, 42)
    directory.push(listed, encoded)

    offset += LOCAL_HEADER_BYTES + encoded.length + bytes.length
  }

  const end = Buffer.alloc(END_BYTES)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(
    directory.reduce((total, part) => total + part.length, 0),
    12,
  )
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...files, ...directory, end])
}

/** The 26 bytes a file's own header and its line in the directory both hold. */
function sharedFields(name: Buffer, bytes: Buffer) {
  const fields = Buffer.alloc(26)
  fields.writeUInt16LE(VERSION_NEEDED, 0)
  fields.writeUInt16LE(UTF8_NAMES, 2)
  // Bytes 4 to 7 stay zero: stored, at midnight.
  fields.writeUInt16LE(FIXED_DATE, 8)
  fields.writeUInt32LE(crc32(bytes), 10)
  fields.writeUInt32LE(bytes.length, 14)
  fields.writeUInt32LE(bytes.length, 18)
  fields.writeUInt16LE(name.length, 22)
  return fields
}
