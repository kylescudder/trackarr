// Run in a separate Bun process so DOM globals and auth-client modules do not
// share a module cache with the server-rendering and database tests.
import assert from 'node:assert/strict'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  spyOn,
  test
} from 'bun:test'
import { Window } from 'happy-dom'
import { act, createElement } from 'react'
import type { Root } from 'react-dom/client'
import type { Profile } from '../src/lib/profile'
import type { QueryClient } from '@tanstack/react-query'

const browser = new Window({ url: 'https://trackarr.auth.test' })
const originalGlobals = new Map<string, PropertyDescriptor | undefined>()
let createRoot: typeof import('react-dom/client').createRoot
let EmailOtp: typeof import('../src/components/auth/email-otp/email-otp').EmailOtp
let SignIn: typeof import('../src/components/auth/sign-in').SignIn
let authClient: typeof import('../src/lib/auth-client').authClient
let progress: typeof import('../src/lib/pending-sign-in')
let UserProfile: typeof import('../src/components/auth/settings/account/user-profile').UserProfile
let AuthUIProvider: typeof import('../src/components/auth/auth-provider').AuthProvider
let profileUI: typeof import('../src/lib/profile-ui')
let emailOtpUI: typeof import('../src/lib/auth/email-otp-plugin')
let passkeyUI: typeof import('../src/lib/auth/passkey-plugin')
let magicLinkUI: typeof import('../src/lib/auth/magic-link-plugin')
let AddPasskeyDialog: typeof import('../src/components/auth/passkey/add-passkey-dialog').AddPasskeyDialog
let registerOptionsRequests = 0
let signOuts = 0
let profileSession = false
let profileUserId = 'first-user'
let queryTools: typeof import('@tanstack/react-query')
let profileClient: QueryClient | undefined
let profileState: Profile
let profileSave: unknown
let root: Root | undefined
let container: HTMLDivElement
let sends = 0
let signedIn = 0
let signInFails = false
let sendFails = false
let lastSend: unknown
let lastVerify: unknown
let lastPasswordSignIn: unknown
let passwordFails = false
let sessionRequests = 0
let releaseSession: (() => void) | undefined
let delaySession = false
let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, 'fetch'>>

