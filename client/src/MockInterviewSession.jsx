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
  const [isLoading, setIsLoading] = useState(() => !session && Boolean(querySessionId))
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
  const completionInProgressRef = useRef(false)
  const [isListening, setIsListening] = useState(false)
  const [speechText, setSpeechText] = useState('')
  const [speechInterimText, setSpeechInterimText] = useState('')
  const speechInterimTextRef = useRef('')
  const recognitionRef = useRef(null)
  const recognitionStopRequestedRef = useRef(false)
  const recognitionFailureRef = useRef(false)
  const recognitionEndResolverRef = useRef(null)
  const recognitionStoppedPromiseRef = useRef(Promise.resolve())
  const cameraPreviewRef = useRef(null)
  const screenShareVideoRef = useRef(null)
  const videoStageRef = useRef(null)
  const microphoneStreamRef = useRef(null)
  const cameraStreamRef = useRef(null)
  const screenShareStreamRef = useRef(null)
  const recognitionMicRestoreRef = useRef(null)
  const mediaRequestGenerationRef = useRef(0)
  const SpeechRecognitionApi = typeof window !== 'undefined'
    ? (window.SpeechRecognition || window.webkitSpeechRecognition || null)
    : null

  function replaceDraftState(nextState) {
    draftStateRef.current = nextState
    setDraftState(nextState)
  }

  function appendRecognizedAnswer(sessionId, questionId, transcript) {
    if (!sessionId || !questionId || !transcript) return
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
  }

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
      saveMockInterviewSession(result)
      setSession(result)
      const localDrafts = readMockInterviewDraftAnswers(result.sessionId)
      const mergedDrafts = { ...(result.submittedAnswers || {}), ...localDrafts }
      replaceDraftState({
        sessionId: result.sessionId,
        answers: mergedDrafts,
      })
      setCurrentIndex(0)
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
      replaceDraftState({
        sessionId: cached.sessionId,
        answers: {
          ...(cached.submittedAnswers || {}),
          ...readMockInterviewDraftAnswers(cached.sessionId),
        },
      })
      setCurrentIndex(0)
      setSubmitError('')
      setError('')
      setIsLoading(false)
      return undefined
    }

    stopVoiceInput()
    setSession(null)
    replaceDraftState({ sessionId: '', answers: {} })
    setCurrentIndex(0)
    setSubmitError('')

    const controller = new AbortController()
    loadSessionById(querySessionId, { signal: controller.signal })
    return () => controller.abort()
  }, [loadSessionById, querySessionId, session?.sessionId, stopVoiceInput])

  useEffect(() => {
    if (!draftState.sessionId) return
    saveMockInterviewDraftAnswers(draftState.sessionId, draftState.answers)
  }, [draftState])

  useEffect(() => {
    setSpeechText('')
    speechInterimTextRef.current = ''
    setSpeechInterimText('')
  }, [session?.sessionId])

  useEffect(() => () => {
    mediaRequestGenerationRef.current += 1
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

  function selectQuestion(nextIndex) {
    if (isSubmitting) return
    stopVoiceInput()
    setSubmitError('')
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
    const recognitionStopped = stopVoiceInput(false)
    stopLocalMicrophone()
    stopCamera()
    stopScreenSharing()
    return recognitionStopped
  }

  function toggleVoiceInput(sessionId, questionId) {
    if (recognitionRef.current) {
      stopVoiceInput()
      return
    }
    if (!SpeechRecognitionApi) {
      setMediaError(t('mockInterview.session.voiceUnsupported'))
      return
    }
    if (!sessionId) return

<<<<<<< Updated upstream
    const recognition = new SpeechRecognitionApi()
    recognition.lang = language === 'fr' ? 'fr-FR' : 'en-US'
=======
    let recognition
    try {
      recognition = new SpeechRecognitionApi()
    } catch {
      setMediaError(t('mockInterview.session.voiceRecognitionError'))
      return
    }
    recognitionMicRestoreRef.current = pauseMicrophoneForRecognition()
    recognition.lang = session?.language === 'fr' ? 'fr-FR' : 'en-US'
>>>>>>> Stashed changes
    recognition.continuous = true
    recognition.interimResults = true
    recognitionStopRequestedRef.current = false
    recognitionFailureRef.current = false
    recognitionRef.current = recognition
    recognitionStoppedPromiseRef.current = new Promise((resolve) => {
      recognitionEndResolverRef.current = resolve
    })
    speechInterimTextRef.current = ''
    setSpeechInterimText('')
    setMediaError('')
    recognition.onstart = () => {
      if (recognitionRef.current !== recognition) return
      setIsListening(true)
    }
    recognition.onresult = (event) => {
      if (recognitionRef.current !== recognition) return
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
        setSpeechText((current) => (
          current.trim() ? `${current.trim()} ${cleanedFinal}` : cleanedFinal
        ))
        setCaptionSpeaker('you')
        setCaptionText(cleanedFinal)
        appendRecognizedAnswer(sessionId, questionId, cleanedFinal)
      }
      speechInterimTextRef.current = interimTranscript.trim()
      setSpeechInterimText(speechInterimTextRef.current)
    }
    recognition.onerror = (event) => {
      if (recognitionRef.current !== recognition) return
      if (event.error === 'aborted' && recognitionStopRequestedRef.current) return
      recognitionFailureRef.current = true
      setIsListening(false)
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
      recognitionRef.current = null
      recognitionStopRequestedRef.current = false
      recognitionFailureRef.current = false
      setIsListening(false)
      const remainingInterim = speechInterimTextRef.current.trim()
      if (remainingInterim) {
        setSpeechText((current) => (
          current.trim() ? `${current.trim()} ${remainingInterim}` : remainingInterim
        ))
        appendRecognizedAnswer(sessionId, questionId, remainingInterim)
      }
      speechInterimTextRef.current = ''
      setSpeechInterimText('')
      resolveRecognitionStopped()
      if (!stoppedByUser && !failed) {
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
      const messageKey = ['NotAllowedError', 'SecurityError'].includes(startError?.name)
        ? 'voicePermissionError'
        : 'voiceRecognitionError'
      setMediaError(t(`mockInterview.session.${messageKey}`))
      void resumeMicrophoneAfterRecognition()
    }
  }

  const questions = session?.questions || []
  const currentQuestion = questions[currentIndex] || null
  const setup = session?.setup || {}
  const isAlreadyCompleted = session?.status === 'completed' && Boolean(session?.hasEvaluation)
  const speechDisplayText = [speechText.trim(), speechInterimText.trim()]
    .filter(Boolean)
    .join(' ')

  async function completeInterview(stopMediaBeforeValidation = false) {
    if (!session?.sessionId || isSubmitting || completionInProgressRef.current) return
    if (isAlreadyCompleted) {
      navigate(`/student/mock-interview/results?sessionId=${encodeURIComponent(session.sessionId)}`)
      return
    }
    completionInProgressRef.current = true
    setIsSubmitting(true)
    setSubmitError('')
    try {
      await stopVoiceInput(false)
      if (stopMediaBeforeValidation) {
        stopAllUserMedia()
      }

      const latestDrafts = draftStateRef.current.sessionId === session.sessionId
        ? draftStateRef.current.answers
        : {}
      if (!questions.some((item) => Boolean(latestDrafts[item.id]?.trim()))) {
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

      stopAllUserMedia()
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
      setSubmitError(
        submitErr instanceof Error && submitErr.message
          ? submitErr.message
          : t('mockInterview.session.submitErrorFallback'),
      )
    } finally {
      setIsSubmitting(false)
      completionInProgressRef.current = false
    }
  }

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
    await completeInterview(true)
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
              <div className="mock-session__interviewer-placeholder">
                <span className="mock-session__voice-orb"><SessionIcon name="message" size={28} /></span>
                <span>{t('mockInterview.session.interviewerReady')}</span>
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
                      disabled={isMicBusy || isListening}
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
                      disabled={isCameraBusy}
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

            {mediaError && (
              <div className="mock-session__alert" role="alert">
                <p>{mediaError}</p>
              </div>
            )}

            {submitError && (
              <div className="mock-session__alert" role="alert">
                <p>{submitError}</p>
              </div>
            )}

            {isSubmitting && (
              <div className="mock-session__submit-status" role="status" aria-live="polite">
                <span className="student-spinner" aria-hidden="true" />
                <span>{t('mockInterview.session.evaluatingBanner')}</span>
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
            ) : (
              <div className="mock-session__control-dock" aria-label={t('mockInterview.session.callControls')}>
                <button
                  type="button"
                  className={`mock-session__control${isListening ? ' is-active' : ''}`}
                  onClick={() => void toggleMicrophone()}
                  disabled={isMicBusy || isSubmitting || isAlreadyCompleted}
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
                  disabled={isCameraBusy}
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
                  disabled={isScreenShareBusy}
                  aria-label={isScreenSharing ? t('mockInterview.session.stopScreenShare') : t('mockInterview.session.startScreenShare')}
                  aria-pressed={isScreenSharing}
                  title={isScreenSharing ? t('mockInterview.session.stopScreenShare') : t('mockInterview.session.startScreenShare')}
                >
                  <SessionIcon name="screen" size={20} />
                  <span>{t('mockInterview.session.screenShare')}</span>
                </button>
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
                  disabled={isSubmitting}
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
<<<<<<< Updated upstream
                  <dt>{t('mockInterview.session.languageLabel')}</dt>
                  <dd>{language === 'fr' ? t('common.frenchLanguage') : t('common.englishLanguage')}</dd>
=======
                  <dt><SessionIcon name="user" size={15} />{t('mockInterview.session.interviewerLabel')}</dt>
                  <dd>{t('mockInterview.session.aiInterviewer')}</dd>
                </div>
                <div>
                  <dt><SessionIcon name="globe" size={15} />{t('mockInterview.session.languageLabel')}</dt>
                  <dd>{session.language === 'fr' ? t('common.frenchLanguage') : t('common.englishLanguage')}</dd>
>>>>>>> Stashed changes
                </div>
              </dl>
            </section>

            <section className="mock-session__info-card mock-session__speech-card">
              <div className="mock-session__card-heading">
                <div className="mock-session__card-title">
                  <span className="mock-session__card-icon"><SessionIcon name="mic" size={15} /></span>
                  <h2>{t('mockInterview.session.speechTitle')}</h2>
                </div>
                <span className={`mock-session__speech-status${isListening ? ' is-listening' : ''}`} role="status" aria-live="polite">
                  <i aria-hidden="true" />
                  {isListening
                    ? t('mockInterview.session.listening')
                    : t('mockInterview.session.speechInactive')}
                </span>
              </div>
              <div className={`mock-session__speech-display${speechDisplayText ? ' is-populated' : ''}`}>
                <p aria-live="polite">
                  {speechDisplayText || t('mockInterview.session.speechPlaceholder')}
                </p>
              </div>
              <div className="mock-session__question-nav mock-session__speech-nav">
                {!isAlreadyCompleted && (
                  <button
                    type="button"
                    onClick={() => selectQuestion(Math.max(0, currentIndex - 1))}
                    disabled={currentIndex === 0 || isSubmitting}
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
                ) : currentIndex + 1 < questions.length ? (
                  <button
                    className="is-primary"
                    type="button"
                    onClick={() => selectQuestion(currentIndex + 1)}
                    disabled={isSubmitting}
                  >
                    {t('mockInterview.session.nextQuestion')}
                    <SessionIcon name="arrowRight" size={15} />
                  </button>
                ) : (
                  <button
                    className="is-primary"
                    type="button"
                    onClick={() => void completeInterview()}
                    disabled={isSubmitting}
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
