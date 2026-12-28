import { useCallback, useEffect, useRef, useState } from 'react'
import { API_BASE_URL } from './api-base-url.js'
import { fetchWithAuth } from './auth-session.js'
import {
  createRecordingId,
  formatRecordingDuration,
  getRecordingFileExtension,
  getSupportedRecordingMimeType,
} from './mock-interview-recording.js'

const MAX_RECORDING_BYTES = 2 * 1024 * 1024 * 1024
const RECORDING_TICK_MS = 250

function RecordingIcon({ name, size = 18 }) {
  if (name === 'record') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <circle cx="12" cy="12" r="7" />
      </svg>
    )
  }

  const paths = {
    pause: <><path d="M8 5h3v14H8zM15 5h3v14h-3z" /></>,
    play: <path d="m8 5 12 7-12 7V5Z" />,
    stop: <rect x="6" y="6" width="12" height="12" rx="2" />,
  }
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[name]}
    </svg>
  )
}

function stopStream(stream) {
  if (!stream) return
  stream.getTracks().forEach((track) => {
    track.onended = null
    if (track.readyState !== 'ended') track.stop()
  })
}

export default function MockInterviewRecordingControl({
  sessionId,
  microphoneId,
  disabled = false,
  t,
}) {
  const [phase, setPhaseState] = useState('idle')
  const [elapsedMs, setElapsedMs] = useState(0)
  const [statusMessage, setStatusMessage] = useState('')
  const [errorMessage, setErrorMessage] = useState('')
  const [hasPendingUpload, setHasPendingUpload] = useState(false)
  const phaseRef = useRef('idle')
  const mountedRef = useRef(false)
  const recorderRef = useRef(null)
  const displayStreamRef = useRef(null)
  const microphoneStreamRef = useRef(null)
  const recordingStreamRef = useRef(null)
  const audioContextRef = useRef(null)
  const audioNodesRef = useRef([])
  const chunksRef = useRef([])
  const recordedBytesRef = useRef(0)
  const fileSizeExceededRef = useRef(false)
  const captureFailedRef = useRef(false)
  const pendingUploadRef = useRef(null)
  const recordingIdRef = useRef('')
  const durationBeforeSegmentRef = useRef(0)
  const segmentStartedAtRef = useRef(0)
  const durationAtStopRef = useRef(0)
  const tickerRef = useRef(null)
  const captureGenerationRef = useRef(0)
  const stopRecordingRef = useRef(() => {})
  const uploadRecordingRef = useRef(() => {})

  const setPhase = useCallback((nextPhase) => {
    phaseRef.current = nextPhase
    if (mountedRef.current) setPhaseState(nextPhase)
  }, [])

  const updateElapsed = useCallback((value) => {
    if (mountedRef.current) setElapsedMs(value)
  }, [])

  const updateStatusMessage = useCallback((value) => {
    if (mountedRef.current) setStatusMessage(value)
  }, [])

  const updateErrorMessage = useCallback((value) => {
    if (mountedRef.current) setErrorMessage(value)
  }, [])

  const clearTicker = useCallback(() => {
    if (tickerRef.current !== null) {
      window.clearInterval(tickerRef.current)
      tickerRef.current = null
    }
  }, [])

  const elapsedNow = useCallback(() => (
    durationBeforeSegmentRef.current
    + (phaseRef.current === 'recording'
      ? Math.max(0, performance.now() - segmentStartedAtRef.current)
      : 0)
  ), [])

  const releaseCaptureResources = useCallback(() => {
    stopStream(displayStreamRef.current)
    stopStream(microphoneStreamRef.current)
    stopStream(recordingStreamRef.current)
    displayStreamRef.current = null
    microphoneStreamRef.current = null
    recordingStreamRef.current = null
    audioNodesRef.current = []
    const audioContext = audioContextRef.current
    audioContextRef.current = null
    if (audioContext && audioContext.state !== 'closed') {
      void audioContext.close().catch((closeError) => {
        console.error('Unable to close the interview recording audio context.', closeError)
      })
    }
  }, [])

  const uploadPendingRecording = useCallback(async (pending) => {
    if (!pending || !sessionId) {
      setPhase('upload-failed')
      updateErrorMessage(t('mockInterview.recording.uploadError'))
      return
    }

    setPhase('uploading')
    updateErrorMessage('')
    updateStatusMessage(t('mockInterview.recording.uploading'))
    try {
      const fileExtension = getRecordingFileExtension(pending.mimeType)
      const contentType = `video/${fileExtension}`
      const normalizedBlob = new Blob([pending.blob], { type: contentType })
      const formData = new FormData()
      formData.append('recordingId', pending.recordingId)
      formData.append('sessionId', sessionId)
      formData.append('durationMs', String(Math.round(pending.durationMs)))
      formData.append(
        'recording',
        normalizedBlob,
        `mock-interview-${pending.recordingId}.${fileExtension}`,
      )

      const response = await fetchWithAuth(
        `${API_BASE_URL}/mock-interviews/recordings`,
        { method: 'POST', body: formData },
        API_BASE_URL,
      )
      const result = await response.json().catch(() => null)
      if (!response.ok || result?.uploadStatus !== 'complete') {
        throw new Error(result?.message || t('mockInterview.recording.uploadError'))
      }

      pendingUploadRef.current = null
      if (mountedRef.current) {
        setHasPendingUpload(false)
        setPhase('saved')
        updateStatusMessage(t('mockInterview.recording.uploadSuccess'))
      } else {
        phaseRef.current = 'saved'
      }
    } catch (uploadError) {
      if (mountedRef.current) {
        setHasPendingUpload(true)
        setPhase('upload-failed')
        updateErrorMessage(uploadError?.message || t('mockInterview.recording.uploadError'))
        updateStatusMessage('')
      } else {
        phaseRef.current = 'upload-failed'
      }
    }
  }, [sessionId, t, setPhase, updateErrorMessage, updateStatusMessage])

  uploadRecordingRef.current = uploadPendingRecording

  const stopRecording = () => {
    const recorder = recorderRef.current
    if (!recorder || recorder.state === 'inactive') return
    durationAtStopRef.current = Math.round(elapsedNow())
    clearTicker()
    setPhase('finalizing')
    updateStatusMessage(t('mockInterview.recording.finalizing'))
    try {
      recorder.stop()
    } catch (stopError) {
      console.error('Unable to stop the interview recording.', stopError)
      releaseCaptureResources()
      recorderRef.current = null
      setPhase('upload-failed')
      updateStatusMessage('')
      updateErrorMessage(t('mockInterview.recording.stopError'))
    }
  }

  stopRecordingRef.current = stopRecording

  const pauseOrResumeRecording = () => {
    const recorder = recorderRef.current
    if (!recorder) return

    try {
      if (recorder.state === 'recording') {
        durationBeforeSegmentRef.current = Math.round(elapsedNow())
        recorder.pause()
        clearTicker()
        updateElapsed(durationBeforeSegmentRef.current)
        setPhase('paused')
        updateStatusMessage(t('mockInterview.recording.paused'))
      } else if (recorder.state === 'paused') {
        recorder.resume()
        segmentStartedAtRef.current = performance.now()
        setPhase('recording')
        updateStatusMessage(t('mockInterview.recording.recording'))
        clearTicker()
        tickerRef.current = window.setInterval(
          () => updateElapsed(elapsedNow()),
          RECORDING_TICK_MS,
        )
      }
    } catch (pauseError) {
      console.error('Unable to change interview recording state.', pauseError)
      updateErrorMessage(t('mockInterview.recording.controlError'))
    }
  }

  const startRecording = async () => {
    const phaseCanStart = ['idle', 'saved'].includes(phaseRef.current)
      || (phaseRef.current === 'upload-failed' && !hasPendingUpload)
    if (!phaseCanStart || hasPendingUpload || disabled) return
    const mediaDevices = navigator.mediaDevices
    const MediaRecorderApi = window.MediaRecorder
    const AudioContextApi = window.AudioContext || window.webkitAudioContext
    if (
      !mediaDevices?.getDisplayMedia
      || !mediaDevices?.getUserMedia
      || typeof MediaRecorderApi !== 'function'
      || typeof AudioContextApi !== 'function'
      || typeof window.MediaStream !== 'function'
    ) {
      updateErrorMessage(t('mockInterview.recording.unsupported'))
      return
    }

    const generation = ++captureGenerationRef.current
    setPhase('requesting')
    updateStatusMessage(t('mockInterview.recording.requesting'))
    updateErrorMessage('')
    setHasPendingUpload(false)
    setElapsedMs(0)

    try {
      const audioContext = new AudioContextApi({ latencyHint: 'interactive' })
      audioContextRef.current = audioContext
      const resumeAudioContext = audioContext.resume().catch((resumeError) => resumeError)

      const displayStream = await mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 30, max: 30 } },
        audio: { suppressLocalAudioPlayback: false },
        preferCurrentTab: true,
        selfBrowserSurface: 'include',
        systemAudio: 'exclude',
      })
      if (generation !== captureGenerationRef.current || !mountedRef.current) {
        stopStream(displayStream)
        return
      }
      displayStreamRef.current = displayStream

      const videoTracks = displayStream.getVideoTracks()
      const tabAudioTracks = displayStream.getAudioTracks()
      if (videoTracks.length === 0) {
        throw new Error(t('mockInterview.recording.videoTrackMissing'))
      }
      if (tabAudioTracks.length === 0) {
        const audioError = new Error(t('mockInterview.recording.tabAudioRequired'))
        audioError.code = 'tab-audio-required'
        throw audioError
      }

      const microphoneConstraints = {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      }
      const microphoneStream = await mediaDevices.getUserMedia({
        audio: microphoneId
          ? { ...microphoneConstraints, deviceId: { exact: microphoneId } }
          : microphoneConstraints,
        video: false,
      })
      if (generation !== captureGenerationRef.current || !mountedRef.current) {
        stopStream(microphoneStream)
        return
      }
      microphoneStreamRef.current = microphoneStream
      if (microphoneStream.getAudioTracks().length === 0) {
        throw new Error(t('mockInterview.recording.microphoneTrackMissing'))
      }

      const audioDestination = audioContext.createMediaStreamDestination()
      const tabAudio = new window.MediaStream(tabAudioTracks)
      const tabAudioSource = audioContext.createMediaStreamSource(tabAudio)
      const microphoneSource = audioContext.createMediaStreamSource(microphoneStream)
      tabAudioSource.connect(audioDestination)
      microphoneSource.connect(audioDestination)
      audioNodesRef.current = [tabAudioSource, microphoneSource]
      const initialResumeError = await resumeAudioContext
      if (audioContext.state !== 'running') {
        try {
          await audioContext.resume()
        } catch (resumeError) {
          throw initialResumeError || resumeError
        }
      }
      if (audioContext.state !== 'running') {
        throw initialResumeError || new Error(t('mockInterview.recording.audioMixUnavailable'))
      }
      const mixedAudioTracks = audioDestination.stream.getAudioTracks()
      if (mixedAudioTracks.length === 0) {
        throw new Error(t('mockInterview.recording.audioMixUnavailable'))
      }

      const recordingStream = new window.MediaStream([
        ...videoTracks,
        ...mixedAudioTracks,
      ])
      recordingStreamRef.current = recordingStream
      const mimeType = getSupportedRecordingMimeType(MediaRecorderApi)
      const recorderOptions = {
        audioBitsPerSecond: 128_000,
        videoBitsPerSecond: 2_500_000,
        ...(mimeType ? { mimeType } : {}),
      }
      const recorder = new MediaRecorderApi(recordingStream, recorderOptions)
      recorderRef.current = recorder
      chunksRef.current = []
      recordedBytesRef.current = 0
      fileSizeExceededRef.current = false
      recordingIdRef.current = createRecordingId()
      captureFailedRef.current = false
      durationBeforeSegmentRef.current = 0
      durationAtStopRef.current = 0
      segmentStartedAtRef.current = performance.now()
      const actualMimeType = recorder.mimeType || mimeType || 'video/webm'

      recorder.ondataavailable = (event) => {
        if (!event.data?.size || fileSizeExceededRef.current) return
        recordedBytesRef.current += event.data.size
        if (recordedBytesRef.current > MAX_RECORDING_BYTES) {
          fileSizeExceededRef.current = true
          chunksRef.current = []
          stopRecordingRef.current()
          return
        }
        chunksRef.current.push(event.data)
      }
      recorder.onerror = (event) => {
        console.error('The browser reported an interview recording error.', event.error)
        captureFailedRef.current = true
        stopRecordingRef.current()
      }
      recorder.onstop = () => {
        clearTicker()
        releaseCaptureResources()
        recorderRef.current = null
        if (fileSizeExceededRef.current) {
          chunksRef.current = []
          setPhase('upload-failed')
          updateStatusMessage('')
          updateErrorMessage(t('mockInterview.recording.fileTooLarge'))
          return
        }
        if (captureFailedRef.current) {
          chunksRef.current = []
          setPhase('upload-failed')
          updateStatusMessage('')
          updateErrorMessage(t('mockInterview.recording.captureError'))
          return
        }
        const blob = new Blob(chunksRef.current, { type: actualMimeType })
        chunksRef.current = []
        if (blob.size === 0 || blob.size > MAX_RECORDING_BYTES) {
          setPhase('upload-failed')
          updateStatusMessage('')
          updateErrorMessage(
            blob.size > MAX_RECORDING_BYTES
              ? t('mockInterview.recording.fileTooLarge')
              : t('mockInterview.recording.emptyRecording'),
          )
          return
        }

        const pending = {
          blob,
          durationMs: durationAtStopRef.current,
          mimeType: actualMimeType,
          recordingId: recordingIdRef.current,
        }
        pendingUploadRef.current = pending
        if (mountedRef.current) setHasPendingUpload(true)
        void uploadRecordingRef.current(pending)
      }

      videoTracks.forEach((track) => {
        track.onended = () => stopRecordingRef.current()
      })
      tabAudioTracks.forEach((track) => {
        track.onended = () => stopRecordingRef.current()
      })
      microphoneStream.getAudioTracks().forEach((track) => {
        track.onended = () => stopRecordingRef.current()
      })

      recorder.start(1000)
      setPhase('recording')
      updateElapsed(0)
      updateStatusMessage(t('mockInterview.recording.recording'))
      tickerRef.current = window.setInterval(
        () => updateElapsed(elapsedNow()),
        RECORDING_TICK_MS,
      )
    } catch (startError) {
      clearTicker()
      releaseCaptureResources()
      recorderRef.current = null
      if (generation !== captureGenerationRef.current || !mountedRef.current) return
      setPhase('idle')
      updateStatusMessage('')
      updateErrorMessage(
        startError?.code === 'tab-audio-required'
          ? t('mockInterview.recording.tabAudioRequired')
          : startError?.name === 'NotAllowedError'
            ? t('mockInterview.recording.permissionDenied')
            : startError?.message || t('mockInterview.recording.startError'),
      )
    }
  }

  const retryUpload = () => {
    if (pendingUploadRef.current) void uploadRecordingRef.current(pendingUploadRef.current)
  }

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      captureGenerationRef.current += 1
      clearTicker()
      const recorder = recorderRef.current
      if (recorder && recorder.state !== 'inactive') {
        try {
          durationAtStopRef.current = Math.round(elapsedNow())
          recorder.stop()
        } catch (stopError) {
          console.error('Unable to finalize an interview recording during cleanup.', stopError)
          releaseCaptureResources()
        }
      } else {
        releaseCaptureResources()
      }
    }
  }, [clearTicker, elapsedNow, releaseCaptureResources])

  const isActive = phase === 'recording' || phase === 'paused'
  const canStart = (
    ['idle', 'saved'].includes(phase)
    || (phase === 'upload-failed' && !hasPendingUpload)
  ) && !hasPendingUpload && !disabled
  const statusClass = phase === 'recording'
    ? 'is-recording'
    : phase === 'paused'
      ? 'is-paused'
      : phase === 'upload-failed'
        ? 'is-error'
        : phase === 'saved'
          ? 'is-success'
          : ''

  return (
    <div className="mock-session__recording-controls">
      {isActive ? (
        <>
          <button
            type="button"
            className="mock-session__control mock-session__record-control is-stop"
            onClick={stopRecording}
            aria-label={t('mockInterview.recording.stop')}
            title={t('mockInterview.recording.stop')}
          >
            <RecordingIcon name="stop" />
            <span>{t('mockInterview.recording.stop')}</span>
          </button>
          <button
            type="button"
            className="mock-session__control"
            onClick={pauseOrResumeRecording}
            aria-label={phase === 'paused' ? t('mockInterview.recording.resume') : t('mockInterview.recording.pause')}
          >
            <RecordingIcon name={phase === 'paused' ? 'play' : 'pause'} />
            <span>{phase === 'paused' ? t('mockInterview.recording.resume') : t('mockInterview.recording.pause')}</span>
          </button>
        </>
      ) : (
        <button
          type="button"
          className={`mock-session__control mock-session__record-control${phase === 'requesting' || phase === 'finalizing' || phase === 'uploading' ? ' is-active' : ''}`}
          onClick={canStart ? () => void startRecording() : retryUpload}
          disabled={disabled || phase === 'requesting' || phase === 'finalizing' || phase === 'uploading' || (hasPendingUpload && phase !== 'upload-failed')}
          aria-label={phase === 'upload-failed' && hasPendingUpload
            ? t('mockInterview.recording.retry')
            : phase === 'upload-failed'
              ? t('mockInterview.recording.recordAgain')
              : t('mockInterview.recording.start')}
          title={phase === 'upload-failed' && hasPendingUpload
            ? t('mockInterview.recording.retry')
            : t('mockInterview.recording.startHint')}
        >
          <RecordingIcon name={phase === 'uploading' || phase === 'finalizing' ? 'pause' : 'record'} />
          <span>
            {phase === 'uploading'
              ? t('mockInterview.recording.uploading')
              : phase === 'finalizing'
                ? t('mockInterview.recording.finalizing')
                : phase === 'upload-failed' && hasPendingUpload
                  ? t('mockInterview.recording.retry')
                  : phase === 'upload-failed'
                    ? t('mockInterview.recording.recordAgain')
                  : t('mockInterview.recording.start')}
          </span>
        </button>
      )}
      {(isActive || phase === 'finalizing') && (
        <span className={`mock-session__recording-indicator ${statusClass}`} role="status" aria-live="polite">
          <i aria-hidden="true" />
          {t(phase === 'paused' ? 'mockInterview.recording.paused' : 'mockInterview.recording.recording')}
          <strong>{formatRecordingDuration(elapsedMs || elapsedNow())}</strong>
        </span>
      )}
      {statusMessage && !isActive && (
        <span className={`mock-session__recording-message ${statusClass}`} role="status" aria-live="polite">
          {statusMessage}
        </span>
      )}
      {errorMessage && (
        <span className="mock-session__recording-message is-error" role="alert">
          {errorMessage}
        </span>
      )}
    </div>
  )
}
