// The keeper's log lines. A log that can't be written, such as on a full disk, is dropped: the
// keeper's cleanup must never wait on, or die with, its own log.

/** Returns `log(record)`, writing one JSON line to `stream` and ignoring every failure to. */
export function serviceLog(stream = process.stderr) {
  // An unhandled stream error would end the process.
  stream.on('error', () => {})
  return (record) => {
    try {
      stream.write(JSON.stringify({ time: new Date().toISOString(), ...record }) + '\n', () => {})
    } catch {
      // A file-backed stderr writes synchronously and can throw.
    }
  }
}
