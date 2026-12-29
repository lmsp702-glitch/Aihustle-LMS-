export const MOCK_INTERVIEW_SETUP_STORAGE_KEY = 'lms.mock-interview-setup'
export const MOCK_INTERVIEW_REVIEW_STORAGE_KEY = 'lms.mock-interview-review'
export const MOCK_INTERVIEW_SESSION_STORAGE_KEY = 'lms.mock-interview-session'
export const MOCK_INTERVIEW_DRAFTS_STORAGE_PREFIX = 'lms.mock-interview-drafts:'

export const MOCK_INTERVIEW_ROLE_TRANSLATION_KEYS = {
  'Frontend Developer': 'mockInterview.setup.roles.frontendDeveloper',
  'Backend Developer': 'mockInterview.setup.roles.backendDeveloper',
  'Full Stack Developer': 'mockInterview.setup.roles.fullStackDeveloper',
  'Mobile App Developer': 'mockInterview.setup.roles.mobileAppDeveloper',
  'Python Developer': 'mockInterview.setup.roles.pythonDeveloper',
  'Java Developer': 'mockInterview.setup.roles.javaDeveloper',
  'Data Analyst': 'mockInterview.setup.roles.dataAnalyst',
  'UI/UX Designer': 'mockInterview.setup.roles.uiUxDesigner',
  'DevOps Engineer': 'mockInterview.setup.roles.devOpsEngineer',
  'Software Tester / QA': 'mockInterview.setup.roles.softwareTesterQa',
  'Product Manager': 'mockInterview.setup.roles.productManager',
  'Other (Specify)': 'mockInterview.setup.roles.otherSpecify',
}

export const MOCK_INTERVIEW_DURATION_QUESTION_COUNTS = {
  2: 2,
  5: 4,
  10: 6,
  15: 10,
  20: 13,
}

export function getMockInterviewQuestionCount(duration) {
  return MOCK_INTERVIEW_DURATION_QUESTION_COUNTS[String(duration || '').trim()] || null
}

export const DEFAULT_MOCK_INTERVIEW_SETUP = {
  jobRole: '',
  customJobRole: '',
  experience: '',
  interviewType: '',
  difficulty: '',
  answerMode: '',
}

export const DEFAULT_MOCK_INTERVIEW_REVIEW_SETUP = {
  duration: '',
  interviewerExperience: 'character',
  interviewerGender: 'female',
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
      jobRole: typeof savedSetup.jobRole === 'string' ? savedSetup.jobRole : '',
      customJobRole: typeof savedSetup.customJobRole === 'string' ? savedSetup.customJobRole : '',
      experience: typeof savedSetup.experience === 'string' ? savedSetup.experience : '',
      interviewType: typeof savedSetup.interviewType === 'string' ? savedSetup.interviewType : '',
      difficulty: typeof savedSetup.difficulty === 'string' ? savedSetup.difficulty : '',
      answerMode: typeof savedSetup.answerMode === 'string' ? savedSetup.answerMode : '',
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

export function readMockInterviewReviewSetup(storage = globalThis.sessionStorage) {
  if (!storage || typeof storage.getItem !== 'function') {
    return { ...DEFAULT_MOCK_INTERVIEW_REVIEW_SETUP }
  }

  try {
    const savedSetup = JSON.parse(storage.getItem(MOCK_INTERVIEW_REVIEW_STORAGE_KEY))
    if (!savedSetup || typeof savedSetup !== 'object') {
      return { ...DEFAULT_MOCK_INTERVIEW_REVIEW_SETUP }
    }

    const duration = String(savedSetup.duration || '').trim()
    const interviewerExperience = savedSetup.interviewerExperience === 'voice'
      ? 'voice'
      : savedSetup.interviewerExperience === 'character'
        ? 'character'
        : ''
    const interviewerGender = savedSetup.interviewerGender === 'male'
      ? 'male'
      : savedSetup.interviewerGender === 'female'
        ? 'female'
        : ''
    return {
      duration: getMockInterviewQuestionCount(duration) ? duration : '',
      interviewerExperience: interviewerExperience || 'character',
      interviewerGender: interviewerGender || 'female',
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

export function readMockInterviewSession(storage = globalThis.sessionStorage) {
  if (!storage || typeof storage.getItem !== 'function') {
    return null
  }

  try {
    const savedSession = JSON.parse(storage.getItem(MOCK_INTERVIEW_SESSION_STORAGE_KEY))
    if (
      !savedSession
      || typeof savedSession !== 'object'
      || typeof savedSession.sessionId !== 'string'
      || !Array.isArray(savedSession.questions)
      || savedSession.questions.length === 0
    ) {
      return null
    }
    return savedSession
  } catch {
    return null
  }
}

export function saveMockInterviewSession(session, storage = globalThis.sessionStorage) {
  if (!storage || typeof storage.setItem !== 'function' || !session || typeof session !== 'object') {
    return false
  }

  try {
    storage.setItem(MOCK_INTERVIEW_SESSION_STORAGE_KEY, JSON.stringify(session))
    return true
  } catch {
    return false
  }
}

export function clearMockInterviewSession(storage = globalThis.sessionStorage) {
  if (!storage || typeof storage.removeItem !== 'function') return false

  try {
    storage.removeItem(MOCK_INTERVIEW_SESSION_STORAGE_KEY)
    return true
  } catch {
    return false
  }
}

export function getMockInterviewDraftsStorageKey(sessionId) {
  const normalized = typeof sessionId === 'string' ? sessionId.trim() : ''
  return normalized ? `${MOCK_INTERVIEW_DRAFTS_STORAGE_PREFIX}${normalized}` : ''
}

export function readMockInterviewDraftAnswers(sessionId, storage = globalThis.sessionStorage) {
  const storageKey = getMockInterviewDraftsStorageKey(sessionId)
  if (!storageKey || !storage || typeof storage.getItem !== 'function') {
    return {}
  }

  try {
    const savedDrafts = JSON.parse(storage.getItem(storageKey))
    if (!savedDrafts || typeof savedDrafts !== 'object' || Array.isArray(savedDrafts)) {
      return {}
    }

    const sanitized = {}
    for (const [questionId, value] of Object.entries(savedDrafts)) {
      if (typeof value === 'string') {
        sanitized[questionId] = value
      }
    }
    return sanitized
  } catch {
    return {}
  }
}

export function saveMockInterviewDraftAnswers(sessionId, answers, storage = globalThis.sessionStorage) {
  const storageKey = getMockInterviewDraftsStorageKey(sessionId)
  if (!storageKey || !storage || typeof storage.setItem !== 'function' || !answers || typeof answers !== 'object' || Array.isArray(answers)) {
    return false
  }

  try {
    const sanitized = {}
    for (const [questionId, value] of Object.entries(answers)) {
      if (typeof value === 'string') {
        sanitized[questionId] = value
      }
    }
    storage.setItem(storageKey, JSON.stringify(sanitized))
    return true
  } catch {
    return false
  }
}
