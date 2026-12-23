import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { API_BASE_URL } from './api-base-url.js'
import { fetchWithAuth, isInvalidSessionResponse } from './auth-session.js'
import { useOptionalStudentLanguage } from './i18n/StudentLanguageContext.jsx'
import {
  readMockInterviewDraftAnswers,
  readMockInterviewSession,
  saveMockInterviewDraftAnswers,
  saveMockInterviewSession,
} from './mock-interview-state.js'
import './MockInterviewSession.css'

function SessionIcon({ name, size = 18 }) {
  const paths = {
    arrowLeft: <><path d="m15 18-6-6 6-6" /><path d="M9 12h10" /></>,
    arrowRight: <><path d="M5 12h14M14 7l5 5-5 5" /></>,
    check: <><path d="m5 12 4 4L19 6" /></>,
    mic: <><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3M9 21h6" /></>,
    message: <><path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5 8 8 0 0 1-3.5-.8L4 20l1.5-4A7.5 7.5 0 1 1 20 11.5Z" /></>,
    bulb: <><path d="M9 18h6M10 22h4M8.5 14.5a6 6 0 1 1 7 0c-1.1.8-1.5 1.7-1.5 3.5h-4c0-1.8-.4-2.7-1.5-3.5Z" /></>,
    spark: <><path d="m12 2 1.7 5.3L19 9l-5.3 1.7L12 16l-1.7-5.3L5 9l5.3-1.7L12 2Z" /></>,
  }

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[name] || paths.spark}
    </svg>
  )
}

function InterviewerAvatar({ gender }) {
  const isFemale = gender === 'female'
  return (
    <div className="mock-session__avatar" aria-hidden="true">
      <svg viewBox="0 0 120 95">
        <rect width="120" height="95" rx="10" fill={isFemale ? '#e9e0f6' : '#dce8e6'} />
        <circle cx="60" cy="36" r="22" fill={isFemale ? '#efbd9d' : '#e2ad86'} />
        <path
          d={isFemale
            ? 'M38 38c0-23 11-34 23-34 16 0 25 15 23 37-7-7-11-15-13-24-8 10-19 17-33 21Z'
            : 'M38 35c0-22 10-31 23-31 14 0 24 11 24 31-8-7-13-14-16-22-8 10-18 16-31 22Z'}
          fill={isFemale ? '#4d352d' : '#2f302f'}
        />
        <circle cx="52" cy="38" r="1.8" fill="#47342e" />
        <circle cx="68" cy="38" r="1.8" fill="#47342e" />
        <path d="M54 48c4 3 8 3 12 0" fill="none" stroke="#9b6658" strokeWidth="2" strokeLinecap="round" />
        <path d="M27 95c4-25 16-37 33-37 18 0 30 12 34 37H27Z" fill={isFemale ? '#7740a7' : '#263f3a'} />
      </svg>
    </div>
  )
}

