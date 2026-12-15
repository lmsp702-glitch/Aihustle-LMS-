import { normalizeStudentLanguage } from './i18n/translator.js'

export const MOCK_INTERVIEW_LANGUAGE_STORAGE_KEY = 'lms.mock-interview-language'

export function readMockInterviewLanguage(dashboardLanguage, storage = globalThis.sessionStorage) {
  if (storage && typeof storage.getItem === 'function') {
    try {
      const savedLanguage = storage.getItem(MOCK_INTERVIEW_LANGUAGE_STORAGE_KEY)
      if (savedLanguage === 'en' || savedLanguage === 'fr') {
        return savedLanguage
      }
    } catch {
      // Fall back to the Dashboard language when session storage is unavailable.
    }
  }

  return normalizeStudentLanguage(dashboardLanguage)
}

export function saveMockInterviewLanguage(language, storage = globalThis.sessionStorage) {
  const normalized = normalizeStudentLanguage(language)
  if (!storage || typeof storage.setItem !== 'function') return false

  try {
    storage.setItem(MOCK_INTERVIEW_LANGUAGE_STORAGE_KEY, normalized)
    return true
  } catch {
    return false
  }
}
