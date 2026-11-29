const ACCESS_TOKEN_REFRESH_WINDOW_MS = 60 * 1000
const refreshRequests = new Map()
let sessionExpiryNotified = false
let activeAuthSessionOperations = 0
let pendingSessionExpiryMessage = ''

const accessTokenFailureMessages = new Set([
  'a valid access token is required.',
  'an access token is required.',
  'authentication credentials were not provided.',
  'authentication is required.',
  'invalid or expired access token.',
  'the access token is invalid.',
  'the access token is invalid or expired.',
])

const invalidSessionMessages = new Set([
  ...accessTokenFailureMessages,
  'the token role is no longer valid.',
  'token role is no longer valid.',
  'user account is unavailable.',
])

function readAuthSession() {
  try {
    const storedAuth = sessionStorage.getItem('lms.auth')
    return storedAuth ? JSON.parse(storedAuth) : null
  } catch {
    return null
  }
}

function tokenExpiresAt(token) {
  if (typeof token !== 'string') return null
  const payload = token.split('.')[1]
  if (!payload || typeof globalThis.atob !== 'function') return null
  try {
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/')
    const decoded = globalThis.atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '='))
    const expiration = Number(JSON.parse(decoded).exp)
    return Number.isFinite(expiration) ? expiration * 1000 : null
  } catch {
    return null
  }
}

function currentMessage(result) {
  const message = result?.detail ?? result?.message
  return typeof message === 'string' ? message.trim().toLowerCase() : ''
}

function isAccessTokenFailure(result) {
  return accessTokenFailureMessages.has(currentMessage(result))
}

function isSameSession(current, expected) {
  if (!current || !expected) return false
  return current.user?.id === expected.user?.id
    && current.refreshToken === expected.refreshToken
}

function notifySessionExpired(expected, message) {
  const current = readAuthSession()
  if (expected && current && !isSameSession(current, expected)) return

  try {
    if (!expected || isSameSession(current, expected)) {
      sessionStorage.removeItem('lms.auth')
    }
  } catch {}

  if (sessionExpiryNotified) return
  sessionExpiryNotified = true
  console.warn('[auth-session] session_expired')
  if (activeAuthSessionOperations > 0) {
    pendingSessionExpiryMessage = message || 'Your session expired. Please sign in again.'
    return
  }
  dispatchSessionExpired(message)
}

function dispatchSessionExpired(message) {
  if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
    window.dispatchEvent(new CustomEvent('lms:auth-expired', {
      detail: { message: message || 'Your session expired. Please sign in again.' },
    }))
  }
}

export function hasActiveAuthSessionOperation() {
  return activeAuthSessionOperations > 0
}

export function beginAuthSessionOperation() {
  activeAuthSessionOperations += 1
  let completed = false
  return () => {
    if (completed) return
    completed = true
    activeAuthSessionOperations = Math.max(0, activeAuthSessionOperations - 1)
    if (activeAuthSessionOperations > 0) return

    if (pendingSessionExpiryMessage) {
      const message = pendingSessionExpiryMessage
      pendingSessionExpiryMessage = ''
      dispatchSessionExpired(message)
    }
    if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent('lms:auth-operation-idle'))
    }
  }
}

export function isInvalidSessionResponse(response, result) {
  return response.status === 401 && invalidSessionMessages.has(currentMessage(result))
}

