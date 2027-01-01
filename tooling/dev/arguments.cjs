const { parseArgs } = require('node:util')

const USAGE = [
  'pnpm dev [--server <name>] [--tailscale]',
  'pnpm dev:designate [--server <name>] --confirm-origin=<the address of the InvenTree> --label=<a name for it>',
]

/**
 * What `pnpm dev` and `pnpm dev:designate` were asked. An option neither knows is refused, since
 * ignoring a mistyped `--server` would start another server.
 */
function launcherArguments(argv) {
  try {
    return parseArgs({
      // pnpm passes its own separator on.
      args: argv.filter((argument) => argument !== '--'),
      options: {
        help: { type: 'boolean' },
        server: { type: 'string' },
        tailscale: { type: 'boolean' },
        designate: { type: 'boolean' },
        'confirm-origin': { type: 'string' },
        label: { type: 'string' },
      },
      strict: true,
    }).values
  } catch {
    throw Object.assign(new Error('unknown_launcher_arguments'), { details: USAGE })
  }
}

module.exports = { launcherArguments }
