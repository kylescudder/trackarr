import { createHmac } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { betterAuth } from 'better-auth'
import {
  APIError,
  createAuthMiddleware,
  getSessionFromCtx
} from 'better-auth/api'
import { emailOTP, magicLink } from 'better-auth/plugins'
import { defineRequestState } from '@better-auth/core/context'
import { drizzleAdapter } from '@better-auth/drizzle-adapter'
import { passkey } from '@better-auth/passkey'
import type { db } from './db'
import * as schema from './auth-schema'
import {
  releaseEmailDelivery,
  reserveEmailDelivery,
  type EmailReservation,
  type LinkEmailKind
} from './auth-email'
import { isAllowedEmail, isVerifiedMember } from './auth-policy'
import { userProfile } from './profile-schema'
import { profileUpdateSchema } from './profile-validation'

const hasUnsafeCharacters = (value: string) =>
  [...value].some((character) => {
    const code = character.charCodeAt(0)
    return code < 0x20 || code === 0x7f || character === '\\'
  })

// Relative paths, or absolute URLs on this origin, only. Resolve against the
// origin rather than inspecting the string: URL parsing strips tabs/newlines
// and treats backslashes as slashes, so `/\t/evil.example` would escape a
// prefix check. Control characters and backslashes are refused outright.
function isSameSiteTarget(target: unknown, origin: string) {
  if (typeof target !== 'string' || hasUnsafeCharacters(target)) return false
  if (!URL.canParse(target, origin)) return false
  const url = new URL(target, origin)
  // Also refuse paths that normalise to `//host` (e.g. `/.//evil.example/`).
  return url.origin === origin && !url.pathname.startsWith('//')
}

const UNSENT = 'The sign-in email could not be sent. Please try again later.'

// Better Auth sends code and password-reset emails through
// runInBackgroundOrAwait, which logs a failed send and still answers 200, so
// the member would wait for an email that never comes. Each send records its
// failure here, for the after hook to answer 503 as the magic-link route does.
const emailUnsent = defineRequestState(() => false)
// The email allowance this request reserved, given back if the send fails.
const emailReservation = defineRequestState<EmailReservation | null>(() => null)

export type AuthSettings = {
  baseURL: string
  secret: string
  allowedEmails: readonly string[]
  dailyEmailLimit: number
}

type TrackarrAuth = {
  handler: (request: Request) => Promise<Response>
  api: {
    getSession: (input: { headers: Headers }) => Promise<{
      user: { id: string; name: string; email: string; emailVerified: boolean }
    } | null>
  }
}

