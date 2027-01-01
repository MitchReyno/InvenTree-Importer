// A stand-in provider CLI that never reads its input and ignores SIGTERM.
process.on('SIGTERM', () => {})
setInterval(() => {}, 1000)
