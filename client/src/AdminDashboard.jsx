import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { API_BASE_URL } from './api-base-url.js'
import { fetchWithAuth, isInvalidSessionResponse } from './auth-session.js'
import { readStudentFile } from './student-file.js'
import AdminSupport from './AdminSupport.jsx'
import NotificationFeed from './NotificationFeed.jsx'
import AdminProfilePage from './AdminProfilePage.jsx'
import {
  ADMIN_SIDEBAR_AUTO_CLOSE_MS,
  createSidebarAutoCloseController,
} from './admin-sidebar-timer.js'
import './AdminDashboard.css'
import './AdminPageConsistency.css'

const MemoizedCollegesManagement = React.memo(React.lazy(() => (
  import('./AdminDataViews.jsx').then((module) => ({ default: module.CollegesManagement }))
)))
const MemoizedEnrollmentManagement = React.memo(React.lazy(() => (
  import('./AdminDataViews.jsx').then((module) => ({ default: module.EnrollmentManagement }))
)))
const MemoizedAdminCourseManagement = React.memo(React.lazy(() => import('./AdminCourseManagement.jsx')))
const MemoizedAdminAssignmentReviews = React.memo(React.lazy(() => import('./AdminAssignmentReviews.jsx')))
const MemoizedIndependentStudentApprovals = React.memo(React.lazy(() => import('./IndependentStudentApprovals.jsx')))
const MemoizedAdminProgressReports = React.memo(React.lazy(() => import('./AdminProgressReports.jsx')))
const MemoizedAdminFeedback = React.memo(React.lazy(() => import('./AdminFeedback.jsx')))
const MemoizedAdminSupport = React.memo(AdminSupport)
const MemoizedNotificationFeed = React.memo(NotificationFeed)
const MemoizedAdminSettingsPage = React.memo(React.lazy(() => import('./AdminSettingsPage.jsx')))
const MemoizedAdminProfilePage = React.memo(AdminProfilePage)

function AdminSectionFallback() {
  return <div className="admin-loading" role="status">Loading admin section…</div>
}

const navigation = [
  { id: 'overview', label: 'Overview', group: 'WORKSPACE', icon: '◫' },
  { id: 'students', label: 'Students', group: 'USER MANAGEMENT', icon: '♙' },
  { id: 'independent-approvals', label: 'Student Approval', icon: '✓' },
  { id: 'colleges', label: 'Colleges', icon: '▦' },
  { id: 'courses', label: 'Courses', group: 'COURSE MANAGEMENT', icon: '▤' },
  { id: 'assignment-reviews', label: 'Assignment Reviews', icon: '✓' },
  { id: 'enrollments', label: 'Enrollments', icon: '⇄' },
  { id: 'reports', label: 'Reports & Analytics', icon: '⌁' },
  { id: 'feedback', label: 'Feedback', group: 'COMMUNICATION & SUPPORT', icon: '☷' },
  { id: 'complaints', label: 'Complaints', icon: '▣' },
  { id: 'settings', label: 'Settings', group: 'SYSTEM', icon: '⚙' },
]

function AdminNavigationIcon({ name }) {
  const paths = {
    overview: <><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></>,
    students: <><circle cx="9" cy="8" r="3" /><path d="M3.5 20a5.5 5.5 0 0 1 11 0m2-9a3 3 0 1 0-1-5.8M17 14a5 5 0 0 1 4 5v1h-3" /></>,
    'independent-approvals': <><path d="M8 3h8l1 3h3v15H4V6h3z" /><path d="m8 13 2.5 2.5L16 10" /></>,
    colleges: <><path d="m3 9 9-5 9 5M5 10v9m4-9v9m6-9v9m4-9v9M3 21h18M2 10h20" /></>,
    courses: <><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v17H6.5A2.5 2.5 0 0 0 4 22z" /><path d="M4 5.5v16M8 7h8m-8 4h8" /></>,
    'assignment-reviews': <><path d="M7 3h7l4 4v14H7z" /><path d="M14 3v5h5m-9 4h5m-5 4h5" /><path d="m9 19 2 2 4-4" /></>,
    enrollments: <><path d="M5 8h13m0 0-3-3m3 3-3 3M19 16H6m0 0 3-3m-3 3 3 3" /></>,
    reports: <><path d="M3 20V4m0 16h18" /><path d="m6 15 4-4 3 3 6-7m-4 0h4v4" /></>,
    notifications: <><path d="M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9m-8 12a2 2 0 0 0 4 0" /></>,
    feedback: <><path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5 8 8 0 0 1-3.5-.8L4 20l1.5-4A7.5 7.5 0 1 1 20 11.5Z" /><path d="M8 11h.01M12 11h.01M16 11h.01" /></>,
    complaints: <><path d="M7 3h7l4 4v14H7z" /><path d="M14 3v5h5m-9 4h5m-5 4h5" /></>,
    settings: <><circle cx="12" cy="12" r="3" /><path d="m19.4 15 .1.1 1.4 1.1-1.4 2.4-1.8-.6a8 8 0 0 1-1.7 1l-.3 1.9h-2.8l-.3-1.9a8 8 0 0 1-1.7-1l-1.8.6-1.4-2.4 1.4-1.1a7 7 0 0 1 0-2l-1.4-1.1 1.4-2.4 1.8.6a8 8 0 0 1 1.7-1l.3-1.9h2.8l.3 1.9a8 8 0 0 1 1.7 1l1.8-.6 1.4 2.4-1.4 1.1a7 7 0 0 1 0 2Z" transform="translate(-1 -1)" /></>,
  }
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[name] || paths.overview}
    </svg>
  )
}

const administrativeActions = [
  {
    view: 'overview',
    title: 'Review dashboard overview',
    description: 'View platform totals and recent administrative activity.',
    keywords: 'overview dashboard statistics activity',
  },
  {
    view: 'students',
    title: 'Import college students',
    description: 'Import college student records from a CSV file.',
    keywords: 'student import college csv',
  },
  {
    view: 'independent-approvals',
    title: 'Review Hustler applications',
    description: 'Approve or reject Hustler account applications.',
    keywords: 'Hustler student approval pending applications',
  },
  {
    view: 'colleges',
    title: 'Manage colleges and Sub-Admins',
    description: 'Create colleges and manage college administration.',
    keywords: 'college create sub-admin administrator',
  },
  {
    view: 'courses',
    title: 'Manage course creation and deadlines',
    description: 'Create courses and manage course content and due dates.',
    keywords: 'course creation tasks deadlines assignments',
  },
  {
    view: 'enrollments',
    title: 'Review course enrollments',
    description: 'Review current student-course enrollment records.',
    keywords: 'enrollment review student course',
  },
  {
    view: 'reports',
    title: 'Export student and college reports',
    description: 'Open reporting tools for colleges and students.',
    keywords: 'report export analytics',
  },
  {
    view: 'notifications',
    title: 'Open notifications',
    description: 'View the dashboard notifications section.',
    keywords: 'notification alerts',
  },
  {
    view: 'feedback',
    title: 'Review feedback',
    description: 'Open the feedback section.',
    keywords: 'feedback',
  },
  {
    view: 'settings',
    title: 'Open administrator settings',
    description: 'Open the administrator settings section.',
    keywords: 'settings administrator profile',
  },
]

const reportColumns = [
  ['recordType', 'Record type'],
  ['studentId', 'Student ID'],
  ['studentName', 'Student name'],
  ['studentEmail', 'Student email'],
  ['studentType', 'Student type'],
  ['studentStatus', 'Student status'],
  ['registeredAt', 'Registration date'],
  ['collegeId', 'College ID'],
  ['collegeName', 'College name'],
  ['collegeCode', 'College code'],
  ['courseId', 'Course ID'],
  ['courseTitle', 'Course'],
  ['enrollmentStatus', 'Enrollment status'],
  ['enrolledAt', 'Enrollment date'],
  ['collegeStatus', 'College status'],
  ['contactName', 'College contact'],
  ['contactEmail', 'College contact email'],
  ['contactPhone', 'College contact phone'],
  ['totalCollegeStudents', 'College students'],
  ['totalSubAdmins', 'Sub-Admins'],
  ['totalEnrollments', 'College enrollments'],
]

async function dashboardFetch(url, options = {}) {
  const storedAuth = sessionStorage.getItem('lms.auth')
  const auth = storedAuth ? JSON.parse(storedAuth) : null
  return fetchWithAuth(url, options, API_BASE_URL, auth?.token)
}

async function readResponse(response, onLogout) {
  const text = await response.text()
  let body
  try {
    body = text ? JSON.parse(text) : {}
  } catch {
    throw new Error('The server returned an invalid response.')
  }
  if (isInvalidSessionResponse(response, body)) onLogout()
  if (!response.ok) {
    throw new Error(body.message || 'The request could not be completed.')
  }
  return body
}

const ADMIN_TAB_CACHE_TTL_MS = 60_000
const adminTabCache = new Map()

function getAdminTabCache(key) {
  const entry = adminTabCache.get(key)
  if (!entry) return undefined
  if (Date.now() - entry.cachedAt > ADMIN_TAB_CACHE_TTL_MS) {
    adminTabCache.delete(key)
    return undefined
  }
  return entry.value
}

function setAdminTabCache(key, value) {
  adminTabCache.set(key, { value, cachedAt: Date.now() })
}

function formatDate(value) {
  if (!value) return 'Date unavailable'
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? 'Date unavailable'
    : new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }).format(date)
}

function formatDateTime(value) {
  if (!value) return 'Date unavailable'
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? 'Date unavailable'
    : new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
    }).format(date)
}

function StatusBadge({ status }) {
  const normalizedStatus = String(status || 'unknown').toLowerCase()
  const badgeStatus = ['invitation_pending', 'pending approval'].includes(normalizedStatus)
    ? 'pending'
    : normalizedStatus
  const label = {
    'pending approval': 'Pending Approval',
    invitation_pending: 'Pending',
    pending: 'Pending',
    approved: 'Approved',
    rejected: 'Rejected',
  }[normalizedStatus] || normalizedStatus.replaceAll('_', ' ')
  return <span className={`admin-status admin-status--${badgeStatus}`}>{label}</span>
}

function EmptyState({ title, children }) {
  return (
    <div className="admin-empty">
      <span className="admin-empty__mark" aria-hidden="true">—</span>
      <strong>{title}</strong>
      <p>{children}</p>
    </div>
  )
}

function MetricCard({ label, value, icon, tone }) {
  return (
    <article className="admin-metric">
      <div className={`admin-metric__icon admin-metric__icon--${tone}`} aria-hidden="true">{icon}</div>
      <p>{label}</p>
      <strong>{value ?? '—'}</strong>
      <svg className="admin-metric__trend" viewBox="0 0 76 42" aria-hidden="true">
        <path d="M3 31h15l9 7 17-18h12L73 3" />
        <path d="M64 3h9v9" />
      </svg>
    </article>
  )
}

function getEngagementPoints(records, period) {
  const countsByPeriod = new Map(records.map(({ date, count }) => [date, count]))
  const now = new Date()
  now.setUTCHours(0, 0, 0, 0)
  const isMonthly = period === '3m' || period === '6m'
  const length = period === '7d' ? 7 : period === '30d' ? 30 : period === '3m' ? 3 : 6

  return Array.from({ length }, (_, index) => {
    if (isMonthly) {
      const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - length + 1 + index, 1))
      const key = month.toISOString().slice(0, 7)
      return {
        date: key,
        label: new Intl.DateTimeFormat(undefined, { month: 'short', timeZone: 'UTC' }).format(month),
        count: countsByPeriod.get(key) || 0,
      }
    }

    const date = new Date(now)
    date.setUTCDate(now.getUTCDate() - length + 1 + index)
    const key = date.toISOString().slice(0, 10)
    return {
      date: key,
      label: new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(date),
      count: countsByPeriod.get(key) || 0,
    }
  })
}

function createSmoothLinePath(points) {
  if (!points.length) return ''
  return points.slice(1).reduce((path, point, index) => {
    const previous = points[index]
    const beforePrevious = points[Math.max(0, index - 1)]
    const next = points[Math.min(points.length - 1, index + 2)]
    const span = point.x - previous.x
    const controlOneY = previous.y + ((point.y - beforePrevious.y) / 6)
    const controlTwoY = point.y - ((next.y - previous.y) / 6)
    return `${path} C ${previous.x + span / 3} ${controlOneY}, ${point.x - span / 3} ${controlTwoY}, ${point.x} ${point.y}`
  }, `M ${points[0].x} ${points[0].y}`)
}

function EngagementChart({ engagement, period }) {
  const points = getEngagementPoints(engagement, period)
  const maxCount = Math.max(0, ...points.map(({ count }) => count))
  const maxValue = Math.max(4, Math.ceil(maxCount / 4) * 4)
  const chart = { left: 48, right: 670, top: 16, bottom: 188 }
  const plottedPoints = points.map((point, index) => ({
    ...point,
    x: chart.left + (index / Math.max(1, points.length - 1)) * (chart.right - chart.left),
    y: chart.bottom - (point.count / maxValue) * (chart.bottom - chart.top),
  }))
  const linePath = createSmoothLinePath(plottedPoints)
  const areaPath = `${linePath} L ${chart.right} ${chart.bottom} L ${chart.left} ${chart.bottom} Z`
  const tickCount = Math.min(points.length, period === '7d' ? 7 : period === '30d' ? 6 : points.length)
  const xTickIndexes = Array.from({ length: tickCount }, (_, index) => (
    Math.round(index * (points.length - 1) / Math.max(1, tickCount - 1))
  ))
  const periodLabel = { '7d': 'last 7 days', '30d': 'last 30 days', '3m': 'last 3 months', '6m': 'last 6 months' }[period]

  return (
    <div className="admin-engagement-chart">
      <svg
        className="admin-engagement-chart__svg"
        viewBox="0 0 680 238"
        role="img"
        aria-label={`Enrollments over the ${periodLabel}`}
      >
        <defs>
          <linearGradient id="admin-engagement-fill" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" className="admin-engagement-chart__gradient-start" />
            <stop offset="100%" className="admin-engagement-chart__gradient-end" />
          </linearGradient>
        </defs>
        {[0, 1, 2, 3, 4].map((step) => {
          const value = (maxValue / 4) * step
          const y = chart.bottom - (step / 4) * (chart.bottom - chart.top)
          return (
            <g key={step}>
              <line x1={chart.left} x2={chart.right} y1={y} y2={y} className="admin-chart-gridline" />
              <text x={chart.left - 10} y={y + 3} textAnchor="end" className="admin-engagement-chart__axis-label">
                {value}
              </text>
            </g>
          )
        })}
        <text
          className="admin-engagement-chart__axis-title"
          transform="translate(12 116) rotate(-90)"
          textAnchor="middle"
        >Enrollments</text>
        <path d={areaPath} className="admin-engagement-chart__area" />
        <path d={linePath} className="admin-engagement-chart__line" />
        {plottedPoints.map((point) => (
          <circle
            key={point.date}
            cx={point.x}
            cy={point.y}
            r="3.5"
            className="admin-engagement-chart__marker"
          >
            <title>{`${point.label}: ${point.count} enrollment${point.count === 1 ? '' : 's'}`}</title>
          </circle>
        ))}
        {xTickIndexes.map((index) => {
          const point = plottedPoints[index]
          return (
            <text
              key={point.date}
              x={point.x}
              y="213"
              textAnchor="middle"
              className="admin-engagement-chart__axis-label"
            >
              {point.label}
            </text>
          )
        })}
        <text x={(chart.left + chart.right) / 2} y="233" textAnchor="middle" className="admin-engagement-chart__axis-title">
          {period === '3m' || period === '6m' ? 'Month' : 'Date'}
        </text>
      </svg>
    </div>
  )
}