export default function MockInterviewSession({ onLogout }) {
  const navigate = useNavigate()
  const { language, t } = useOptionalStudentLanguage()
  const [searchParams] = useSearchParams()
  const querySessionId = (searchParams.get('sessionId') || '').trim()

  const [session, setSession] = useState(() => {
    const cached = readMockInterviewSession()
    if (!cached) return null
    if (querySessionId && cached.sessionId !== querySessionId) return null
    return cached
  })
  const [isLoading, setIsLoading] = useState(() => !session && Boolean(querySessionId))
  const [error, setError] = useState('')
  const [currentIndex, setCurrentIndex] = useState(0)
  const [showFollowUp, setShowFollowUp] = useState(false)
  const [draftState, setDraftState] = useState(() => ({
    sessionId: session?.sessionId || '',
    answers: {
      ...(session?.submittedAnswers || {}),
      ...readMockInterviewDraftAnswers(session?.sessionId),
    },
  }))
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState('')
  const [isListening, setIsListening] = useState(false)
  const recognitionRef = useRef(null)

  const SpeechRecognitionApi = typeof window !== 'undefined'
    ? (window.SpeechRecognition || window.webkitSpeechRecognition || null)
    : null

  const stopVoiceInput = useCallback(() => {
    recognitionRef.current?.stop?.()
    recognitionRef.current = null
    setIsListening(false)
  }, [])

  const loadSessionById = useCallback(async (sessionId, { signal } = {}) => {
    if (!sessionId) return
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
    try {
      const response = await fetchWithAuth(
        `${API_BASE_URL}/mock-interviews/sessions/${encodeURIComponent(sessionId)}`,
        {
          headers: { Authorization: `Bearer ${auth.token}` },
          signal,
        },
        API_BASE_URL,
        auth.token,
      )
      const result = await response.json().catch(() => ({}))
      if (isInvalidSessionResponse(response, result)) {
        onLogout?.()
        throw new Error(t('mockInterview.sessionEnded'))
      }
      if (!response.ok) {
        throw new Error(result.message || t('mockInterview.session.loadErrorFallback'))
      }
      if (!Array.isArray(result.questions) || result.questions.length === 0) {
        throw new Error(t('mockInterview.session.loadErrorFallback'))
      }
      saveMockInterviewSession(result)
      setSession(result)
      const localDrafts = readMockInterviewDraftAnswers(result.sessionId)
      const mergedDrafts = { ...(result.submittedAnswers || {}), ...localDrafts }
      setDraftState({
        sessionId: result.sessionId,
        answers: mergedDrafts,
      })
      setCurrentIndex(0)
      setShowFollowUp(false)
      setSubmitError('')
    } catch (loadErr) {
      if (loadErr?.name === 'AbortError' || signal?.aborted) return
      setError(
        loadErr instanceof Error && loadErr.message
          ? loadErr.message
          : t('mockInterview.session.loadErrorFallback'),
      )
    } finally {
      if (!signal?.aborted) {
        setIsLoading(false)
      }
    }
  }, [onLogout, t])

  useEffect(() => {
    if (!querySessionId) return undefined
    if (session?.sessionId === querySessionId) return undefined

    const cached = readMockInterviewSession()
    if (cached && cached.sessionId === querySessionId) {
      stopVoiceInput()
      setSession(cached)
      setDraftState({
        sessionId: cached.sessionId,
        answers: {
          ...(cached.submittedAnswers || {}),
          ...readMockInterviewDraftAnswers(cached.sessionId),
        },
      })
      setCurrentIndex(0)
      setShowFollowUp(false)
      setSubmitError('')
      setError('')
      setIsLoading(false)
      return undefined
    }

    stopVoiceInput()
    setSession(null)
    setDraftState({ sessionId: '', answers: {} })
    setCurrentIndex(0)
    setShowFollowUp(false)
    setSubmitError('')

    const controller = new AbortController()
    loadSessionById(querySessionId, { signal: controller.signal })
    return () => controller.abort()
  }, [loadSessionById, querySessionId, session?.sessionId, stopVoiceInput])

  useEffect(() => {
    if (!draftState.sessionId) return
    saveMockInterviewDraftAnswers(draftState.sessionId, draftState.answers)
  }, [draftState])

  useEffect(() => () => {
    recognitionRef.current?.stop?.()
  }, [])

  function selectQuestion(nextIndex) {
    if (isSubmitting) return
    stopVoiceInput()
    setShowFollowUp(false)
    setSubmitError('')
    setCurrentIndex(nextIndex)
  }

  function updateDraftAnswer(sessionId, questionId, nextValue) {
    if (!sessionId || !questionId || isSubmitting) return
    setSubmitError('')
    setDraftState((current) => {
      if (current.sessionId !== sessionId) return current
      return {
        sessionId,
        answers: {
          ...current.answers,
          [questionId]: nextValue,
        },
      }
    })
  }

  function toggleVoiceInput(sessionId, questionId) {
    if (isListening) {
      stopVoiceInput()
      return
    }
    if (!SpeechRecognitionApi || !sessionId) return

    const recognition = new SpeechRecognitionApi()
    recognition.lang = language === 'fr' ? 'fr-FR' : 'en-US'
    recognition.continuous = true
    recognition.interimResults = false
    recognition.onresult = (event) => {
      let transcript = ''
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        if (event.results[i].isFinal) {
          transcript += ` ${event.results[i][0].transcript}`
        }
      }
      const cleaned = transcript.trim()
      if (cleaned) {
        setDraftState((current) => {
          if (current.sessionId !== sessionId) return current
          const existing = current.answers[questionId] || ''
          return {
            sessionId,
            answers: {
              ...current.answers,
              [questionId]: existing.trim() ? `${existing.trim()} ${cleaned}` : cleaned,
            },
          }
        })
      }
    }
    recognition.onerror = () => {
      setIsListening(false)
    }
    recognition.onend = () => {
      setIsListening(false)
    }
    recognitionRef.current = recognition
    setIsListening(true)
    recognition.start()
  }

  const questions = session?.questions || []
  const currentQuestion = questions[currentIndex] || null
  const setup = session?.setup || {}
  const draftAnswers = draftState.sessionId === session?.sessionId ? draftState.answers : {}
  const answeredCount = questions.filter((item) => Boolean(draftAnswers[item.id]?.trim())).length
  const isAlreadyCompleted = session?.status === 'completed' && Boolean(session?.hasEvaluation)

  async function completeInterview() {
    if (!session?.sessionId || isSubmitting) return
    if (isAlreadyCompleted) {
      navigate(`/student/mock-interview/results?sessionId=${encodeURIComponent(session.sessionId)}`)
      return
    }
    if (answeredCount === 0) {
      setSubmitError(t('mockInterview.session.emptyAnswersError'))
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
      setSubmitError(t('mockInterview.sessionEnded'))
      return
    }

    stopVoiceInput()
    setIsSubmitting(true)
    setSubmitError('')

    const answersPayload = {}
    for (const item of questions) {
      answersPayload[item.id] = typeof draftAnswers[item.id] === 'string' ? draftAnswers[item.id] : ''
    }

    try {
      const response = await fetchWithAuth(
        `${API_BASE_URL}/mock-interviews/sessions/${encodeURIComponent(session.sessionId)}/submit`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${auth.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ answers: answersPayload, language }),
        },
        API_BASE_URL,
        auth.token,
      )
      const result = await response.json().catch(() => ({}))
      if (isInvalidSessionResponse(response, result)) {
        onLogout?.()
        throw new Error(t('mockInterview.sessionEnded'))
      }
      if (response.status === 409 && result?.alreadyCompleted) {
        const completedSession = {
          ...session,
          status: 'completed',
          hasEvaluation: true,
        }
        saveMockInterviewSession(completedSession)
        setSession(completedSession)
        navigate(`/student/mock-interview/results?sessionId=${encodeURIComponent(session.sessionId)}`, { replace: true })
        return
      }
      if (!response.ok) {
        throw new Error(result.message || t('mockInterview.session.submitErrorFallback'))
      }

      const completedSession = {
        ...session,
        status: 'completed',
        hasEvaluation: true,
        completedAt: result.completedAt || null,
        submittedAnswers: answersPayload,
      }
      saveMockInterviewSession(completedSession)
      setSession(completedSession)
      navigate(`/student/mock-interview/results?sessionId=${encodeURIComponent(session.sessionId)}`)
    } catch (submitErr) {
      setSubmitError(
        submitErr instanceof Error && submitErr.message
          ? submitErr.message
          : t('mockInterview.session.submitErrorFallback'),
      )
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <div className="mock-session">
      <Link className="mock-session__back" to="/student/mock-interview/review">
        <SessionIcon name="arrowLeft" size={18} />
        <span>{t('mockInterview.session.backToReview')}</span>
      </Link>

      <div className="mock-session__heading-row">
        <div>
          <h1>{t('mockInterview.session.heading')}</h1>
          <p>{t('mockInterview.session.subtitle')}</p>
        </div>
        <div className="mock-session__steps" aria-label="Interview setup progress">
          <div className="mock-session__step is-complete"><span><SessionIcon name="check" size={15} /></span><strong>{t('mockInterview.steps.setup')}</strong></div>
          <div className="mock-session__step is-complete"><span><SessionIcon name="check" size={15} /></span><strong>{t('mockInterview.steps.review')}</strong></div>
          <div className="mock-session__step is-active"><span>3</span><strong>{t('mockInterview.steps.interview')}</strong></div>
        </div>
      </div>

      {isLoading ? (
        <div className="mock-session__state-card" role="status">
          <span className="student-spinner" aria-hidden="true" />
          <p>{t('mockInterview.session.loading')}</p>
        </div>
      ) : error ? (
        <div className="mock-session__state-card is-error" role="alert">
          <p>{error}</p>
          <div className="mock-session__state-actions">
            {querySessionId && (
              <button
                type="button"
                className="mock-session__btn mock-session__btn--primary"
                onClick={() => loadSessionById(querySessionId)}
              >
                {t('common.retry')}
              </button>
            )}
            <Link className="mock-session__btn mock-session__btn--secondary" to="/student/mock-interview/setup">
              {t('mockInterview.session.backToSetup')}
            </Link>
          </div>
        </div>
      ) : !currentQuestion ? (
        <div className="mock-session__state-card">
          <h2>{t('mockInterview.session.emptyTitle')}</h2>
          <p>{t('mockInterview.session.emptyDescription')}</p>
          <div className="mock-session__state-actions">
            <Link className="mock-session__btn mock-session__btn--primary" to="/student/mock-interview/setup">
              {t('mockInterview.session.backToSetup')}
            </Link>
          </div>
        </div>
      ) : (
        <div className="mock-session__layout">
          <section className="mock-session__question-card" aria-live="polite">
            <header className="mock-session__question-meta">
              <span className="mock-session__counter">
                {t('mockInterview.session.questionOf', {
                  current: currentIndex + 1,
                  total: questions.length,
                })}
              </span>
              <div className="mock-session__badges">
                <span className="mock-session__badge is-category">
                  {t(`mockInterview.categories.${currentQuestion.category}`, undefined, currentQuestion.category)}
                </span>
                <span className="mock-session__badge is-difficulty">
                  {t(`mockInterview.difficulties.${currentQuestion.difficulty}`, undefined, currentQuestion.difficulty)}
                </span>
                {currentQuestion.focusArea && (
                  <span className="mock-session__badge is-focus">{currentQuestion.focusArea}</span>
                )}
              </div>
            </header>

            <h2 className="mock-session__prompt">{currentQuestion.question}</h2>

            {currentQuestion.followUpPrompt && (
              <div className="mock-session__followup">
                <button
                  type="button"
                  className="mock-session__followup-toggle"
                  onClick={() => setShowFollowUp((visible) => !visible)}
                >
                  <SessionIcon name="bulb" size={16} />
                  <span>
                    {showFollowUp
                      ? t('mockInterview.session.hideFollowUp')
                      : t('mockInterview.session.showFollowUp')}
                  </span>
                </button>
                {showFollowUp && (
                  <p className="mock-session__followup-text">
                    <strong>{t('mockInterview.session.followUpLabel')}:</strong> {currentQuestion.followUpPrompt}
                  </p>
                )}
              </div>
            )}

            <div className="mock-session__workspace">
              <div className="mock-session__workspace-header">
                <label htmlFor={`mock-answer-${currentQuestion.id}`}>
                  {t('mockInterview.session.answerWorkspace')}
                </label>
                <span className="mock-session__mode-pill">
                  <SessionIcon name={setup.answerMode === 'voice' ? 'mic' : 'message'} size={14} />
                  {setup.answerMode === 'voice'
                    ? t('mockInterview.session.voiceModeBadge')
                    : t('mockInterview.session.textModeBadge')}
                </span>
              </div>

              {setup.answerMode === 'voice' && (
                <div className="mock-session__voice-controls">
                  {SpeechRecognitionApi ? (
                    <button
                      type="button"
                      className={`mock-session__voice-btn${isListening ? ' is-listening' : ''}`}
                      onClick={() => toggleVoiceInput(session.sessionId, currentQuestion.id)}
                    >
                      <SessionIcon name="mic" size={16} />
                      <span>
                        {isListening
                          ? `${t('mockInterview.session.stopRecording')} · ${t('mockInterview.session.listening')}`
                          : t('mockInterview.session.startRecording')}
                      </span>
                    </button>
                  ) : (
                    <p className="mock-session__voice-note">{t('mockInterview.session.voiceUnsupported')}</p>
                  )}
                </div>
              )}

              <textarea
                id={`mock-answer-${currentQuestion.id}`}
                rows={6}
                disabled={isSubmitting || isAlreadyCompleted}
                value={draftAnswers[currentQuestion.id] || ''}
                onChange={(event) => updateDraftAnswer(session.sessionId, currentQuestion.id, event.currentTarget.value)}
                placeholder={setup.answerMode === 'voice'
                  ? t('mockInterview.session.answerPlaceholderVoice')
                  : t('mockInterview.session.answerPlaceholderText')}
              />
            </div>

            {isAlreadyCompleted && (
              <div className="mock-session__completed" role="status">
                <strong>{t('mockInterview.session.completedTitle')}</strong>
                <p>{t('mockInterview.session.alreadyCompletedNotice')}</p>
                <div className="mock-session__completed-actions">
                  <Link
                    className="mock-session__btn mock-session__btn--primary"
                    to={`/student/mock-interview/results?sessionId=${encodeURIComponent(session.sessionId)}`}
                  >
                    {t('mockInterview.session.viewResultsButton')}
                  </Link>
                  <Link className="mock-session__btn mock-session__btn--secondary" to="/student/mock-interview/setup">
                    {t('mockInterview.session.startNewSetup')}
                  </Link>
                </div>
              </div>
            )}

            {isSubmitting && (
              <div className="mock-session__submit-status" role="status" aria-live="polite">
                <span className="student-spinner" aria-hidden="true" />
                <span>{t('mockInterview.session.evaluatingBanner')}</span>
              </div>
            )}

            {submitError && (
              <div className="mock-session__submit-error" role="alert">
                <p>{submitError}</p>
              </div>
            )}

            <footer className="mock-session__nav">
              <button
                type="button"
                className="mock-session__btn mock-session__btn--secondary"
                onClick={() => selectQuestion(Math.max(0, currentIndex - 1))}
                disabled={currentIndex === 0 || isSubmitting}
              >
                <SessionIcon name="arrowLeft" size={16} />
                {t('mockInterview.session.previousQuestion')}
              </button>

              {isAlreadyCompleted ? (
                <Link
                  className="mock-session__btn mock-session__btn--primary"
                  to={`/student/mock-interview/results?sessionId=${encodeURIComponent(session.sessionId)}`}
                >
                  <SessionIcon name="check" size={16} />
                  {t('mockInterview.session.viewResultsButton')}
                </Link>
              ) : currentIndex + 1 < questions.length ? (
                <button
                  type="button"
                  className="mock-session__btn mock-session__btn--primary"
                  onClick={() => selectQuestion(currentIndex + 1)}
                  disabled={isSubmitting}
                >
                  {t('mockInterview.session.nextQuestion')}
                  <SessionIcon name="arrowRight" size={16} />
                </button>
              ) : (
                <button
                  type="button"
                  className="mock-session__btn mock-session__btn--primary"
                  onClick={completeInterview}
                  disabled={isSubmitting}
                >
                  <SessionIcon name="check" size={16} />
                  {isSubmitting
                    ? t('mockInterview.session.evaluatingButton')
                    : t('mockInterview.session.completeInterview')}
                </button>
              )}
            </footer>
          </section>

          <aside className="mock-session__sidebar">
            <section className="mock-session__side-card">
              <div className="mock-session__interviewer">
                {setup.interviewerExperience === 'voice' ? (
                  <span className="mock-session__voice-orb" aria-hidden="true">
                    <SessionIcon name="mic" size={24} />
                  </span>
                ) : (
                  <InterviewerAvatar gender={setup.interviewerGender || 'female'} />
                )}
                <div>
                  <h2>{t('mockInterview.session.sessionDetailsTitle')}</h2>
                  <p>{setup.jobRole || ''}</p>
                </div>
              </div>
              <dl>
                <div>
                  <dt>{t('mockInterview.session.typeLabel')}</dt>
                  <dd>{t(`mockInterview.categories.${setup.interviewType}`, undefined, setup.interviewType)}</dd>
                </div>
                <div>
                  <dt>{t('mockInterview.session.difficultyLabel')}</dt>
                  <dd>{t(`mockInterview.difficulties.${setup.difficulty}`, undefined, setup.difficulty)}</dd>
                </div>
                <div>
                  <dt>{t('mockInterview.session.languageLabel')}</dt>
                  <dd>{language === 'fr' ? t('common.frenchLanguage') : t('common.englishLanguage')}</dd>
                </div>
                <div>
                  <dt>{t('mockInterview.session.questionsLabel')}</dt>
                  <dd>{t('mockInterview.session.answeredCount', { answered: answeredCount, total: questions.length })}</dd>
                </div>
              </dl>
            </section>

            <section className="mock-session__side-card">
              <h3>{t('mockInterview.session.questionNavigator')}</h3>
              <ol className="mock-session__question-list">
                {questions.map((item, idx) => {
                  const hasDraft = Boolean(draftAnswers[item.id]?.trim())
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        className={[
                          'mock-session__question-pill',
                          idx === currentIndex ? 'is-current' : '',
                          hasDraft ? 'is-answered' : '',
                        ].filter(Boolean).join(' ')}
                        onClick={() => selectQuestion(idx)}
                      >
                        <span className="mock-session__question-num">{idx + 1}</span>
                        <span className="mock-session__question-focus">{item.focusArea || item.category}</span>
                        {hasDraft && <span className="mock-session__question-done">{t('mockInterview.session.answeredBadge')}</span>}
                      </button>
                    </li>
                  )
                })}
              </ol>
            </section>
          </aside>
        </div>
      )}
    </div>
  )
}
