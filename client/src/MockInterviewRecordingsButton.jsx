import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { API_BASE_URL } from './api-base-url.js'
import { fetchWithAuth } from './auth-session.js'
import {
  getMockInterviewDashboardCache,
  readMockInterviewAuthToken,
  setMockInterviewDashboardCache,
} from './mock-interview-dashboard-cache.js'

export default function MockInterviewRecordingsButton({ t }) {
  const authToken = readMockInterviewAuthToken()
  const cachedRecordings = getMockInterviewDashboardCache(authToken)?.recordings
  const [recordingCount, setRecordingCount] = useState(
    () => (Array.isArray(cachedRecordings) ? cachedRecordings.length : null),
  )
  const [recordings, setRecordings] = useState(
    () => (Array.isArray(cachedRecordings) ? cachedRecordings : []),
  )
  const [refreshKey, setRefreshKey] = useState(0)
  const [errorMessage, setErrorMessage] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    let active = true

    const loadCount = async () => {
      try {
        const response = await fetchWithAuth(
          `${API_BASE_URL}/mock-interviews/recordings`,
          { signal: controller.signal },
          API_BASE_URL,
        )
        const body = await response.json().catch(() => null)
        if (!response.ok) {
          throw new Error(body?.message || body?.detail || t('mockInterview.recordings.loadError'))
        }
        if (active) {
          const savedRecordings = Array.isArray(body?.recordings) ? body.recordings : []
          setMockInterviewDashboardCache(authToken, { recordings: savedRecordings })
          setRecordings(savedRecordings)
          setRecordingCount(savedRecordings.length)
          setErrorMessage('')
        }
      } catch (loadError) {
        if (active && loadError?.name !== 'AbortError') {
          setErrorMessage(loadError?.message || t('mockInterview.recordings.loadError'))
        }
      }
    }

    void loadCount()
    const refreshCount = () => setRefreshKey((current) => current + 1)
    window.addEventListener('focus', refreshCount)
    return () => {
      active = false
      controller.abort()
      window.removeEventListener('focus', refreshCount)
    }
  }, [authToken, refreshKey, t])

  return (
    <Link
      className="mock-dashboard__recordings-toggle"
      to="/student/mock-interview/recordings"
      state={{ initialRecordings: recordingCount === null ? null : recordings }}
      aria-label={`${t('mockInterview.recordings.title')} ${recordingCount ?? ''}`.trim()}
      aria-busy={recordingCount === null}
      title={errorMessage || undefined}
    >
      <span className="mock-dashboard__recordings-toggle-icon" aria-hidden="true">
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <rect x="3" y="5" width="13" height="14" rx="2" />
          <path d="m16 10 5-3v10l-5-3" />
        </svg>
      </span>
      <span>{t('mockInterview.recordings.title')}</span>
      <span className="mock-dashboard__recordings-count">{recordingCount ?? '—'}</span>
    </Link>
  )
}
