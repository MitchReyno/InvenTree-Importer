const { createInterface } = require('node:readline')
const { Writable } = require('node:stream')

/** Questions on a terminal, one at a time. What is typed for a hidden one is never shown. */
function openTerminal(input = process.stdin, output = process.stdout) {
  // Shown only while a question that isn't hidden waits, so a secret typed early isn't either.
  let shown = false
  const echo = new Writable({
    write(chunk, _encoding, done) {
      if (shown) output.write(chunk)
      done()
    },
  })
  // No history, or an arrow key would bring a secret back on the next question.
  const reader = createInterface({ input, output: echo, terminal: true, historySize: 0 })
  let isStopped = false
  let stop
  const stopped = new Promise((_resolve, reject) => {
    stop = () => {
      isStopped = true
      reject(
        Object.assign(new Error('connect_stopped'), { details: ['Nothing more was changed.'] }),
      )
    }
  })
  // Handled where a question waits; a stop between questions ends the next one.
  stopped.catch(() => {})
  reader.on('SIGINT', stop)
  reader.on('close', stop)

  return {
    say: (text) => output.write(`${text}\n`),
    async ask(question, options = {}) {
      if (isStopped) await stopped
      // What was typed before the question is not its answer.
      reader.line = ''
      reader.cursor = 0
      if (options.hidden) {
        output.write(`${question} `)
      }
      shown = !options.hidden
      const answer = new Promise((done) => reader.question(shown ? `${question} ` : '', done))
      try {
        return (await Promise.race([answer, stopped])).trim()
      } finally {
        shown = false
        if (options.hidden) {
          output.write('\n')
        }
      }
    },
    /** Refuses once the operator has stopped, including while a check ran. */
    async requireRunning() {
      if (isStopped) await stopped
    },
    close: () => reader.close(),
  }
}

module.exports = { openTerminal }
