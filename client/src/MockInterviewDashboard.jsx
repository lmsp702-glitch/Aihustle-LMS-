import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { API_BASE_URL } from './api-base-url.js'
import { fetchWithAuth, isInvalidSessionResponse } from './auth-session.js'
import { useOptionalStudentLanguage } from './i18n/StudentLanguageContext.jsx'
import {
  getMockInterviewDashboardCache,
  readMockInterviewAuthToken,
  setMockInterviewDashboardCache,
} from './mock-interview-dashboard-cache.js'
import MockInterviewRecordingsButton from './MockInterviewRecordingsButton.jsx'
import './MockInterviewDashboard.css'

function MockIcon({ name, size = 20 }) {
  const paths = {
    spark: <><path d="m12 2 1.7 5.3L19 9l-5.3 1.7L12 16l-1.7-5.3L5 9l5.3-1.7L12 2Z" /><path d="m5 14 .8 2.2L8 17l-2.2.8L5 20l-.8-2.2L2 17l2.2-.8L5 14Z" /></>,
    chart: <><path d="M4 20V10h4v10M10 20V4h4v16M16 20v-7h4v7" /></>,
    target: <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1" /></>,
    trend: <><path d="m3 17 6-6 4 4 8-9" /><path d="M15 6h6v6" /></>,
    calendar: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 10h18" /></>,
    trophy: <><path d="M8 4h8v5a4 4 0 0 1-8 0V4Z" /><path d="M8 6H4v2a4 4 0 0 0 4 4M16 6h4v2a4 4 0 0 1-4 4M12 13v4M8 21h8M10 17h4" /></>,
    clipboard: <><rect x="5" y="4" width="14" height="17" rx="2" /><path d="M9 4V2h6v2M9 9l2 2 4-4M9 15l2 2 4-4" /></>,
    play: <><circle cx="12" cy="12" r="9" /><path d="m10 8 6 4-6 4V8Z" /></>,
    mic: <><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3M9 21h6" /></>,
    arrow: <><path d="M5 12h14M14 7l5 5-5 5" /></>,
  }

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[name]}
    </svg>
  )
}

function InterviewerIllustration() {
  return (
    <div className="mock-interview__illustration" aria-hidden="true">
      <svg viewBox="0 0 290 245" role="presentation">
        <rect x="42" y="25" width="207" height="151" rx="9" fill="#84aca2" />
        <rect x="48" y="31" width="195" height="139" rx="5" fill="#dfece8" />
        <rect x="56" y="39" width="179" height="123" rx="3" fill="#f7f7f0" />
        <ellipse cx="145" cy="104" rx="38" ry="43" fill="#edc9a3" />
        <path d="M107 101c0-34 16-53 39-53 23 0 39 18 39 52-9-8-15-18-19-31-16 15-38 23-59 22v10Z" fill="#493a28" />
        <path d="M106 98c-5 3-8 10-5 17 2 7 8 9 13 6l-8-23ZM183 98c5 3 8 10 5 17-2 7-8 9-13 6l8-23Z" fill="#edc9a3" />
        <circle cx="131" cy="103" r="2" fill="#5b4938" />
        <circle cx="159" cy="103" r="2" fill="#5b4938" />
        <path d="M140 119c3 3 7 3 10 0" fill="none" stroke="#9b6555" strokeWidth="2" strokeLinecap="round" />
        <path d="M112 141c13-12 22-16 33-16 12 0 22 5 34 16l15 42H97l15-42Z" fill="#244d45" />
        <path d="M129 129c4 8 10 13 16 13 7 0 13-5 17-13l-7 31h-20l-6-31Z" fill="#f9faf6" />
        <path d="M99 181h93v16H99z" fill="#739a91" />
        <rect x="27" y="190" width="238" height="15" rx="7" fill="#9db7ae" />
        <rect x="40" y="205" width="211" height="6" rx="3" fill="#7b9891" />
        <rect x="14" y="119" width="79" height="37" rx="8" fill="#f3f7f2" stroke="#bfd1ca" />
        <path d="M23 137h10l4-9 6 19 5-14 5 9h12l4-7 4 7h10" fill="none" stroke="#4d9a87" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </div>
  )
}

