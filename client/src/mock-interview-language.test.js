import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MOCK_INTERVIEW_LANGUAGE_STORAGE_KEY,
  readMockInterviewLanguage,
  saveMockInterviewLanguage,
} from './mock-interview-language.js'

function createMemoryStorage() {
  const store = new Map()
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => {
      store.set(key, String(value))
    },
  }
}

test('uses the Dashboard language when no interview language is saved', () => {
  const storage = createMemoryStorage()

  assert.equal(readMockInterviewLanguage('en', storage), 'en')
  assert.equal(readMockInterviewLanguage('fr', storage), 'fr')
})

test('preserves a manually selected interview language in session storage', () => {
  const storage = createMemoryStorage()

  assert.equal(saveMockInterviewLanguage('fr', storage), true)
  assert.equal(
    storage.getItem(MOCK_INTERVIEW_LANGUAGE_STORAGE_KEY),
    'fr',
  )
  assert.equal(readMockInterviewLanguage('en', storage), 'fr')
})

test('falls back to the Dashboard language for invalid saved values', () => {
  const storage = createMemoryStorage()
  storage.setItem(MOCK_INTERVIEW_LANGUAGE_STORAGE_KEY, 'de')

  assert.equal(readMockInterviewLanguage('fr', storage), 'fr')
})
