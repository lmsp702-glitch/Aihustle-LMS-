let cachedAuthToken = null
let cachedDashboardData = {
  recordings: null,
  interviews: null,
}

export function readMockInterviewAuthToken() {
  try {
    const savedAuth = sessionStorage.getItem('lms.auth')
    const auth = savedAuth ? JSON.parse(savedAuth) : null
    return typeof auth?.token === 'string' && auth.token ? auth.token : null
  } catch {
    return null
  }
}

export function getMockInterviewDashboardCache(authToken) {
  return authToken && authToken === cachedAuthToken ? cachedDashboardData : null
}

export function setMockInterviewDashboardCache(authToken, updates) {
  if (!authToken || !updates || typeof updates !== 'object') return

  if (authToken !== cachedAuthToken) {
    cachedAuthToken = authToken
    cachedDashboardData = {
      recordings: null,
      interviews: null,
    }
  }

  if (Array.isArray(updates.recordings)) {
    cachedDashboardData = { ...cachedDashboardData, recordings: updates.recordings }
  }
  if (Array.isArray(updates.interviews)) {
    cachedDashboardData = { ...cachedDashboardData, interviews: updates.interviews }
  }
}
