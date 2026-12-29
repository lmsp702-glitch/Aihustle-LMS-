import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { API_BASE_URL } from './api-base-url.js'
import { fetchWithAuth, isInvalidSessionResponse } from './auth-session.js'
import { useOptionalStudentLanguage } from './i18n/StudentLanguageContext.jsx'
import MockInterviewRecordingControl from './MockInterviewRecordingControl.jsx'
import {
  readMockInterviewDraftAnswers,
  readMockInterviewSession,
  saveMockInterviewDraftAnswers,
  saveMockInterviewSession,
} from './mock-interview-state.js'
import {
  buildSpokenQuestionPrompt,
  detectVoiceCommand,
  selectSpeechSynthesisVoice,
} from './mock-interview-voice.js'
import {
  getRecordingContentType,
  getRecordingDurationMs,
  getRecordingFileExtension,
  getSupportedRecordingMimeType,
} from './mock-interview-recording.js'
import {
  beginRecordingSegment,
  clearRecordingSegment,
  getNextRecordingSegmentIndex,
  getRecordingSegments,
  saveRecordingDuration,
  saveRecordingChunk,
  saveRecordingUploadState,
} from './mock-interview-recordings.js'
import './MockInterviewSession.css'

function SessionIcon({ name, size = 18 }) {
  const paths = {
    arrowLeft: <><path d="m15 18-6-6 6-6" /><path d="M9 12h10" /></>,
    arrowRight: <><path d="M5 12h14M14 7l5 5-5 5" /></>,
    check: <><path d="m5 12 4 4L19 6" /></>,
    mic: <><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3M9 21h6" /></>,
    micOff: <><path d="M3 3l18 18M9 9v2a3 3 0 0 0 5.12 2.12M15 9V6a3 3 0 0 0-5.83-1M5 11a7 7 0 0 0 12.3 4.6M12 18v3M9 21h6" /></>,
    camera: <><rect x="3" y="6" width="13" height="12" rx="2" /><path d="m16 10 5-3v10l-5-3" /></>,
    cameraOff: <><path d="m3 3 18 18M10 6h4a2 2 0 0 1 2 2v2l5-3v10l-5-3v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2" /></>,
    screen: <><rect x="3" y="4" width="18" height="13" rx="2" /><path d="M8 21h8M12 17v4M9 9l3-2 3 2M12 7v6" /></>,
    captions: <><rect x="3" y="5" width="18" height="14" rx="3" /><path d="M10 10a2 2 0 1 0 0 4M17 10a2 2 0 1 0 0 4" /></>,
    settings: <><circle cx="12" cy="12" r="3" /><path d="m19.4 15 .1.1a1.7 1.7 0 0 1-2.4 2.4l-.1-.1a1.7 1.7 0 0 0-2.9 1.2v.2a1.7 1.7 0 0 1-3.4 0v-.2a1.7 1.7 0 0 0-2.9-1.2l-.1.1a1.7 1.7 0 0 1-2.4-2.4l.1-.1a1.7 1.7 0 0 0-1.2-2.9H4a1.7 1.7 0 0 1 0-3.4h.2a1.7 1.7 0 0 0 1.2-2.9l-.1-.1a1.7 1.7 0 0 1 2.4-2.4l.1.1a1.7 1.7 0 0 0 2.9-1.2V2a1.7 1.7 0 0 1 3.4 0v.2a1.7 1.7 0 0 0 2.9 1.2l.1-.1a1.7 1.7 0 0 1 2.4 2.4l-.1.1a1.7 1.7 0 0 0 1.2 2.9h.2a1.7 1.7 0 0 1 0 3.4h-.2a1.7 1.7 0 0 0-1.2 2.9Z" /></>,
    clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
    globe: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18" /></>,
    close: <><path d="m6 6 12 12M18 6 6 18" /></>,
    fullscreen: <><path d="M8 3H5a2 2 0 0 0-2 2v3M16 3h3a2 2 0 0 1 2 2v3M21 16v3a2 2 0 0 1-2 2h-3M3 16v3a2 2 0 0 0 2 2h3" /></>,
    more: <><circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /></>,
    phoneOff: <><path d="M22 16.9v3a2 2 0 0 1-2.2 2A19.8 19.8 0 0 1 11.2 19M5.2 14.8a19.8 19.8 0 0 1-2.1-8.7A2 2 0 0 1 5.1 4h3a2 2 0 0 1 2 1.7l.4 2.5a2 2 0 0 1-.6 1.7l-1.2 1.2M14.8 14.8l1.2-1.2a2 2 0 0 1 1.7-.6l2.5.4a2 2 0 0 1 1.7 2v1.5M3 3l18 18" /></>,
    user: <><circle cx="12" cy="8" r="4" /><path d="M5 21a7 7 0 0 1 14 0" /></>,
    profile: <><circle cx="12" cy="8" r="4" /><path d="M5 21a7 7 0 0 1 14 0" /></>,
    message: <><path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5 8 8 0 0 1-3.5-.8L4 20l1.5-4A7.5 7.5 0 1 1 20 11.5Z" /></>,
    bulb: <><path d="M9 18h6M10 22h4M8.5 14.5a6 6 0 1 1 7 0c-1.1.8-1.5 1.7-1.5 3.5h-4c0-1.8-.4-2.7-1.5-3.5Z" /></>,
    volumeOn: <><path d="M11 5 6 9H2v6h4l5 4V5Z" /><path d="M15.5 8.5a5 5 0 0 1 0 7" /><path d="M18.5 5.5a9 9 0 0 1 0 13" /></>,
    volumeOff: <><path d="M11 5 6 9H2v6h4l5 4V5Z" /><path d="m22 9-6 6M16 9l6 6" /></>,
    repeat: <><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" /></>,
    skip: <><path d="m5 4 10 8-10 8V4Z" /><path d="M19 5v14" /></>,
    spark: <><path d="m12 2 1.7 5.3L19 9l-5.3 1.7L12 16l-1.7-5.3L5 9l5.3-1.7L12 2Z" /></>,
  }

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[name] || paths.spark}
    </svg>
  )
}

function stopMediaStream(stream) {
  if (!stream) return
  for (const track of stream.getTracks()) {
    track.onended = null
    track.stop()
  }
}

