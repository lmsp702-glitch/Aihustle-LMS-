export const MOCK_INTERVIEW_SETUP_STORAGE_KEY = 'lms.mock-interview-setup'
export const MOCK_INTERVIEW_REVIEW_STORAGE_KEY = 'lms.mock-interview-review'

export const DEFAULT_MOCK_INTERVIEW_SETUP = {
  jobRole: '',
  customJobRole: '',
  experience: '',
  interviewType: '',
  difficulty: '',
  interviewLanguage: '',
  answerMode: '',
}

export const DEFAULT_MOCK_INTERVIEW_REVIEW_SETUP = {
  duration: '',
  interviewerExperience: '',
  interviewerGender: '',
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

    const setup = {
      ...DEFAULT_MOCK_INTERVIEW_SETUP,
      ...savedSetup,
    }

    if (setup.interviewLanguage !== 'en' && setup.interviewLanguage !== 'fr') {
      setup.interviewLanguage = ''
    }

    return setup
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

export function readMockInterviewReviewSetup(storage = globalThis.sessionStorage) {
  if (!storage || typeof storage.getItem !== 'function') {
    return { ...DEFAULT_MOCK_INTERVIEW_REVIEW_SETUP }
  }

  try {
    const savedSetup = JSON.parse(storage.getItem(MOCK_INTERVIEW_REVIEW_STORAGE_KEY))
    if (!savedSetup || typeof savedSetup !== 'object') {
      return { ...DEFAULT_MOCK_INTERVIEW_REVIEW_SETUP }
    }

    return {
      ...DEFAULT_MOCK_INTERVIEW_REVIEW_SETUP,
      ...savedSetup,
    }
  } catch {
    return { ...DEFAULT_MOCK_INTERVIEW_REVIEW_SETUP }
  }
}

export function saveMockInterviewReviewSetup(setup, storage = globalThis.sessionStorage) {
  if (!storage || typeof storage.setItem !== 'function') return false

  try {
    storage.setItem(MOCK_INTERVIEW_REVIEW_STORAGE_KEY, JSON.stringify(setup))
    return true
  } catch {
    return false
  }
}