export async function refreshAuthSession(apiBaseUrl, previousAuth = null) {
  const storedAuth = readAuthSession()
  if (!storedAuth || typeof storedAuth.refreshToken !== 'string' || !storedAuth.refreshToken) {
    return null
  }

  if (previousAuth && storedAuth.token !== previousAuth.token) {
    const expiresAt = tokenExpiresAt(storedAuth.token)
    if (expiresAt === null || expiresAt > Date.now() + ACCESS_TOKEN_REFRESH_WINDOW_MS) {
      return storedAuth
    }
  }

  const requestKey = `${storedAuth.user?.id || ''}:${storedAuth.refreshToken}`
  const inFlightRefresh = refreshRequests.get(requestKey)
  if (inFlightRefresh) return inFlightRefresh

  const request = (async () => {
    let response
    try {
      response = await fetch(`${apiBaseUrl}/auth/refresh/`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh: storedAuth.refreshToken }),
      })
    } catch (error) {
      console.warn('[auth-session] refresh_request_failed', {
        errorType: error instanceof Error ? error.name : 'UnknownError',
      })
      throw new Error('Your session could not be refreshed. Check your connection and try again.')
    }

    const result = await response.json().catch(() => null)
    if (response.status === 401 || response.status === 403) {
      console.warn('[auth-session] refresh_rejected', { status: response.status })
      notifySessionExpired(storedAuth, 'Your session expired. Please sign in again.')
      return null
    }
    if (!response.ok) {
      console.warn('[auth-session] refresh_failed', { status: response.status })
      throw new Error('Your session could not be refreshed. Please try again.')
    }
    if (
      typeof result?.token !== 'string' ||
      typeof result?.user?.id !== 'string' ||
      result.user.id !== storedAuth.user?.id
    ) {
      console.error('[auth-session] refresh_response_invalid')
      notifySessionExpired(storedAuth, 'Your session could not be verified. Please sign in again.')
      return null
    }

    const currentAuth = readAuthSession()
    if (!isSameSession(currentAuth, storedAuth)) {
      return currentAuth?.user?.id === storedAuth.user?.id
        && currentAuth?.user?.role === storedAuth.user?.role
        ? currentAuth
        : null
    }
    const refreshedAuth = {
      ...storedAuth,
      token: result.token,
      refreshToken: typeof result.refresh === 'string' && result.refresh ? result.refresh : storedAuth.refreshToken,
      user: result.user,
    }
    sessionStorage.setItem('lms.auth', JSON.stringify(refreshedAuth))
    sessionExpiryNotified = false
    return refreshedAuth
  })()

  refreshRequests.set(requestKey, request)
  try {
    return await request
  } finally {
    if (refreshRequests.get(requestKey) === request) refreshRequests.delete(requestKey)
  }
}

async function getFreshAuthSession(apiBaseUrl, fallbackToken) {
  const storedAuth = readAuthSession()
  if (!storedAuth || typeof storedAuth.token !== 'string' || !storedAuth.token) {
    if (typeof fallbackToken === 'string' && fallbackToken) return { token: fallbackToken }
    return null
  }

  const expiresAt = tokenExpiresAt(storedAuth.token)
  if (expiresAt === null || expiresAt > Date.now() + ACCESS_TOKEN_REFRESH_WINDOW_MS) {
    return storedAuth
  }

  try {
    const refreshedAuth = await refreshAuthSession(apiBaseUrl, storedAuth)
    if (refreshedAuth?.token) return refreshedAuth
  } catch {
    if (expiresAt > Date.now()) return storedAuth
  }

  notifySessionExpired(storedAuth, 'Your session expired. Please sign in again.')
  return null
}

export async function getFreshAccessToken(apiBaseUrl, fallbackToken) {
  const auth = await getFreshAuthSession(apiBaseUrl, fallbackToken)
  if (!auth?.token) {
    throw new Error('Your session expired. Please sign in again.')
  }
  return auth.token
}

export async function fetchWithAuth(url, options = {}, apiBaseUrl, token) {
  const auth = await getFreshAuthSession(apiBaseUrl, token)
  if (!auth?.token) {
    throw new Error('Your session expired. Please sign in again.')
  }

  const send = (accessToken) => {
    const headers = new Headers(options.headers)
    headers.set('Authorization', `Bearer ${accessToken}`)
    return fetch(url, {
      ...options,
      credentials: 'include',
      headers,
    })
  }

  const response = await send(auth.token)
  if (response.status !== 401) return response
  const result = await response.clone().json().catch(() => null)
  if (!isAccessTokenFailure(result)) {
    if (isInvalidSessionResponse(response, result)) {
      notifySessionExpired(auth, 'Your session is no longer valid. Please sign in again.')
    }
    return response
  }

  let refreshedAuth
  try {
    refreshedAuth = await refreshAuthSession(apiBaseUrl, auth)
  } catch {
    notifySessionExpired(auth, 'Your session could not be refreshed. Please sign in again.')
    return response
  }
  if (!refreshedAuth?.token) {
    notifySessionExpired(auth, 'Your session expired. Please sign in again.')
    return response
  }
  if (refreshedAuth.token === auth.token) return response

  const retryResponse = await send(refreshedAuth.token)
  if (retryResponse.status === 401) {
    const retryResult = await retryResponse.clone().json().catch(() => null)
    if (isInvalidSessionResponse(retryResponse, retryResult)) {
      notifySessionExpired(refreshedAuth, 'Your session is no longer valid. Please sign in again.')
    }
  }
  return retryResponse
}