beforeAll(async () => {
  const globals = {
    window: browser,
    document: browser.document,
    navigator: browser.navigator,
    HTMLElement: browser.HTMLElement,
    HTMLInputElement: browser.HTMLInputElement,
    Node: browser.Node,
    Element: browser.Element,
    Image: browser.Image,
    Event: browser.Event,
    InputEvent: browser.InputEvent,
    // Radix dialogs dispatch these when they open and trap focus.
    CustomEvent: browser.CustomEvent,
    FocusEvent: browser.FocusEvent,
    KeyboardEvent: browser.KeyboardEvent,
    HTMLTextAreaElement: browser.HTMLTextAreaElement,
    HTMLSelectElement: browser.HTMLSelectElement,
    HTMLButtonElement: browser.HTMLButtonElement,
    HTMLDivElement: browser.HTMLDivElement,
    MutationObserver: browser.MutationObserver,
    ResizeObserver: browser.ResizeObserver,
    getComputedStyle: browser.getComputedStyle.bind(browser),
    requestAnimationFrame: browser.requestAnimationFrame.bind(browser),
    cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser),
    IS_REACT_ACT_ENVIRONMENT: true
  }
  for (const [key, value] of Object.entries(globals)) {
    originalGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  }
  const mockFetch = Object.assign(
    async (
      input: Parameters<typeof fetch>[0],
      init?: Parameters<typeof fetch>[1]
    ) => {
      const url = new URL(
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        browser.location.origin
      )
      if (url.pathname === '/api/profile') {
        if (init?.method === 'PATCH') {
          profileSave = JSON.parse(init.body as string)
          profileState = {
            ...profileState,
            ...(profileSave as Partial<Profile>)
          }
        }
        return Response.json(profileState)
      }
      if (url.pathname === '/api/profile/avatar' && init?.method === 'DELETE') {
        profileState = { ...profileState, image: null }
        return Response.json(profileState)
      }
      if (url.pathname === '/api/auth/passkey/generate-register-options') {
        registerOptionsRequests++
        // What production returned: the session is older than freshAge (1 h).
        return Response.json(
          { message: 'Session is not fresh', code: 'SESSION_NOT_FRESH' },
          { status: 403, statusText: 'Forbidden' }
        )
      }
      if (url.pathname === '/api/auth/sign-out') {
        signOuts++
        profileSession = false
        return Response.json({ success: true })
      }
      if (url.pathname === '/api/auth/passkey/list-user-passkeys')
        return Response.json([])
      if (url.pathname === '/api/auth/update-user') {
        profileSave = JSON.parse(init?.body as string)
        profileState = { ...profileState, ...(profileSave as Partial<Profile>) }
        return Response.json({ status: true })
      }
      if (url.pathname === '/api/auth/get-session') {
        sessionRequests++
        if (delaySession)
          await new Promise<void>((resolve) => {
            releaseSession = resolve
          })
        return Response.json(
          profileSession
            ? {
                user: {
                  ...profileState,
                  id: profileUserId,
                  createdAt: '2026-01-01T00:00:00Z',
                  updatedAt: '2026-01-01T00:00:00Z'
                },
                session: {
                  id: 'disposable-session',
                  userId: profileUserId,
                  expiresAt: '2030-01-01T00:00:00Z',
                  createdAt: '2026-01-01T00:00:00Z',
                  updatedAt: '2026-01-01T00:00:00Z'
                }
              }
            : null
        )
      }
      if (url.pathname === '/api/auth/email-otp/send-verification-otp') {
        sends++
        lastSend = JSON.parse(init?.body as string)
        return sendFails
          ? Response.json(
              { code: 'SEND_FAILED', message: 'Unable to send a code' },
              { status: 500 }
            )
          : Response.json({ success: true })
      }
      if (url.pathname === '/api/auth/sign-in/email') {
        lastPasswordSignIn = JSON.parse(init?.body as string)
        return passwordFails
          ? Response.json(
              {
                code: 'INVALID_EMAIL_OR_PASSWORD',
                message: 'Invalid email or password'
              },
              { status: 401 }
            )
          : Response.json({
              redirect: false,
              user: { emailVerified: true },
              token: 'disposable-test-token'
            })
      }
      if (url.pathname === '/api/auth/sign-in/email-otp') {
        lastVerify = JSON.parse(init?.body as string)
        return signInFails
          ? Response.json(
              { code: 'INVALID_OTP', message: 'Invalid code' },
              { status: 400 }
            )
          : Response.json({
              user: { emailVerified: true },
              token: 'disposable-test-token'
            })
      }
      throw new Error('Unexpected test request: ' + url.pathname)
    },
    { preconnect: globalThis.fetch.preconnect }
  )
  fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(mockFetch)
  ;({ createRoot } = await import('react-dom/client'))
  ;({ EmailOtp } = await import('../src/components/auth/email-otp/email-otp'))
  ;({ SignIn } = await import('../src/components/auth/sign-in'))
  ;({ authClient } = await import('../src/lib/auth-client'))
  progress = await import('../src/lib/pending-sign-in')
  ;({ UserProfile } =
    await import('../src/components/auth/settings/account/user-profile'))
  ;({ AuthProvider: AuthUIProvider } =
    await import('../src/components/auth/auth-provider'))
  profileUI = await import('../src/lib/profile-ui')
  emailOtpUI = await import('../src/lib/auth/email-otp-plugin')
  passkeyUI = await import('../src/lib/auth/passkey-plugin')
  magicLinkUI = await import('../src/lib/auth/magic-link-plugin')
  ;({ AddPasskeyDialog } =
    await import('../src/components/auth/passkey/add-passkey-dialog'))
  queryTools = await import('@tanstack/react-query')
})

beforeEach(() => {
  browser.sessionStorage.clear()
  sends = 0
  signedIn = 0
  signInFails = false
  sendFails = false
  lastSend = undefined
  lastVerify = undefined
  lastPasswordSignIn = undefined
  passwordFails = false
  delaySession = false
  releaseSession = undefined
  registerOptionsRequests = 0
  signOuts = 0
  profileSession = false
  profileUserId = 'first-user'
  profileSave = undefined
  profileState = {
    name: 'Original Name',
    givenName: '',
    familyName: '',
    email: 'member@example.com',
    emailVerified: true,
    image: '/api/profile/avatar?v=disposable-test'
  }
  container = document.createElement('div')
  document.body.append(container)
})

