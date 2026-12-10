import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import {
  DEFAULT_STUDENT_LANGUAGE,
  STUDENT_DICTIONARIES,
  STUDENT_LANGUAGE_STORAGE_KEY,
  formatStudentDate,
  formatStudentNumber,
  getStudentLocale,
  normalizeStudentLanguage,
  readSavedStudentLanguage,
  saveStudentLanguage,
  translateStudentText,
} from './translator.js'

const StudentLanguageContext = createContext(null)

function createTranslationApi(language, setLanguage = () => {}) {
  const normalized = normalizeStudentLanguage(language)
  const locale = getStudentLocale(normalized)
  const dictionary = STUDENT_DICTIONARIES[normalized]

  return {
    language: normalized,
    locale,
    dictionary,
    setLanguage,
    t: (key, params, fallback) => translateStudentText(normalized, key, params, fallback),
    formatDate: (value, options) => formatStudentDate(normalized, value, options),
    formatNumber: (value, options) => formatStudentNumber(normalized, value, options),
  }
}

const DEFAULT_FALLBACK_CONTEXT = createTranslationApi(DEFAULT_STUDENT_LANGUAGE)

export function StudentLanguageProvider({ children }) {
  const [language, setLanguageState] = useState(() => readSavedStudentLanguage())

  const setLanguage = useCallback((nextLanguage) => {
    const normalized = normalizeStudentLanguage(nextLanguage)
    setLanguageState(normalized)
    saveStudentLanguage(normalized)
  }, [])

  useEffect(() => {
    const previousLang = document.documentElement.lang
    document.documentElement.lang = language
    return () => {
      document.documentElement.lang = previousLang || 'en'
    }
  }, [language])

  useEffect(() => {
    function handleStorageChange(event) {
      if (event.key === STUDENT_LANGUAGE_STORAGE_KEY) {
        setLanguageState(normalizeStudentLanguage(event.newValue))
      }
    }
    window.addEventListener('storage', handleStorageChange)
    return () => window.removeEventListener('storage', handleStorageChange)
  }, [])

  const value = useMemo(
    () => createTranslationApi(language, setLanguage),
    [language, setLanguage],
  )

  return (
    <StudentLanguageContext.Provider value={value}>
      {children}
    </StudentLanguageContext.Provider>
  )
}

export function useStudentLanguage() {
  const context = useContext(StudentLanguageContext)
  if (!context) {
    throw new Error('useStudentLanguage must be used within a StudentLanguageProvider')
  }
  return context
}

export function useOptionalStudentLanguage() {
  return useContext(StudentLanguageContext) || DEFAULT_FALLBACK_CONTEXT
}