function getCaptureErrorKey(error, mediaType) {
  const errorName = error?.name
  if (['NotFoundError', 'DevicesNotFoundError', 'OverconstrainedError'].includes(errorName)) {
    return `${mediaType}MissingError`
  }
  if (['NotAllowedError', 'PermissionDeniedError', 'SecurityError'].includes(errorName)) {
    return `${mediaType}PermissionError`
  }
  if (['NotReadableError', 'TrackStartError'].includes(errorName)) {
    return `${mediaType}InUseError`
  }
  return `${mediaType}CaptureError`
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
  const [isLoading, setIsLoading] = useState(() => Boolean(querySessionId))
  const [error, setError] = useState('')
  const [captionText, setCaptionText] = useState('')
  const [captionSpeaker, setCaptionSpeaker] = useState('interviewer')
  const [showCaptions, setShowCaptions] = useState(false)
  const [isMicEnabled, setIsMicEnabled] = useState(false)
  const [isCameraEnabled, setIsCameraEnabled] = useState(false)
  const [cameraStream, setCameraStream] = useState(null)
  const [isScreenSharing, setIsScreenSharing] = useState(false)
  const [screenShareStream, setScreenShareStream] = useState(null)
  const [mediaError, setMediaError] = useState('')
  const [isMicBusy, setIsMicBusy] = useState(false)
  const [isCameraBusy, setIsCameraBusy] = useState(false)
  const [isScreenShareBusy, setIsScreenShareBusy] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [mediaDevices, setMediaDevices] = useState({ microphones: [], cameras: [] })
  const [selectedMicrophoneId, setSelectedMicrophoneId] = useState('')
  const [selectedCameraId, setSelectedCameraId] = useState('')
  const [currentIndex, setCurrentIndex] = useState(0)
  const [draftState, setDraftState] = useState(() => ({
    sessionId: session?.sessionId || '',
    answers: {
      ...(session?.submittedAnswers || {}),
      ...readMockInterviewDraftAnswers(session?.sessionId),
    },
  }))
  const draftStateRef = useRef(draftState)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState('')
  const [recordingError, setRecordingError] = useState('')
  const [recordingUploadFailed, setRecordingUploadFailed] = useState(false)
  const [isRecording, setIsRecording] = useState(false)
  const [isUploadingRecording, setIsUploadingRecording] = useState(false)
  const [answerSaveStatus, setAnswerSaveStatus] = useState('')
  const [answerSaveError, setAnswerSaveError] = useState('')
  const saveTimerRef = useRef(null)
  const saveQueueRef = useRef({})
  const savedAnswersRef = useRef({})
  const completionInProgressRef = useRef(false)
  const expiryCompletionStartedRef = useRef(false)
  const mediaRecorderRef = useRef(null)
  const recordingStreamRef = useRef(null)
  const recordingChunkIndexRef = useRef(0)
  const recordingWriteQueueRef = useRef(Promise.resolve())
  const recordingStoppedPromiseRef = useRef(Promise.resolve())
  const recordingPersistenceFailedRef = useRef(false)
  const recordingStartedAtRef = useRef(0)
  const captureStartingRef = useRef(false)
  const sessionExpiredRef = useRef(false)
  const [remainingSeconds, setRemainingSeconds] = useState(0)
  const [interviewerVideoFailed, setInterviewerVideoFailed] = useState(false)
  const [restImageFailed, setRestImageFailed] = useState(false)
  const [isListening, setIsListening] = useState(false)
  const [isAiVoiceEnabled, setIsAiVoiceEnabled] = useState(true)
  const isAiVoiceEnabledRef = useRef(true)
  const [isAiSpeaking, setIsAiSpeaking] = useState(false)
  const isAiSpeakingRef = useRef(false)
  const [isExplaining, setIsExplaining] = useState(false)
  const isExplainingRef = useRef(false)
  const [ttsAutoplayBlocked, setTtsAutoplayBlocked] = useState(false)
  const [ttsUnsupported, setTtsUnsupported] = useState(false)
  const [voiceWarning, setVoiceWarning] = useState('')
  const [voicesVersion, setVoicesVersion] = useState(0)
  const [explanationsByKey, setExplanationsByKey] = useState({})
  const [commandNotice, setCommandNotice] = useState('')
  const [speechInterimText, setSpeechInterimText] = useState('')
  const speechInterimTextRef = useRef('')
  const recognitionRef = useRef(null)
  const recognitionStopRequestedRef = useRef(false)
  const recognitionFailureRef = useRef(false)
  const recognitionCommandHandledRef = useRef(false)
  const recognitionEndResolverRef = useRef(null)
  const recognitionStoppedPromiseRef = useRef(Promise.resolve())
  const isVoiceSessionActiveRef = useRef(Boolean(session?.setup?.answerMode === 'voice'))
  const isCommandBusyRef = useRef(false)
  const sttAutoRestartCountRef = useRef(0)
  const speechSessionIdRef = useRef(0)
  const ttsWatchdogTimerRef = useRef(null)
  const postSpeechDelayTimerRef = useRef(null)
  const autoplayCheckTimerRef = useRef(null)
  const lastUtteranceRef = useRef(null)
  const resolvedVoiceRef = useRef({ key: '', selection: null })
  const autoReadKeyRef = useRef('')
  const cameraPreviewRef = useRef(null)
  const screenShareVideoRef = useRef(null)
  const interviewerVideoRef = useRef(null)
  const videoStageRef = useRef(null)
  const microphoneStreamRef = useRef(null)
  const cameraStreamRef = useRef(null)
  const screenShareStreamRef = useRef(null)
  const recognitionMicRestoreRef = useRef(null)
  const timerDeadlineRef = useRef(null)
  const mediaRequestGenerationRef = useRef(0)
  const SpeechRecognitionApi = typeof window !== 'undefined'
    ? (window.SpeechRecognition || window.webkitSpeechRecognition || null)
    : null
  const SpeechSynthesisApi = typeof window !== 'undefined' && window.speechSynthesis && typeof window.SpeechSynthesisUtterance === 'function'
    ? window.speechSynthesis
    : null

  function replaceDraftState(nextState) {
    draftStateRef.current = nextState
    setDraftState(nextState)
  }

  function updateDraftAnswer(sessionId, questionId, nextValue) {
    if (!sessionId || !questionId || isSubmitting || isInterviewExpired) return
    const current = draftStateRef.current
    if (current.sessionId !== sessionId) return
    replaceDraftState({
      sessionId,
      answers: {
        ...current.answers,
        [questionId]: nextValue,
      },
    })
    setSubmitError('')
    setAnswerSaveStatus('')
    setAnswerSaveError('')
  }

  function appendRecognizedAnswer(sessionId, questionId, transcript) {
    if (!sessionId || !questionId || !transcript || isInterviewExpired) return
    const current = draftStateRef.current
    if (current.sessionId !== sessionId) return

    const existing = current.answers[questionId] || ''
    replaceDraftState({
      sessionId,
      answers: {
        ...current.answers,
        [questionId]: existing.trim() ? `${existing.trim()} ${transcript}` : transcript,
      },
    })
    setSubmitError('')
    setAnswerSaveStatus('')
    setAnswerSaveError('')
  }

  function clearSpeechTimers() {
    if (ttsWatchdogTimerRef.current) {
      clearTimeout(ttsWatchdogTimerRef.current)
      ttsWatchdogTimerRef.current = null
    }
    if (postSpeechDelayTimerRef.current) {
      clearTimeout(postSpeechDelayTimerRef.current)
      postSpeechDelayTimerRef.current = null
    }
    if (autoplayCheckTimerRef.current) {
      clearTimeout(autoplayCheckTimerRef.current)
      autoplayCheckTimerRef.current = null
    }
  }

  function failInterviewerVideo(message, error) {
    console.error(message, error)
    interviewerVideoRef.current?.pause()
    setInterviewerVideoFailed(true)
  }

  const cancelAiSpeech = useCallback(() => {
    speechSessionIdRef.current += 1
    clearSpeechTimers()
    interviewerVideoRef.current?.pause()
    lastUtteranceRef.current = null
    isAiSpeakingRef.current = false
    setIsAiSpeaking(false)
    if (SpeechSynthesisApi) {
      try {
        SpeechSynthesisApi.cancel()
      } catch {
        // Ignore browser cancel errors on unload.
      }
    }
  }, [SpeechSynthesisApi])

  function resolveRecognitionStopped() {
    recognitionEndResolverRef.current?.()
    recognitionEndResolverRef.current = null
    recognitionStoppedPromiseRef.current = Promise.resolve()
  }

  const stopVoiceInput = useCallback((resumeMicrophone = true) => {
    if (!resumeMicrophone) recognitionMicRestoreRef.current = null
    const recognition = recognitionRef.current
    if (!recognition) {
      recognitionStopRequestedRef.current = false
      recognitionFailureRef.current = false
      setIsListening(false)
      speechInterimTextRef.current = ''
      setSpeechInterimText('')
      return Promise.resolve()
    }

    if (recognitionStopRequestedRef.current) return recognitionStoppedPromiseRef.current
    recognitionStopRequestedRef.current = true
    try {
      recognition.stop()
    } catch {
      recognitionStopRequestedRef.current = false
      recognitionFailureRef.current = true
      setMediaError(t('mockInterview.session.voiceRecognitionError'))
      try {
        recognition.abort()
      } catch (abortError) {
        console.error('Unable to abort speech recognition after stop failed.', abortError)
      }
      if (recognitionRef.current === recognition) recognitionRef.current = null
      setIsListening(false)
      resolveRecognitionStopped()
      void resumeMicrophoneAfterRecognition()
      return Promise.resolve()
    }
    return recognitionStoppedPromiseRef.current
  }, [t])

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
      let activeSession = result
      if (result.status !== 'completed') {
        const startResponse = await fetchWithAuth(
          `${API_BASE_URL}/mock-interviews/sessions/${encodeURIComponent(sessionId)}/start`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${auth.token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({}),
            signal,
          },
          API_BASE_URL,
          auth.token,
        )
        const startResult = await startResponse.json().catch(() => ({}))
        if (isInvalidSessionResponse(startResponse, startResult)) {
          onLogout?.()
          throw new Error(t('mockInterview.sessionEnded'))
        }
        if (!startResponse.ok) {
          throw new Error(startResult.message || t('mockInterview.session.loadErrorFallback'))
        }
        activeSession = startResult
      }
      saveMockInterviewSession(activeSession)
      expiryCompletionStartedRef.current = false
      timerDeadlineRef.current = null
      setSession(activeSession)
      isVoiceSessionActiveRef.current = activeSession.setup?.answerMode === 'voice' && Boolean(SpeechRecognitionApi)
      autoReadKeyRef.current = ''
      savedAnswersRef.current = {
        ...(activeSession.draftAnswers || {}),
        ...(activeSession.submittedAnswers || {}),
      }
      const localDrafts = readMockInterviewDraftAnswers(activeSession.sessionId)
      const mergedDrafts = {
        ...(activeSession.draftAnswers || {}),
        ...(activeSession.submittedAnswers || {}),
        ...localDrafts,
      }
      replaceDraftState({
        sessionId: activeSession.sessionId,
        answers: mergedDrafts,
      })
      setCurrentIndex(0)
      setSubmitError('')
      setCommandNotice('')
      setExplanationsByKey({})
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

  const saveAnswer = useCallback(async (sessionId, questionId, answer) => {
    clearTimeout(saveTimerRef.current)
    if (!sessionId || !questionId) return false

    setAnswerSaveStatus('saving')
    setAnswerSaveError('')
    const previousSave = saveQueueRef.current[questionId] || Promise.resolve()
    const pendingSave = previousSave.catch(() => false).then(async () => {
      let auth = null
      try {
        const savedAuth = sessionStorage.getItem('lms.auth')
        auth = savedAuth ? JSON.parse(savedAuth) : null
      } catch {
        auth = null
      }
      if (typeof auth?.token !== 'string' || !auth.token) {
        onLogout?.()
        throw new Error(t('mockInterview.sessionEnded'))
      }

      const response = await fetchWithAuth(
        `${API_BASE_URL}/mock-interviews/sessions/${encodeURIComponent(sessionId)}/answers`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${auth.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ questionId, answer }),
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
        throw new Error(result.message || t('mockInterview.session.answerSaveError'))
      }
      savedAnswersRef.current[questionId] = answer
      return true
    })
    saveQueueRef.current[questionId] = pendingSave

    try {
      await pendingSave
      setAnswerSaveStatus('saved')
      return true
    } catch (saveError) {
      setAnswerSaveStatus('error')
      setAnswerSaveError(
        saveError instanceof Error && saveError.message
          ? saveError.message
          : t('mockInterview.session.answerSaveError'),
      )
      return false
    }
  }, [onLogout, t])

  useEffect(() => {
    if (!querySessionId) return undefined

    cancelAiSpeech()
    stopVoiceInput()
    if (session?.sessionId !== querySessionId) setSession(null)
    isVoiceSessionActiveRef.current = false
    autoReadKeyRef.current = ''
    replaceDraftState({ sessionId: '', answers: {} })
    setCurrentIndex(0)
    setSubmitError('')
    setCommandNotice('')
    setExplanationsByKey({})

    const controller = new AbortController()
    loadSessionById(querySessionId, { signal: controller.signal })
    return () => controller.abort()
  }, [SpeechRecognitionApi, cancelAiSpeech, loadSessionById, querySessionId, stopVoiceInput])

  useEffect(() => {
    if (!draftState.sessionId) return
    saveMockInterviewDraftAnswers(draftState.sessionId, draftState.answers)
  }, [draftState])

  useEffect(() => {
    speechInterimTextRef.current = ''
    setSpeechInterimText('')
  }, [session?.sessionId, currentIndex])

  useEffect(() => {
    if (!SpeechSynthesisApi) {
      setTtsUnsupported(true)
      return undefined
    }
    setTtsUnsupported(false)
    const warmVoices = () => {
      try {
        const list = SpeechSynthesisApi.getVoices?.() || []
        if (list.length > 0) {
          resolvedVoiceRef.current = { key: '', selection: null }
          setVoicesVersion((v) => v + 1)
        }
      } catch {
        // Ignore unavailable voices query.
      }
    }
    warmVoices()
    SpeechSynthesisApi.addEventListener?.('voiceschanged', warmVoices)
    return () => SpeechSynthesisApi.removeEventListener?.('voiceschanged', warmVoices)
  }, [SpeechSynthesisApi])

  useEffect(() => () => {
    clearTimeout(saveTimerRef.current)
    mediaRequestGenerationRef.current += 1
    autoReadKeyRef.current = ''
    cancelAiSpeech()
    recognitionMicRestoreRef.current = null
    const recognition = recognitionRef.current
    const recognitionAlreadyStopping = recognitionStopRequestedRef.current
    recognitionRef.current = null
    recognitionStopRequestedRef.current = true
    resolveRecognitionStopped()
    if (recognition && !recognitionAlreadyStopping) {
      try {
        recognition.stop()
      } catch (stopError) {
        console.error('Unable to stop speech recognition during cleanup.', stopError)
      }
    }
    if (mediaRecorderRef.current?.state !== 'inactive') {
      try {
        mediaRecorderRef.current?.stop()
      } catch (stopError) {
        console.error('Unable to stop interview recording during cleanup.', stopError)
      }
    }
    stopMediaStream(microphoneStreamRef.current)
    stopMediaStream(cameraStreamRef.current)
    stopMediaStream(screenShareStreamRef.current)
    microphoneStreamRef.current = null
    cameraStreamRef.current = null
    screenShareStreamRef.current = null
  }, [])

  useEffect(() => {
    const video = cameraPreviewRef.current
    if (!video) return undefined
    if (!cameraStream) {
      video.srcObject = null
      return undefined
    }
    video.srcObject = cameraStream
    void video.play().catch(() => setMediaError(t('mockInterview.session.cameraPreviewError')))
    return () => {
      if (video.srcObject === cameraStream) video.srcObject = null
    }
  }, [cameraStream, t])

  useEffect(() => {
    const video = screenShareVideoRef.current
    if (!video) return undefined
    if (!screenShareStream) {
      video.srcObject = null
      return undefined
    }
    video.srcObject = screenShareStream
    void video.play().catch(() => setMediaError(t('mockInterview.session.screenSharePreviewError')))
    return () => {
      if (video.srcObject === screenShareStream) video.srcObject = null
    }
  }, [screenShareStream, t])

  useEffect(() => {
    const updateFullscreenState = () => {
      setIsFullscreen(document.fullscreenElement === videoStageRef.current)
    }
    document.addEventListener('fullscreenchange', updateFullscreenState)
    return () => document.removeEventListener('fullscreenchange', updateFullscreenState)
  }, [])

  async function selectQuestion(nextIndex) {
    if (isSubmitting) return
    cancelAiSpeech()
    await stopVoiceInput(false)
    const activeSessionId = session?.sessionId
    const questionId = questions[currentIndex]?.id
    const answer = questionId ? draftStateRef.current.answers[questionId] || '' : ''
    if (
      activeSessionId
      && questionId
      && answer !== (savedAnswersRef.current[questionId] ?? '')
      && !await saveAnswer(activeSessionId, questionId, answer)
    ) {
      return
    }
    setSubmitError('')
    setCommandNotice('')
    setAnswerSaveError('')
    setAnswerSaveStatus('')
    setCurrentIndex(nextIndex)
  }

  async function startLocalMicrophone(enabled = true, deviceId = selectedMicrophoneId) {
    const devices = navigator.mediaDevices
    if (!devices?.getUserMedia) {
      setMediaError(t('mockInterview.session.mediaApiUnavailable'))
      return false
    }

    const requestGeneration = mediaRequestGenerationRef.current
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: deviceId ? { deviceId: { exact: deviceId } } : true,
        video: false,
      })
      if (requestGeneration !== mediaRequestGenerationRef.current) {
        stopMediaStream(stream)
        return false
      }
      const track = stream.getAudioTracks()[0]
      if (!track) {
        stopMediaStream(stream)
        setMediaError(t('mockInterview.session.microphoneMissingError'))
        return false
      }
      track.enabled = enabled
      track.onended = () => {
        track.onended = null
        if (microphoneStreamRef.current !== stream) return
        microphoneStreamRef.current = null
        setIsMicEnabled(false)
        setMediaError(t('mockInterview.session.microphoneCaptureError'))
      }
      microphoneStreamRef.current = stream
      setIsMicEnabled(enabled)
      setMediaError('')
      void refreshMediaDevices()
      return true
    } catch (captureError) {
      setMediaError(t(`mockInterview.session.${getCaptureErrorKey(captureError, 'microphone')}`))
      return false
    }
  }

  async function startCamera(deviceId = selectedCameraId) {
    const devices = navigator.mediaDevices
    if (!devices?.getUserMedia) {
      setMediaError(t('mockInterview.session.mediaApiUnavailable'))
      return false
    }

    const requestGeneration = mediaRequestGenerationRef.current
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: deviceId ? { deviceId: { exact: deviceId } } : true,
      })
      if (requestGeneration !== mediaRequestGenerationRef.current) {
        stopMediaStream(stream)
        return false
      }
      const track = stream.getVideoTracks()[0]
      if (!track) {
        stopMediaStream(stream)
        setMediaError(t('mockInterview.session.cameraMissingError'))
        return false
      }
      track.onended = () => {
        track.onended = null
        if (cameraStreamRef.current !== stream) return
        cameraStreamRef.current = null
        setCameraStream(null)
        setIsCameraEnabled(false)
        setMediaError(t('mockInterview.session.cameraCaptureError'))
      }
      cameraStreamRef.current = stream
      setCameraStream(stream)
      setIsCameraEnabled(true)
      setMediaError('')
      void refreshMediaDevices()
      return true
    } catch (captureError) {
      setMediaError(t(`mockInterview.session.${getCaptureErrorKey(captureError, 'camera')}`))
      return false
    }
  }

  function stopLocalMicrophone() {
    const stream = microphoneStreamRef.current
    microphoneStreamRef.current = null
    stopMediaStream(stream)
    setIsMicEnabled(false)
  }

  function stopCamera() {
    const stream = cameraStreamRef.current
    cameraStreamRef.current = null
    stopMediaStream(stream)
    setCameraStream(null)
    setIsCameraEnabled(false)
  }

  async function startScreenSharing() {
    const devices = navigator.mediaDevices
    if (!devices?.getDisplayMedia) {
      setMediaError(t('mockInterview.session.screenShareUnavailable'))
      return false
    }

    const requestGeneration = mediaRequestGenerationRef.current
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
      if (requestGeneration !== mediaRequestGenerationRef.current) {
        stopMediaStream(stream)
        return false
      }
      const track = stream.getVideoTracks()[0]
      if (!track) {
        stopMediaStream(stream)
        setMediaError(t('mockInterview.session.screenShareUnavailable'))
        return false
      }
      track.onended = () => {
        track.onended = null
        if (screenShareStreamRef.current !== stream) return
        screenShareStreamRef.current = null
        setScreenShareStream(null)
        setIsScreenSharing(false)
      }
      screenShareStreamRef.current = stream
      setScreenShareStream(stream)
      setIsScreenSharing(true)
      setMediaError('')
      return true
    } catch (shareError) {
      if (shareError?.name !== 'AbortError') {
        setMediaError(t('mockInterview.session.screenSharePermissionError'))
      }
      return false
    }
  }

  function stopScreenSharing() {
    const stream = screenShareStreamRef.current
    screenShareStreamRef.current = null
    stopMediaStream(stream)
    setScreenShareStream(null)
    setIsScreenSharing(false)
  }

  function pauseMicrophoneForRecognition() {
    const localStream = microphoneStreamRef.current
    if (localStream) {
      const enabled = localStream.getAudioTracks().some((track) => track.enabled)
      microphoneStreamRef.current = null
      stopMediaStream(localStream)
      setIsMicEnabled(false)
      return { type: 'browser', enabled, deviceId: selectedMicrophoneId }
    }

    return null
  }

  async function resumeMicrophoneAfterRecognition() {
    const restore = recognitionMicRestoreRef.current
    recognitionMicRestoreRef.current = null
    if (!restore) return
    setIsMicBusy(true)
    try {
      await startLocalMicrophone(restore.enabled, restore.deviceId)
    } catch (captureError) {
      setMediaError(t(`mockInterview.session.${getCaptureErrorKey(captureError, 'microphone')}`))
    } finally {
      setIsMicBusy(false)
    }
  }

  function stopAllUserMedia() {
    mediaRequestGenerationRef.current += 1
    isVoiceSessionActiveRef.current = false
    cancelAiSpeech()
    const recognitionStopped = stopVoiceInput(false)
    stopLocalMicrophone()
    stopCamera()
    stopScreenSharing()
    return recognitionStopped
  }

  async function startMediaRecorder(sessionId) {
    if (mediaRecorderRef.current?.state === 'recording') return true
    if (sessionExpiredRef.current) return false
    if (typeof MediaRecorder === 'undefined' || typeof MediaStream === 'undefined') {
      setRecordingError(t('mockInterview.session.recordingUnsupported'))
      return false
    }

    const videoTrack = cameraStreamRef.current?.getVideoTracks()[0]
    const audioTrack = microphoneStreamRef.current?.getAudioTracks()[0]
    if (!videoTrack || !audioTrack || videoTrack.readyState !== 'live' || audioTrack.readyState !== 'live') {
      setRecordingError(t('mockInterview.session.recordingDevicesRequired'))
      return false
    }

    const tracks = [videoTrack, audioTrack].map((track) => track.clone())
    const recordingStream = new MediaStream(tracks)
    const mimeType = getSupportedRecordingMimeType(MediaRecorder)
    const options = mimeType ? { mimeType } : undefined
    let recorder
    try {
      recorder = options ? new MediaRecorder(recordingStream, options) : new MediaRecorder(recordingStream)
      const actualMimeType = recorder.mimeType || mimeType
      getRecordingFileExtension(actualMimeType)
      const segmentIndex = await getNextRecordingSegmentIndex(sessionId)
      if (sessionExpiredRef.current) {
        stopMediaStream(recordingStream)
        return false
      }
      const segmentType = actualMimeType
      await beginRecordingSegment(sessionId, segmentIndex, segmentType)
      if (sessionExpiredRef.current) {
        stopMediaStream(recordingStream)
        await clearRecordingSegment(sessionId, segmentIndex)
        return false
      }
      recordingChunkIndexRef.current = 0
      recordingPersistenceFailedRef.current = false
      recordingWriteQueueRef.current = Promise.resolve()
      recordingStreamRef.current = recordingStream
      mediaRecorderRef.current = recorder
      recordingStoppedPromiseRef.current = new Promise((resolve, reject) => {
        recorder.onstop = () => {
          try {
            const stoppedAt = performance.now()
            const durationMs = getRecordingDurationMs(recordingStartedAtRef.current, stoppedAt)
            console.info('[MockInterview recording] stopped', {
              startedAtMs: recordingStartedAtRef.current,
              stoppedAtMs: stoppedAt,
              timestamp: new Date().toISOString(),
              durationMs,
              durationUnit: 'milliseconds',
            })
            void recordingWriteQueueRef.current
              .then(() => saveRecordingDuration(sessionId, segmentIndex, durationMs))
              .then(resolve, reject)
          } catch (durationError) {
            reject(durationError)
          } finally {
            stopMediaStream(recordingStreamRef.current)
            recordingStreamRef.current = null
            mediaRecorderRef.current = null
            setIsRecording(false)
          }
        }
      })
      recorder.onstart = () => {
        recordingStartedAtRef.current = performance.now()
        console.info('[MockInterview recording] started', {
          startedAtMs: recordingStartedAtRef.current,
          timestamp: new Date().toISOString(),
          mimeType: recorder.mimeType,
        })
      }
      recorder.ondataavailable = (event) => {
        if (!event.data?.size) return
        const chunkIndex = recordingChunkIndexRef.current
        recordingChunkIndexRef.current += 1
        recordingWriteQueueRef.current = recordingWriteQueueRef.current.then(
          () => saveRecordingChunk(sessionId, segmentIndex, chunkIndex, event.data),
        ).catch((persistError) => {
          recordingPersistenceFailedRef.current = true
          setRecordingError(
            persistError instanceof Error && persistError.message
              ? persistError.message
              : t('mockInterview.session.recordingSaveError'),
          )
        })
      }
      recorder.onerror = () => {
        setRecordingError(t('mockInterview.session.recordingError'))
      }
      recordingStartedAtRef.current = performance.now()
      recorder.start(5000)
      setRecordingError('')
      setIsRecording(true)
      return true
    } catch (startError) {
      stopMediaStream(recordingStream)
      if (mediaRecorderRef.current === recorder) mediaRecorderRef.current = null
      setRecordingError(
        startError instanceof Error && startError.message
          ? startError.message
          : t('mockInterview.session.recordingError'),
      )
      return false
    }
  }

  async function startInterviewCapture(sessionId) {
    if (!sessionId || mediaRecorderRef.current?.state === 'recording' || captureStartingRef.current) return
    captureStartingRef.current = true
    setRecordingError('')
    try {
      if (!cameraStreamRef.current && !await startCamera()) {
        setRecordingError(t('mockInterview.session.recordingDevicesRequired'))
        return
      }
      if (!microphoneStreamRef.current && !await startLocalMicrophone(true)) {
        setRecordingError(t('mockInterview.session.recordingDevicesRequired'))
        return
      }
      if (sessionExpiredRef.current) {
        stopAllUserMedia()
        return
      }
      await startMediaRecorder(sessionId)
    } finally {
      captureStartingRef.current = false
    }
  }

  async function stopRecording() {
    const recorder = mediaRecorderRef.current
    if (!recorder) {
      await recordingStoppedPromiseRef.current
      await recordingWriteQueueRef.current
      if (recordingPersistenceFailedRef.current) {
        throw new Error(t('mockInterview.session.recordingSaveError'))
      }
      return
    }
    if (recorder.state !== 'inactive') recorder.stop()
    await recordingStoppedPromiseRef.current
    if (recordingPersistenceFailedRef.current) {
      throw new Error(t('mockInterview.session.recordingSaveError'))
    }
  }

  async function getSessionAuth() {
    let auth = null
    try {
      const savedAuth = sessionStorage.getItem('lms.auth')
      auth = savedAuth ? JSON.parse(savedAuth) : null
    } catch {
      auth = null
    }
    if (typeof auth?.token !== 'string' || !auth.token) {
      onLogout?.()
      throw new Error(t('mockInterview.sessionEnded'))
    }
    return auth
  }

  async function uploadRecordingSegment(sessionId, segment, auth) {
    const mimeType = getRecordingContentType(segment.mimeType)
    const extension = getRecordingFileExtension(segment.mimeType)
    console.info('[MockInterview recording] finalized blob', {
      segmentIndex: segment.segmentIndex,
      sizeBytes: segment.blob.size,
      mimeType: segment.blob.type,
      measuredDurationMs: segment.durationMs ?? null,
      durationUnit: 'milliseconds',
    })
    if (
      !Number.isSafeInteger(segment.blob.size)
      || segment.blob.size <= 0
      || segment.blob.size > 2 * 1024 * 1024 * 1024
      || getRecordingContentType(segment.blob.type) !== mimeType
      || (segment.durationMs !== undefined
        && (!Number.isSafeInteger(segment.durationMs) || segment.durationMs <= 0))
    ) {
      throw new Error(t('mockInterview.session.recordingSaveError'))
    }

    const signatureResponse = await fetchWithAuth(
      `${API_BASE_URL}/mock-interviews/sessions/${encodeURIComponent(sessionId)}/recording/signature`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${auth.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ segmentIndex: segment.segmentIndex }),
      },
      API_BASE_URL,
      auth.token,
    )
    const upload = await signatureResponse.json().catch(() => ({}))
    if (isInvalidSessionResponse(signatureResponse, upload)) {
      onLogout?.()
      throw new Error(t('mockInterview.sessionEnded'))
    }
    if (signatureResponse.ok && upload.alreadyUploaded) {
      await clearRecordingSegment(sessionId, segment.segmentIndex)
      return
    }
    if (!signatureResponse.ok) {
      throw new Error(upload.message || t('mockInterview.session.recordingUploadError'))
    }
    const uploadId = segment.uploadId || (globalThis.crypto?.randomUUID?.()
      || `${Date.now()}-${Math.random().toString(16).slice(2)}`)
    let uploadOffset = segment.uploadOffset || 0
    await saveRecordingUploadState(sessionId, segment.segmentIndex, uploadId, uploadOffset)
    const chunkSize = 6 * 1024 * 1024
    const uploadUrl = `https://api.cloudinary.com/v1_1/${encodeURIComponent(upload.cloudName)}/video/upload`
    let uploadedDurationSeconds = null
    for (let start = uploadOffset; start < segment.blob.size; start += chunkSize) {
      const end = Math.min(start + chunkSize, segment.blob.size)
      const formData = new FormData()
      formData.append(
        'file',
        segment.blob.slice(start, end, mimeType),
        `interview-${segment.segmentIndex}.${extension}`,
      )
      formData.append('api_key', upload.apiKey)
      formData.append('timestamp', String(upload.timestamp))
      formData.append('public_id', upload.publicId)
      formData.append('type', upload.type)
      formData.append('overwrite', upload.overwrite)
      formData.append('signature', upload.signature)

      let uploadResult = null
      let lastError = null
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          const response = await fetch(uploadUrl, {
            method: 'POST',
            headers: {
              'Content-Range': `bytes ${start}-${end - 1}/${segment.blob.size}`,
              'X-Unique-Upload-Id': uploadId,
            },
            body: formData,
          })
          uploadResult = await response.json().catch(() => ({}))
          if (!response.ok || uploadResult.error) {
            throw new Error(uploadResult.error?.message || t('mockInterview.session.recordingUploadError'))
          }
          if (end === segment.blob.size && Number.isFinite(Number(uploadResult?.duration))) {
            uploadedDurationSeconds = Number(uploadResult.duration)
          }
          lastError = null
          break
        } catch (uploadError) {
          lastError = uploadError
          if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 800 * (attempt + 1)))
        }
      }
      if (lastError) throw lastError
      if (end === segment.blob.size && uploadResult?.public_id && uploadResult.public_id !== upload.publicId) {
        throw new Error(t('mockInterview.session.recordingUploadError'))
      }
      uploadOffset = end
      await saveRecordingUploadState(sessionId, segment.segmentIndex, uploadId, uploadOffset)
    }

    const completionPayload = {
      publicId: upload.publicId,
      segmentIndex: segment.segmentIndex,
      mimeType: segment.mimeType,
      bytes: segment.blob.size,
      ...(segment.durationMs === undefined ? {} : { durationMs: segment.durationMs }),
      ...(uploadedDurationSeconds === null ? {} : { uploadedDurationSeconds }),
    }
    console.info('[MockInterview recording] completion metadata sent', {
      segmentIndex: segment.segmentIndex,
      durationMs: completionPayload.durationMs ?? null,
      durationUnit: 'milliseconds',
      uploadedDurationSeconds: completionPayload.uploadedDurationSeconds ?? null,
      bytes: completionPayload.bytes,
      mimeType: completionPayload.mimeType,
    })
    const completeResponse = await fetchWithAuth(
      `${API_BASE_URL}/mock-interviews/sessions/${encodeURIComponent(sessionId)}/recording/complete`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${auth.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(completionPayload),
      },
      API_BASE_URL,
      auth.token,
    )
    const completeResult = await completeResponse.json().catch(() => ({}))
    if (isInvalidSessionResponse(completeResponse, completeResult)) {
      onLogout?.()
      throw new Error(t('mockInterview.sessionEnded'))
    }
    if (!completeResponse.ok) {
      if (completeResult.retryUpload) {
        const retryUploadId = globalThis.crypto?.randomUUID?.()
          || `${Date.now()}-${Math.random().toString(16).slice(2)}`
        await saveRecordingUploadState(sessionId, segment.segmentIndex, retryUploadId, 0)
      }
      throw new Error(completeResult.message || t('mockInterview.session.recordingUploadError'))
    }
    await clearRecordingSegment(sessionId, segment.segmentIndex)
  }

  async function uploadPendingRecordings(sessionId) {
    const auth = await getSessionAuth()
    const segments = await getRecordingSegments(sessionId)
    const completedSegments = new Set(session?.recordedSegmentIndexes || [])
    for (const segment of segments) {
      if (
        !segment.blob.size
        || !segment.mimeType
        || (segment.durationMs !== undefined
          && (!Number.isSafeInteger(segment.durationMs) || segment.durationMs <= 0))
      ) {
        throw new Error(t('mockInterview.session.recordingSaveError'))
      }
      if (completedSegments.has(segment.segmentIndex)) {
        await clearRecordingSegment(sessionId, segment.segmentIndex)
        continue
      }
      await uploadRecordingSegment(sessionId, segment, auth)
      completedSegments.add(segment.segmentIndex)
    }
    if (completedSegments.size === 0) {
      throw new Error(t('mockInterview.session.recordingMissing'))
    }
    return [...completedSegments]
  }

  const questions = session?.questions || []
  const currentQuestion = questions[currentIndex] || null
  const setup = session?.setup || {}
  const preferredVoiceGender = setup.interviewerGender === 'male' || setup.interviewerGender === 'female'
    ? setup.interviewerGender
    : 'female'
  const showInterviewerVisual = !interviewerVideoFailed
    && !restImageFailed
  const draftAnswers = draftState.sessionId === session?.sessionId ? draftState.answers : {}
  const currentAnswerText = currentQuestion && typeof draftAnswers[currentQuestion.id] === 'string'
    ? draftAnswers[currentQuestion.id]
    : ''
  const isAlreadyCompleted = session?.status === 'completed' && Boolean(session?.hasEvaluation)
  const isInterviewExpired = Boolean(
    session?.expiresAt
    && (
      session.isExpired
      || session.status === 'expired'
      || (timerDeadlineRef.current !== null && remainingSeconds <= 0)
    ),
  )
  sessionExpiredRef.current = isInterviewExpired
  const remainingTimeLabel = `${Math.floor(remainingSeconds / 60)}:${String(remainingSeconds % 60).padStart(2, '0')}`
  const speechDisplayText = [currentAnswerText.trim(), speechInterimText.trim()]
    .filter(Boolean)
    .join(' ')

  useEffect(() => {
    const video = interviewerVideoRef.current
    if (!video || !showInterviewerVisual) return
    if (!isAiSpeaking) {
      video.pause()
      return undefined
    }

    let playback
    try {
      video.currentTime = 0
      playback = video.play()
    } catch (playError) {
      failInterviewerVideo('AI interviewer video playback failed.', playError)
      return undefined
    }
    if (playback && typeof playback.catch === 'function') {
      void playback.catch((playError) => {
        if (playError?.name === 'AbortError') return
        failInterviewerVideo('AI interviewer video playback failed.', playError)
      })
    }
  }, [isAiSpeaking, showInterviewerVisual])

  useEffect(() => {
    if (!session?.expiresAt) {
      timerDeadlineRef.current = null
      setRemainingSeconds(0)
      return undefined
    }
    const expiresAt = Date.parse(session.expiresAt)
    const serverNow = Date.parse(session.serverNow || '')
    const durationFromServer = Number.isFinite(serverNow)
      ? expiresAt - serverNow
      : expiresAt - Date.now()
    timerDeadlineRef.current = performance.now() + Math.max(0, durationFromServer)
    const updateRemaining = () => {
      const remaining = Math.max(
        0,
        Math.ceil((timerDeadlineRef.current - performance.now()) / 1000),
      )
      setRemainingSeconds(remaining)
      if (remaining === 0) {
        setSession((current) => current && current.status !== 'completed'
          ? { ...current, isExpired: true, status: current.status === 'evaluation_failed' ? current.status : 'expired' }
          : current)
      }
    }
    updateRemaining()
    const interval = setInterval(updateRemaining, 1000)
    document.addEventListener('visibilitychange', updateRemaining)
    return () => {
      clearInterval(interval)
      document.removeEventListener('visibilitychange', updateRemaining)
    }
  }, [session?.expiresAt, session?.serverNow])

  useEffect(() => {
    if (isLoading || !session?.sessionId || session.status === 'completed' || session.isExpired) return undefined
    let active = true
    void startInterviewCapture(session.sessionId).catch((captureError) => {
      if (active) {
        setRecordingError(
          captureError instanceof Error && captureError.message
            ? captureError.message
            : t('mockInterview.session.recordingError'),
        )
      }
    })
    return () => {
      active = false
    }
  }, [isLoading, session?.sessionId, session?.status, session?.isExpired, t])

  useEffect(() => {
    if (isLoading || !isInterviewExpired || isAlreadyCompleted || expiryCompletionStartedRef.current) return
    expiryCompletionStartedRef.current = true
    void completeInterviewRef.current?.(true)
  }, [isAlreadyCompleted, isInterviewExpired, isLoading])

  useEffect(() => {
    if (!session?.sessionId || !currentQuestion || isAlreadyCompleted || isInterviewExpired) return undefined
    if (currentAnswerText === (savedAnswersRef.current[currentQuestion.id] ?? '')) return undefined
    const timer = setTimeout(() => {
      void saveAnswer(session.sessionId, currentQuestion.id, currentAnswerText)
    }, 250)
    saveTimerRef.current = timer
    return () => clearTimeout(timer)
  }, [currentAnswerText, currentQuestion, isAlreadyCompleted, isInterviewExpired, saveAnswer, session?.sessionId])

  const latestContextRef = useRef({
    session,
    questions,
    currentIndex,
    currentQuestion,
    language,
    preferredVoiceGender,
    isAlreadyCompleted,
    isInterviewExpired,
    isSubmitting,
  })
  latestContextRef.current = {
    session,
    questions,
    currentIndex,
    currentQuestion,
    language,
    preferredVoiceGender,
    isAlreadyCompleted,
    isInterviewExpired,
    isSubmitting,
  }

  const resolveConsistentVoice = useCallback((synth, activeLanguage, targetGender) => {
    const cacheKey = `${activeLanguage}:${targetGender}:${voicesVersion}`
    if (resolvedVoiceRef.current.key === cacheKey && resolvedVoiceRef.current.selection) {
      return resolvedVoiceRef.current.selection
    }
    const availableVoices = synth?.getVoices?.() || []
    const selection = selectSpeechSynthesisVoice(availableVoices, activeLanguage, targetGender)
    if (availableVoices.length > 0) {
      resolvedVoiceRef.current = { key: cacheKey, selection }
      if (selection.fallbackReason === 'gender_unavailable') {
        const genderLabel = targetGender === 'female'
          ? t('mockInterview.session.femaleVoiceLabel')
          : t('mockInterview.session.maleVoiceLabel')
        const langLabel = activeLanguage === 'fr'
          ? t('common.frenchLanguage')
          : t('common.englishLanguage')
        setVoiceWarning(
          t('mockInterview.session.voiceGenderUnavailableNotice', {
            gender: genderLabel,
            language: langLabel,
          }),
        )
      } else if (selection.fallbackReason === 'language_unavailable') {
        const langLabel = activeLanguage === 'fr'
          ? t('common.frenchLanguage')
          : t('common.englishLanguage')
        setVoiceWarning(
          t('mockInterview.session.voiceLanguageUnavailableNotice', { language: langLabel }),
        )
      } else {
        setVoiceWarning('')
      }
    }
    return selection
  }, [t, voicesVersion])

  const speakText = useCallback(async (text, { onComplete, updateCaption = true, afterPauseMs = 300 } = {}) => {
    const trimmed = typeof text === 'string' ? text.trim() : ''
    if (!trimmed) {
      onComplete?.()
      return
    }
    if (updateCaption) {
      setCaptionSpeaker('interviewer')
      setCaptionText(trimmed)
    }

    const synth = SpeechSynthesisApi
    if (!isAiVoiceEnabledRef.current || !synth) {
      onComplete?.()
      return
    }

    const mySpeechGen = ++speechSessionIdRef.current
    clearSpeechTimers()
    isAiSpeakingRef.current = true
    setIsAiSpeaking(false)

    try {
      if (synth.paused) synth.resume?.()
      synth.cancel()
    } catch {
      // Ignore cancel errors prior to speaking.
    }

    if (recognitionRef.current) {
      await stopVoiceInput(false)
      if (mySpeechGen !== speechSessionIdRef.current || !isAiVoiceEnabledRef.current) {
        isAiSpeakingRef.current = false
        setIsAiSpeaking(false)
        return
      }
    }

    const activeLanguage = latestContextRef.current.language
    const targetGender = latestContextRef.current.preferredVoiceGender
    const utterance = new window.SpeechSynthesisUtterance(trimmed)
    utterance.lang = activeLanguage === 'fr' ? 'fr-FR' : 'en-US'
    utterance.rate = 0.98
    utterance.pitch = 1
    const voiceSelection = resolveConsistentVoice(synth, activeLanguage, targetGender)
    if (voiceSelection?.voice) {
      utterance.voice = voiceSelection.voice
    }
    lastUtteranceRef.current = utterance

    let settled = false
    let hasStarted = false
    const finishSpeech = (errorCode = null) => {
      if (settled || mySpeechGen !== speechSessionIdRef.current) return
      settled = true
      clearSpeechTimers()
      lastUtteranceRef.current = null
      isAiSpeakingRef.current = false
      setIsAiSpeaking(false)

      if (errorCode === 'not-allowed') {
        setTtsAutoplayBlocked(true)
      } else if (!errorCode) {
        setTtsAutoplayBlocked(false)
      }

      postSpeechDelayTimerRef.current = setTimeout(() => {
        postSpeechDelayTimerRef.current = null
        if (mySpeechGen === speechSessionIdRef.current && onComplete) {
          onComplete()
        }
      }, afterPauseMs)
    }

    utterance.onstart = () => {
      hasStarted = true
      if (mySpeechGen === speechSessionIdRef.current) {
        isAiSpeakingRef.current = true
        setIsAiSpeaking(true)
        setTtsAutoplayBlocked(false)
      }
    }
    utterance.onend = () => finishSpeech(null)
    utterance.onerror = (event) => {
      const code = event?.error || 'tts-error'
      if (code === 'interrupted' || code === 'canceled') {
        settled = true
        clearSpeechTimers()
        lastUtteranceRef.current = null
        isAiSpeakingRef.current = false
        setIsAiSpeaking(false)
        return
      }
      finishSpeech(code)
    }

    const wordCount = trimmed.split(/\s+/).filter(Boolean).length
    ttsWatchdogTimerRef.current = setTimeout(() => {
      try {
        synth.cancel()
      } catch {
        // Ignore watchdog cancel failure.
      }
      finishSpeech(null)
    }, Math.max(5000, Math.min(28000, wordCount * 750)))

    autoplayCheckTimerRef.current = setTimeout(() => {
      if (settled || hasStarted || mySpeechGen !== speechSessionIdRef.current) return
      if (!synth.speaking && !synth.pending) {
        finishSpeech('not-allowed')
      }
    }, 1100)

    try {
      synth.speak(utterance)
    } catch {
      finishSpeech('not-allowed')
    }
  }, [SpeechSynthesisApi, resolveConsistentVoice, stopVoiceInput])

  const startVoiceInputRef = useRef(null)
  const completeInterviewRef = useRef(null)

  const resumeListeningIfActive = useCallback((targetSessionId, targetQuestionId) => {
    const ctx = latestContextRef.current
    if (
      !SpeechRecognitionApi
      || !isVoiceSessionActiveRef.current
      || isAiSpeakingRef.current
      || ctx.isSubmitting
      || ctx.isAlreadyCompleted
      || ctx.isInterviewExpired
      || !targetSessionId
      || !targetQuestionId
    ) {
      return
    }
    startVoiceInputRef.current?.(targetSessionId, targetQuestionId)
  }, [SpeechRecognitionApi])

  const handleRepeatQuestion = useCallback(async () => {
    const ctx = latestContextRef.current
    if (!ctx.session?.sessionId || !ctx.currentQuestion || ctx.isSubmitting || ctx.isAlreadyCompleted || ctx.isInterviewExpired) return
    setCommandNotice(t('mockInterview.session.commandDetectedPrefix', {
      command: t('mockInterview.session.commands.repeat'),
    }))
    const prefix = t('mockInterview.session.questionOf', {
      current: ctx.currentIndex + 1,
      total: ctx.questions.length,
    })
    const promptText = `${t('mockInterview.session.spokenRepeating')} ${buildSpokenQuestionPrompt(ctx.currentQuestion, ctx.currentIndex, ctx.questions.length, prefix)}`
    await speakText(promptText, {
      onComplete: () => resumeListeningIfActive(ctx.session.sessionId, ctx.currentQuestion.id),
    })
  }, [resumeListeningIfActive, speakText, t])

  const handleSkipQuestion = useCallback(async () => {
    const ctx = latestContextRef.current
    if (!ctx.session?.sessionId || !ctx.currentQuestion || ctx.isSubmitting || ctx.isAlreadyCompleted || ctx.isInterviewExpired) return
    cancelAiSpeech()
    await stopVoiceInput(false)
    setCommandNotice(t('mockInterview.session.commandDetectedPrefix', {
      command: t('mockInterview.session.commands.skip'),
    }))

    if (ctx.currentIndex + 1 < ctx.questions.length) {
      await speakText(t('mockInterview.session.spokenSkippingNext'), {
        afterPauseMs: 120,
        onComplete: () => {
          setCurrentIndex((prev) => Math.min(ctx.questions.length - 1, prev + 1))
        },
      })
      return
    }

    const latestDrafts = draftStateRef.current.sessionId === ctx.session.sessionId
      ? draftStateRef.current.answers
      : {}
    if (!ctx.questions.some((item) => Boolean(latestDrafts[item.id]?.trim()))) {
      setSubmitError(t('mockInterview.session.emptyAnswersError'))
      await speakText(t('mockInterview.session.emptyAnswersError'), {
        onComplete: () => resumeListeningIfActive(ctx.session.sessionId, ctx.currentQuestion.id),
      })
      return
    }

    await speakText(t('mockInterview.session.spokenCompletingInterview'), {
      afterPauseMs: 120,
      onComplete: () => {
        void completeInterviewRef.current?.()
      },
    })
  }, [cancelAiSpeech, resumeListeningIfActive, speakText, stopVoiceInput, t])

  const handleDoneWithQuestion = useCallback(async () => {
    const ctx = latestContextRef.current
    if (!ctx.session?.sessionId || !ctx.currentQuestion || ctx.isSubmitting || ctx.isAlreadyCompleted || ctx.isInterviewExpired) return
    cancelAiSpeech()
    await stopVoiceInput(false)
    setCommandNotice(t('mockInterview.session.commandDetectedPrefix', {
      command: t('mockInterview.session.commands.done'),
    }))

    if (ctx.currentIndex + 1 < ctx.questions.length) {
      await speakText(t('mockInterview.session.spokenMovingNext'), {
        afterPauseMs: 120,
        onComplete: () => {
          setCurrentIndex((prev) => Math.min(ctx.questions.length - 1, prev + 1))
        },
      })
      return
    }

    await speakText(t('mockInterview.session.spokenCompletingInterview'), {
      afterPauseMs: 120,
      onComplete: () => {
        void completeInterviewRef.current?.()
      },
    })
  }, [cancelAiSpeech, speakText, stopVoiceInput, t])

  const handleExplainQuestion = useCallback(async () => {
    const ctx = latestContextRef.current
    if (
      !ctx.session?.sessionId
      || !ctx.currentQuestion
      || ctx.isSubmitting
      || ctx.isAlreadyCompleted
      || ctx.isInterviewExpired
      || isExplainingRef.current
    ) {
      return
    }
    const targetSessionId = ctx.session.sessionId
    const targetQuestion = ctx.currentQuestion
    const targetLanguage = ctx.language
    const cacheKey = `${targetQuestion.id}:${targetLanguage}`

    cancelAiSpeech()
    await stopVoiceInput(false)
    setCommandNotice(t('mockInterview.session.commandDetectedPrefix', {
      command: t('mockInterview.session.commands.explain'),
    }))
    setMediaError('')

    const existing = explanationsByKey[cacheKey]
    if (existing) {
      await speakText(existing, {
        onComplete: () => resumeListeningIfActive(targetSessionId, targetQuestion.id),
      })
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
      setMediaError(t('mockInterview.sessionEnded'))
      return
    }

    isExplainingRef.current = true
    setIsExplaining(true)
    try {
      const response = await fetchWithAuth(
        `${API_BASE_URL}/mock-interviews/sessions/${encodeURIComponent(targetSessionId)}/questions/${encodeURIComponent(targetQuestion.id)}/explain`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${auth.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ language: targetLanguage }),
        },
        API_BASE_URL,
        auth.token,
      )
      const result = await response.json().catch(() => ({}))
      if (isInvalidSessionResponse(response, result)) {
        onLogout?.()
        throw new Error(t('mockInterview.sessionEnded'))
      }
      if (!response.ok || typeof result?.explanation !== 'string' || !result.explanation.trim()) {
        throw new Error(result?.message || t('mockInterview.session.explanationErrorFallback'))
      }
      const explanationText = result.explanation.trim()
      setExplanationsByKey((prev) => ({ ...prev, [cacheKey]: explanationText }))
      await speakText(explanationText, {
        onComplete: () => resumeListeningIfActive(targetSessionId, targetQuestion.id),
      })
    } catch (explainErr) {
      const msg = explainErr instanceof Error && explainErr.message
        ? explainErr.message
        : t('mockInterview.session.explanationErrorFallback')
      setMediaError(msg)
      resumeListeningIfActive(targetSessionId, targetQuestion.id)
    } finally {
      isExplainingRef.current = false
      setIsExplaining(false)
    }
  }, [cancelAiSpeech, explanationsByKey, onLogout, resumeListeningIfActive, speakText, stopVoiceInput, t])

  const handleVoiceCommand = useCallback(async (command) => {
    if (!command || isCommandBusyRef.current) return
    isCommandBusyRef.current = true
    try {
      if (command === 'repeat') {
        await handleRepeatQuestion()
      } else if (command === 'skip') {
        await handleSkipQuestion()
      } else if (command === 'done') {
        await handleDoneWithQuestion()
      } else if (command === 'explain') {
        await handleExplainQuestion()
      }
    } finally {
      isCommandBusyRef.current = false
    }
  }, [handleDoneWithQuestion, handleExplainQuestion, handleRepeatQuestion, handleSkipQuestion])

  const startVoiceInput = useCallback((sessionId, questionId) => {
    if (
      recognitionRef.current
      || isAiSpeakingRef.current
      || completionInProgressRef.current
    ) {
      return
    }
    if (!SpeechRecognitionApi) {
      setMediaError(t('mockInterview.session.voiceUnsupported'))
      return
    }
    if (!sessionId || !questionId) return

    let recognition
    try {
      recognition = new SpeechRecognitionApi()
    } catch {
      setMediaError(t('mockInterview.session.voiceRecognitionError'))
      return
    }
    recognitionMicRestoreRef.current = pauseMicrophoneForRecognition()
    recognition.lang = latestContextRef.current.language === 'fr' ? 'fr-FR' : 'en-US'
    recognition.continuous = true
    recognition.interimResults = true
    recognitionStopRequestedRef.current = false
    recognitionFailureRef.current = false
    recognitionCommandHandledRef.current = false
    recognitionRef.current = recognition
    recognitionStoppedPromiseRef.current = new Promise((resolve) => {
      recognitionEndResolverRef.current = resolve
    })
    speechInterimTextRef.current = ''
    setSpeechInterimText('')
    setMediaError('')
    recognition.onstart = () => {
      if (recognitionRef.current !== recognition) return
      sttAutoRestartCountRef.current = 0
      setIsListening(true)
    }
    recognition.onresult = (event) => {
      if (recognitionRef.current !== recognition || isAiSpeakingRef.current || isCommandBusyRef.current) return
      let finalTranscript = ''
      let interimTranscript = ''
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        if (event.results[i].isFinal) {
          finalTranscript += ` ${event.results[i][0].transcript}`
        } else {
          interimTranscript += ` ${event.results[i][0].transcript}`
        }
      }
      const cleanedFinal = finalTranscript.trim()
      if (cleanedFinal) {
        const { command, answerText } = detectVoiceCommand(cleanedFinal)
        if (answerText) {
          setCaptionSpeaker('you')
          setCaptionText(answerText)
          appendRecognizedAnswer(sessionId, questionId, answerText)
        }
        if (command) {
          recognitionCommandHandledRef.current = true
          speechInterimTextRef.current = ''
          setSpeechInterimText('')
          void handleVoiceCommand(command)
          return
        }
      }
      speechInterimTextRef.current = interimTranscript.trim()
      setSpeechInterimText(speechInterimTextRef.current)
    }
    recognition.onerror = (event) => {
      if (recognitionRef.current !== recognition) return
      if (event.error === 'aborted' && recognitionStopRequestedRef.current) return
      recognitionFailureRef.current = true
      setIsListening(false)
      if (['not-allowed', 'service-not-allowed', 'audio-capture'].includes(event.error)) {
        isVoiceSessionActiveRef.current = false
      }
      const messageKey = ['not-allowed', 'service-not-allowed'].includes(event.error)
        ? 'voicePermissionError'
        : event.error === 'audio-capture'
          ? 'microphoneMissingError'
          : 'voiceRecognitionError'
      setMediaError(t(`mockInterview.session.${messageKey}`))
    }
    recognition.onend = () => {
      if (recognitionRef.current !== recognition) return
      const stoppedByUser = recognitionStopRequestedRef.current
      const failed = recognitionFailureRef.current
      const commandAlreadyHandled = recognitionCommandHandledRef.current
      recognitionRef.current = null
      recognitionStopRequestedRef.current = false
      recognitionFailureRef.current = false
      recognitionCommandHandledRef.current = false
      setIsListening(false)
      const remainingInterim = speechInterimTextRef.current.trim()
      let detectedInterimCommand = null
      if (remainingInterim && !commandAlreadyHandled) {
        const { command, answerText } = detectVoiceCommand(remainingInterim)
        if (answerText) {
          appendRecognizedAnswer(sessionId, questionId, answerText)
        }
        if (command && !stoppedByUser) {
          detectedInterimCommand = command
        }
      }
      speechInterimTextRef.current = ''
      setSpeechInterimText('')
      resolveRecognitionStopped()
      if (detectedInterimCommand) {
        void handleVoiceCommand(detectedInterimCommand)
        return
      }
      if (
        !stoppedByUser
        && !failed
        && isVoiceSessionActiveRef.current
        && !isAiSpeakingRef.current
        && !isCommandBusyRef.current
        && !latestContextRef.current.isSubmitting
        && !latestContextRef.current.isAlreadyCompleted
        && !latestContextRef.current.isInterviewExpired
      ) {
        if (sttAutoRestartCountRef.current < 3) {
          sttAutoRestartCountRef.current += 1
          setTimeout(() => {
            const ctx = latestContextRef.current
            if (
              isVoiceSessionActiveRef.current
              && !isAiSpeakingRef.current
              && ctx.session?.sessionId === sessionId
              && ctx.currentQuestion?.id === questionId
            ) {
              startVoiceInputRef.current?.(sessionId, questionId)
            }
          }, 250)
          return
        }
        isVoiceSessionActiveRef.current = false
        setMediaError(t('mockInterview.session.voiceRecognitionDisconnected'))
      } else if (!stoppedByUser && !failed) {
        setMediaError(t('mockInterview.session.voiceRecognitionDisconnected'))
      }
      void resumeMicrophoneAfterRecognition()
    }
    try {
      recognition.start()
    } catch (startError) {
      if (recognitionRef.current === recognition) recognitionRef.current = null
      recognitionFailureRef.current = true
      recognitionStopRequestedRef.current = false
      resolveRecognitionStopped()
      setIsListening(false)
      speechInterimTextRef.current = ''
      setSpeechInterimText('')
      isVoiceSessionActiveRef.current = false
      const messageKey = ['NotAllowedError', 'SecurityError'].includes(startError?.name)
        ? 'voicePermissionError'
        : 'voiceRecognitionError'
      setMediaError(t(`mockInterview.session.${messageKey}`))
      void resumeMicrophoneAfterRecognition()
    }
  }, [SpeechRecognitionApi, handleVoiceCommand, t])

  startVoiceInputRef.current = startVoiceInput

  function toggleVoiceInput(sessionId, questionId) {
    if (recognitionRef.current) {
      isVoiceSessionActiveRef.current = false
      void stopVoiceInput()
      return
    }
    isVoiceSessionActiveRef.current = true
    cancelAiSpeech()
    startVoiceInput(sessionId, questionId)
  }

  function enableAiVoicePlayback() {
    setTtsAutoplayBlocked(false)
    if (!session?.sessionId || !currentQuestion || isAlreadyCompleted || isInterviewExpired) return
    isAiVoiceEnabledRef.current = true
    setIsAiVoiceEnabled(true)
    const prefix = t('mockInterview.session.questionOf', {
      current: currentIndex + 1,
      total: questions.length,
    })
    const promptText = buildSpokenQuestionPrompt(currentQuestion, currentIndex, questions.length, prefix)
    void speakText(promptText, {
      onComplete: () => resumeListeningIfActive(session.sessionId, currentQuestion.id),
    })
  }

  function toggleAiVoiceEnabled() {
    const nextEnabled = !isAiVoiceEnabledRef.current
    isAiVoiceEnabledRef.current = nextEnabled
    setIsAiVoiceEnabled(nextEnabled)
    if (!nextEnabled) {
      cancelAiSpeech()
      if (isVoiceSessionActiveRef.current && session?.sessionId && currentQuestion?.id) {
        startVoiceInput(session.sessionId, currentQuestion.id)
      }
    } else if (session?.sessionId && currentQuestion && !isAlreadyCompleted && !isInterviewExpired) {
      const prefix = t('mockInterview.session.questionOf', {
        current: currentIndex + 1,
        total: questions.length,
      })
      void speakText(
        buildSpokenQuestionPrompt(currentQuestion, currentIndex, questions.length, prefix),
        { onComplete: () => resumeListeningIfActive(session.sessionId, currentQuestion.id) },
      )
    }
  }

  useEffect(() => {
    if (isLoading || error || !session?.sessionId || !currentQuestion || isAlreadyCompleted || isInterviewExpired) return undefined
    const key = `${session.sessionId}:${currentQuestion.id}`
    if (autoReadKeyRef.current === key) return undefined

    const availableVoices = SpeechSynthesisApi?.getVoices?.() || []
    const delayMs = SpeechSynthesisApi && availableVoices.length === 0 ? 600 : 60

    const timerId = setTimeout(() => {
      if (autoReadKeyRef.current === key) return
      autoReadKeyRef.current = key
      const prefix = t('mockInterview.session.questionOf', {
        current: currentIndex + 1,
        total: questions.length,
      })
      const promptText = buildSpokenQuestionPrompt(currentQuestion, currentIndex, questions.length, prefix)
      void speakText(promptText, {
        onComplete: () => resumeListeningIfActive(session.sessionId, currentQuestion.id),
      })
    }, delayMs)

    return () => {
      clearTimeout(timerId)
    }
  }, [
    SpeechSynthesisApi,
    currentIndex,
    currentQuestion,
    error,
    isAlreadyCompleted,
    isInterviewExpired,
    isLoading,
    questions.length,
    resumeListeningIfActive,
    session?.sessionId,
    speakText,
    t,
    voicesVersion,
  ])

  async function completeInterview(automaticExpiry = false) {
    if (!session?.sessionId || isSubmitting || completionInProgressRef.current) return
    if (isAlreadyCompleted) {
      navigate(`/student/mock-interview/results?sessionId=${encodeURIComponent(session.sessionId)}`)
      return
    }
    completionInProgressRef.current = true
    let recordingUploadFailedThisAttempt = false
    setIsSubmitting(true)
    setSubmitError('')
    try {
      const latestDrafts = draftStateRef.current.sessionId === session.sessionId
        ? draftStateRef.current.answers
        : {}
      if (!automaticExpiry && !questions.some((item) => Boolean(latestDrafts[item.id]?.trim()))) {
        setSubmitError(t('mockInterview.session.emptyAnswersError'))
        return
      }

      cancelAiSpeech()
      await stopVoiceInput(false)
      let recordingStopError = null
      try {
        await stopRecording()
      } catch (stopError) {
        recordingStopError = stopError
      } finally {
        stopAllUserMedia()
      }
      if (recordingStopError) {
        setRecordingError(
          recordingStopError instanceof Error && recordingStopError.message
            ? recordingStopError.message
            : t('mockInterview.session.recordingSaveError'),
        )
        throw recordingStopError
      }

      const auth = await getSessionAuth()
      setIsUploadingRecording(true)
      setRecordingError('')
      let recordedSegmentIndexes
      try {
        recordedSegmentIndexes = await uploadPendingRecordings(session.sessionId)
        setRecordingUploadFailed(false)
      } catch (uploadError) {
        recordingUploadFailedThisAttempt = true
        setRecordingUploadFailed(true)
        setRecordingError(
          uploadError instanceof Error && uploadError.message
            ? uploadError.message
            : t('mockInterview.session.recordingUploadError'),
        )
        throw uploadError
      }
      setIsUploadingRecording(false)
      setSession((current) => current && current.sessionId === session.sessionId
        ? {
          ...current,
          recordingCount: recordedSegmentIndexes.length,
          recordedSegmentIndexes: [
            ...new Set([
              ...(current.recordedSegmentIndexes || []),
              ...recordedSegmentIndexes,
            ]),
          ],
        }
        : current)
      const answersPayload = {}
      for (const item of questions) {
        answersPayload[item.id] = typeof latestDrafts[item.id] === 'string' ? latestDrafts[item.id] : ''
      }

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
      setIsUploadingRecording(false)
      setSubmitError(recordingUploadFailedThisAttempt
        ? ''
        : submitErr instanceof Error && submitErr.message
          ? submitErr.message
          : t('mockInterview.session.submitErrorFallback'))
    } finally {
      setIsUploadingRecording(false)
      setIsSubmitting(false)
      completionInProgressRef.current = false
    }
  }

  completeInterviewRef.current = completeInterview

  const currentExplanation = currentQuestion
    ? explanationsByKey[`${currentQuestion.id}:${language}`] || ''
    : ''

  function toggleMicrophone() {
    toggleVoiceInput(session?.sessionId, currentQuestion?.id)
  }

  async function toggleCamera() {
    if (cameraStreamRef.current) {
      stopCamera()
      setMediaError('')
      return
    }
    setIsCameraBusy(true)
    setMediaError('')
    try {
      await startCamera()
    } finally {
      setIsCameraBusy(false)
    }
  }

  async function toggleScreenShare() {
    if (screenShareStreamRef.current) {
      stopScreenSharing()
      setMediaError('')
      return
    }
    setIsScreenShareBusy(true)
    setMediaError('')
    try {
      await startScreenSharing()
    } finally {
      setIsScreenShareBusy(false)
    }
  }

  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement === videoStageRef.current) {
        await document.exitFullscreen()
      } else {
        await videoStageRef.current?.requestFullscreen()
      }
    } catch {
      setMediaError(t('mockInterview.session.fullscreenError'))
    }
  }

  async function refreshMediaDevices() {
    if (!navigator.mediaDevices?.enumerateDevices) {
      setMediaError(t('mockInterview.session.mediaApiUnavailable'))
      return
    }
    try {
      const devices = await navigator.mediaDevices.enumerateDevices()
      setMediaDevices({
        microphones: devices.filter((device) => device.kind === 'audioinput'),
        cameras: devices.filter((device) => device.kind === 'videoinput'),
      })
    } catch {
      setMediaError(t('mockInterview.session.deviceListError'))
    }
  }

  async function selectMicrophone(deviceId) {
    setSelectedMicrophoneId(deviceId)
    const localStream = microphoneStreamRef.current
    if (localStream) {
      const enabled = localStream.getAudioTracks().some((track) => track.enabled)
      stopLocalMicrophone()
      await startLocalMicrophone(enabled, deviceId)
    }
  }

  async function selectCamera(deviceId) {
    setSelectedCameraId(deviceId)
    if (!cameraStreamRef.current) return
    stopCamera()
    await startCamera(deviceId)
  }

  async function endInterview() {
    await completeInterview()
  }

  const selectedRole = setup.jobRole === 'Other (Specify)'
    ? setup.customJobRole?.trim()
    : setup.jobRole
  const experienceLabel = {
    fresher: t('mockInterview.experiences.fresher'),
    entry: t('mockInterview.experiences.entry'),
    mid: t('mockInterview.experiences.mid'),
  }[setup.experience] || t('mockInterview.notSelected')
  const interviewTypeLabel = {
    technical: t('mockInterview.categories.technical'),
    behavioral: t('mockInterview.categories.behavioral'),
    mixed: t('mockInterview.categories.mixedFull'),
  }[setup.interviewType] || t('mockInterview.notSelected')

  return (
    <div className="mock-session">
      <header className="mock-session__brandbar" aria-label={t('mockInterview.session.heading')}>
        <div className="mock-session__brand">
          <Link className="mock-session__back" to="/student/mock-interview/review" aria-label={t('mockInterview.session.backToReview')}>
            <SessionIcon name="arrowLeft" size={18} />
          </Link>
          <img src="/logo.png" alt="aiHustle" />
          <strong>Mock Interview</strong>
        </div>
        <div
          className="mock-session__setup-summary"
          aria-label={`${selectedRole || t('mockInterview.notSelected')}, ${experienceLabel}, ${interviewTypeLabel}`}
        >
          <span>{selectedRole || t('mockInterview.notSelected')}</span>
          <i aria-hidden="true">•</i>
          <span>{experienceLabel}</span>
          <i aria-hidden="true">•</i>
          <span>{interviewTypeLabel}</span>
        </div>
      </header>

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
        <main className="mock-session__workspace-layout">
          <section className="mock-session__video-column" aria-label={t('mockInterview.session.interviewWorkspace')}>
            <div className="mock-session__video-stage" ref={videoStageRef}>
              <div className={`mock-session__interviewer-placeholder${showInterviewerVisual ? ' is-female-interviewer' : ''}`}>
                {showInterviewerVisual ? (
                  <>
                    <video
                      className="mock-session__interviewer-video"
                      ref={interviewerVideoRef}
                      src="/videos/ai%20video.mp4"
                      loop
                      muted
                      playsInline
                      preload="auto"
                      onError={(event) => {
                        failInterviewerVideo('AI interviewer video failed to load.', event.currentTarget.error)
                      }}
                      aria-label={t('mockInterview.review.femaleInterviewer')}
                    />
                    <img
                      className={`mock-session__interviewer-rest-image${isAiSpeaking ? ' is-speaking' : ''}`}
                      src="/images/rest%20face.jpeg"
                      alt=""
                      aria-hidden="true"
                      onError={(event) => {
                        console.error('AI interviewer resting image failed to load.', event.currentTarget.currentSrc)
                        setRestImageFailed(true)
                      }}
                    />
                  </>
                ) : (
                  <>
                    <span className={`mock-session__voice-orb${isAiSpeaking ? ' is-speaking' : ''}`}>
                      <SessionIcon name={isAiSpeaking ? 'volumeOn' : 'message'} size={28} />
                    </span>
                    <span>
                      {isAiSpeaking
                        ? t('mockInterview.session.aiSpeakingStatus')
                        : isExplaining
                          ? t('mockInterview.session.aiExplainingStatus')
                          : isListening
                            ? t('mockInterview.session.aiListeningStatus')
                            : t('mockInterview.session.interviewerReady')}
                    </span>
                    {ttsAutoplayBlocked && !isAlreadyCompleted && !isInterviewExpired && (
                      <button
                        type="button"
                        className="mock-session__autoplay-btn"
                        onClick={enableAiVoicePlayback}
                      >
                        <SessionIcon name="volumeOn" size={16} />
                        <span>{t('mockInterview.session.startVoiceAutoplayBtn')}</span>
                      </button>
                    )}
                  </>
                )}
              </div>
              {isScreenSharing && screenShareStream && (
                <video
                  className="mock-session__screen-share-video"
                  ref={screenShareVideoRef}
                  autoPlay
                  muted
                  playsInline
                  aria-label={t('mockInterview.session.screenSharePreviewLabel')}
                />
              )}

              <div className="mock-session__video-topline">
                <span className="mock-session__session-badge" role="status">
                  <i />
                  {t('mockInterview.session.sessionBadge')}
                </span>
                <div className="mock-session__video-tools">
                  <button
                    type="button"
                    className={`mock-session__icon-button${isAiVoiceEnabled ? ' is-selected' : ''}`}
                    onClick={toggleAiVoiceEnabled}
                    aria-label={isAiVoiceEnabled ? t('mockInterview.session.aiVoiceEnabled') : t('mockInterview.session.aiVoiceMuted')}
                    aria-pressed={isAiVoiceEnabled}
                    title={isAiVoiceEnabled ? t('mockInterview.session.aiVoiceEnabled') : t('mockInterview.session.aiVoiceMuted')}
                  >
                    <SessionIcon name={isAiVoiceEnabled ? 'volumeOn' : 'volumeOff'} size={18} />
                  </button>
                  <button
                    type="button"
                    className={`mock-session__icon-button${showCaptions ? ' is-selected' : ''}`}
                    onClick={() => setShowCaptions((visible) => !visible)}
                    aria-label={t('mockInterview.session.toggleCaptions')}
                    aria-pressed={showCaptions}
                    title={t('mockInterview.session.toggleCaptions')}
                  >
                    <SessionIcon name="captions" size={18} />
                  </button>
                  <button
                    type="button"
                    className="mock-session__icon-button"
                    onClick={() => {
                      setSettingsOpen((open) => !open)
                      void refreshMediaDevices()
                    }}
                    aria-label={t('mockInterview.session.settings')}
                    aria-expanded={settingsOpen}
                    title={t('mockInterview.session.settings')}
                  >
                    <SessionIcon name="settings" size={18} />
                  </button>
                  <button
                    type="button"
                    className="mock-session__icon-button"
                    onClick={toggleFullscreen}
                    aria-label={t('mockInterview.session.fullscreen')}
                    aria-pressed={isFullscreen}
                    title={t('mockInterview.session.fullscreen')}
                  >
                    <SessionIcon name="fullscreen" size={18} />
                  </button>
                </div>
              </div>

              {settingsOpen && (
                <div className="mock-session__settings-panel">
                  <div className="mock-session__settings-heading">
                    <strong>{t('mockInterview.session.deviceSettings')}</strong>
                    <button type="button" onClick={() => setSettingsOpen(false)} aria-label={t('mockInterview.session.closeSettings')}>
                      <SessionIcon name="close" size={16} />
                    </button>
                  </div>
                  <label>
                    <span>{t('mockInterview.session.microphone')}</span>
                    <select
                      value={selectedMicrophoneId}
                      disabled={isMicBusy || isListening || isInterviewExpired || isRecording}
                      onChange={(event) => void selectMicrophone(event.currentTarget.value)}
                    >
                      <option value="">{t('mockInterview.session.defaultDevice')}</option>
                      {mediaDevices.microphones.map((device, index) => (
                        <option key={device.deviceId || `mic-${index}`} value={device.deviceId}>
                          {device.label || `${t('mockInterview.session.microphone')} ${index + 1}`}
                        </option>
                      ))}
                    </select>
                    {mediaDevices.microphones.length === 0 && (
                      <small>{t('mockInterview.session.microphoneMissingError')}</small>
                    )}
                  </label>
                  <label>
                    <span>{t('mockInterview.session.camera')}</span>
                    <select
                      value={selectedCameraId}
                      disabled={isCameraBusy || isInterviewExpired || isRecording}
                      onChange={(event) => void selectCamera(event.currentTarget.value)}
                    >
                      <option value="">{t('mockInterview.session.defaultDevice')}</option>
                      {mediaDevices.cameras.map((device, index) => (
                        <option key={device.deviceId || `camera-${index}`} value={device.deviceId}>
                          {device.label || `${t('mockInterview.session.camera')} ${index + 1}`}
                        </option>
                      ))}
                    </select>
                    {mediaDevices.cameras.length === 0 && (
                      <small>{t('mockInterview.session.cameraMissingError')}</small>
                    )}
                  </label>
                </div>
              )}

              <div className="mock-session__video-footer">
                <div className="mock-session__speaker-meta">
                  <span className="mock-session__speaker-icon"><SessionIcon name="spark" size={18} /></span>
                  <span>
                    <strong>{t('mockInterview.session.aiInterviewer')}</strong>
                    <small>{t('mockInterview.session.interviewerName')}</small>
                  </span>
                </div>
                {preferredVoiceGender === 'female' && (
                  <div
                    className={`mock-session__interviewer-state${isAiSpeaking ? ' is-speaking' : isListening ? ' is-listening' : ''}`}
                    role="status"
                    aria-live="polite"
                  >
                    {isAiSpeaking && (
                      <span className="mock-session__audio-wave" aria-hidden="true">
                        <i /><i /><i /><i /><i />
                      </span>
                    )}
                    <span>
                      {isAiSpeaking
                        ? t('mockInterview.session.aiSpeakingStatus')
                        : isExplaining
                          ? t('mockInterview.session.aiExplainingStatus')
                          : isListening
                            ? t('mockInterview.session.aiListeningStatus')
                            : t('mockInterview.session.interviewerReady')}
                    </span>
                    {ttsAutoplayBlocked && !isAlreadyCompleted && (
                      <button
                        type="button"
                        className="mock-session__autoplay-btn"
                        onClick={enableAiVoicePlayback}
                      >
                        <SessionIcon name="volumeOn" size={16} />
                        <span>{t('mockInterview.session.startVoiceAutoplayBtn')}</span>
                      </button>
                    )}
                  </div>
                )}
                {showCaptions && (
                  <div className="mock-session__question-overlay" aria-live="polite">
                    <span>{t('mockInterview.session.questionOf', { current: currentIndex + 1, total: questions.length })}</span>
                    <div className="mock-session__caption">
                      <span>{t('mockInterview.session.interviewerName')}</span>
                      <p>{currentQuestion.question}</p>
                    </div>
                    {captionText && (
                      <div className="mock-session__caption">
                        <span>{captionSpeaker === 'you' ? t('mockInterview.session.userLabel') : t('mockInterview.session.interviewerName')}</span>
                        <p>{captionText}</p>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="mock-session__camera-pip">
                {isCameraEnabled && cameraStream ? (
                  <video ref={cameraPreviewRef} autoPlay muted playsInline aria-label={t('mockInterview.session.userCameraLabel')} />
                ) : (
                  <div className="mock-session__camera-placeholder">
                    <SessionIcon name="profile" size={28} />
                    <span>{t('mockInterview.session.cameraOff')}</span>
                  </div>
                )}
                <span className="mock-session__camera-label">{t('mockInterview.session.userLabel')}</span>
              </div>

            </div>

            {voiceWarning && (
              <div className="mock-session__alert" role="alert">
                <p>{voiceWarning}</p>
              </div>
            )}

            {mediaError && (
              <div className="mock-session__alert" role="alert">
                <p>{mediaError}</p>
              </div>
            )}

            {recordingError && (
              <div className="mock-session__alert" role="alert">
                <p>{recordingError}</p>
                {recordingUploadFailed && !isSubmitting && (
                  <button type="button" onClick={() => void completeInterview(isInterviewExpired)}>
                    {t('mockInterview.session.retryRecordingUpload')}
                  </button>
                )}
                {!recordingUploadFailed && !isRecording && !isInterviewExpired && !isSubmitting && (
                  <button type="button" onClick={() => void startInterviewCapture(session.sessionId)}>
                    {t('mockInterview.session.retryRecordingCapture')}
                  </button>
                )}
              </div>
            )}

            {isInterviewExpired && (
              <div className="mock-session__expired" role="alert">
                <strong>{t('mockInterview.session.timeOverMessage')}</strong>
                <p>{t('mockInterview.session.expiredSessionNotice')}</p>
                {!recordingUploadFailed && submitError && !isSubmitting && (
                  <button type="button" onClick={() => void completeInterview(true)}>
                    {t('mockInterview.session.retryFinalEvaluation')}
                  </button>
                )}
              </div>
            )}

            {submitError && !recordingUploadFailed && (
              <div className="mock-session__alert" role="alert">
                <p>{submitError}</p>
              </div>
            )}

            {isSubmitting && (
              <div className="mock-session__submit-status" role="status" aria-live="polite">
                <span className="student-spinner" aria-hidden="true" />
                <span>{t(isUploadingRecording
                  ? 'mockInterview.session.recordingUploadStatus'
                  : 'mockInterview.session.evaluatingBanner')}</span>
              </div>
            )}

            {isAlreadyCompleted ? (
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
            ) : isInterviewExpired ? null : (
              <div className="mock-session__control-dock" aria-label={t('mockInterview.session.callControls')}>
                <button
                  type="button"
                  className={`mock-session__control${isListening ? ' is-active' : ''}`}
                  onClick={() => void toggleMicrophone()}
                  disabled={isMicBusy || isSubmitting || isAlreadyCompleted || isInterviewExpired}
                  aria-label={isListening ? t('mockInterview.session.turnMicrophoneOff') : t('mockInterview.session.turnMicrophoneOn')}
                  aria-pressed={isListening}
                  title={isListening ? t('mockInterview.session.turnMicrophoneOff') : t('mockInterview.session.turnMicrophoneOn')}
                >
                  <SessionIcon name={isListening ? 'mic' : 'micOff'} size={20} />
                  <span>{t('mockInterview.session.microphone')}</span>
                </button>
                <button
                  type="button"
                  className={`mock-session__control${isCameraEnabled ? ' is-active' : ''}`}
                  onClick={() => void toggleCamera()}
                  disabled={isCameraBusy || isRecording || isInterviewExpired}
                  aria-label={isCameraEnabled ? t('mockInterview.session.turnCameraOff') : t('mockInterview.session.turnCameraOn')}
                  aria-pressed={isCameraEnabled}
                  title={isCameraEnabled ? t('mockInterview.session.turnCameraOff') : t('mockInterview.session.turnCameraOn')}
                >
                  <SessionIcon name={isCameraEnabled ? 'camera' : 'cameraOff'} size={20} />
                  <span>{t('mockInterview.session.camera')}</span>
                </button>
                <button
                  type="button"
                  className={`mock-session__control${isScreenSharing ? ' is-active' : ''}`}
                  onClick={() => void toggleScreenShare()}
                  disabled={isScreenShareBusy || isInterviewExpired}
                  aria-label={isScreenSharing ? t('mockInterview.session.stopScreenShare') : t('mockInterview.session.startScreenShare')}
                  aria-pressed={isScreenSharing}
                  title={isScreenSharing ? t('mockInterview.session.stopScreenShare') : t('mockInterview.session.startScreenShare')}
                >
                  <SessionIcon name="screen" size={20} />
                  <span>{t('mockInterview.session.screenShare')}</span>
                </button>
                <MockInterviewRecordingControl
                  sessionId={session.sessionId}
                  microphoneId={selectedMicrophoneId}
                  disabled={isSubmitting}
                  t={t}
                />
                <button
                  type="button"
                  className={`mock-session__control${settingsOpen ? ' is-active' : ''}`}
                  onClick={() => {
                    setSettingsOpen((open) => !open)
                    void refreshMediaDevices()
                  }}
                  aria-label={t('mockInterview.session.moreOptions')}
                  aria-expanded={settingsOpen}
                  title={t('mockInterview.session.moreOptions')}
                >
                  <SessionIcon name="more" size={20} />
                  <span>{t('mockInterview.session.moreOptions')}</span>
                </button>
                <button
                  type="button"
                  className="mock-session__end-call"
                  onClick={() => void endInterview()}
                  disabled={isSubmitting || isInterviewExpired}
                  aria-label={t('mockInterview.session.endInterview')}
                >
                  <SessionIcon name="phoneOff" size={20} />
                  <span>{t('mockInterview.session.endInterview')}</span>
                </button>
              </div>
            )}
            {(microphoneStreamRef.current && isMicEnabled || isScreenSharing) && (
              <div className="mock-session__media-notice" role="status">
                {microphoneStreamRef.current && isMicEnabled && (
                  <p>{t('mockInterview.session.localMicrophoneNotice')}</p>
                )}
                {isScreenSharing && <p>{t('mockInterview.session.localScreenShareNotice')}</p>}
              </div>
            )}

          </section>

          <aside className="mock-session__info-column">
            <section className={`mock-session__info-card mock-session__timer-card${isInterviewExpired ? ' is-expired' : ''}`}>
              <div>
                <span>{t('mockInterview.session.timeRemainingLabel')}</span>
                <strong aria-live="off">{remainingTimeLabel}</strong>
              </div>
              <span className={isRecording ? 'is-recording' : 'is-not-recording'} role="status">
                <i aria-hidden="true" />
                {isRecording
                  ? t('mockInterview.session.recordingStatus')
                  : t('mockInterview.session.recordingPendingStatus')}
              </span>
            </section>

            <section className="mock-session__info-card mock-session__progress-card">
              <div className="mock-session__card-heading">
                <div className="mock-session__card-title">
                  <span className="mock-session__card-icon"><SessionIcon name="check" size={15} /></span>
                  <h2>{t('mockInterview.session.progressTitle')}</h2>
                </div>
                <span>{currentIndex + 1}/{questions.length}</span>
              </div>
              <div
                className="mock-session__progress-track"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={questions.length}
                aria-valuenow={currentIndex + 1}
                aria-label={t('mockInterview.session.progressTitle')}
              >
                <span style={{ width: `${questions.length ? ((currentIndex + 1) / questions.length) * 100 : 0}%` }} />
              </div>
            </section>

            <section className="mock-session__info-card mock-session__current-question">
              <div className="mock-session__card-heading">
                <div className="mock-session__card-title">
                  <span className="mock-session__card-icon"><SessionIcon name="message" size={15} /></span>
                  <h2>{t('mockInterview.session.currentQuestionTitle')}</h2>
                </div>
              </div>
              <div className="mock-session__question-tags">
                <span>{t(`mockInterview.categories.${currentQuestion.category}`, undefined, currentQuestion.category)}</span>
                <span>{t(`mockInterview.difficulties.${currentQuestion.difficulty}`, undefined, currentQuestion.difficulty)}</span>
                {currentQuestion.focusArea && <span>{currentQuestion.focusArea}</span>}
              </div>
              <p className="mock-session__prompt">{currentQuestion.question}</p>
              {!isAlreadyCompleted && !isInterviewExpired && (
                <div className="mock-session__quick-commands">
                  <button
                    type="button"
                    onClick={() => void handleRepeatQuestion()}
                    disabled={isSubmitting || isExplaining || isInterviewExpired}
                  >
                    <SessionIcon name="repeat" size={14} />
                    <span>{t('mockInterview.session.replayQuestionBtn')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleExplainQuestion()}
                    disabled={isSubmitting || isExplaining || isInterviewExpired}
                  >
                    <SessionIcon name="bulb" size={14} />
                    <span>{t('mockInterview.session.explainQuestionBtn')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSkipQuestion()}
                    disabled={isSubmitting || isExplaining || isInterviewExpired}
                  >
                    <SessionIcon name="skip" size={14} />
                    <span>{t('mockInterview.session.skipQuestionBtn')}</span>
                  </button>
                </div>
              )}
              {(isExplaining || currentExplanation) && (
                <div className="mock-session__explanation-box" role="region" aria-label={t('mockInterview.session.explanationCardTitle')}>
                  <strong>{t('mockInterview.session.explanationCardTitle')}</strong>
                  <p>{isExplaining ? t('mockInterview.session.aiExplainingStatus') : currentExplanation}</p>
                </div>
              )}
            </section>

            <section className="mock-session__info-card mock-session__session-details">
              <div className="mock-session__card-heading">
                <div className="mock-session__card-title">
                  <span className="mock-session__card-icon"><SessionIcon name="spark" size={15} /></span>
                  <h2>{t('mockInterview.session.sessionDetailsTitle')}</h2>
                </div>
              </div>
              <dl>
                <div>
                  <dt><SessionIcon name="clock" size={15} />{t('mockInterview.session.interviewDurationLabel')}</dt>
                  <dd>{t('mockInterview.session.durationValue', { duration: setup.duration || '—' })}</dd>
                </div>
                <div>
                  <dt><SessionIcon name="screen" size={15} />{t('mockInterview.session.interviewModeLabel')}</dt>
                  <dd>{setup.answerMode === 'voice'
                    ? t('mockInterview.session.voiceModeBadge')
                    : t('mockInterview.session.textModeBadge')}</dd>
                </div>
                <div>
                  <dt><SessionIcon name="user" size={15} />{t('mockInterview.session.interviewerLabel')}</dt>
                  <dd>{t('mockInterview.session.aiInterviewer')}</dd>
                </div>
                <div>
                  <dt><SessionIcon name="globe" size={15} />{t('mockInterview.session.languageLabel')}</dt>
                  <dd>{language === 'fr' ? t('common.frenchLanguage') : t('common.englishLanguage')}</dd>
                </div>
              </dl>
            </section>

            <section className="mock-session__info-card mock-session__speech-card">
              <div className="mock-session__card-heading">
                <div className="mock-session__card-title">
                  <span className="mock-session__card-icon"><SessionIcon name="mic" size={15} /></span>
                  <h2>{t('mockInterview.session.speechTitle')}</h2>
                </div>
                <span className={`mock-session__speech-status${isListening ? ' is-listening' : isAiSpeaking ? ' is-speaking' : ''}`} role="status" aria-live="polite">
                  <i aria-hidden="true" />
                  {isAiSpeaking
                    ? t('mockInterview.session.aiSpeakingStatus')
                    : isListening
                      ? t('mockInterview.session.listening')
                      : t('mockInterview.session.speechInactive')}
                </span>
              </div>
              {commandNotice && (
                <p className="mock-session__command-notice" role="status">{commandNotice}</p>
              )}
              <div className={`mock-session__speech-display${speechDisplayText ? ' is-populated' : ''}`}>
                <p aria-live="polite">
                  {speechDisplayText || t('mockInterview.session.speechPlaceholder')}
                </p>
              </div>
              {!isAlreadyCompleted && !isInterviewExpired && (
                <div className="mock-session__manual-fallback">
                  {!SpeechRecognitionApi && (
                    <p className="mock-session__fallback-note" role="note">{t('mockInterview.session.manualFallbackNotice')}</p>
                  )}
                  {ttsUnsupported && (
                    <p className="mock-session__fallback-note" role="note">{t('mockInterview.session.ttsUnsupportedNotice')}</p>
                  )}
                  {ttsAutoplayBlocked && SpeechSynthesisApi && (
                    <p className="mock-session__fallback-note" role="note">{t('mockInterview.session.ttsAutoplayBlocked')}</p>
                  )}
                  {voiceWarning && (
                    <p className="mock-session__fallback-note" role="alert">{voiceWarning}</p>
                  )}
                  <label className="mock-session__manual-label" htmlFor={`mock-answer-input-${currentQuestion.id}`}>
                    {t('mockInterview.session.manualAnswerLabel')}
                  </label>
                  <textarea
                    id={`mock-answer-input-${currentQuestion.id}`}
                    className="mock-session__manual-textarea"
                    rows={3}
                    maxLength={10000}
                    disabled={isSubmitting || isAlreadyCompleted || isInterviewExpired}
                    value={currentAnswerText}
                    onChange={(event) => updateDraftAnswer(session.sessionId, currentQuestion.id, event.currentTarget.value)}
                    placeholder={t('mockInterview.session.manualAnswerPlaceholder')}
                  />
                  <p className={`mock-session__save-status is-${answerSaveStatus || 'idle'}`} role="status">
                    {answerSaveStatus === 'saving'
                      ? t('mockInterview.session.answerSaving')
                      : answerSaveStatus === 'saved'
                        ? t('mockInterview.session.answerSaved')
                        : answerSaveError || (answerSaveStatus === 'error'
                          ? t('mockInterview.session.answerSaveError')
                          : '')}
                  </p>
                  {SpeechRecognitionApi && (
                    <p className="mock-session__commands-hint">{t('mockInterview.session.voiceCommandsLabel')}</p>
                  )}
                </div>
              )}
              <div className="mock-session__question-nav mock-session__speech-nav">
                {!isAlreadyCompleted && !isInterviewExpired && (
                  <button
                    type="button"
                    onClick={() => selectQuestion(Math.max(0, currentIndex - 1))}
                    disabled={currentIndex === 0 || isSubmitting || isInterviewExpired}
                  >
                    <SessionIcon name="arrowLeft" size={15} />
                    {t('mockInterview.session.previousQuestion')}
                  </button>
                )}
                {isAlreadyCompleted ? (
                  <Link
                    className="is-primary"
                    to={`/student/mock-interview/results?sessionId=${encodeURIComponent(session.sessionId)}`}
                  >
                    {t('mockInterview.session.viewResultsButton')}
                    <SessionIcon name="arrowRight" size={15} />
                  </Link>
                ) : isInterviewExpired ? null : currentIndex + 1 < questions.length ? (
                  <button
                    className="is-primary"
                    type="button"
                    onClick={() => selectQuestion(currentIndex + 1)}
                    disabled={isSubmitting || isInterviewExpired}
                  >
                    {t('mockInterview.session.nextQuestion')}
                    <SessionIcon name="arrowRight" size={15} />
                  </button>
                ) : (
                  <button
                    className="is-primary"
                    type="button"
                    onClick={() => void completeInterview()}
                    disabled={isSubmitting || isInterviewExpired}
                  >
                    {isSubmitting
                      ? t('mockInterview.session.evaluatingButton')
                      : t('mockInterview.session.completeInterview')}
                    <SessionIcon name="check" size={15} />
                  </button>
                )}
              </div>
            </section>
          </aside>
        </main>
      )}
    </div>
  )
}
