import type { FastifyInstance } from 'fastify'
import type { Pool } from 'pg'
import { schemas } from '@invimport/contracts'
import { bootstrap, type DevConfig } from '#/config.ts'
import { webAccess } from '#/processing/sessions/session-policy.ts'
import { compatibleSchema } from './compatibility.service.ts'
import { readTargetAuthority } from './readiness.service.ts'
import { applyTarget, type ApplyTargetView } from './apply-target.service.ts'

export function registerReadiness(
  app: FastifyInstance,
  pool: Pool | undefined,
  config: DevConfig,
  media: boolean,
  /** The configured processing profile, which decides whether sessions have web access. */
  processingProfile: string | undefined,
  /** The deployment the API was started with; none for a read-only target. */
  deploymentId?: string,
  /** Whether sign-in is set up; undefined in development-key mode. */
  signInReady?: boolean,
) {
  const configured = signInReady ?? bootstrap(config).status === 'configured'
  app.get(
    '/api/v1/readiness',
    { schema: { response: { 200: schemas.Readiness, 503: schemas.ErrorDto } } },
    async (request, reply) => {
      let ready = false
      let target: ApplyTargetView | undefined
      try {
        if (pool && configured) {
          const authority = await readTargetAuthority(pool, config)
          ready = authority.rowCount === 1 && (await compatibleSchema(pool))
          target = ready ? await applyTarget(pool, deploymentId, config.targetId) : undefined
        }
      } catch {
        /* Readiness never publishes database errors or connection settings. */
      }
      if (!ready || !target) {
        return reply.code(503).send({
          code: 'readiness_unavailable',
          message: 'Local application configuration or database version is unavailable.',
          recovery: 'wait',
          correlation_id: request.id,
        })
      }
      return reply.code(200).send({
        status: 'ready',
        api_version: 'bench-intake-app/1',
        deployment: 'restricted-local-development',
        identity: signInReady === undefined ? 'development_key' : 'inventree_login',
        web: webAccess(processingProfile),
        media: media ? 'configured' : 'disabled',
        updates: 'websocket-with-polling-fallback',
        apply: 'separately-supervised',
        apply_target: target.writes,
      })
    },
  )
}