afterEach(async () => {
  releaseSession?.()
  await act(async () => root?.unmount())
  root = undefined
  profileClient?.clear()
  profileClient = undefined
  container.remove()
})

afterAll(async () => {
  // Nanostores delays session-store unmount cleanup by one second.
  await new Promise((resolve) => setTimeout(resolve, 1100))
  fetchSpy.mockRestore()
  await browser.happyDOM.abort()
  for (const [key, descriptor] of originalGlobals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor)
    else Reflect.deleteProperty(globalThis, key)
  }
})

async function mount(withSession = false) {
  function SignInWithSession() {
    const session = authClient.useSession()
    return createElement(EmailOtp, {
      sessionPending: session.isPending
    })
  }
  profileClient ??= new queryTools.QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
  })
  root = createRoot(container)
  await act(async () => {
    root!.render(
      createElement(
        AuthUIProvider,
        {
          authClient,
          queryClient: profileClient,
          navigate: ({ to }) => {
            assert.equal(to, '/profile')
            signedIn++
          },
          redirectTo: '/profile',
          emailAndPassword: { enabled: false },
          plugins: [emailOtpUI.emailOtpPlugin(), passkeyUI.passkeyPlugin()]
        },
        withSession ? createElement(SignInWithSession) : createElement(EmailOtp)
      )
    )
    await new Promise((resolve) => setTimeout(resolve, 10))
  })
  // The session store begins its fetch after React's mount effects run.
  if (withSession)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
}

function browserEvent(type: string, cancelable = false): Event {
  // Happy DOM's Event implements the DOM contract with a separate TS type.
  return new browser.Event(type, {
    bubbles: true,
    cancelable
  }) as unknown as Event
}

async function input(id: string, value: string) {
  const element = container.querySelector<HTMLInputElement>(
    id === 'email' ? 'input[name="email"]' : 'input[name="code"]'
  )!
  assert.ok(element)
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      browser.HTMLInputElement.prototype,
      'value'
    )!.set!.call(element, value)
    element.dispatchEvent(browserEvent('input'))
  })
}

async function submit() {
  await act(async () => {
    container.querySelector('form')!.dispatchEvent(browserEvent('submit', true))
    await new Promise((resolve) => setTimeout(resolve, 10))
  })
}

async function click(text: string) {
  const button = Array.from(container.querySelectorAll('button')).find(
    (element) => element.textContent?.trim() === text
  )
  assert.ok(button, 'Button missing: ' + text)
  await act(async () => button.click())
}

test('email-code progress survives remount without persisting the code or resending email', async () => {
  await mount()
  await input('email', 'member@example.com')
  await submit()
  await input('code', '123456')
  assert.equal(sends, 1)
  const pending = progress.readPendingSignIn()!
  assert.equal(pending.email, 'member@example.com')
  assert.deepEqual(Object.keys(pending).sort(), ['email', 'sentAt'])
  assert.ok(
    !browser.sessionStorage
      .getItem(browser.sessionStorage.key(0)!)!
      .includes('123456')
  )

  await act(async () => root!.unmount())
  await mount()
  assert.match(container.textContent!, /member@example.com/)
  assert.equal(
    container.querySelector<HTMLInputElement>('input[name="code"]')!.value,
    ''
  )
  assert.match(container.textContent!, /Resend in \d+s/)
  assert.equal(sends, 1, 'Restoring a form must not rotate or resend its code')
})

test('real auth-client visibility refresh retains the mounted code field and its draft', async () => {
  await mount(true)
  await input('email', 'member@example.com')
  await submit()
  await input('code', '123')
  const field = container.querySelector('input[name="code"]')
  const requestsBefore = sessionRequests
  delaySession = true
  await act(async () => {
    document.dispatchEvent(browserEvent('visibilitychange'))
    await new Promise((resolve) => setTimeout(resolve, 10))
  })
  assert.ok(
    sessionRequests > requestsBefore,
    'Visibility change did not trigger a session refresh'
  )
  assert.match(container.textContent!, /Checking sign-in/)
  assert.equal(container.querySelector('input[name="code"]'), field)
  assert.equal(
    container.querySelector<HTMLInputElement>('input[name="code"]')!.value,
    '123'
  )
  await act(async () => {
    delaySession = false
    releaseSession!()
    await new Promise((resolve) => setTimeout(resolve, 10))
  })
  assert.equal(container.querySelector('input[name="code"]'), field)
  assert.equal(
    container.querySelector<HTMLInputElement>('input[name="code"]')!.value,
    '123'
  )
  assert.equal(sends, 1)
})

