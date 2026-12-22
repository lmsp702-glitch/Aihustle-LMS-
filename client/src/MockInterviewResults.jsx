import { useCallback, useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { API_BASE_URL } from './api-base-url.js'
import { fetchWithAuth, isInvalidSessionResponse } from './auth-session.js'
import { useOptionalStudentLanguage } from './i18n/StudentLanguageContext.jsx'
import {
  MOCK_INTERVIEW_ROLE_TRANSLATION_KEYS,
  readMockInterviewSession,
} from './mock-interview-state.js'
import './MockInterviewResults.css'

function ResultsIcon({ name, size = 18 }) {
  const paths = {
    arrowLeft: <><path d="m15 18-6-6 6-6" /><path d="M9 12h10" /></>,
    checkCircle: <><circle cx="12" cy="12" r="9" /><path d="m8.5 12.2 2.4 2.4 4.8-5.1" /></>,
    spark: <><path d="m12 2 1.7 5.3L19 9l-5.3 1.7L12 16l-1.7-5.3L5 9l5.3-1.7L12 2Z" /></>,
    trophy: <><path d="M8 4h8v5a4 4 0 0 1-8 0V4Z" /><path d="M8 6H4v2a4 4 0 0 0 4 4M16 6h4v2a4 4 0 0 1-4 4M12 13v4M8 21h8M10 17h4" /></>,
    trend: <><path d="m3 17 6-6 4 4 8-9" /><path d="M15 6h6v6" /></>,
    target: <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1" /></>,
    bulb: <><path d="M9 18h6M10 22h4M8.5 14.5a6 6 0 1 1 7 0c-1.1.8-1.5 1.7-1.5 3.5h-4c0-1.8-.4-2.7-1.5-3.5Z" /></>,
  }

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[name] || paths.spark}
    </svg>
  )
}

function getScoreTierKey(score) {
  if (score >= 80) return 'excellent'
  if (score >= 65) return 'strong'
  if (score >= 45) return 'developing'
  return 'needsWork'
}