export function createTrackarrAuth(
  database: typeof db,
  settings: AuthSettings,
  sendOTP: (email: string, otp: string) => Promise<void>,
  sendLink: (
    email: string,
    kind: LinkEmailKind,
    url: string
  ) => Promise<void> = async () => {
    throw new APIError('SERVICE_UNAVAILABLE', { message: UNSENT })
  }
): TrackarrAuth {
  const origin = new URL(settings.baseURL).origin
  async function reserve(email: string) {
    const reservation = await reserveEmailDelivery(
      database,
      email,
      settings.dailyEmailLimit
    )
    await emailReservation.set(reservation)
    return reservation !== null
  }
  // A failed send gives back the address's email allowance, so the member can
  // try again at once rather than wait out a cooldown for an email never sent.
  async function deliver(send: () => Promise<void>) {
    try {
      await send()
    } catch (error) {
      await emailUnsent.set(true)
      const reservation = await emailReservation.get()
      await emailReservation.set(null)
      if (reservation) await releaseEmailDelivery(database, reservation)
      throw error instanceof APIError
        ? error
        : new APIError('SERVICE_UNAVAILABLE', { message: UNSENT })
    }
  }
  const publicPasskeyPaths = new Set([
    '/passkey/generate-authenticate-options',
    '/passkey/verify-authentication'
  ])
  const instance = betterAuth({
    appName: 'Trackarr',
    baseURL: origin,
    basePath: '/api/auth',
    secret: settings.secret,
    trustedOrigins: [origin],
    database: drizzleAdapter(database, {
      provider: 'pg',
      transaction: true,
      schema: {
        user: schema.authUser,
        session: schema.authSession,
        account: schema.authAccount,
        verification: schema.authVerification,
        passkey: schema.authPasskey,
        rateLimit: schema.authRateLimit
      }
    }),
    session: {
      expiresIn: 7 * 86400,
      updateAge: 86400,
      freshAge: 3600,
      cookieCache: { enabled: false }
    },
    emailAndPassword: {
      enabled: true,
      // Accounts are created only for allowlisted members by email code or
      // magic link; a password is added later through the reset email.
      disableSignUp: true,
      requireEmailVerification: true,
      minPasswordLength: 12,
      maxPasswordLength: 128,
      resetPasswordTokenExpiresIn: 1800,
      revokeSessionsOnPasswordReset: true,
      async sendResetPassword({ user, url }) {
        if (!isAllowedEmail(user.email, settings.allowedEmails)) return
        await deliver(() => sendLink(user.email, 'reset-password', url))
      }
    },
    user: {
      changeEmail: { enabled: false },
      additionalFields: {
        givenName: { type: 'string', required: false, defaultValue: '' },
        familyName: { type: 'string', required: false, defaultValue: '' }
      }
    },
    advanced: {
      cookiePrefix: 'trackarr-auth',
      useSecureCookies: origin.startsWith('https://'),
      crossSubDomainCookies: { enabled: false },
      defaultCookieAttributes: { httpOnly: true, sameSite: 'lax', path: '/' },
      // The container publishes no port; only the forge-udms Cloudflare Tunnel
      // reaches it, and Cloudflare replaces this header on every request.
      ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] }
    },
    rateLimit: {
      enabled: true,
      storage: 'database',
      window: 60,
      max: 60,
      customRules: {
        '/email-otp/send-verification-otp': { window: 60, max: 3 },
        '/sign-in/email-otp': { window: 60, max: 10 },
        '/sign-in/email': { window: 60, max: 5 },
        '/sign-in/magic-link': { window: 60, max: 3 },
        '/magic-link/verify': { window: 60, max: 10 },
        '/request-password-reset': { window: 60, max: 3 },
        '/reset-password': { window: 60, max: 5 },
        '/change-password': { window: 60, max: 5 },
        '/passkey/*': { window: 60, max: 20 }
      }
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path === '/update-user') {
          if (
            ctx.headers?.get('origin') !== origin ||
            ctx.headers?.get('sec-fetch-site') === 'cross-site'
          )
            throw new APIError('FORBIDDEN', {
              message: 'Cross-site request refused'
            })
          const session = await getSessionFromCtx(ctx)
          if (!isVerifiedMember(session?.user, settings.allowedEmails))
            throw new APIError('UNAUTHORIZED', {
              message: 'Sign in with an allowed, verified email first'
            })
          const parsed = profileUpdateSchema.safeParse(ctx.body)
          if (!parsed.success)
            throw new APIError('BAD_REQUEST', {
              message: 'Invalid profile update'
            })
          if (parsed.data.image !== undefined) {
            const [photo] = await database
              .select({ version: userProfile.avatarVersion })
              .from(userProfile)
              .where(eq(userProfile.userId, session!.user.id))
            const expected = photo?.version
              ? '/api/profile/avatar?v=' + photo.version
              : null
            if (parsed.data.image !== expected)
              throw new APIError('BAD_REQUEST', {
                message: 'Upload or remove your profile photo first'
              })
          }
          Object.assign(ctx.body, parsed.data)
        }
        if (ctx.path === '/email-otp/send-verification-otp') {
          const requestOrigin = ctx.headers?.get('origin')
          if (
            (requestOrigin && requestOrigin !== origin) ||
            ctx.headers?.get('sec-fetch-site') === 'cross-site'
          )
            throw new APIError('FORBIDDEN', {
              message: 'Cross-site request refused'
            })
          const email =
            typeof ctx.body?.email === 'string'
              ? ctx.body.email.trim().toLowerCase()
              : ''
          if (ctx.body?.type !== 'sign-in')
            throw new APIError('BAD_REQUEST', {
              message: 'Unsupported sign-in method'
            })
          if (!isAllowedEmail(email, settings.allowedEmails))
            return ctx.json({ success: true })
          ctx.body.email = email
          if (!(await reserve(email))) return ctx.json({ success: true })
        }
        if (
          ctx.path === '/sign-in/magic-link' ||
          ctx.path === '/request-password-reset'
        ) {
          const requestOrigin = ctx.headers?.get('origin')
          if (
            (requestOrigin && requestOrigin !== origin) ||
            ctx.headers?.get('sec-fetch-site') === 'cross-site'
          )
            throw new APIError('FORBIDDEN', {
              message: 'Cross-site request refused'
            })
          // Emailed links may only return to this site.
          for (const key of [
            'callbackURL',
            'newUserCallbackURL',
            'errorCallbackURL',
            'redirectTo'
          ]) {
            const target: unknown = ctx.body?.[key]
            if (target !== undefined && !isSameSiteTarget(target, origin))
              throw new APIError('FORBIDDEN', {
                message: 'Invalid redirect'
              })
          }
          const email =
            typeof ctx.body?.email === 'string'
              ? ctx.body.email.trim().toLowerCase()
              : ''
          // Same generic answer for every address, so the form never reveals
          // who is allowed in. Only allowlisted members reach the mailer.
          if (!isAllowedEmail(email, settings.allowedEmails))
            return ctx.json({ status: true })
          ctx.body.email = email
          if (!(await reserve(email))) return ctx.json({ status: true })
        }
        if (
          ctx.path.startsWith('/passkey/') &&
          !publicPasskeyPaths.has(ctx.path)
        ) {
          const session = await getSessionFromCtx(ctx)
          if (!isVerifiedMember(session?.user, settings.allowedEmails))
            throw new APIError('UNAUTHORIZED', {
              message: 'Sign in with an allowed, verified email first'
            })
        }
      }),
      // Only an allowlisted address reaches the mailer, so an outsider still
      // gets the generic 200. During a mail outage this 503 shows that an
      // address is allowed in, as the magic-link form always has.
      after: createAuthMiddleware(async (ctx) => {
        if (
          (ctx.path === '/email-otp/send-verification-otp' ||
            ctx.path === '/request-password-reset') &&
          (await emailUnsent.get())
        )
          throw new APIError('SERVICE_UNAVAILABLE', { message: UNSENT })
      })
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            if (!isAllowedEmail(user.email, settings.allowedEmails))
              throw new APIError('FORBIDDEN', {
                message: 'This email address is not allowed to use Trackarr'
              })
            return { data: { ...user, email: user.email.trim().toLowerCase() } }
          }
        }
      },
      // Every sign-in method (password, passkey, email code, magic link) ends
      // here, so an address removed from the allowlist, or one that is not
      // verified, cannot start a session even with a valid password or passkey.
      session: {
        create: {
          before: async (session) => {
            const [user] = await database
              .select({
                email: schema.authUser.email,
                emailVerified: schema.authUser.emailVerified
              })
              .from(schema.authUser)
              .where(eq(schema.authUser.id, session.userId))
            if (!isVerifiedMember(user, settings.allowedEmails))
              throw new APIError('FORBIDDEN', {
                message: 'This account does not have access.'
              })
          }
        }
      }
    },
    plugins: [
      emailOTP({
        otpLength: 6,
        expiresIn: 600,
        allowedAttempts: 5,
        storeOTP: {
          hash: async (otp) =>
            createHmac('sha256', settings.secret)
              .update('trackarr-email-otp:' + otp)
              .digest('hex')
        },
        async sendVerificationOTP({ email, otp, type }) {
          if (
            type !== 'sign-in' ||
            !isAllowedEmail(email, settings.allowedEmails)
          )
            throw new APIError('FORBIDDEN', {
              message: 'Unsupported sign-in request'
            })
          await deliver(() => sendOTP(email, otp))
        }
      }),
      magicLink({
        expiresIn: 600,
        storeToken: 'hashed',
        async sendMagicLink({ email, url }) {
          if (!isAllowedEmail(email, settings.allowedEmails))
            throw new APIError('FORBIDDEN', {
              message: 'Unsupported sign-in request'
            })
          await deliver(() => sendLink(email, 'magic-link', url))
        }
      }),
      passkey({
        rpID: new URL(origin).hostname,
        rpName: 'Trackarr',
        origin,
        registration: { requireSession: true },
        authenticatorSelection: {
          residentKey: 'required',
          userVerification: 'required'
        }
      })
    ]
  })
  // Keep the rest of the server dependent on the two operations it uses,
  // rather than exporting every plugin's generic endpoint types.
  return {
    handler: instance.handler,
    api: { getSession: (input) => instance.api.getSession(input) }
  }
}