test('resuming recalculates cooldown and expires old codes using elapsed wall time', async () => {
  const startedAt = Date.now()
  progress.savePendingSignIn({
    email: 'member@example.com',
    sentAt: startedAt - 65_000
  })
  await mount()
  assert.ok(container.querySelector('input[name="code"]'))
  assert.ok(
    Array.from(container.querySelectorAll('button')).some(
      (button) => button.textContent === 'Resend' && !button.disabled
    )
  )
  const clock = spyOn(Date, 'now').mockReturnValue(
    startedAt + progress.emailCodeLifetime
  )
  try {
    await act(async () =>
      document.dispatchEvent(browserEvent('visibilitychange'))
    )
    assert.equal(container.querySelector('input[name="code"]'), null)
    assert.match(container.textContent!, /code has expired/)
    assert.equal(progress.readPendingSignIn(), null)
    assert.equal(
      container.querySelector<HTMLInputElement>('input[name="email"]')!.value,
      'member@example.com'
    )
  } finally {
    clock.mockRestore()
  }
})

test('changing email clears progress, failed verification preserves it, and success clears it', async () => {
  await mount()
  await input('email', 'member@example.com')
  await submit()
  await click('Use a different email')
  assert.equal(progress.readPendingSignIn(), null)
  assert.equal(container.querySelector('input[name="code"]'), null)
  await input('email', 'other@example.com')
  await submit()
  await input('code', '123456')
  signInFails = true
  await submit()
  assert.equal(signedIn, 0)
  assert.equal(progress.readPendingSignIn()?.email, 'other@example.com')
  assert.match(container.textContent!, /code could not be verified/)
  signInFails = false
  await submit()
  assert.equal(signedIn, 1)
  assert.equal(progress.readPendingSignIn(), null)
})

test('invalid, future and expired stored progress is discarded', () => {
  const key = 'trackarr.pending-email-sign-in.v1'
  for (const value of [
    'not-json',
    JSON.stringify({
      email: 'member@example.com',
      sentAt: Date.now() + 60_000
    }),
    JSON.stringify({
      email: 'member@example.com',
      sentAt: Date.now() - progress.emailCodeLifetime
    })
  ]) {
    browser.sessionStorage.setItem(key, value)
    assert.equal(progress.readPendingSignIn(), null)
  }
})

test('blocked session storage does not prevent sending or entering a code', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(browser, 'sessionStorage')
  Object.defineProperty(browser, 'sessionStorage', {
    configurable: true,
    get() {
      throw new Error('Storage blocked')
    }
  })
  try {
    await mount()
    await input('email', 'member@example.com')
    await submit()
    await input('code', '123456')
    await submit()
    assert.equal(sends, 1)
    assert.equal(signedIn, 1)
  } finally {
    if (descriptor) Object.defineProperty(browser, 'sessionStorage', descriptor)
    else Reflect.deleteProperty(browser, 'sessionStorage')
  }
})

