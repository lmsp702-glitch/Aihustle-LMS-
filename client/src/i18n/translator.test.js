import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import en from './en.js'
import fr from './fr.js'
import {
  DEFAULT_STUDENT_LANGUAGE,
  STUDENT_LANGUAGE_STORAGE_KEY,
  collectDictionaryLeafKeys,
  formatStudentDate,
  formatStudentNumber,
  getStudentLocale,
  normalizeStudentLanguage,
  readSavedStudentLanguage,
  resolveDictionaryValue,
  saveStudentLanguage,
  translateStudentText,
} from './translator.js'
import { isReturningStudentVisit, recordStudentDashboardVisit } from '../student-welcome.js'

function createMemoryStorage() {
  const store = new Map()
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => {
      store.set(key, String(value))
    },
  }
}

test('defaults to English when no preference is saved or storage value is invalid', () => {
  const storage = createMemoryStorage()
  assert.equal(DEFAULT_STUDENT_LANGUAGE, 'en')
  assert.equal(readSavedStudentLanguage(storage), 'en')

  storage.setItem(STUDENT_LANGUAGE_STORAGE_KEY, 'de')
  assert.equal(readSavedStudentLanguage(storage), 'en')
  assert.equal(normalizeStudentLanguage('es'), 'en')
  assert.equal(normalizeStudentLanguage('fr'), 'fr')
})

test('persists and restores French and English language selections in storage', () => {
  const storage = createMemoryStorage()

  assert.equal(saveStudentLanguage('fr', storage), true)
  assert.equal(storage.getItem(STUDENT_LANGUAGE_STORAGE_KEY), 'fr')
  assert.equal(readSavedStudentLanguage(storage), 'fr')

  assert.equal(saveStudentLanguage('en', storage), true)
  assert.equal(storage.getItem(STUDENT_LANGUAGE_STORAGE_KEY), 'en')
  assert.equal(readSavedStudentLanguage(storage), 'en')
})

test('English and French dictionaries share identical leaf keys with non-empty values', () => {
  const enKeys = collectDictionaryLeafKeys(en).sort()
  const frKeys = collectDictionaryLeafKeys(fr).sort()

  assert.deepEqual(enKeys, frKeys)
  assert.ok(enKeys.length > 200, 'Expected comprehensive dictionary coverage')

  for (const key of enKeys) {
    const enValue = translateStudentText('en', key)
    const frValue = translateStudentText('fr', key)
    if (Array.isArray(enValue)) {
      assert.ok(Array.isArray(frValue), `Expected array value in French for ${key}`)
      assert.equal(frValue.length, enValue.length, `Expected matching array length for ${key}`)
    } else {
      assert.equal(typeof enValue, 'string', `Expected string in English for ${key}`)
      assert.equal(typeof frValue, 'string', `Expected string in French for ${key}`)
      assert.ok(enValue.trim().length > 0, `Empty English translation for ${key}`)
      assert.ok(frValue.trim().length > 0, `Empty French translation for ${key}`)
    }
  }
})

test('interpolates parameters and falls back safely for unknown keys', () => {
  assert.equal(
    translateStudentText('fr', 'quiz.questionOf', { current: 2, total: 10 }),
    'Question 2 sur 10',
  )
  assert.equal(
    translateStudentText('en', 'quiz.questionOf', { current: 2, total: 10 }),
    'Question 2 of 10',
  )
  assert.equal(
    translateStudentText('fr', 'missing.translation.key', undefined, 'Custom fallback'),
    'Custom fallback',
  )
  assert.equal(
    translateStudentText('fr', 'missing.translation.key'),
    'missing.translation.key',
  )
})

test('formats dates and numbers using locale conventions for English and French', () => {
  assert.equal(getStudentLocale('en'), 'en-US')
  assert.equal(getStudentLocale('fr'), 'fr-FR')

  const sampleDate = new Date('2026-04-15T12:00:00Z')
  const enDate = formatStudentDate('en', sampleDate, { month: 'long', day: 'numeric', year: 'numeric' })
  const frDate = formatStudentDate('fr', sampleDate, { month: 'long', day: 'numeric', year: 'numeric' })

  assert.match(enDate, /April/i)
  assert.match(frDate, /avril/i)
  assert.equal(formatStudentNumber('en', 1250), '1,250')
  assert.notEqual(formatStudentNumber('fr', 1250), '1,250')
})

test('tracks returning student visit state for dynamic welcome greeting translation', () => {
  const storage = createMemoryStorage()
  assert.equal(isReturningStudentVisit('student-42', storage), false)
  assert.equal(recordStudentDashboardVisit('student-42', storage), true)
  assert.equal(isReturningStudentVisit('student-42', storage), true)
})

test('every static t(key) call in translated student components exists in en and fr dictionaries', () => {
  const componentPaths = [
    new URL('../StudentDashboard.jsx', import.meta.url),
    new URL('../StudentLanguageSelector.jsx', import.meta.url),
    new URL('../ThemeToggle.jsx', import.meta.url),
    new URL('../StudentNotificationBell.jsx', import.meta.url),
    new URL('../StudentNotificationsPage.jsx', import.meta.url),
    new URL('../NotificationFeed.jsx', import.meta.url),
    new URL('../StudentQuizPanel.jsx', import.meta.url),
    new URL('../StudentProfile.jsx', import.meta.url),
    new URL('../SettingsPage.jsx', import.meta.url),
    new URL('../SupportCenter.jsx', import.meta.url),
  ]
  const keyPattern = /\bt\(\s*['"]([a-zA-Z0-9_.-]+)['"]/g
  const missing = []

  for (const fileUrl of componentPaths) {
    const source = fs.readFileSync(fileUrl, 'utf8')
    for (const match of source.matchAll(keyPattern)) {
      const key = match[1]
      if (resolveDictionaryValue(en, key) === undefined) missing.push(`${fileUrl.pathname} (en): ${key}`)
      if (resolveDictionaryValue(fr, key) === undefined) missing.push(`${fileUrl.pathname} (fr): ${key}`)
    }
  }

  assert.deepEqual(missing, [])
})
