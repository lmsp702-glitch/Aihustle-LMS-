import React, { useEffect, useRef, useState } from 'react'
import { useStudentLanguage } from './i18n/StudentLanguageContext.jsx'

const LANGUAGE_OPTIONS = [
  { code: 'en', flag: '🇬🇧', labelKey: 'languageSelector.englishOption' },
  { code: 'fr', flag: '🇫🇷', labelKey: 'languageSelector.frenchOption' },
]

export default function StudentLanguageSelector() {
  const { language, setLanguage, t } = useStudentLanguage()
  const [open, setOpen] = useState(false)
  const rootRef = useRef(null)
  const triggerRef = useRef(null)

  useEffect(() => {
    if (!open) return undefined

    function handleOutsidePointerDown(event) {
      if (!rootRef.current?.contains(event.target)) {
        setOpen(false)
      }
    }

    function handleEscape(event) {
      if (event.key === 'Escape') {
        setOpen(false)
        triggerRef.current?.focus()
      }
    }

    document.addEventListener('pointerdown', handleOutsidePointerDown)
    document.addEventListener('keydown', handleEscape)
    return () => {
      document.removeEventListener('pointerdown', handleOutsidePointerDown)
      document.removeEventListener('keydown', handleEscape)
    }
  }, [open])

  const activeShortCode = language === 'fr'
    ? t('languageSelector.shortFr')
    : t('languageSelector.shortEn')

  function selectLanguage(code) {
    setLanguage(code)
    setOpen(false)
  }

  return (
    <div
      className={`student-language-menu${open ? ' is-open' : ''}`}
      ref={rootRef}
    >
      <button
        ref={triggerRef}
        className="student-language-trigger"
        type="button"
        aria-label={t('languageSelector.label')}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls="student-language-dropdown"
        onClick={() => setOpen((current) => !current)}
      >
        <svg className="student-language-trigger__globe" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <path d="M3 12h18" />
          <path d="M12 3a14.5 14.5 0 0 1 0 18a14.5 14.5 0 0 1 0-18Z" />
        </svg>
        <span className="student-language-trigger__code">{activeShortCode}</span>
        <span className="student-language-trigger__caret" aria-hidden="true">▼</span>
      </button>

      {open && (
        <div
          className="student-language-dropdown"
          id="student-language-dropdown"
          role="menu"
          aria-label={t('languageSelector.menuLabel')}
        >
          {LANGUAGE_OPTIONS.map((option) => {
            const isSelected = language === option.code
            return (
              <button
                key={option.code}
                type="button"
                role="menuitemradio"
                aria-checked={isSelected}
                className={`student-language-option${isSelected ? ' is-selected' : ''}`}
                onClick={() => selectLanguage(option.code)}
              >
                <span className="student-language-option__flag" aria-hidden="true">{option.flag}</span>
                <span className="student-language-option__label">{t(option.labelKey)}</span>
                {isSelected && (
                  <span className="student-language-option__check" aria-hidden="true">✓</span>
                )}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
