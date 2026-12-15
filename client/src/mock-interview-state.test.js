import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MOCK_INTERVIEW_SETUP_STORAGE_KEY,
  readMockInterviewSetup,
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

test('persists and restores the complete interview setup', () => {
  const storage = createMemoryStorage()
  const setup = {
    jobRole: 'Other (Specify)',
    customJobRole: 'Platform Engineer',
    experience: 'mid',
    interviewType: 'mixed',
    difficulty: 'advanced',
    interviewLanguage: 'fr',
    answerMode: 'text',
  }

  assert.equal(saveMockInterviewSetup(setup, storage), true)
  assert.equal(
    storage.getItem(MOCK_INTERVIEW_SETUP_STORAGE_KEY),
    JSON.stringify(setup),
  )
  assert.deepEqual(readMockInterviewSetup(storage), setup)
})

test('returns safe defaults for missing or invalid setup storage', () => {
  const storage = createMemoryStorage()

  assert.equal(readMockInterviewSetup(storage).jobRole, 'Frontend Developer')
  storage.setItem(MOCK_INTERVIEW_SETUP_STORAGE_KEY, '{invalid')
  assert.equal(readMockInterviewSetup(storage).experience, 'entry')
})