test('shadcn Better Auth UI preserves drafts through session/photo refresh and isolates account changes', async () => {
  profileSession = true
  profileClient = new queryTools.QueryClient({
    defaultOptions: { queries: { retry: false } }
  })
  root = createRoot(container)
  await act(async () => {
    root!.render(
      createElement(
        AuthUIProvider,
        {
          authClient,
          queryClient: profileClient,
          navigate: () => {},
          emailAndPassword: { enabled: false },
          additionalFields: profileUI.profileFields,
          avatar: profileUI.profileAvatar,
          localization: { auth: { name: 'Display name' } }
        },
        createElement(UserProfile)
      )
    )
  })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  const email = container.querySelector<HTMLInputElement>(
    'input[name$="email"]'
  )!
  assert.ok(email)
  assert.equal(email.readOnly, true)
  const fill = async (suffix: string, value: string) => {
    const field = container.querySelector<HTMLInputElement>(
      `input[name$="${suffix}"]`
    )!
    assert.ok(field, 'Profile field missing: ' + suffix)
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        browser.HTMLInputElement.prototype,
        'value'
      )!.set!.call(field, value)
      field.dispatchEvent(browserEvent('input'))
    })
  }
  await fill('name', 'Unsaved draft')
  await fill('givenName', 'Given')
  await fill('familyName', 'Family')
  // A photo change or focus refetch replaces the session object, but must not
  // reset the shadcn profile form's unsaved name fields.
  profileState = { ...profileState, image: null }
  await act(async () => {
    await profileClient!.invalidateQueries()
  })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  assert.equal(
    container.querySelector<HTMLInputElement>('input[name="name"]')!.value,
    'Unsaved draft'
  )
  await submit()
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  assert.ok(profileSave, container.textContent ?? 'Profile submit did not run')
  assert.deepEqual(profileSave, {
    name: 'Unsaved draft',
    givenName: 'Given',
    familyName: 'Family'
  })
  assert.equal(email.value, 'member@example.com')
  await fill('name', 'Private unfinished draft')
  profileUserId = 'second-user'
  profileState = {
    ...profileState,
    name: 'Other account',
    givenName: '',
    familyName: '',
    email: 'second@example.com'
  }
  await act(async () => {
    await profileClient!.invalidateQueries()
  })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  assert.equal(
    container.querySelector<HTMLInputElement>('input[name="name"]')!.value,
    'Other account'
  )
  assert.equal(
    container.querySelector<HTMLInputElement>('input[name$="email"]')!.value,
    'second@example.com'
  )
})

test('sign-in renders the shadcn card and six code slots, normalizes email, and verifies only on submit', async () => {
  await mount()
  const card = container.querySelector('[data-slot="card"]')!
  assert.ok(card)
  assert.match(card.className, /bg-card/)
  assert.doesNotMatch(card.className, /backdrop-blur|bg-white\/10/)
  assert.equal(
    card.querySelector('[data-slot="card-title"]')?.textContent?.trim(),
    'Sign in to Trackarr'
  )
  assert.match(card.textContent!, /Enter your email and we’ll send you/)
  assert.ok(
    container.querySelector('[data-slot="button"][data-variant="outline"]'),
    'Native passkey button missing'
  )
  assert.equal(container.querySelector('input[type="password"]'), null)
  await input('email', ' MEMBER@EXAMPLE.COM ')
  await submit()
  assert.deepEqual(lastSend, { email: 'member@example.com', type: 'sign-in' })
  assert.equal(
    container.querySelectorAll('[data-slot="input-otp-slot"]').length,
    6
  )
  await input('code', '123456')
  assert.equal(
    lastVerify,
    undefined,
    'Entering a code must not submit it automatically'
  )
  await submit()
  assert.deepEqual(lastVerify, { email: 'member@example.com', otp: '123456' })
  assert.equal(signedIn, 1)
})

test('failed send stays on the shadcn email form without saving progress or sending automatically on remount', async () => {
  await mount()
  sendFails = true
  await input('email', 'member@example.com')
  await submit()
  assert.ok(container.querySelector('input[name="email"]'))
  assert.equal(container.querySelector('input[name="code"]'), null)
  assert.equal(progress.readPendingSignIn(), null)
  assert.equal(sends, 1)
  await act(async () => root!.unmount())
  await mount()
  assert.equal(sends, 1)
})

