import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MOCK_INTERVIEW_DRAFTS_STORAGE_PREFIX,
  MOCK_INTERVIEW_DURATION_QUESTION_COUNTS,
  MOCK_INTERVIEW_REVIEW_STORAGE_KEY,
  MOCK_INTERVIEW_SESSION_STORAGE_KEY,
  MOCK_INTERVIEW_SETUP_STORAGE_KEY,
  clearMockInterviewSession,
  getMockInterviewDraftsStorageKey,
  getMockInterviewQuestionCount,
  readMockInterviewDraftAnswers,
  readMockInterviewReviewSetup,
  readMockInterviewSession,
  readMockInterviewSetup,
  saveMockInterviewDraftAnswers,
  saveMockInterviewReviewSetup,
  saveMockInterviewSession,
  saveMockInterviewSetup,
} from './mock-interview-state.js'

function createMemoryStorage() {
  const store = new Map()
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => {
      store.set(key, String(value))
    },
  }
}

test('persists and restores the complete interview setup without separate interviewLanguage state', () => {
  const storage = createMemoryStorage()
  const setup = {
    jobRole: 'Other (Specify)',
    customJobRole: 'Platform Engineer',
    experience: 'mid',
    interviewType: 'mixed',
    difficulty: 'advanced',
    answerMode: 'text',
  }

  assert.equal(saveMockInterviewSetup(setup, storage), true)
  assert.equal(
    storage.getItem(MOCK_INTERVIEW_SETUP_STORAGE_KEY),
    JSON.stringify(setup),
  )
  assert.deepEqual(readMockInterviewSetup(storage), setup)

  storage.setItem(
    MOCK_INTERVIEW_SETUP_STORAGE_KEY,
    JSON.stringify({ ...setup, interviewLanguage: 'fr' }),
  )
  assert.deepEqual(readMockInterviewSetup(storage), setup)
})

test('returns safe defaults for missing or invalid setup storage', () => {
  const storage = createMemoryStorage()

  assert.equal(readMockInterviewSetup(storage).jobRole, '')
  storage.setItem(MOCK_INTERVIEW_SETUP_STORAGE_KEY, '{invalid')
  assert.equal(readMockInterviewSetup(storage).experience, '')
})

test('returns default review preferences when missing and persists duration and interviewer voice preferences', () => {
  const storage = createMemoryStorage()
  const emptyReviewSetup = readMockInterviewReviewSetup(storage)

  assert.deepEqual(emptyReviewSetup, {
    duration: '',
    interviewerExperience: 'character',
    interviewerGender: 'female',
  })
  const reviewSetup = {
    duration: '20',
    interviewerExperience: 'voice',
    interviewerGender: 'female',
  }
  assert.equal(saveMockInterviewReviewSetup(reviewSetup, storage), true)
  assert.equal(
    storage.getItem(MOCK_INTERVIEW_REVIEW_STORAGE_KEY),
    JSON.stringify(reviewSetup),
  )
  assert.deepEqual(readMockInterviewReviewSetup(storage), reviewSetup)
})

test('derives exact question counts from supported durations and stores sessions safely', () => {
  assert.deepEqual(MOCK_INTERVIEW_DURATION_QUESTION_COUNTS, {
    2: 2,
    10: 6,
    15: 10,
    20: 13,
  })
  assert.equal(getMockInterviewQuestionCount('2'), 2)
  assert.equal(getMockInterviewQuestionCount('10'), 6)
  assert.equal(getMockInterviewQuestionCount('15'), 10)
  assert.equal(getMockInterviewQuestionCount('20'), 13)
  assert.equal(getMockInterviewQuestionCount('30'), null)
  assert.equal(getMockInterviewQuestionCount('99'), null)

  const store = new Map()
  const storage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  }

  const generatedSession = {
    sessionId: 'sess-123',
    questionCount: 6,
    language: 'en',
    questions: [{ id: 'q-1', question: 'Explain closures in JavaScript.', category: 'technical', difficulty: 'intermediate' }],
  }
  assert.equal(saveMockInterviewSession(generatedSession, storage), true)
  assert.equal(storage.getItem(MOCK_INTERVIEW_SESSION_STORAGE_KEY), JSON.stringify(generatedSession))
  assert.deepEqual(readMockInterviewSession(storage), generatedSession)

  storage.setItem(MOCK_INTERVIEW_SESSION_STORAGE_KEY, JSON.stringify({ sessionId: 'sess-123', questions: [] }))
  assert.equal(readMockInterviewSession(storage), null)

  assert.equal(clearMockInterviewSession(storage), true)
  assert.equal(readMockInterviewSession(storage), null)
})

test('mock-interview draft answers persist per sessionId and isolate sessions', () => {
  const storage = createMemoryStorage()

  assert.equal(getMockInterviewDraftsStorageKey('sess-1'), `${MOCK_INTERVIEW_DRAFTS_STORAGE_PREFIX}sess-1`)
  assert.equal(getMockInterviewDraftsStorageKey(''), '')

  assert.equal(saveMockInterviewDraftAnswers('sess-1', { 'q-1': 'Answer A', 'q-2': 123 }, storage), true)
  assert.equal(saveMockInterviewDraftAnswers('sess-2', { 'q-1': 'Answer B' }, storage), true)

  assert.deepEqual(readMockInterviewDraftAnswers('sess-1', storage), { 'q-1': 'Answer A' })
  assert.deepEqual(readMockInterviewDraftAnswers('sess-2', storage), { 'q-1': 'Answer B' })
  assert.deepEqual(readMockInterviewDraftAnswers('sess-3', storage), {})

  storage.setItem(getMockInterviewDraftsStorageKey('sess-bad'), '{invalid-json')
  assert.deepEqual(readMockInterviewDraftAnswers('sess-bad', storage), {})
  storage.setItem(getMockInterviewDraftsStorageKey('sess-array'), JSON.stringify(['unexpected']))
  assert.deepEqual(readMockInterviewDraftAnswers('sess-array', storage), {})
})