function CourseCompletionChart({ courseCompletion }) {
  const metrics = [
    { label: 'Completed Courses', value: courseCompletion?.completedEnrollments, tone: 'completed' },
    { label: 'In-Progress Courses', value: courseCompletion?.inProgressEnrollments, tone: 'in-progress' },
    { label: 'Not-Started Courses', value: courseCompletion?.notStartedEnrollments, tone: 'not-started' },
  ].map((metric) => ({
    ...metric,
    value: Number.isSafeInteger(metric.value) && metric.value >= 0 ? metric.value : null,
  }))
  const totalEligibleEnrollments = courseCompletion?.totalEnrollments
  const hasCompleteData = metrics.every(({ value }) => value !== null)
    && Number.isSafeInteger(totalEligibleEnrollments)
    && totalEligibleEnrollments >= 0
    && metrics.reduce((total, { value }) => total + value, 0) === totalEligibleEnrollments
  const completionPercentage = hasCompleteData && totalEligibleEnrollments
    ? (metrics[0].value / totalEligibleEnrollments) * 100
    : hasCompleteData ? 0 : null
  const completionAngle = totalEligibleEnrollments ? (metrics[0].value / totalEligibleEnrollments) * 360 : 0
  const progressAngle = totalEligibleEnrollments
    ? ((metrics[0].value + metrics[1].value) / totalEligibleEnrollments) * 360
    : 0
  const formatPercentage = (value) => value === null ? '—' : `${Number(value.toFixed(1))}%`

  return (
    <div className="admin-completion" role="group" aria-label="Enrolled course progress">
      <div
        className={`admin-completion__donut${hasCompleteData && totalEligibleEnrollments ? '' : ' is-empty'}`}
        style={hasCompleteData && totalEligibleEnrollments ? {
          '--completion-completed-angle': `${completionAngle}deg`,
          '--completion-progress-angle': `${progressAngle}deg`,
        } : undefined}
        role="img"
        aria-label={`Overall course completion ${formatPercentage(completionPercentage)}. ${metrics
          .map(({ label, value }) => `${label}: ${value === null ? 'Unavailable' : value}`)
          .join(', ')}`}
      >
        <div className="admin-completion__center">
          <strong>{formatPercentage(completionPercentage)}</strong>
          <span>courses</span>
        </div>
      </div>
      <ul className="admin-completion__legend" aria-label="Course progress breakdown">
        {metrics.map(({ label, value, tone }) => (
          <li className={`admin-completion__legend-item is-${tone}`} key={label}>
            <span className="admin-completion__swatch" aria-hidden="true" />
            <span className="admin-completion__label">{label}</span>
            <strong>{value === null ? '—' : value.toLocaleString()}</strong>
            <span className="admin-completion__percentage">
              {formatPercentage(
                value === null || completionPercentage === null
                  ? null
                  : totalEligibleEnrollments ? (value / totalEligibleEnrollments) * 100 : 0,
              )}
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}

const RegistrationsTable = React.memo(function RegistrationsTable({ users, emptyMessage }) {
  if (!users.length) {
    return <EmptyState title="No registrations yet">{emptyMessage}</EmptyState>
  }
  return (
    <div className="admin-table-wrap">
      <table className="admin-table">
        <thead>
          <tr><th>Name</th><th>Role</th><th>Registration date</th><th>Status</th></tr>
        </thead>
        <tbody>
          {users.map((user) => (
            <tr key={user._id}>
              <td>
                <span className="admin-table__name">{user.fullName || user.username || 'Unnamed account'}</span>
              </td>
              <td>{user.studentType === 'college' ? 'College Student' : 'Hustler'}</td>
              <td>{formatDate(user.createdAt)}</td>
              <td><StatusBadge status={user.status} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
})

const StudentManagementTable = React.memo(function StudentManagementTable({ students, onViewDetails, onViewCodes }) {
  if (!students.length) {
    return (
      <EmptyState title="No students found">
        No student records match the current search and filters.
      </EmptyState>
    )
  }
  return (
    <div className="admin-table-wrap">
      <table className="admin-table admin-students-table__table">
        <thead>
          <tr>
            <th>Student Name</th>
            <th>Type</th>
            <th>Registration Date</th>
            <th>Referral Code</th>
            <th>Status</th>
            <th>View Details</th>
          </tr>
        </thead>
        <tbody>
          {students.map((student) => (
            <tr key={student._id}>
              <td>
                <span className="admin-table__name">{student.fullName || 'Unnamed student'}</span>
              </td>
              <td>{student.studentType === 'college' ? 'College' : 'Hustler'}</td>
              <td>{formatDate(student.createdAt)}</td>
              <td>
                <button
                  type="button"
                  className="admin-text-button"
                  onClick={() => onViewCodes(student)}
                >View Codes</button>
              </td>
              <td><StatusBadge status={
                student.studentType === 'independent'
                  ? student.approvalStatus === 'pending'
                    ? 'Pending Approval'
                    : student.approvalStatus === 'approved'
                      ? 'Active'
                      : student.approvalStatus || student.status
                  : student.status
              } /></td>
              <td>
                <button
                  type="button"
                  className="admin-text-button"
                  onClick={() => onViewDetails(student)}
                >View details</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
})

const CourseRegistrationsTable = React.memo(function CourseRegistrationsTable({ courses }) {
  if (!courses.length) {
    return <EmptyState title="No course registrations yet">Created courses will appear here when available.</EmptyState>
  }
  return (
    <div className="admin-table-wrap">
      <table className="admin-table">
        <thead>
          <tr><th>Course</th><th>Status</th></tr>
        </thead>
        <tbody>
          {courses.map((course) => (
            <tr key={course._id}>
              <td><span className="admin-table__name">{course.title || 'Untitled course'}</span></td>
              <td><StatusBadge status={course.status} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
})

function AdminDashboard({
  user,
  email = user?.email,
  onAccountUpdated,
  onLogout,
  isDark,
  onToggleTheme,
  themePreference,
  onSetTheme,
  sidebarOpen,
  sidebarCollapsed,
  onSidebarOpenChange: setSidebarOpen,
  onSidebarCollapsedChange: setSidebarCollapsed,
}) {
  const navigate = useNavigate()
  const location = useLocation()
  const [overview, setOverview] = useState(null)
  const [loadError, setLoadError] = useState('')
  const [isLoading, setIsLoading] = useState(true)
  const [engagementPeriod, setEngagementPeriod] = useState('30d')
  const [engagement, setEngagement] = useState([])
  const [isLoadingEngagement, setIsLoadingEngagement] = useState(true)
  const [engagementError, setEngagementError] = useState('')
  const [engagementRetry, setEngagementRetry] = useState(0)
  const [activeView, setActiveView] = useState(() => {
    const requestedView = new URLSearchParams(location.search).get('section')
    if (['overview', 'students', 'independent-approvals', 'colleges', 'courses', 'assignment-reviews', 'enrollments', 'reports', 'notifications', 'feedback', 'complaints', 'settings', 'profile'].includes(requestedView)) {
      return requestedView
    }
    if (location.pathname.startsWith('/admin/support')) return 'complaints'
    if (location.pathname.startsWith('/admin/profile')) return 'profile'
    return location.pathname.startsWith('/admin/settings')
      ? 'settings' : 'overview'
  })
  const [visitedViews, setVisitedViews] = useState(() => {
    const initialView = (() => {
      const requestedView = new URLSearchParams(location.search).get('section')
      if (['overview', 'students', 'independent-approvals', 'colleges', 'courses', 'assignment-reviews', 'enrollments', 'reports', 'notifications', 'feedback', 'complaints', 'settings', 'profile'].includes(requestedView)) {
        return requestedView
      }
      if (location.pathname.startsWith('/admin/support')) return 'complaints'
      if (location.pathname.startsWith('/admin/profile')) return 'profile'
      return location.pathname.startsWith('/admin/settings') ? 'settings' : 'overview'
    })()
    return new Set([initialView])
  })
  const [approvalStudentIdToOpen, setApprovalStudentIdToOpen] = useState('')
  const [registrationTab, setRegistrationTab] = useState('all')
  const [studentSearch, setStudentSearch] = useState('')
  const [studentFilter, setStudentFilter] = useState('all')
  const [studentPage, setStudentPage] = useState(1)
  const [students, setStudents] = useState([])
  const [studentTotal, setStudentTotal] = useState(0)
  const [isLoadingStudents, setIsLoadingStudents] = useState(false)
  const [studentsError, setStudentsError] = useState('')
  const [studentsRetry, setStudentsRetry] = useState(0)
  const studentsLoadMoreRef = useRef(null)
  const isLoadingMoreStudentsRef = useRef(false)
  const [studentActionMessage, setStudentActionMessage] = useState('')
  const [isStudentModalOpen, setIsStudentModalOpen] = useState(false)
  const [isCreatingStudent, setIsCreatingStudent] = useState(false)
  const [studentCreateError, setStudentCreateError] = useState('')
  const [studentDetails, setStudentDetails] = useState(null)
  const [studentDetailsError, setStudentDetailsError] = useState('')
  const [studentDetailsLoading, setStudentDetailsLoading] = useState(false)
  const [studentDetailsRetry, setStudentDetailsRetry] = useState(0)
  const [referralCodesStudent, setReferralCodesStudent] = useState(null)
  const [referralCodes, setReferralCodes] = useState([])
  const [referralCodesLoading, setReferralCodesLoading] = useState(false)
  const [referralCodesError, setReferralCodesError] = useState('')
  const referralCodesRequestRef = useRef(0)
  const [studentToEdit, setStudentToEdit] = useState(null)
  const [studentEditForm, setStudentEditForm] = useState({
    fullName: '',
    email: '',
    username: '',
    studentType: 'independent',
    studentId: '',
  })
  const [studentEditError, setStudentEditError] = useState('')
  const [isSavingStudentEdit, setIsSavingStudentEdit] = useState(false)
  const [studentToDelete, setStudentToDelete] = useState(null)
  const [studentDeleteError, setStudentDeleteError] = useState('')
  const [isDeletingStudent, setIsDeletingStudent] = useState(false)
  const [studentManageAction, setStudentManageAction] = useState('')
  const [studentManageSearch, setStudentManageSearch] = useState('')
  const [studentManageStudents, setStudentManageStudents] = useState([])
  const [isLoadingManageStudents, setIsLoadingManageStudents] = useState(false)
  const [studentManageError, setStudentManageError] = useState('')
  const [studentForm, setStudentForm] = useState({
    fullName: '',
    email: '',
    username: '',
    password: '',
    confirmPassword: '',
    studentType: 'independent',
    studentId: '',
    collegeId: '',
  })
  const [selectedStudent, setSelectedStudent] = useState(null)
  const [singleDataMenuOpen, setSingleDataMenuOpen] = useState(false)
  const [bulkDataMenuOpen, setBulkDataMenuOpen] = useState(false)
  const [bulkDataAction, setBulkDataAction] = useState('')
  const [search, setSearch] = useState('')
  const [profileOpen, setProfileOpen] = useState(false)
  const [notificationOpen, setNotificationOpen] = useState(false)
  const [unreadNotificationCount, setUnreadNotificationCount] = useState(0)
  const [notificationCountError, setNotificationCountError] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false)
  const searchInputRef = useRef(null)
  const notificationMenuRef = useRef(null)
  const studentDataActionsRef = useRef(null)
  const profileMenuRef = useRef(null)
  const sidebarRef = useRef(null)
  const sidebarMenuToggleRef = useRef(null)
  const sidebarTimerControllerRef = useRef(null)
  const adminMainRef = useRef(null)
  const [colleges, setColleges] = useState([])
  const [reportColleges, setReportColleges] = useState([])
  const [reportCollegesError, setReportCollegesError] = useState('')
  const [isLoadingReportColleges, setIsLoadingReportColleges] = useState(false)
  const [selectedCollegeId, setSelectedCollegeId] = useState('')
  const [reportOpen, setReportOpen] = useState(false)
  const [reportType, setReportType] = useState('all')
  const [reportCollegeId, setReportCollegeId] = useState('')
  const [reportStudentQuery, setReportStudentQuery] = useState('')
  const [reportStudentResults, setReportStudentResults] = useState([])
  const [selectedReportStudent, setSelectedReportStudent] = useState(null)
  const [reportLookupLoading, setReportLookupLoading] = useState(false)
  const [reportError, setReportError] = useState('')
  const [isExportingReport, setIsExportingReport] = useState(false)
  const [studentCsv, setStudentCsv] = useState(null)
  const [studentCsvText, setStudentCsvText] = useState('')
  const [studentImportPreview, setStudentImportPreview] = useState(null)
  const [isPreviewingStudentImport, setIsPreviewingStudentImport] = useState(false)
  const [collegeLoadError, setCollegeLoadError] = useState('')
  const [studentImportError, setStudentImportError] = useState('')
  const [studentImportResult, setStudentImportResult] = useState(null)
  const [isLoadingColleges, setIsLoadingColleges] = useState(false)
  const [isImportingStudents, setIsImportingStudents] = useState(false)
  const [bulkCollegeId, setBulkCollegeId] = useState('')
  const [bulkStudents, setBulkStudents] = useState([])
  const [bulkStudentIds, setBulkStudentIds] = useState([])
  const [bulkStudentsError, setBulkStudentsError] = useState('')
  const [isLoadingBulkStudents, setIsLoadingBulkStudents] = useState(false)
  const [bulkStudentChanges, setBulkStudentChanges] = useState({ department: '', batch: '' })
  const [bulkEditPreview, setBulkEditPreview] = useState(null)
  const [isSavingBulkEdit, setIsSavingBulkEdit] = useState(false)
  const [isBulkDeleteConfirmOpen, setIsBulkDeleteConfirmOpen] = useState(false)
  const [isDeletingBulkStudents, setIsDeletingBulkStudents] = useState(false)

  const refreshUnreadNotificationCount = useCallback(async (signal) => {
    try {
      const storedAuth = sessionStorage.getItem('lms.auth')
      const auth = storedAuth ? JSON.parse(storedAuth) : null
      if (auth?.user?.role !== 'main_admin' || typeof auth.token !== 'string') {
        onLogout()
        return
      }
      const response = await dashboardFetch(`${API_BASE_URL}/notifications/me`, {
        headers: { Authorization: `Bearer ${auth.token}` },
        signal,
      })
      const result = await readResponse(response, onLogout)
      if (!Array.isArray(result.notifications)) {
        throw new Error('The server returned invalid notifications.')
      }
      const unreadCount = Number.isSafeInteger(result.unreadCount) && result.unreadCount >= 0
        ? result.unreadCount
        : result.notifications.filter((notification) => notification.isRead !== true && !notification.readAt).length
      setUnreadNotificationCount(unreadCount)
      setNotificationCountError('')
    } catch (error) {
      if (error instanceof Error && error.name !== 'AbortError') {
        setNotificationCountError(error.message)
      }
    }
  }, [onLogout])
  const handleUnreadCountChange = useCallback((count) => {
    setUnreadNotificationCount((current) => (
      typeof count === 'function' ? count(current) : count
    ))
    setNotificationCountError('')
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    const refresh = () => {
      if (document.visibilityState === 'visible') void refreshUnreadNotificationCount()
    }
    void refreshUnreadNotificationCount(controller.signal)
    const intervalId = window.setInterval(refresh, 60_000)
    window.addEventListener('focus', refresh)
    return () => {
      controller.abort()
      window.clearInterval(intervalId)
      window.removeEventListener('focus', refresh)
    }
  }, [refreshUnreadNotificationCount])

  const loadOverview = useCallback(async (signal, force = false) => {
    if (!force) {
      const cachedOverview = getAdminTabCache('overview')
      if (cachedOverview !== undefined) {
        setOverview(cachedOverview)
        setLoadError('')
        setIsLoading(false)
        return cachedOverview
      }
    }
    setIsLoading(true)
    setLoadError('')
    try {
      const storedAuth = sessionStorage.getItem('lms.auth')
      const auth = storedAuth ? JSON.parse(storedAuth) : null
      if (auth?.user?.role !== 'main_admin' || typeof auth.token !== 'string') {
        onLogout()
        return
      }
      const response = await dashboardFetch(`${API_BASE_URL}/admin/overview`, {
        headers: { Authorization: `Bearer ${auth.token}` },
        signal,
      })
      const result = await readResponse(response, onLogout)
      setOverview(result)
      setAdminTabCache('overview', result)
    } catch (error) {
      if (error.name !== 'AbortError') {
        if (error instanceof SyntaxError) {
          onLogout()
          return
        }
        setLoadError(error instanceof Error ? error.message : 'Unable to load dashboard data.')
      }
    } finally {
      if (!signal?.aborted) setIsLoading(false)
    }
  }, [onLogout])

  useEffect(() => {
    if (!singleDataMenuOpen && !bulkDataMenuOpen) return undefined

    function closeMenusOnOutsideClick(event) {
      if (!studentDataActionsRef.current?.contains(event.target)) {
        setSingleDataMenuOpen(false)
        setBulkDataMenuOpen(false)
      }
    }

    function closeMenusOnEscape(event) {
      if (event.key === 'Escape') {
        setSingleDataMenuOpen(false)
        setBulkDataMenuOpen(false)
      }
    }

    document.addEventListener('pointerdown', closeMenusOnOutsideClick)
    document.addEventListener('keydown', closeMenusOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeMenusOnOutsideClick)
      document.removeEventListener('keydown', closeMenusOnEscape)
    }
  }, [bulkDataMenuOpen, singleDataMenuOpen])

  useEffect(() => {
    if (!notificationOpen) return undefined

    function closeOnOutsideClick(event) {
      if (!notificationMenuRef.current?.contains(event.target)) setNotificationOpen(false)
    }

    function closeOnEscape(event) {
      if (event.key === 'Escape') setNotificationOpen(false)
    }

    document.addEventListener('pointerdown', closeOnOutsideClick)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsideClick)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [notificationOpen])

  useEffect(() => {
    if (!profileOpen) return undefined

    function closeProfileMenuOnOutsideClick(event) {
      if (!profileMenuRef.current?.contains(event.target)) {
        setProfileOpen(false)
      }
    }

    function closeProfileMenuOnEscape(event) {
      if (event.key === 'Escape') {
        setProfileOpen(false)
      }
    }

    document.addEventListener('pointerdown', closeProfileMenuOnOutsideClick)
    document.addEventListener('keydown', closeProfileMenuOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeProfileMenuOnOutsideClick)
      document.removeEventListener('keydown', closeProfileMenuOnEscape)
    }
  }, [profileOpen])

  const isSidebarExpanded = !sidebarCollapsed || sidebarOpen

  const closeSidebar = useCallback(() => {
    sidebarTimerControllerRef.current?.clear()
    setSidebarOpen(false)
    setSidebarCollapsed(true)
  }, [setSidebarCollapsed, setSidebarOpen])

  const handleSidebarInteraction = useCallback((event) => {
    if (!isSidebarExpanded) return
    sidebarTimerControllerRef.current?.recordInteraction(event?.type)
  }, [isSidebarExpanded])

  useEffect(() => {
    if (!isSidebarExpanded) {
      sidebarTimerControllerRef.current?.clear()
      sidebarTimerControllerRef.current = null
      return undefined
    }

    const controller = createSidebarAutoCloseController({
      timeoutMs: ADMIN_SIDEBAR_AUTO_CLOSE_MS,
      onTimeout: () => {
        closeSidebar()
      },
    })
    sidebarTimerControllerRef.current = controller
    controller.reset()

    function handleOutsidePointerDown(event) {
      if (sidebarRef.current?.contains(event.target)) return
      if (sidebarMenuToggleRef.current?.contains(event.target)) return
      closeSidebar()
    }

    function handleSidebarEscape(event) {
      if (event.key === 'Escape') {
        closeSidebar()
      }
    }

    document.addEventListener('pointerdown', handleOutsidePointerDown)
    document.addEventListener('keydown', handleSidebarEscape)
    return () => {
      document.removeEventListener('pointerdown', handleOutsidePointerDown)
      document.removeEventListener('keydown', handleSidebarEscape)
      controller.clear()
      if (sidebarTimerControllerRef.current === controller) {
        sidebarTimerControllerRef.current = null
      }
    }
  }, [closeSidebar, isSidebarExpanded])

  useEffect(() => {
    const controller = new AbortController()
    loadOverview(controller.signal)
    return () => controller.abort()
  }, [loadOverview])

  useEffect(() => {
    if (location.pathname.startsWith('/admin/support')) {
      setActiveView('complaints')
      setVisitedViews((current) => new Set(current).add('complaints'))
    } else if (location.pathname.startsWith('/admin/settings')) {
      setActiveView('settings')
      setVisitedViews((current) => new Set(current).add('settings'))
    } else if (location.pathname.startsWith('/admin/profile')) {
      setActiveView('profile')
      setVisitedViews((current) => new Set(current).add('profile'))
    } else if (location.pathname.startsWith('/admin/dashboard')) {
      const requestedView = new URLSearchParams(location.search).get('section')
      if (['overview', 'students', 'independent-approvals', 'colleges', 'courses', 'assignment-reviews', 'enrollments', 'reports', 'notifications', 'feedback', 'complaints', 'settings', 'profile'].includes(requestedView)) {
        setActiveView(requestedView)
        setVisitedViews((current) => new Set(current).add(requestedView))
      } else {
        setActiveView('overview')
        setVisitedViews((current) => new Set(current).add('overview'))
      }
    }
  }, [location.pathname, location.search])

  useEffect(() => {
    if (activeView !== 'overview') return undefined
    const controller = new AbortController()

    async function loadEngagement() {
      const cacheKey = `engagement:${engagementPeriod}`
      if (engagementRetry === 0) {
        const cachedEngagement = getAdminTabCache(cacheKey)
        if (cachedEngagement !== undefined) {
          setEngagement(cachedEngagement)
          setEngagementError('')
          setIsLoadingEngagement(false)
          return
        }
      }
      setIsLoadingEngagement(true)
      setEngagementError('')
      try {
        const storedAuth = sessionStorage.getItem('lms.auth')
        const auth = storedAuth ? JSON.parse(storedAuth) : null
        if (auth?.user?.role !== 'main_admin' || typeof auth.token !== 'string') {
          onLogout()
          return
        }
        const params = new URLSearchParams({ period: engagementPeriod })
        const response = await dashboardFetch(`${API_BASE_URL}/admin/engagement?${params}`, {
          headers: { Authorization: 'Bearer ' + auth.token },
          signal: controller.signal,
        })
        if (response.status === 401 || response.status === 403) {
          onLogout()
          return
        }
        const result = await readResponse(response, onLogout)
        if (!Array.isArray(result.engagement) || result.period !== engagementPeriod) {
          throw new Error('The server returned invalid enrollment activity data.')
        }
        setEngagement(result.engagement)
        setAdminTabCache(cacheKey, result.engagement)
      } catch (error) {
        if (error.name !== 'AbortError') {
          if (error instanceof SyntaxError) {
            onLogout()
            return
          }
          setEngagementError(error instanceof Error ? error.message : 'Unable to load enrollment activity.')
          setEngagement([])
        }
      } finally {
        if (!controller.signal.aborted) setIsLoadingEngagement(false)
      }
    }

    loadEngagement()
    return () => controller.abort()
  }, [activeView, engagementPeriod, engagementRetry, onLogout])

  useEffect(() => {
    if (activeView !== 'students') return undefined
    const controller = new AbortController()
    async function loadColleges() {
      const cachedColleges = getAdminTabCache('admin-student-colleges')
      if (cachedColleges !== undefined) {
        setColleges(cachedColleges)
        setCollegeLoadError('')
        setIsLoadingColleges(false)
        return
      }
      setIsLoadingColleges(true)
      setCollegeLoadError('')
      try {
        const storedAuth = sessionStorage.getItem('lms.auth')
        const auth = storedAuth ? JSON.parse(storedAuth) : null
        if (auth?.user?.role !== 'main_admin' || typeof auth.token !== 'string') {
          onLogout()
          return
        }
        const response = await dashboardFetch(`${API_BASE_URL}/admin/colleges`, {
          headers: { Authorization: 'Bearer ' + auth.token },
          signal: controller.signal,
        })
        const result = await readResponse(response, onLogout)
        setColleges(result.colleges || [])
        setAdminTabCache('admin-student-colleges', result.colleges || [])
      } catch (error) {
        if (error.name !== 'AbortError') {
          setCollegeLoadError(error instanceof Error ? error.message : 'Unable to load colleges.')
        }
      } finally {
        if (!controller.signal.aborted) setIsLoadingColleges(false)
      }
    }
    loadColleges()
    return () => controller.abort()
  }, [activeView, onLogout])

  useEffect(() => {
    if (activeView !== 'students') return undefined
    const controller = new AbortController()

    async function loadStudents() {
      if (studentPage === 1) isLoadingMoreStudentsRef.current = false
      setIsLoadingStudents(true)
      setStudentsError('')
      try {
        const storedAuth = sessionStorage.getItem('lms.auth')
        const auth = storedAuth ? JSON.parse(storedAuth) : null
        if (auth?.user?.role !== 'main_admin' || typeof auth.token !== 'string') {
          onLogout()
          return
        }
        const params = new URLSearchParams({
          page: String(studentPage),
          pageSize: '25',
          tab: registrationTab,
          filterType: ['independent', 'college'].includes(studentFilter) ? studentFilter : 'all',
          search: studentSearch.trim(),
        })
        if (studentFilter.startsWith('college-name:')) {
          params.set('collegeId', studentFilter.slice(studentFilter.indexOf(':') + 1))
        }
        const cacheKey = `admin-students:${params.toString()}`
        if (studentPage === 1 && studentsRetry === 0) {
          const cachedStudents = getAdminTabCache(cacheKey)
          if (cachedStudents !== undefined) {
            setStudents(cachedStudents.students)
            setStudentTotal(cachedStudents.total)
            setStudentsError('')
            setIsLoadingStudents(false)
            isLoadingMoreStudentsRef.current = false
            return
          }
        }
        const response = await dashboardFetch(`${API_BASE_URL}/admin/students?${params}`, {
          headers: { Authorization: 'Bearer ' + auth.token },
          signal: controller.signal,
        })
        if (response.status === 401 || response.status === 403) {
          onLogout()
          return
        }
        const result = await readResponse(response, onLogout)
        if (!Array.isArray(result.students) || !Number.isInteger(result.total)) {
          throw new Error('The server returned invalid student records.')
        }
        if (studentPage === 1) {
          setStudents(result.students)
        } else {
          setStudents((current) => {
            const next = [...current]
            const seenIds = new Set(current.map((student) => String(student._id)))
            for (const student of result.students) {
              const id = String(student._id)
              if (!seenIds.has(id)) {
                seenIds.add(id)
                next.push(student)
              }
            }
            return next
          })
        }
        setStudentTotal(result.total)
        if (studentPage === 1) {
          setAdminTabCache(cacheKey, { students: result.students, total: result.total })
        }
      } catch (error) {
        if (error.name !== 'AbortError') {
          if (error instanceof SyntaxError) {
            onLogout()
            return
          }
          setStudentsError(error instanceof Error ? error.message : 'Unable to load students.')
          if (studentPage === 1) {
            setStudents([])
            setStudentTotal(0)
          }
        }
      } finally {
        if (!controller.signal.aborted) {
          setIsLoadingStudents(false)
          isLoadingMoreStudentsRef.current = false
        }
      }
    }

    loadStudents()
    return () => controller.abort()
  }, [activeView, onLogout, registrationTab, studentFilter, studentPage, studentSearch, studentsRetry])

  useEffect(() => {
    const sentinel = studentsLoadMoreRef.current
    if (
      activeView !== 'students' ||
      isLoadingStudents ||
      studentsError ||
      students.length >= studentTotal ||
      !sentinel ||
      typeof IntersectionObserver === 'undefined'
    ) return undefined

    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting && !isLoadingMoreStudentsRef.current) {
        isLoadingMoreStudentsRef.current = true
        setIsLoadingStudents(true)
        setStudentPage((page) => page + 1)
      }
    }, { rootMargin: '240px 0px' })
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [activeView, isLoadingStudents, studentTotal, students.length, studentsError])

  useEffect(() => {
    if (!studentManageAction) {
      setStudentManageStudents([])
      setStudentManageError('')
      setIsLoadingManageStudents(false)
      return undefined
    }

    const controller = new AbortController()
    async function findManageStudents() {
      setIsLoadingManageStudents(true)
      setStudentManageError('')
      try {
        const storedAuth = sessionStorage.getItem('lms.auth')
        const auth = storedAuth ? JSON.parse(storedAuth) : null
        if (auth?.user?.role !== 'main_admin' || typeof auth.token !== 'string') {
          onLogout()
          return
        }
        const params = new URLSearchParams({
          page: '1',
          pageSize: '25',
          tab: 'all',
          filterType: 'all',
          search: studentManageSearch.trim(),
        })
        const response = await dashboardFetch(`${API_BASE_URL}/admin/students?${params}`, {
          headers: { Authorization: 'Bearer ' + auth.token },
          signal: controller.signal,
        })
        if (response.status === 401 || response.status === 403) {
          onLogout()
          return
        }
        const result = await readResponse(response, onLogout)
        if (!Array.isArray(result.students)) {
          throw new Error('The server returned invalid student records.')
        }
        setStudentManageStudents(result.students)
      } catch (error) {
        if (error.name !== 'AbortError') {
          setStudentManageError(error instanceof Error ? error.message : 'Unable to find students.')
          setStudentManageStudents([])
        }
      } finally {
        if (!controller.signal.aborted) setIsLoadingManageStudents(false)
      }
    }

    findManageStudents()
    return () => controller.abort()
  }, [onLogout, studentManageAction, studentManageSearch])

  useEffect(() => {
    if (!['edit', 'delete'].includes(bulkDataAction) || !bulkCollegeId) {
      setBulkStudents([])
      setBulkStudentIds([])
      setBulkStudentsError('')
      setIsLoadingBulkStudents(false)
      return undefined
    }

    const controller = new AbortController()
    async function loadCollegeStudents() {
      setIsLoadingBulkStudents(true)
      setBulkStudentsError('')
      setBulkStudents([])
      setBulkStudentIds([])
      try {
        const storedAuth = sessionStorage.getItem('lms.auth')
        const auth = storedAuth ? JSON.parse(storedAuth) : null
        if (auth?.user?.role !== 'main_admin' || typeof auth.token !== 'string') {
          onLogout()
          return
        }
        const allStudents = []
        let total = 0
        let page = 1
        do {
          const params = new URLSearchParams({
            page: String(page),
            pageSize: '100',
            tab: 'college',
            filterType: 'all',
            collegeId: bulkCollegeId,
          })
          const response = await dashboardFetch(`${API_BASE_URL}/admin/students?${params}`, {
            headers: { Authorization: 'Bearer ' + auth.token },
            signal: controller.signal,
          })
          if (response.status === 401 || response.status === 403) {
            onLogout()
            return
          }
          const result = await readResponse(response, onLogout)
          if (!Array.isArray(result.students) || !Number.isInteger(result.total)) {
            throw new Error('The server returned invalid college student records.')
          }
          allStudents.push(...result.students)
          total = result.total
          page += 1
        } while (allStudents.length < total)
        if (!controller.signal.aborted) setBulkStudents(allStudents)
      } catch (error) {
        if (error.name !== 'AbortError') {
          setBulkStudentsError(error instanceof Error ? error.message : 'Unable to load college students.')
          setBulkStudents([])
        }
      } finally {
        if (!controller.signal.aborted) setIsLoadingBulkStudents(false)
      }
    }

    loadCollegeStudents()
    return () => controller.abort()
  }, [bulkCollegeId, bulkDataAction, onLogout])

  const registrations = overview?.recentRegistrations || []
  const recentCourses = overview?.recentCourses || []
  const shownRegistrations = useMemo(
    () => registrations.filter((user) => (
      user.role === 'student' &&
      (registrationTab === 'all' || user.studentType === registrationTab)
    )),
    [registrations, registrationTab],
  )
  const searchResults = useMemo(() => {
    const query = search.trim().toLowerCase()
    if (!query) return []
    return administrativeActions.filter((action) => (
      `${action.title} ${action.description} ${action.keywords}`.toLowerCase().includes(query)
    ))
  }, [search])

  useEffect(() => {
    if (mobileSearchOpen) searchInputRef.current?.focus()
  }, [mobileSearchOpen])

  useEffect(() => {
    if (!reportOpen) return undefined
    function closeReportOnEscape(event) {
      if (event.key === 'Escape' && !isExportingReport) setReportOpen(false)
    }
    window.addEventListener('keydown', closeReportOnEscape)
    return () => window.removeEventListener('keydown', closeReportOnEscape)
  }, [isExportingReport, reportOpen])

  useEffect(() => {
    if (!isStudentModalOpen && !selectedStudent && !studentToEdit && !studentToDelete &&
      !studentManageAction && !isBulkDeleteConfirmOpen && !referralCodesStudent) return undefined
    function closeStudentDialogOnEscape(event) {
      if (event.key === 'Escape' && !isCreatingStudent && !isSavingStudentEdit && !isDeletingStudent) {
        setIsStudentModalOpen(false)
        setSelectedStudent(null)
        referralCodesRequestRef.current += 1
        setReferralCodesStudent(null)
        setStudentToEdit(null)
        setStudentToDelete(null)
        setStudentManageAction('')
        setIsBulkDeleteConfirmOpen(false)
      }
    }
    window.addEventListener('keydown', closeStudentDialogOnEscape)
    return () => window.removeEventListener('keydown', closeStudentDialogOnEscape)
  }, [isBulkDeleteConfirmOpen, isCreatingStudent, isDeletingStudent, isSavingStudentEdit, isStudentModalOpen, referralCodesStudent, selectedStudent, studentManageAction, studentToDelete, studentToEdit])

  useEffect(() => {
    if (!selectedStudent) {
      setStudentDetails(null)
      setStudentDetailsError('')
      setStudentDetailsLoading(false)
      return undefined
    }

    const controller = new AbortController()
    async function loadStudentDetails() {
      setStudentDetails(null)
      setStudentDetailsError('')
      setStudentDetailsLoading(true)
      try {
        const storedAuth = sessionStorage.getItem('lms.auth')
        const auth = storedAuth ? JSON.parse(storedAuth) : null
        if (auth?.user?.role !== 'main_admin' || typeof auth.token !== 'string') {
          onLogout()
          return
        }
        const params = new URLSearchParams({ studentType: selectedStudent.studentType })
        const response = await dashboardFetch(
          `${API_BASE_URL}/admin/students/${encodeURIComponent(selectedStudent._id)}/details?${params}`,
          {
            headers: { Authorization: 'Bearer ' + auth.token },
            signal: controller.signal,
          },
        )
        if (response.status === 401 || response.status === 403) {
          onLogout()
          return
        }
        const result = await readResponse(response, onLogout)
        if (!result.student || !result.summary || !Array.isArray(result.courseProgress)) {
          throw new Error('The server returned incomplete student detail data.')
        }
        setStudentDetails(result)
      } catch (error) {
        if (error.name !== 'AbortError') {
          if (error instanceof SyntaxError) {
            onLogout()
            return
          }
          setStudentDetailsError(error instanceof Error ? error.message : 'Unable to load student details.')
        }
      } finally {
        if (!controller.signal.aborted) setStudentDetailsLoading(false)
      }
    }

    loadStudentDetails()
    return () => controller.abort()
  }, [onLogout, selectedStudent, studentDetailsRetry])

  const openStudentDetails = useCallback((student) => {
    setSelectedStudent(student)
  }, [])

  const openStudentReferralCodes = useCallback(async (student) => {
    const requestId = ++referralCodesRequestRef.current
    setReferralCodesStudent(student)
    setReferralCodes([])
    setReferralCodesLoading(true)
    setReferralCodesError('')
    try {
      const savedAuth = sessionStorage.getItem('lms.auth')
      const auth = savedAuth ? JSON.parse(savedAuth) : null
      if (auth?.user?.role !== 'main_admin' || typeof auth.token !== 'string') {
        onLogout()
        return
      }
      const response = await dashboardFetch(
        `${API_BASE_URL}/admin/students/${encodeURIComponent(student._id)}/referral-codes?studentType=${encodeURIComponent(student.studentType)}`,
        { headers: { Authorization: 'Bearer ' + auth.token } },
      )
      if (response.status === 401 || response.status === 403) {
        onLogout()
        return
      }
      const result = await readResponse(response, onLogout)
      if (!Array.isArray(result.codes)) {
        throw new Error('The server returned invalid referral code information.')
      }
      if (requestId === referralCodesRequestRef.current) setReferralCodes(result.codes)
    } catch (error) {
      if (requestId === referralCodesRequestRef.current) {
        setReferralCodesError(error instanceof Error ? error.message : 'Unable to load referral codes.')
      }
    } finally {
      if (requestId === referralCodesRequestRef.current) setReferralCodesLoading(false)
    }
  }, [onLogout])

  useEffect(() => {
    if (!reportOpen || reportType !== 'student' || selectedReportStudent) {
      setReportStudentResults([])
      setReportLookupLoading(false)
      return undefined
    }
    const query = reportStudentQuery.trim()
    if (query.length < 2) {
      setReportStudentResults([])
      setReportLookupLoading(false)
      return undefined
    }

    const controller = new AbortController()
    const timeout = window.setTimeout(async () => {
      setReportLookupLoading(true)
      setReportError('')
      try {
        const storedAuth = sessionStorage.getItem('lms.auth')
        const auth = storedAuth ? JSON.parse(storedAuth) : null
        if (auth?.user?.role !== 'main_admin' || typeof auth.token !== 'string') {
          onLogout()
          return
        }
        const params = new URLSearchParams({ search: query })
        const response = await dashboardFetch(`${API_BASE_URL}/admin/reports/lookup?${params}`, {
          headers: { Authorization: 'Bearer ' + auth.token },
          signal: controller.signal,
        })
        if (response.status === 401 || response.status === 403) {
          onLogout()
          return
        }
        const result = await readResponse(response, onLogout)
        setReportStudentResults(result.students || [])
      } catch (error) {
        if (error.name !== 'AbortError') {
          setReportError(error instanceof Error ? error.message : 'Unable to search students.')
          setReportStudentResults([])
        }
      } finally {
        if (!controller.signal.aborted) setReportLookupLoading(false)
      }
    }, 250)

    return () => {
      window.clearTimeout(timeout)
      controller.abort()
    }
  }, [onLogout, reportOpen, reportStudentQuery, reportType, selectedReportStudent])

  async function openReportDialog() {
    setReportOpen(true)
    setReportType('all')
    setReportCollegeId('')
    setReportStudentQuery('')
    setReportStudentResults([])
    setSelectedReportStudent(null)
    setReportError('')
    setReportCollegesError('')
    setReportColleges([])
    setIsLoadingReportColleges(true)
    try {
      const storedAuth = sessionStorage.getItem('lms.auth')
      const auth = storedAuth ? JSON.parse(storedAuth) : null
      if (auth?.user?.role !== 'main_admin' || typeof auth.token !== 'string') {
        onLogout()
        return
      }
      const response = await dashboardFetch(`${API_BASE_URL}/admin/colleges`, {
        headers: { Authorization: 'Bearer ' + auth.token },
      })
      if (response.status === 401 || response.status === 403) {
        onLogout()
        return
      }
      const result = await readResponse(response, onLogout)
      setReportColleges(result.colleges || [])
    } catch (error) {
      setReportCollegesError(error instanceof Error ? error.message : 'Unable to load colleges.')
    } finally {
      setIsLoadingReportColleges(false)
    }
  }

  async function exportSelectedReport(event) {
    event.preventDefault()
    setReportError('')
    if ((reportType === 'college' || reportType === 'college_students') && !reportCollegeId) {
      setReportError('Select a college for this report.')
      return
    }
    if (reportType === 'student' && !selectedReportStudent) {
      setReportError('Search for and select a student.')
      return
    }

    setIsExportingReport(true)
    try {
      const storedAuth = sessionStorage.getItem('lms.auth')
      const auth = storedAuth ? JSON.parse(storedAuth) : null
      if (auth?.user?.role !== 'main_admin' || typeof auth.token !== 'string') {
        onLogout()
        return
      }

      const reportRows = []
      let reportSummary
      let page = 0
      let hasMore = true
      while (hasMore) {
        const params = new URLSearchParams({ type: reportType, page: String(page) })
        if (reportCollegeId) params.set('collegeId', reportCollegeId)
        if (selectedReportStudent) {
          params.set('studentId', selectedReportStudent.id)
          params.set('accountCollection', selectedReportStudent.accountCollection)
        }
        const response = await dashboardFetch(`${API_BASE_URL}/admin/reports?${params}`, {
          headers: { Authorization: 'Bearer ' + auth.token },
        })
        if (response.status === 401 || response.status === 403) {
          onLogout()
          return
        }
        const result = await readResponse(response, onLogout)
        if (page === 0) reportSummary = result.summary
        reportRows.push(...(result.rows || []))
        hasMore = result.hasMore === true
        page += 1
      }

      const rows = []
      if (reportType === 'college' && reportSummary) {
        rows.push({ recordType: 'College summary', ...reportSummary })
      }
      rows.push(...reportRows)
      const escapeCsvField = (value) => {
        const field = value instanceof Date ? value.toISOString() : String(value ?? '')
        const safeField = /^[\s]*[=+\-@]/.test(field) ? `'${field}` : field
        return `"${safeField.replaceAll('"', '""')}"`
      }
      const csv = [
        reportColumns.map(([, label]) => escapeCsvField(label)).join(','),
        ...rows.map((row) => reportColumns.map(([key]) => escapeCsvField(row[key])).join(',')),
      ].join('\r\n')
      const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }))
      const link = document.createElement('a')
      link.href = url
      const reportName = {
        college: 'college-report',
        student: 'student-report-card',
        college_students: 'college-students-report',
        all: 'all-students-report',
      }[reportType]
      link.download = `${reportName}-${new Date().toISOString().slice(0, 10)}.csv`
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 0)
      setReportOpen(false)
    } catch (error) {
      setReportError(error instanceof Error ? error.message : 'Unable to export the report.')
    } finally {
      setIsExportingReport(false)
    }
  }

  async function previewCollegeStudents(event) {
    event.preventDefault()
    setStudentImportError('')
    setStudentImportResult(null)
    setStudentImportPreview(null)
    if (!selectedCollegeId || !studentCsv) {
      setStudentImportError('Select a college and choose a CSV or XLSX file.')
      return
    }

    setIsPreviewingStudentImport(true)
    try {
      const storedAuth = sessionStorage.getItem('lms.auth')
      const auth = storedAuth ? JSON.parse(storedAuth) : null
      if (auth?.user?.role !== 'main_admin' || typeof auth.token !== 'string') {
        onLogout()
        return
      }
      const csvText = await readStudentFile(studentCsv)
      const response = await dashboardFetch(`${API_BASE_URL}/admin/students/import/preview`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + auth.token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ csvText, collegeId: selectedCollegeId }),
      })
      if (response.status === 401 || response.status === 403) {
        onLogout()
        return
      }
      const result = await readResponse(response, onLogout)
      setStudentCsvText(csvText)
      setStudentImportPreview(result)
    } catch (error) {
      setStudentImportError(error instanceof Error ? error.message : 'Unable to preview students.')
    } finally {
      setIsPreviewingStudentImport(false)
    }
  }

  async function importCollegeStudents() {
    setStudentImportError('')
    setStudentImportResult(null)
    if (!selectedCollegeId || !studentCsvText || !studentImportPreview?.summary?.valid) {
      setStudentImportError('Preview a file with valid records before importing.')
      return
    }

    setIsImportingStudents(true)
    try {
      const storedAuth = sessionStorage.getItem('lms.auth')
      const auth = storedAuth ? JSON.parse(storedAuth) : null
      if (auth?.user?.role !== 'main_admin' || typeof auth.token !== 'string') {
        onLogout()
        return
      }
      const response = await dashboardFetch(`${API_BASE_URL}/admin/students/import`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + auth.token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ csvText: studentCsvText, collegeId: selectedCollegeId }),
      })
      if (response.status === 401 || response.status === 403) {
        onLogout()
        return
      }
      const result = await readResponse(response, onLogout)
      setStudentImportResult(result)
      setStudentImportPreview(null)
      setStudentCsv(null)
      setStudentCsvText('')
      setStudentPage(1)
      setStudentsRetry((retry) => retry + 1)
      await loadOverview(undefined, true)
    } catch (error) {
      setStudentImportError(error instanceof Error ? error.message : 'Unable to import students.')
    } finally {
      setIsImportingStudents(false)
    }
  }

  function openStudentModal() {
    setStudentForm({
      fullName: '',
      email: '',
      username: '',
      password: '',
      confirmPassword: '',
      studentType: 'independent',
      studentId: '',
      collegeId: '',
    })
    setStudentCreateError('')
    setIsStudentModalOpen(true)
  }

  async function createSingleStudent(event) {
    event.preventDefault()
    setStudentCreateError('')
    if (studentForm.password !== studentForm.confirmPassword) {
      setStudentCreateError('The passwords do not match.')
      return
    }
    if (studentForm.studentType === 'college' &&
      (!studentForm.studentId.trim() || !studentForm.collegeId)) {
      setStudentCreateError('Enter the student ID and select a college.')
      return
    }

    setIsCreatingStudent(true)
    try {
      const storedAuth = sessionStorage.getItem('lms.auth')
      const auth = storedAuth ? JSON.parse(storedAuth) : null
      if (auth?.user?.role !== 'main_admin' || typeof auth.token !== 'string') {
        onLogout()
        return
      }
      const response = await dashboardFetch(`${API_BASE_URL}/admin/students`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + auth.token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          fullName: studentForm.fullName,
          email: studentForm.email,
          username: studentForm.username,
          password: studentForm.password,
          studentType: studentForm.studentType,
          ...(studentForm.studentId.trim() ? { studentId: studentForm.studentId } : {}),
          ...(studentForm.studentType === 'college' ? { collegeId: studentForm.collegeId } : {}),
        }),
      })
      if (response.status === 401 || response.status === 403) {
        onLogout()
        return
      }
      const result = await readResponse(response, onLogout)
      setIsStudentModalOpen(false)
      setStudentActionMessage(result.message || 'Student created successfully.')
      setStudentSearch('')
      setStudentFilter('all')
      setRegistrationTab('all')
      setStudentPage(1)
      setStudentsRetry((retry) => retry + 1)
      await loadOverview(undefined, true)
    } catch (error) {
      setStudentCreateError(error instanceof Error ? error.message : 'Unable to create the student.')
    } finally {
      setIsCreatingStudent(false)
    }
  }

  function openStudentEdit(student) {
    setStudentToEdit(student)
    setStudentEditForm({
      fullName: student.fullName || '',
      email: student.email || '',
      username: student.studentType === 'college'
        ? String(student.studentId || '').trim().toLowerCase()
        : student.username || '',
      studentType: student.studentType || 'independent',
      studentId: student.studentId || '',
    })
    setStudentEditError('')
  }

  function chooseStudentForManagement(student) {
    const action = studentManageAction
    setStudentManageAction('')
    setStudentManageSearch('')
    if (action === 'edit') {
      openStudentEdit(student)
      return
    }
    if (action === 'delete') {
      setStudentDeleteError('')
      setStudentToDelete(student)
    }
  }

  async function saveStudentEdit(event) {
    event.preventDefault()
    if (!studentToEdit) return
    setStudentEditError('')
    setIsSavingStudentEdit(true)
    try {
      const storedAuth = sessionStorage.getItem('lms.auth')
      const auth = storedAuth ? JSON.parse(storedAuth) : null
      if (auth?.user?.role !== 'main_admin' || typeof auth.token !== 'string') {
        onLogout()
        return
      }
      const params = new URLSearchParams({ studentType: studentToEdit.studentType })
      const response = await dashboardFetch(
        `${API_BASE_URL}/admin/students/${encodeURIComponent(studentToEdit._id)}?${params}`,
        {
          method: 'PATCH',
          headers: {
            Authorization: 'Bearer ' + auth.token,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(studentEditForm),
        },
      )
      if (response.status === 401 || response.status === 403) {
        onLogout()
        return
      }
      const result = await readResponse(response, onLogout)
      setStudentToEdit(null)
      setStudentActionMessage(result.message || 'Student details updated successfully.')
      setStudentPage(1)
      setStudentsRetry((retry) => retry + 1)
    } catch (error) {
      setStudentEditError(error instanceof Error ? error.message : 'Unable to update the student.')
    } finally {
      setIsSavingStudentEdit(false)
    }
  }

  async function deleteStudent() {
    if (!studentToDelete) return
    setStudentDeleteError('')
    setIsDeletingStudent(true)
    try {
      const storedAuth = sessionStorage.getItem('lms.auth')
      const auth = storedAuth ? JSON.parse(storedAuth) : null
      if (auth?.user?.role !== 'main_admin' || typeof auth.token !== 'string') {
        onLogout()
        return
      }
      const params = new URLSearchParams({ studentType: studentToDelete.studentType })
      const response = await dashboardFetch(
        `${API_BASE_URL}/admin/students/${encodeURIComponent(studentToDelete._id)}?${params}`,
        { method: 'DELETE', headers: { Authorization: 'Bearer ' + auth.token } },
      )
      if (response.status === 401 || response.status === 403) {
        onLogout()
        return
      }
      const result = await readResponse(response, onLogout)
      setStudentToDelete(null)
      if (selectedStudent?._id === studentToDelete._id) setSelectedStudent(null)
      setStudents((current) => current.filter((student) => String(student._id) !== String(studentToDelete._id)))
      setStudentManageStudents((current) => current.filter((student) => String(student._id) !== String(studentToDelete._id)))
      setStudentTotal((current) => Math.max(0, current - 1))
      setStudentActionMessage(result.message || 'Student and related records deleted.')
      setStudentPage(1)
      setStudentsRetry((retry) => retry + 1)
      await loadOverview(undefined, true)
    } catch (error) {
      setStudentDeleteError(error instanceof Error ? error.message : 'Unable to delete the student.')
    } finally {
      setIsDeletingStudent(false)
    }
  }

  function openBulkDataAction(action) {
    setBulkDataAction(action)
    setBulkDataMenuOpen(false)
    setBulkCollegeId('')
    setBulkStudents([])
    setBulkStudentIds([])
    setBulkStudentsError('')
    setBulkStudentChanges({ department: '', batch: '' })
    setBulkEditPreview(null)
    setIsBulkDeleteConfirmOpen(false)
  }

  function toggleBulkStudent(studentId) {
    setBulkStudentIds((current) => (
      current.includes(studentId)
        ? current.filter((id) => id !== studentId)
        : current.length < 5000
          ? [...current, studentId]
          : current
    ))
    setBulkEditPreview(null)
  }

  function previewBulkStudentChanges() {
    const changes = Object.fromEntries(
      Object.entries(bulkStudentChanges)
        .filter(([, value]) => value.trim())
        .map(([key, value]) => [key, value.trim()]),
    )
    if (!Object.keys(changes).length) {
      setBulkStudentsError('Enter a department or batch value to apply.')
      return
    }
    if (!bulkStudentIds.length) {
      setBulkStudentsError('Select at least one student.')
      return
    }
    setBulkStudentsError('')
    setBulkEditPreview({ changes, students: bulkStudents.filter((student) => bulkStudentIds.includes(String(student._id))) })
  }

  async function saveBulkStudentChanges() {
    if (!bulkEditPreview || !bulkCollegeId || !bulkStudentIds.length) return
    setIsSavingBulkEdit(true)
    setBulkStudentsError('')
    try {
      const storedAuth = sessionStorage.getItem('lms.auth')
      const auth = storedAuth ? JSON.parse(storedAuth) : null
      if (auth?.user?.role !== 'main_admin' || typeof auth.token !== 'string') {
        onLogout()
        return
      }
      const response = await dashboardFetch(`${API_BASE_URL}/admin/students/bulk`, {
        method: 'PATCH',
        headers: {
          Authorization: 'Bearer ' + auth.token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          collegeId: bulkCollegeId,
          studentIds: bulkStudentIds,
          ...bulkEditPreview.changes,
        }),
      })
      if (response.status === 401 || response.status === 403) {
        onLogout()
        return
      }
      const result = await readResponse(response, onLogout)
      setStudentActionMessage(result.message || 'Selected college students updated.')
      setBulkStudents((current) => current.map((student) => (
        bulkStudentIds.includes(String(student._id))
          ? { ...student, ...bulkEditPreview.changes }
          : student
      )))
      setBulkEditPreview(null)
      setBulkStudentIds([])
      setStudentPage(1)
      setStudentsRetry((retry) => retry + 1)
    } catch (error) {
      setBulkStudentsError(error instanceof Error ? error.message : 'Unable to update the selected students.')
    } finally {
      setIsSavingBulkEdit(false)
    }
  }

  async function deleteBulkStudents() {
    if (!bulkCollegeId || !bulkStudentIds.length) return
    setIsDeletingBulkStudents(true)
    setBulkStudentsError('')
    try {
      const storedAuth = sessionStorage.getItem('lms.auth')
      const auth = storedAuth ? JSON.parse(storedAuth) : null
      if (auth?.user?.role !== 'main_admin' || typeof auth.token !== 'string') {
        onLogout()
        return
      }
      const response = await dashboardFetch(`${API_BASE_URL}/admin/students/bulk`, {
        method: 'DELETE',
        headers: {
          Authorization: 'Bearer ' + auth.token,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ collegeId: bulkCollegeId, studentIds: bulkStudentIds }),
      })
      if (response.status === 401 || response.status === 403) {
        onLogout()
        return
      }
      const result = await readResponse(response, onLogout)
      setIsBulkDeleteConfirmOpen(false)
      setStudentActionMessage(result.message || 'Selected college students deleted.')
      setBulkStudents((current) => current.filter((student) => !bulkStudentIds.includes(String(student._id))))
      setBulkStudentIds([])
      setStudentPage(1)
      setStudentsRetry((retry) => retry + 1)
      await loadOverview(undefined, true)
    } catch (error) {
      setBulkStudentsError(error instanceof Error ? error.message : 'Unable to delete the selected students.')
    } finally {
      setIsDeletingBulkStudents(false)
    }
  }

  const selectView = useCallback((view) => {
    if (view === 'logout') {
      setProfileOpen(false)
      onLogout()
      return
    }
    setVisitedViews((current) => new Set(current).add(view))
    if (view === 'settings') {
      setProfileOpen(false)
      navigate('/admin/settings')
      return
    }
    if (view === 'profile') {
      setProfileOpen(false)
      navigate('/admin/profile')
      return
    }
    if (view === 'complaints') {
      navigate('/admin/support?tab=complaints')
    } else {
      navigate(view === 'overview'
        ? '/admin/dashboard'
        : `/admin/dashboard?section=${encodeURIComponent(view)}`)
    }
    setActiveView(view)
    setSearch('')
    setSearchOpen(false)
    setMobileSearchOpen(false)
    setProfileOpen(false)
    if (view === 'students') {
      setRegistrationTab('all')
      setStudentSearch('')
      setStudentFilter('all')
      setStudentPage(1)
      setStudentActionMessage('')
    }
  }, [navigate, onLogout])

  const handleStudentDetailsOpened = useCallback(() => {
    setApprovalStudentIdToOpen('')
  }, [])
  const handleOpenApprovals = useCallback((studentId) => {
    setApprovalStudentIdToOpen(typeof studentId === 'string' ? studentId : '')
    selectView('independent-approvals')
  }, [selectView])
  const handleProfileBack = useCallback(() => {
    selectView('overview')
  }, [selectView])

  function handleMyProfileClick(event) {
    if (event) {
      event.preventDefault()
      event.stopPropagation()
    }
    setProfileOpen(false)
    navigate('/admin/profile')
  }

  function handleLogoutClick(event) {
    if (event) {
      event.preventDefault()
      event.stopPropagation()
    }
    setProfileOpen(false)
    onLogout()
  }

  const stats = overview?.stats
  const viewTitles = {
    overview: 'Admin Dashboard',
    students: 'Students',
    'independent-approvals': 'Student Approval',
    colleges: 'Colleges',
    courses: 'Course Management',
    'assignment-reviews': 'Assignment Reviews',
    enrollments: 'Enrollments',
    reports: 'Reports & Analytics',
    notifications: 'Notifications',
    feedback: 'Feedback',
    complaints: 'Complaints',
    settings: 'Settings',
    profile: 'Admin Profile',
  }
  return (
    <div className={`admin-app is-main-admin${isSidebarExpanded ? '' : ' admin-app--sidebar-collapsed'}`} data-theme={isDark ? 'dark' : 'light'} data-active-view={activeView}>
      <aside
        ref={sidebarRef}
        className={`admin-sidebar${isSidebarExpanded ? ' admin-sidebar--open' : ''}`}
        onClick={handleSidebarInteraction}
        onPointerDown={handleSidebarInteraction}
        onPointerMove={handleSidebarInteraction}
        onKeyDown={handleSidebarInteraction}
        onFocusCapture={handleSidebarInteraction}
      >
        <nav
          className="admin-nav"
          aria-label="Admin navigation"
          onScroll={handleSidebarInteraction}
        >
          {navigation.map((item) => (
            <React.Fragment key={item.id}>
              {item.group && <div className="admin-nav__group">{item.group}</div>}
              <button
                type="button"
                className={`admin-nav__item${activeView === item.id ? ' is-active' : ''}`}
                aria-current={activeView === item.id ? 'page' : undefined}
                onClick={() => selectView(item.id)}
              >
                <span className="admin-nav__icon"><AdminNavigationIcon name={item.id} /></span>
                <span>{item.label}</span>
              </button>
            </React.Fragment>
          ))}
        </nav>
      </aside>

      <main ref={adminMainRef} className="admin-main">
        <header className="admin-topbar">
          <button
            ref={sidebarMenuToggleRef}
            type="button"
            className="admin-menu-toggle"
            aria-label={isSidebarExpanded ? 'Close sidebar' : 'Open sidebar'}
            aria-expanded={isSidebarExpanded}
            onClick={() => {
              if (isSidebarExpanded) {
                closeSidebar()
              } else {
                setSidebarOpen(true)
                setSidebarCollapsed(false)
              }
            }}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>
          <a
            className="admin-topbar__brand"
            href="/admin/dashboard"
            aria-label="Go to Admin Dashboard home"
            onClick={(event) => {
              event.preventDefault()
              selectView('overview')
              adminMainRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
            }}
          >
            <img className="admin-brand__image" src="/logo.png" alt="aiHustle" />
          </a>
          <button
            type="button"
            className="admin-home-button"
            aria-label="Go to home"
            title="Home"
            onClick={() => selectView('overview')}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z" />
            </svg>
          </button>
          <div className="admin-topbar__right">
            <div
              className={`admin-search-shell${mobileSearchOpen ? ' admin-search-shell--mobile-open' : ''}`}
              onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) {
                  setSearchOpen(false)
                  setMobileSearchOpen(false)
                }
              }}
            >
              <button
                type="button"
                className="admin-search-mobile-toggle"
                aria-label="Search administrative tasks"
                aria-expanded={mobileSearchOpen}
                onClick={() => {
                  setMobileSearchOpen(true)
                  setSearchOpen(true)
                }}
              >⌕</button>
              <label className="admin-search">
                <span aria-hidden="true">⌕</span>
                <input
                  ref={searchInputRef}
                  type="search"
                  placeholder="Search admin tasks..."
                  aria-label="Search administrative tasks and activities"
                  value={search}
                  onFocus={() => setSearchOpen(true)}
                  onChange={(event) => {
                    setSearch(event.target.value)
                    setSearchOpen(true)
                  }}
                />
                <kbd>⌘ K</kbd>
              </label>
              {searchOpen && search.trim() && (
                <div className="admin-search-results" role="listbox" aria-label="Administrative search results">
                  {searchResults.length ? searchResults.map((result) => (
                    <button
                      type="button"
                      role="option"
                      aria-selected="false"
                      key={result.view}
                      onClick={() => selectView(result.view)}
                    >
                      <strong>{result.title}</strong>
                      <span>{result.description}</span>
                    </button>
                  )) : (
                    <p className="admin-search-results__empty">No administrative actions match this search.</p>
                  )}
                </div>
              )}
            </div>
            <button
              type="button"
              className="admin-icon-button admin-theme-toggle"
              aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
              aria-pressed={isDark}
              title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
              onClick={onToggleTheme}
            >
              {isDark ? (
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <circle cx="12" cy="12" r="4" />
                  <path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42" />
                </svg>
              ) : (
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M20.5 15.3A8.5 8.5 0 0 1 8.7 3.5 8.5 8.5 0 1 0 20.5 15.3Z" />
                </svg>
              )}
            </button>
            <div className="admin-notification-menu" ref={notificationMenuRef}>
              <button
                type="button"
                className="admin-icon-button"
                aria-label={notificationCountError
                  ? 'Notifications, unread count unavailable'
                  : unreadNotificationCount
                    ? `Notifications, ${unreadNotificationCount} unread`
                    : 'Notifications'}
                title={notificationCountError || undefined}
                aria-haspopup="dialog"
                aria-expanded={notificationOpen}
                aria-controls="admin-notification-dropdown"
                onClick={() => {
                  setNotificationOpen((open) => !open)
                  void refreshUnreadNotificationCount()
                }}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" />
                </svg>
                {unreadNotificationCount > 0 && (
                  <span className="admin-notification-count" aria-hidden="true">
                    {unreadNotificationCount > 99 ? '99+' : unreadNotificationCount}
                  </span>
                )}
              </button>
              {notificationOpen && (
                <section
                  className="admin-notification-dropdown"
                  id="admin-notification-dropdown"
                  role="dialog"
                  aria-label="Recent notifications"
                >
                  <header className="admin-notification-dropdown__header">
                    <h2>Recent notifications</h2>
                    <button
                      type="button"
                      aria-label="Close notifications"
                      onClick={() => setNotificationOpen(false)}
                    >
                      <svg viewBox="0 0 24 24" aria-hidden="true">
                        <path d="m6 6 12 12M18 6 6 18" />
                      </svg>
                    </button>
                  </header>
                  <div className="admin-notification-dropdown__body">
                    <NotificationFeed
                      role="main_admin"
                      onLogout={onLogout}
                      limit={5}
                      onUnreadCountChange={handleUnreadCountChange}
                      onOpenApprovals={(studentId) => {
                        setApprovalStudentIdToOpen(typeof studentId === 'string' ? studentId : '')
                        setNotificationOpen(false)
                        selectView('independent-approvals')
                      }}
                    />
                  </div>
                  <footer className="admin-notification-dropdown__footer">
                    <button
                      type="button"
                      onClick={() => {
                        setNotificationOpen(false)
                        selectView('notifications')
                      }}
                    >
                      View all notifications
                    </button>
                  </footer>
                </section>
              )}
            </div>
            <div className="admin-profile-menu" ref={profileMenuRef}>
              <button
                type="button"
                className="admin-profile"
                aria-haspopup="menu"
                aria-expanded={profileOpen}
                onClick={() => setProfileOpen((open) => !open)}
              >
                <span className="admin-avatar">
                  {user?.avatarUrl ? (
                    <img src={user.avatarUrl} alt="Avatar" className="admin-avatar__img" />
                  ) : (
                    (email || 'A').slice(0, 1).toUpperCase()
                  )}
                </span>
                <span className="admin-profile__label"><strong>{user?.fullName || user?.name || 'Admin account'}</strong></span>
                <span className="admin-profile__chevron">⌄</span>
              </button>
              {profileOpen && (
                <div className="admin-profile-dropdown" role="menu">
                  <strong>{user?.fullName || user?.name || 'Admin account'}</strong>
                  <span className="admin-profile-dropdown__email">{email || 'Email unavailable'}</span>
                  <button
                    type="button"
                    role="menuitem"
                    className="admin-profile-dropdown__profile-btn"
                    onClick={handleMyProfileClick}
                  >
                    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
                      <circle cx="12" cy="7" r="4" />
                    </svg>
                    <span>My Profile</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="admin-profile-dropdown__logout"
                    onClick={handleLogoutClick}
                  >
                    Logout
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        <div className="admin-content">
          {loadError && (
            <div className="admin-alert" role="alert">
              <span>{loadError}</span>
              <button type="button" onClick={() => loadOverview(undefined, true)}>Retry</button>
            </div>
          )}

          {activeView === 'overview' && (
            <>
              <section className="admin-page-heading admin-page-heading--overview">
                <div className="admin-page-heading__copy">
                  <p className="admin-eyebrow">WORKSPACE</p>
                  <h1>Administrator</h1>
                </div>
                <img
                  className="admin-page-heading__illustration"
                  src="/admin-learning-illustration.svg"
                  alt=""
                  aria-hidden="true"
                />
                <div className="admin-page-heading__actions">
                  <button type="button" className="admin-button admin-button--primary" onClick={openReportDialog}>
                    <span aria-hidden="true">⇩</span> Export Report
                  </button>
                </div>
              </section>

              <div className="admin-page-body">
              <section className="admin-metrics" aria-label="Platform statistics">
                <MetricCard label="Total Students" value={isLoading ? '…' : stats?.totalStudents ?? '—'} icon="♙" tone="sage" />
                <MetricCard label="Total Colleges" value={isLoading ? '…' : stats?.totalColleges ?? '—'} icon="▦" tone="gold" />
                <MetricCard label="Total Courses" value={isLoading ? '…' : stats?.totalCourses ?? '—'} icon="▤" tone="blue" />
              </section>

              <section className="admin-analytics-grid">
                <article className="admin-panel">
                  <div className="admin-panel__heading">
                    <div>
                      <h2>Learning Engagement</h2>
                      <p>Enrollment activity over the {
                        { '7d': 'last 7 days', '30d': 'last 30 days', '3m': 'last 3 months', '6m': 'last 6 months' }[engagementPeriod]
                      }</p>
                    </div>
                    <select
                      aria-label="Learning engagement date range"
                      value={engagementPeriod}
                      onChange={(event) => setEngagementPeriod(event.target.value)}
                    >
                      <option value="7d">Last 7 days</option>
                      <option value="30d">Last 30 days</option>
                      <option value="3m">Last 3 months</option>
                      <option value="6m">Last 6 months</option>
                    </select>
                  </div>
                  {isLoadingEngagement
                    ? <div className="admin-loading">Loading enrollment data…</div>
                    : engagementError
                      ? (
                        <div className="admin-chart-error" role="alert">
                          <p>{engagementError}</p>
                          <button
                            type="button"
                            className="admin-text-button"
                            onClick={() => setEngagementRetry((retry) => retry + 1)}
                          >Try again</button>
                        </div>
                      )
                      : engagement.length
                        ? <EngagementChart engagement={engagement} period={engagementPeriod} />
                        : <EmptyState title="No enrollment records for this period">
                          Enrollment activity will appear here when records are available in the selected date range.
                        </EmptyState>}
                </article>
                <article className="admin-panel">
                  <div className="admin-panel__heading">
                    <div><h2>Course Completion</h2><p>Progress across eligible course enrollments</p></div>
                    <span className="admin-panel__period">All courses</span>
                  </div>
                  {isLoading
                    ? <div className="admin-loading">Loading completion data…</div>
                    : (
                      <CourseCompletionChart
                        courseCompletion={overview?.courseCompletion}
                      />
                    )}
                </article>
              </section>

              <section className="admin-bottom-grid">
                <article className="admin-panel">
                  <div className="admin-panel__heading admin-panel__heading--registrations">
                    <div><h2>Recent Student Registrations</h2><p>Latest Hustler and college student accounts</p></div>
                    <button className="admin-text-button" type="button" onClick={() => selectView('students')}>View all <span>→</span></button>
                  </div>
                  <div className="admin-tabs" role="tablist" aria-label="Student type">
                    {[
                      ['all', 'All Students'],
                      ['independent', 'Hustler'],
                      ['college', 'College'],
                    ].map(([studentType, label]) => (
                      <button
                        key={studentType}
                        type="button"
                        role="tab"
                        aria-selected={registrationTab === studentType}
                        className={registrationTab === studentType ? 'is-selected' : ''}
                        onClick={() => setRegistrationTab(studentType)}
                      >{label}</button>
                    ))}
                  </div>
                  {isLoading
                    ? <div className="admin-loading">Loading registrations…</div>
                    : <RegistrationsTable users={shownRegistrations.slice(0, 5)} emptyMessage="New registrations will appear here when available." />}
                </article>
                <article className="admin-panel">
                  <div className="admin-panel__heading admin-panel__heading--registrations">
                    <div><h2>Recent Course Registrations</h2><p>Latest courses added to the catalog</p></div>
                    <button className="admin-text-button" type="button" onClick={() => selectView('courses')}>View all <span>→</span></button>
                  </div>
                  {isLoading
                    ? <div className="admin-loading">Loading courses…</div>
                    : <CourseRegistrationsTable courses={recentCourses} />}
                </article>
              </section>
              </div>
            </>
          )}

          {activeView === 'students' && (
            <div className="admin-students-page">
              <section className="admin-page-heading admin-page-heading--overview admin-page-heading--students">
                <div className="admin-page-heading__copy">
                  <p className="admin-eyebrow">USER MANAGEMENT</p>
                  <h1>{viewTitles[activeView]}</h1>
                  <p>Hustlers and college students registered in the LMS.</p>
                </div>
              </section>

              <section className="admin-panel admin-students-management" aria-label="Student management">
                <div className="admin-students-actions" ref={studentDataActionsRef}>
                  <div
                    className="admin-student-data-menu"
                    onBlur={(event) => {
                      if (!event.currentTarget.contains(event.relatedTarget)) setSingleDataMenuOpen(false)
                    }}
                  >
                    <button
                      type="button"
                      className="admin-button admin-button--primary"
                      aria-haspopup="menu"
                      aria-controls="single-student-data-menu"
                      aria-expanded={singleDataMenuOpen}
                      onClick={() => {
                        setSingleDataMenuOpen((open) => !open)
                        setBulkDataMenuOpen(false)
                      }}
                    >
                      Single Data <span aria-hidden="true">⌄</span>
                    </button>
                    {singleDataMenuOpen && (
                      <div id="single-student-data-menu" className="admin-student-data-menu__items" role="menu" aria-label="Single student actions">
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setSingleDataMenuOpen(false)
                            openStudentModal()
                          }}
                        >Add Single Student</button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setStudentManageSearch('')
                            setStudentManageError('')
                            setStudentManageAction('edit')
                            setSingleDataMenuOpen(false)
                          }}
                        >Edit Single Student</button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setStudentManageSearch('')
                            setStudentManageError('')
                            setStudentManageAction('delete')
                            setSingleDataMenuOpen(false)
                          }}
                        >Delete Single Student</button>
                      </div>
                    )}
                  </div>
                  <div
                    className="admin-student-data-menu"
                    onBlur={(event) => {
                      if (!event.currentTarget.contains(event.relatedTarget)) setBulkDataMenuOpen(false)
                    }}
                  >
                    <button
                      type="button"
                      className="admin-button admin-button--secondary"
                      aria-haspopup="menu"
                      aria-controls="bulk-student-data-menu"
                      aria-expanded={bulkDataMenuOpen}
                      onClick={() => {
                        setBulkDataMenuOpen((open) => !open)
                        setSingleDataMenuOpen(false)
                      }}
                    >
                      Bulk Data <span aria-hidden="true">⌄</span>
                    </button>
                    {bulkDataMenuOpen && (
                      <div id="bulk-student-data-menu" className="admin-student-data-menu__items" role="menu" aria-label="Bulk student actions">
                        <button type="button" role="menuitem" onClick={() => openBulkDataAction('add')}>Add Bulk Students</button>
                        <button type="button" role="menuitem" onClick={() => openBulkDataAction('edit')}>Edit Bulk Students</button>
                        <button type="button" role="menuitem" onClick={() => openBulkDataAction('delete')}>Delete Bulk Students</button>
                      </div>
                    )}
                  </div>
                </div>
                {studentActionMessage && (
                  <div className="admin-import-result" role="status">
                    {studentActionMessage}
                    <button
                      type="button"
                      className="admin-text-button"
                      aria-label="Dismiss success message"
                      onClick={() => setStudentActionMessage('')}
                    >Dismiss</button>
                  </div>
                )}
                {studentsError && (
                  <div className="admin-alert" role="alert">
                    <span>{studentsError}</span>
                    <button type="button" onClick={() => setStudentsRetry((retry) => retry + 1)}>Retry</button>
                  </div>
                )}
                <div className="admin-students-controls">
                  <label className="admin-students-search">
                    <span aria-hidden="true">⌕</span>
                    <input
                      type="search"
                      placeholder="Search by name, username, email or student ID"
                      aria-label="Search students by name, username, email or student ID"
                      value={studentSearch}
                      onChange={(event) => {
                        setStudentSearch(event.target.value)
                        setStudentPage(1)
                      }}
                    />
                  </label>
                  <label className="admin-students-filter">
                    <span>Filter Students</span>
                    <select
                      aria-label="Filter Students"
                      value={studentFilter}
                      onChange={(event) => {
                        const value = event.target.value
                        if (value === 'clear') {
                          setStudentSearch('')
                          setStudentFilter('all')
                          setRegistrationTab('all')
                        } else {
                          setStudentFilter(value)
                          setRegistrationTab('all')
                        }
                        setStudentPage(1)
                      }}
                    >
                      <option value="all">All Students</option>
                      <option value="independent">Hustlers</option>
                      <optgroup label="College Name">
                        {colleges.map((college) => (
                          <option key={`name-${college.id}`} value={`college-name:${college.id}`}>
                            {college.name}
                          </option>
                        ))}
                      </optgroup>
                      <option value="clear">Clear Filter</option>
                    </select>
                  </label>
                </div>

                {bulkDataAction === 'add' && (
                  <section
                    className="admin-student-import"
                    id="admin-bulk-student-import"
                    aria-labelledby="student-import-title"
                  >
                    <div className="admin-student-import__heading">
                      <div>
                        <h2 id="student-import-title">Add Bulk Students</h2>
                        <p>Upload a CSV or XLSX with Full Name, Student ID, Email, Department, and Batch.</p>
                      </div>
                      <div className="admin-student-import__heading-actions">
                        <span className="admin-student-import__badge">No emails sent</span>
                        <button type="button" className="admin-text-button" onClick={() => openBulkDataAction('')}>Close</button>
                      </div>
                    </div>
                    <form className="admin-student-import__form" onSubmit={previewCollegeStudents}>
                      <label>
                        <span>College</span>
                        <select
                          value={selectedCollegeId}
                          onChange={(event) => {
                            setSelectedCollegeId(event.target.value)
                            setStudentImportPreview(null)
                          }}
                          disabled={isLoadingColleges || !colleges.length}
                          required
                        >
                          <option value="">{isLoadingColleges ? 'Loading colleges…' : 'Select a college'}</option>
                          {colleges.map((college) => (
                            <option key={college.id} value={college.id}>{college.name}</option>
                          ))}
                        </select>
                      </label>
                      <label>
                        <span>Student file</span>
                        <input
                          type="file"
                          accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                          onChange={(event) => {
                            setStudentCsv(event.target.files?.[0] || null)
                            setStudentCsvText('')
                            setStudentImportPreview(null)
                            setStudentImportResult(null)
                            setStudentImportError('')
                          }}
                          required
                        />
                      </label>
                      <button
                        className="admin-button admin-button--primary"
                        type="submit"
                        disabled={isPreviewingStudentImport || isImportingStudents || isLoadingColleges || !colleges.length || !studentCsv}
                      >
                        {isPreviewingStudentImport ? 'Validating…' : 'Preview records'}
                      </button>
                    </form>
                    {collegeLoadError && <p className="admin-inline-error" role="alert">{collegeLoadError}</p>}
                    {!isLoadingColleges && !collegeLoadError && !colleges.length && (
                      <p className="admin-inline-error" role="status">No colleges are available. Add a college before importing students.</p>
                    )}
                    {studentImportError && <p className="admin-inline-error" role="alert">{studentImportError}</p>}
                    {studentImportPreview && (
                      <div className="admin-bulk-preview">
                        <div className="admin-bulk-preview__heading">
                          <strong>Preview: {studentImportPreview.summary.valid} valid · {studentImportPreview.summary.invalid} need attention</strong>
                          {studentImportPreview.summary.invalid === 0 && (
                            <button
                              className="admin-button admin-button--primary"
                              type="button"
                              disabled={isImportingStudents}
                              onClick={importCollegeStudents}
                            >{isImportingStudents ? 'Importing…' : `Confirm import of ${studentImportPreview.summary.valid} students`}</button>
                          )}
                        </div>
                        <div className="admin-table-wrap">
                          <table className="admin-table">
                            <thead><tr><th>Name</th><th>Student ID</th><th>Email</th><th>Department</th><th>Batch</th><th>Validation</th></tr></thead>
                            <tbody>
                              {studentImportPreview.preview.slice(0, 100).map((row) => (
                                <tr key={row.row}>
                                  <td>{row.fullName || '—'}</td>
                                  <td>{row.studentId || '—'}</td>
                                  <td>{row.email || '—'}</td>
                                  <td>{row.department || '—'}</td>
                                  <td>{row.batch || '—'}</td>
                                  <td>{row.errors.length ? row.errors.join(' ') : 'Ready'}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                        {studentImportPreview.preview.length > 100 && (
                          <p className="admin-student-picker__hint">Showing the first 100 of {studentImportPreview.preview.length} rows. All rows are validated before import.</p>
                        )}
                        {studentImportPreview.summary.invalid > 0 && (
                          <p className="admin-inline-error" role="status">Resolve invalid records in the source file and upload it again. No records have been imported.</p>
                        )}
                      </div>
                    )}
                    {studentImportResult && (
                      <div className="admin-import-result" role="status">
                        <strong>Import complete: {studentImportResult.summary.imported} imported, {studentImportResult.summary.failed} failed.</strong>
                        <p>{studentImportResult.message}</p>
                        {studentImportResult.failures?.length > 0 && (
                          <ul>
                            {studentImportResult.failures.map((failure) => (
                              <li key={`${failure.row}-${failure.studentId}-${failure.email}`}>
                                Row {failure.row}{failure.studentId ? ` · ${failure.studentId}` : ''}: {failure.reason}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}
                  </section>
                )}

                {['edit', 'delete'].includes(bulkDataAction) && (
                  <section className="admin-student-import admin-bulk-management" aria-labelledby="bulk-student-management-title">
                    <div className="admin-student-import__heading">
                      <div>
                        <h2 id="bulk-student-management-title">
                          {bulkDataAction === 'edit' ? 'Edit Bulk Students' : 'Delete Bulk Students'}
                        </h2>
                        <p>
                          {bulkDataAction === 'edit'
                            ? 'Choose a college, select its students, then preview department or batch updates.'
                            : 'Choose a college first. Selecting a college never deletes records.'}
                        </p>
                      </div>
                      <button
                        type="button"
                        className="admin-text-button"
                        onClick={() => openBulkDataAction('')}
                      >Close</button>
                    </div>
                    <label className="admin-student-picker__search">
                      <span>College</span>
                      <select
                        value={bulkCollegeId}
                        onChange={(event) => {
                          setBulkCollegeId(event.target.value)
                          setBulkEditPreview(null)
                          setIsBulkDeleteConfirmOpen(false)
                        }}
                        disabled={isLoadingColleges || !colleges.length}
                        required
                      >
                        <option value="">{isLoadingColleges ? 'Loading colleges…' : 'Select a college'}</option>
                        {colleges.map((college) => <option key={college.id} value={college.id}>{college.name}</option>)}
                      </select>
                    </label>
                    {bulkStudentsError && <p className="admin-inline-error" role="alert">{bulkStudentsError}</p>}
                    {bulkCollegeId && (
                      <>
                        <div className="admin-bulk-selection-heading">
                          <span>{bulkStudentIds.length} selected · {bulkStudents.length} students in this college</span>
                          <label>
                            <input
                              type="checkbox"
                              checked={bulkStudents.length > 0 && bulkStudentIds.length === bulkStudents.length}
                              onChange={(event) => {
                                setBulkStudentIds(event.target.checked ? bulkStudents.map((student) => String(student._id)) : [])
                                setBulkEditPreview(null)
                              }}
                              disabled={!bulkStudents.length || bulkStudents.length > 5000}
                            />
                            Select all
                          </label>
                        </div>
                        {isLoadingBulkStudents
                          ? <div className="admin-loading">Loading students for this college…</div>
                          : bulkStudents.length
                            ? (
                              <div className="admin-table-wrap admin-bulk-students-table">
                                <table className="admin-table">
                                  <thead><tr><th>Select</th><th>Name</th><th>Student ID</th><th>Email</th><th>Department</th><th>Batch</th></tr></thead>
                                  <tbody>
                                    {bulkStudents.map((student) => (
                                      <tr key={student._id}>
                                        <td>
                                          <input
                                            type="checkbox"
                                            aria-label={`Select ${student.fullName || 'student'}`}
                                            checked={bulkStudentIds.includes(String(student._id))}
                                            onChange={() => toggleBulkStudent(String(student._id))}
                                          />
                                        </td>
                                        <td>{student.fullName || 'Unnamed student'}</td>
                                        <td>{student.studentId || student.username || '—'}</td>
                                        <td>{student.email || '—'}</td>
                                        <td>{student.department || '—'}</td>
                                        <td>{student.batch || '—'}</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            )
                            : !bulkStudentsError && <p className="admin-student-no-data">No students belong to this college.</p>}
                      </>
                    )}
                    {bulkDataAction === 'edit' && bulkCollegeId && bulkStudents.length > 0 && (
                      <div className="admin-bulk-edit-controls">
                        <label className="admin-report-field">
                          <span>Set department</span>
                          <input
                            maxLength={120}
                            value={bulkStudentChanges.department}
                            onChange={(event) => setBulkStudentChanges((current) => ({ ...current, department: event.target.value }))}
                          />
                        </label>
                        <label className="admin-report-field">
                          <span>Set batch</span>
                          <input
                            maxLength={80}
                            value={bulkStudentChanges.batch}
                            onChange={(event) => setBulkStudentChanges((current) => ({ ...current, batch: event.target.value }))}
                          />
                        </label>
                        <button
                          type="button"
                          className="admin-button admin-button--secondary"
                          onClick={previewBulkStudentChanges}
                          disabled={!bulkStudentIds.length || isSavingBulkEdit}
                        >Preview changes</button>
                      </div>
                    )}
                    {bulkEditPreview && (
                      <div className="admin-bulk-preview">
                        <strong>Review updates for {bulkEditPreview.students.length} selected students</strong>
                        <p>{Object.entries(bulkEditPreview.changes).map(([field, value]) => `${field}: ${value}`).join(' · ')}</p>
                        <ul>
                          {bulkEditPreview.students.map((student) => (
                            <li key={student._id}>
                              {student.fullName} · {student.email}
                              {Object.entries(bulkEditPreview.changes).map(([field, value]) => ` · ${field}: ${value}`).join('')}
                            </li>
                          ))}
                        </ul>
                        <button
                          type="button"
                          className="admin-button admin-button--primary"
                          onClick={saveBulkStudentChanges}
                          disabled={isSavingBulkEdit}
                        >{isSavingBulkEdit ? 'Saving…' : 'Confirm and save changes'}</button>
                      </div>
                    )}
                    {bulkDataAction === 'delete' && bulkCollegeId && bulkStudentIds.length > 0 && (
                      <div className="admin-bulk-delete-controls">
                        <p>{bulkStudentIds.length} student{bulkStudentIds.length === 1 ? '' : 's'} selected for deletion.</p>
                        <button
                          type="button"
                          className="admin-button admin-button--danger"
                          onClick={() => setIsBulkDeleteConfirmOpen(true)}
                          disabled={isDeletingBulkStudents}
                        >Review deletion</button>
                      </div>
                    )}
                  </section>
                )}

                <div className="admin-tabs admin-students-tabs" role="tablist" aria-label="Student category">
                  {[
                    ['all', 'All Students'],
                    ['independent', 'Hustler'],
                    ['college', 'College'],
                  ].map(([studentType, label]) => (
                    <button
                      key={studentType}
                      type="button"
                      role="tab"
                      aria-selected={registrationTab === studentType}
                      className={registrationTab === studentType ? 'is-selected' : ''}
                      onClick={() => {
                        setRegistrationTab(studentType)
                        setStudentPage(1)
                      }}
                    >{label}</button>
                  ))}
                </div>

                <div className="admin-panel__heading admin-panel__heading--registrations admin-students-table-heading">
                  <div>
                    <h2>Student Registrations</h2>
                    <p>{studentTotal} student{studentTotal === 1 ? '' : 's'}</p>
                  </div>
                </div>
                {isLoadingStudents && students.length === 0
                  ? <div className="admin-loading">Loading registrations…</div>
                  : studentsError && students.length === 0
                    ? null
                    : (
                      <StudentManagementTable
                        students={students}
                        onViewDetails={openStudentDetails}
                        onViewCodes={openStudentReferralCodes}
                      />
                    )}
                <div className="admin-students-load-more" ref={studentsLoadMoreRef} aria-live="polite">
                  <span>
                    {studentTotal
                      ? `${Math.min(students.length, studentTotal)} of ${studentTotal} students loaded`
                      : '0 students'}
                  </span>
                  {isLoadingStudents && students.length > 0 && <span role="status">Loading more students…</span>}
                </div>
              </section>
            </div>
          )}

          {visitedViews.has('colleges') && (
            <div hidden={activeView !== 'colleges'}>
              <React.Suspense fallback={<AdminSectionFallback />}>
                <MemoizedCollegesManagement onLogout={onLogout} />
              </React.Suspense>
            </div>
          )}
          {visitedViews.has('courses') && (
            <div hidden={activeView !== 'courses'}>
              <React.Suspense fallback={<AdminSectionFallback />}>
                <MemoizedAdminCourseManagement onLogout={onLogout} />
              </React.Suspense>
            </div>
          )}
          {visitedViews.has('assignment-reviews') && (
            <div hidden={activeView !== 'assignment-reviews'}>
              <React.Suspense fallback={<AdminSectionFallback />}>
                <MemoizedAdminAssignmentReviews onLogout={onLogout} />
              </React.Suspense>
            </div>
          )}
          {visitedViews.has('enrollments') && (
            <div hidden={activeView !== 'enrollments'}>
              <React.Suspense fallback={<AdminSectionFallback />}>
                <MemoizedEnrollmentManagement onLogout={onLogout} />
              </React.Suspense>
            </div>
          )}
          {visitedViews.has('independent-approvals') && (
            <div hidden={activeView !== 'independent-approvals'}>
              <React.Suspense fallback={<AdminSectionFallback />}>
                <MemoizedIndependentStudentApprovals
                  onLogout={onLogout}
                  studentIdToOpen={approvalStudentIdToOpen}
                  onStudentDetailsOpened={handleStudentDetailsOpened}
                />
              </React.Suspense>
            </div>
          )}
          {visitedViews.has('complaints') && (
            <div hidden={activeView !== 'complaints'}>
              <React.Suspense fallback={<AdminSectionFallback />}>
                <MemoizedAdminSupport
                  user={user}
                  onLogout={onLogout}
                  isDark={isDark}
                  embedded
                  initialTab={
                    location.pathname.startsWith('/admin/support') &&
                    new URLSearchParams(location.search).get('tab') === 'tickets'
                      ? 'tickets'
                      : 'complaints'
                  }
                />
              </React.Suspense>
            </div>
          )}
          {visitedViews.has('feedback') && (
            <div hidden={activeView !== 'feedback'}>
              <React.Suspense fallback={<AdminSectionFallback />}>
                <MemoizedAdminFeedback />
              </React.Suspense>
            </div>
          )}

          {visitedViews.has('profile') && (
            <div hidden={activeView !== 'profile'}>
              <React.Suspense fallback={<AdminSectionFallback />}>
                <MemoizedAdminProfilePage
                  user={user}
                  onAccountUpdated={onAccountUpdated}
                  onLogout={onLogout}
                  isDark={isDark}
                  onBack={handleProfileBack}
                />
              </React.Suspense>
            </div>
          )}

          {visitedViews.has('reports') && (
            <div className="admin-data-page" hidden={activeView !== 'reports'}>
              <section className="admin-page-heading admin-page-heading--compact">
                <div>
                  <p className="admin-eyebrow">COURSE MANAGEMENT</p>
                  <h1>{viewTitles.reports}</h1>
                  <p>Manage your LMS reports and analytics.</p>
                </div>
              </section>
              <section className="admin-panel admin-view-panel">
                <React.Suspense fallback={<AdminSectionFallback />}>
                  <MemoizedAdminProgressReports onLogout={onLogout} />
                </React.Suspense>
              </section>
            </div>
          )}
          {visitedViews.has('notifications') && (
            <div className="admin-data-page" hidden={activeView !== 'notifications'}>
              <section className="admin-page-heading admin-page-heading--compact">
                <div>
                  <p className="admin-eyebrow">COMMUNICATION & SUPPORT</p>
                  <h1>{viewTitles.notifications}</h1>
                  <p>Manage your LMS notifications.</p>
                </div>
              </section>
              <section className="admin-panel admin-view-panel">
                <React.Suspense fallback={<AdminSectionFallback />}>
                  <MemoizedNotificationFeed
                    role="main_admin"
                    onLogout={onLogout}
                    onOpenApprovals={handleOpenApprovals}
                  />
                </React.Suspense>
              </section>
            </div>
          )}
          {visitedViews.has('settings') && (
            <div className="admin-data-page" hidden={activeView !== 'settings'}>
              <section className="admin-page-heading admin-page-heading--compact">
                <div>
                  <p className="admin-eyebrow">SYSTEM</p>
                  <h1>{viewTitles.settings}</h1>
                  <p>Manage your administrator account and preferences.</p>
                </div>
              </section>
              <section className="admin-panel admin-view-panel">
                <React.Suspense fallback={<AdminSectionFallback />}>
                  <MemoizedAdminSettingsPage
                    user={user}
                    onAccountUpdated={onAccountUpdated}
                    themePreference={themePreference}
                    onSetTheme={onSetTheme}
                    onLogout={onLogout}
                  />
                </React.Suspense>
              </section>
            </div>
          )}
        </div>
      </main>
      {reportOpen && (
        <div
          className="admin-report-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !isExportingReport) setReportOpen(false)
          }}
        >
          <section className="admin-report-dialog" role="dialog" aria-modal="true" aria-labelledby="admin-report-title">
            <div className="admin-report-dialog__heading">
              <div>
                <p className="admin-eyebrow">DATABASE REPORTS</p>
                <h2 id="admin-report-title">Export report</h2>
                <p>Reports use current LMS student, college, course, and enrollment records.</p>
              </div>
              <button
                type="button"
                className="admin-report-dialog__close"
                aria-label="Close report dialog"
                disabled={isExportingReport}
                onClick={() => setReportOpen(false)}
              >×</button>
            </div>
            <form onSubmit={exportSelectedReport}>
              <label className="admin-report-field">
                <span>Report type</span>
                <select autoFocus value={reportType} onChange={(event) => {
                  setReportType(event.target.value)
                  setReportError('')
                  setSelectedReportStudent(null)
                  setReportStudentQuery('')
                  setReportStudentResults([])
                }}>
                  <option value="college">College report</option>
                  <option value="student">Individual student report card</option>
                  <option value="college_students">College students report</option>
                  <option value="all">All students report</option>
                </select>
              </label>

              {(reportType === 'college' || reportType === 'college_students') && (
                <label className="admin-report-field">
                  <span>College</span>
                  <select
                    value={reportCollegeId}
                    onChange={(event) => setReportCollegeId(event.target.value)}
                    required
                    disabled={isLoadingReportColleges || Boolean(reportCollegesError) || !reportColleges.length}
                  >
                    <option value="">
                      {isLoadingReportColleges ? 'Loading colleges…' : reportColleges.length ? 'Select a college' : 'No colleges available'}
                    </option>
                    {reportColleges.map((college) => (
                      <option key={college.id} value={college.id}>{college.name}</option>
                    ))}
                  </select>
                </label>
              )}
              {reportCollegesError && (reportType === 'college' || reportType === 'college_students') && (
                <p className="admin-inline-error" role="alert">{reportCollegesError}</p>
              )}

              {reportType === 'student' && (
                <div className="admin-report-field admin-report-student-picker">
                  <label htmlFor="admin-report-student">Find student</label>
                  <input
                    id="admin-report-student"
                    type="search"
                    value={reportStudentQuery}
                    placeholder="Search by name, username, or email"
                    autoComplete="off"
                    onChange={(event) => {
                      setReportStudentQuery(event.target.value)
                      setSelectedReportStudent(null)
                      setReportError('')
                    }}
                  />
                  {reportLookupLoading && <span className="admin-report-hint">Searching current student records…</span>}
                  {!reportLookupLoading && reportStudentQuery.trim().length >= 2 && !selectedReportStudent && (
                    <div className="admin-report-student-results">
                      {reportStudentResults.length ? reportStudentResults.map((student) => (
                        <button
                          type="button"
                          key={`${student.accountCollection}-${student.id}`}
                          onClick={() => {
                            setSelectedReportStudent(student)
                            setReportStudentQuery(`${student.name} · ${student.email}`)
                            setReportStudentResults([])
                          }}
                        >
                          <strong>{student.name}</strong>
                          <span>{student.email} · {student.studentType === 'college' ? student.collegeName || 'College student' : 'Hustler'}</span>
                        </button>
                      )) : (
                        <p className="admin-report-hint">No matching students found.</p>
                      )}
                    </div>
                  )}
                  {selectedReportStudent && (
                    <span className="admin-report-hint" role="status">
                      Selected: {selectedReportStudent.studentType === 'college' ? 'College student' : 'Hustler'}
                    </span>
                  )}
                </div>
              )}

              <p className="admin-report-hint">
                Download as CSV, which opens in Excel. The export contains live records only; no report data is generated when records are absent.
              </p>
              {reportError && <p className="admin-inline-error" role="alert">{reportError}</p>}
              <div className="admin-report-dialog__actions">
                <button type="button" className="admin-button admin-button--secondary" disabled={isExportingReport} onClick={() => setReportOpen(false)}>Cancel</button>
                <button
                  type="submit"
                  className="admin-button admin-button--primary"
                  disabled={
                    isExportingReport ||
                    Boolean(reportCollegesError && (reportType === 'college' || reportType === 'college_students')) ||
                    (isLoadingReportColleges && (reportType === 'college' || reportType === 'college_students'))
                  }
                >
                  {isExportingReport ? 'Preparing report…' : 'Export CSV'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
      {isStudentModalOpen && (
        <div
          className="admin-report-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !isCreatingStudent) setIsStudentModalOpen(false)
          }}
        >
          <section className="admin-report-dialog admin-student-dialog" role="dialog" aria-modal="true" aria-labelledby="admin-student-dialog-title">
            <div className="admin-report-dialog__heading">
              <div>
                <p className="admin-eyebrow">STUDENT MANAGEMENT</p>
                <h2 id="admin-student-dialog-title">Add a student</h2>
                <p>Create a login for a Hustler or college student.</p>
              </div>
              <button
                type="button"
                className="admin-report-dialog__close"
                aria-label="Close student form"
                disabled={isCreatingStudent}
                onClick={() => setIsStudentModalOpen(false)}
              >×</button>
            </div>
            <form className="admin-student-form" onSubmit={createSingleStudent}>
              <label className="admin-report-field">
                <span>Student type</span>
                <select
                  value={studentForm.studentType}
                  onChange={(event) => setStudentForm((form) => ({
                    ...form,
                    studentType: event.target.value,
                    studentId: '',
                    collegeId: '',
                  }))}
                >
                  <option value="independent">Hustler</option>
                  <option value="college">College student</option>
                </select>
              </label>
              <label className="admin-report-field">
                <span>Full name</span>
                <input
                  type="text"
                  autoComplete="name"
                  maxLength={120}
                  value={studentForm.fullName}
                  onChange={(event) => setStudentForm((form) => ({ ...form, fullName: event.target.value }))}
                  required
                />
              </label>
              <label className="admin-report-field">
                <span>Email</span>
                <input
                  type="email"
                  autoComplete="email"
                  maxLength={254}
                  value={studentForm.email}
                  onChange={(event) => setStudentForm((form) => ({ ...form, email: event.target.value }))}
                  required
                />
              </label>
              {studentForm.studentType === 'independent' && (
                <label className="admin-report-field">
                  <span>Username</span>
                  <input
                    type="text"
                    autoComplete="username"
                    minLength={3}
                    maxLength={30}
                    value={studentForm.username}
                    onChange={(event) => setStudentForm((form) => ({ ...form, username: event.target.value }))}
                    required
                  />
                </label>
              )}
              {studentForm.studentType === 'college' && (
                <>
                  <label className="admin-report-field">
                    <span>Student ID</span>
                    <input
                      type="text"
                      maxLength={100}
                      value={studentForm.studentId}
                      onChange={(event) => setStudentForm((form) => ({ ...form, studentId: event.target.value }))}
                      required
                    />
                  </label>
                  <label className="admin-report-field">
                    <span>Username (Student ID)</span>
                    <input type="text" value={studentForm.studentId.trim().toLowerCase()} readOnly />
                  </label>
                  <label className="admin-report-field">
                    <span>College</span>
                    <select
                      value={studentForm.collegeId}
                      onChange={(event) => setStudentForm((form) => ({ ...form, collegeId: event.target.value }))}
                      disabled={isLoadingColleges || !colleges.length}
                      required
                    >
                      <option value="">
                        {isLoadingColleges ? 'Loading colleges…' : colleges.length ? 'Select a college' : 'No colleges available'}
                      </option>
                      {colleges.map((college) => (
                        <option key={college.id} value={college.id}>{college.name}</option>
                      ))}
                    </select>
                  </label>
                </>
              )}
              <label className="admin-report-field">
                <span>Password</span>
                <input
                  type="password"
                  autoComplete="new-password"
                  minLength={8}
                  maxLength={72}
                  value={studentForm.password}
                  onChange={(event) => setStudentForm((form) => ({ ...form, password: event.target.value }))}
                  required
                />
              </label>
              <label className="admin-report-field">
                <span>Confirm password</span>
                <input
                  type="password"
                  autoComplete="new-password"
                  minLength={8}
                  maxLength={72}
                  value={studentForm.confirmPassword}
                  onChange={(event) => setStudentForm((form) => ({ ...form, confirmPassword: event.target.value }))}
                  required
                />
              </label>
              {collegeLoadError && studentForm.studentType === 'college' && (
                <p className="admin-inline-error" role="alert">{collegeLoadError}</p>
              )}
              {studentCreateError && <p className="admin-inline-error" role="alert">{studentCreateError}</p>}
              <div className="admin-report-dialog__actions">
                <button
                  type="button"
                  className="admin-button admin-button--secondary"
                  disabled={isCreatingStudent}
                  onClick={() => setIsStudentModalOpen(false)}
                >Cancel</button>
                <button
                  type="submit"
                  className="admin-button admin-button--primary"
                  disabled={isCreatingStudent || (studentForm.studentType === 'college' && (!colleges.length || isLoadingColleges))}
                >
                  {isCreatingStudent ? 'Creating…' : 'Create student'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
      {selectedStudent && (
        <div
          className="admin-report-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setSelectedStudent(null)
          }}
        >
          <section className="admin-report-dialog admin-student-dialog admin-student-detail-dialog" role="dialog" aria-modal="true" aria-labelledby="admin-student-details-title">
            <div className="admin-report-dialog__heading">
              <div>
                <p className="admin-eyebrow">STUDENT DETAILS</p>
                <h2 id="admin-student-details-title">{studentDetails?.student.fullName || selectedStudent.fullName || 'Unnamed student'}</h2>
              </div>
              <button
                type="button"
                className="admin-report-dialog__close"
                aria-label="Close student details"
                onClick={() => setSelectedStudent(null)}
              >×</button>
            </div>
            {studentDetailsLoading && <div className="admin-loading" role="status">Loading student details…</div>}
            {studentDetailsError && (
              <div className="admin-alert" role="alert">
                <span>{studentDetailsError}</span>
                <button type="button" onClick={() => setStudentDetailsRetry((retry) => retry + 1)}>Retry</button>
              </div>
            )}
            {studentDetails && (
              <>
                <section className="admin-student-detail-section" aria-labelledby="admin-student-information-title">
                  <div className="admin-student-detail-section__heading">
                    <h3 id="admin-student-information-title">Student Information</h3>
                    <StatusBadge status={studentDetails.student.status} />
                  </div>
                  <dl className="admin-student-details">
                    <div><dt>Full Name</dt><dd>{studentDetails.student.fullName || 'No data available yet'}</dd></div>
                    <div><dt>Username</dt><dd>{studentDetails.student.username || 'No data available yet'}</dd></div>
                    <div><dt>Email Address</dt><dd>{studentDetails.student.email || 'No data available yet'}</dd></div>
                    <div><dt>Student ID</dt><dd>{studentDetails.student.studentId || 'No data available yet'}</dd></div>
                    {studentDetails.student.studentType === 'college' && (
                      <>
                        <div><dt>College Name</dt><dd>{studentDetails.student.collegeName || 'No data available yet'}</dd></div>
                        <div><dt>College ID</dt><dd>{studentDetails.student.collegeId || 'No data available yet'}</dd></div>
                      </>
                    )}
                    <div><dt>Registration Date</dt><dd>{studentDetails.student.createdAt ? formatDate(studentDetails.student.createdAt) : 'No data available yet'}</dd></div>
                    <div><dt>Account Status</dt><dd><StatusBadge status={studentDetails.student.status} /></dd></div>
                  </dl>
                </section>

                <section className="admin-student-detail-section" aria-labelledby="admin-student-course-summary-title">
                  <div className="admin-student-detail-section__heading">
                    <h3 id="admin-student-course-summary-title">Course Summary</h3>
                  </div>
                  <div className="admin-student-course-summary">
                    {[
                      ['Courses Assigned', studentDetails.summary.coursesAssigned, 'sage'],
                      ['Courses Enrolled', studentDetails.summary.coursesEnrolled, 'teal'],
                      ['Completed Courses', studentDetails.summary.coursesCompleted, 'gold'],
                    ].map(([label, count, tone]) => (
                      <article className={`admin-student-course-summary__card is-${tone}`} key={label}>
                        <span>{label}</span>
                        <strong>{count}</strong>
                      </article>
                    ))}
                  </div>
                </section>

                <section className="admin-student-detail-section" aria-labelledby="admin-student-referral-title">
                  <div className="admin-student-detail-section__heading">
                    <h3 id="admin-student-referral-title">Referral Details</h3>
                  </div>
                  <div className="admin-student-course-summary">
                    {[
                      ['Total Students Referred', studentDetails.summary.studentsReferred ?? 0, 'sage'],
                      ['Successful Registrations', studentDetails.summary.successfulReferrals ?? 0, 'teal'],
                      ['Pending Registrations', studentDetails.summary.pendingReferrals ?? 0, 'gold'],
                    ].map(([label, count, tone]) => (
                      <article className={`admin-student-course-summary__card is-${tone}`} key={label}>
                        <span>{label}</span>
                        <strong>{count}</strong>
                      </article>
                    ))}
                  </div>

                  <h4>Referral Code Used</h4>
                  {studentDetails.student.referralCodeUsed ? (
                    <dl className="admin-student-details">
                      <div>
                        <dt>Referral Code</dt>
                        <dd><code>{studentDetails.student.referralCodeUsed}</code></dd>
                      </div>
                      <div>
                        <dt>Referred By</dt>
                        <dd>{studentDetails.student.referralCodeOwner?.fullName || 'Referrer information unavailable'}</dd>
                      </div>
                      {studentDetails.student.referralCodeOwner?.studentId && (
                        <div>
                          <dt>Referrer Student ID</dt>
                          <dd>{studentDetails.student.referralCodeOwner.studentId}</dd>
                        </div>
                      )}
                      {studentDetails.student.referralCodeOwner?.email && (
                        <div>
                          <dt>Referrer Email</dt>
                          <dd>{studentDetails.student.referralCodeOwner.email}</dd>
                        </div>
                      )}
                    </dl>
                  ) : <p className="admin-student-no-data">No referral code used</p>}
                </section>

              </>
            )}
          </section>
        </div>
      )}
      {referralCodesStudent && (
        <div
          className="admin-report-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              referralCodesRequestRef.current += 1
              setReferralCodesStudent(null)
            }
          }}
        >
          <section
            className="admin-report-dialog admin-student-dialog admin-referral-codes-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="admin-referral-codes-title"
          >
            <div className="admin-report-dialog__heading">
              <div>
                <p className="admin-eyebrow">STUDENT REFERRAL CODES</p>
                <h2 id="admin-referral-codes-title">
                  {referralCodesStudent.fullName || 'Unnamed student'} · {referralCodesStudent.studentId || 'No Student ID'}
                </h2>
              </div>
              <button
                type="button"
                className="admin-report-dialog__close"
                aria-label="Close referral codes"
                onClick={() => {
                  referralCodesRequestRef.current += 1
                  setReferralCodesStudent(null)
                }}
              >×</button>
            </div>
            {referralCodesLoading && <div className="admin-loading" role="status">Loading referral codes…</div>}
            {referralCodesError && <p className="admin-inline-error" role="alert">{referralCodesError}</p>}
            {!referralCodesLoading && !referralCodesError && (referralCodes.length ? (
              <div className="admin-table-wrap">
                <table className="admin-table">
                  <thead>
                    <tr>
                      <th>Referral Code</th>
                      <th>Generated Date &amp; Time</th>
                      <th>Referral Status</th>
                      <th>Used By</th>
                      <th>Registration Date</th>
                      <th>Registration Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {referralCodes.map((referral) => (
                      <tr key={referral.code}>
                        <td><code>{referral.code}</code></td>
                        <td>{formatDateTime(referral.createdAt)}</td>
                        <td>{referral.status ? `${referral.status[0].toUpperCase()}${referral.status.slice(1)}` : 'Unknown'}</td>
                        <td>
                          {referral.usedBy?.length ? (
                            <ul className="admin-referral-codes-list">
                              {referral.usedBy.map((student) => (
                                <li key={student.id}>
                                  <strong>{student.fullName || 'Unnamed student'}</strong>
                                  {' · '}{student.studentId || 'No Student ID'}
                                  <small>{student.email || 'Email not available'}</small>
                                </li>
                              ))}
                            </ul>
                          ) : referral.hasUsedBy ? 'Student record unavailable' : 'Not Used Yet'}
                        </td>
                        <td>
                          {referral.usedBy?.length ? (
                            <ul className="admin-referral-codes-list">
                              {referral.usedBy.map((student) => (
                                <li key={student.id}>{formatDateTime(student.registeredAt)}</li>
                              ))}
                            </ul>
                          ) : referral.hasUsedBy ? 'Not available' : '—'}
                        </td>
                        <td>
                          {referral.usedBy?.length ? (
                            <ul className="admin-referral-codes-list">
                              {referral.usedBy.map((student) => {
                                const status = student.registrationStatus || referral.registrationStatus
                                const label = status
                                  ? `${status[0].toUpperCase()}${status.slice(1).replaceAll('_', ' ')}`
                                  : 'Unknown'
                                return <li key={student.id}>{label}</li>
                              })}
                            </ul>
                          ) : referral.hasUsedBy
                            ? referral.registrationStatus || 'Unknown'
                            : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : !referralCodesLoading && !referralCodesError ? (
              <p className="admin-student-no-data">No referral codes generated yet</p>
            ) : null)}
          </section>
        </div>
      )}
      {studentManageAction && (
        <div
          className="admin-report-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setStudentManageAction('')
          }}
        >
          <section
            className="admin-report-dialog admin-student-dialog admin-student-picker"
            role="dialog"
            aria-modal="true"
            aria-labelledby="admin-student-picker-title"
          >
            <div className="admin-report-dialog__heading">
              <div>
                <p className="admin-eyebrow">STUDENT MANAGEMENT</p>
                <h2 id="admin-student-picker-title">
                  {studentManageAction === 'edit' ? 'Choose a student to edit' : 'Choose a student to delete'}
                </h2>
                <p>Search by name, username, email, or student ID.</p>
              </div>
              <button
                type="button"
                className="admin-report-dialog__close"
                aria-label="Close student management"
                onClick={() => setStudentManageAction('')}
              >×</button>
            </div>
            <label className="admin-report-field admin-student-picker__search">
              <span>Find a student</span>
              <input
                type="search"
                maxLength={200}
                value={studentManageSearch}
                onChange={(event) => setStudentManageSearch(event.target.value)}
                autoFocus
              />
            </label>
            <div className="admin-student-picker__results" aria-live="polite">
              {isLoadingManageStudents
                ? <div className="admin-loading">Searching students…</div>
                : studentManageError
                  ? <p className="admin-inline-error" role="alert">{studentManageError}</p>
                  : studentManageStudents.length
                    ? studentManageStudents.map((student) => (
                      <button
                        type="button"
                        className="admin-student-picker__result"
                        key={`${student.studentType}-${student._id}`}
                        onClick={() => chooseStudentForManagement(student)}
                      >
                        <span>
                          <strong>{student.fullName || 'Unnamed student'}</strong>
                          <small>{student.email || 'No email'} · @{student.username || 'No username'}</small>
                        </span>
                        <span className="admin-student-picker__type">
                          {student.studentType === 'college' ? 'College' : 'Hustler'}
                        </span>
                      </button>
                    ))
                    : <p className="admin-student-no-data">No matching students found.</p>}
            </div>
            {!isLoadingManageStudents && !studentManageError && studentManageStudents.length === 25 && (
              <p className="admin-student-picker__hint">Showing the 25 most recent matches. Refine your search to find other students.</p>
            )}
          </section>
        </div>
      )}
      {studentToEdit && (
        <div
          className="admin-report-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !isSavingStudentEdit) setStudentToEdit(null)
          }}
        >
          <section className="admin-report-dialog admin-student-dialog" role="dialog" aria-modal="true" aria-labelledby="admin-student-edit-title">
            <div className="admin-report-dialog__heading">
              <div>
                <p className="admin-eyebrow">STUDENT MANAGEMENT</p>
                <h2 id="admin-student-edit-title">Edit student</h2>
                <p>Update the student’s account details.</p>
              </div>
              <button
                type="button"
                className="admin-report-dialog__close"
                aria-label="Close edit student form"
                disabled={isSavingStudentEdit}
                onClick={() => setStudentToEdit(null)}
              >×</button>
            </div>
            <form className="admin-student-form" onSubmit={saveStudentEdit}>
              <label className="admin-report-field">
                <span>Full name</span>
                <input
                  type="text"
                  autoComplete="name"
                  maxLength={120}
                  value={studentEditForm.fullName}
                  onChange={(event) => setStudentEditForm((form) => ({ ...form, fullName: event.target.value }))}
                  required
                />
              </label>
              <label className="admin-report-field">
                <span>Email</span>
                <input
                  type="email"
                  autoComplete="email"
                  maxLength={254}
                  value={studentEditForm.email}
                  onChange={(event) => setStudentEditForm((form) => ({ ...form, email: event.target.value }))}
                  required
                />
              </label>
              {studentEditForm.studentType === 'college' ? (
                <label className="admin-report-field">
                  <span>Username (Student ID)</span>
                  <input type="text" value={studentEditForm.studentId.trim().toLowerCase()} readOnly />
                </label>
              ) : (
                <label className="admin-report-field">
                  <span>Username</span>
                  <input
                    type="text"
                    autoComplete="username"
                    minLength={3}
                    maxLength={30}
                    value={studentEditForm.username}
                    onChange={(event) => setStudentEditForm((form) => ({ ...form, username: event.target.value }))}
                    required
                  />
                </label>
              )}
              {studentEditError && <p className="admin-inline-error" role="alert">{studentEditError}</p>}
              <div className="admin-report-dialog__actions">
                <button
                  type="button"
                  className="admin-button admin-button--secondary"
                  disabled={isSavingStudentEdit}
                  onClick={() => setStudentToEdit(null)}
                >Cancel</button>
                <button type="submit" className="admin-button admin-button--primary" disabled={isSavingStudentEdit}>
                  {isSavingStudentEdit ? 'Saving…' : 'Save changes'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
      {studentToDelete && (
        <div
          className="admin-report-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !isDeletingStudent) setStudentToDelete(null)
          }}
        >
          <section className="admin-report-dialog admin-student-dialog" role="alertdialog" aria-modal="true" aria-labelledby="admin-student-delete-title">
            <div className="admin-report-dialog__heading">
              <div>
                <p className="admin-eyebrow">PERMANENT ACTION</p>
                <h2 id="admin-student-delete-title">Delete student?</h2>
                <p>
                  This permanently deletes this student account, its login identity, and enrollment records.
                  Course records will remain.
                </p>
                <dl className="admin-student-details admin-student-delete-summary">
                  <div><dt>Name</dt><dd>{studentToDelete.fullName || 'Unnamed student'}</dd></div>
                  <div><dt>ID / Username</dt><dd>{studentToDelete.studentId || studentToDelete.username || 'Not available'}</dd></div>
                  <div><dt>Email</dt><dd>{studentToDelete.email || 'Not available'}</dd></div>
                </dl>
              </div>
              <button
                type="button"
                className="admin-report-dialog__close"
                aria-label="Close delete confirmation"
                disabled={isDeletingStudent}
                onClick={() => setStudentToDelete(null)}
              >×</button>
            </div>
            {studentDeleteError && <p className="admin-inline-error" role="alert">{studentDeleteError}</p>}
            <div className="admin-report-dialog__actions">
              <button
                type="button"
                className="admin-button admin-button--secondary"
                disabled={isDeletingStudent}
                onClick={() => setStudentToDelete(null)}
              >Cancel</button>
              <button
                type="button"
                className="admin-button admin-button--danger"
                disabled={isDeletingStudent}
                onClick={deleteStudent}
              >{isDeletingStudent ? 'Deleting…' : 'Delete permanently'}</button>
            </div>
          </section>
        </div>
      )}
      {isBulkDeleteConfirmOpen && (
        <div
          className="admin-report-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !isDeletingBulkStudents) setIsBulkDeleteConfirmOpen(false)
          }}
        >
          <section
            className="admin-report-dialog admin-student-dialog admin-bulk-delete-confirm"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="admin-bulk-delete-title"
          >
            <div className="admin-report-dialog__heading">
              <div>
                <p className="admin-eyebrow">PERMANENT BULK ACTION</p>
                <h2 id="admin-bulk-delete-title">Confirm student deletion</h2>
                <p>
                  This permanently deletes {bulkStudentIds.length} selected students from{' '}
                  {colleges.find((college) => college.id === bulkCollegeId)?.name || 'the selected college'},
                  their login identities, and enrollment records. The college, its administrators, courses,
                  and students from other colleges are not changed.
                </p>
              </div>
              <button
                type="button"
                className="admin-report-dialog__close"
                aria-label="Close bulk deletion confirmation"
                disabled={isDeletingBulkStudents}
                onClick={() => setIsBulkDeleteConfirmOpen(false)}
              >×</button>
            </div>
            <div className="admin-bulk-delete-confirm__list">
              {bulkStudents
                .filter((student) => bulkStudentIds.includes(String(student._id)))
                .map((student) => (
                  <div key={student._id}>
                    <strong>{student.fullName || 'Unnamed student'}</strong>
                    <span>{student.studentId || student.username || 'No ID'} · {student.email || 'No email'}</span>
                  </div>
                ))}
            </div>
            {bulkStudentsError && <p className="admin-inline-error" role="alert">{bulkStudentsError}</p>}
            <div className="admin-report-dialog__actions">
              <button
                type="button"
                className="admin-button admin-button--secondary"
                disabled={isDeletingBulkStudents}
                onClick={() => setIsBulkDeleteConfirmOpen(false)}
              >Cancel</button>
              <button
                type="button"
                className="admin-button admin-button--danger"
                disabled={isDeletingBulkStudents || !bulkStudentIds.length}
                onClick={deleteBulkStudents}
              >{isDeletingBulkStudents ? 'Deleting…' : `Delete ${bulkStudentIds.length} selected students`}</button>
            </div>
          </section>
        </div>
      )}
    </div>
  )
}

export default AdminDashboard
