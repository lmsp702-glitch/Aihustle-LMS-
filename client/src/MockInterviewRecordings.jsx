import { useEffect, useMemo, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { API_BASE_URL } from './api-base-url.js'
import { fetchWithAuth } from './auth-session.js'
import { useOptionalStudentLanguage } from './i18n/StudentLanguageContext.jsx'
import {
  getMockInterviewDashboardCache,
  readMockInterviewAuthToken,
  setMockInterviewDashboardCache,
} from './mock-interview-dashboard-cache.js'
import { MOCK_INTERVIEW_ROLE_TRANSLATION_KEYS } from './mock-interview-state.js'
import { formatRecordingDuration } from './mock-interview-recording.js'
import './MockInterviewRecordings.css'

const standardRoleFilters = [
  { id: 'frontend', translationKey: 'frontendRole' },
  { id: 'backend', translationKey: 'backendRole' },
  { id: 'full-stack', translationKey: 'fullStackRole' },
]

function RecordingIcon({ name, size = 18 }) {
  const paths = {
    arrowLeft: <path d="m15 18-6-6 6-6M9 12h12" />,
    video: <><rect x="3" y="5" width="13" height="14" rx="2" /><path d="m16 10 5-3v10l-5-3" /></>,
    search: <><circle cx="10.8" cy="10.8" r="6.8" /><path d="m16 16 5 5" /></>,
    calendar: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 10h18" /></>,
    clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
    play: <><circle cx="12" cy="12" r="9" /><path d="m10 8 6 4-6 4V8Z" /></>,
    download: <><path d="M12 3v12m-5-5 5 5 5-5" /><path d="M5 20h14" /></>,
    delete: <><path d="M3 6h18m-2 0-.9 14H5.9L5 6m4 0V4h6v2m-5 4v6m4-6v6" /></>,
    code: <path d="m8 8-4 4 4 4m8-8 4 4-4 4m-3-10-2 12" />,
    server: <><rect x="4" y="4" width="16" height="6" rx="1" /><rect x="4" y="14" width="16" height="6" rx="1" /><path d="M8 7h.01M8 17h.01" /></>,
    layers: <><path d="m12 3 9 5-9 5-9-5 9-5Z" /><path d="m3 12 9 5 9-5M3 16l9 5 9-5" /></>,
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  )
}

function classifyRole(value) {
  const role = String(value || '').toLowerCase()
  if (/front[\s-]*end/.test(role)) return 'frontend'
  if (/back[\s-]*end/.test(role)) return 'backend'
  if (/full[\s-]*stack/.test(role)) return 'full-stack'
  return 'other'
}

function getRoleName(recording, t) {
  const role = String(recording?.interviewRole || '').trim()
  if (!role) return t('mockInterview.recordings.unknownRole')
  const translationKey = MOCK_INTERVIEW_ROLE_TRANSLATION_KEYS[role]
  return translationKey ? t(translationKey) : role
}

function getRecordingTitle(recording, roleName, t) {
  const title = String(recording?.title || '').trim()
  return title || `${roleName} – ${t('mockInterview.recordings.mockInterviewTitle')}`
}

function formatRecordingDate(value, language) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat(language === 'fr' ? 'fr-FR' : 'en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date)
}

async function parseResponse(response) {
  const body = await response.json().catch(() => null)
  if (!response.ok) {
    throw new Error(body?.message || body?.detail || '')
  }
  return body
}

export default function MockInterviewRecordings() {
  const { language, t } = useOptionalStudentLanguage()
  const location = useLocation()
  const authToken = readMockInterviewAuthToken()
  const cachedRecordings = getMockInterviewDashboardCache(authToken)?.recordings
  const routeRecordings = location.state?.initialRecordings
  const hasRouteRecordings = Array.isArray(routeRecordings)
  const hasInitialRecordings = hasRouteRecordings || Array.isArray(cachedRecordings)
  const initialRecordings = Array.isArray(routeRecordings)
    ? routeRecordings
    : Array.isArray(cachedRecordings) ? cachedRecordings : []
  const [refreshKey, setRefreshKey] = useState(0)
  const [recordings, setRecordings] = useState(initialRecordings)
  const [loading, setLoading] = useState(!hasInitialRecordings)
  const [errorMessage, setErrorMessage] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [sortOrder, setSortOrder] = useState('newest')
  const [selectedRole, setSelectedRole] = useState('all')
  const [activePlayer, setActivePlayer] = useState(null)
  const [busyId, setBusyId] = useState('')
  const [hiddenThumbnails, setHiddenThumbnails] = useState({})

  useEffect(() => {
    const controller = new AbortController()
    let active = true
    const hasCachedRecordings = hasRouteRecordings
      || Array.isArray(getMockInterviewDashboardCache(authToken)?.recordings)
    if (!hasCachedRecordings) setLoading(true)
    setErrorMessage('')

    const loadRecordings = async () => {
      try {
        const response = await fetchWithAuth(
          `${API_BASE_URL}/mock-interviews/recordings`,
          { signal: controller.signal },
          API_BASE_URL,
        )
        const body = await parseResponse(response)
        if (active) {
          const savedRecordings = Array.isArray(body?.recordings) ? body.recordings : []
          setMockInterviewDashboardCache(authToken, { recordings: savedRecordings })
          setRecordings(savedRecordings)
        }
      } catch (loadError) {
        if (active && loadError?.name !== 'AbortError') {
          setErrorMessage(loadError?.message || t('mockInterview.recordings.loadError'))
        }
      } finally {
        if (active) setLoading(false)
      }
    }

    void loadRecordings()
    const refreshRecordings = () => setRefreshKey((current) => current + 1)
    window.addEventListener('focus', refreshRecordings)
    return () => {
      active = false
      controller.abort()
      window.removeEventListener('focus', refreshRecordings)
    }
  }, [authToken, hasRouteRecordings, refreshKey, t])

  const roleFilters = useMemo(() => {
    const filters = [
      {
        id: 'all',
        label: t('mockInterview.recordings.allRecords'),
        count: recordings.length,
      },
      ...standardRoleFilters.map((filter) => ({
        id: filter.id,
        label: t(`mockInterview.recordings.${filter.translationKey}`),
        count: recordings.filter((recording) => (
          classifyRole(recording.interviewRole) === filter.id
        )).length,
      })),
    ]
    const otherRoles = new Map()

    recordings.forEach((recording) => {
      const role = String(recording.interviewRole || t('mockInterview.recordings.unknownRole')).trim()
      if (classifyRole(role) === 'other') {
        const key = role.toLowerCase()
        const current = otherRoles.get(key)
        if (current) current.count += 1
        else otherRoles.set(key, { role, count: 1 })
      }
    })

    otherRoles.forEach(({ role, count }, key) => {
      const translationKey = MOCK_INTERVIEW_ROLE_TRANSLATION_KEYS[role]
      const roleName = translationKey ? t(translationKey) : role
      filters.push({
        id: `other:${key}`,
        label: `${roleName} ${t('mockInterview.recordings.roleSuffix')}`,
        count,
      })
    })
    return filters
  }, [recordings, t])

  const visibleRecordings = useMemo(() => {
    const query = searchQuery.trim().toLocaleLowerCase()
    return recordings
      .filter((recording) => {
        const role = String(recording.interviewRole || t('mockInterview.recordings.unknownRole')).trim()
        if (selectedRole === 'frontend' || selectedRole === 'backend' || selectedRole === 'full-stack') {
          if (classifyRole(role) !== selectedRole) return false
        } else if (selectedRole.startsWith('other:') && `other:${role.toLowerCase()}` !== selectedRole) {
          return false
        }
        if (!query) return true
        const roleName = getRoleName(recording, t)
        const title = getRecordingTitle(recording, roleName, t)
        return `${role} ${roleName} ${title}`.toLocaleLowerCase().includes(query)
      })
      .sort((first, second) => {
        const firstTime = new Date(first.recordingDateTime).getTime() || 0
        const secondTime = new Date(second.recordingDateTime).getTime() || 0
        return sortOrder === 'newest' ? secondTime - firstTime : firstTime - secondTime
      })
  }, [recordings, searchQuery, selectedRole, sortOrder, t])

  const requestFileUrl = async (recordingId, download = false) => {
    const downloadQuery = download ? '?download=true' : ''
    const response = await fetchWithAuth(
      `${API_BASE_URL}/mock-interviews/recordings/${encodeURIComponent(recordingId)}/file${downloadQuery}`,
      {},
      API_BASE_URL,
    )
    const body = await parseResponse(response)
    if (!body?.url) throw new Error(t('mockInterview.recordings.playbackError'))
    return body.url
  }

  const handlePlay = async (recordingId) => {
    setActivePlayer({ id: recordingId, status: 'loading', url: '' })
    setErrorMessage('')
    try {
      const url = await requestFileUrl(recordingId)
      setActivePlayer({ id: recordingId, status: 'ready', url })
    } catch (playError) {
      setActivePlayer({ id: recordingId, status: 'error', url: '' })
      setErrorMessage(playError?.message || t('mockInterview.recordings.playbackError'))
    }
  }

  const handleDownload = async (recordingId) => {
    setBusyId(recordingId)
    setErrorMessage('')
    try {
      const url = await requestFileUrl(recordingId, true)
      const link = document.createElement('a')
      link.href = url
      link.rel = 'noopener'
      document.body.appendChild(link)
      link.click()
      link.remove()
    } catch (downloadError) {
      setErrorMessage(downloadError?.message || t('mockInterview.recordings.downloadError'))
    } finally {
      setBusyId('')
    }
  }

  const handleDelete = async (recordingId) => {
    if (!window.confirm(t('mockInterview.recordings.confirmDelete'))) return
    setBusyId(recordingId)
    setErrorMessage('')
    try {
      const response = await fetchWithAuth(
        `${API_BASE_URL}/mock-interviews/recordings/${encodeURIComponent(recordingId)}`,
        { method: 'DELETE' },
        API_BASE_URL,
      )
      await parseResponse(response)
      setRecordings((current) => current.filter((recording) => recording.recordingId !== recordingId))
      const cached = getMockInterviewDashboardCache(authToken)?.recordings
      if (Array.isArray(cached)) {
        setMockInterviewDashboardCache(authToken, {
          recordings: cached.filter((recording) => recording.recordingId !== recordingId),
        })
      }
      if (activePlayer?.id === recordingId) setActivePlayer(null)
    } catch (deleteError) {
      setErrorMessage(deleteError?.message || t('mockInterview.recordings.deleteError'))
    } finally {
      setBusyId('')
    }
  }

  return (
    <div className="mock-recordings-page">
      <header className="mock-recordings-header">
        <div className="mock-recordings-heading">
          <Link
            className="mock-recordings-back"
            to="/student/mock-interview"
            aria-label={t('mockInterview.recordings.backToDashboard')}
            title={t('mockInterview.recordings.backToDashboard')}
          >
            <RecordingIcon name="arrowLeft" size={22} />
          </Link>
          <span className="mock-recordings-heading-icon"><RecordingIcon name="video" size={29} /></span>
          <div>
            <h1>{t('mockInterview.recordings.pageTitle')}</h1>
            <p>{t('mockInterview.recordings.pageSubtitle')}</p>
          </div>
        </div>
        <div className="mock-recordings-controls">
          <label className="mock-recordings-search">
            <RecordingIcon name="search" size={19} />
            <input
              type="search"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder={t('mockInterview.recordings.searchPlaceholder')}
              aria-label={t('mockInterview.recordings.searchPlaceholder')}
            />
          </label>
          <label className="mock-recordings-sort">
            <span className="mock-recordings-visually-hidden">{t('mockInterview.recordings.sortLabel')}</span>
            <select value={sortOrder} onChange={(event) => setSortOrder(event.target.value)}>
              <option value="newest">{t('mockInterview.recordings.sortNewest')}</option>
              <option value="oldest">{t('mockInterview.recordings.sortOldest')}</option>
            </select>
          </label>
        </div>
      </header>

      <nav className="mock-recordings-filters" aria-label={t('mockInterview.recordings.filtersLabel')}>
        {roleFilters.map((filter) => (
          <button
            className={`mock-recordings-filter${selectedRole === filter.id ? ' is-selected' : ''}`}
            key={filter.id}
            type="button"
            aria-pressed={selectedRole === filter.id}
            onClick={() => setSelectedRole(filter.id)}
          >
            <span>{filter.label}</span>
            <span className="mock-recordings-filter-count">{filter.count}</span>
          </button>
        ))}
      </nav>

      <section className="mock-recordings-list" aria-label={t('mockInterview.recordings.listLabel')}>
        {loading && (
          <div className="mock-recordings-skeletons" role="status" aria-label={t('mockInterview.recordings.loading')}>
            {[0, 1, 2].map((item) => (
              <div className="mock-recordings-skeleton" key={item} aria-hidden="true">
                <span className="mock-recordings-skeleton-thumb" />
                <span className="mock-recordings-skeleton-copy">
                  <span />
                  <span />
                </span>
                <span className="mock-recordings-skeleton-badge" />
                <span className="mock-recordings-skeleton-actions" />
              </div>
            ))}
          </div>
        )}
        {errorMessage && <p className="mock-recordings-error" role="alert">{errorMessage}</p>}
        {!loading && !errorMessage && recordings.length === 0 && (
          <p className="mock-recordings-state">{t('mockInterview.recordings.empty')}</p>
        )}
        {!loading && recordings.length > 0 && visibleRecordings.length === 0 && (
          <p className="mock-recordings-state">{t('mockInterview.recordings.noSearchResults')}</p>
        )}
        {visibleRecordings.map((recording) => {
          const roleName = getRoleName(recording, t)
          const category = classifyRole(recording.interviewRole)
          const badgeLabel = category === 'other'
            ? `${roleName} ${t('mockInterview.recordings.roleSuffix')}`
            : t(`mockInterview.recordings.${category === 'full-stack' ? 'fullStackRole' : `${category}Role`}`)
          const title = getRecordingTitle(recording, roleName, t)
          const isComplete = recording.uploadStatus === 'complete'
          const player = activePlayer?.id === recording.recordingId ? activePlayer : null

          return (
            <article className="mock-recordings-card" key={recording.recordingId}>
              <div className="mock-recordings-card-main">
                <button
                  className="mock-recordings-thumbnail"
                  type="button"
                  onClick={() => void handlePlay(recording.recordingId)}
                  disabled={!isComplete || busyId === recording.recordingId || player?.status === 'loading'}
                  aria-label={t('mockInterview.recordings.play')}
                >
                  {recording.thumbnailUrl && !hiddenThumbnails[recording.recordingId] ? (
                    <img
                      src={recording.thumbnailUrl}
                      alt=""
                      loading="lazy"
                      onError={() => setHiddenThumbnails((current) => ({
                        ...current,
                        [recording.recordingId]: true,
                      }))}
                    />
                  ) : (
                    <span className="mock-recordings-thumbnail-fallback">
                      <RecordingIcon name="video" size={30} />
                    </span>
                  )}
                  <span className="mock-recordings-thumbnail-play">
                    {player?.status === 'loading'
                      ? <span className="mock-recordings-spinner" aria-hidden="true" />
                      : <RecordingIcon name="play" size={24} />}
                  </span>
                  <span className="mock-recordings-thumbnail-duration">
                    {formatRecordingDuration(recording.durationMs || 0)}
                  </span>
                </button>

                <div className="mock-recordings-card-info">
                  <h2>{title}</h2>
                  <div className="mock-recordings-metadata">
                    <span><RecordingIcon name="calendar" size={18} />{formatRecordingDate(recording.recordingDateTime, language)}</span>
                    <span><RecordingIcon name="clock" size={18} />{formatRecordingDuration(recording.durationMs || 0)}</span>
                  </div>
                  {!isComplete && (
                    <span className="mock-recordings-upload-failed">{t('mockInterview.recordings.uploadFailed')}</span>
                  )}
                </div>

                <span className={`mock-recordings-role-badge mock-recordings-role-badge--${category}`}>
                  {category === 'frontend' && <RecordingIcon name="code" size={17} />}
                  {category === 'backend' && <RecordingIcon name="server" size={17} />}
                  {category === 'full-stack' && <RecordingIcon name="layers" size={17} />}
                  {badgeLabel}
                </span>

                <div className="mock-recordings-actions">
                  <button
                    className="mock-recordings-action"
                    type="button"
                    onClick={() => void handlePlay(recording.recordingId)}
                    disabled={!isComplete || busyId === recording.recordingId || player?.status === 'loading'}
                    aria-label={t('mockInterview.recordings.play')}
                  >
                    {player?.status === 'loading'
                      ? <span className="mock-recordings-spinner" aria-hidden="true" />
                      : <RecordingIcon name="play" size={17} />}
                    <span>{t('mockInterview.recordings.playButton')}</span>
                  </button>
                  <button
                    className="mock-recordings-action"
                    type="button"
                    onClick={() => void handleDownload(recording.recordingId)}
                    disabled={!isComplete || busyId === recording.recordingId}
                    aria-label={t('mockInterview.recordings.download')}
                  >
                    <RecordingIcon name="download" size={17} />
                    <span>{t('mockInterview.recordings.downloadButton')}</span>
                  </button>
                  <button
                    className="mock-recordings-delete"
                    type="button"
                    onClick={() => void handleDelete(recording.recordingId)}
                    disabled={busyId === recording.recordingId}
                    aria-label={t('mockInterview.recordings.delete')}
                  >
                    <RecordingIcon name="delete" size={18} />
                  </button>
                </div>
              </div>
              {player?.status === 'ready' && (
                <video
                  className="mock-recordings-player"
                  controls
                  preload="metadata"
                  src={player.url}
                  onError={() => {
                    setActivePlayer({ id: recording.recordingId, status: 'error', url: '' })
                    setErrorMessage(t('mockInterview.recordings.playbackError'))
                  }}
                >
                  {t('mockInterview.recordings.videoUnsupported')}
                </video>
              )}
            </article>
          )
        })}
      </section>
    </div>
  )
}
