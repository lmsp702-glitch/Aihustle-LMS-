const studentDashboardVisitKey = 'lms.student-dashboard-visited'

function getVisitKey(studentId) {
  return studentId
    ? `${studentDashboardVisitKey}:${encodeURIComponent(String(studentId))}`
    : ''
}

export function isReturningStudentVisit(studentId, storage = globalThis.localStorage) {
  const key = getVisitKey(studentId)
  if (!key || !storage) return false
  try {
    return storage.getItem(key) === 'true'
  } catch (error) {
    console.warn('Student dashboard welcome state could not be read.', error)
    return false
  }
}

export function getStudentWelcomeGreeting(studentId, storage = globalThis.localStorage) {
  return isReturningStudentVisit(studentId, storage) ? 'Welcome back' : 'Welcome'
}

export function recordStudentDashboardVisit(studentId, storage = globalThis.localStorage) {
  const key = getVisitKey(studentId)
  if (!key || !storage) return false
  try {
    storage.setItem(key, 'true')
    return true
  } catch (error) {
    console.warn('Student dashboard welcome state could not be saved.', error)
    return false
  }
}
