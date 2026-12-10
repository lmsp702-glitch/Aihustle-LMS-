import en from './en.js'
import fr from './fr.js'

export const DEFAULT_STUDENT_LANGUAGE = 'en'
export const SUPPORTED_STUDENT_LANGUAGES = ['en', 'fr']
export const STUDENT_LANGUAGE_STORAGE_KEY = 'lms.student-language'

export const STUDENT_DICTIONARIES = {
  en,
  fr,
}

export function normalizeStudentLanguage(language) {
  return SUPPORTED_STUDENT_LANGUAGES.includes(language)
    ? language
    : DEFAULT_STUDENT_LANGUAGE
}

export function getStudentLocale(language) {
  return normalizeStudentLanguage(language) === 'fr' ? 'fr-FR' : 'en-US'
}

export function readSavedStudentLanguage(storage = globalThis.localStorage) {
  if (!storage || typeof storage.getItem !== 'function') return DEFAULT_STUDENT_LANGUAGE
  try {
    return normalizeStudentLanguage(storage.getItem(STUDENT_LANGUAGE_STORAGE_KEY))
  } catch {
    return DEFAULT_STUDENT_LANGUAGE
  }
}

export function saveStudentLanguage(language, storage = globalThis.localStorage) {
  const normalized = normalizeStudentLanguage(language)
  if (!storage || typeof storage.setItem !== 'function') return false
  try {
    storage.setItem(STUDENT_LANGUAGE_STORAGE_KEY, normalized)
    return true
  } catch {
    return false
  }
}

export function resolveDictionaryValue(dictionary, key) {
  if (!dictionary || typeof key !== 'string' || !key) return undefined
  return key.split('.').reduce((current, segment) => (
    current && typeof current === 'object' && Object.prototype.hasOwnProperty.call(current, segment)
      ? current[segment]
      : undefined
  ), dictionary)
}

export function interpolateMessage(template, params) {
  if (typeof template !== 'string') return template
  if (!params || typeof params !== 'object') return template
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, token) => (
    Object.prototype.hasOwnProperty.call(params, token) && params[token] !== undefined && params[token] !== null
      ? String(params[token])
      : match
  ))
}

export function translateStudentText(language, key, params, fallback) {
  const normalized = normalizeStudentLanguage(language)
  const primaryValue = resolveDictionaryValue(STUDENT_DICTIONARIES[normalized], key)
  const fallbackValue = primaryValue === undefined && normalized !== DEFAULT_STUDENT_LANGUAGE
    ? resolveDictionaryValue(STUDENT_DICTIONARIES[DEFAULT_STUDENT_LANGUAGE], key)
    : undefined
  const value = primaryValue !== undefined
    ? primaryValue
    : fallbackValue !== undefined
      ? fallbackValue
      : fallback !== undefined
        ? fallback
        : key
  return typeof value === 'string' ? interpolateMessage(value, params) : value
}

export function formatStudentDate(language, value, options) {
  const date = value instanceof Date ? value : value ? new Date(value) : null
  if (!date || Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat(getStudentLocale(language), options).format(date)
}

export function formatStudentNumber(language, value, options) {
  const num = Number(value)
  if (!Number.isFinite(num)) return ''
  return new Intl.NumberFormat(getStudentLocale(language), options).format(num)
}

export function collectDictionaryLeafKeys(dictionary, prefix = '') {
  const keys = []
  if (!dictionary || typeof dictionary !== 'object' || Array.isArray(dictionary)) return keys
  for (const [key, value] of Object.entries(dictionary)) {
    const nextKey = prefix ? `${prefix}.${key}` : key
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      keys.push(...collectDictionaryLeafKeys(value, nextKey))
    } else {
      keys.push(nextKey)
    }
  }
  return keys.sort()
}
