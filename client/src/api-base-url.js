const configuredApiBaseUrl = (
  import.meta.env.VITE_API_URL?.trim() ||
  (import.meta.env.DEV ? 'http://127.0.0.1:8000/api' : '')
).replace(/\/+$/, '')

if (!configuredApiBaseUrl) {
  throw new Error('VITE_API_URL must be configured for production builds.')
}

export const API_BASE_URL = /\/api$/i.test(configuredApiBaseUrl)
  ? configuredApiBaseUrl
  : `${configuredApiBaseUrl}/api`
