import React, { useEffect, useRef, useState } from 'react'
import { fetchWithAuth, isInvalidSessionResponse } from './auth-session.js'
import {
  buildQuizSubmissionAnswers,
  getQuestionKey,
  getQuizQuestionStatus,
  isQuizAnswerSaved,
  updateQuizAnswerMap,
  validateQuizQuestions,
} from './student-quiz-answers.js'
import { API_BASE_URL } from './api-base-url.js'
import {
  formatQuizTimer,
  getQuizDeadlineMs,
  normalizeQuizDurationMinutes,
  remainingQuizSeconds,
} from './quiz-duration.js'
import { useStudentLanguage } from './i18n/StudentLanguageContext.jsx'

function getQuizAttempts(quizId, attempts) {
  return attempts.filter((attempt) => String(attempt.quizId) === String(quizId))
}

function formatCooldown(seconds, t) {
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const remainder = seconds % 60
  return t('quiz.durationFormat', { hours, minutes, seconds: remainder })
}

export default function StudentQuizPanel({
  courseId,
  enrollmentId,
  quiz,
  attempts,
  onAttemptAdded,
  onLearningDataChanged,
  onLogout,
  showHeader = true,
}) {
  const { t, formatNumber, language } = useStudentLanguage()
  const quizAttempts = getQuizAttempts(quiz._id, attempts)
  const latestSubmittedAttempt = quizAttempts.find((attempt) => attempt.status !== 'started')
  const savedActiveAttempt = quizAttempts.find((attempt) => attempt.status === 'started')
  const completedAttempts = quizAttempts.filter((attempt) => attempt.status === 'submitted').length
  const configuredMaxAttempts = Number(quiz.maxAttempts)
  const initialMaxAttempts = Number.isInteger(configuredMaxAttempts)
    && configuredMaxAttempts >= 1
    && configuredMaxAttempts <= 20
    ? configuredMaxAttempts
    : 3
  const [questionSet, setQuestionSet] = useState(() => (
    savedActiveAttempt?.questions?.length
      ? savedActiveAttempt.questions
      : latestSubmittedAttempt?.questions?.length
        ? latestSubmittedAttempt.questions
        : quiz.questions || []
  ))
  const [activeAttempt, setActiveAttempt] = useState(savedActiveAttempt || null)
  const [answers, setAnswers] = useState(() => Object.fromEntries(
    (savedActiveAttempt?.answers || []).map((answer) => [
      getQuestionKey({ _id: answer.questionId }),
      answer.selectedOptionIndices || [],
    ]),
  ))
  const [savedAnswers, setSavedAnswers] = useState(() => Object.fromEntries(
    (savedActiveAttempt?.answers || []).map((answer) => [
      getQuestionKey({ _id: answer.questionId }),
      answer.selectedOptionIndices || [],
    ]),
  ))
  const [questionIndex, setQuestionIndex] = useState(0)
  const [openedQuestionIndices, setOpenedQuestionIndices] = useState(() => new Set([0]))
  const [view, setView] = useState(savedActiveAttempt ? 'quiz' : latestSubmittedAttempt ? 'results' : 'intro')
  const [secondsRemaining, setSecondsRemaining] = useState(null)
  const [submitting, setSubmitting] = useState(false)
  const [savingQuestionId, setSavingQuestionId] = useState('')
  const [saveFeedback, setSaveFeedback] = useState('')
  const [error, setError] = useState('')
  const [quizStatus, setQuizStatus] = useState(() => ({
    maxAttempts: initialMaxAttempts,
    attemptsUsed: Math.min(completedAttempts, initialMaxAttempts),
    attemptsRemaining: Math.max(0, initialMaxAttempts - completedAttempts),
    passed: quizAttempts.some((attempt) => attempt.passed),
    lockedUntil: null,
    serverTime: null,
  }))
  const [statusRefresh, setStatusRefresh] = useState(0)
  const [serverClockOffset, setServerClockOffset] = useState(null)
  const [lockSecondsRemaining, setLockSecondsRemaining] = useState(0)
  const quizStartVersion = useRef(0)
  const submitLock = useRef(false)
  const answerSaveLock = useRef(false)
  const submitRef = useRef(null)
  const timerSubmissionRequested = useRef(false)
  const serverClockAnchor = useRef(null)
  const answersRef = useRef(answers)
  const savedAnswersRef = useRef(savedAnswers)
  const questions = questionSet
  const questionCount = questions.length
  const currentQuestion = questions[questionIndex]
  const currentQuestionKey = currentQuestion ? getQuestionKey(currentQuestion) : ''
  const currentSelection = currentQuestion ? answers[currentQuestionKey] || [] : []
  const currentAnswerIsSaved = isQuizAnswerSaved(currentQuestion, answers, savedAnswers)
  const isFinalQuestion = questionIndex === questionCount - 1
  const hasSavedCurrentSelection = currentAnswerIsSaved && currentSelection.length > 0
  const hasUnsavedCurrentSelection = currentSelection.length > 0 && !currentAnswerIsSaved
  const questionValidation = validateQuizQuestions(questions)
  const answeredCount = questions.filter((question, index) => {
    const questionStatus = getQuizQuestionStatus(
      question,
      index,
      openedQuestionIndices,
      answers,
      savedAnswers,
    )
    return questionStatus === 'saved' || questionStatus === 'selected'
  }).length
  const isLocked = Boolean(quizStatus.lockedUntil && lockSecondsRemaining > 0)
  const maxAttempts = quizStatus.maxAttempts ?? initialMaxAttempts
  const hasAttemptsLeft = quizStatus.attemptsRemaining > 0 && !isLocked && !quizStatus.passed
  const latestResult = activeAttempt?.status === 'submitted' ? activeAttempt : latestSubmittedAttempt
  const timeLimitMinutes = normalizeQuizDurationMinutes(
    activeAttempt?.timeLimitMinutes ?? quiz.timeLimitMinutes,
  )
  const rawPassingPercentage = quiz.passingPercentage
  const passingPercentage = rawPassingPercentage == null || rawPassingPercentage === ''
    ? 70
    : Number(rawPassingPercentage)
  const hasPassingPercentage = Number.isFinite(passingPercentage) && passingPercentage >= 1 && passingPercentage <= 100
  const quizTimeExpired = secondsRemaining === 0

  function applyQuizStatus(status) {
    if (!status || typeof status !== 'object') return
    setQuizStatus(status)
    if (status.serverTime) {
      const serverTime = new Date(status.serverTime).getTime()
      if (Number.isFinite(serverTime)) {
        serverClockAnchor.current = {
          serverTimeMs: serverTime,
          monotonicTimeMs: performance.now(),
        }
        const offset = serverTime - Date.now()
        setServerClockOffset(offset)
        setLockSecondsRemaining(status.lockedUntil
          ? Math.max(0, Math.ceil((new Date(status.lockedUntil).getTime() - (Date.now() + offset)) / 1000))
          : 0)
      } else {
        setServerClockOffset(null)
      }
    }
  }

  useEffect(() => {
    const controller = new AbortController()
    const startVersion = quizStartVersion.current
    async function loadQuizStatus() {
      try {
        const savedAuth = sessionStorage.getItem('lms.auth')
        const auth = savedAuth ? JSON.parse(savedAuth) : null
        if (typeof auth?.token !== 'string') {
          onLogout()
          return
        }
        const response = await fetchWithAuth(
          `${API_BASE_URL}/courses/${encodeURIComponent(courseId)}/quizzes/${encodeURIComponent(quiz._id)}/attempts/status`,
          { headers: { Authorization: `Bearer ${auth.token}` }, signal: controller.signal },
          API_BASE_URL,
          auth.token,
        )
        const result = await response.json()
        if (isInvalidSessionResponse(response, result)) {
          onLogout()
          return
        }
        if (response.status === 404 && result.message === 'API route not found.') {
          console.warn('Quiz attempt status endpoint is unavailable; using the loaded attempt history.')
          return
        }
        if (!response.ok) throw new Error(result.message || t('quiz.statusLoadError'))
        if (startVersion === quizStartVersion.current) {
          applyQuizStatus(result.quizStatus)
          if (result.attempt?.status === 'submitted') {
            setActiveAttempt(result.attempt)
            setQuestionSet(result.attempt.questions?.length
              ? result.attempt.questions
              : quiz.questions || [])
            setView('results')
            onAttemptAdded(result.attempt, result.courseProgress)
            onLearningDataChanged()
          } else if (result.activeAttempt?.status === 'started') {
            const active = result.activeAttempt
            const savedAnswers = Object.fromEntries((active.answers || []).map((answer) => [
              getQuestionKey({ _id: answer.questionId }),
              answer.selectedOptionIndices || [],
            ]))
            setQuestionSet(active.questions?.length ? active.questions : quiz.questions || [])
            setActiveAttempt(active)
            answersRef.current = savedAnswers
            setAnswers(savedAnswers)
            savedAnswersRef.current = savedAnswers
            setSavedAnswers(savedAnswers)
            setView('quiz')
          }
        }
      } catch (statusError) {
        if (statusError.name !== 'AbortError' && startVersion === quizStartVersion.current) {
          setError(statusError instanceof Error ? statusError.message : t('quiz.statusLoadError'))
        }
      }
    }
    void loadQuizStatus()
    return () => controller.abort()
  }, [courseId, enrollmentId, quiz._id, statusRefresh, onLogout, t])

  useEffect(() => {
    const currentAttempts = getQuizAttempts(quiz._id, attempts)
    const savedAttempt = currentAttempts.find((attempt) => attempt.status === 'started')
    if (savedAttempt && String(savedAttempt._id) !== String(activeAttempt?._id)) {
      const savedAnswers = Object.fromEntries((savedAttempt.answers || []).map((answer) => [
        getQuestionKey({ _id: answer.questionId }),
        answer.selectedOptionIndices || [],
      ]))
      setQuestionSet(savedAttempt.questions?.length ? savedAttempt.questions : quiz.questions || [])
      setActiveAttempt(savedAttempt)
      answersRef.current = savedAnswers
      setAnswers(savedAnswers)
      savedAnswersRef.current = savedAnswers
      setSavedAnswers(savedAnswers)
      setQuestionIndex(0)
      setOpenedQuestionIndices(new Set([0]))
      setView('quiz')
      return
    }

    const latestSubmittedAttempt = currentAttempts.find((attempt) => attempt.status !== 'started')
    if (!activeAttempt && view === 'intro' && latestSubmittedAttempt) {
      setQuestionSet(latestSubmittedAttempt.questions?.length
        ? latestSubmittedAttempt.questions
        : quiz.questions || [])
      setView('results')
    }
  }, [activeAttempt, attempts, quiz._id, quiz.questions, view])

  useEffect(() => {
    if (!quizStatus.lockedUntil) {
      setLockSecondsRemaining(0)
      return undefined
    }
    let refreshRequested = false
    const updateCountdown = () => {
      const remaining = Math.max(0, Math.ceil(
        (new Date(quizStatus.lockedUntil).getTime() - (Date.now() + serverClockOffset)) / 1000,
      ))
      setLockSecondsRemaining(remaining)
      if (remaining === 0 && !refreshRequested) {
        refreshRequested = true
        setStatusRefresh((value) => value + 1)
      }
    }
    updateCountdown()
    const timerId = window.setInterval(updateCountdown, 1000)
    return () => window.clearInterval(timerId)
  }, [quizStatus.lockedUntil, serverClockOffset])

  async function saveAnswer(question, selectedOptionIndices) {
    if (!activeAttempt?._id || answerSaveLock.current || quizTimeExpired) return false
    const questionId = getQuestionKey(question)
    if (!/^[a-f\d]{24}$/.test(questionId)) {
      setError(t('quiz.invalidQuestionId'))
      return false
    }

    answerSaveLock.current = true
    setSavingQuestionId(questionId)
    setError('')
    setSaveFeedback('')
    try {
      const savedAuth = sessionStorage.getItem('lms.auth')
      const auth = savedAuth ? JSON.parse(savedAuth) : null
      if (typeof auth?.token !== 'string') {
        onLogout()
        return false
      }
      const response = await fetchWithAuth(
        `${API_BASE_URL}/courses/${encodeURIComponent(courseId)}/quizzes/${encodeURIComponent(quiz._id)}/attempts/${encodeURIComponent(activeAttempt._id)}/answers`,
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${auth.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ questionId, selectedOptionIndices }),
        },
        API_BASE_URL,
        auth.token,
      )
      const result = await response.json()
      if (isInvalidSessionResponse(response, result)) {
        onLogout()
        return false
      }
      if (!response.ok) throw new Error(result.message || t('quiz.answerSaveError'))
      if (result.attempt?.status === 'submitted') {
        setActiveAttempt(result.attempt)
        setView('results')
        onAttemptAdded(result.attempt, result.courseProgress)
        onLearningDataChanged()
        return false
      }
      const confirmedAnswer = result.attempt?.answers?.find((answer) => (
        getQuestionKey({ _id: answer.questionId }) === questionId
      ))
      const confirmedSelection = confirmedAnswer?.selectedOptionIndices
      const expectedSelection = [...selectedOptionIndices].sort((a, b) => a - b)
      if (
        !result.attempt?._id
        || result.attempt.status !== 'started'
        || !Array.isArray(confirmedSelection)
        || confirmedSelection.length !== expectedSelection.length
        || !confirmedSelection.every((optionIndex, index) => optionIndex === expectedSelection[index])
      ) {
        throw new Error(t('quiz.answerSaveUnconfirmed'))
      }
      const saved = { ...savedAnswersRef.current, [questionId]: confirmedSelection }
      savedAnswersRef.current = saved
      setSavedAnswers(saved)
      setActiveAttempt(result.attempt)
      setSaveFeedback(t('quiz.answerSaved'))
      onAttemptAdded(result.attempt)
      return true
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : t('quiz.answerSaveError'))
      return false
    } finally {
      answerSaveLock.current = false
      setSavingQuestionId('')
    }
  }

  function setAnswer(question, optionIndex) {
    if (answerSaveLock.current || questionValidation.error || quizTimeExpired) return
    let next
    try {
      next = updateQuizAnswerMap(answersRef.current, question, optionIndex)
    } catch (selectionError) {
      setError(selectionError instanceof Error ? selectionError.message : t('quiz.invalidOptionError'))
      return
    }
    answersRef.current = next
    setAnswers(next)
    setError('')
    setSaveFeedback('')
  }

  async function startQuiz() {
    if (!quiz._id) {
      setError(t('quiz.missingQuizIdError'))
      return
    }
    if (!hasPassingPercentage) {
      setError(t('quiz.missingPassingScoreError'))
      return
    }
    quizStartVersion.current += 1
    timerSubmissionRequested.current = false
    serverClockAnchor.current = null
    setSecondsRemaining(null)
    setServerClockOffset(null)
    setSubmitting(true)
    setError('')
    setSaveFeedback('')
    try {
      const savedAuth = sessionStorage.getItem('lms.auth')
      const auth = savedAuth ? JSON.parse(savedAuth) : null
      if (typeof auth?.token !== 'string') {
        onLogout()
        return
      }
      const response = await fetchWithAuth(`${API_BASE_URL}/courses/${encodeURIComponent(courseId)}/quizzes/${encodeURIComponent(quiz._id)}/attempts/start`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${auth.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ enrollmentId, language }),
      }, API_BASE_URL, auth.token)
      const result = await response.json()
      if (isInvalidSessionResponse(response, result)) {
        onLogout()
        return
      }
      if (result.quizStatus) applyQuizStatus(result.quizStatus)
      if (!response.ok) {
        if (response.status !== 423) throw new Error(result.message || t('quiz.startFailedError'))
        return
      }
      if (!result.attempt?._id || !result.attempt.startedAt) {
        throw new Error(t('quiz.startUnconfirmedError'))
      }
      if (!Array.isArray(result.questions) || !result.questions.length) {
        throw new Error(t('quiz.missingQuestionsError'))
      }
      const questionValidation = validateQuizQuestions(result.questions)
      if (questionValidation.error) throw new Error(questionValidation.error)
      const savedQuestionIds = new Set(result.questions.map(getQuestionKey))
      const savedAnswers = Object.fromEntries((result.attempt.answers || [])
        .filter((answer) => (
          Array.isArray(answer.selectedOptionIndices)
          && savedQuestionIds.has(getQuestionKey({ _id: answer.questionId }))
        ))
        .map((answer) => [
          getQuestionKey({ _id: answer.questionId }),
          answer.selectedOptionIndices,
        ]))
      setQuestionSet(result.questions)
      setActiveAttempt(result.attempt)
      setAnswers(savedAnswers)
      answersRef.current = savedAnswers
      setSavedAnswers(savedAnswers)
      savedAnswersRef.current = savedAnswers
      setQuestionIndex(0)
      setOpenedQuestionIndices(new Set([0]))
      setView('quiz')
      setError('')
      onAttemptAdded(result.attempt)
      onLearningDataChanged()
    } catch (startError) {
      setError(startError instanceof Error ? startError.message : t('quiz.startFailedError'))
    } finally {
      setSubmitting(false)
    }
  }

  async function submitQuiz({ automatic = false } = {}) {
    if (!activeAttempt?._id || submitLock.current) return
    const submission = automatic
      ? { answers: [] }
      : buildQuizSubmissionAnswers(questions, savedAnswersRef.current, answersRef.current)
    if (submission.error) {
      setError(submission.error)
      return
    }
    if (
      !automatic
      && !window.confirm(t('quiz.submitConfirm'))
    ) {
      return
    }
    submitLock.current = true
    quizStartVersion.current += 1
    setSubmitting(true)
    setError('')
    const quizAnswers = submission.answers
    try {
      const savedAuth = sessionStorage.getItem('lms.auth')
      const auth = savedAuth ? JSON.parse(savedAuth) : null
      if (typeof auth?.token !== 'string') {
        onLogout()
        return
      }
      const response = await fetchWithAuth(`${API_BASE_URL}/courses/${encodeURIComponent(courseId)}/quizzes/${encodeURIComponent(quiz._id)}/attempts/${encodeURIComponent(activeAttempt._id)}/submit`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${auth.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ answers: quizAnswers }),
      }, API_BASE_URL, auth.token)
      const result = await response.json()
      if (isInvalidSessionResponse(response, result)) {
        onLogout()
        return
      }
      if (!response.ok) throw new Error(result.message || t('quiz.submitFailedError'))
      if (result.quizStatus) applyQuizStatus(result.quizStatus)
      if (!result.attempt?._id || result.attempt.status !== 'submitted') {
        throw new Error(t('quiz.submitUnconfirmedError'))
      }
      setActiveAttempt(result.attempt)
      setView('results')
      onAttemptAdded(result.attempt, result.courseProgress)
      onLearningDataChanged()
    } catch (submitError) {
      const message = submitError instanceof Error ? submitError.message : t('quiz.submitFailedError')
      setError(message)
      if (automatic) timerSubmissionRequested.current = false
    } finally {
      submitLock.current = false
      setSubmitting(false)
    }
  }
  submitRef.current = () => submitQuiz({ automatic: true })

  function openQuestion(index) {
    if (quizTimeExpired) return
    setOpenedQuestionIndices((opened) => new Set([...opened, index]))
    setQuestionIndex(index)
  }

  async function saveAndAdvance() {
    const saved = await saveAnswer(currentQuestion, currentSelection)
    if (saved && !timerSubmissionRequested.current) openQuestion(questionIndex + 1)
  }

  async function saveAndSubmit() {
    const saved = hasSavedCurrentSelection
      || await saveAnswer(currentQuestion, currentSelection)
    if (saved && !timerSubmissionRequested.current) await submitQuiz()
  }

  useEffect(() => {
    timerSubmissionRequested.current = false
    setSecondsRemaining(null)
  }, [activeAttempt?._id])

  useEffect(() => {
    if (view !== 'quiz' || !activeAttempt || timeLimitMinutes <= 0) {
      setSecondsRemaining(null)
      return undefined
    }
    if (serverClockOffset === null) {
      setSecondsRemaining(null)
      return undefined
    }
    const deadline = getQuizDeadlineMs(activeAttempt, quiz)
    const clockAnchor = serverClockAnchor.current
    if (deadline === null || !clockAnchor) {
      setSecondsRemaining(null)
      return undefined
    }
    const synchronizedServerNow = clockAnchor.serverTimeMs
      + (performance.now() - clockAnchor.monotonicTimeMs)
    const timerStartedAt = performance.now()
    const updateTimeRemaining = () => {
      const remaining = remainingQuizSeconds(
        deadline,
        synchronizedServerNow,
        performance.now() - timerStartedAt,
      )
      setSecondsRemaining(remaining)
      if (remaining === 0 && !timerSubmissionRequested.current && !answerSaveLock.current) {
        timerSubmissionRequested.current = true
        void submitRef.current?.()
      }
    }
    updateTimeRemaining()
    const timerId = window.setInterval(updateTimeRemaining, 1000)
    return () => window.clearInterval(timerId)
  }, [activeAttempt, quiz, serverClockOffset, timeLimitMinutes, view])

  function findSavedAnswer(result, question) {
    const questionKey = getQuestionKey(question)
    return result?.answers?.find((answer) => getQuestionKey({ _id: answer.questionId }) === questionKey)
  }

  const correctCount = latestResult?.correctAnswers ?? latestResult?.answers?.filter((answer) => (
    answer.selectedOptionIndices?.length === answer.correctOptionIndices?.length
    && answer.selectedOptionIndices?.every((index, answerIndex) => index === answer.correctOptionIndices[answerIndex])
  )).length ?? 0
  const earnedPoints = Number(latestResult?.earnedPoints) || 0
  const totalPoints = Number(latestResult?.totalPoints) || 0

  return (
    <section className="student-course-activity student-quiz-experience">
      {showHeader && (
        <header>
          <span className="student-eyebrow">{t('quiz.eyebrow')}</span>
          <h2>{quiz.title || t('quiz.defaultTitle')}</h2>
          {quiz.description && <p>{quiz.description}</p>}
        </header>
      )}
      {error && <p className="student-courses__message is-error" role="alert">{error}</p>}

      {view === 'intro' && (
        <div className="student-quiz-intro">
          <p className="student-eyebrow">{t('quiz.beforeYouBegin')}</p>
          <h3>{quiz.title || t('quiz.defaultTitle')}</h3>
          {quiz.description && <p>{quiz.description}</p>}
          <div className="student-quiz-intro__facts">
            <span><small>{t('quiz.questions')}</small><strong>{formatNumber(questionCount)}</strong></span>
            <span><small>{t('quiz.timeLimit')}</small><strong>{t('quiz.minutesCount', { minutes: formatNumber(timeLimitMinutes) })}</strong></span>
            <span><small>{t('quiz.passingScore')}</small><strong>{hasPassingPercentage ? `${passingPercentage}%` : t('quiz.notConfigured')}</strong></span>
            <span><small>{t('quiz.attempts')}</small><strong>{t('quiz.attemptsRemainingOf', { remaining: formatNumber(quizStatus.attemptsRemaining), max: formatNumber(maxAttempts) })}</strong></span>
          </div>
          {isLocked && !quizStatus.passed && (
            <p className="student-quiz-lock" role="status">
              {t('quiz.lockedCooldown', { max: formatNumber(maxAttempts) })} <strong>{formatCooldown(lockSecondsRemaining, t)}</strong>.
            </p>
          )}
          {quizStatus.passed && <p className="student-quiz-lock" role="status">{t('quiz.passedNotice')}</p>}
          {!quizStatus.passed && !isLocked && quizStatus.attemptsRemaining === 0 && (
            <p className="student-quiz-lock" role="status">{t('quiz.noAttemptsLeft')}</p>
          )}
          {hasAttemptsLeft && (
            <button className="student-button" type="button" onClick={startQuiz} disabled={submitting}>
              {submitting ? t('quiz.starting') : t('quiz.startQuiz')}
            </button>
          )}
        </div>
      )}

      {view === 'quiz' && currentQuestion && (
        <div className="student-quiz-running">
          {questionValidation.error && (
            <p className="student-courses__message is-error" role="alert">{questionValidation.error}</p>
          )}
          <div className="student-quiz-running__top">
            <span>{t('quiz.questionOf', { current: formatNumber(questionIndex + 1), total: formatNumber(questionCount) })}</span>
            <strong className={secondsRemaining !== null && secondsRemaining <= 60 ? 'is-urgent' : ''}>
              {secondsRemaining === null
                ? t('quiz.syncingTimer')
                : t('quiz.timeRemaining', { time: formatQuizTimer(secondsRemaining) })}
            </strong>
          </div>
          <nav className="student-quiz-question-nav" aria-label={t('quiz.questionsNavAria')}>
            {questions.map((question, index) => {
              const questionStatus = getQuizQuestionStatus(
                question,
                index,
                openedQuestionIndices,
                answers,
                savedAnswers,
              )
              const statusLabel = questionStatus === 'saved'
                ? t('quiz.statusSaved')
                : questionStatus === 'selected'
                  ? t('quiz.statusSelected')
                  : questionStatus === 'opened' ? t('quiz.statusOpened') : t('quiz.statusNotOpened')
              return (
                <button
                  key={question._id || index}
                  type="button"
                  className={`is-${questionStatus}${index === questionIndex ? ' is-current' : ''}`}
                  aria-label={t('quiz.questionStatusAria', { number: index + 1, status: statusLabel })}
                  aria-current={index === questionIndex ? 'step' : undefined}
                  disabled={submitting || quizTimeExpired || Boolean(questionValidation.error)}
                  onClick={() => openQuestion(index)}
                >
                  {index + 1}
                </button>
              )
            })}
          </nav>
          <div className="student-quiz-running__status">
            <span>{t('quiz.answeredCount', { count: formatNumber(answeredCount) })}</span>
            <span>{t('quiz.unansweredCount', { count: formatNumber(questionCount - answeredCount) })}</span>
          </div>
          <fieldset className="student-quiz-question">
            <legend>{currentQuestion.prompt}</legend>
            {(currentQuestion.options || []).map((option, optionIndex) => {
              const multiple = currentQuestion.type === 'multiple-select'
              const questionId = getQuestionKey(currentQuestion)
              const selected = (answers[questionId] || []).includes(optionIndex)
              return (
                <label key={`${questionId}-${optionIndex}`} className={selected ? 'is-selected' : ''}>
                  <input
                    type={multiple ? 'checkbox' : 'radio'}
                    name={`quiz-${quiz._id}-question-${questionId || questionIndex}`}
                    checked={selected}
                    disabled={Boolean(savingQuestionId) || Boolean(questionValidation.error) || submitting || quizTimeExpired}
                    onChange={() => setAnswer(currentQuestion, optionIndex)}
                  />
                  <span>{option}</span>
                </label>
              )
            })}
          </fieldset>
          <div className="student-quiz-running__actions">
            <button type="button" className="student-button student-button--secondary" disabled={submitting || quizTimeExpired || questionIndex === 0 || Boolean(questionValidation.error)} onClick={() => openQuestion(questionIndex - 1)}>
              {t('common.previous')}
            </button>
            <div className="student-quiz-running__actions-group">
              {isFinalQuestion ? (
                <button
                  type="button"
                  className="student-button"
                  onClick={() => void saveAndSubmit()}
                  disabled={
                    submitting
                    || quizTimeExpired
                    || Boolean(savingQuestionId)
                    || Boolean(questionValidation.error)
                    || !currentSelection.length
                  }
                >
                  {savingQuestionId === currentQuestionKey
                    ? t('common.saving')
                    : submitting ? t('common.submitting') : t('quiz.saveAndSubmit')}
                </button>
              ) : hasUnsavedCurrentSelection ? (
                <button
                  type="button"
                  className="student-button"
                  onClick={() => void saveAndAdvance()}
                  disabled={
                    submitting
                    || quizTimeExpired
                    || Boolean(savingQuestionId)
                    || Boolean(questionValidation.error)
                  }
                >
                  {savingQuestionId === currentQuestionKey ? t('common.saving') : t('quiz.saveAndNext')}
                </button>
              ) : (
                <button
                  type="button"
                  className="student-button"
                  onClick={() => openQuestion(questionIndex + 1)}
                  disabled={
                    submitting
                    || quizTimeExpired
                    || Boolean(savingQuestionId)
                    || Boolean(questionValidation.error)
                  }
                >
                  {t('common.next')}
                </button>
              )}
            </div>
          </div>
          <p className="student-quiz-running__hint">{t('quiz.revisitHint')}</p>
          {saveFeedback && (
            <p className="student-quiz-running__feedback" role="status">{saveFeedback}</p>
          )}
        </div>
      )}

      {view === 'results' && latestResult && (
        <div className="student-quiz-results">
          <div className={`student-quiz-results__status${latestResult.passed ? ' is-passed' : ' is-failed'}`}>
            <span>{latestResult.passed ? t('quiz.passed') : t('quiz.failed')}</span>
            <strong>{latestResult.scorePercentage}%</strong>
          </div>
          <div className="student-quiz-results__summary">
            <span><small>{t('quiz.score')}</small><strong>{t('quiz.marksSummary', { earned: formatNumber(earnedPoints), total: formatNumber(totalPoints) })}</strong></span>
            <span><small>{t('quiz.correctAnswers')}</small><strong>{formatNumber(correctCount)}</strong></span>
            <span><small>{t('quiz.incorrectAnswers')}</small><strong>{formatNumber(latestResult.incorrectAnswers ?? questionCount - correctCount)}</strong></span>
            <span><small>{t('quiz.percentage')}</small><strong>{latestResult.scorePercentage}%</strong></span>
          </div>
          <h3>{t('quiz.answerReview')}</h3>
          <div className="student-quiz-review">
            {questions.map((question, index) => {
              const savedAnswer = findSavedAnswer(latestResult, question)
              const selected = savedAnswer?.selectedOptionIndices || []
              const correct = savedAnswer?.correctOptionIndices || []
              const correctIndices = new Set(correct)
              const selectedIndices = new Set(selected)
              const isCorrect = selected.length === correct.length
                && selected.every((optionIndex) => correctIndices.has(optionIndex))
              return (
                <fieldset key={question._id || index} className="student-quiz-question student-quiz-review__question">
                  <legend>
                    {index + 1}. {question.prompt}{' '}
                    <span className={`student-quiz-review__status${isCorrect ? ' is-correct' : ' is-incorrect'}`}>
                      {isCorrect ? t('quiz.correct') : t('quiz.incorrect')}
                    </span>
                  </legend>
                  {(question.options || []).map((option, optionIndex) => {
                    const wasSelected = selectedIndices.has(optionIndex)
                    const isCorrectOption = correctIndices.has(optionIndex)
                    const isIncorrectSelection = wasSelected && !isCorrectOption
                    const isMissingCorrectOption = !wasSelected && isCorrectOption
                    const optionClassName = [
                      wasSelected ? 'is-selected' : '',
                      isCorrectOption ? 'is-review-correct' : '',
                      isIncorrectSelection ? 'is-review-incorrect' : '',
                    ].filter(Boolean).join(' ')
                    return (
                      <label key={`${question._id || index}-${optionIndex}`} className={optionClassName}>
                        <input
                          type={question.type === 'multiple-select' ? 'checkbox' : 'radio'}
                          checked={wasSelected}
                          disabled
                          readOnly
                        />
                        <span>{option}</span>
                        {isIncorrectSelection && <small className="student-quiz-review__option-status">{t('quiz.yourAnswerIncorrect')}</small>}
                        {isMissingCorrectOption && <small className="student-quiz-review__option-status">{t('quiz.correctAnswerMissing')}</small>}
                      </label>
                    )
                  })}
                  {!selected.length && <p className="student-quiz-review__not-answered">{t('quiz.notAnswered')}</p>}
                  {savedAnswer?.explanation && <small className="student-quiz-review__explanation">{savedAnswer.explanation}</small>}
                </fieldset>
              )
            })}
          </div>
          {hasAttemptsLeft && (
            <button className="student-button" type="button" onClick={startQuiz} disabled={submitting}>
              {submitting ? t('quiz.starting') : t('quiz.retakeQuiz')}
            </button>
          )}
          {isLocked && !quizStatus.passed && (
            <p className="student-quiz-lock" role="status">
              {t('quiz.lockedCooldown', { max: formatNumber(maxAttempts) })} <strong>{formatCooldown(lockSecondsRemaining, t)}</strong>.
            </p>
          )}
        </div>
      )}

    </section>
  )
}
