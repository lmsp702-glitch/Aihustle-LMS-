import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { beginAuthSessionOperation, fetchWithAuth } from './auth-session.js'

const originalFetch = globalThis.fetch
const originalSessionStorage = globalThis.sessionStorage
const originalWindow = globalThis.window
const originalCustomEvent = globalThis.CustomEvent

afterEach(() => {
  globalThis.fetch = originalFetch
  if (originalSessionStorage === undefined) delete globalThis.sessionStorage
  else globalThis.sessionStorage = originalSessionStorage
  if (originalWindow === undefined) delete globalThis.window
  else globalThis.window = originalWindow
  if (originalCustomEvent === undefined) delete globalThis.CustomEvent
  else globalThis.CustomEvent = originalCustomEvent
})

function installSessionStorage() {
  const values = new Map()
  globalThis.sessionStorage = {
    getItem: (key) => values.get(key) || null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  }
  return values
}

function makeToken(expiresAtSeconds) {
  const payload = Buffer.from(JSON.stringify({ exp: expiresAtSeconds })).toString('base64url')
  return `header.${payload}.signature`
}

test('authenticated requests refresh an expired token and retry with the new token', async () => {
  const storedValues = installSessionStorage()
  globalThis.sessionStorage.setItem('lms.auth', JSON.stringify({
    token: 'expired-access-token',
    refreshToken: 'refresh-token',
    user: { id: 'student-1', role: 'student' },
  }))
  const requests = []
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options })
    if (url.endsWith('/auth/refresh/')) {
      return new Response(JSON.stringify({
        token: 'new-access-token',
        refresh: 'new-refresh-token',
        user: { id: 'student-1', role: 'student' },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    if (requests.filter(({ url: requestUrl }) => requestUrl.endsWith('/enrollments')).length === 1) {
      return new Response(JSON.stringify({ message: 'The access token is invalid or expired.' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    return new Response(JSON.stringify({ enrollment: { _id: 'enrollment-1' } }), {
      status: 201,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  const response = await fetchWithAuth(
    'https://lms.example/api/enrollments',
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
    'https://lms.example/api',
    'expired-access-token',
  )

  assert.equal(response.status, 201)
  assert.equal(requests.length, 3)
  assert.equal(requests[0].options.headers.get('Authorization'), 'Bearer expired-access-token')
  assert.equal(requests[1].options.credentials, 'include')
  assert.equal(requests[2].options.headers.get('Authorization'), 'Bearer new-access-token')
  assert.deepEqual(JSON.parse(storedValues.get('lms.auth')), {
    token: 'new-access-token',
    refreshToken: 'new-refresh-token',
    user: { id: 'student-1', role: 'student' },
  })
})

test('refreshes near-expiry access tokens before notifications and upload-signature requests', async () => {
  const storedValues = installSessionStorage()
  const refreshToken = 'refresh-token'
  globalThis.sessionStorage.setItem('lms.auth', JSON.stringify({
    token: makeToken(Math.floor(Date.now() / 1000) + 20),
    refreshToken,
    user: { id: 'admin-1', role: 'main_admin' },
  }))
  const requests = []
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options })
    if (url.endsWith('/auth/refresh/')) {
      return new Response(JSON.stringify({
        token: makeToken(Math.floor(Date.now() / 1000) + 1800),
        refresh: refreshToken,
        user: { id: 'admin-1', role: 'main_admin' },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  const protectedPaths = [
    '/notifications/me',
    '/admin/courses/course-1/modules/module-1/lessons/lesson-1/media/video/signature',
  ]
  for (const path of protectedPaths) {
    const response = await fetchWithAuth(
      `https://lms.example/api${path}`,
      { method: path.includes('/signature') ? 'POST' : 'GET' },
      'https://lms.example/api',
      'stale-captured-token',
    )
    assert.equal(response.status, 200)
  }

  assert.equal(requests.filter(({ url }) => url.endsWith('/auth/refresh/')).length, 1)
  assert.equal(requests[1].options.headers.get('Authorization'), `Bearer ${JSON.parse(storedValues.get('lms.auth')).token}`)
  assert.equal(requests[2].options.headers.get('Authorization'), requests[1].options.headers.get('Authorization'))
})

test('simultaneous requests share a single refresh and use its latest token', async () => {
  installSessionStorage()
  const refreshToken = 'refresh-token'
  globalThis.sessionStorage.setItem('lms.auth', JSON.stringify({
    token: makeToken(Math.floor(Date.now() / 1000) + 10),
    refreshToken,
    user: { id: 'admin-1', role: 'main_admin' },
  }))
  const requests = []
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options })
    if (url.endsWith('/auth/refresh/')) {
      await new Promise((resolve) => setTimeout(resolve, 10))
      return new Response(JSON.stringify({
        token: makeToken(Math.floor(Date.now() / 1000) + 1800),
        refresh: refreshToken,
        user: { id: 'admin-1', role: 'main_admin' },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })
  }

  const responses = await Promise.all([
    fetchWithAuth('https://lms.example/api/notifications/me', {}, 'https://lms.example/api', 'old-token'),
    fetchWithAuth('https://lms.example/api/admin/overview', {}, 'https://lms.example/api', 'old-token'),
  ])

  assert.deepEqual(responses.map((response) => response.status), [200, 200])
  assert.equal(requests.filter(({ url }) => url.endsWith('/auth/refresh/')).length, 1)
  const protectedRequests = requests.filter(({ url }) => !url.endsWith('/auth/refresh/'))
  assert.equal(protectedRequests.length, 2)
  assert.ok(protectedRequests.every(({ options }) => options.headers.get('Authorization').includes('Bearer header.')))
})

test('refreshes once when the backend returns its JWT failure in the detail field', async () => {
  const storedValues = installSessionStorage()
  const originalToken = makeToken(Math.floor(Date.now() / 1000) + 600)
  globalThis.sessionStorage.setItem('lms.auth', JSON.stringify({
    token: originalToken,
    refreshToken: 'refresh-token',
    user: { id: 'admin-1', role: 'main_admin' },
  }))
  const requests = []
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options })
    if (url.endsWith('/auth/refresh/')) {
      return new Response(JSON.stringify({
        token: makeToken(Math.floor(Date.now() / 1000) + 1900),
        refresh: 'refresh-token',
        user: { id: 'admin-1', role: 'main_admin' },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    if (requests.filter(({ url: requestUrl }) => requestUrl.endsWith('/notifications/me')).length === 1) {
      return new Response(JSON.stringify({ detail: 'Invalid or expired access token.' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })
  }

  const response = await fetchWithAuth(
    'https://lms.example/api/notifications/me',
    {},
    'https://lms.example/api',
    originalToken,
  )

  assert.equal(response.status, 200)
  assert.equal(requests.filter(({ url }) => url.endsWith('/notifications/me')).length, 2)
  assert.equal(requests.filter(({ url }) => url.endsWith('/auth/refresh/')).length, 1)
  assert.equal(requests[2].options.headers.get('Authorization'), `Bearer ${JSON.parse(storedValues.get('lms.auth')).token}`)
})

test('does not refresh forbidden responses', async () => {
  installSessionStorage()
  globalThis.sessionStorage.setItem('lms.auth', JSON.stringify({
    token: 'valid-access-token',
    refreshToken: 'refresh-token',
    user: { id: 'student-1', role: 'student' },
  }))
  const requests = []
  globalThis.fetch = async (url) => {
    requests.push(url)
    return new Response('{}', { status: 403, headers: { 'Content-Type': 'application/json' } })
  }

  const response = await fetchWithAuth(
    'https://lms.example/api/admin/overview',
    {},
    'https://lms.example/api',
    'valid-access-token',
  )

  assert.equal(response.status, 403)
  assert.deepEqual(requests, ['https://lms.example/api/admin/overview'])
})

test('defers session-expiry navigation events until an active video upload completes', async () => {
  installSessionStorage()
  globalThis.sessionStorage.setItem('lms.auth', JSON.stringify({
    token: 'expired-access-token',
    refreshToken: 'expired-refresh-token',
    user: { id: 'admin-1', role: 'main_admin' },
  }))
  const events = []
  globalThis.window = { dispatchEvent: (event) => events.push(event) }
  globalThis.CustomEvent = class {
    constructor(type, options) {
      this.type = type
      this.detail = options?.detail
    }
  }
  globalThis.fetch = async (url) => new Response(
    JSON.stringify({ detail: `Invalid or expired ${url.endsWith('/auth/refresh/') ? 'refresh' : 'access'} token.` }),
    {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    },
  )

  const finishUpload = beginAuthSessionOperation()
  try {
    const response = await fetchWithAuth(
      'https://lms.example/api/admin/courses/course-1/modules/module-1/lessons/lesson-1/media/video/signature',
      {},
      'https://lms.example/api',
      'expired-access-token',
    )
    assert.equal(response.status, 401)
    assert.deepEqual(events, [])
  } finally {
    finishUpload()
  }

  assert.deepEqual(events.map((event) => event.type), [
    'lms:auth-expired',
    'lms:auth-operation-idle',
  ])
})

test('expired sessions without a refresh token remain rejected', async () => {
  installSessionStorage()
  const requests = []
  globalThis.fetch = async (url) => {
    requests.push(url)
    if (url.endsWith('/auth/refresh/')) {
      return new Response(JSON.stringify({ message: 'Your session has expired. Sign in again.' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    return new Response(JSON.stringify({ message: 'A valid access token is required.' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  const response = await fetchWithAuth(
    'https://lms.example/api/enrollments',
    { method: 'POST', body: '{}' },
    'https://lms.example/api',
    'stale-access-token',
  )

  assert.equal(response.status, 401)
  assert.deepEqual(requests, [
    'https://lms.example/api/enrollments',
  ])
})

test('a rejected refresh token clears the session and does not retry the protected request', async () => {
  const storedValues = installSessionStorage()
  globalThis.sessionStorage.setItem('lms.auth', JSON.stringify({
    token: 'expired-access-token',
    refreshToken: 'expired-refresh-token',
    user: { id: 'admin-1', role: 'main_admin' },
  }))
  const requests = []
  globalThis.fetch = async (url) => {
    requests.push(url)
    if (url.endsWith('/auth/refresh/')) {
      return new Response(JSON.stringify({ detail: 'Invalid or expired refresh token.' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    return new Response(JSON.stringify({ detail: 'Invalid or expired access token.' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  const response = await fetchWithAuth(
    'https://lms.example/api/notifications/me',
    {},
    'https://lms.example/api',
    'expired-access-token',
  )

  assert.equal(response.status, 401)
  assert.equal(storedValues.has('lms.auth'), false)
  assert.deepEqual(requests, [
    'https://lms.example/api/notifications/me',
    'https://lms.example/api/auth/refresh/',
  ])
})