test('adding a passkey with a stale session offers "Sign in again" and returns to the profile', async () => {
  profileSession = true
  browser.happyDOM.setURL('https://trackarr.auth.test/profile')
  const navigations: string[] = []
  profileClient = new queryTools.QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
  })
  root = createRoot(container)
  try {
    await act(async () => {
      root!.render(
        createElement(
          AuthUIProvider,
          {
            authClient,
            queryClient: profileClient,
            navigate: ({ to }) => {
              navigations.push(to)
            },
            emailAndPassword: { enabled: false },
            plugins: [passkeyUI.passkeyPlugin()]
          },
          createElement(AddPasskeyDialog, {
            open: true,
            onOpenChange: () => {}
          })
        )
      )
      await new Promise((resolve) => setTimeout(resolve, 30))
    })
    // The dialog renders in a portal on document.body.
    const dialog = () => document.querySelector('[role="dialog"]')!
    assert.ok(dialog(), 'Add passkey dialog missing')
    const name = dialog().querySelector<HTMLInputElement>('input[name="name"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        browser.HTMLInputElement.prototype,
        'value'
      )!.set!.call(name, '1Password')
      name.dispatchEvent(browserEvent('input'))
    })
    await act(async () => {
      dialog()
        .querySelector('form')!
        .dispatchEvent(browserEvent('submit', true))
      await new Promise((resolve) => setTimeout(resolve, 30))
    })
    assert.equal(registerOptionsRequests, 1)
    // Before the fix the 403 resolved as { error }, so the form stayed put
    // with no message and no way forward.
    assert.ok(
      !dialog().querySelector('input[name="name"]'),
      'Dialog stayed on the form after SESSION_NOT_FRESH'
    )
    const signInAgain = Array.from(dialog().querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Sign in again'
    )
    assert.ok(signInAgain, 'Sign in again button missing')
    await act(async () => {
      signInAgain.click()
      await new Promise((resolve) => setTimeout(resolve, 30))
    })
    assert.equal(signOuts, 1)
    assert.deepEqual(navigations, [
      '/auth/sign-in?reauthenticate=true&redirectTo=%2Fprofile'
    ])
  } finally {
    browser.happyDOM.setURL('https://trackarr.auth.test')
  }
})

test('password sign-in shows Trackarr copy, links to every allowed method and never offers sign-up', async () => {
  const navigations: string[] = []
  profileClient = new queryTools.QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
  })
  root = createRoot(container)
  await act(async () => {
    root!.render(
      createElement(
        AuthUIProvider,
        {
          authClient,
          queryClient: profileClient,
          navigate: ({ to }) => {
            navigations.push(to)
          },
          Link: ({ href, ...props }) => createElement('a', { href, ...props }),
          redirectTo: '/',
          basePaths: { auth: '/auth' },
          emailAndPassword: {
            enabled: true,
            forgotPassword: true,
            minPasswordLength: 12,
            maxPasswordLength: 128,
            rememberMe: false,
            requireEmailVerification: true
          },
          plugins: [
            emailOtpUI.emailOtpPlugin(),
            magicLinkUI.magicLinkPlugin(),
            passkeyUI.passkeyPlugin()
          ]
        },
        createElement(SignIn)
      )
    )
    await new Promise((resolve) => setTimeout(resolve, 10))
  })
  const title = container.querySelector('[data-slot="card-title"]')
  assert.equal(title?.textContent?.trim(), 'Sign in to Trackarr')
  assert.doesNotMatch(container.textContent!, /admin|Suggestions/i)
  assert.ok(container.querySelector('input[name="email"]'))
  assert.ok(container.querySelector('input[name="password"]'))
  const links = Array.from(container.querySelectorAll('a')).map((link) =>
    link.getAttribute('href')
  )
  for (const path of [
    '/auth/forgot-password',
    '/auth/email-otp',
    '/auth/magic-link'
  ])
    assert.ok(
      links.some((href) => href?.startsWith(path)),
      'Link missing: ' + path + ' in ' + links.join(', ')
    )
  assert.ok(
    !links.some((href) => href?.includes('sign-up')),
    'Sign-up link offered'
  )
  assert.doesNotMatch(container.textContent!, /sign up/i)
  assert.ok(
    Array.from(container.querySelectorAll('button')).some((button) =>
      /passkey/i.test(button.textContent ?? '')
    ),
    'Passkey button missing'
  )

  const fill = async (name: string, value: string) => {
    const field = container.querySelector<HTMLInputElement>(
      `input[name="${name}"]`
    )!
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        browser.HTMLInputElement.prototype,
        'value'
      )!.set!.call(field, value)
      field.dispatchEvent(browserEvent('input'))
    })
  }
  await fill('email', ' member@example.com ')
  await fill('password', 'correct horse battery staple')
  passwordFails = true
  await submit()
  assert.deepEqual(lastPasswordSignIn, {
    email: 'member@example.com',
    password: 'correct horse battery staple'
  })
  assert.deepEqual(navigations, [])
  assert.ok(container.querySelector('input[name="password"]'))
  passwordFails = false
  await submit()
  assert.deepEqual(navigations, ['/'])
})
