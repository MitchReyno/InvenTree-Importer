const assert = require('node:assert/strict')
const { test } = require('node:test')
const { qualificationEnvironment } = require('../dev/qualify-local.cjs')

test('the qualification is given where the state is, and no other setting or credential', () => {
  const settings = {
    PATH: '/usr/bin',
    HOME: '/home/owner',
    INTAKE_DEV_STATE: '',
    DOCKER_HOST: 'unix:///docker.sock',
    INTAKE_APP_STATE: 'relative',
    INTAKE_DEV_ADMIN_URL: 'postgresql://owner:secret@127.0.0.1/postgres',
    INTAKE_INVENTREE_TOKEN: 'secret',
  }
  assert.deepEqual(qualificationEnvironment(settings, '/state/app'), {
    PATH: '/usr/bin',
    HOME: '/home/owner',
    DOCKER_HOST: 'unix:///docker.sock',
    INTAKE_APP_STATE: '/state/app',
  })
})
