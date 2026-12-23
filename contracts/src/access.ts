import { Type, type Static, type TProperties } from '@sinclair/typebox'
import { Digest, Id } from './scalars.ts'

const object = <T extends TProperties>(properties: T) =>
  Type.Object(properties, { additionalProperties: false })

const serverIdentity = {
  actor_id: Id,
  target_id: Id,
  target_context_id: Id,
  mutation_enabled: Type.Literal(false),
  media_enabled: Type.Optional(Type.Boolean()),
  csrf_token: Type.Union([Digest, Type.Null()]),
  /** The database history this server serves; later servers send it, so a tab can see a restore. */
  history_id: Type.Optional(Id),
}

/** One configured operator, whose identity and permissions nobody has checked. */
export const DevelopmentKeyBootstrap = object({
  mode: Type.Literal('development-key'),
  banner: Type.Literal('Single-operator development mode — not a verified human session'),
  status: Type.Union([Type.Literal('configured'), Type.Literal('setup_required')]),
  permission_gate: Type.Literal('not_checked'),
  ...serverIdentity,
})

/** The operator signs in with InvenTree. The CSRF token belongs to their session. */
export const SignInBootstrap = object({
  mode: Type.Literal('inventree-login'),
  status: Type.Union([
    Type.Literal('setup_required'),
    Type.Literal('sign_in_required'),
    /** Signed in, but no check has shown that the user has the permissions needed. */
    Type.Literal('access_unverified'),
  ]),
  ...serverIdentity,
})

export const Bootstrap = Type.Union([DevelopmentKeyBootstrap, SignInBootstrap])

/** The longest page address a sign-in returns to, in characters. */
export const MAX_RETURN_PATH_LENGTH = 2048

export const SignInStart = object({
  /** The page to open afterwards: a path on this app, with any query and fragment. */
  return_path: Type.String({ pattern: '^/', maxLength: MAX_RETURN_PATH_LENGTH }),
})
export const SignInStarted = object({
  /** InvenTree's authorization address, for a new tab. */
  authorization_url: Type.String({ pattern: '^https?://', maxLength: 4096 }),
})
export const SignInActivity = object({ status: Type.Literal('active') })
export const SignedOut = object({ status: Type.Literal('signed_out') })

export const accessSchemas = {
  Bootstrap,
  SignInStart,
  SignInStarted,
  SignInActivity,
  SignedOut,
}

export type DevelopmentKeyBootstrapDto = Static<typeof DevelopmentKeyBootstrap>
export type SignInBootstrapDto = Static<typeof SignInBootstrap>
export type BootstrapDto = Static<typeof Bootstrap>
export type SignInStartDto = Static<typeof SignInStart>

/** Why a sign-in ended without a session, as `sign_in` in the address it returns to. */
export type SignInFailure = 'failed' | 'unavailable' | 'access_denied'
