// Trusted operator command: activates a packaged target's `/3` effects deployment.
async function main() {
  throw new Error('not_implemented')
}

main().catch(() => {
  process.stderr.write('{"event":"effects_activation_refused","code":"failed"}\n')
  process.exitCode = 1
})