const featureHighlights = [
  { key: 'mockInterview.dashboard.features.realisticQuestions', icon: 'spark' },
  { key: 'mockInterview.dashboard.features.aiFeedback', icon: 'chart' },
  { key: 'mockInterview.dashboard.features.skillGapAnalysis', icon: 'target' },
  { key: 'mockInterview.dashboard.features.trackImprovement', icon: 'trend' },
]

const steps = [
  'mockInterview.dashboard.howSteps.setup',
  'mockInterview.dashboard.howSteps.take',
  'mockInterview.dashboard.howSteps.feedback',
]

export default function MockInterviewDashboard() {
  const { t } = useOptionalStudentLanguage()
  const authToken = readMockInterviewAuthToken()
  const cachedInterviews = getMockInterviewDashboardCache(authToken)?.interviews
  const hasCachedInterviews = Array.isArray(cachedInterviews)
  const [interviews, setInterviews] = useState(() => (
    hasCachedInterviews ? cachedInterviews : []
  ))
  const [isLoading, setIsLoading] = useState(() => !hasCachedInterviews)
  const [historyError, setHistoryError] = useState('')

  useEffect(() => {
    let active = true
    const hasCachedHistory = Array.isArray(
      getMockInterviewDashboardCache(authToken)?.interviews,
    )
    if (!hasCachedHistory) setIsLoading(true)
    setHistoryError('')

    async function loadHistory() {
      if (!authToken) {
        if (active) {
          setHistoryError(t('mockInterview.dashboard.historyError'))
          setIsLoading(false)
        }
        return
      }

      try {
        const response = await fetchWithAuth(
          `${API_BASE_URL}/mock-interviews/sessions`,
          {
            headers: { Authorization: `Bearer ${authToken}` },
          },
          API_BASE_URL,
          authToken,
        )
        const result = await response.json().catch(() => ({}))
        if (isInvalidSessionResponse(response, result)) {
          throw new Error(t('mockInterview.dashboard.historyError'))
        }
        if (!response.ok || !Array.isArray(result.interviews)) {
          throw new Error(result.message || t('mockInterview.dashboard.historyError'))
        }
        setMockInterviewDashboardCache(authToken, { interviews: result.interviews })
        if (active) setInterviews(result.interviews)
      } catch (error) {
        if (active && error?.name !== 'AbortError') {
          setHistoryError(
            error instanceof Error && error.message
              ? error.message
              : t('mockInterview.dashboard.historyError'),
          )
        }
      } finally {
        if (active) setIsLoading(false)
      }
    }

    loadHistory()
    return () => {
      active = false
    }
  }, [authToken, t])

  const completedScores = interviews
    .filter((interview) => interview.status === 'completed' && Number.isFinite(interview.overallScore))
    .map((interview) => interview.overallScore)
  const completedInterviewCount = interviews.filter((interview) => interview.status === 'completed').length
  const statistics = [
    { key: 'mockInterview.dashboard.stats.interviewsTaken', value: String(completedInterviewCount), icon: 'calendar' },
    {
      key: 'mockInterview.dashboard.stats.averageScore',
      value: completedScores.length
        ? `${Math.round(completedScores.reduce((total, score) => total + score, 0) / completedScores.length)}%`
        : '—',
      icon: 'chart',
    },
    {
      key: 'mockInterview.dashboard.stats.bestScore',
      value: completedScores.length ? `${Math.max(...completedScores)}%` : '—',
      icon: 'trophy',
    },
    {
      key: 'mockInterview.dashboard.stats.improvement',
      value: completedScores.length > 1
        ? `${completedScores[0] - completedScores[completedScores.length - 1] > 0 ? '+' : ''}${completedScores[0] - completedScores[completedScores.length - 1]}%`
        : '—',
      icon: 'target',
    },
  ]

  function formatDate(value) {
    if (!value) return t('mockInterview.dashboard.unknownDate')
    const date = new Date(value)
    if (Number.isNaN(date.getTime())) return t('mockInterview.dashboard.unknownDate')
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(date)
  }

  function formatDuration(seconds) {
    if (!Number.isFinite(seconds)) return t('mockInterview.dashboard.durationUnavailable')
    const minutes = Math.max(1, Math.round(seconds / 60))
    return t('mockInterview.dashboard.durationMinutes', { minutes })
  }

  function statusLabel(status) {
    const statusKey = {
      completed: 'completedStatus',
      in_progress: 'inProgressStatus',
      ready: 'notStartedStatus',
    }[status] || 'notStartedStatus'
    return t(`mockInterview.dashboard.${statusKey}`)
  }

  return (
    <div className="mock-interview">
      <section className="mock-interview__hero" aria-labelledby="mock-interview-title">
        <div className="mock-interview__hero-copy">
          <span className="mock-interview__eyebrow">{t('mockInterview.dashboard.eyebrow')}</span>
          <h1 id="mock-interview-title">{t('mockInterview.dashboard.title')}</h1>
          <p>{t('mockInterview.dashboard.subtitle')}</p>
          <div className="mock-interview__features">
            {featureHighlights.map((feature) => (
              <div className="mock-interview__feature" key={feature.key}>
                <span><MockIcon name={feature.icon} size={24} /></span>
                <strong>{t(feature.key)}</strong>
              </div>
            ))}
          </div>
          <Link className="mock-interview__start mock-interview__start--hero" to="/student/mock-interview/setup">
            <MockIcon name="mic" size={18} />
            <span>{t('mockInterview.dashboard.startButton')}</span>
            <MockIcon name="arrow" size={18} />
          </Link>
        </div>
        <InterviewerIllustration />
      </section>

      <section className="mock-interview__stats" aria-label={t('mockInterview.dashboard.statsAria')}>
        {statistics.map((stat) => (
          <article className="mock-interview__stat" key={stat.key}>
            <span className="mock-interview__stat-icon"><MockIcon name={stat.icon} size={22} /></span>
            <div>
              <span>{t(stat.key)}</span>
              <strong>{stat.value}</strong>
            </div>
          </article>
        ))}
      </section>

      <div className="mock-interview__lower">
        <section className="mock-interview__panel mock-interview__recent" aria-labelledby="recent-interviews-title">
          <div className="mock-interview__recent-header">
            <div className="mock-interview__panel-title">
              <MockIcon name="clipboard" size={21} />
              <h2 id="recent-interviews-title">{t('mockInterview.dashboard.recentTitle')}</h2>
            </div>
            <MockInterviewRecordingsButton t={t} />
          </div>
          {isLoading && (
            <p className="mock-interview__history-state" role="status">{t('mockInterview.dashboard.historyLoading')}</p>
          )}
          {historyError && (
            <p className="mock-interview__history-state is-error" role="alert">{historyError}</p>
          )}
          {!isLoading && !historyError && interviews.length === 0 && (
            <div className="mock-interview__empty">
              <div className="mock-interview__empty-art" aria-hidden="true">
                <MockIcon name="clipboard" size={48} />
                <span>✓</span>
              </div>
              <h3>{t('mockInterview.dashboard.emptyTitle')}</h3>
              <p>{t('mockInterview.dashboard.emptyDescription')}</p>
            </div>
          )}
          {interviews.length > 0 && (
            <ul className="mock-interview__history">
              {interviews.map((interview) => (
                <li key={interview.sessionId}>
                  <Link to={`/student/mock-interview/session?sessionId=${encodeURIComponent(interview.sessionId)}`}>
                    <span className="mock-interview__history-main">
                      <strong>{interview.jobRole || t('mockInterview.dashboard.unknownRole')}</strong>
                      <small>
                        {t(`mockInterview.categories.${interview.interviewType}`, undefined, interview.interviewType)}
                        {' · '}
                        {formatDate(interview.createdAt)}
                      </small>
                    </span>
                    <span className="mock-interview__history-meta">
                      <small>{formatDuration(interview.durationSeconds)}</small>
                      <small>{statusLabel(interview.status)}</small>
                      {Number.isFinite(interview.overallScore) && <strong>{interview.overallScore}%</strong>}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="mock-interview__panel mock-interview__how" aria-labelledby="how-it-works-title">
          <div className="mock-interview__panel-title">
            <MockIcon name="play" size={21} />
            <h2 id="how-it-works-title">{t('mockInterview.dashboard.howItWorksTitle')}</h2>
          </div>
          <ol>
            {steps.map((stepKey, index) => (
              <li key={stepKey}>
                <span>{index + 1}</span>
                <p>{t(stepKey)}</p>
              </li>
            ))}
          </ol>
        </section>
      </div>
    </div>
  )
}
