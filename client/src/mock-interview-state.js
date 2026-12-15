import { normalizeStudentLanguage } from './i18n/translator.js'

export const MOCK_INTERVIEW_SETUP_STORAGE_KEY = 'lms.mock-interview-setup'

export const DEFAULT_MOCK_INTERVIEW_SETUP = {
  jobRole: 'Frontend Developer',
  customJobRole: '',
  experience: 'entry',
  interviewType: 'technical',
  difficulty: 'intermediate',
  interviewLanguage: 'en',
  answerMode: 'voice',
}

export function readMockInterviewSetup(storage = globalThis.sessionStorage) {
  if (!storage || typeof storage.getItem !== 'function') {
    return { ...DEFAULT_MOCK_INTERVIEW_SETUP }
  }

  try {
    const savedSetup = JSON.parse(storage.getItem(MOCK_INTERVIEW_SETUP_STORAGE_KEY))
    if (!savedSetup || typeof savedSetup !== 'object') {
      return { ...DEFAULT_MOCK_INTERVIEW_SETUP }
    }

    return {
      ...DEFAULT_MOCK_INTERVIEW_SETUP,
      ...savedSetup,
      interviewLanguage: normalizeStudentLanguage(savedSetup.interviewLanguage),
    }
  } catch {
    return { ...DEFAULT_MOCK_INTERVIEW_SETUP }
  }
}

export function saveMockInterviewSetup(setup, storage = globalThis.sessionStorage) {
  if (!storage || typeof storage.setItem !== 'function') return false

  try {
    storage.setItem(MOCK_INTERVIEW_SETUP_STORAGE_KEY, JSON.stringify(setup))
    return true
  } catch {
    return false
  }
}