export default function MockInterviewResults({ onLogout }) {
  const { t, formatDate, formatNumber } = useOptionalStudentLanguage()
  const [searchParams] = useSearchParams()
  const querySessionId = (searchParams.get('sessionId') || '').trim()
  const resolvedSessionId = querySessionId || readMockInterviewSession()?.sessionId || ''

  const [results, setResults] = useState(null)
  const [isLoading, setIsLoading] = useState(() => Boolean(resolvedSessionId))
  const [error, setError] = useState('')
  const [needsCompletion, setNeedsCompletion] = useState(false)

  const loadResultsById = useCallback(async (sessionId, { signal } = {}) => {
    if (!sessionId) {
      setResults(null)
      setError('')
      setNeedsCompletion(false)
      setIsLoading(false)
      return
    }

    let auth = null
    try {
      const savedAuth = sessionStorage.getItem('lms.auth')
      auth = savedAuth ? JSON.parse(savedAuth) : null
    } catch {
      auth = null
    }
    if (typeof auth?.token !== 'string' || !auth.token) {
      onLogout?.()
      setError(t('mockInterview.sessionEnded'))
      setIsLoading(false)
      return
    }

    setIsLoading(true)
    setError('')
    setNeedsCompletion(false)
    try {
      const response = await fetchWithAuth(
        `${API_BASE_URL}/mock-interviews/sessions/${encodeURIComponent(sessionId)}/results`,
        {
          headers: { Authorization: `Bearer ${auth.token}` },
          signal,
        },
        API_BASE_URL,
        auth.token,
      )
      const payload = await response.json().catch(() => ({}))
      if (isInvalidSessionResponse(response, payload)) {
        onLogout?.()
        throw new Error(t('mockInterview.sessionEnded'))
      }
      if (response.status === 409) {
        setNeedsCompletion(true)
        throw new Error(payload.message || t('mockInterview.results.notCompletedYet'))
      }
      if (!response.ok) {
        throw new Error(payload.message || t('mockInterview.results.loadErrorFallback'))
      }
      setResults(payload)
    } catch (loadErr) {
      if (loadErr?.name === 'AbortError' || signal?.aborted) return
      setResults(null)
      setError(
        loadErr instanceof Error && loadErr.message
          ? loadErr.message
          : t('mockInterview.results.loadErrorFallback'),
      )
    } finally {
      if (!signal?.aborted) {
        setIsLoading(false)
      }
    }
  }, [onLogout, t])

  useEffect(() => {
    if (!resolvedSessionId) {
      setIsLoading(false)
      setResults(null)
      setError('')
      return undefined
    }
    const controller = new AbortController()
    loadResultsById(resolvedSessionId, { signal: controller.signal })
    return () => controller.abort()
  }, [loadResultsById, resolvedSessionId])

  const setup = results?.setup || {}
  const rawRole = setup.jobRole || ''
  const roleLabel = rawRole
    ? (MOCK_INTERVIEW_ROLE_TRANSLATION_KEYS[rawRole] ? t(MOCK_INTERVIEW_ROLE_TRANSLATION_KEYS[rawRole]) : rawRole)
    : t('mockInterview.notSelected')
  const scoreValue = typeof results?.overallScore === 'number' ? results.overallScore : 0
  const scoreTier = getScoreTierKey(scoreValue)
  const completedDateText = results?.completedAt
    ? formatDate(results.completedAt, { dateStyle: 'medium', timeStyle: 'short' })
    : ''
  const questionEvaluations = Array.isArray(results?.questionEvaluations) ? results.questionEvaluations : []

  return (
    <div className="mock-results">
      <div className="mock-results__topbar">
        <Link className="mock-results__back" to="/student/mock-interview">
          <ResultsIcon name="arrowLeft" size={18} />
          <span>{t('mockInterview.results.backToDashboard')}</span>
        </Link>
        {resolvedSessionId && (
          <Link className="mock-results__secondary-link" to={`/student/mock-interview/session?sessionId=${encodeURIComponent(resolvedSessionId)}`}>
            {t('mockInterview.results.viewSessionLink')}
          </Link>
        )}
      </div>

      <header className="mock-results__heading-row">
        <div>
          <span className="mock-results__eyebrow">{t('mockInterview.results.eyebrow')}</span>
          <h1>{t('mockInterview.results.heading')}</h1>
          <p>{t('mockInterview.results.subtitle')}</p>
        </div>
      </header>

      {isLoading ? (
        <div className="mock-results__state-card" role="status">
          <span className="student-spinner" aria-hidden="true" />
          <p>{t('mockInterview.results.loading')}</p>
        </div>
      ) : error ? (
        <div className="mock-results__state-card is-error" role="alert">
          <p>{error}</p>
          <div className="mock-results__state-actions">
            {needsCompletion && resolvedSessionId ? (
              <Link
                className="mock-results__btn mock-results__btn--primary"
                to={`/student/mock-interview/session?sessionId=${encodeURIComponent(resolvedSessionId)}`}
              >
                {t('mockInterview.results.resumeSession')}
              </Link>
            ) : resolvedSessionId ? (
              <button
                type="button"
                className="mock-results__btn mock-results__btn--primary"
                onClick={() => loadResultsById(resolvedSessionId)}
              >
                {t('common.retry')}
              </button>
            ) : null}
            <Link className="mock-results__btn mock-results__btn--secondary" to="/student/mock-interview">
              {t('mockInterview.results.backToDashboard')}
            </Link>
          </div>
        </div>
      ) : !results ? (
        <div className="mock-results__state-card">
          <h2>{t('mockInterview.results.emptyTitle')}</h2>
          <p>{t('mockInterview.results.emptyDescription')}</p>
          <div className="mock-results__state-actions">
            <Link className="mock-results__btn mock-results__btn--primary" to="/student/mock-interview/setup">
              {t('mockInterview.results.startNewInterview')}
            </Link>
          </div>
        </div>
      ) : (
        <div className="mock-results__content">
          <section className="mock-results__hero-card" aria-labelledby="mock-results-overall-heading">
            <div className={`mock-results__score-panel is-${scoreTier}`}>
              <div className="mock-results__score-ring" aria-label={t('mockInterview.results.scoreAria', { score: scoreValue })}>
                <strong>{formatNumber(scoreValue)}</strong>
                <span>/ 100</span>
              </div>
              <span className="mock-results__tier-pill">
                {t(`mockInterview.results.tiers.${scoreTier}`)}
              </span>
            </div>

            <div className="mock-results__overview-body">
              <div className="mock-results__meta-badges">
                <span className="mock-results__status-pill">
                  <ResultsIcon name="checkCircle" size={14} />
                  {t('mockInterview.results.statusCompleted')}
                </span>
                {completedDateText && (
                  <span className="mock-results__meta-pill">
                    {t('mockInterview.results.completedOn', { date: completedDateText })}
                  </span>
                )}
                <span className="mock-results__meta-pill">{roleLabel}</span>
                {setup.interviewType && (
                  <span className="mock-results__meta-pill">
                    {t(`mockInterview.categories.${setup.interviewType}`, undefined, setup.interviewType)}
                  </span>
                )}
                {setup.difficulty && (
                  <span className="mock-results__meta-pill">
                    {t(`mockInterview.difficulties.${setup.difficulty}`, undefined, setup.difficulty)}
                  </span>
                )}
              </div>

              <h2 id="mock-results-overall-heading">{t('mockInterview.results.overallPerformanceTitle')}</h2>
              <p className="mock-results__summary-text">{results.overallFeedback}</p>
            </div>
          </section>

          <section className="mock-results__insights-grid" aria-label={t('mockInterview.results.additionalFeedbackTitle')}>
            <article className="mock-results__insight-card is-strengths">
              <header>
                <ResultsIcon name="trophy" size={18} />
                <h3>{t('mockInterview.results.keyStrengths')}</h3>
              </header>
              <ul>
                {(results.strengths || []).map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            </article>

            <article className="mock-results__insight-card is-improvements">
              <header>
                <ResultsIcon name="target" size={18} />
                <h3>{t('mockInterview.results.areasForImprovement')}</h3>
              </header>
              <ul>
                {(results.areasForImprovement || []).map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            </article>

            <article className="mock-results__insight-card is-recommendations">
              <header>
                <ResultsIcon name="trend" size={18} />
                <h3>{t('mockInterview.results.recommendationsTitle')}</h3>
              </header>
              <ul>
                {(results.recommendations || []).map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            </article>
          </section>

          <section className="mock-results__questions-section" aria-labelledby="mock-results-questions-heading">
            <div className="mock-results__section-header">
              <h2 id="mock-results-questions-heading">{t('mockInterview.results.questionEvaluationsTitle')}</h2>
              <span>
                {t('mockInterview.results.evaluatedCount', { count: questionEvaluations.length })}
              </span>
            </div>

            <div className="mock-results__question-list">
              {questionEvaluations.map((entry, idx) => {
                const qTier = getScoreTierKey(typeof entry.score === 'number' ? entry.score : 0)
                const answerText = typeof entry.submittedAnswer === 'string' && entry.submittedAnswer.trim()
                  ? entry.submittedAnswer
                  : ''
                return (
                  <article className="mock-results__question-card" key={entry.questionId || idx}>
                    <header className="mock-results__question-header">
                      <div className="mock-results__question-tags">
                        <span className="mock-results__question-index">
                          {t('mockInterview.session.questionOf', {
                            current: entry.order || idx + 1,
                            total: questionEvaluations.length,
                          })}
                        </span>
                        {entry.category && (
                          <span className="mock-results__tag is-category">
                            {t(`mockInterview.categories.${entry.category}`, undefined, entry.category)}
                          </span>
                        )}
                        {entry.difficulty && (
                          <span className="mock-results__tag is-difficulty">
                            {t(`mockInterview.difficulties.${entry.difficulty}`, undefined, entry.difficulty)}
                          </span>
                        )}
                        {entry.focusArea && (
                          <span className="mock-results__tag">{entry.focusArea}</span>
                        )}
                      </div>
                      <span className={`mock-results__question-score is-${qTier}`}>
                        {t('mockInterview.results.questionScore', { score: formatNumber(entry.score ?? 0) })}
                      </span>
                    </header>

                    <h3 className="mock-results__question-prompt">{entry.question}</h3>

                    <div className="mock-results__answer-block">
                      <h4>{t('mockInterview.results.yourAnswerLabel')}</h4>
                      <p className={answerText ? '' : 'is-empty'}>
                        {answerText || t('mockInterview.results.noAnswerProvided')}
                      </p>
                    </div>

                    <div className="mock-results__criteria-grid">
                      <div className="mock-results__criteria-box">
                        <h4>{t('mockInterview.results.qualityAndRelevanceLabel')}</h4>
                        <p>{entry.qualityAndRelevance}</p>
                      </div>
                      <div className="mock-results__criteria-box">
                        <h4>{t('mockInterview.results.technicalAccuracyLabel')}</h4>
                        <p>{entry.technicalAccuracy}</p>
                      </div>
                    </div>

                    <div className="mock-results__detailed-feedback">
                      <h4>{t('mockInterview.results.detailedFeedbackLabel')}</h4>
                      <p>{entry.detailedFeedback}</p>
                    </div>

                    <div className="mock-results__feedback-columns">
                      <div className="mock-results__feedback-list is-good">
                        <h4>{t('mockInterview.results.whatWasGoodLabel')}</h4>
                        <ul>
                          {(entry.whatWasGood || []).map((point, pIdx) => (
                            <li key={pIdx}>{point}</li>
                          ))}
                        </ul>
                      </div>
                      <div className="mock-results__feedback-list is-improve">
                        <h4>{t('mockInterview.results.whatCouldBeImprovedLabel')}</h4>
                        <ul>
                          {(entry.whatCouldBeImproved || []).map((point, pIdx) => (
                            <li key={pIdx}>{point}</li>
                          ))}
                        </ul>
                      </div>
                    </div>

                    <div className="mock-results__better-answer">
                      <div className="mock-results__better-answer-title">
                        <ResultsIcon name="bulb" size={16} />
                        <h4>{t('mockInterview.results.suggestedBetterAnswerLabel')}</h4>
                      </div>
                      <p>{entry.suggestedBetterAnswer}</p>
                    </div>
                  </article>
                )
              })}
            </div>
          </section>

          <footer className="mock-results__footer-actions">
            <Link className="mock-results__btn mock-results__btn--secondary" to="/student/mock-interview">
              {t('mockInterview.results.backToDashboard')}
            </Link>
            <Link className="mock-results__btn mock-results__btn--primary" to="/student/mock-interview/setup">
              {t('mockInterview.results.startNewInterview')}
            </Link>
          </footer>
        </div>
      )}
    </div>
  )
}
