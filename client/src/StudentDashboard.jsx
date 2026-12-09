import React, { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Link, Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom'
import { API_BASE_URL } from './api-base-url.js'
import {
  EmailSupportPage,
  FeedbackPage,
  HelpCenterHome,
  SubmitComplaintPage,
  SubmitSupportTicketPage,
  SupportFaqPage,
  SupportRequestsPage,
  SupportTicketDetailPage,
} from './SupportCenter.jsx'
import SettingsPage from './SettingsPage.jsx'
import ThemeToggle from './ThemeToggle.jsx'
import { fetchWithAuth, isInvalidSessionResponse } from './auth-session.js'
import NotificationFeed from './NotificationFeed.jsx'
import StudentNotificationBell from './StudentNotificationBell.jsx'
import StudentNotificationsPage from './StudentNotificationsPage.jsx'
import StudentQuizExperience from './StudentQuizPanel.jsx'
import { clearStudentNotificationCache } from './student-notifications-cache.js'
import { STUDENT_LEARNING_PROGRESS_UPDATED_EVENT } from './student-notifications-events.js'
import { filterCoursesByCategory, getCourseCategoryNames, normalizeCourseCategory } from './course-categories.js'
import { getCourseActivityProgress } from './student-course-progress.js'
import {
  getStudentWelcomeGreeting,
  recordStudentDashboardVisit,
} from './student-welcome.js'
import {
  getCourseVideoLanguagePreference,
  getCourseVideoLanguageVersion,
  resolveCourseTranscriptLanguage,
  resolveCourseVideoLanguage,
  saveCourseVideoLanguagePreference,
} from './course-video-language.js'
import {
  alignTranscriptTextWithCues,
  findActiveTranscriptCueIndex,
  formatTranscriptTime,
} from './srt-transcript.js'
import { disableVideoTextTracks } from './video-playback.js'
import { createAttentionCheckSchedule, getAttentionCheckCopy } from './video-attention-checks.js'
import StudentProfile from './StudentProfile.jsx'
import './StudentDashboard.css'

const studentCertificateCache = new Map()
const studentCertificateRequests = new Map()
const studentCertificateCacheTtlMs = 30_000
const studentLearningPageCacheTtlMs = 30_000
const studentRecommendationCache = new Map()
const studentRecommendationRequests = new Map()
const studentRecommendationCacheTtlMs = 30_000
const studentRecommendationRequestTimeoutMs = 15_000
let studentRecommendationGeneration = 0
const studentEnrollmentCache = new Map()
const studentEnrollmentRequests = new Map()
const studentPublishedCourseCache = new Map()
const studentPublishedCourseRequests = new Map()
const studentCourseContentCache = new Map()
const studentCourseContentRequests = new Map()
const studentResultsCourseContentCache = new Map()
const studentResultsCourseContentRequests = new Map()
const studentCourseLearningSeeds = new Map()
const studentPageCertificateRequests = new Map()
const studentResultsCache = new Map()
const studentReferralCache = new Map()
const studentReferralRequests = new Map()
let studentDashboardCacheGeneration = 0
let studentLearningCacheGeneration = 0
const ASSIGNMENT_PASSING_MARKS = 75
const LEGACY_ASSIGNMENT_PASSING_PERCENTAGE = 75
const EMPTY_TRANSCRIPT_CUES = []
const COURSE_CERTIFICATE_KEY = 'course-certificate'
const COURSE_RESOURCES_KEY = 'course-resources'
const VIDEO_LANGUAGE_LABELS = {
  en: 'English',
  fr: 'French',
}

function normalizeLessons(lessons) {
  if (Array.isArray(lessons)) return lessons
  if (!lessons) return []

  if (typeof lessons === 'string') {
    const trimmed = lessons.trim()
    if ((trimmed.startsWith('[') && trimmed.endsWith(']')) || (trimmed.startsWith('{') && trimmed.endsWith('}'))) {
      try {
        const parsed = JSON.parse(trimmed)
        return normalizeLessons(parsed)
      } catch {
        return []
      }
    }
    return []
  }

  if (typeof lessons === 'object') {
    if (Array.isArray(lessons.lessons)) return normalizeLessons(lessons.lessons)
    if (Array.isArray(lessons.items)) return normalizeLessons(lessons.items)

    const entries = Object.entries(lessons)
    if (entries.length === 0) return []

    const objectEntries = entries.filter(([, val]) => val && typeof val === 'object' && !Array.isArray(val))
    if (objectEntries.length > 0) {
      const allNumericKeys = objectEntries.every(([key]) => /^\d+$/.test(key))
      if (allNumericKeys) {
        objectEntries.sort(([keyA], [keyB]) => Number(keyA) - Number(keyB))
      } else {
        objectEntries.sort(([, a], [, b]) => {
          if (Number.isFinite(a.order) && Number.isFinite(b.order)) return a.order - b.order
          return 0
        })
      }
      return objectEntries.map(([, val]) => val)
    }

    if (
      typeof lessons.title === 'string'
      || lessons._id
      || lessons.videoUrl
      || lessons.content
      || lessons.resources
    ) {
      return [lessons]
    }

    return []
  }

  return []
}

function normalizeArray(value) {
  if (Array.isArray(value)) return value
  if (!value) return []
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if ((trimmed.startsWith('[') && trimmed.endsWith(']')) || (trimmed.startsWith('{') && trimmed.endsWith('}'))) {
      try {
        const parsed = JSON.parse(trimmed)
        return normalizeArray(parsed)
      } catch {
        return []
      }
    }
    return []
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value)
    if (entries.length === 0) return []
    const objectEntries = entries.filter(([, val]) => val && typeof val === 'object' && !Array.isArray(val))
    if (objectEntries.length > 0) {
      const allNumericKeys = objectEntries.every(([key]) => /^\d+$/.test(key))
      if (allNumericKeys) {
        objectEntries.sort(([keyA], [keyB]) => Number(keyA) - Number(keyB))
      } else {
        objectEntries.sort(([, a], [, b]) => {
          if (Number.isFinite(a.order) && Number.isFinite(b.order)) return a.order - b.order
          return 0
        })
      }
      return objectEntries.map(([, val]) => val)
    }
    return [value]
  }
  return []
}

function getStudentCertificateCacheKey() {
  try {
    const auth = JSON.parse(sessionStorage.getItem('lms.auth') || 'null')
    return typeof auth?.user?.id === 'string' ? auth.user.id : ''
  } catch {
    return ''
  }
}

export function clearStudentDashboardCaches() {
  studentDashboardCacheGeneration += 1
  studentLearningCacheGeneration += 1
  studentRecommendationGeneration += 1
  studentCertificateCache.clear()
  studentCertificateRequests.clear()
  studentRecommendationCache.clear()
  studentRecommendationRequests.clear()
  studentEnrollmentCache.clear()
  studentEnrollmentRequests.clear()
  studentPublishedCourseCache.clear()
  studentPublishedCourseRequests.clear()
  studentCourseContentCache.clear()
  studentCourseContentRequests.clear()
  studentResultsCourseContentCache.clear()
  studentResultsCourseContentRequests.clear()
  studentCourseLearningSeeds.clear()
  studentPageCertificateRequests.clear()
  studentResultsCache.clear()
  studentReferralCache.clear()
  studentReferralRequests.clear()
  clearStudentNotificationCache()
}

const navigation = [
  { label: 'Dashboard', icon: 'grid', path: '/student/dashboard' },
  { label: 'My Courses', icon: 'book', path: '/student/courses' },
  { label: 'Assignments', icon: 'check', path: '/student/assignments' },
  { label: 'Grades & Results', icon: 'chart', path: '/student/results' },
  { label: 'Learning Resources', icon: 'folder', path: '/student/resources' },
  { label: 'Certificates', icon: 'award', path: '/student/certificates' },
  { label: 'My Referrals', icon: 'users', path: '/student/referrals' },
  { label: 'Settings', icon: 'settings', path: '/student/settings' },
  { label: 'Help Center', icon: 'help', path: '/student/help' },
]

const secondaryPages = {
  '/student/announcements': { label: 'Notifications', icon: 'bell' },
  '/student/updates': { label: 'Updates', icon: 'bell' },
  '/student/purchases': { label: 'My Purchases', icon: 'bookOpen' },
  '/student/achievements': { label: 'My Achievements', icon: 'award' },
  '/student/learning-activity': { label: 'Learning Streak', icon: 'chartNoAxesCombined' },
  '/student/study-companion': { label: 'AI Study Companion', icon: 'spark' },
  '/student/profile': { label: 'My Profile', icon: 'userRound' },
  '/student/resources': { label: 'Learning Resources', icon: 'folderOpen' },
}

const stats = [
  { label: 'Enrolled courses', value: 'enrolledCourses', caption: 'courses in your learning plan', icon: 'book', tone: 'gold' },
  { label: 'Pending assignments', value: 'pendingAssignments', caption: 'assignments awaiting submission', icon: 'check', tone: 'peach' },
  { label: 'Completed courses', value: 'completedCourses', caption: 'courses with every lesson complete', icon: 'award', tone: 'mint' },
  { label: 'Learning streak', value: 'learningStreak', caption: 'consecutive active days', icon: 'spark', tone: 'blue' },
]

const emptyLearningSummary = {
  enrolledCourses: 0,
  pendingAssignments: 0,
  completedCourses: 0,
  learningStreak: 0,
  completedLessons: 0,
  inProgressLessons: 0,
  notStartedLessons: 0,
  totalLessons: 0,
  completionPercentage: 0,
}

const categories = [
  { label: 'Digital Marketing', icon: 'chart' },
  { label: 'Python', icon: 'code' },
  { label: 'Prompt Engineering', icon: 'spark' },
  { label: 'UI/UX Design', icon: 'pen' },
  { label: 'Full Stack Development', icon: 'laptop' },
  { label: 'Web Development', icon: 'laptop' },
]

const tools = [
  { title: 'Grades & Results', description: 'View your quiz and assignment scores.', icon: 'chart', id: 'student-grades', path: '/student/results' },
  { title: 'Learning Resources', description: 'Access course notes and learning materials.', icon: 'folder', id: 'student-resources', path: '/student/resources' },
  { title: 'Certificates', description: 'View and download your earned certificates.', icon: 'award', id: 'student-certificates', path: '/student/certificates' },
  { title: 'My Profile', description: 'Review your personal and academic details.', icon: 'user', id: 'student-profile', path: '/student/profile' },
  { title: 'Settings', description: 'Manage your account and preferences.', icon: 'settings', id: 'student-settings', path: '/student/settings' },
]

function Icon({ name, size = 19 }) {
  const paths = {
    layoutDashboard: <><rect x="3" y="3" width="7" height="9" rx="1" /><rect x="14" y="3" width="7" height="5" rx="1" /><rect x="14" y="12" width="7" height="9" rx="1" /><rect x="3" y="16" width="7" height="5" rx="1" /></>,
    bookOpen: <><path d="M12 7v14" /><path d="M3 18V5a1 1 0 0 1 1-1h4a4 4 0 0 1 4 4 4 4 0 0 1 4-4h4a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-4a4 4 0 0 0-4 2 4 4 0 0 0-4-2H4a1 1 0 0 1-1-1Z" /></>,
    file: <><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><path d="M14 2v6h6M8 13h8m-8 4h8" /></>,
    play: <><circle cx="12" cy="12" r="9" /><path d="m10 8 6 4-6 4z" /></>,
    clipboardCheck: <><rect x="8" y="4" width="8" height="4" rx="1" /><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" /><path d="m9 14 2 2 4-4" /></>,
    chartNoAxesCombined: <><path d="M3 3v18h18" /><path d="m19 9-5 5-4-4-5 5" /></>,
    userRound: <><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></>,
    circleHelp: <><circle cx="12" cy="12" r="9" /><path d="M9.6 9a2.5 2.5 0 1 1 4.5 1.5c-.9 1.1-2.1 1.3-2.1 3m0 3h.01" /></>,
    grid: <><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></>,
    book: <><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v16H6.5A2.5 2.5 0 0 0 4 21.5z" /><path d="M4 5.5v16M8 7h8m-8 4h8" /></>,
    link: <><path d="M10 13a5 5 0 0 0 7.1 0l2-2a5 5 0 0 0-7.1-7.1l-1.1 1.1" /><path d="M14 11a5 5 0 0 0-7.1 0l-2 2A5 5 0 0 0 12 20l1.1-1.1" /></>,
    check: <><rect x="4" y="4" width="16" height="17" rx="2" /><path d="M8 3v3m8-3v3M4 9h16m-11 5 2 2 4-4" /></>,
    chart: <><path d="M4 19V5m0 14h17" /><path d="m7 15 4-4 3 2 5-6m-4 0h4v4" /></>,
    folder: <><path d="M3 6.5A2.5 2.5 0 0 1 5.5 4H10l2 2h6.5A2.5 2.5 0 0 1 21 8.5v9a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z" /><path d="M3 9h18" /></>,
    folderOpen: <><path d="M3 7V5.5A1.5 1.5 0 0 1 4.5 4H10l2 2h6.5A1.5 1.5 0 0 1 20 7.5V9" /><path d="M3 10h18l-2.1 8.4a2 2 0 0 1-1.9 1.6H5a2 2 0 0 1-2-2z" /></>,
    eye: <><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></>,
    download: <><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="m7 10 5 5 5-5M12 15V3" /></>,
    message: <><path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5 8 8 0 0 1-3.5-.8L4 20l1.5-4A7.5 7.5 0 1 1 20 11.5Z" /><path d="M8 11h.01M12 11h.01M16 11h.01" /></>,
    award: <><circle cx="12" cy="8" r="5" /><path d="m8.5 12-1 9 4.5-2.5 4.5 2.5-1-9" /></>,
    user: <><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></>,
    settings: <><circle cx="12" cy="12" r="3" /><path d="m19.4 15 .1.1 1.4 1.1-1.4 2.4-1.8-.6a8 8 0 0 1-1.7 1l-.3 1.9h-2.8l-.3-1.9a8 8 0 0 1-1.7-1l-1.8.6-1.4-2.4 1.4-1.1a7 7 0 0 1 0-2l-1.4-1.1 1.4-2.4 1.8.6a8 8 0 0 1 1.7-1l.3-1.9h2.8l.3 1.9a8 8 0 0 1 1.7 1l1.8-.6 1.4 2.4-1.4 1.1a7 7 0 0 1 0 2Z" transform="translate(-1 -1)" /></>,
    spark: <><path d="m12 2 1.7 6.3L20 10l-6.3 1.7L12 18l-1.7-6.3L4 10l6.3-1.7z" /><path d="m19 15 .8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" /></>,
    search: <><circle cx="10.8" cy="10.8" r="6.8" /><path d="m16 16 4.5 4.5" /></>,
    bell: <><path d="M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9m-8 12a2 2 0 0 0 4 0" /></>,
    help: <><circle cx="12" cy="12" r="9" /><path d="M9.6 9a2.5 2.5 0 1 1 4.5 1.5c-.9 1.1-2.1 1.3-2.1 3m0 3h.01" /></>,
    menu: <><path d="M4 6h16M4 12h16M4 18h16" /></>,
    logout: <><path d="M10 17l5-5-5-5m5 5H3" /><path d="M12 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-6" /></>,
    arrow: <><path d="M5 12h14m-6-6 6 6-6 6" /></>,
    clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
    circleX: <><circle cx="12" cy="12" r="9" /><path d="m9 9 6 6m0-6-6 6" /></>,
    lock: <><rect x="4" y="10" width="16" height="11" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></>,
    copy: <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3" /></>,
    share: <><circle cx="18" cy="5" r="3" /><circle cx="6" cy="12" r="3" /><circle cx="18" cy="19" r="3" /><path d="m8.7 10.6 6.6-4.2m-6.6 7 6.6 4.2" /></>,
    gift: <><rect x="3" y="9" width="18" height="12" rx="1" /><path d="M2 6h20v4H2zm10 0v15m0-15H7.5a2.5 2.5 0 1 1 2.4-3.2L12 6Zm0 0h4.5a2.5 2.5 0 1 0-2.4-3.2L12 6Z" /></>,
    briefcase: <><rect x="3" y="7" width="18" height="14" rx="2" /><path d="M8 7V4h8v3m-13 5h18m-11 0v2h4v-2" /></>,
    code: <><path d="m8 7-5 5 5 5m8-10 5 5-5 5m-3-12-2 14" /></>,
    laptop: <><rect x="4" y="4" width="16" height="12" rx="1.5" /><path d="M2 20h20l-2-4H4z" /></>,
    rocket: <><path d="M12 15 9 12c.5-4 3.5-7 10-9-.5 6.5-3.5 9.5-7 10Z" /><path d="m9 12-4 1-2 4 5-1m4-1 1 4 4 2-1-5" /><circle cx="15" cy="8" r="1" /></>,
    health: <><path d="M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11Z" /><path d="M12 8v7m-3.5-3.5h7" /></>,
    globe: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18" /></>,
    users: <><circle cx="9" cy="8" r="3" /><path d="M3 20v-1a6 6 0 0 1 12 0v1Zm12-9a3 3 0 1 0-1-5.8M17 14a5 5 0 0 1 4 5v1h-3" /></>,
    pen: <><path d="m4 20 4.5-1 10-10a2.1 2.1 0 0 0-3-3l-10 10L4 20Z" /><path d="m14 7 3 3" /></>,
    flask: <><path d="M9 3h6m-5 0v7l-6 10a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1l-6-10V3m-8 12h12" /></>,
    calculator: <><rect x="4" y="3" width="16" height="18" rx="2" /><path d="M8 7h8v3H8zm0 7h.01M12 14h.01M16 14h.01M8 17h.01M12 17h.01M16 17h.01" /></>,
    database: <><ellipse cx="12" cy="5" rx="8" ry="3" /><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" /></>,
  }

  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {paths[name] || paths.grid}
    </svg>
  )
}

function LearningIllustration() {
  return (
    <svg className="student-welcome__illustration" viewBox="0 0 240 172" fill="none" aria-hidden="true">
      <circle cx="154" cy="83" r="67" fill="#F7EBC8" />
      <circle cx="154" cy="83" r="52" fill="#E4F0E7" />
      <path d="M104 120h99" stroke="#AFC6B8" strokeWidth="2" strokeLinecap="round" />
      <path d="M126 119V74c0-4 3-7 7-7h42c4 0 7 3 7 7v45" fill="#FFFDF7" stroke="#D8D6C9" strokeWidth="2" />
      <path d="M147 67v52m-21-38h21m7 0h28m-28 12h28m-28 12h19" stroke="#7FA99A" strokeWidth="2" strokeLinecap="round" />
      <path d="M108 121c11-15 24-19 39-12 12 6 19 5 28 1" stroke="#D6B35B" strokeWidth="3" strokeLinecap="round" />
      <circle cx="101" cy="51" r="8" fill="#E8C460" />
      <path d="m197 38 3 7 7 3-7 3-3 7-3-7-7-3 7-3z" fill="#6BA99A" />
      <path d="M57 121h44m-35-9v9m26-9v9" stroke="#C9C7BA" strokeWidth="2" strokeLinecap="round" />
      <path d="M65 107h28l-3-30a11 11 0 0 0-22 0z" fill="#EBD789" />
      <path d="M72 91h14m-12 8h10" stroke="#A78A43" strokeWidth="2" strokeLinecap="round" />
    </svg>
  )
}

function EmptyState({ icon, title, description }) {
  return (
    <div className="student-empty">
      <span className="student-empty__icon"><Icon name={icon} size={22} /></span>
      <h3>{title}</h3>
      <p>{description}</p>
    </div>
  )
}

function EarnedCertificateSkeleton() {
  return (
    <article className="student-certificates__earned-item" aria-hidden="true">
      <span className="student-certificates__skeleton-shape student-certificates__earned-art-skeleton" />
      <span className="student-certificates__earned-copy student-certificates__earned-copy-skeleton">
        <i className="student-certificates__skeleton-shape is-wide" />
        <i className="student-certificates__skeleton-shape is-medium" />
        <i className="student-certificates__skeleton-shape is-short" />
      </span>
      <span className="student-certificates__earned-actions">
        <i className="student-certificates__skeleton-shape is-action" />
        <i className="student-certificates__skeleton-shape is-action" />
      </span>
    </article>
  )
}

function InProgressCertificateSkeleton() {
  return (
    <article className="student-certificates__progress-card" aria-hidden="true">
      <div className="student-certificates__course-progress">
        <span className="student-certificates__course-art">
          <i className="student-certificates__skeleton-shape is-course-art" />
        </span>
        <span className="student-certificates__course-progress-copy">
          <i className="student-certificates__skeleton-shape is-wide" />
          <i className="student-certificates__skeleton-shape is-progress-meter" />
        </span>
        <i className="student-certificates__skeleton-shape is-course-arrow" />
      </div>
      <div className="student-certificates__remaining">
        <i className="student-certificates__skeleton-shape is-medium" />
        <i className="student-certificates__skeleton-shape is-wide" />
      </div>
    </article>
  )
}

function StudentRoutePage({ title, children, to, showHeading = false, className = '' }) {
  const Element = to ? Link : 'section'
  return (
    <Element className={`student-panel student-route-page ${className}`.trim()} {...(to ? { to } : {})}>
      {showHeading && (
        <div className="student-section-heading">
          <div>
            <h2>{title}</h2>
          </div>
        </div>
      )}
      {children}
    </Element>
  )
}

function StudentCertificatesPage({ onLogout }) {
  const navigate = useNavigate()
  const initialCache = studentCertificateCache.get(getStudentCertificateCacheKey())
  const [courses, setCourses] = useState(initialCache?.certificates || null)
  const [isLoading, setIsLoading] = useState(!initialCache)
  const [error, setError] = useState('')
  const [earnedSearch, setEarnedSearch] = useState('')
  const [preview, setPreview] = useState(null)
  const [activeCertificate, setActiveCertificate] = useState('')
  const previewUrlRef = useRef('')

  async function studentRequest(path) {
    let auth
    try {
      auth = JSON.parse(sessionStorage.getItem('lms.auth') || 'null')
    } catch {
      onLogout()
      throw new Error('Your saved student session is invalid. Please sign in again.')
    }
    if (typeof auth?.token !== 'string') {
      onLogout()
      throw new Error('Your session has ended. Please sign in again.')
    }
    const response = await fetchWithAuth(`${API_BASE_URL}${path}`, {
      headers: { Authorization: `Bearer ${auth.token}` },
    }, API_BASE_URL, auth.token)
    const result = await response.json().catch(() => ({}))
    if (isInvalidSessionResponse(response, result)) {
      onLogout()
      throw new Error('Your session has ended. Please sign in again.')
    }
    if (!response.ok) throw new Error(result.message || 'The certificate request could not be completed.')
    return result
  }

  async function loadCertificates(forceRefresh = false) {
    const cacheKey = getStudentCertificateCacheKey()
    const cached = cacheKey ? studentCertificateCache.get(cacheKey) : null
    const hasCachedData = Array.isArray(cached?.certificates)
    if (hasCachedData) {
      setCourses(cached.certificates)
      setIsLoading(false)
    } else {
      setIsLoading(true)
    }
    setError('')

    if (
      !forceRefresh
      && hasCachedData
      && Date.now() - cached.savedAt < studentCertificateCacheTtlMs
    ) return

    let request = cacheKey ? studentCertificateRequests.get(cacheKey) : null
    try {
      if (!request) {
        request = studentRequest('/certificates').then((result) => {
          if (!Array.isArray(result.certificates)) {
            throw new Error('The server returned invalid certificate data.')
          }
          if (cacheKey) {
            studentCertificateCache.set(cacheKey, {
              certificates: result.certificates,
              savedAt: Date.now(),
            })
          }
          return result.certificates
        })
        if (cacheKey) studentCertificateRequests.set(cacheKey, request)
      }
      setCourses(await request)
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Certificates could not be loaded.')
    } finally {
      if (!hasCachedData) setIsLoading(false)
      if (cacheKey && studentCertificateRequests.get(cacheKey) === request) {
        studentCertificateRequests.delete(cacheKey)
      }
    }
  }

  useEffect(() => {
    loadCertificates()
    return () => {
      if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current)
    }
  }, [])

  async function openCertificate(certificate, download) {
    setActiveCertificate(certificate.id)
    setError('')
    try {
      let auth
      try {
        auth = JSON.parse(sessionStorage.getItem('lms.auth') || 'null')
      } catch {
        onLogout()
        throw new Error('Your saved student session is invalid. Please sign in again.')
      }
      if (typeof auth?.token !== 'string') {
        onLogout()
        throw new Error('Your session has ended. Please sign in again.')
      }
      const response = await fetchWithAuth(
        `${API_BASE_URL}/certificates/${encodeURIComponent(certificate.id)}/pdf${download ? '?download=true' : ''}`,
        { headers: { Authorization: `Bearer ${auth.token}` } },
        API_BASE_URL,
        auth.token,
      )
      const result = response.ok ? null : await response.json().catch(() => ({}))
      if (isInvalidSessionResponse(response, result)) {
        onLogout()
        throw new Error('Your session has ended. Please sign in again.')
      }
      if (!response.ok) throw new Error(result?.message || 'The certificate PDF could not be opened.')

      const objectUrl = URL.createObjectURL(await response.blob())
      if (download) {
        const link = document.createElement('a')
        link.href = objectUrl
        link.download = `aiHustle-certificate-${certificate.certificateId}.pdf`
        document.body.append(link)
        link.click()
        link.remove()
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000)
      } else {
        if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current)
        previewUrlRef.current = objectUrl
        setPreview(certificate)
      }
    } catch (certificateError) {
      setError(certificateError instanceof Error ? certificateError.message : 'The certificate PDF could not be opened.')
    } finally {
      setActiveCertificate('')
    }
  }

  function closePreview() {
    setPreview(null)
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current)
      previewUrlRef.current = ''
    }
  }

  const hasCertificateData = Array.isArray(courses)
  const certificateCourses = hasCertificateData ? courses : []
  const earnedCourses = certificateCourses.filter((course) => course.certificate)
  const matchingEarnedCourses = earnedCourses.filter((course) => (
    String(course.courseName || '').toLowerCase().includes(earnedSearch.trim().toLowerCase())
  ))
  const inProgressCourses = certificateCourses.filter((course) => !course.certificate)
  function continueCourse(course, pendingRequirements) {
    const courseId = String(course.courseId || '')
    if (!courseId) return
    const firstIncomplete = pendingRequirements.find((requirement) => (
      ['video', 'quiz', 'assignment'].includes(requirement.type)
      && typeof requirement.id === 'string'
      && requirement.id
    ))
    const query = new URLSearchParams()
    if (firstIncomplete?.type === 'video') {
      query.set('lesson', firstIncomplete.id)
    } else if (firstIncomplete) {
      query.set('activity', firstIncomplete.id)
      query.set('activityType', firstIncomplete.type)
    }
    const search = query.toString()
    navigate(`/student/course/${encodeURIComponent(courseId)}/learn${search ? `?${search}` : ''}`)
  }

  function getRequirementStatus(requirement) {
    if (requirement.type === 'assignment') {
      return requirement.status === 'awaiting-review' ? 'Awaiting Admin review'
        : requirement.status === 'resubmit' ? 'Resubmit required' : 'Not submitted'
    }
    if (requirement.type === 'quiz') return 'Pass required'
    if (requirement.type === 'profile') return 'Update profile'
    if (requirement.type === 'course') return 'Admin setup required'
    return 'Not completed'
  }

  return (
    <StudentRoutePage title="Certificates" className="student-certificates-page">
      <header className="student-certificates__hero">
        <div className="student-certificates__hero-copy">
          <h1>Certificates</h1>
          <p>Your course completion certificates, all in one place.</p>
          <span aria-hidden="true" />
        </div>
        <div className="student-certificates__hero-art" aria-hidden="true">
          <div className="student-certificates__diploma"><span /><i /><b /></div>
          <div className="student-certificates__diploma-seal"><Icon name="award" size={28} /></div>
          <span className="student-certificates__leaf student-certificates__leaf--one" />
          <span className="student-certificates__leaf student-certificates__leaf--two" />
        </div>
      </header>
      <section className="student-certificates__summary" aria-label="Certificate summary">
        {[
          { label: 'Certificates Earned', count: earnedCourses.length, icon: 'award', tone: 'gold' },
          { label: 'In Progress', count: inProgressCourses.length, icon: 'bookOpen', tone: 'green' },
          { label: 'Total Courses', count: certificateCourses.length, icon: 'spark', tone: 'amber' },
        ].map((stat) => (
          <div className="student-certificates__summary-card" key={stat.label}>
            <span className={`student-certificates__summary-icon is-${stat.tone}`}><Icon name={stat.icon} size={25} /></span>
            <span>
              <strong>
                {hasCertificateData
                  ? stat.count
                  : isLoading
                    ? <i className="student-certificates__skeleton-shape is-summary-count" aria-hidden="true" />
                    : '—'}
              </strong>
              <small>{stat.label}</small>
            </span>
          </div>
        ))}
      </section>
      {error && <p className="student-certificates__error" role="alert">{error}</p>}
      {hasCertificateData && certificateCourses.length === 0
        ? <EmptyState icon="award" title="No enrolled courses yet" description="Certificate status will appear here after you enroll in a course." />
        : <div className="student-certificates__columns" aria-busy={!hasCertificateData && isLoading}>
            <section className="student-certificates__panel student-certificates__panel--earned" aria-labelledby="student-certificates-earned-title">
              <header className="student-certificates__panel-heading">
                <span className="student-certificates__panel-icon"><Icon name="award" size={34} /></span>
                <div><h2 id="student-certificates-earned-title">Earned Certificates</h2><p>Courses you have successfully completed.</p></div>
                {hasCertificateData
                  ? <span className="student-certificates__count">{earnedCourses.length} {earnedCourses.length === 1 ? 'Certificate' : 'Certificates'}</span>
                  : isLoading
                    ? <span className="student-certificates__count student-certificates__count-skeleton" aria-hidden="true"><i className="student-certificates__skeleton-shape" /></span>
                    : <span className="student-certificates__count">Unavailable</span>}
              </header>
              <div className="student-certificates__earned-list">
                <label className="student-certificates__earned-search">
                  <span aria-hidden="true"><Icon name="search" size={16} /></span>
                  <input
                    type="search"
                    aria-label="Search earned certificates by course name"
                    placeholder="Search by course name"
                    value={earnedSearch}
                    onChange={(event) => setEarnedSearch(event.target.value)}
                  />
                </label>
                {!hasCertificateData && isLoading
                  ? [0, 1].map((skeleton) => <EarnedCertificateSkeleton key={skeleton} />)
                  : !hasCertificateData
                    ? <p className="student-certificates__panel-empty">Certificate data could not be loaded.</p>
                    : matchingEarnedCourses.length ? matchingEarnedCourses.map((course) => (
                  <article className="student-certificates__earned-item" key={course.courseId}>
                    <div className="student-certificates__certificate-art" aria-hidden="true">
                      <small>aiHustle</small><strong>Certificate</strong><span>of Completion</span><Icon name="award" size={22} />
                    </div>
                    <div className="student-certificates__earned-copy">
                      <h3>{course.courseName}</h3>
                      <span className="student-certificates__completed"><Icon name="check" size={13} />Completed</span>
                      <p><Icon name="clock" size={14} />Completed on {new Date(course.certificate.completedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</p>
                      <p><Icon name="clipboardCheck" size={14} />Certificate ID: {course.certificate.certificateId}</p>
                    </div>
                    <div className="student-certificates__earned-actions">
                      <button
                        type="button"
                        className="student-certificates__preview-button"
                        disabled={activeCertificate === course.certificate.id}
                        onClick={() => openCertificate(course.certificate, false)}
                      >
                        <Icon name="search" size={15} />Preview
                      </button>
                      <button
                        type="button"
                        className="student-certificates__download-button"
                        disabled={activeCertificate === course.certificate.id}
                        onClick={() => openCertificate(course.certificate, true)}
                      >
                        <Icon name="arrow" size={15} />Download PDF
                      </button>
                    </div>
                  </article>
                )) : earnedSearch.trim()
                  ? <p className="student-certificates__panel-empty">No certificates found</p>
                  : <p className="student-certificates__panel-empty">Completed courses will appear here once certificates are earned.</p>}
              </div>
            </section>
            <section className="student-certificates__panel student-certificates__panel--progress" aria-labelledby="student-certificates-progress-title">
              <header className="student-certificates__panel-heading">
                <span className="student-certificates__panel-icon"><Icon name="clock" size={34} /></span>
                <div><h2 id="student-certificates-progress-title">In Progress</h2><p>Complete the remaining activities to earn your certificate.</p></div>
                {hasCertificateData
                  ? <span className="student-certificates__count">{inProgressCourses.length} {inProgressCourses.length === 1 ? 'Course' : 'Courses'}</span>
                  : isLoading
                    ? <span className="student-certificates__count student-certificates__count-skeleton" aria-hidden="true"><i className="student-certificates__skeleton-shape" /></span>
                    : <span className="student-certificates__count">Unavailable</span>}
              </header>
              <div className="student-certificates__progress-list">
                {!hasCertificateData && isLoading
                  ? [0, 1].map((skeleton) => <InProgressCertificateSkeleton key={skeleton} />)
                  : !hasCertificateData
                    ? <p className="student-certificates__panel-empty">Certificate data could not be loaded.</p>
                    : inProgressCourses.length ? inProgressCourses.map((course) => {
                  const percentage = Math.max(0, Math.min(100, Number(course.progress?.percentage) || 0))
                  const pendingRequirements = course.pendingRequirements || []
                  const firstIncomplete = pendingRequirements.find((requirement) => (
                    ['video', 'quiz', 'assignment'].includes(requirement.type)
                    && typeof requirement.id === 'string'
                    && requirement.id
                  ))
                  return (
                    <article className="student-certificates__progress-card" key={course.courseId}>
                      <div className="student-certificates__course-progress">
                        <span className="student-certificates__course-art">
                          {course.thumbnailUrl
                            ? <img src={course.thumbnailUrl} alt="" loading="lazy" />
                            : <Icon name="bookOpen" size={28} />}
                        </span>
                        <div className="student-certificates__course-progress-copy">
                          <h3>{course.courseName}</h3>
                          <div className="student-certificates__progress-meter">
                            <span role="progressbar" aria-label={`${course.courseName} completion`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percentage}>
                              <i style={{ width: `${percentage}%` }} />
                            </span>
                            <strong>{percentage}%</strong>
                          </div>
                        </div>
                        <button
                          className="student-certificates__course-arrow"
                          type="button"
                          aria-label={firstIncomplete
                            ? `Continue ${course.courseName}: ${firstIncomplete.title}`
                            : `Open ${course.courseName}`}
                          onClick={() => continueCourse(course, pendingRequirements)}
                        >
                          <Icon name="arrow" size={17} />
                        </button>
                      </div>
                      <div className="student-certificates__remaining">
                        <strong>Remaining requirement:</strong>
                        {pendingRequirements.length ? (
                          <ul>
                            {pendingRequirements.slice(0, 2).map((requirement, index) => (
                              <li key={`${requirement.type}-${requirement.title}-${index}`}>
                                <span aria-hidden="true" />
                                <span>{requirement.title}</span>
                                <small>{getRequirementStatus(requirement)}</small>
                              </li>
                            ))}
                          </ul>
                        ) : <p>Course requirements are being checked.</p>}
                        {pendingRequirements.length > 2 && <small className="student-certificates__more-requirements">+{pendingRequirements.length - 2} more requirements</small>}
                        <span className="student-certificates__task-count">{pendingRequirements.length} {pendingRequirements.length === 1 ? 'task' : 'tasks'} required</span>
                      </div>
                    </article>
                  )
                }) : <p className="student-certificates__panel-empty">All enrolled courses have earned certificates.</p>}
              </div>
            </section>
          </div>}
      {preview && previewUrlRef.current && (
        <div className="student-certificate-preview" role="dialog" aria-modal="true" aria-label={`Certificate preview for ${preview.courseName}`}>
          <div className="student-certificate-preview__panel">
            <header><strong>{preview.courseName}</strong><button type="button" onClick={closePreview} aria-label="Close certificate preview">×</button></header>
            <iframe title={`Certificate for ${preview.courseName}`} src={`${previewUrlRef.current}#view=Fit`} />
          </div>
        </div>
      )}
    </StudentRoutePage>
  )
}

async function fetchMyEnrollments(onLogout, signal) {
  const savedAuth = sessionStorage.getItem('lms.auth')
  const auth = savedAuth ? JSON.parse(savedAuth) : null
  if (typeof auth?.token !== 'string') {
    onLogout()
    throw new Error('Your session has ended. Please sign in again.')
  }
  const response = await fetchWithAuth(`${API_BASE_URL}/enrollments/me`, {
    headers: { Authorization: `Bearer ${auth.token}` },
    signal,
  }, API_BASE_URL, auth.token)
  const result = await response.json()
  if (isInvalidSessionResponse(response, result)) {
    onLogout()
    throw new Error('Your session has ended. Please sign in again.')
  }
  if (!response.ok) throw new Error(result.message || 'Your learning data could not be loaded.')
  if (!Array.isArray(result.enrollments)) throw new Error('The server returned invalid enrollment data.')
  return result.enrollments
}

async function fetchStudentRecommendations(onLogout) {
  const savedAuth = sessionStorage.getItem('lms.auth')
  const auth = savedAuth ? JSON.parse(savedAuth) : null
  if (typeof auth?.token !== 'string') {
    onLogout()
    throw new Error('Your session has ended. Please sign in again.')
  }
  const controller = new AbortController()
  let timeoutId
  try {
    const request = (async () => {
      const response = await fetchWithAuth(`${API_BASE_URL}/courses/recommendations`, {
        headers: { Authorization: `Bearer ${auth.token}` },
        signal: controller.signal,
      }, API_BASE_URL, auth.token)
      const result = await response.json()
      if (isInvalidSessionResponse(response, result)) {
        onLogout()
        throw new Error('Your session has ended. Please sign in again.')
      }
      if (!response.ok) throw new Error(result.message || 'Course recommendations could not be loaded.')
      if (
        !Array.isArray(result.recommendations)
        || !Number.isInteger(result.availableCourseCount)
      ) {
        throw new Error('The server returned invalid course recommendations.')
      }
      return {
        recommendations: result.recommendations,
        availableCourseCount: result.availableCourseCount,
      }
    })()
    const timeout = new Promise((resolve, reject) => {
      timeoutId = window.setTimeout(() => {
        controller.abort()
        reject(new Error('Course recommendations are taking longer than expected. Check your connection and try again.'))
      }, studentRecommendationRequestTimeoutMs)
    })
    return await Promise.race([request, timeout])
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error('Course recommendations are taking longer than expected. Check your connection and try again.')
    }
    if (error instanceof TypeError) {
      throw new Error('Course recommendations could not be loaded. Check your connection and try again.')
    }
    if (error instanceof SyntaxError) {
      throw new Error('Course recommendations could not be loaded because the server returned an invalid response.')
    }
    throw error
  } finally {
    window.clearTimeout(timeoutId)
  }
}

function getCachedStudentRecommendations() {
  const cacheKey = getStudentCertificateCacheKey()
  return cacheKey ? studentRecommendationCache.get(cacheKey) || null : null
}

function invalidateStudentRecommendationCache() {
  studentRecommendationGeneration += 1
  const cacheKey = getStudentCertificateCacheKey()
  const cached = cacheKey ? studentRecommendationCache.get(cacheKey) : null
  if (cached) studentRecommendationCache.set(cacheKey, { ...cached, savedAt: 0 })
}

function fetchStudentRecommendationsWithCache(onLogout) {
  const cacheKey = getStudentCertificateCacheKey()
  if (!cacheKey) return fetchStudentRecommendations(onLogout)

  const cached = studentRecommendationCache.get(cacheKey)
  if (cached && Date.now() - cached.savedAt < studentRecommendationCacheTtlMs) {
    return Promise.resolve(cached.data)
  }

  const pendingRequest = studentRecommendationRequests.get(cacheKey)
  if (pendingRequest?.generation === studentRecommendationGeneration) {
    return pendingRequest.promise
  }

  const generation = studentRecommendationGeneration
  const request = fetchStudentRecommendations(onLogout)
    .then((data) => {
      if (generation === studentRecommendationGeneration) {
        studentRecommendationCache.set(cacheKey, { data, savedAt: Date.now() })
      }
      return data
    })
    .finally(() => {
      if (studentRecommendationRequests.get(cacheKey)?.promise === request) {
        studentRecommendationRequests.delete(cacheKey)
      }
    })
  studentRecommendationRequests.set(cacheKey, { generation, promise: request })
  return request
}

async function fetchStudentLearningSummary(onLogout, signal) {
  const savedAuth = sessionStorage.getItem('lms.auth')
  const auth = savedAuth ? JSON.parse(savedAuth) : null
  if (typeof auth?.token !== 'string') {
    onLogout()
    throw new Error('Your session has ended. Please sign in again.')
  }
  const response = await fetchWithAuth(`${API_BASE_URL}/learning/summary`, {
    headers: { Authorization: `Bearer ${auth.token}` },
    signal,
  }, API_BASE_URL, auth.token)
  const result = await response.json()
  if (isInvalidSessionResponse(response, result)) {
    onLogout()
    throw new Error('Your session has ended. Please sign in again.')
  }
  if (!response.ok) throw new Error(result.message || 'Learning statistics could not be loaded.')
  if (!result.summary || Object.keys(emptyLearningSummary).some((key) => !Number.isFinite(result.summary[key]))) {
    throw new Error('The server returned invalid learning statistics.')
  }
  return result.summary
}

function getLocalLearningDateKey(date) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function getLearningActivityDateRanges(now = new Date()) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const monday = new Date(today)
  monday.setDate(today.getDate() - ((today.getDay() + 6) % 7))
  const datesForWeek = (mondayDate) => Array.from({ length: 7 }, (_value, index) => {
    const date = new Date(mondayDate)
    date.setDate(mondayDate.getDate() + index)
    return getLocalLearningDateKey(date)
  })
  const weekOptions = [
    { value: 'current', label: 'This Week' },
    { value: 'previous', label: 'Previous Week' },
    { value: 'two-weeks-ago', label: '2 Weeks Ago' },
    { value: 'three-weeks-ago', label: '3 Weeks Ago' },
    { value: 'four-weeks-ago', label: '4 Weeks Ago' },
  ]
  const weeks = weekOptions.map((option, index) => {
    const weekMonday = new Date(monday)
    weekMonday.setDate(monday.getDate() - (index * 7))
    return { ...option, dates: datesForWeek(weekMonday) }
  })
  const currentWeek = weeks[0].dates
  const earliestDate = new Date(today)
  earliestDate.setDate(today.getDate() - 120)
  return {
    today: getLocalLearningDateKey(today),
    currentWeek,
    minDate: getLocalLearningDateKey(earliestDate),
    weeks,
    start: weeks[weeks.length - 1].dates[0],
    end: currentWeek[currentWeek.length - 1],
  }
}

function getLearningActivityDates(startDate, endDate) {
  if (!startDate || !endDate || endDate < startDate) return []
  const dates = []
  const date = new Date(`${startDate}T12:00:00`)
  const end = new Date(`${endDate}T12:00:00`)
  while (date <= end) {
    dates.push(getLocalLearningDateKey(date))
    date.setDate(date.getDate() + 1)
  }
  return dates
}

function mergeLearningActivityDays(existingDays, newDays) {
  const daysByDate = new Map(existingDays.map((day) => [day.date, day]))
  newDays.forEach((day) => daysByDate.set(day.date, day))
  return Array.from(daysByDate.values()).sort((first, second) => first.date.localeCompare(second.date))
}

function createLearningActivityLinePath(points) {
  if (!points.length) return ''
  return points.reduce((path, point, index) => {
    if (index === 0) return `M ${point.x} ${point.y}`
    const previous = points[index - 1]
    const middleX = (previous.x + point.x) / 2
    return `${path} C ${middleX} ${previous.y}, ${middleX} ${point.y}, ${point.x} ${point.y}`
  }, '')
}

async function fetchStudentLearningActivity(onLogout, startDate, endDate, signal) {
  const savedAuth = sessionStorage.getItem('lms.auth')
  const auth = savedAuth ? JSON.parse(savedAuth) : null
  if (typeof auth?.token !== 'string') {
    onLogout()
    throw new Error('Your session has ended. Please sign in again.')
  }
  const query = new URLSearchParams({ start: startDate, end: endDate })
  const response = await fetchWithAuth(`${API_BASE_URL}/learning/activity?${query}`, {
    headers: { Authorization: `Bearer ${auth.token}` },
    signal,
  }, API_BASE_URL, auth.token)
  const result = await response.json()
  if (isInvalidSessionResponse(response, result)) {
    onLogout()
    throw new Error('Your session has ended. Please sign in again.')
  }
  if (!response.ok) throw new Error(result.message || 'Learning activity could not be loaded.')
  if (!Array.isArray(result.days) || result.days.some((day) => (
    typeof day.date !== 'string'
    || !Number.isFinite(day.seconds)
    || !Number.isFinite(day.videosWatched)
    || !Number.isFinite(day.lessonsCompleted)
  ))) {
    throw new Error('The server returned invalid learning activity data.')
  }
  return result.days
}

async function fetchStudentCourseContent(courseId, onLogout, signal, endpoint = 'learning-content') {
  const savedAuth = sessionStorage.getItem('lms.auth')
  const auth = savedAuth ? JSON.parse(savedAuth) : null
  if (typeof auth?.token !== 'string') {
    onLogout()
    throw new Error('Your session has ended. Please sign in again.')
  }
  const response = await fetchWithAuth(`${API_BASE_URL}/courses/${encodeURIComponent(courseId)}/${endpoint}`, {
    headers: { Authorization: `Bearer ${auth.token}` },
    signal,
  }, API_BASE_URL, auth.token)
  const result = await response.json()
  if (isInvalidSessionResponse(response, result)) {
    onLogout()
    throw new Error('Your session has ended. Please sign in again.')
  }
  if (!response.ok) throw new Error(result.message || 'Your course content could not be loaded.')
  if (!result.enrollment?._id || !result.enrollment.courseId || !Array.isArray(result.assignmentSubmissions) || !Array.isArray(result.quizAttempts)) {
    throw new Error('The server returned invalid course content.')
  }
  return result
}

function getStudentPageCacheKey() {
  return getStudentCertificateCacheKey()
}

function getCachedStudentPageEnrollments() {
  const cacheKey = getStudentPageCacheKey()
  return cacheKey ? studentEnrollmentCache.get(cacheKey)?.enrollments || null : null
}

async function fetchStudentPageEnrollments(onLogout) {
  const cacheKey = getStudentPageCacheKey()
  if (!cacheKey) return fetchMyEnrollments(onLogout)
  const cached = studentEnrollmentCache.get(cacheKey)
  if (cached && Date.now() - cached.savedAt < studentLearningPageCacheTtlMs) return cached.enrollments

  let request = studentEnrollmentRequests.get(cacheKey)
  if (!request) {
    const generation = studentLearningCacheGeneration
    request = fetchMyEnrollments(onLogout).then((enrollments) => {
      if (generation === studentLearningCacheGeneration && cacheKey === getStudentPageCacheKey()) {
        studentEnrollmentCache.set(cacheKey, { enrollments, savedAt: Date.now() })
      }
      return enrollments
    })
    studentEnrollmentRequests.set(cacheKey, request)
  }
  try {
    return await request
  } finally {
    if (studentEnrollmentRequests.get(cacheKey) === request) studentEnrollmentRequests.delete(cacheKey)
  }
}

function getCachedStudentPagePublishedCourses() {
  const cacheKey = getStudentPageCacheKey()
  return cacheKey ? studentPublishedCourseCache.get(cacheKey)?.courses || null : null
}

async function fetchStudentPagePublishedCourses(onLogout) {
  const cacheKey = getStudentPageCacheKey()
  if (!cacheKey) return fetchPublishedCourses(onLogout)
  const cached = studentPublishedCourseCache.get(cacheKey)
  if (cached && Date.now() - cached.savedAt < studentLearningPageCacheTtlMs) return cached.courses

  let request = studentPublishedCourseRequests.get(cacheKey)
  if (!request) {
    const generation = studentDashboardCacheGeneration
    request = fetchPublishedCourses(onLogout).then((courses) => {
      if (generation === studentDashboardCacheGeneration && cacheKey === getStudentPageCacheKey()) {
        studentPublishedCourseCache.set(cacheKey, { courses, savedAt: Date.now() })
      }
      return courses
    })
    studentPublishedCourseRequests.set(cacheKey, request)
  }
  try {
    return await request
  } finally {
    if (studentPublishedCourseRequests.get(cacheKey) === request) {
      studentPublishedCourseRequests.delete(cacheKey)
    }
  }
}

function getStudentCourseContentCacheKey(courseId) {
  const studentId = getStudentPageCacheKey()
  return studentId ? `${studentId}:${courseId}` : ''
}

function getCachedStudentPageCourseContent(courseId) {
  const cacheKey = getStudentCourseContentCacheKey(courseId)
  return cacheKey ? studentCourseContentCache.get(cacheKey)?.content || null : null
}

function getCachedStudentResultsCourseContent(courseId) {
  const cacheKey = getStudentCourseContentCacheKey(courseId)
  return cacheKey ? studentResultsCourseContentCache.get(cacheKey)?.content || null : null
}

function hasFreshStudentPageCourseContent(courseId) {
  const cacheKey = getStudentCourseContentCacheKey(courseId)
  const cached = cacheKey ? studentCourseContentCache.get(cacheKey) : null
  return Boolean(cached && Date.now() - cached.savedAt < studentLearningPageCacheTtlMs)
}

function seedStudentCourseLearning(enrollment) {
  const courseId = enrollment?.courseId?._id || (typeof enrollment?.courseId === 'string' ? enrollment.courseId : null)
  if (!courseId) return
  const cacheKey = getStudentCourseContentCacheKey(String(courseId))
  if (!cacheKey || !enrollment?._id) return
  studentCourseLearningSeeds.set(cacheKey, { enrollment, savedAt: Date.now() })
}

function getStudentCourseLearningSeed(courseId) {
  const cacheKey = getStudentCourseContentCacheKey(courseId)
  const seed = cacheKey ? studentCourseLearningSeeds.get(cacheKey) : null
  if (!seed) return null
  if (Date.now() - seed.savedAt >= studentLearningPageCacheTtlMs) {
    studentCourseLearningSeeds.delete(cacheKey)
    return null
  }
  return seed.enrollment
}

function getInitialStudentCourseLearningEnrollment(courseId) {
  if (!courseId) return null
  const cachedContent = getCachedStudentPageCourseContent(courseId)
  if (cachedContent?.enrollment && cachedContent.enrollment.courseId && typeof cachedContent.enrollment.courseId === 'object') {
    return {
      ...cachedContent.enrollment,
      assignmentSubmissions: cachedContent.assignmentSubmissions || [],
      quizAttempts: cachedContent.quizAttempts || [],
    }
  }
  const enrollment = getStudentCourseLearningSeed(courseId)
  if (!enrollment?.courseId || typeof enrollment.courseId !== 'object') return null
  return {
    ...enrollment,
    assignmentSubmissions: normalizeArray(enrollment.assignmentSubmissions),
    quizAttempts: normalizeArray(enrollment.quizAttempts),
  }
}

async function fetchStudentPageCourseContent(courseId, onLogout) {
  const cacheKey = getStudentCourseContentCacheKey(courseId)
  if (!cacheKey) return fetchStudentCourseContent(courseId, onLogout)
  const cached = studentCourseContentCache.get(cacheKey)
  if (cached && Date.now() - cached.savedAt < studentLearningPageCacheTtlMs) return cached.content

  let request = studentCourseContentRequests.get(cacheKey)
  if (!request) {
    const generation = studentLearningCacheGeneration
    request = fetchStudentCourseContent(courseId, onLogout).then((content) => {
      if (generation === studentLearningCacheGeneration && cacheKey.startsWith(`${getStudentPageCacheKey()}:`)) {
        studentCourseContentCache.set(cacheKey, { content, savedAt: Date.now() })
      }
      return content
    })
    studentCourseContentRequests.set(cacheKey, request)
  }
  try {
    return await request
  } finally {
    if (studentCourseContentRequests.get(cacheKey) === request) studentCourseContentRequests.delete(cacheKey)
  }
}

async function fetchStudentPageResultsCourseContent(courseId, onLogout) {
  const cacheKey = getStudentCourseContentCacheKey(courseId)
  if (!cacheKey) return fetchStudentCourseContent(courseId, onLogout, undefined, 'results')
  const cached = studentResultsCourseContentCache.get(cacheKey)
  if (cached && Date.now() - cached.savedAt < studentLearningPageCacheTtlMs) return cached.content

  let request = studentResultsCourseContentRequests.get(cacheKey)
  if (!request) {
    const generation = studentLearningCacheGeneration
    request = fetchStudentCourseContent(courseId, onLogout, undefined, 'results').then((content) => {
      if (generation === studentLearningCacheGeneration && cacheKey.startsWith(`${getStudentPageCacheKey()}:`)) {
        studentResultsCourseContentCache.set(cacheKey, { content, savedAt: Date.now() })
      }
      return content
    })
    studentResultsCourseContentRequests.set(cacheKey, request)
  }
  try {
    return await request
  } finally {
    if (studentResultsCourseContentRequests.get(cacheKey) === request) {
      studentResultsCourseContentRequests.delete(cacheKey)
    }
  }
}

async function fetchStudentPageCertificates(onLogout) {
  const cacheKey = getStudentPageCacheKey()
  if (!cacheKey) return fetchStudentCertificates(onLogout)
  const cached = studentCertificateCache.get(cacheKey)
  if (cached && Date.now() - cached.savedAt < studentCertificateCacheTtlMs) return cached.certificates

  let request = studentPageCertificateRequests.get(cacheKey)
  if (!request) {
    const generation = studentLearningCacheGeneration
    request = fetchStudentCertificates(onLogout).then((certificates) => {
      if (generation === studentLearningCacheGeneration && cacheKey === getStudentPageCacheKey()) {
        studentCertificateCache.set(cacheKey, { certificates, savedAt: Date.now() })
      }
      return certificates
    })
    studentPageCertificateRequests.set(cacheKey, request)
  }
  try {
    return await request
  } finally {
    if (studentPageCertificateRequests.get(cacheKey) === request) studentPageCertificateRequests.delete(cacheKey)
  }
}

function invalidateStudentResultsCache() {
  const cacheKey = getStudentPageCacheKey()
  if (cacheKey) studentResultsCache.delete(cacheKey)
}

function invalidateStudentLearningPageCaches() {
  const cacheKey = getStudentPageCacheKey()
  if (!cacheKey) return
  studentLearningCacheGeneration += 1
  invalidateStudentRecommendationCache()
  const cachedEnrollments = studentEnrollmentCache.get(cacheKey)
  if (cachedEnrollments) {
    studentEnrollmentCache.set(cacheKey, { ...cachedEnrollments, savedAt: 0 })
  }
  studentResultsCache.delete(cacheKey)
  studentCertificateCache.delete(cacheKey)
  studentPageCertificateRequests.delete(cacheKey)
  const coursePrefix = `${cacheKey}:`
  studentEnrollmentRequests.delete(cacheKey)
  studentCourseContentCache.forEach((cached, key) => {
    if (key.startsWith(coursePrefix)) {
      studentCourseContentCache.set(key, { ...cached, savedAt: 0 })
      studentCourseContentRequests.delete(key)
    }
  })
  studentResultsCourseContentCache.forEach((cached, key) => {
    if (key.startsWith(coursePrefix)) {
      studentResultsCourseContentCache.set(key, { ...cached, savedAt: 0 })
      studentResultsCourseContentRequests.delete(key)
    }
  })
  studentCourseLearningSeeds.forEach((_, key) => {
    if (key.startsWith(coursePrefix)) studentCourseLearningSeeds.delete(key)
  })
}

async function fetchStudentCourseCertificate(courseId, onLogout, signal) {
  const certificates = await fetchStudentCertificates(onLogout, signal)
  const certificate = certificates.find((entry) => String(entry.courseId) === String(courseId))
  if (!certificate) throw new Error('Certificate status for this course could not be found.')
  return certificate
}

async function fetchStudentCertificates(onLogout, signal) {
  const savedAuth = sessionStorage.getItem('lms.auth')
  const auth = savedAuth ? JSON.parse(savedAuth) : null
  if (typeof auth?.token !== 'string') {
    onLogout()
    throw new Error('Your session has ended. Please sign in again.')
  }
  const response = await fetchWithAuth(`${API_BASE_URL}/certificates`, {
    headers: { Authorization: `Bearer ${auth.token}` },
    signal,
  }, API_BASE_URL, auth.token)
  const result = await response.json()
  if (isInvalidSessionResponse(response, result)) {
    onLogout()
    throw new Error('Your session has ended. Please sign in again.')
  }
  if (!response.ok) throw new Error(result.message || 'Certificate status could not be loaded.')
  if (!Array.isArray(result.certificates)) throw new Error('The server returned invalid certificate data.')
  return result.certificates
}

function getCourseQuizTitle(course, quizId) {
  const quizzes = getCourseQuizzes(course)
  return quizzes.find((quiz) => String(quiz._id || quiz.quiz?._id) === String(quizId))?.title || 'Quiz'
}

function getCourseAssignmentTitle(course, assignmentId) {
  const assignments = [
    ...(course.assignments || []),
    ...(course.modules || []).flatMap((module) => (module.contentItems || [])
      .filter((item) => item.type === 'assignment')
      .map((item) => item.assignment || item)),
  ]
  return assignments.find((assignment) => String(assignment._id) === String(assignmentId))?.title || 'Assignment'
}

function getCourseAssignments(course) {
  const moduleAssignments = (course.modules || []).flatMap((module) => (
    (module.contentItems || [])
      .filter((item) => item.type === 'assignment')
      .map((item) => ({ ...item, ...(item.assignment || {}), _id: item._id || item.assignment?._id }))
  ))
  const seenIds = new Set()
  return [...(course.assignments || []), ...moduleAssignments].filter((assignment) => {
    const id = String(assignment._id || '')
    if (!id || seenIds.has(id)) return false
    seenIds.add(id)
    return true
  }).map((assignment) => ({
    ...assignment,
    description: assignment.description || assignment.content || '',
  }))
}

function getCourseQuizzes(course) {
  const quizzes = [
    ...(course.quizzes || []).map((quiz) => quiz.quiz || quiz),
    ...(course.modules || []).flatMap((module) => [
      ...(module.quiz ? [module.quiz.quiz || module.quiz] : []),
      ...(module.contentItems || [])
        .filter((item) => item.type === 'quiz')
        .map((item) => item.quiz || item),
    ]),
  ]
  const seenIds = new Set()
  return quizzes.filter((quiz) => {
    const id = String(quiz._id || quiz.id || '')
    if (!id || seenIds.has(id)) return Boolean(!id)
    seenIds.add(id)
    return true
  })
}

function getCourseActivityDefinitions(course) {
  return [
    ...getCourseLessons(course).map(({ lesson, lessonKey }) => ({
      type: 'video-lesson',
      id: String(lesson._id || lessonKey),
    })),
    ...getCourseQuizzes(course).map((quiz, index) => ({
      type: 'quiz',
      id: String(quiz._id || quiz.id || `course-quiz-${index}`),
    })),
    ...getCourseAssignments(course).map((assignment, index) => ({
      type: 'assignment',
      id: String(assignment._id || assignment.id || `course-assignment-${index}`),
    })),
  ]
}

function getAssignmentAcademicResult(submission, assignment) {
  if (!submission) return null
  const isHustlerAssignment = Boolean(submission.attemptState || assignment?.attemptState)
  const reviewStatus = String(submission.reviewStatus || '').toLowerCase()
  if (!isHustlerAssignment && ['approved', 'rejected'].includes(reviewStatus)) return null
  if (isHustlerAssignment && !['approved', 'rejected'].includes(reviewStatus)) return null
  const marks = Number(
    isHustlerAssignment
      ? submission.finalMarks ?? submission.marksObtained
      : submission.finalMarks
        ?? submission.marksObtained
        ?? submission.manualEvaluation?.marks
        ?? submission.aiEvaluation?.totalMarks,
  )
  const maximumMarks = Number(
    isHustlerAssignment
      ? submission.maximumMarks ?? assignment?.points ?? assignment?.maximumMarks
      : submission.aiEvaluation?.maximumMarks
        ?? submission.humanEvaluation?.maximumMarks
        ?? submission.maximumMarks
        ?? assignment?.points
        ?? assignment?.maximumMarks,
  )
  if (
    !Number.isFinite(marks)
    || !Number.isFinite(maximumMarks)
    || maximumMarks <= 0
    || marks < 0
    || marks > maximumMarks
  ) return null

  const scorePercentage = (marks / maximumMarks) * 100
  return {
    scorePercentage,
    status: isHustlerAssignment
      ? marks >= ASSIGNMENT_PASSING_MARKS ? 'Passed' : 'Failed'
      : scorePercentage >= LEGACY_ASSIGNMENT_PASSING_PERCENTAGE ? 'Passed' : 'Failed',
  }
}

function formatAssignmentTimeRemaining(attemptState, now = Date.now()) {
  const deadlineAt = new Date(attemptState?.deadlineAt || '').getTime()
  if (!Number.isFinite(deadlineAt)) return ''
  const remainingMs = deadlineAt - now
  if (remainingMs <= 0) return 'Deadline passed'
  const totalMinutes = Math.floor(remainingMs / 60_000)
  const days = Math.floor(totalMinutes / 1440)
  const hours = Math.floor((totalMinutes % 1440) / 60)
  const minutes = totalMinutes % 60
  if (days > 0) return `${days}d ${hours}h remaining`
  if (hours > 0) return `${hours}h ${minutes}m remaining`
  return `${minutes}m remaining`
}

function formatAssignmentDeadline(attemptState, fallbackDueDate, now = Date.now()) {
  if (!attemptState?.deadlineAt) {
    return fallbackDueDate ? `Due: ${formatResultDate(fallbackDueDate)}` : 'No due date'
  }
  const deadline = new Date(attemptState.deadlineAt)
  if (Number.isNaN(deadline.getTime())) return 'Deadline unavailable'
  return `${deadline.toLocaleDateString()} · ${formatAssignmentTimeRemaining(attemptState, now)}`
}

function AssignmentAcademicBadge({ submission, assignment }) {
  const result = getAssignmentAcademicResult(submission, assignment)
  if (!result) return null
  const isPassed = result.status === 'Passed'
  const label = isPassed ? 'PASS' : 'FAIL'
  return (
    <span
      className={`student-assignment-academic-result is-${isPassed ? 'passed' : 'failed'}`}
      role="status"
      aria-label={`${label} · ${Math.round(result.scorePercentage)}%`}
    >
      <span className="student-assignment-academic-result__icon" aria-hidden="true">
        {isPassed ? '✓' : '!'}
      </span>
      {label}
    </span>
  )
}

function getLatestAssignmentSubmission(submissions, assignmentId) {
  return submissions
    .filter((submission) => String(submission.assignmentId) === String(assignmentId))
    .sort((left, right) => new Date(right.submittedAt || 0).getTime() - new Date(left.submittedAt || 0).getTime())[0] || null
}

function getAssignmentRecordStatus(submission) {
  if (!submission) return 'pending'
  if (['AI Graded', 'Re-evaluation Requested', 'Human Review', 'Final Result'].includes(submission.gradingStatus)) {
    return 'graded'
  }
  if (['approved', 'rejected'].includes(String(submission.reviewStatus || '').toLowerCase())) return 'graded'
  if (['AI Grading', 'AI Grading Failed', 'Submitted'].includes(submission.gradingStatus)) return 'submitted'
  if (submission.reviewStatus === 'approved') return 'graded'
  if (submission.reviewStatus === 'pending') return 'submitted'
  return 'pending'
}

function getAssignmentStatusLabel(submission, status, assignment) {
  const isHustlerAssignment = Boolean(submission?.attemptState || assignment?.attemptState)
  if (!isHustlerAssignment) {
    if (submission?.reviewStatus === 'approved') return 'Approved'
    if (submission?.reviewStatus === 'rejected') return 'Rejected'
    if (submission?.reviewStatus === 'pending') return 'Pending'
    if (submission?.gradingStatus) return submission.gradingStatus
    if (status === 'graded') return 'Approved'
    return status === 'submitted' ? 'Submitted' : 'Pending'
  }
  if (submission?.reviewStatus === 'approved') return 'Approved'
  if (submission?.reviewStatus === 'rejected') return 'Rejected'
  if (submission?.reviewStatus === 'pending') return 'Pending'
  if (status === 'graded') return getAssignmentAcademicResult(submission)?.status || 'Reviewed'
  return status === 'submitted' ? 'Waiting for Admin review' : 'Not submitted'
}

function getAssignmentWorkflowStatusLabel(submission) {
  if (!submission?.attemptState) {
    if (submission?.reviewStatus === 'approved') return 'Approved'
    if (submission?.reviewStatus === 'rejected') return 'Rejected'
    if (submission?.reviewStatus === 'pending') return 'Pending'
    if (submission?.gradingStatus) return submission.gradingStatus
    return 'Submitted'
  }
  if (submission?.reviewStatus === 'approved') return 'Approved'
  if (submission?.reviewStatus === 'rejected') return 'Rejected'
  if (submission?.reviewStatus === 'pending') return 'Pending'
  return 'Waiting for Admin review'
}

function getLatestEnrollmentsByCourse(enrollments) {
  const latestEnrollmentByCourse = new Map()
  enrollments.forEach((enrollment) => {
    const courseId = String(enrollment.courseId?._id || enrollment.courseId || '')
    if (courseId && !latestEnrollmentByCourse.has(courseId)) {
      latestEnrollmentByCourse.set(courseId, enrollment)
    }
  })
  return latestEnrollmentByCourse
}

function getCourseFieldValues(course, fields) {
  const values = fields.flatMap((field) => {
    const value = course?.[field]
    return Array.isArray(value) ? value : typeof value === 'string' ? [value] : []
  })
  const seen = new Set()
  return values.reduce((result, value) => {
    if (typeof value !== 'string') return result
    const cleaned = value.trim()
    const key = cleaned.toLowerCase()
    if (cleaned && !seen.has(key)) {
      seen.add(key)
      result.push(cleaned)
    }
    return result
  }, [])
}

function createStudentAssignmentRows(courseResults) {
  return courseResults.flatMap(({ enrollment, submissions }) => {
    const course = enrollment.courseId
    return getCourseAssignments(course).map((assignment) => {
      const assignmentSubmissions = submissions.filter((entry) => (
        String(entry.assignmentId) === String(assignment._id)
      ))
      const submission = getLatestAssignmentSubmission(assignmentSubmissions, assignment._id)
      return {
        key: `${enrollment._id}:${assignment._id}`,
        courseId: String(course._id),
        courseName: course.title || 'Course',
        enrollmentId: String(enrollment._id),
        assignment,
        submission,
        submissionHistory: assignmentSubmissions,
        status: getAssignmentRecordStatus(submission),
      }
    })
  })
}

async function fetchStudentAssignmentRows(onLogout) {
  const enrollments = await fetchStudentPageEnrollments(onLogout)
  const latestEnrollments = getLatestEnrollmentsByCourse(enrollments)
  const cachedSubmissionsAvailable = [...latestEnrollments.values()].every((enrollment) => (
    Array.isArray(enrollment.assignmentSubmissions)
  ))
  if (cachedSubmissionsAvailable) {
    return createStudentAssignmentRows([...latestEnrollments.values()].map((enrollment) => ({
      enrollment,
      submissions: enrollment.assignmentSubmissions,
    })))
  }

  const courseResults = await Promise.all([...latestEnrollments.keys()].map(async (courseId) => {
    const result = await fetchStudentCourseContent(courseId, onLogout)
    return { enrollment: result.enrollment, submissions: result.assignmentSubmissions }
  }))
  return createStudentAssignmentRows(courseResults)
}

function getCachedStudentAssignmentRows() {
  const enrollments = getCachedStudentPageEnrollments()
  if (!enrollments) return null
  const latestEnrollments = getLatestEnrollmentsByCourse(enrollments)
  const courseResults = [...latestEnrollments.keys()].map((courseId) => {
    const enrollment = latestEnrollments.get(courseId)
    if (Array.isArray(enrollment?.assignmentSubmissions)) {
      return { enrollment, submissions: enrollment.assignmentSubmissions }
    }
    const content = getCachedStudentPageCourseContent(courseId)
    return content
      ? { enrollment: content.enrollment, submissions: content.assignmentSubmissions }
      : null
  })
  if (courseResults.some((result) => result === null)) return null
  return createStudentAssignmentRows(courseResults)
}

function getDashboardAssignmentStatus(entry) {
  if (!entry.assignment?.attemptState && !entry.submission?.attemptState) {
    const gradingStatus = entry.submission?.gradingStatus
    const academicResult = getAssignmentAcademicResult(entry.submission, entry.assignment)
    if (!gradingStatus && academicResult) return { label: 'Evaluated', tone: 'evaluated' }
    if (gradingStatus) {
      if (['AI Graded', 'Re-evaluation Requested', 'Human Review', 'Final Result'].includes(gradingStatus)) {
        return { label: gradingStatus, tone: 'evaluated' }
      }
      if (gradingStatus === 'AI Grading Failed') return { label: gradingStatus, tone: 'rejected' }
      return { label: gradingStatus, tone: 'submitted' }
    }
    const reviewStatus = entry.submission?.reviewStatus
    if (!entry.submission) return { label: 'Pending', tone: 'pending' }
    if (reviewStatus === 'approved') return { label: 'Evaluated', tone: 'approved' }
    if (reviewStatus === 'rejected') return { label: 'Rejected', tone: 'rejected' }
    if (reviewStatus === 'pending') return { label: 'Pending', tone: 'pending' }
    return { label: 'Submitted', tone: 'submitted' }
  }
  const reviewStatus = entry.submission?.reviewStatus
  if (!entry.submission) return { label: 'Not submitted', tone: 'pending' }
  if (reviewStatus === 'approved') return { label: 'Approved', tone: 'approved' }
  if (reviewStatus === 'rejected') return { label: 'Rejected', tone: 'rejected' }
  if (reviewStatus === 'pending') return { label: 'Pending', tone: 'pending' }
  return { label: 'Waiting for Admin review', tone: 'submitted' }
}

function StudentDashboardUpcomingAssignments({ onLogout }) {
  const cachedAssignments = getCachedStudentAssignmentRows()
  const [assignments, setAssignments] = useState(cachedAssignments || [])
  const [hasAssignmentData, setHasAssignmentData] = useState(cachedAssignments !== null)
  const [loading, setLoading] = useState(cachedAssignments === null)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    let active = true
    async function loadAssignments() {
      setLoading(true)
      setError('')
      try {
        const rows = await fetchStudentAssignmentRows(onLogout)
        if (active) {
          setAssignments(rows)
          setHasAssignmentData(true)
        }
      } catch (loadError) {
        if (active) {
          setError(loadError instanceof Error ? loadError.message : 'Assignments could not be loaded.')
        }
      } finally {
        if (active) setLoading(false)
      }
    }
    void loadAssignments()
    return () => { active = false }
  }, [onLogout, retry])

  const visibleAssignments = [...assignments]
    .sort((left, right) => {
      const priority = (entry) => {
        const status = getDashboardAssignmentStatus(entry).tone
        return status === 'passed' ? 2 : status === 'submitted' ? 1 : 0
      }
      const priorityDifference = priority(left) - priority(right)
      if (priorityDifference) return priorityDifference
      const leftDue = left.assignment.dueDate ? new Date(left.assignment.dueDate).getTime() : Number.POSITIVE_INFINITY
      const rightDue = right.assignment.dueDate ? new Date(right.assignment.dueDate).getTime() : Number.POSITIVE_INFINITY
      return leftDue - rightDue
    })
    .slice(0, 3)

  return (
    <div className="student-dashboard-assignment-list" aria-busy={loading}>
      {error && <p className="student-dashboard-data-error" role="alert">{error}</p>}
      {loading && !hasAssignmentData ? (
        [0, 1, 2].map((item) => (
          <div className="student-dashboard-assignment student-dashboard-assignment--skeleton" key={item} aria-hidden="true">
            <span className="student-page-skeleton student-dashboard-assignment__skeleton-icon" />
            <span className="student-dashboard-assignment__skeleton-copy">
              <i className="student-page-skeleton" />
              <i className="student-page-skeleton is-short" />
            </span>
            <span className="student-page-skeleton student-dashboard-assignment__skeleton-status" />
          </div>
        ))
      ) : !hasAssignmentData && error ? null : assignments.length === 0 ? (
        <EmptyState
          icon="check"
          title="No assignments yet"
          description="Assignments from your enrolled courses will appear here."
        />
      ) : visibleAssignments.map((entry) => {
        const status = getDashboardAssignmentStatus(entry)
        const dueDateLabel = formatAssignmentDeadline(entry.assignment.attemptState, entry.assignment.dueDate)
        return (
          <Link className="student-dashboard-assignment" key={entry.key} to="/student/assignments">
            <span className="student-dashboard-assignment__icon"><Icon name="file" size={18} /></span>
            <span className="student-dashboard-assignment__copy">
              <strong>{entry.assignment.title || 'Assignment'}</strong>
              <span>{entry.courseName}</span>
              <small>{dueDateLabel}</small>
              <AssignmentAcademicBadge submission={entry.submission} assignment={entry.assignment} />
            </span>
            <span className={`student-dashboard-assignment__status is-${status.tone}`}>
              {(entry.assignment.attemptState || entry.submission?.attemptState) && (
                <Icon name={status.tone === 'passed' ? 'check' : status.tone === 'failed' ? 'circleX' : status.tone === 'submitted' ? 'clock' : 'clipboardCheck'} size={12} />
              )}
              {status.label}
            </span>
          </Link>
        )
      })}
      {hasAssignmentData && assignments.length > 3 && (
        <Link className="student-dashboard-assignment-list__more" to="/student/assignments">
          View all assignments <Icon name="arrow" size={15} />
        </Link>
      )}
      {!hasAssignmentData && error && (
        <button
          className="student-dashboard-data-retry"
          type="button"
          onClick={() => setRetry((current) => current + 1)}
        >
          Try again
        </button>
      )}
    </div>
  )
}

function StudentResourcesPage({ onLogout }) {
  const navigate = useNavigate()
  const [initialRecommendationCache] = useState(getCachedStudentRecommendations)
  const [recommendations, setRecommendations] = useState(initialRecommendationCache?.data.recommendations || [])
  const [recommendationSummary, setRecommendationSummary] = useState(initialRecommendationCache
    ? { availableCourseCount: initialRecommendationCache.data.availableCourseCount }
    : null)
  const [recommendationsLoading, setRecommendationsLoading] = useState(initialRecommendationCache === null)
  const [recommendationsRefreshing, setRecommendationsRefreshing] = useState(false)
  const [recommendationsError, setRecommendationsError] = useState('')
  const [recommendationsRetryCount, setRecommendationsRetryCount] = useState(0)

  useEffect(() => {
    let active = true
    const cached = getCachedStudentRecommendations()
    const hasCachedData = cached !== null
    if (cached) {
      setRecommendations(cached.data.recommendations)
      setRecommendationSummary({ availableCourseCount: cached.data.availableCourseCount })
    }
    const shouldRefresh = !cached
      || Date.now() - cached.savedAt >= studentRecommendationCacheTtlMs
    setRecommendationsLoading(!hasCachedData)
    setRecommendationsRefreshing(hasCachedData && shouldRefresh)
    setRecommendationsError('')
    if (!shouldRefresh) return () => { active = false }

    fetchStudentRecommendationsWithCache(onLogout)
      .then((result) => {
        if (active) {
          setRecommendations(result.recommendations)
          setRecommendationSummary({ availableCourseCount: result.availableCourseCount })
        }
      })
      .catch((error) => {
        if (active && error?.name !== 'AbortError') {
          setRecommendationsError(error instanceof Error ? error.message : 'Course recommendations could not be loaded.')
        }
      })
      .finally(() => {
        if (active) {
          setRecommendationsLoading(false)
          setRecommendationsRefreshing(false)
        }
      })
    return () => {
      active = false
    }
  }, [onLogout, recommendationsRetryCount])

  useEffect(() => {
    const refreshLearningData = () => {
      invalidateStudentLearningPageCaches()
      setRecommendationsRetryCount((count) => count + 1)
    }
    const refreshIfStale = () => {
      const cached = getCachedStudentRecommendations()
      if (
        cached
        && document.visibilityState === 'visible'
        && Date.now() - cached.savedAt >= studentRecommendationCacheTtlMs
      ) {
        setRecommendationsRetryCount((count) => count + 1)
      }
    }
    window.addEventListener(STUDENT_LEARNING_PROGRESS_UPDATED_EVENT, refreshLearningData)
    window.addEventListener('focus', refreshIfStale)
    const intervalId = window.setInterval(refreshIfStale, studentRecommendationCacheTtlMs)
    return () => {
      window.removeEventListener(STUDENT_LEARNING_PROGRESS_UPDATED_EVENT, refreshLearningData)
      window.removeEventListener('focus', refreshIfStale)
      window.clearInterval(intervalId)
    }
  }, [])

  const noRecommendationsMessage = !recommendationSummary
    ? 'Recommendations are not available right now.'
    : recommendationSummary.availableCourseCount === 0
      ? 'There are no courses currently available. Check back when new courses are published.'
      : 'No additional published courses are currently available to recommend.'

  return (
    <div className="student-resource-library">
      <header className="student-resource-library__intro">
        <p className="student-resource-library__eyebrow">YOUR LEARNING LIBRARY</p>
        <h1>Learning Resources</h1>
        <p>Explore courses selected to help you take your next learning step.</p>
      </header>

      <section className="student-resource-library__section" aria-labelledby="student-recommended-courses-title">
        <header className="student-resource-library__section-heading">
          <div>
            <h2 id="student-recommended-courses-title">Recommended Courses</h2>
            <p>Discover courses selected from the learning catalog for your next step.</p>
          </div>
        </header>
        <div className="student-recommendations" aria-label="Recommended Courses">
          {recommendationsError && (
            <div className="student-resource-library__error" role="alert">
              <span>{recommendationsError}</span>
              <button
                type="button"
                disabled={recommendationsLoading || recommendationsRefreshing}
                onClick={() => {
                  invalidateStudentRecommendationCache()
                  setRecommendationsRetryCount((count) => count + 1)
                }}
              >
                Try again
              </button>
            </div>
          )}
          {recommendationsRefreshing && (
            <p className="student-recommendations__state" role="status" aria-busy="true">Updating recommendations…</p>
          )}
          {recommendationsLoading ? (
            <div className="student-recommendations__grid" role="status" aria-label="Loading recommended courses" aria-busy="true">
              {[0, 1, 2].map((item) => (
                <article className="student-resource-recommendation-card student-resource-recommendation-card--skeleton" key={item} aria-hidden="true">
                  <span className="student-page-skeleton student-resource-recommendation-card__skeleton-thumbnail" />
                  <span className="student-page-skeleton student-resource-recommendation-card__skeleton-label" />
                  <span className="student-page-skeleton student-resource-recommendation-card__skeleton-title" />
                  <span className="student-page-skeleton student-resource-recommendation-card__skeleton-copy" />
                  <span className="student-page-skeleton student-resource-recommendation-card__skeleton-copy is-short" />
                  <span className="student-page-skeleton student-resource-recommendation-card__skeleton-action" />
                </article>
              ))}
            </div>
          ) : recommendations.length ? (
            <div className="student-recommendations__grid">
              {recommendations.map((course) => {
                const skills = getCourseFieldValues(course, ['skills'])
                const benefits = getCourseFieldValues(course, ['practicalBenefits', 'benefits'])
                const learningObjectives = getCourseFieldValues(course, ['learningObjectives', 'learningOutcomes'])
                const thumbnailUrl = course.thumbnailUrl || course.thumbnail_url
                const title = course.title || course.name || 'Course'
                return (
                  <article className="student-resource-recommendation-card" key={course.id}>
                    {thumbnailUrl ? (
                      <img
                        className="student-resource-recommendation-card__thumbnail"
                        src={thumbnailUrl}
                        alt={`${title} course thumbnail`}
                      />
                    ) : (
                      <div className="student-resource-recommendation-card__thumbnail student-resource-recommendation-card__thumbnail--fallback" aria-hidden="true">
                        <Icon name="bookOpen" size={28} />
                      </div>
                    )}
                    <div className="student-resource-recommendation-card__topline">
                      <span>Recommended</span>
                      <span>{[course.category, course.difficulty].filter(Boolean).join(' · ')}</span>
                    </div>
                    <h3>{title}</h3>
                    {course.description && <p className="student-resource-recommendation-card__description">{course.description}</p>}
                    <p className="student-resource-recommendation-card__duration">
                      Estimated duration: {course.estimatedDurationMinutes > 0
                        ? course.estimatedDurationMinutes >= 60
                          ? `${Math.floor(course.estimatedDurationMinutes / 60)} hr${course.estimatedDurationMinutes >= 120 ? 's' : ''}${course.estimatedDurationMinutes % 60 ? ` ${course.estimatedDurationMinutes % 60} min` : ''}`
                          : `${course.estimatedDurationMinutes} min`
                        : 'Not listed by the course'}
                    </p>
                    <div className="student-resource-recommendation-card__connection">
                      <strong>Why this course is recommended</strong>
                      <p>{course.why || 'Recommendation details are not available for this course.'}</p>
                    </div>
                    {learningObjectives.length > 0 && (
                      <section>
                        <h4>What you can learn</h4>
                        <ul>{learningObjectives.map((objective) => <li key={objective}>{objective}</li>)}</ul>
                      </section>
                    )}
                    <section>
                      <h4>Skills you can gain</h4>
                      {skills.length ? (
                        <div className="student-resource-recommendation-card__skills">
                          {skills.map((skill) => <span className="student-resource-recommendation-card__skill" key={skill}>{skill}</span>)}
                        </div>
                      ) : <p>Course skills have not been listed yet.</p>}
                    </section>
                    <section>
                      <h4>Benefits and practical applications</h4>
                      {benefits.length > 0 ? (
                        <ul>{benefits.map((benefit) => <li key={benefit}>{benefit}</li>)}</ul>
                      ) : (
                        <p>Benefits and practical applications have not been listed by the course.</p>
                      )}
                    </section>
                    <button
                      type="button"
                      className="student-resource-recommendation-card__explore"
                      onClick={() => navigate(`/student/course/${encodeURIComponent(course.id)}`)}
                    >
                      Explore Course
                    </button>
                  </article>
                )
              })}
            </div>
          ) : !recommendationSummary && recommendationsError ? null : (
            <p className="student-recommendations__state">{noRecommendationsMessage}</p>
          )}
        </div>
      </section>

    </div>
  )
}

function StudentAssignmentsPage({ onLogout, onLearningDataChanged }) {
  const [initialAssignments] = useState(getCachedStudentAssignmentRows)
  const [assignments, setAssignments] = useState(initialAssignments || [])
  const [hasAssignmentData, setHasAssignmentData] = useState(initialAssignments !== null)
  const [isLoading, setIsLoading] = useState(initialAssignments === null)
  const [error, setError] = useState('')
  const [selectedStatus, setSelectedStatus] = useState('all')
  const [selectedCourseId, setSelectedCourseId] = useState('all')
  const [activeAssignmentKey, setActiveAssignmentKey] = useState('')
  const [refreshToken, setRefreshToken] = useState(0)
  const hasAssignmentDataRef = useRef(initialAssignments !== null)
  const hasPendingGrading = assignments.some(({ submission }) => (
    ['Submitted', 'AI Grading'].includes(submission?.gradingStatus)
  ))

  useEffect(() => {
    let active = true
    async function loadAssignments() {
      if (!hasAssignmentDataRef.current) setIsLoading(true)
      setError('')
      try {
        const rows = await fetchStudentAssignmentRows(onLogout)
        if (active) {
          setAssignments(rows)
          setHasAssignmentData(true)
          hasAssignmentDataRef.current = true
        }
      } catch (loadError) {
        if (active) setError(loadError instanceof Error ? loadError.message : 'Assignments could not be loaded.')
      } finally {
        if (active) {
          setIsLoading(false)
        }
      }
    }
    void loadAssignments()
    return () => { active = false }
  }, [onLogout, refreshToken])

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'visible') {
        invalidateStudentLearningPageCaches()
        setRefreshToken((current) => current + 1)
      }
    }
    const intervalId = window.setInterval(refresh, hasPendingGrading ? 3000 : 30000)
    window.addEventListener('focus', refresh)
    return () => {
      window.clearInterval(intervalId)
      window.removeEventListener('focus', refresh)
    }
  }, [hasPendingGrading])

  const activeAssignment = assignments.find(({ key }) => key === activeAssignmentKey) || null
  const courseAssignments = selectedCourseId === 'all'
    ? assignments
    : assignments.filter(({ courseId }) => courseId === selectedCourseId)
  const counts = {
    all: courseAssignments.length,
    pending: courseAssignments.filter(({ status }) => status === 'pending').length,
    submitted: courseAssignments.filter(({ status }) => status === 'submitted').length,
    graded: courseAssignments.filter(({ status }) => status === 'graded').length,
  }
  const visibleAssignments = courseAssignments.filter((entry) => (
    (selectedStatus === 'all' || entry.status === selectedStatus)
  )).sort((left, right) => {
    const leftDue = left.assignment.dueDate ? new Date(left.assignment.dueDate).getTime() : Number.POSITIVE_INFINITY
    const rightDue = right.assignment.dueDate ? new Date(right.assignment.dueDate).getTime() : Number.POSITIVE_INFINITY
    return leftDue - rightDue || String(left.assignment.title || '').localeCompare(String(right.assignment.title || ''))
  })
  const courses = [...new Map(assignments.map(({ courseId, courseName }) => [courseId, courseName])).entries()]
  function updateSubmission(entryKey, submission) {
    setAssignments((current) => current.map((entry) => {
      if (entry.key !== entryKey) return entry
      const history = entry.submissionHistory || (entry.submission ? [entry.submission] : [])
      const previousSubmission = history.find((item) => String(item._id) === String(submission._id))
      const updatedSubmission = {
        ...previousSubmission,
        ...submission,
        attemptState: submission.attemptState || previousSubmission?.attemptState,
      }
      const submissionHistory = previousSubmission
        ? history.map((item) => String(item._id) === String(submission._id) ? updatedSubmission : item)
        : [updatedSubmission, ...history]
      const latestSubmission = getLatestAssignmentSubmission(submissionHistory, entry.assignment._id)
      return {
        ...entry,
        submission: latestSubmission,
        submissionHistory,
        status: getAssignmentRecordStatus(latestSubmission),
      }
    }))
    const entry = assignments.find(({ key }) => key === entryKey)
    if (entry) {
      studentCourseContentCache.delete(getStudentCourseContentCacheKey(entry.courseId))
      invalidateStudentResultsCache()
    }
  }

  const filters = [
    { key: 'all', label: hasAssignmentData ? `All Assignments (${counts.all})` : 'All Assignments' },
    { key: 'pending', label: hasAssignmentData ? `Pending (${counts.pending})` : 'Pending' },
    { key: 'submitted', label: hasAssignmentData ? `Awaiting Review (${counts.submitted})` : 'Awaiting Review' },
    { key: 'graded', label: hasAssignmentData ? `Graded (${counts.graded})` : 'Graded' },
  ]

  return (
    <StudentRoutePage eyebrow="STAY ON TRACK" title="Assignments" className="student-assignments-page">
      <div className="student-assignments">
        <header className="student-assignments__header">
          <div className="student-assignments__heading">
            <span className="student-assignments__eyebrow">Stay on Track</span>
            <h1>Your Assignments</h1>
            <p>View, submit, and track your course assignments.</p>
          </div>
          <svg className="student-assignments__illustration" viewBox="0 0 300 160" aria-hidden="true">
            <path d="M232 147c0 0 18-54-14-90 11-12 14-21 13-35l-26-2-27 17-14 36-15 12 14 31 69-2Z" fill="#AAD0B6" opacity="0.7"/>
            <path d="M220 58h-42c-5 0-9 4-9 9v55c0 5 4 9 9 9h67c5 0 9-4 9-9V81l-34-23Z" fill="#f4f5f0" stroke="#c9c7be" strokeWidth="2"/>
            <path d="M220 58v23h34" fill="none" stroke="#d5d0c8" strokeWidth="2"/>
            <path d="M178 84h52M178 96h52M178 108h41" stroke="#88A99A" strokeWidth="2" strokeLinecap="round"/>
            <path d="M250 99l15 15-20 20-17-17" fill="none" stroke="#38A76A" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"/>
            <path d="M267 95l-8 8" stroke="#7DA297" strokeWidth="2" strokeLinecap="round"/>
            <path d="M144 52c0-6 5-11 11-11h43c6 0 11 5 11 11v57c0 6-5 11-11 11h-43c-6 0-11-5-11-11V52Z" fill="#f6f7f1" stroke="#d4d0c4" strokeWidth="2"/>
            <path d="M171 48l39 29-39 29-39-29 39-29Z" fill="#dfece4" opacity="0.9"/>
            <path d="M165 58h13M165 68h26" stroke="#7EA89C" strokeWidth="2" strokeLinecap="round"/>
            <path d="M124 118c14-15 28-19 44-11 9 5 18 6 29 3" fill="none" stroke="#d8b142" strokeWidth="4" strokeLinecap="round"/>
            <path d="M230 105l16-11 28 0c13 0 25 12 25 25v3H203l27-17Z" fill="#D3E8D3"/>
            <path d="M263 98l15 42h3l14-42h-12l-9 17-9-17h-2Z" fill="#f1d474"/>
            <path d="M100 121l-28-34 19 63h27l-18-29Z" fill="#e6d38d" opacity="0.85"/>
            <path d="M65 110l52 30" stroke="#7e7f74" strokeWidth="3" strokeLinecap="round" opacity="0.6"/>
            <path d="M72 61l-25 35" stroke="#f3d363" strokeWidth="5" strokeLinecap="round"/>
            <path d="M47 99l-17 8 27 9-10-17Z" fill="#f3d363"/>
            <path d="M46 91l31-24" stroke="#f0c94f" strokeWidth="4" strokeLinecap="round"/>
            <circle cx="44" cy="87" r="4" fill="#e6c257"/>
          </svg>
        </header>

        <div className="student-assignments__stats" aria-label="Assignment summary">
          {[
            { label: 'Total Assignments', value: counts.all, icon: 'check' },
            { label: 'Pending', value: counts.pending, icon: 'clock', tone: 'amber' },
            { label: 'Awaiting Review', value: counts.submitted, icon: 'check', tone: 'green' },
            { label: 'Graded', value: counts.graded, icon: 'award', tone: 'purple' },
          ].map((stat) => (
            <article className="student-assignments__stat" key={stat.label}>
              <span className={`student-assignments__stat-icon${stat.tone ? ` student-assignments__stat-icon--${stat.tone}` : ''}`}>
                <Icon name={stat.icon} size={20} />
              </span>
              <div>
                <span className="student-assignments__stat-label">{stat.label}</span>
                <strong>
                  {isLoading
                    ? <span className="student-page-skeleton student-assignments__stat-skeleton" aria-hidden="true" />
                    : hasAssignmentData ? stat.value : '—'}
                </strong>
              </div>
            </article>
          ))}
        </div>

        {error && <p className="student-assignments__error" role="alert">{error}</p>}

        <div className="student-assignments__toolbar">
          <div className="student-assignments__tabs" role="tablist" aria-label="Assignment filters">
            {filters.map((filter) => (
              <button
                type="button"
                role="tab"
                aria-selected={selectedStatus === filter.key}
                className={`student-assignments__tab${selectedStatus === filter.key ? ' is-active' : ''}`}
                key={filter.key}
                onClick={() => setSelectedStatus(filter.key)}
              >
                {filter.label}
              </button>
            ))}
          </div>
          <label className="student-assignments__filter">
            <select aria-label="Filter by course" value={selectedCourseId} onChange={(event) => setSelectedCourseId(event.target.value)}>
              <option value="all">All Courses</option>
              {courses.map(([courseId, courseName]) => <option value={courseId} key={courseId}>{courseName}</option>)}
            </select>
            <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 7.5 10 12.5 15 7.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/></svg>
          </label>
        </div>

        <div className="student-assignments__list" aria-label="Assignments list" aria-busy={isLoading}>
          {isLoading ? (
            [0, 1, 2].map((item) => (
              <article className="student-assignment-item student-assignment-item--skeleton" key={item} aria-hidden="true">
                <div className="student-assignment-item__meta">
                  <span className="student-page-skeleton student-assignment-item__skeleton-icon" />
                  <div>
                    <span className="student-page-skeleton student-assignment-item__skeleton-title" />
                    <span className="student-page-skeleton student-assignment-item__skeleton-course" />
                  </div>
                </div>
                <span className="student-page-skeleton student-assignment-item__skeleton-due" />
                <span className="student-page-skeleton student-assignment-item__skeleton-status" />
                <span className="student-page-skeleton student-assignment-item__skeleton-score" />
                <span className="student-page-skeleton student-assignment-item__skeleton-action" />
              </article>
            ))
          ) : !hasAssignmentData ? null : visibleAssignments.length === 0 ? (
            <p className="student-assignments__empty">
              {assignments.length === 0
                ? 'Assignments from your enrolled courses will appear here.'
                : 'No assignments match these filters.'}
            </p>
          ) : visibleAssignments.map((entry) => {
            const { assignment, submission, status } = entry
            const isHustlerAssignment = Boolean(assignment.attemptState || submission?.attemptState)
            const reviewStatus = String(submission?.reviewStatus || '').toLowerCase()
            const failed = reviewStatus === 'rejected'
            const passed = reviewStatus === 'approved'
            const marks = submission?.finalMarks ?? submission?.marksObtained
            const hasMarks = marks !== null
              && marks !== undefined
              && Number.isFinite(Number(marks))
            const statusLabel = getAssignmentStatusLabel(submission, status, assignment)
            const actionLabel = failed ? 'Resubmit' : status === 'graded' ? 'View Details' : status === 'submitted' ? 'View Submission' : 'View & Submit'
            const statusTone = isHustlerAssignment
              ? passed ? 'approved' : failed ? 'rejected' : reviewStatus === 'pending' ? 'pending' : status === 'submitted' ? 'submitted' : 'pending'
              : failed ? 'rejected' : status === 'graded' ? 'graded' : status
            return (
              <article className="student-assignment-item" key={entry.key}>
                <div className="student-assignment-item__meta">
                  <span className="student-assignment-item__icon"><Icon name="book" size={16} /></span>
                  <div>
                    <h2>{assignment.title || 'Assignment'}</h2>
                    <p>{entry.courseName}</p>
                  </div>
                </div>
                <div className="student-assignment-item__due">
                  <Icon name="clock" size={14} />
                  <span>{formatAssignmentDeadline(assignment.attemptState, assignment.dueDate)}</span>
                </div>
                <span className="student-assignment-item__status-stack">
                  <span className={`student-assignment-item__status is-${statusTone}`}>
                    {isHustlerAssignment && (
                      <Icon name={passed ? 'check' : failed ? 'circleX' : status === 'submitted' ? 'clock' : 'clipboardCheck'} size={12} />
                    )}
                    {statusLabel}
                  </span>
                  <AssignmentAcademicBadge submission={submission} assignment={assignment} />
                </span>
                {status === 'graded' && hasMarks ? (
                  <span className="student-assignment-item__score">
                    Score: {marks} / {submission.maximumMarks ?? assignment.points ?? assignment.maximumMarks ?? '—'}
                  </span>
                ) : <span className="student-assignment-item__score-placeholder" aria-hidden="true" />}
                <button
                  type="button"
                  className={`student-assignment-item__action${status === 'pending' || failed ? ' student-assignment-item__action--primary' : ''}`}
                  onClick={() => setActiveAssignmentKey(entry.key)}
                >
                  {actionLabel} <span aria-hidden="true">›</span>
                </button>
              </article>
            )
          })}
        </div>
      </div>

      {activeAssignment && (
        <StudentAssignmentDetail
          entry={activeAssignment}
          onClose={() => setActiveAssignmentKey('')}
          onLogout={onLogout}
          onSubmitted={(submission) => updateSubmission(activeAssignment.key, submission)}
          onLearningDataChanged={onLearningDataChanged}
        />
      )}
    </StudentRoutePage>
  )
}

function getAttemptScore(attempt) {
  const score = attempt.scorePercentage
  if (score !== null && score !== undefined && Number.isFinite(Number(score))) return Number(score)
  const totalPoints = Number(attempt.totalPoints)
  const earnedPoints = attempt.earnedPoints === null || attempt.earnedPoints === undefined
    ? Number.NaN
    : Number(attempt.earnedPoints)
  return Number.isFinite(totalPoints) && totalPoints > 0 && Number.isFinite(earnedPoints)
    ? (earnedPoints / totalPoints) * 100
    : null
}

function formatResultDate(value) {
  const date = value ? new Date(value) : null
  return date && Number.isFinite(date.getTime())
    ? date.toLocaleDateString('en-US', { month: 'short', day: '2-digit', year: 'numeric' })
    : '—'
}

function getCachedStudentResults() {
  const cacheKey = getStudentPageCacheKey()
  if (!cacheKey) return null
  const cachedResults = studentResultsCache.get(cacheKey)
  if (cachedResults) return { ...cachedResults, hasCertificatesData: true }

  const enrollments = getCachedStudentPageEnrollments()
  if (!enrollments) return null
  const courseResults = [...getLatestEnrollmentsByCourse(enrollments).keys()].map((courseId) => {
    const content = getCachedStudentResultsCourseContent(courseId) || getCachedStudentPageCourseContent(courseId)
    return content
      ? {
        courseId,
        enrollment: content.enrollment,
        course: content.enrollment.courseId,
        quizAttempts: content.quizAttempts,
        assignmentSubmissions: content.assignmentSubmissions,
      }
      : null
  })
  if (courseResults.some((result) => result === null)) return null
  const certificateCache = studentCertificateCache.get(cacheKey)
  return {
    courseResults,
    certificates: certificateCache?.certificates || [],
    hasCertificatesData: Boolean(certificateCache),
  }
}

function StudentResultsTableSkeleton() {
  return (
    <div className="student-results__table-wrap student-results__skeleton-wrap" role="status" aria-label="Loading results" aria-busy="true">
      <table className="student-results__table" aria-hidden="true">
        <thead><tr>{[0, 1, 2, 3, 4, 5].map((cell) => <th key={cell}><span className="student-page-skeleton student-results__skeleton-heading" /></th>)}</tr></thead>
        <tbody>{[0, 1, 2].map((row) => (
          <tr key={row}>{[0, 1, 2, 3, 4, 5].map((cell) => (
            <td key={cell}><span className={`student-page-skeleton student-results__skeleton-cell is-cell-${cell}`} /></td>
          ))}</tr>
        ))}</tbody>
      </table>
    </div>
  )
}

function StudentResultsPage({ onLogout }) {
  const navigate = useNavigate()
  const [progressRefresh, setProgressRefresh] = useState(0)
  const [initialResults] = useState(getCachedStudentResults)
  const [courseResults, setCourseResults] = useState(initialResults?.courseResults || [])
  const [certificates, setCertificates] = useState(initialResults?.certificates || [])
  const [hasResultsData, setHasResultsData] = useState(initialResults !== null)
  const [hasCertificatesData, setHasCertificatesData] = useState(initialResults?.hasCertificatesData === true)
  const [activeTab, setActiveTab] = useState('courses')
  const [selectedCourseId, setSelectedCourseId] = useState('all')
  const [loading, setLoading] = useState(initialResults === null)
  const [certificatesLoading, setCertificatesLoading] = useState(initialResults?.hasCertificatesData !== true)
  const [error, setError] = useState('')
  const [certificatesError, setCertificatesError] = useState('')

  useEffect(() => {
    const refreshProgress = () => {
      invalidateStudentLearningPageCaches()
      setProgressRefresh((refresh) => refresh + 1)
    }
    window.addEventListener(STUDENT_LEARNING_PROGRESS_UPDATED_EVENT, refreshProgress)
    return () => window.removeEventListener(STUDENT_LEARNING_PROGRESS_UPDATED_EVENT, refreshProgress)
  }, [])

  useEffect(() => {
    let active = true
    async function loadCertificates() {
      try {
        const loadedCertificates = await fetchStudentPageCertificates(onLogout)
        if (!active) return
        setCertificates(loadedCertificates)
        setHasCertificatesData(true)
        setCertificatesError('')
        const cacheKey = getStudentPageCacheKey()
        const cachedResults = cacheKey ? studentResultsCache.get(cacheKey) : null
        if (cachedResults) {
          studentResultsCache.set(cacheKey, {
            ...cachedResults,
            certificates: loadedCertificates,
          })
        }
      } catch (loadError) {
        if (active) {
          setHasCertificatesData(false)
          setCertificatesError(loadError instanceof Error ? loadError.message : 'Certificate data could not be loaded.')
        }
      } finally {
        if (active) setCertificatesLoading(false)
      }
    }

    async function loadResults() {
      setError('')
      try {
        const enrollments = await fetchStudentPageEnrollments(onLogout)
        const latestEnrollments = getLatestEnrollmentsByCourse(enrollments)
        const courseIds = [...latestEnrollments.keys()]
        const loadedCourseResults = new Array(courseIds.length).fill(null)
        if (courseIds.length === 0 && active) {
          setCourseResults([])
          setHasResultsData(true)
        }
        await Promise.all(courseIds.map(async (courseId, index) => {
          try {
            const result = await fetchStudentPageResultsCourseContent(courseId, onLogout)
            const courseResult = {
              courseId,
              enrollment: result.enrollment,
              course: result.enrollment.courseId,
              quizAttempts: result.quizAttempts,
              assignmentSubmissions: result.assignmentSubmissions,
            }
            loadedCourseResults[index] = courseResult
            if (active) {
              setCourseResults(loadedCourseResults.filter(Boolean))
              setHasResultsData(true)
            }
          } catch (loadError) {
            if (active) {
              setError(loadError instanceof Error ? loadError.message : 'Grades and results could not be loaded.')
            }
          }
        }))
        if (!active) return
        const completedResults = loadedCourseResults.filter(Boolean)
        setCourseResults(completedResults)
        setHasResultsData(completedResults.length > 0 || courseIds.length === 0)
        const cacheKey = getStudentPageCacheKey()
        const cachedCertificates = cacheKey ? studentCertificateCache.get(cacheKey) : null
        if (
          cacheKey
          && cachedCertificates
          && Date.now() - cachedCertificates.savedAt < studentCertificateCacheTtlMs
          && completedResults.length === courseIds.length
        ) {
          studentResultsCache.set(cacheKey, {
            courseResults: completedResults,
            certificates: cachedCertificates.certificates,
          })
        }
      } catch (loadError) {
        if (active) {
          setError(loadError instanceof Error ? loadError.message : 'Grades and results could not be loaded.')
        }
      } finally {
        if (active) {
          setLoading(false)
        }
      }
    }
    void loadCertificates()
    void loadResults()
    return () => { active = false }
  }, [onLogout, progressRefresh])

  const courseRows = courseResults.map((result) => {
    const lessonEntries = getCourseLessons(result.course)
    const activityProgress = getCourseActivityProgress({
      activities: getCourseActivityDefinitions(result.course),
      enrollment: result.enrollment,
      quizAttempts: result.quizAttempts,
      assignmentSubmissions: result.assignmentSubmissions,
    })
    const completedLessons = lessonEntries.filter(({ lesson, lessonKey }) => (
      (result.enrollment.completedLessonIds || []).some((id) => (
        String(id) === String(lesson._id || lessonKey)
      ))
    )).length
    const progress = activityProgress.percentage
    const submittedQuizzes = result.quizAttempts.filter((attempt) => attempt.status === 'submitted')
    const scores = submittedQuizzes.map(getAttemptScore).filter((score) => score !== null)
    const averageScore = scores.length
      ? Math.round(scores.reduce((total, score) => total + score, 0) / scores.length)
      : null
    const lastAttempt = [
      ...submittedQuizzes.map((attempt) => attempt.submittedAt || attempt.createdAt),
      ...result.assignmentSubmissions.map((submission) => submission.submittedAt),
    ].filter(Boolean).sort((left, right) => new Date(right).getTime() - new Date(left).getTime())[0]
    return {
      ...result,
      completedLessons,
      lessonCount: lessonEntries.length,
      completedActivityCount: activityProgress.completedCount,
      totalActivityCount: activityProgress.totalCount,
      progress,
      status: progress >= 100 ? 'completed' : progress > 0 ? 'in-progress' : 'not-started',
      submittedQuizzes,
      averageScore,
      lastAttempt: activityProgress.lastActivity || lastAttempt,
    }
  })
  const allQuizAttempts = courseRows.flatMap((course) => course.submittedQuizzes.map((attempt) => ({
    ...attempt,
    courseId: course.courseId,
    courseName: course.course.title || 'Course',
    quizTitle: getCourseQuizTitle(course.course, attempt.quizId),
    score: getAttemptScore(attempt),
  }))).sort((left, right) => new Date(right.submittedAt || right.createdAt).getTime()
    - new Date(left.submittedAt || left.createdAt).getTime())
  const allAssignments = courseRows.flatMap((course) => course.assignmentSubmissions.map((submission) => ({
    ...submission,
    courseId: course.courseId,
    courseName: course.course.title || 'Course',
    assignmentTitle: getCourseAssignmentTitle(course.course, submission.assignmentId),
    assignment: getCourseAssignments(course.course).find((entry) => (
      String(entry._id) === String(submission.assignmentId)
    )),
  }))).sort((left, right) => new Date(right.submittedAt).getTime() - new Date(left.submittedAt).getTime())
  const scoredAttempts = allQuizAttempts.filter((attempt) => attempt.score !== null)
  const averageScore = scoredAttempts.length
    ? Math.round(scoredAttempts.reduce((total, attempt) => total + attempt.score, 0) / scoredAttempts.length)
    : null
  const totalActivities = courseRows.reduce((total, course) => total + course.totalActivityCount, 0)
  const completedActivities = courseRows.reduce((total, course) => total + course.completedActivityCount, 0)
  const overallProgress = totalActivities ? Math.round((completedActivities / totalActivities) * 100) : 0
  const completedCourseCount = courseRows.filter((course) => course.status === 'completed').length
  const inProgressCourseCount = courseRows.filter((course) => course.status === 'in-progress').length
  const notStartedCourseCount = courseRows.filter((course) => course.status === 'not-started').length
  const earnedCertificates = certificates.filter((entry) => entry.certificate)
  const visibleCourses = selectedCourseId === 'all'
    ? courseRows
    : courseRows.filter((course) => course.courseId === selectedCourseId)
  const recentAttempts = allQuizAttempts.slice(0, 3)

  function openCourse(courseId) {
    navigate(`/student/course/${encodeURIComponent(courseId)}/learn`)
  }

  return (
    <section className="student-results">
      <header className="student-results__hero">
        <div className="student-results__heading">
          <span className="student-results__hero-icon"><Icon name="award" size={27} /></span>
          <div>
            <h1>Your Grades &amp; Results</h1>
            <p>Track your performance and view your results</p>
          </div>
        </div>
        <label className="student-results__filter">
          <span className="sr-only">Filter results by course</span>
          <select value={selectedCourseId} onChange={(event) => setSelectedCourseId(event.target.value)}>
            <option value="all">All Courses</option>
            {courseRows.map((course) => <option key={course.courseId} value={course.courseId}>{course.course.title}</option>)}
          </select>
        </label>
      </header>

      <section className="student-results__summary" aria-label="Learning results summary">
        <button className="student-results__summary-card is-blue" type="button" onClick={() => navigate('/student/courses')}>
          <span className="student-results__summary-icon"><Icon name="bookOpen" size={25} /></span>
          <span><strong>{hasResultsData ? courseRows.length : loading ? <span className="student-page-skeleton student-results__summary-skeleton" /> : '—'}</strong><small>Enrolled Courses</small></span>
        </button>
        <article className="student-results__summary-card is-green">
          <span className="student-results__summary-icon"><Icon name="check" size={23} /></span>
          <span>
            <strong>{hasResultsData ? `${overallProgress}%` : loading ? <span className="student-page-skeleton student-results__summary-skeleton" /> : '—'}</strong>
            <small>Overall Progress</small>
            <i>{hasResultsData || loading
              ? <b className={!hasResultsData ? 'student-page-skeleton' : ''} style={{ width: hasResultsData ? `${overallProgress}%` : '100%' }} />
              : null}</i>
          </span>
        </article>
        <article className="student-results__summary-card is-purple">
          <span className="student-results__summary-icon"><Icon name="spark" size={23} /></span>
          <span><strong>{hasResultsData ? (averageScore === null ? '—' : `${averageScore}%`) : loading ? <span className="student-page-skeleton student-results__summary-skeleton" /> : '—'}</strong><small>Average Score</small></span>
        </article>
        <button className="student-results__summary-card is-orange" type="button" onClick={() => navigate('/student/certificates')}>
          <span className="student-results__summary-icon"><Icon name="award" size={25} /></span>
          <span><strong>{hasCertificatesData ? earnedCertificates.length : certificatesLoading ? <span className="student-page-skeleton student-results__summary-skeleton" /> : '—'}</strong><small>Certificates Earned</small></span>
        </button>
      </section>

      <section className="student-results__content">
        <nav className="student-results__tabs" aria-label="Results categories">
          {[
            ['courses', 'Course Results'],
            ['assignments', 'Assignments'],
            ['quizzes', 'Quizzes'],
            ['certificates', 'Certificates'],
          ].map(([tab, label]) => (
            <button
              key={tab}
              className={activeTab === tab ? 'is-active' : ''}
              type="button"
              aria-current={activeTab === tab ? 'page' : undefined}
              onClick={() => setActiveTab(tab)}
            >
              {label}
            </button>
          ))}
        </nav>
        {error && <p className="student-results__error" role="alert">{error}</p>}
        {loading && !hasResultsData ? <StudentResultsTableSkeleton /> : hasResultsData ? (
          <div className="student-results__table-wrap">
            {activeTab === 'courses' && (
              visibleCourses.length
                ? <table className="student-results__table">
                    <thead><tr><th>Course</th><th>Progress</th><th>Average Score</th><th>Status</th><th>Last Attempt</th><th><span className="sr-only">Course actions</span></th></tr></thead>
                    <tbody>{visibleCourses.map((course) => (
                      <tr key={course.courseId}>
                        <td>
                          <div className="student-results__course">
                            <span className="student-results__course-art">
                              {course.course.thumbnailUrl
                                ? <img src={course.course.thumbnailUrl} alt="" />
                                : <Icon name="bookOpen" size={21} />}
                            </span>
                            <button type="button" onClick={() => openCourse(course.courseId)}>{course.course.title || 'Course'}</button>
                          </div>
                        </td>
                        <td>
                          <div className="student-results__progress">
                            <span>
                              <small>{course.progress}%</small>
                              <small>{course.completedActivityCount} of {course.totalActivityCount} activities</small>
                            </span>
                            <i><b className={course.status === 'completed' ? 'is-completed' : ''} style={{ width: `${course.progress}%` }} /></i>
                          </div>
                        </td>
                        <td><strong className="student-results__score">{course.averageScore === null ? '—' : `${course.averageScore}%`}</strong></td>
                        <td><span className={`student-results__status is-${course.status}`}><Icon name={course.status === 'completed' ? 'check' : 'clock'} size={14} />{course.status === 'completed' ? 'Completed' : course.status === 'not-started' ? 'Not Started' : 'In Progress'}</span></td>
                        <td>{formatResultDate(course.lastAttempt)}</td>
                        <td><button className="student-results__details" type="button" onClick={() => openCourse(course.courseId)}>View Details <Icon name="arrow" size={15} /></button></td>
                      </tr>
                    ))}</tbody>
                  </table>
                : <p className="student-results__empty">No enrolled courses to show yet.</p>
            )}
            {activeTab === 'assignments' && (
              allAssignments.length
                ? <table className="student-results__table">
                    <thead><tr><th>Assignment</th><th>Course</th><th>Review status</th><th>Score</th><th>Result</th><th>Feedback</th><th>Submitted</th><th /></tr></thead>
                    <tbody>{allAssignments.map((assignment) => {
                      const reviewTone = assignment.reviewStatus === 'approved'
                        ? 'completed'
                        : assignment.reviewStatus === 'rejected'
                          ? 'rejected'
                          : assignment.reviewStatus === 'pending'
                            ? 'pending'
                            : assignment.gradingStatus === 'AI Graded'
                              || assignment.gradingStatus === 'Re-evaluation Requested'
                              || assignment.gradingStatus === 'Human Review'
                              || assignment.gradingStatus === 'Final Result'
                              ? 'evaluated'
                              : assignment.gradingStatus === 'AI Grading Failed'
                                ? 'not-started'
                                : 'in-progress'
                      return (
                        <tr key={assignment._id}>
                          <td>{assignment.assignmentTitle}</td>
                          <td>{assignment.courseName}</td>
                          <td><span className={`student-results__status is-${reviewTone}`}>{getAssignmentWorkflowStatusLabel(assignment)}</span></td>
                          <td>{Number.isFinite(assignment.finalMarks) ? assignment.finalMarks : Number.isFinite(assignment.marksObtained) ? assignment.marksObtained : '—'} / {assignment.maximumMarks ?? assignment.aiEvaluation?.maximumMarks ?? assignment.assignment?.points ?? assignment.assignment?.maximumMarks ?? '—'}</td>
                          <td><AssignmentAcademicBadge submission={assignment} assignment={assignment.assignment} /></td>
                          <td>{assignment.reviewComment || assignment.feedback || '—'}</td>
                          <td>{formatResultDate(assignment.submittedAt)}</td>
                          <td><button className="student-results__details" type="button" onClick={() => openCourse(assignment.courseId)}>Open Course <Icon name="arrow" size={15} /></button></td>
                        </tr>
                      )
                    })}</tbody>
                  </table>
                : <p className="student-results__empty">Assignment submissions will appear here when you submit work.</p>
            )}
            {activeTab === 'quizzes' && (
              allQuizAttempts.length
                ? <table className="student-results__table">
                    <thead><tr><th>Quiz</th><th>Course</th><th>Score</th><th>Status</th><th>Attempt Date</th><th /></tr></thead>
                    <tbody>{allQuizAttempts.map((attempt) => (
                      <tr key={attempt._id}>
                        <td>{attempt.quizTitle}</td>
                        <td>{attempt.courseName}</td>
                        <td>{attempt.score === null ? '—' : `${Math.round(attempt.score)}%`}</td>
                        <td><span className={`student-results__status is-${attempt.passed ? 'completed' : 'in-progress'}`}>{attempt.passed ? 'Passed' : 'Failed'}</span></td>
                        <td>{formatResultDate(attempt.submittedAt || attempt.createdAt)}</td>
                        <td><button className="student-results__details" type="button" onClick={() => openCourse(attempt.courseId)}>Open Course <Icon name="arrow" size={15} /></button></td>
                      </tr>
                    ))}</tbody>
                  </table>
                : <p className="student-results__empty">Quiz attempts will appear here after you complete a quiz.</p>
            )}
            {activeTab === 'certificates' && (
              !hasCertificatesData
                ? certificatesLoading
                  ? <StudentResultsTableSkeleton />
                  : <p className="student-results__empty" role={certificatesError ? 'alert' : undefined}>
                    {certificatesError || 'Certificate data is unavailable.'}
                  </p>
                : earnedCertificates.length
                ? <div className="student-results__certificates">
                    {earnedCertificates.map((entry) => (
                      <button key={entry.courseId} type="button" onClick={() => navigate('/student/certificates')}>
                        <span className="student-results__certificate-icon"><Icon name="award" size={21} /></span>
                        <span><strong>{entry.courseName}</strong><small>Certificate earned · {formatResultDate(entry.certificate.completedAt)}</small></span>
                        <Icon name="arrow" size={17} />
                      </button>
                    ))}
                  </div>
                : <p className="student-results__empty">Earned certificates will appear here.</p>
            )}
          </div>
        ) : null}
      </section>

      <div className="student-results__lower">
        <section className="student-results__panel" aria-labelledby="student-results-performance-title">
          <h2 id="student-results-performance-title"><Icon name="chart" size={17} />Performance Overview</h2>
          <div className="student-results__performance">
            <div
              className={`student-results__donut${hasResultsData ? '' : ' is-loading'}`}
              role="img"
              aria-label={hasResultsData ? `${overallProgress}% overall progress` : loading ? 'Overall progress loading' : 'Overall progress unavailable'}
              style={{ '--student-results-progress': `${overallProgress}%` }}
            >
              <span>
                <strong>{hasResultsData ? `${overallProgress}%` : loading ? <span className="student-page-skeleton student-results__summary-skeleton" /> : '—'}</strong>
                <small>Overall Progress</small>
              </span>
            </div>
            <ul>
              <li><i className="is-completed" />Completed<strong>{hasResultsData ? completedCourseCount : loading ? <span className="student-page-skeleton student-results__metric-skeleton" /> : '—'}</strong></li>
              <li><i className="is-progress" />In Progress<strong>{hasResultsData ? inProgressCourseCount : loading ? <span className="student-page-skeleton student-results__metric-skeleton" /> : '—'}</strong></li>
              <li><i className="is-not-started" />Not Started<strong>{hasResultsData ? notStartedCourseCount : loading ? <span className="student-page-skeleton student-results__metric-skeleton" /> : '—'}</strong></li>
            </ul>
          </div>
        </section>
        <section className="student-results__panel" aria-labelledby="student-results-recent-title">
          <h2 id="student-results-recent-title"><Icon name="spark" size={17} />Recent Results</h2>
          <button className="student-results__view-all" type="button" onClick={() => setActiveTab('quizzes')}>View All <Icon name="arrow" size={14} /></button>
          {loading && !hasResultsData
            ? <ul className="student-results__recent student-results__recent--skeleton" aria-hidden="true">
                {[0, 1, 2].map((item) => (
                  <li key={item}>
                    <span className="student-page-skeleton student-results__recent-skeleton-icon" />
                    <span className="student-results__recent-copy">
                      <span className="student-page-skeleton student-results__recent-skeleton-copy" />
                      <span className="student-page-skeleton student-results__recent-skeleton-copy is-short" />
                    </span>
                    <span className="student-page-skeleton student-results__recent-skeleton-score" />
                    <span className="student-page-skeleton student-results__recent-skeleton-date" />
                  </li>
                ))}
              </ul>
            : !hasResultsData
              ? <p className="student-results__empty">Results are unavailable.</p>
              : recentAttempts.length
            ? <ul className="student-results__recent">
                {recentAttempts.map((attempt) => (
                  <li key={attempt._id}>
                    <span className="student-results__recent-icon"><Icon name="check" size={13} /></span>
                    <span className="student-results__recent-copy"><strong>Quiz · {attempt.courseName}</strong><small>{attempt.quizTitle}</small></span>
                    <span className="student-results__recent-score">{attempt.score === null ? 'Submitted' : `Score: ${Math.round(attempt.score)}%`}</span>
                    <time>{formatResultDate(attempt.submittedAt || attempt.createdAt)}</time>
                  </li>
                ))}
              </ul>
            : <p className="student-results__empty">Your recent quiz results will appear here.</p>}
        </section>
      </div>
    </section>
  )
}

async function fetchPublishedCourses(onLogout, signal) {
  const savedAuth = sessionStorage.getItem('lms.auth')
  const auth = savedAuth ? JSON.parse(savedAuth) : null
  if (typeof auth?.token !== 'string') {
    onLogout()
    throw new Error('Your session has ended. Please sign in again.')
  }
  const response = await fetchWithAuth(`${API_BASE_URL}/courses`, {
    headers: { Authorization: `Bearer ${auth.token}` },
    signal,
  }, API_BASE_URL, auth.token)
  const result = await response.json()
  if (isInvalidSessionResponse(response, result)) {
    onLogout()
    throw new Error('Your session has ended. Please sign in again.')
  }
  if (!response.ok) throw new Error(result.message || 'Available courses could not be loaded.')
  if (!Array.isArray(result.courses)) throw new Error('The server returned invalid course data.')
  return result.courses
}

function getCourseCounts(course) {
  const modules = normalizeArray(course?.modules)
  const lessonCount = modules.reduce((count, module) => {
    return count + getModuleVideoLessons(module).length
  }, 0)
  return { modules: modules.length, lessons: lessonCount }
}

function formatCourseDuration(minutes) {
  const value = Number(minutes) || 0
  if (value < 60) return `${value} min`
  const hours = Math.floor(value / 60)
  const remainder = value % 60
  return remainder ? `${hours} hr ${remainder} min` : `${hours} hr`
}

function isValidLessonId(value) {
  return /^[a-f\d]{24}$/i.test(String(value || ''))
}

function getVideoCompletionDuration(video) {
  const duration = Number(video?.duration)
  if (Number.isFinite(duration) && duration > 0) return duration

  if (video?.seekable?.length) {
    const seekableEnd = Number(video.seekable.end(video.seekable.length - 1))
    if (Number.isFinite(seekableEnd) && seekableEnd > 0) return seekableEnd
  }

  return 0
}

function getCourseLessons(course) {
  const modules = normalizeArray(course?.modules)
    .map((module, index) => ({ module, index }))
    .sort((left, right) => (left.module.order ?? left.index) - (right.module.order ?? right.index))
  return modules.flatMap(({ module, index: moduleIndex }) => {
    const lessons = getModuleVideoLessons(module)
    return lessons.map((lesson, lessonIndex) => ({
      module,
      lesson,
      moduleKey: String(module?._id || `${module?.title || 'module'}-${moduleIndex}`),
      lessonKey: String(lesson?._id || `${moduleIndex}-${lessonIndex}`),
    }))
  })
}

function getModuleVideoLessons(module) {
  const contentItems = normalizeArray(module?.contentItems)
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => item?.type === 'video-lesson')
    .sort((left, right) => (left.item.order ?? left.index) - (right.item.order ?? right.index))
    .map(({ item }) => item)
  return contentItems.length ? contentItems : normalizeLessons(module?.lessons)
}

function createEmptyAttentionSession(lessonId = '') {
  return {
    lessonId,
    sessionId: '',
    schedule: [],
    nextIndex: 0,
    pending: false,
    blocked: false,
    initialized: false,
    pendingDetails: null,
    lastVideoPositionSeconds: 0,
    durationSeconds: 0,
    videoUrl: '',
    questionsDuringVideo: 0,
    minIntervalSeconds: 0,
    maxIntervalSeconds: 0,
  }
}

function getModuleLearningItems(module, moduleIndex) {
  const moduleKey = String(module?._id || `${module?.title || 'module'}-${moduleIndex}`)
  const rawContentItems = normalizeArray(module?.contentItems)
  const rawLessons = normalizeLessons(module?.lessons)
  const orderedContentItems = rawContentItems.length
    ? rawContentItems
      .map((item, index) => ({ item, index }))
      .sort((left, right) => (left.item.order ?? left.index) - (right.item.order ?? right.index))
    : []
  const legacyVideoItems = orderedContentItems.length
    && !orderedContentItems.some(({ item }) => item.type === 'video-lesson')
    ? rawLessons.map((lesson, index) => ({
      ...lesson,
      type: 'video-lesson',
      _learningKey: String(lesson._id || `${moduleKey}-lesson-${index}`),
      _moduleKey: moduleKey,
    }))
    : []
  const contentItems = orderedContentItems.length
    ? [
      ...legacyVideoItems,
      ...orderedContentItems.map(({ item, index }) => ({
        ...item,
        _learningKey: String(item._id || `${moduleKey}-item-${index}`),
        _moduleKey: moduleKey,
      })),
    ]
    : rawLessons.map((lesson, index) => ({
      ...lesson,
      type: 'video-lesson',
      _learningKey: String(lesson._id || `${moduleKey}-lesson-${index}`),
      _moduleKey: moduleKey,
    }))
  const items = [...contentItems]
  if (module?.quiz?.questions?.length && !contentItems.some((item) => item.type === 'quiz')) {
    items.push({
      type: 'quiz',
      title: module.quiz.title || 'Module quiz',
      quiz: module.quiz,
      _learningKey: String(module.quiz._id || `${moduleKey}-quiz`),
      _moduleKey: moduleKey,
    })
  }
  return items
}

function getStudentContentLabel(type) {
  return {
    'video-lesson': 'Video',
    quiz: 'Quiz',
    assignment: 'Assignment',
    note: 'Learning resource',
  }[type] || 'Course content'
}

function StudentAssignmentPanel({ courseId, enrollmentId, assignment, submissions, onSubmitted, onLearningDataChanged, onLogout, onContinueLearning, showHeader = true, canSubmit = true }) {
  const [file, setFile] = useState(null)
  const [submitting, setSubmitting] = useState(false)
  const [clockNow, setClockNow] = useState(Date.now())
  const [error, setError] = useState('')
  const [successMessage, setSuccessMessage] = useState('')
  const [isDragging, setIsDragging] = useState(false)
  const [filePreviewUrl, setFilePreviewUrl] = useState('')
  const fileInputRef = useRef(null)
  const submissionInFlightRef = useRef(false)
  const submissionRequestIdRef = useRef('')
  const assignmentId = assignment?._id || assignment?.id || ''
  const assignmentSubmissions = submissions.filter((submission) => (
    String(submission.assignmentId) === String(assignmentId)
  ))
  const latestRecord = assignmentSubmissions
    .slice()
    .sort((left, right) => new Date(right.submittedAt || 0).getTime() - new Date(left.submittedAt || 0).getTime())[0]
  const downloadableSubmissions = assignmentSubmissions.filter((submission) => (
    submission._id && submission.fileName
  ))
  const latestSubmission = assignmentSubmissions
    .filter((submission) => (
      submission.academicStatus === 'Passed'
      || submission.academicStatus === 'Failed'
      || submission.aiEvaluation
    ))
    .slice()
    .sort((left, right) => new Date(right.submittedAt || 0).getTime() - new Date(left.submittedAt || 0).getTime())[0]
    || latestRecord
  const attemptState = latestRecord?.attemptState || assignment?.attemptState || {
    maxAttempts: 3,
    currentAttemptNumber: latestRecord?.attemptNumber || 0,
    attemptsUsed: 0,
    failedAttempts: 0,
    remainingAttempts: 3,
    canSubmit: !latestRecord,
    hasPassed: false,
    hasTechnicalFailure: false,
    hasPendingGrading: false,
    hasPendingHumanReview: false,
    isLocked: false,
    lockoutUntil: null,
    retrySubmissionId: null,
  }
  const attemptStateReceivedAtRef = useRef({ state: attemptState, receivedAt: Date.now() })
  if (attemptStateReceivedAtRef.current.state !== attemptState) {
    attemptStateReceivedAtRef.current = { state: attemptState, receivedAt: Date.now() }
  }
  const lockoutUntilTime = attemptState.lockoutUntil ? new Date(attemptState.lockoutUntil).getTime() : 0
  const isLocked = Boolean(lockoutUntilTime > clockNow)
  const lockoutExpired = Boolean(lockoutUntilTime && lockoutUntilTime <= clockNow)
  const serverDeadlineRemainingMs = Number.isFinite(Number(attemptState.deadlineRemainingSeconds))
    ? Number(attemptState.deadlineRemainingSeconds) * 1000
      - (clockNow - attemptStateReceivedAtRef.current.receivedAt)
    : new Date(attemptState.deadlineAt || '').getTime() - clockNow
  const deadlineExpired = attemptState.deadlineExpired === true || serverDeadlineRemainingMs <= 0
  const deadlineCountdown = Number.isFinite(serverDeadlineRemainingMs)
    ? formatAssignmentTimeRemaining(
      { deadlineAt: new Date(clockNow + Math.max(0, serverDeadlineRemainingMs)).toISOString() },
      clockNow,
    )
    : ''
  const failedAttempts = lockoutExpired
    ? 0
    : Number.isInteger(attemptState.failedAttempts)
      ? attemptState.failedAttempts
      : 0
  const remainingAttempts = lockoutExpired
    ? 3
    : Number.isInteger(attemptState.remainingAttempts)
      ? attemptState.remainingAttempts
      : Math.max(0, 3 - failedAttempts)
  const attemptsUsed = lockoutExpired
    ? 0
    : Number.isInteger(attemptState.attemptsUsed)
      ? attemptState.attemptsUsed
      : failedAttempts
  const canSubmitAttempt = canSubmit
    && (attemptState.canSubmit !== false || (attemptState.deadlineAt && lockoutExpired))
    && !attemptState.hasPassed
    && !attemptState.hasPendingGrading
    && !attemptState.hasPendingHumanReview
    && !deadlineExpired
    && !isLocked
    && remainingAttempts > 0
  const displayAttemptNumber = lockoutExpired
    ? 1
    : attemptState.hasPassed || attemptState.hasPendingGrading || attemptState.hasPendingHumanReview
      ? latestRecord?.attemptNumber || attemptState.currentAttemptNumber || 1
      : attemptState.nextAttemptNumber || latestRecord?.attemptNumber || 1
  const lockoutRemainingMs = isLocked ? lockoutUntilTime - clockNow : 0
  const lockoutCountdown = [
    Math.floor(lockoutRemainingMs / 3_600_000),
    Math.floor((lockoutRemainingMs % 3_600_000) / 60_000),
    Math.floor((lockoutRemainingMs % 60_000) / 1000),
  ].map((value) => String(value).padStart(2, '0')).join(':')
  const isWaitingForGrading = submitting
    || attemptState.hasPendingGrading
    || (attemptState.deadlineAt
      ? latestRecord && !['approved', 'rejected'].includes(String(latestRecord.reviewStatus || '').toLowerCase())
      : ['Submitted', 'AI Grading'].includes(latestRecord?.gradingStatus))

  useEffect(() => {
    if (!file) {
      setFilePreviewUrl('')
      return undefined
    }
    const previewUrl = URL.createObjectURL(file)
    setFilePreviewUrl(previewUrl)
    return () => URL.revokeObjectURL(previewUrl)
  }, [file])

  useEffect(() => {
    if (
      (!lockoutUntilTime || lockoutUntilTime <= Date.now())
      && (!attemptState.deadlineAt || Number(attemptState.deadlineRemainingSeconds) <= 0)
    ) return undefined
    const timerId = window.setInterval(() => setClockNow(Date.now()), 1000)
    return () => window.clearInterval(timerId)
  }, [lockoutUntilTime, attemptState.deadlineAt, attemptState.deadlineRemainingSeconds])

  function chooseAssignmentFile(candidate) {
    if (!candidate) return
    const extension = candidate.name.slice(candidate.name.lastIndexOf('.')).toLowerCase()
    if (!['.pdf', '.docx', '.txt', '.jpg', '.jpeg', '.png', '.webp'].includes(extension)) {
      setError('Choose a PDF, DOCX, TXT, JPEG, PNG, or WEBP file.')
      return
    }
    if (!candidate.size || candidate.size > 10 * 1024 * 1024) {
      setError('Choose a file that is smaller than 10 MB.')
      return
    }
    setError('')
    setSuccessMessage('')
    submissionRequestIdRef.current = Array.from(
      window.crypto.getRandomValues(new Uint8Array(12)),
      (byte) => byte.toString(16).padStart(2, '0'),
    ).join('')
    setFile(candidate)
  }

  function formatFileSize(bytes) {
    return bytes >= 1024 * 1024
      ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
      : `${Math.max(1, Math.round(bytes / 1024))} KB`
  }

  function getSubmissionStatusLabel(submission) {
    if (submission.reviewStatus === 'approved') return 'Approved'
    if (submission.reviewStatus === 'rejected') return 'Rejected'
    if (submission.reviewStatus === 'pending') return 'Pending review'
    if (!attemptState.deadlineAt) {
      if (submission.gradingStatus) return submission.gradingStatus
      return submission.status === 'submitted'
        ? 'Submitted — Awaiting Admin Review'
        : 'Awaiting Admin Review'
    }
    return 'Submitted — Waiting for Admin review'
  }

  async function submitAssignment(event) {
    event.preventDefault()
    if (submissionInFlightRef.current) return
    const form = event.currentTarget
    if (!file) {
      setError('Choose a PDF, DOCX, or TXT file to submit.')
      return
    }
    if (!assignmentId) {
      setError('This assignment is missing its saved ID. Reload the course and try again.')
      return
    }
    submissionInFlightRef.current = true
    setSubmitting(true)
    setError('')
    setSuccessMessage('')
    try {
      const savedAuth = sessionStorage.getItem('lms.auth')
      const auth = savedAuth ? JSON.parse(savedAuth) : null
      if (typeof auth?.token !== 'string') {
        onLogout()
        return
      }
      const formData = new FormData()
      formData.append('file', file)
      formData.append('submissionRequestId', submissionRequestIdRef.current)
      const response = await fetchWithAuth(`${API_BASE_URL}/courses/${encodeURIComponent(courseId)}/assignments/${encodeURIComponent(assignmentId)}/submissions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${auth.token}` },
        body: formData,
      }, API_BASE_URL, auth.token)
      const result = await response.json().catch(() => null)
      if (isInvalidSessionResponse(response, result)) {
        onLogout()
        return
      }
      if (!response.ok) {
        throw new Error(result?.message || `Your assignment could not be submitted (HTTP ${response.status}).`)
      }
      if (!result?.submission?._id) throw new Error('The server did not confirm your assignment submission.')
      onSubmitted(result.submission)
      setFile(null)
      form.reset()
      submissionRequestIdRef.current = ''
      setSuccessMessage('Assignment submitted successfully.')
      onLearningDataChanged()
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Your assignment could not be submitted.')
    } finally {
      submissionInFlightRef.current = false
      setSubmitting(false)
    }
  }

  return (
    <section className={`student-course-activity${showHeader ? ' student-course-assignment-view' : ''}`}>
      {showHeader && (
        <header className="student-course-assignment-view__header">
          <span className="student-course-assignment-view__icon"><Icon name="clipboardCheck" size={20} /></span>
          <h2>{assignment.title}</h2>
          <span className="student-course-assignment-view__badge"><Icon name="clipboardCheck" size={13} />Assignment</span>
          {latestSubmission && (
            <>
              <span className={`student-course-assignment-view__status ${latestSubmission.reviewStatus
                ? `is-${latestSubmission.reviewStatus === 'pending' ? 'submitted' : latestSubmission.reviewStatus}`
                : latestSubmission.gradingStatus || getAssignmentAcademicResult(latestSubmission, assignment)
                  ? 'is-evaluated'
                  : 'is-submitted'}`}>
                <Icon
                  name={latestSubmission.reviewStatus === 'approved' ? 'check' : latestSubmission.reviewStatus === 'rejected' ? 'circleX' : 'clock'}
                  size={12}
                />
                Review: {getSubmissionStatusLabel(latestSubmission)}
              </span>
            </>
          )}
          {latestSubmission && <AssignmentAcademicBadge submission={latestSubmission} assignment={assignment} />}
        </header>
      )}
      {assignment.description && <p className="student-course-activity__instructions">{assignment.description}</p>}
      {showHeader ? (
        <div className="student-course-activity__details student-course-assignment-view__details">
          <span>
            <Icon name="clock" size={19} />
            <span>
              <small>{attemptState.deadlineAt ? 'Enrollment deadline' : 'Due Date'}</small>
              <strong>{attemptState.deadlineAt
                ? formatAssignmentDeadline(attemptState, assignment.dueDate, clockNow)
                : assignment.dueDate ? new Date(assignment.dueDate).toLocaleDateString() : 'No due date'}</strong>
            </span>
          </span>
          <span>
            <Icon name="award" size={20} />
            <span><small>Total Points</small><strong>{Number(assignment.points) || 0} points</strong></span>
          </span>
        </div>
      ) : (
        <div className="student-course-activity__details">
          <span>{attemptState.deadlineAt
            ? `Deadline ${formatAssignmentDeadline(attemptState, assignment.dueDate, clockNow)}`
            : `Due ${assignment.dueDate ? new Date(assignment.dueDate).toLocaleDateString() : 'No due date'}`}</span>
          <span>{Number(assignment.points) || 0} points</span>
        </div>
      )}
      <div className="student-assignment-attempt-summary">
        <strong>Attempted: {attemptsUsed} of {attemptState.maxAttempts || 3}</strong>
        <span>Remaining: {remainingAttempts}</span>
      </div>
      {attemptState.deadlineAt && (
        <p className="student-assignment-deadline" role="status">
          {deadlineExpired
            ? 'The 15-day submission period has ended.'
            : `Time remaining to submit: ${deadlineCountdown}`}
        </p>
      )}
      {isLocked && (
        <div className="student-assignment-attempt-lockout" role="status">
          <p>{attemptState.deadlineAt
            ? 'All 3 reviewed attempts were failed. You can submit again after the 24-hour waiting period, if the assignment deadline remains open.'
            : 'You have used all 3 attempts and have not achieved the required passing score of 75%. You can submit again after the 24-hour waiting period.'}</p>
          <strong>Next submission available in {lockoutCountdown}</strong>
        </div>
      )}
      {lockoutExpired && !attemptState.hasPassed && (
        <p className="student-assignment-attempt-unlocked" role="status">
          Your waiting period has ended. Your attempts have reset, and you can submit again.
        </p>
      )}
      {attemptState.hasPassed && (
        <p className="student-assignment-attempt-passed" role="status">
          This assignment is passed. Further submissions are disabled.
        </p>
      )}
      {isWaitingForGrading && (
        <div className="student-assignment-attempt-pending" role="status">
          <strong>Waiting for Admin review</strong>
          <p>
            {attemptState.deadlineAt
              ? 'Your submission is saved. Another attempt is available after Admin reviews this one.'
              : 'Your assignment is being evaluated. Until then, continue your learning.'}
          </p>
          {!submitting && latestRecord?._id && onContinueLearning && (
            <button type="button" className="student-button" onClick={onContinueLearning}>
              Continue Learning
            </button>
          )}
        </div>
      )}
      {attemptState.hasPendingHumanReview && (
        <p className="student-assignment-attempt-pending" role="status">
          A human re-evaluation is pending. You can submit another attempt after the review is complete.
        </p>
      )}
      {error && <p className="student-courses__message is-error" role="alert">{error}</p>}
      {successMessage && <p className="student-courses__message" role="status">{successMessage}</p>}
      {canSubmitAttempt && (
        <form className={`student-assignment-submit${showHeader ? ' student-assignment-submit--card' : ''}`} onSubmit={submitAssignment}>
          {showHeader && (
            <div className="student-assignment-submit__heading">
              <span className="student-assignment-submit__upload-icon"><Icon name="file" size={20} /></span>
              <span><strong>{latestRecord ? 'Resubmit Assignment' : 'Upload your work'}</strong><small>Upload a PDF, DOCX, TXT, JPEG, PNG, or WEBP file (max 10 MB)</small></span>
            </div>
          )}
          {showHeader ? (
            <label
              className={`student-assignment-submit__dropzone${isDragging ? ' is-dragging' : ''}${file ? ' has-file' : ''}`}
              onDragOver={(event) => {
                event.preventDefault()
                setIsDragging(true)
              }}
              onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) setIsDragging(false)
              }}
              onDrop={(event) => {
                event.preventDefault()
                setIsDragging(false)
                chooseAssignmentFile(event.dataTransfer.files?.[0])
              }}
            >
              <input
                ref={fileInputRef}
                className="student-assignment-submit__file-input"
                type="file"
                accept=".pdf,.docx,.txt,.jpg,.jpeg,.png,.webp,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,image/jpeg,image/png,image/webp"
                onChange={(event) => chooseAssignmentFile(event.currentTarget.files?.[0])}
              />
              <Icon name="file" size={32} />
              <span>Drag and drop your file here</span>
              <small>or</small>
              <span className="student-assignment-submit__choose">Choose File</span>
            </label>
          ) : (
            <label>
              <span>Upload your work (PDF, DOCX, TXT, JPEG, PNG, or WEBP · max 10 MB)</span>
              <input
                type="file"
                accept=".pdf,.docx,.txt,.jpg,.jpeg,.png,.webp,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,image/jpeg,image/png,image/webp"
                onChange={(event) => chooseAssignmentFile(event.currentTarget.files?.[0])}
              />
            </label>
          )}
          {showHeader && file && (
            <div className="student-assignment-submit__uploaded">
              <span className="student-assignment-submit__file-icon"><Icon name="file" size={17} /></span>
              <span className="student-assignment-submit__file-name"><strong>{file.name}</strong><small>{formatFileSize(file.size)}</small></span>
              <a href={filePreviewUrl || undefined} target="_blank" rel="noreferrer">View</a>
              <button
                type="button"
                onClick={() => {
                  setFile(null)
                  setError('')
                  setSuccessMessage('')
                  submissionRequestIdRef.current = ''
                  if (fileInputRef.current) fileInputRef.current.value = ''
                }}
              >
                Remove
              </button>
            </div>
          )}
          <button
            className={`student-button${showHeader ? ' student-assignment-submit__submit' : ''}`}
            type="submit"
            disabled={submitting || (showHeader && !file)}
          >
            {submitting ? 'Submitting…' : showHeader ? <>{latestRecord ? 'Resubmit Assignment' : 'Submit assignment'} <Icon name="arrow" size={15} /></> : latestRecord ? 'Resubmit Assignment' : 'Submit assignment'}
          </button>
        </form>
      )}
      {latestSubmission && (
        <section className="student-assignment-submit__review" aria-label="Assignment evaluation">
          <strong>{getSubmissionStatusLabel(latestSubmission)}</strong>
          <AssignmentAcademicBadge submission={latestSubmission} assignment={assignment} />
          {latestSubmission.gradingError && <p>{latestSubmission.gradingError}</p>}
          {(latestSubmission.gradingStatus === 'AI Graded' || latestSubmission.gradingStatus === 'Re-evaluation Requested'
            || latestSubmission.gradingStatus === 'Human Review' || latestSubmission.gradingStatus === 'Final Result')
            && latestSubmission.aiEvaluation && (
              <>
                <span>AI marks: {latestSubmission.aiEvaluation.totalMarks} / {latestSubmission.aiEvaluation.maximumMarks}</span>
                <div className="student-assignment-evaluation__criteria">
                  <strong>Criterion breakdown</strong>
                  {latestSubmission.aiEvaluation.criteria.map((criterion, index) => (
                    <div key={`${criterion.name}-${index}`}>
                      <strong>{criterion.name}: {criterion.marks} / {criterion.maximumMarks}</strong>
                      <p>{criterion.feedback}</p>
                    </div>
                  ))}
                </div>
                {latestSubmission.aiEvaluation.strengths?.length > 0 && (
                  <p><strong>Strengths:</strong> {latestSubmission.aiEvaluation.strengths.join(' · ')}</p>
                )}
                {latestSubmission.aiEvaluation.improvements?.length > 0 && (
                  <p><strong>Areas to improve:</strong> {latestSubmission.aiEvaluation.improvements.join(' · ')}</p>
                )}
                <p><strong>AI feedback:</strong> {latestSubmission.aiEvaluation.overallFeedback}</p>
              </>
            )}
          {(latestSubmission.gradingStatus === 'Final Result' || latestSubmission.gradingStatus === 'Admin Reviewed') && (
            <div className="student-assignment-evaluation__final">
              <strong>Review status: {getSubmissionStatusLabel(latestSubmission)} · Marks: {latestSubmission.finalMarks ?? latestSubmission.marksObtained} / {latestSubmission.maximumMarks ?? assignment.points ?? 100}</strong>
              <AssignmentAcademicBadge submission={latestSubmission} assignment={assignment} />
              {(latestSubmission.reviewedAt || latestSubmission.reviewDate) && (
                <span>Reviewed: {formatResultDate(latestSubmission.reviewedAt || latestSubmission.reviewDate)}</span>
              )}
              {latestSubmission.humanEvaluation?.criteria?.map((criterion, index) => (
                <div key={`human-${criterion.name}-${index}`}>
                  <strong>{criterion.name}: {criterion.marks} / {criterion.maximumMarks}</strong>
                  <p>{criterion.feedback}</p>
                </div>
              ))}
              {(latestSubmission.reviewComment || latestSubmission.feedback || latestSubmission.finalFeedback)
                && <p>{latestSubmission.reviewComment || latestSubmission.feedback || latestSubmission.finalFeedback}</p>}
            </div>
          )}
          {!latestSubmission.gradingStatus && (
            <>
              {(latestSubmission.finalMarks ?? latestSubmission.marksObtained) !== null
                && (latestSubmission.finalMarks ?? latestSubmission.marksObtained) !== undefined
                && <span>Marks: {latestSubmission.finalMarks ?? latestSubmission.marksObtained} / {latestSubmission.maximumMarks ?? assignment.points ?? assignment.maximumMarks ?? 100}</span>}
              {(latestSubmission.reviewComment || latestSubmission.feedback)
                && <p>{latestSubmission.reviewComment || latestSubmission.feedback}</p>}
            </>
          )}
          {latestSubmission.attemptNumber && (
            <p><strong>Attempt:</strong> {latestSubmission.attemptNumber} of 3</p>
          )}
          {latestSubmission.humanReviewRequest?.reasons?.length > 0 && (
            <div className="student-assignment-evaluation__request-summary">
              <strong>Human re-evaluation reason</strong>
              <ul>{latestSubmission.humanReviewRequest.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
              {latestSubmission.humanReviewRequest.otherExplanation && (
                <p><strong>Other explanation:</strong> {latestSubmission.humanReviewRequest.otherExplanation}</p>
              )}
              {latestSubmission.humanReviewRequest.comments && (
                <p><strong>Additional comments:</strong> {latestSubmission.humanReviewRequest.comments}</p>
              )}
            </div>
          )}
          {!latestSubmission.humanReviewRequest?.reasons?.length && latestSubmission.humanReviewRequest?.reason && (
            <p><strong>Re-evaluation reason:</strong> {latestSubmission.humanReviewRequest.reason}</p>
          )}
        </section>
      )}
      {assignmentSubmissions.length > 1 && (
        <details className="student-assignment-attempt-history">
          <summary>Previous attempt history ({assignmentSubmissions.length})</summary>
          {[...assignmentSubmissions]
            .sort((left, right) => new Date(right.submittedAt || 0).getTime() - new Date(left.submittedAt || 0).getTime())
            .map((attempt) => {
              const evaluation = attempt.humanEvaluation || attempt.aiEvaluation
              const marks = attempt.finalMarks ?? attempt.marksObtained ?? attempt.aiEvaluation?.totalMarks
              const maximumMarks = attempt.aiEvaluation?.maximumMarks ?? evaluation?.maximumMarks ?? assignment.points
              return (
                <article key={attempt._id} className="student-assignment-attempt-history__item">
                  <strong>Attempt {attempt.attemptNumber || '—'} · {marks === undefined ? 'No marks' : `${marks} / ${maximumMarks}`}</strong>
                  <span>{attempt.academicStatus || attempt.gradingStatus || 'Submitted'}</span>
                  {attempt.aiEvaluation?.overallFeedback && <p><strong>AI feedback:</strong> {attempt.aiEvaluation.overallFeedback}</p>}
                  {attempt.aiEvaluation?.criteria?.length > 0 && (
                    <ul>
                      {attempt.aiEvaluation.criteria.map((criterion, index) => (
                        <li key={`${attempt._id}-${criterion.name}-${index}`}>
                          <strong>{criterion.name}: {criterion.marks} / {criterion.maximumMarks}</strong>
                          {criterion.feedback && <span> — {criterion.feedback}</span>}
                        </li>
                      ))}
                    </ul>
                  )}
                  {attempt.finalFeedback && <p><strong>Human feedback:</strong> {attempt.finalFeedback}</p>}
                  {attempt.gradingError && <p>{attempt.gradingError}</p>}
                  {attempt.humanReviewRequest?.reasons?.length > 0 && (
                    <p><strong>Human review requested:</strong> {attempt.humanReviewRequest.reasons.join(' · ')}</p>
                  )}
                </article>
              )
            })}
        </details>
      )}
      {downloadableSubmissions.length > 0 && (
        <div className="student-assignment-submissions">
          <h3>Submissions</h3>
          {downloadableSubmissions.map((submission) => (
            <a className={showHeader ? 'student-assignment-submissions__file' : undefined} key={submission._id} href={`${API_BASE_URL}/assignment-submissions/${encodeURIComponent(submission._id)}/download`} onClick={async (event) => {
              event.preventDefault()
              try {
                const savedAuth = sessionStorage.getItem('lms.auth')
                const auth = savedAuth ? JSON.parse(savedAuth) : null
                if (typeof auth?.token !== 'string') {
                  onLogout()
                  return
                }
                const response = await fetchWithAuth(event.currentTarget.href, {
                  headers: { Authorization: `Bearer ${auth.token}` },
                }, API_BASE_URL, auth.token)
                if (isInvalidSessionResponse(response, {})) {
                  onLogout()
                  return
                }
                if (!response.ok) throw new Error('The submitted file could not be downloaded.')
                const blob = await response.blob()
                const url = URL.createObjectURL(blob)
                const link = document.createElement('a')
                link.href = url
                link.download = submission.fileName
                link.click()
                URL.revokeObjectURL(url)
              } catch (downloadError) {
                setError(downloadError instanceof Error ? downloadError.message : 'The submitted file could not be downloaded.')
              }
            }}>
              {showHeader ? (
                <>
                  <span className="student-assignment-submit__file-icon"><Icon name="file" size={17} /></span>
                  <span className="student-assignment-submit__file-name"><strong>{submission.fileName}</strong><small>Submitted {new Date(submission.submittedAt).toLocaleString()}</small></span>
                  <span>View</span>
                </>
              ) : `${submission.fileName} · Submitted ${new Date(submission.submittedAt).toLocaleString()}`}
            </a>
          ))}
        </div>
      )}
    </section>
  )
}

function StudentAssignmentDetail({ entry, onClose, onLogout, onSubmitted, onLearningDataChanged }) {
  const { assignment, submission, status } = entry
  const reviewStatus = String(submission?.reviewStatus || '').toLowerCase()
  const isRejected = reviewStatus === 'rejected'
  const feedback = submission?.reviewComment || submission?.feedback || submission?.finalFeedback || submission?.aiEvaluation?.overallFeedback
  const marks = submission?.finalMarks ?? submission?.marksObtained
  const hasScore = marks !== null
    && marks !== undefined
    && Number.isFinite(Number(marks))
  const maximumMarks = submission?.maximumMarks ?? assignment.points ?? assignment.maximumMarks
  const academicResult = getAssignmentAcademicResult(submission, assignment)
  const reviewTone = academicResult?.status === 'Failed'
    ? 'failed'
    : academicResult?.status === 'Passed'
      ? 'passed'
      : submission?.gradingStatus
        ? 'evaluated'
        : isRejected ? 'rejected' : 'submitted'

  return (
    <div className="student-assignment-dialog" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose()
    }}>
      <section className="student-assignment-dialog__panel" role="dialog" aria-modal="true" aria-labelledby="student-assignment-dialog-title">
        <header className="student-assignment-dialog__header">
          <div>
            <span className="student-assignments__eyebrow">{entry.courseName}</span>
            <h2 id="student-assignment-dialog-title">{assignment.title || 'Assignment'}</h2>
          </div>
          <button type="button" className="student-assignment-dialog__close" onClick={onClose} aria-label="Close assignment details">×</button>
        </header>
        {submission && (
          <div className={`student-assignment-dialog__review is-${reviewTone}`}>
            <strong>Review status: {getAssignmentStatusLabel(submission, status, assignment)}{isRejected ? ' — resubmission required' : ''}</strong>
            <AssignmentAcademicBadge submission={submission} assignment={assignment} />
            {hasScore && status === 'graded' && !submission.aiEvaluation && (
              <span>Marks: {marks} / {maximumMarks ?? 100}</span>
            )}
            {(submission.reviewedAt || submission.reviewDate) && (
              <span>Reviewed: {formatResultDate(submission.reviewedAt || submission.reviewDate)}</span>
            )}
            {feedback && (!submission.aiEvaluation || submission.reviewComment || submission.feedback) && <p>{feedback}</p>}
          </div>
        )}
        <StudentAssignmentPanel
          courseId={entry.courseId}
          enrollmentId={entry.enrollmentId}
          assignment={assignment}
          submissions={entry.submissionHistory || (submission ? [submission] : [])}
          onSubmitted={onSubmitted}
          onLearningDataChanged={onLearningDataChanged}
          onLogout={onLogout}
          showHeader={false}
        />
      </section>
    </div>
  )
}

function EnrollmentCourseCard({ enrollment }) {
  const course = enrollment.courseId
  const courseId = String(course._id)
  const counts = getCourseCounts(course)
  const { completedCount, totalCount, percentage } = getCourseActivityProgress({
    activities: getCourseActivityDefinitions(course),
    enrollment,
    quizAttempts: enrollment.quizAttempts,
    assignmentSubmissions: enrollment.assignmentSubmissions,
  })
  const difficultyLabels = {
    beginner: 'Beginner',
    intermediate: 'Intermediate',
    advanced: 'Advanced',
    'all-levels': 'All levels',
  }
  const coursePath = `/student/course/${encodeURIComponent(courseId)}/learn`

  return (
    <article className="student-available-course student-enrolled-course">
      {course.thumbnailUrl
        ? <img className="student-available-course__thumbnail" src={course.thumbnailUrl} alt={`${course.title} course thumbnail`} />
        : <div className="student-available-course__thumbnail student-available-course__thumbnail--empty" aria-label="No course thumbnail"><Icon name="book" size={28} /></div>}
      <div className="student-available-course__body student-enrolled-course__body">
        <div className="student-available-course__heading">
          <div>
            <p className="student-available-course__category">
              {course.category || 'Other'} <span>·</span> {difficultyLabels[course.difficulty] || 'Not specified'}
            </p>
            <h3>{course.title}</h3>
          </div>
          <div className="student-enrolled-course__statuses">
            <span className="student-available-course__status">
              {course.status === 'published' ? 'Published' : 'Enrolled'}
            </span>
            {enrollment.status === 'completed' && (
              <span className="student-enrolled-course__completed">Completed</span>
            )}
          </div>
        </div>
        <p className="student-available-course__description">{course.description || course.detailedDescription || 'No course description is available.'}</p>
        <div className="student-available-course__meta">
          <span>{counts.modules} modules</span>
          <span>{counts.lessons} lessons</span>
          <span>{formatCourseDuration(course.estimatedDurationMinutes)}</span>
        </div>
        <div className="student-enrolled-course__progress">
          <div className="student-enrolled-course__progress-copy">
            <span>Learning progress</span>
            <strong>{completedCount} of {totalCount} activities · {percentage}%</strong>
          </div>
          <div className="student-enrolled-course__progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow={percentage} aria-label={`${course.title} progress`}>
            <span style={{ width: `${percentage}%` }} />
          </div>
        </div>
        <div className="student-enrolled-course__actions">
          <Link
            className="student-enrolled-course__continue"
            to={coursePath}
            onClick={() => seedStudentCourseLearning(enrollment)}
          >
            Continue Learning
            <Icon name="arrow" size={16} />
          </Link>
        </div>
      </div>
    </article>
  )
}

function EnrollmentCourseCards({
  enrollments,
  emptyTitle = 'No enrolled courses yet',
  emptyDescription = 'Courses assigned or enrolled for your account will appear here.',
}) {
  const availableEnrollments = enrollments.filter((entry) => entry.courseId && typeof entry.courseId === 'object')
  if (!availableEnrollments.length) {
    return enrollments.length
      ? <p className="student-courses__message is-error" role="alert">Your enrollment exists, but its course details are unavailable. Please contact your administrator.</p>
      : <EmptyState icon="book" title={emptyTitle} description={emptyDescription} />
  }
  return (
    <div className="student-enrolled-courses">
      {availableEnrollments.map((entry) => <EnrollmentCourseCard key={entry._id} enrollment={entry} />)}
    </div>
  )
}

function EnrollmentCourseSkeletons() {
  return (
    <div className="student-enrolled-courses student-enrolled-courses--skeleton" role="status" aria-label="Loading courses" aria-busy="true">
      {[0, 1].map((item) => (
        <article className="student-enrolled-course" key={item} aria-hidden="true">
          <span className="student-page-skeleton student-enrolled-course__skeleton-image" />
          <div className="student-enrolled-course__body student-enrolled-course__skeleton-body">
            <span className="student-page-skeleton student-enrolled-course__skeleton-title" />
            <span className="student-page-skeleton student-enrolled-course__skeleton-line" />
            <span className="student-page-skeleton student-enrolled-course__skeleton-line is-short" />
            <span className="student-page-skeleton student-enrolled-course__skeleton-progress" />
          </div>
        </article>
      ))}
    </div>
  )
}

function StudentDashboardCourses({ onLogout, selectedCategory }) {
  const [progressRefresh, setProgressRefresh] = useState(0)
  const [initialEnrollments] = useState(getCachedStudentPageEnrollments)
  const [enrollments, setEnrollments] = useState(initialEnrollments || [])
  const [loading, setLoading] = useState(initialEnrollments === null)
  const [error, setError] = useState('')
  const [averageScores, setAverageScores] = useState({})
  const [scoresLoading, setScoresLoading] = useState(false)
  const [scoreError, setScoreError] = useState('')

  useEffect(() => {
    const refreshProgress = () => {
      invalidateStudentLearningPageCaches()
      setProgressRefresh((refresh) => refresh + 1)
    }
    window.addEventListener(STUDENT_LEARNING_PROGRESS_UPDATED_EVENT, refreshProgress)
    return () => window.removeEventListener(STUDENT_LEARNING_PROGRESS_UPDATED_EVENT, refreshProgress)
  }, [])

  useEffect(() => {
    let active = true
    fetchStudentPageEnrollments(onLogout)
      .then((loadedEnrollments) => {
        if (!active) return
        setEnrollments(loadedEnrollments)
      })
      .catch((loadError) => {
        if (active) setError(loadError instanceof Error ? loadError.message : 'Your courses could not be loaded.')
      })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [onLogout, progressRefresh])

  const categoryEnrollments = selectedCategory
    ? enrollments.filter((entry) => (
      typeof entry.courseId === 'object'
      && entry.courseId
      && filterCoursesByCategory([entry.courseId], selectedCategory).length > 0
    ))
    : enrollments.slice(0, 3)

  const scoreCourseIds = [...new Set(categoryEnrollments
    .filter((entry) => entry.courseId && typeof entry.courseId === 'object' && entry.courseId._id)
    .map((entry) => String(entry.courseId._id)))]
  const scoreCourseIdsKey = scoreCourseIds.join('|')
  const scoreAttemptDataKey = categoryEnrollments.map((entry) => {
    const courseId = String(entry.courseId?._id || '')
    const attempts = entry.quizAttempts
    return `${courseId}:${Array.isArray(attempts)
      ? attempts.map((attempt) => [
        attempt.status,
        attempt.scorePercentage,
        attempt.earnedPoints,
        attempt.totalPoints,
      ].join(',')).join(';')
      : 'missing'}`
  }).join('|')

  useEffect(() => {
    let active = true
    const knownScores = {}
    const missingCourseIds = []
    categoryEnrollments.forEach((entry) => {
      const courseId = String(entry.courseId?._id || '')
      if (!courseId) return
      if (Array.isArray(entry.quizAttempts)) {
        knownScores[courseId] = getStudentAverageQuizScore(entry.quizAttempts)
      } else {
        missingCourseIds.push(courseId)
      }
    })
    setAverageScores(knownScores)
    if (!missingCourseIds.length) {
      setScoreError('')
      setScoresLoading(false)
      return () => { active = false }
    }

    setScoresLoading(true)
    setScoreError('')
    Promise.allSettled(missingCourseIds.map(async (courseId) => {
      const result = await fetchStudentPageCourseContent(courseId, onLogout)
      return getStudentAverageQuizScore(result.quizAttempts)
    }))
      .then((results) => {
        if (!active) return
        const nextScores = { ...knownScores }
        let failed = false
        results.forEach((result, index) => {
          if (result.status === 'fulfilled') nextScores[missingCourseIds[index]] = result.value
          else failed = true
        })
        setAverageScores(nextScores)
        if (failed) setScoreError('Some course average scores could not be loaded.')
      })
      .finally(() => {
        if (active) setScoresLoading(false)
      })

    return () => { active = false }
  }, [onLogout, progressRefresh, scoreCourseIdsKey, scoreAttemptDataKey])

  return loading
    ? <StudentDashboardCourseTableSkeleton />
    : error && initialEnrollments === null
      ? <p className="student-courses__message is-error" role="alert">{error}</p>
      : <>
        {error && <p className="student-courses__message is-error" role="alert">{error}</p>}
        {scoreError && <p className="student-courses__message is-error" role="alert">{scoreError}</p>}
        <StudentDashboardCourseTable
          enrollments={categoryEnrollments}
          averageScores={averageScores}
          scoresLoading={scoresLoading}
          emptyTitle={selectedCategory ? `No ${selectedCategory} courses yet` : 'No enrolled courses yet'}
          emptyDescription={selectedCategory
            ? `Enrolled courses in ${selectedCategory} will appear here.`
            : 'Courses assigned or enrolled for your account will appear here.'}
        />
      </>
}

function getStudentAverageQuizScore(attempts) {
  const scores = attempts
    .filter((attempt) => attempt.status === 'submitted')
    .map(getAttemptScore)
    .filter((score) => score !== null)
  return scores.length
    ? Math.round(scores.reduce((total, score) => total + score, 0) / scores.length)
    : null
}

function StudentDashboardCourseTable({
  enrollments,
  averageScores,
  scoresLoading,
  emptyTitle,
  emptyDescription,
}) {
  const availableEnrollments = enrollments.filter((entry) => entry.courseId && typeof entry.courseId === 'object')
  if (!availableEnrollments.length) {
    return enrollments.length
      ? <p className="student-courses__message is-error" role="alert">Your enrollment exists, but its course details are unavailable. Please contact your administrator.</p>
      : <EmptyState icon="book" title={emptyTitle} description={emptyDescription} />
  }

  return (
    <div className="student-dashboard-course-table" role="table" aria-label="My courses" aria-busy={scoresLoading}>
      <div className="student-dashboard-course-table__header" role="row">
        <span role="columnheader">Course</span>
        <span role="columnheader">Progress</span>
        <span role="columnheader">Average Score</span>
      </div>
      <div role="rowgroup">
        {availableEnrollments.map((enrollment) => {
          const course = enrollment.courseId
          const courseId = String(course._id)
          const { completedCount, totalCount, percentage, status } = getCourseActivityProgress({
            activities: getCourseActivityDefinitions(course),
            enrollment,
            quizAttempts: enrollment.quizAttempts,
            assignmentSubmissions: enrollment.assignmentSubmissions,
          })
          const averageScore = averageScores[courseId]
          return (
            <div className="student-dashboard-course-table__row" role="row" key={enrollment._id}>
              <div className="student-dashboard-course-table__course" role="cell">
                <Link
                  to={`/student/course/${encodeURIComponent(courseId)}/learn`}
                  aria-label={`Continue learning ${course.title || 'course'}`}
                  onClick={() => seedStudentCourseLearning(enrollment)}
                >
                  {course.thumbnailUrl
                    ? <img src={course.thumbnailUrl} alt="" />
                    : <span className="student-dashboard-course-table__thumbnail-fallback"><Icon name="book" size={20} /></span>}
                  <strong>{course.title || 'Course'}</strong>
                </Link>
              </div>
              <div className="student-dashboard-course-table__progress" role="cell">
                <span className="student-dashboard-course-table__mobile-label">Progress</span>
                <div className="student-dashboard-course-table__progress-copy">
                  <strong>{percentage}%</strong>
                  <small>
                    {status === 'completed'
                      ? 'Completed'
                      : status === 'in-progress' ? 'In Progress' : 'Not Started'}
                    {' · '}{completedCount} of {totalCount} activities
                  </small>
                </div>
                <div
                  className="student-dashboard-course-table__progress-track"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={percentage}
                  aria-label={`${course.title || 'Course'} progress`}
                >
                  <span style={{ width: `${percentage}%` }} />
                </div>
              </div>
              <div className="student-dashboard-course-table__score" role="cell">
                <span>Average Score</span>
                <strong>{averageScore === null || averageScore === undefined ? '—' : `${averageScore}%`}</strong>
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function StudentDashboardCourseTableSkeleton() {
  return (
    <div className="student-dashboard-course-table student-dashboard-course-table--loading" role="status" aria-label="Loading courses" aria-busy="true">
      <div className="student-dashboard-course-table__header" aria-hidden="true">
        <span>Course</span>
        <span>Progress</span>
        <span>Average Score</span>
      </div>
      {[0, 1].map((row) => (
        <div className="student-dashboard-course-table__row" key={row} aria-hidden="true">
          <div className="student-dashboard-course-table__course">
            <span className="student-page-skeleton student-dashboard-course-table__skeleton-thumbnail" />
            <span className="student-page-skeleton student-dashboard-course-table__skeleton-title" />
          </div>
          <div className="student-dashboard-course-table__progress">
            <span className="student-page-skeleton student-dashboard-course-table__skeleton-progress-copy" />
            <span className="student-page-skeleton student-dashboard-course-table__skeleton-progress-track" />
          </div>
          <div className="student-dashboard-course-table__score">
            <span className="student-page-skeleton student-dashboard-course-table__skeleton-score" />
          </div>
        </div>
      ))}
    </div>
  )
}

function StudentAvailableCourseCard({ course, enrollment }) {
  const counts = getCourseCounts(course)
  const difficultyLabels = {
    beginner: 'Beginner',
    intermediate: 'Intermediate',
    advanced: 'Advanced',
    'all-levels': 'All levels',
  }
  return (
    <article className="student-available-course">
      {course.thumbnailUrl
        ? <img className="student-available-course__thumbnail" src={course.thumbnailUrl} alt={`${course.title} course thumbnail`} />
        : <div className="student-available-course__thumbnail student-available-course__thumbnail--empty" aria-label="No course thumbnail"><Icon name="book" size={28} /></div>}
      <div className="student-available-course__body">
        <div className="student-available-course__heading">
          <div>
            <p className="student-available-course__category">
              {course.category || 'Other'} <span>·</span> {difficultyLabels[course.difficulty] || 'Beginner'}
            </p>
            <h3>{course.title}</h3>
          </div>
          <span className="student-available-course__status">{enrollment ? 'Enrolled' : 'Not Enrolled'}</span>
        </div>
        <p className="student-available-course__description">{course.description || course.detailedDescription || 'No course description added yet.'}</p>
        <div className="student-available-course__meta">
          <span>{counts.modules} modules</span>
          <span>{counts.lessons} lessons</span>
          <span>{formatCourseDuration(course.estimatedDurationMinutes)}</span>
        </div>
        {enrollment
          ? <Link
            className="student-available-course__action"
            to={`/student/course/${encodeURIComponent(String(course._id))}/learn`}
            onClick={() => seedStudentCourseLearning({ ...enrollment, courseId: course })}
          >
            Continue Learning <Icon name="arrow" size={15} />
          </Link>
          : <Link className="student-available-course__action" to={`/student/course/${encodeURIComponent(String(course._id))}`}>
            View Details <Icon name="arrow" size={15} />
          </Link>}
      </div>
    </article>
  )
}

function StudentAvailableCourses({ user, onLogout, onCategoriesLoaded, selectedCategory }) {
  const cachedCourses = getCachedStudentPagePublishedCourses()
  const cachedEnrollments = getCachedStudentPageEnrollments()
  const [courses, setCourses] = useState(cachedCourses || [])
  const [enrollments, setEnrollments] = useState(cachedEnrollments || [])
  const [loading, setLoading] = useState(cachedCourses === null)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    const cachedPublishedCourses = getCachedStudentPagePublishedCourses()
    if (cachedPublishedCourses) {
      onCategoriesLoaded(getCourseCategoryNames(cachedPublishedCourses))
    }
    if (!cachedPublishedCourses) setLoading(true)
    Promise.all([
      fetchStudentPagePublishedCourses(onLogout),
      fetchStudentPageEnrollments(onLogout),
    ])
      .then(([publishedCourses, currentEnrollments]) => {
        if (!active) return
        setCourses(publishedCourses)
        setEnrollments(currentEnrollments)
        onCategoriesLoaded(getCourseCategoryNames(publishedCourses))
      })
      .catch((loadError) => {
        if (active) {
          setError(loadError instanceof Error ? loadError.message : 'Available courses could not be loaded.')
        }
      })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [onCategoriesLoaded, onLogout, user?.id])

  const enrollmentsByCourseId = new Map()
  for (const entry of enrollments) {
    if (!entry.courseId || entry.status === 'cancelled') continue
    const enrolledCourseId = String(entry.courseId?._id || entry.courseId)
    if (!enrollmentsByCourseId.has(enrolledCourseId)) enrollmentsByCourseId.set(enrolledCourseId, entry)
  }

  const categoryCourses = filterCoursesByCategory(courses, selectedCategory)

  async function enrollInCourse(course) {
    const courseId = String(course._id)
    setEnrollingCourseId(courseId)
    setEnrollmentErrors((current) => ({ ...current, [courseId]: '' }))
    try {
      const savedAuth = sessionStorage.getItem('lms.auth')
      const auth = savedAuth ? JSON.parse(savedAuth) : null
      if (typeof auth?.token !== 'string') {
        onLogout()
        return
      }
      const response = await fetchWithAuth(`${API_BASE_URL}/enrollments`, {
        method: 'POST',
        headers: {
          Authorization: `******`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ courseId }),
      }, API_BASE_URL, auth.token)
      const result = await response.json()
      if (isInvalidSessionResponse(response, result)) {
        onLogout()
        return
      }
      if (!response.ok) throw new Error(result.message || 'You could not be enrolled in this course.')
      if (!result.enrollment?._id) throw new Error('The server did not confirm your enrollment.')
      setEnrollments((current) => [
        { ...result.enrollment, courseId: course },
        ...current.filter((entry) => String(entry.courseId?._id || entry.courseId) !== courseId),
      ])
      onLearningDataChanged()
    } catch (enrollError) {
      setEnrollmentErrors((current) => ({
        ...current,
        [courseId]: enrollError instanceof Error ? enrollError.message : 'You could not be enrolled in this course.',
      }))
    } finally {
      setEnrollingCourseId('')
    }
  }

  return (
    <section className="student-panel student-available-courses" aria-labelledby="student-available-courses-title">
      <div className="student-section-heading">
        <div><span className="student-eyebrow">KEEP LEARNING</span><h2 id="student-available-courses-title">All Courses</h2></div>
      </div>
      {error && <p className="student-courses__message is-error" role="alert">{error}</p>}
      {loading && !courses.length
        ? <p role="status">Loading courses…</p>
        : categoryCourses.length
          ? <div className="student-available-courses__grid">
            {categoryCourses.map((course) => (
              <StudentAvailableCourseCard
                key={course._id}
                course={course}
                enrollment={enrollmentsByCourseId.get(String(course._id))}
              />
            ))}
          </div>
          : !error && (selectedCategory
            ? <EmptyState
              icon="book"
              title={`No ${selectedCategory} courses found`}
              description={`Published courses in ${selectedCategory} will appear here.`}
            />
            : <EmptyState
              icon="book"
              title="No published courses yet"
              description="Published courses will appear here when the administrator adds them."
            />)}
    </section>
  )
}

function FileFormatIcon({ format }) {
  switch (format) {
    case 'pdf':
      return (
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <path d="M14 2v6h6" />
          <path d="M9 13h1.5a1.5 1.5 0 0 0 0-3H9v6" />
          <path d="M14 10h2a1.5 1.5 0 0 1 1.5 1.5v3A1.5 1.5 0 0 1 16 16h-2z" />
        </svg>
      )
    case 'doc':
      return (
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <path d="M14 2v6h6M8 12h8m-8 4h6" />
        </svg>
      )
    case 'ppt':
      return (
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="2" y="3" width="20" height="14" rx="2" />
          <path d="M8 21h8m-4-4v4m-3-11h3a2 2 0 0 1 0 4H9v2" />
        </svg>
      )
    case 'sheet':
      return (
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <path d="M14 2v6h6M8 13h8m-8 4h8M12 9v11" />
        </svg>
      )
    case 'zip':
      return (
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M10 2v4m4-4v4M10 10v4m4-4v4M10 18v4m4-4v4" />
          <rect x="3" y="2" width="18" height="20" rx="2" />
          <path d="M12 18a2 2 0 1 0 0 4 2 2 0 0 0 0-4z" />
        </svg>
      )
    case 'code':
      return (
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m8 10-3 3 3 3m8-6 3 3-3 3m-5-8-2 12" />
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        </svg>
      )
    case 'image':
      return (
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="3" width="18" height="18" rx="2" />
          <circle cx="8.5" cy="8.5" r="1.5" />
          <path d="m21 15-5-5L5 21" />
        </svg>
      )
    case 'video':
      return (
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="2" y="4" width="20" height="16" rx="2" />
          <path d="m10 9 5 3-5 3z" />
        </svg>
      )
    default:
      return (
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
          <path d="M14 2v6h6M8 13h8m-8 4h8" />
        </svg>
      )
  }
}

function getFormatKey(format, url = '') {
  const f = (format || '').toLowerCase().trim().replace(/^\./, '')
  if (['pdf'].includes(f)) return 'pdf'
  if (['doc', 'docx', 'txt', 'rtf', 'odt', 'pages'].includes(f)) return 'doc'
  if (['ppt', 'pptx', 'key'].includes(f)) return 'ppt'
  if (['xls', 'xlsx', 'csv', 'numbers'].includes(f)) return 'sheet'
  if (['zip', 'rar', '7z', 'tar', 'gz', 'bz2'].includes(f)) return 'zip'
  if (['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'bmp'].includes(f)) return 'image'
  if (['mp4', 'mov', 'avi', 'mkv', 'webm'].includes(f)) return 'video'
  if (['mp3', 'wav', 'ogg', 'm4a', 'flac'].includes(f)) return 'audio'
  if (['js', 'jsx', 'ts', 'tsx', 'py', 'java', 'c', 'cpp', 'cs', 'html', 'css', 'json', 'sql'].includes(f)) return 'code'

  const cleanUrl = (url || '').split('?')[0].split('#')[0]
  const ext = (cleanUrl.split('.').pop() || '').toLowerCase()
  if (ext === 'pdf') return 'pdf'
  if (['doc', 'docx', 'txt'].includes(ext)) return 'doc'
  if (['ppt', 'pptx'].includes(ext)) return 'ppt'
  if (['xls', 'xlsx', 'csv'].includes(ext)) return 'sheet'
  if (['zip', 'rar', '7z'].includes(ext)) return 'zip'
  if (['png', 'jpg', 'jpeg', 'webp'].includes(ext)) return 'image'
  if (['mp4', 'mov', 'webm'].includes(ext)) return 'video'
  return 'file'
}

function getFormatLabel(formatKey) {
  switch (formatKey) {
    case 'pdf': return 'PDF Document'
    case 'doc': return 'Word Document'
    case 'ppt': return 'Presentation'
    case 'sheet': return 'Spreadsheet'
    case 'zip': return 'Archive / ZIP'
    case 'image': return 'Image File'
    case 'video': return 'Video File'
    case 'audio': return 'Audio File'
    case 'code': return 'Source Code'
    default: return 'Document'
  }
}

function getResourceFileName(resource) {
  if (resource.title && typeof resource.title === 'string' && resource.title.trim()) {
    return resource.title.trim()
  }
  const url = resource.url || ''
  const cleanUrl = url.split('?')[0].split('#')[0]
  const filename = cleanUrl.split('/').pop()
  return filename ? decodeURIComponent(filename) : 'Learning Resource'
}

function getResourceOriginalFileName(resource) {
  const url = resource.url || resource.publicId || ''
  const cleanUrl = url.split('?')[0].split('#')[0]
  const filename = cleanUrl.split('/').pop()
  return filename ? decodeURIComponent(filename) : ''
}

function getResourceDownloadFilename(resource, fallbackTitle) {
  const filename = resource?.originalName || resource?.fileName || fallbackTitle || getResourceOriginalFileName(resource) || 'download'
  const extension = (resource?.format || getResourceOriginalFileName(resource).split('.').pop() || 'pdf').replace(/^\./, '')
  return extension && !filename.toLowerCase().endsWith(`.${extension.toLowerCase()}`)
    ? `${filename}.${extension}`
    : filename
}

function normalizeResourceName(name) {
  if (!name || typeof name !== 'string') return ''
  return name
    .toLowerCase()
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/[^a-z0-9]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function canonicalStoragePath(url) {
  if (!url || typeof url !== 'string') return ''
  const clean = url.split('?')[0].split('#')[0]
  return clean
    .replace(/\/s--[A-Za-z0-9_-]+--\//, '/')
    .replace(/\/v\d+\//, '/')
}

function isSameResource(a, b) {
  if (!a || !b) return false
  if (a._id && b._id && String(a._id) === String(b._id)) return true
  if (a.publicId && b.publicId && a.publicId === b.publicId) return true
  if (a.url && b.url && a.url.trim() === b.url.trim()) return true
  if (
    (a.fileHash && b.fileHash && a.fileHash === b.fileHash)
    || (a.etag && b.etag && a.etag === b.etag)
  ) {
    return true
  }
  const pathA = canonicalStoragePath(a.url)
  const pathB = canonicalStoragePath(b.url)
  if (pathA && pathB && pathA === pathB) return true

  const bytesA = Number(a.bytes)
  const bytesB = Number(b.bytes)
  if (Number.isFinite(bytesA) && Number.isFinite(bytesB) && bytesA > 0 && bytesA === bytesB) {
    const normA = normalizeResourceName(a.title || a.url)
    const normB = normalizeResourceName(b.title || b.url)
    if (normA && normB && normA === normB) return true
  }
  return false
}

function mergeResources(primary, duplicate) {
  const titleA = primary.title?.trim() || ''
  const titleB = duplicate.title?.trim() || ''
  const isAFilename = titleA.includes('_') || /\.[a-z0-9]{2,5}$/i.test(titleA)
  const isBFilename = titleB.includes('_') || /\.[a-z0-9]{2,5}$/i.test(titleB)

  let preferredTitle = titleA || titleB
  if (isAFilename && !isBFilename && titleB) {
    preferredTitle = titleB
  } else if (!isAFilename && isBFilename && titleA) {
    preferredTitle = titleA
  }

  const primarySources = primary.sourceType ? primary.sourceType.split(' & ') : []
  const duplicateSources = duplicate.sourceType ? duplicate.sourceType.split(' & ') : []
  const combinedSources = Array.from(new Set([...primarySources, ...duplicateSources])).filter(Boolean)
  const combinedSourceType = combinedSources.join(' & ')

  return {
    ...duplicate,
    ...primary,
    title: preferredTitle,
    format: primary.format || duplicate.format || '',
    bytes: primary.bytes || duplicate.bytes || 0,
    sourceType: combinedSourceType || primary.sourceType || duplicate.sourceType,
    alternatePublicIds: Array.from(new Set([...(primary.alternatePublicIds || []), primary.publicId, duplicate.publicId].filter(Boolean))),
    alternateUrls: Array.from(new Set([...(primary.alternateUrls || []), primary.url, duplicate.url].filter(Boolean))),
    alternateIds: Array.from(new Set([...(primary.alternateIds || []), primary._id, duplicate._id].filter(Boolean))),
  }
}

function getStudentResourceFileUrl(courseId, resource, download = false) {
  if (!courseId) return resource?.url || ''
  let token = ''
  try {
    const auth = JSON.parse(sessionStorage.getItem('lms.auth') || 'null')
    if (typeof auth?.token === 'string') token = auth.token
  } catch {}

  const targetId = resource?._id
    || (getFormatKey(resource?.format, resource?.url) === 'pdf' ? 'file' : resource?.publicId)
    || 'file'
  const params = new URLSearchParams()
  if (token && getFormatKey(resource?.format, resource?.url) !== 'pdf') params.set('token', token)
  if (download) params.set('download', 'true')
  if (resource?.publicId) params.set('publicId', resource.publicId)
  if (resource?.url) params.set('url', resource.url)

  return `${API_BASE_URL}/courses/${encodeURIComponent(courseId)}/resources/${encodeURIComponent(targetId)}/file?${params.toString()}`
}

async function fetchStudentResourceFile(courseId, resource, download, signal) {
  const fileUrl = getStudentResourceFileUrl(courseId, resource, download)
  let token = ''
  try {
    const auth = JSON.parse(sessionStorage.getItem('lms.auth') || 'null')
    if (typeof auth?.token === 'string') token = auth.token
  } catch {}

  const headers = token ? { Authorization: `Bearer ${token}` } : {}
  const response = await fetchWithAuth(fileUrl, { headers, signal }, API_BASE_URL, token)
  if (!response.ok) {
    const errorJson = await response.json().catch(() => ({}))
    const failureMessage = getFormatKey(resource?.format, resource?.url) === 'pdf'
      ? `PDF ${download ? 'download' : 'view'} failed with status ${response.status}.`
      : `Download failed with status ${response.status}.`
    throw new Error(errorJson.message || failureMessage)
  }
  return response.blob()
}

function formatResourceDate(dateValue) {
  if (!dateValue) return null
  try {
    const d = new Date(dateValue)
    if (Number.isNaN(d.getTime())) return null
    return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' }).format(d)
  } catch {
    return null
  }
}

function formatFileSize(bytes) {
  if (!bytes || typeof bytes !== 'number' || bytes <= 0 || !Number.isFinite(bytes)) return null
  const units = ['B', 'KB', 'MB', 'GB']
  let size = bytes
  let unitIndex = 0
  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024
    unitIndex += 1
  }
  return `${size >= 10 ? Math.round(size) : size.toFixed(1)} ${units[unitIndex]}`
}

function StudentCourseLearning({
  enrollment,
  onEnrollmentUpdated,
  onLearningDataChanged,
  onLogout,
  requestedLessonId,
  requestedActivityId,
  requestedActivityType,
  contentSearch,
  courseContentStatus,
}) {
  const location = useLocation()
  const navigate = useNavigate()
  const course = enrollment?.courseId && typeof enrollment.courseId === 'object'
    ? enrollment.courseId
    : {}
  const orderedCourseModules = normalizeArray(course.modules)
    .map((module, index) => ({ module, index }))
    .sort((left, right) => (left.module?.order ?? left.index) - (right.module?.order ?? right.index))
  const orderedCourse = { ...course, modules: orderedCourseModules.map(({ module }) => module) }
  const lessons = getCourseLessons(orderedCourse)
  const moduleItems = orderedCourseModules.map(({ module, index }) => ({
    module,
    moduleKey: String(module?._id || `${module?.title || 'module'}-${index}`),
    items: getModuleLearningItems(module, index).filter((item) => item.type !== 'note'),
  }))
  const courseLevelItems = [
    ...normalizeArray(course.quizzes).map((quiz, index) => ({
      type: 'quiz',
      title: quiz?.title || `Course quiz ${index + 1}`,
      quiz,
      _learningKey: String(quiz?._id || `course-quiz-${index}`),
      _moduleKey: '',
    })),
    ...normalizeArray(course.assignments).map((assignment, index) => ({
      ...assignment,
      type: 'assignment',
      _learningKey: String(assignment?._id || `course-assignment-${index}`),
      _moduleKey: '',
    })),
  ]
  const allContentItems = [...moduleItems.flatMap(({ items }) => items), ...courseLevelItems]
  const initialCompletedLessonIds = new Set(normalizeArray(enrollment.completedLessonIds).map(String))
  const initialQuizAttempts = normalizeArray(enrollment.quizAttempts)
  const initialAssignmentSubmissions = normalizeArray(enrollment.assignmentSubmissions)
  const activityItems = allContentItems.filter((item) => (
    ['video-lesson', 'quiz', 'assignment'].includes(item.type)
  ))
  const isInitiallyCompleted = (item) => {
    if (item.type === 'video-lesson') {
      return initialCompletedLessonIds.has(String(item._id || item._learningKey))
    }
    if (item.type === 'quiz') {
      const quizId = String(item.quiz?._id || item._learningKey)
      return initialQuizAttempts.some((attempt) => (
        String(attempt.quizId) === quizId && attempt.status === 'submitted' && attempt.passed === true
      ))
    }
    const assignmentId = String(item._id || item._learningKey)
    const latestSubmission = initialAssignmentSubmissions
      .filter((submission) => String(submission.assignmentId) === assignmentId)
      .sort((left, right) => (
        new Date(right.submittedAt || 0).getTime() - new Date(left.submittedAt || 0).getTime()
      ))[0]
    return Boolean(latestSubmission)
  }
  const initialFrontierIndex = activityItems.findIndex((item) => !isInitiallyCompleted(item))
  const requestedActivityItem = requestedActivityId && ['quiz', 'assignment'].includes(requestedActivityType)
    ? allContentItems.find((item) => (
      item.type === requestedActivityType
      && String(item.type === 'quiz' ? item.quiz?._id || item._learningKey : item._learningKey) === requestedActivityId
    ))
    : null
  const requestedLessonItem = requestedLessonId
    ? activityItems.find((item) => item.type === 'video-lesson' && String(item._id || item._learningKey) === requestedLessonId)
    : null
  const requestedInitialItem = requestedActivityItem || requestedLessonItem
  const requestedInitialIndex = activityItems.indexOf(requestedInitialItem)
  const requestedInitialAccessible = requestedInitialItem && (
    isInitiallyCompleted(requestedInitialItem)
    || initialFrontierIndex < 0
    || requestedInitialIndex <= initialFrontierIndex
  )
  const initialActivity = requestedInitialAccessible
    ? requestedInitialItem
    : activityItems[initialFrontierIndex] || activityItems[0]
  const initialLessonId = initialActivity?.type === 'video-lesson'
    ? String(initialActivity._id || initialActivity._learningKey)
    : lessons[0]?.lessonKey || ''
  const [activeLessonId, setActiveLessonId] = useState(initialLessonId)
  const [activeContentItemId, setActiveContentItemId] = useState(
    initialActivity?.type && initialActivity.type !== 'video-lesson'
      ? initialActivity._learningKey
      : '',
  )
  const [detailsTab, setDetailsTab] = useState('overview')
  const [lessonInfoTab, setLessonInfoTab] = useState('overview')
  const [videoOpenSequence, setVideoOpenSequence] = useState(0)
  const [transcriptPlayback, setTranscriptPlayback] = useState({ lessonKey: '', cueIndex: -1 })
  const [selectedVideoLanguage, setSelectedVideoLanguage] = useState(
    () => getCourseVideoLanguagePreference(course._id),
  )
  const [videoLanguagePreferenceError, setVideoLanguagePreferenceError] = useState('')
  const attentionCheckCopy = getAttentionCheckCopy(selectedVideoLanguage)
  const [transcriptSearch, setTranscriptSearch] = useState('')
  const [expandedModules, setExpandedModules] = useState(() => new Set(
    orderedCourseModules.length
      ? [String(orderedCourseModules[0].module._id || `${orderedCourseModules[0].module.title}-0`)]
      : [],
  ))
  const [savingLessonId, setSavingLessonId] = useState('')
  const [optimisticallyCompletedLessonIds, setOptimisticallyCompletedLessonIds] = useState(() => new Set())
  const [progressError, setProgressError] = useState('')
  const [autoplayBlockedLessonId, setAutoplayBlockedLessonId] = useState('')
  const [assignmentSubmissions, setAssignmentSubmissions] = useState(enrollment.assignmentSubmissions || [])
  const [quizAttempts, setQuizAttempts] = useState(enrollment.quizAttempts || [])
  useEffect(() => {
    setAssignmentSubmissions(enrollment.assignmentSubmissions || [])
  }, [enrollment.assignmentSubmissions])
  useEffect(() => {
    setQuizAttempts(enrollment.quizAttempts || [])
  }, [enrollment.quizAttempts])
  const [courseCertificate, setCourseCertificate] = useState(null)
  const [courseCertificateLoading, setCourseCertificateLoading] = useState(true)
  const [courseCertificateError, setCourseCertificateError] = useState('')
  const [courseCertificateRefresh, setCourseCertificateRefresh] = useState(0)
  const [courseCertificatePdf, setCourseCertificatePdf] = useState({ certificateId: '', url: '' })
  const [downloadingResourceId, setDownloadingResourceId] = useState('')
  const [resourceAccessError, setResourceAccessError] = useState('')

  const [courseCertificatePdfLoading, setCourseCertificatePdfLoading] = useState(false)
  const [courseCertificatePdfError, setCourseCertificatePdfError] = useState('')
  const [courseCertificatePdfRetry, setCourseCertificatePdfRetry] = useState(0)
  const courseCertificatePdfUrlRef = useRef('')
  const videoPlayerRef = useRef(null)
  const pendingVideoLanguageSwitchRef = useRef(null)
  const videoPlayerContainerRef = useRef(null)
  const videoControlsHideTimeoutRef = useRef(null)
  const [failedVideoSourceKey, setFailedVideoSourceKey] = useState('')
  const [isVideoPlayerFullscreen, setIsVideoPlayerFullscreen] = useState(false)
  const [videoPlayerFullscreenError, setVideoPlayerFullscreenError] = useState('')
  const [isVideoMuted, setIsVideoMuted] = useState(false)
  const [isVideoSettingsMenuOpen, setIsVideoSettingsMenuOpen] = useState(false)
  const [isVideoLanguageOptionsOpen, setIsVideoLanguageOptionsOpen] = useState(false)
  const [areVideoControlsVisible, setAreVideoControlsVisible] = useState(false)
  const [areVideoControlsKeyboardFocused, setAreVideoControlsKeyboardFocused] = useState(false)
  const transcriptCueListRef = useRef(null)
  const transcriptCueRefs = useRef([])
  const transcriptScriptRef = useRef(null)
  const transcriptScriptCueRefs = useRef([])
  const assignmentStatusRefreshRef = useRef(false)
  const lessonPlaybackPositionsRef = useRef({ ...(enrollment.lessonPlaybackPositions || {}) })
  const lessonWatchedPositionsRef = useRef({
    ...(enrollment.lessonPlaybackPositions || {}),
    ...(enrollment.lessonWatchedPositions || {}),
  })
  const playbackPositionSaveRef = useRef(new Map())
  const learningActivitySampleRef = useRef({ lessonId: '', positionSeconds: 0, sampledAt: 0 })
  const learningActivityPendingRef = useRef(new Map())
  const initialAttentionLesson = lessons.find(({ lesson, lessonKey }) => (
    String(lesson._id || lessonKey) === activeLessonId
  ))?.lesson
  const attentionSessionRef = useRef(createEmptyAttentionSession(
    initialAttentionLesson ? String(initialAttentionLesson._id || activeLessonId) : '',
  ))
  const attentionResponseFinalizationRef = useRef('')
  const attentionTimeoutTriggeredRef = useRef('')
  const [attentionCheckChallenge, setAttentionCheckChallenge] = useState(null)
  const [attentionCheckAnswer, setAttentionCheckAnswer] = useState([])
  const [attentionCheckSecondsRemaining, setAttentionCheckSecondsRemaining] = useState(10)
  const [attentionCheckLoading, setAttentionCheckLoading] = useState(false)
  const [attentionCheckError, setAttentionCheckError] = useState('')
  const [attentionCheckConfigurationError, setAttentionCheckConfigurationError] = useState('')
  const [attentionCheckPlaybackError, setAttentionCheckPlaybackError] = useState('')
  const [attentionCheckRetry, setAttentionCheckRetry] = useState(null)
  const startedLessonIds = useRef(new Set([
    ...(enrollment.startedLessonIds || []).map(String),
    ...(enrollment.completedLessonIds || []).map(String),
  ]))
  const activeIndex = lessons.length
    ? Math.max(0, lessons.findIndex(({ lesson, lessonKey }) => (
        String(lesson?._id || lessonKey) === activeLessonId
      )))
    : -1
  const activeEntry = activeIndex >= 0 ? lessons[activeIndex] : null
  const activeVideoKey = activeEntry
    ? `${String(course._id || '')}:${String(activeEntry.lesson?._id || activeEntry.lessonKey || '')}`
    : ''
  const activeVideoLanguage = resolveCourseVideoLanguage(
    activeEntry?.lesson,
    selectedVideoLanguage,
  )
  const activeVideoLanguageVersion = getCourseVideoLanguageVersion(
    activeEntry?.lesson,
    activeVideoLanguage,
  )
  const activeVideoUrl = activeVideoLanguageVersion.videoUrl || ''
  const videoSourceKey = activeVideoUrl
    ? `${activeVideoKey}:${activeVideoLanguage}:${activeVideoUrl}:${videoOpenSequence}`
    : ''
  useEffect(() => {
    setIsVideoSettingsMenuOpen(false)
    setIsVideoLanguageOptionsOpen(false)
    setIsVideoMuted(false)
    if (videoPlayerRef.current) videoPlayerRef.current.muted = false
  }, [videoSourceKey])

  const videoMediaFailed = Boolean(videoSourceKey && failedVideoSourceKey === videoSourceKey)
  const activeTranscriptLanguage = resolveCourseTranscriptLanguage(
    activeEntry?.lesson,
    selectedVideoLanguage,
    activeVideoLanguage,
  )
  const activeTranscriptLanguageVersion = getCourseVideoLanguageVersion(
    activeEntry?.lesson,
    activeTranscriptLanguage,
  )
  const transcriptLanguageLabel = VIDEO_LANGUAGE_LABELS[activeTranscriptLanguage || selectedVideoLanguage]
  const savedTranscriptCues = Array.isArray(activeTranscriptLanguageVersion.transcriptCues)
    ? activeTranscriptLanguageVersion.transcriptCues
    : EMPTY_TRANSCRIPT_CUES
  const subtitleCues = Array.isArray(activeTranscriptLanguageVersion.subtitleCues)
    ? activeTranscriptLanguageVersion.subtitleCues
    : EMPTY_TRANSCRIPT_CUES
  const transcriptText = typeof activeTranscriptLanguageVersion.transcriptText === 'string'
    ? activeTranscriptLanguageVersion.transcriptText
    : ''
  const transcriptCues = useMemo(() => (
    savedTranscriptCues.length
      ? savedTranscriptCues
      : alignTranscriptTextWithCues(transcriptText, subtitleCues)
  ), [savedTranscriptCues, subtitleCues, transcriptText])
  const configuredTranscriptStartOffset = Number(activeTranscriptLanguageVersion.transcriptStartOffsetSeconds)
  const transcriptStartOffsetSeconds = Number.isFinite(configuredTranscriptStartOffset)
    && Math.abs(configuredTranscriptStartOffset) <= 43200
    ? configuredTranscriptStartOffset
    : 0
  const effectiveTranscriptStartOffsetSeconds = savedTranscriptCues.length
    ? transcriptStartOffsetSeconds
    : 0
  const filteredTranscriptCues = transcriptCues
    .map((cue, index) => ({ cue, index }))
    .filter(({ cue }) => cue.text.toLocaleLowerCase().includes(transcriptSearch.trim().toLocaleLowerCase()))
  const transcriptTextBlocks = transcriptText
    .split(/\n+/)
    .map((block) => block.trim())
    .filter((block) => block && block.toLocaleLowerCase().includes(transcriptSearch.trim().toLocaleLowerCase()))
  const activeTranscriptCueIndex = transcriptPlayback.lessonKey === activeVideoKey
    && transcriptPlayback.language === activeTranscriptLanguage
    ? transcriptPlayback.cueIndex
    : findActiveTranscriptCueIndex(transcriptCues, 0, effectiveTranscriptStartOffsetSeconds)
  useEffect(() => {
    pendingVideoLanguageSwitchRef.current = null
    setTranscriptSearch('')
    setIsVideoSettingsMenuOpen(false)
    setIsVideoLanguageOptionsOpen(false)
  }, [activeVideoKey])
  useEffect(() => {
    setSelectedVideoLanguage(getCourseVideoLanguagePreference(course._id))
    setVideoLanguagePreferenceError('')
  }, [course._id])
  const activeContentItem = allContentItems.find((item) => item._learningKey === activeContentItemId)
  const showCourseCertificate = course.generateCertificate !== false
  const hasCurrentCourseCertificate = String(courseCertificate?.courseId || '') === String(course._id || '')
  const completedLessonIds = new Set([
    ...(enrollment.completedLessonIds || []).map(String),
    ...optimisticallyCompletedLessonIds,
    ...(savingLessonId ? [savingLessonId] : []),
  ])
  const hasPassedQuiz = (quizId) => Boolean(quizId) && quizAttempts.some((attempt) => (
    String(attempt.quizId) === String(quizId)
    && attempt.status === 'submitted'
    && attempt.passed === true
  ))
  const getLatestAssignmentSubmission = (assignmentId) => assignmentSubmissions
    .filter((submission) => String(submission.assignmentId) === String(assignmentId))
    .sort((left, right) => (
      new Date(right.submittedAt || 0).getTime() - new Date(left.submittedAt || 0).getTime()
    ))[0]
  const isActivityComplete = (item) => {
    if (item.type === 'video-lesson') {
      return (enrollment.completedLessonIds || []).some((id) => (
        String(id) === String(item._id || item._learningKey)
      ))
    }
    if (item.type === 'quiz') return hasPassedQuiz(item.quiz?._id || item._learningKey)
    if (item.type === 'assignment') {
      return Boolean(getLatestAssignmentSubmission(item._id || item._learningKey))
    }
    return false
  }
  const nextIncompleteActivity = activityItems.find((item) => !isActivityComplete(item)) || null
  const nextIncompleteActivityIndex = nextIncompleteActivity ? activityItems.indexOf(nextIncompleteActivity) : -1
  const isCourseItemAccessible = (item) => {
    if (!item || !['video-lesson', 'quiz', 'assignment'].includes(item.type)) return true
    const itemIndex = activityItems.indexOf(item)
    return isActivityComplete(item)
      || nextIncompleteActivityIndex < 0
      || (itemIndex >= 0 && itemIndex <= nextIncompleteActivityIndex)
  }
  const filteredModuleItems = moduleItems.map((group) => ({
    ...group,
    items: group.items.filter((item) => (
      !contentSearch || item.title?.toLowerCase().includes(contentSearch.trim().toLowerCase())
    )),
  }))
  const filteredCourseLevelItems = courseLevelItems.filter((item) => (
    !contentSearch || item.title?.toLowerCase().includes(contentSearch.trim().toLowerCase())
  ))
  const courseResources = useMemo(() => {
    const list = []

    function addResource(resource, parentTitle = '', parentType = '') {
      if (!resource || !resource.url || typeof resource.url !== 'string') return
      const trimmedUrl = resource.url.trim()
      if (!trimmedUrl) return

      const candidate = {
        ...resource,
        url: trimmedUrl,
        _key: String(resource._id || resource.publicId || trimmedUrl),
        sourceTitle: parentTitle || '',
        sourceType: parentType || '',
      }

      const existingIndex = list.findIndex((item) => isSameResource(item, candidate))
      if (existingIndex >= 0) {
        list[existingIndex] = mergeResources(list[existingIndex], candidate)
      } else {
        list.push(candidate)
      }
    }

    normalizeArray(course?.resources).forEach((res) => addResource(res, course?.title || '', 'Course'))

    normalizeArray(course?.modules).forEach((mod) => {
      if (!mod) return
      normalizeArray(mod.resources).forEach((res) => addResource(res, mod.title || '', 'Module'))

      normalizeLessons(mod.lessons).forEach((les) => {
        if (!les) return
        normalizeArray(les.resources).forEach((res) => addResource(res, les.title || '', 'Lesson'))
      })

      normalizeArray(mod.contentItems).forEach((item, itemIndex) => {
        if (!item) return
        normalizeArray(item.resources).forEach((res) => addResource(res, item.title || '', item.type === 'note' ? 'Learning resource' : 'Lesson'))
        const noteContent = [item.description, item.content]
          .filter((value) => typeof value === 'string' && value.trim())
          .join('\n\n')
        if (item.type === 'note' && noteContent) {
          list.push({
            _key: String(item._id || `${mod.title || 'module'}-${item.title || 'resource'}-${itemIndex}`),
            title: item.title || 'Learning resource',
            content: noteContent,
            format: 'TXT',
            topic: course.category || mod.title || course.title || 'Course',
            courseId: String(course._id || ''),
            courseName: course.title || 'Course',
            sourceTitle: mod.title || '',
            sourceType: 'Learning resource',
            isInlineNote: true,
            date: item.updatedAt || course.updatedAt,
          })
        }
      })
    })

    return list
  }, [course])
  const activeContentIndex = allContentItems.findIndex((item) => (
    item._learningKey === activeContentItemId
    || (!activeContentItemId && item.type === 'video-lesson' && item._learningKey === activeEntry?.lessonKey)
  ))
  const showVideoPlayer = detailsTab === 'overview'
    && Boolean(activeEntry?.lesson)
    && (!activeContentItem || activeContentItem.type === 'video-lesson')
  const isActiveQuiz = detailsTab === 'overview' && activeContentItem?.type === 'quiz'
  const isActiveAssignment = detailsTab === 'overview' && activeContentItem?.type === 'assignment'
  const hasActiveQuizAttempt = isActiveQuiz && quizAttempts.some((attempt) => (
    String(attempt.quizId) === String(activeContentItem.quiz?._id)
    && attempt.status === 'started'
  ))
  const hasPendingAssignmentGrading = assignmentSubmissions.some((submission) => (
    ['Submitted', 'AI Grading'].includes(submission.gradingStatus)
  ))

  useEffect(() => {
    setAssignmentSubmissions(enrollment.assignmentSubmissions || [])
  }, [enrollment.assignmentSubmissions])

  useEffect(() => {
    setQuizAttempts(enrollment.quizAttempts || [])
  }, [enrollment.quizAttempts])

  useEffect(() => {
    lessonPlaybackPositionsRef.current = {
      ...lessonPlaybackPositionsRef.current,
      ...(enrollment.lessonPlaybackPositions || {}),
    }
    lessonWatchedPositionsRef.current = {
      ...lessonWatchedPositionsRef.current,
      ...(enrollment.lessonWatchedPositions || {}),
    }
  }, [enrollment.lessonPlaybackPositions, enrollment.lessonWatchedPositions])

  useEffect(() => {
    setProgressError('')
  }, [enrollment.courseId])

  useEffect(() => {
    if (activeTranscriptCueIndex < 0) return
    const container = lessonInfoTab === 'transcript'
      ? transcriptScriptRef.current
      : transcriptCueListRef.current
    const cue = lessonInfoTab === 'transcript'
      ? transcriptScriptCueRefs.current[activeTranscriptCueIndex]
      : transcriptCueRefs.current[activeTranscriptCueIndex]
    if (!container || !cue) return
    const containerBounds = container.getBoundingClientRect()
    const cueBounds = cue.getBoundingClientRect()
    if (cueBounds.top < containerBounds.top) {
      container.scrollTo({
        top: container.scrollTop + cueBounds.top - containerBounds.top - 6,
        behavior: 'smooth',
      })
    } else if (cueBounds.bottom > containerBounds.bottom) {
      container.scrollTo({
        top: container.scrollTop + cueBounds.bottom - containerBounds.bottom + 6,
        behavior: 'smooth',
      })
    }
  }, [activeTranscriptCueIndex, activeVideoKey, lessonInfoTab, transcriptCues])

  function seekToTranscriptCue(cue) {
    const video = videoPlayerRef.current
    if (!video || !Number.isFinite(cue.startTimeMs)) return
    video.currentTime = Math.max(0, cue.startTimeMs / 1000 + effectiveTranscriptStartOffsetSeconds)
    updateTranscriptPlaybackTime(video)
  }

  function switchVideoLanguage(language) {
    if (!['en', 'fr'].includes(language) || language === selectedVideoLanguage) {
      setIsVideoSettingsMenuOpen(false)
      setIsVideoLanguageOptionsOpen(false)
      return
    }
    const nextVideoLanguage = resolveCourseVideoLanguage(activeEntry?.lesson, language)
    const video = videoPlayerRef.current
    const previousSwitch = pendingVideoLanguageSwitchRef.current
    if (video && activeVideoUrl && nextVideoLanguage && nextVideoLanguage !== activeVideoLanguage) {
      const positionSeconds = Number(video.currentTime) || 0
      saveLessonPlaybackPosition(activeEntry, positionSeconds, true, !video.paused)
      pendingVideoLanguageSwitchRef.current = {
        lessonKey: activeVideoKey,
        language: nextVideoLanguage,
        positionSeconds,
        wasPlaying: !video.paused,
      }
    } else if (
      previousSwitch?.lessonKey === activeVideoKey
      && nextVideoLanguage
      && nextVideoLanguage !== activeVideoLanguage
    ) {
      pendingVideoLanguageSwitchRef.current = { ...previousSwitch, language: nextVideoLanguage }
    } else {
      pendingVideoLanguageSwitchRef.current = null
    }
    const preferenceSaved = saveCourseVideoLanguagePreference(course._id, language)
    setVideoLanguagePreferenceError(preferenceSaved
      ? ''
      : 'Your language preference could not be saved and may reset when you refresh.')
    setSelectedVideoLanguage(language)
    setFailedVideoSourceKey('')
    setIsVideoSettingsMenuOpen(false)
    setIsVideoLanguageOptionsOpen(false)
  }

  function updateTranscriptPlaybackTime(video) {
    if (!Number.isFinite(video.currentTime)) return
    const cueIndex = findActiveTranscriptCueIndex(
      transcriptCues,
      video.currentTime,
      effectiveTranscriptStartOffsetSeconds,
    )
    setTranscriptPlayback((current) => (
      current.lessonKey === activeVideoKey
        && current.language === activeTranscriptLanguage
        && current.cueIndex === cueIndex
        ? current
        : { lessonKey: activeVideoKey, language: activeTranscriptLanguage, cueIndex }
    ))
  }

  useEffect(() => {
    if (!showCourseCertificate) return undefined
    const controller = new AbortController()
    if (!hasCurrentCourseCertificate) setCourseCertificateLoading(true)
    setCourseCertificateError('')
    fetchStudentCourseCertificate(course._id, onLogout, controller.signal)
      .then((result) => setCourseCertificate(result))
      .catch((certificateError) => {
        if (certificateError.name !== 'AbortError') {
          setCourseCertificateError(certificateError instanceof Error
            ? certificateError.message
            : 'Certificate status could not be loaded.')
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setCourseCertificateLoading(false)
      })
    return () => controller.abort()
  }, [course._id, showCourseCertificate, onLogout, courseCertificateRefresh])

  useEffect(() => {
    if (!showCourseCertificate) return undefined
    const refresh = () => setCourseCertificateRefresh((current) => current + 1)
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') refresh()
    }, 30000)
    window.addEventListener('focus', refresh)
    return () => {
      window.clearInterval(intervalId)
      window.removeEventListener('focus', refresh)
    }
  }, [showCourseCertificate])

  useEffect(() => {
    const controller = new AbortController()
    async function refreshAssignmentStatuses() {
      if (!course?._id || assignmentStatusRefreshRef.current) return
      assignmentStatusRefreshRef.current = true
      try {
        const { assignmentSubmissions: submissions } = await fetchStudentCourseContent(
          course._id,
          onLogout,
          controller.signal,
        )
        if (controller.signal.aborted) return
        setProgressError((current) => current === 'API route not found.' || current?.toLowerCase().includes('failed to fetch') ? '' : current)
        setAssignmentSubmissions((current) => {
          const currentById = new Map(current.map((submission) => [String(submission._id), submission]))
          const refreshedIds = new Set(submissions.map((submission) => String(submission._id)))
          const refreshed = submissions.map((submission) => ({
            ...currentById.get(String(submission._id)),
            ...submission,
          }))
          return [...refreshed, ...current.filter((submission) => !refreshedIds.has(String(submission._id)))]
        })
      } catch (refreshError) {
        if (!controller.signal.aborted) {
          const message = refreshError instanceof Error ? refreshError.message : ''
          const isNetworkOrAbort = refreshError?.name === 'AbortError'
            || message.toLowerCase().includes('failed to fetch')
            || message.toLowerCase().includes('abort')
          if (!isNetworkOrAbort) {
            setProgressError(message || 'Assignment review status could not be loaded.')
          }
        }
      } finally {
        assignmentStatusRefreshRef.current = false
      }
    }

    const handleFocus = () => { void refreshAssignmentStatuses() }
    const intervalId = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refreshAssignmentStatuses()
    }, hasPendingAssignmentGrading ? 3000 : 30000)
    window.addEventListener('focus', handleFocus)
    return () => {
      window.clearInterval(intervalId)
      window.removeEventListener('focus', handleFocus)
      controller.abort()
    }
  }, [course?._id, enrollment?._id, hasPendingAssignmentGrading, onLogout])

  async function handleDownloadResource(e, resource, displayTitle) {
    e.preventDefault()
    setResourceAccessError('')
    setDownloadingResourceId(resource._key)
    try {
      const blob = await fetchCourseResource(resource, true)
      const blobUrl = window.URL.createObjectURL(blob)
      let filename = displayTitle || 'download'
      if (getFormatKey(resource.format, resource.url) === 'pdf') {
        filename = getResourceDownloadFilename(resource, displayTitle)
      } else {
        const extension = (resource.format || 'pdf').replace(/^\./, '')
        if (!filename.toLowerCase().endsWith(`.${extension.toLowerCase()}`)) {
          filename = `${filename}.${extension}`
        }
      }
      const anchor = document.createElement('a')
      anchor.href = blobUrl
      anchor.download = filename
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      window.URL.revokeObjectURL(blobUrl)
    } catch (err) {
      setResourceAccessError(err instanceof Error ? err.message : 'Unable to download this resource.')
    } finally {
      setDownloadingResourceId('')
    }
  }

  async function fetchCourseResource(resource, download) {
    const courseId = course?._id || enrollment?.courseId?._id || enrollment?.courseId
    return fetchStudentResourceFile(courseId, resource, download)
  }

  async function handleViewResource(event, resource) {
    event.preventDefault()
    setResourceAccessError('')
    const pdfWindow = window.open('about:blank', '_blank')
    if (!pdfWindow) {
      setResourceAccessError('Allow pop-ups to view this PDF.')
      return
    }
    pdfWindow.opener = null
    try {
      const blob = await fetchCourseResource(resource, false)
      if (blob.type && blob.type.toLowerCase() !== 'application/pdf') {
        throw new Error('The server did not return a PDF document.')
      }
      const blobUrl = window.URL.createObjectURL(new Blob([blob], { type: 'application/pdf' }))
      pdfWindow.addEventListener('load', () => {
        pdfWindow.addEventListener('pagehide', () => window.URL.revokeObjectURL(blobUrl), { once: true })
      }, { once: true })
      pdfWindow.location.replace(blobUrl)
    } catch (error) {
      pdfWindow.close()
      setResourceAccessError(error instanceof Error ? error.message : 'Unable to view this PDF.')
    }
  }

  useEffect(() => {
    const certificate = courseCertificate?.certificate
    if (detailsTab !== 'certificate' || !hasCurrentCourseCertificate || !certificate?.id) return undefined
    if (courseCertificatePdf.certificateId === certificate.id && courseCertificatePdf.url) return undefined

    const controller = new AbortController()
    setCourseCertificatePdfLoading(true)
    setCourseCertificatePdfError('')
    async function loadCertificatePdf() {
      try {
        const savedAuth = sessionStorage.getItem('lms.auth')
        const auth = savedAuth ? JSON.parse(savedAuth) : null
        if (typeof auth?.token !== 'string') {
          onLogout()
          throw new Error('Your session has ended. Please sign in again.')
        }
        const response = await fetchWithAuth(
          `${API_BASE_URL}/certificates/${encodeURIComponent(certificate.id)}/pdf`,
          { headers: { Authorization: `Bearer ${auth.token}` }, signal: controller.signal },
          API_BASE_URL,
          auth.token,
        )
        const result = response.ok ? null : await response.json().catch(() => ({}))
        if (isInvalidSessionResponse(response, result)) {
          onLogout()
          throw new Error('Your session has ended. Please sign in again.')
        }
        if (!response.ok) throw new Error(result?.message || 'The certificate preview could not be generated.')
        const pdfBlob = await response.blob()
        if (!pdfBlob.size || (pdfBlob.type && pdfBlob.type !== 'application/pdf')) {
          throw new Error('The server did not return a valid certificate PDF.')
        }
        const url = URL.createObjectURL(pdfBlob)
        if (controller.signal.aborted) {
          URL.revokeObjectURL(url)
          return
        }
        if (courseCertificatePdfUrlRef.current) URL.revokeObjectURL(courseCertificatePdfUrlRef.current)
        courseCertificatePdfUrlRef.current = url
        setCourseCertificatePdf({ certificateId: certificate.id, url })
      } catch (pdfError) {
        if (!controller.signal.aborted) {
          setCourseCertificatePdfError(pdfError instanceof Error
            ? pdfError.message
            : 'The certificate preview could not be generated.')
        }
      } finally {
        if (!controller.signal.aborted) setCourseCertificatePdfLoading(false)
      }
    }

    void loadCertificatePdf()
    return () => controller.abort()
  }, [
    courseCertificate?.certificate?.id,
    courseCertificatePdf.certificateId,
    courseCertificatePdf.url,
    courseCertificatePdfRetry,
    detailsTab,
    hasCurrentCourseCertificate,
    onLogout,
  ])

  useEffect(() => () => {
    if (courseCertificatePdfUrlRef.current) URL.revokeObjectURL(courseCertificatePdfUrlRef.current)
  }, [])

  function initializeAttentionCheckSession(video, entry = activeEntry) {
    const lesson = entry?.lesson
    const settings = lesson?.attentionCheck
    if (!lesson || settings?.enabled !== true) return
    const lessonId = String(lesson._id || entry.lessonKey)
    if (attentionSessionRef.current.lessonId === lessonId && attentionSessionRef.current.initialized) return

    try {
      const durationSeconds = Number(video.duration)
      const configuration = {
        durationSeconds,
        videoUrl: String(lesson.videoUrl || lesson.video || ''),
        questionsDuringVideo: Number(settings.questionsDuringVideo),
        minIntervalSeconds: Number(settings.minIntervalSeconds),
        maxIntervalSeconds: Number(settings.maxIntervalSeconds),
      }
      sessionStorage.removeItem(getAttentionCheckSessionStorageKey(lessonId))
      const schedule = createAttentionCheckSchedule(
        durationSeconds,
        configuration.questionsDuringVideo,
        configuration.minIntervalSeconds,
        configuration.maxIntervalSeconds,
      )
      const session = {
        ...createEmptyAttentionSession(lessonId),
        ...configuration,
        sessionId: createAttentionCheckSessionId(),
        schedule,
        initialized: true,
      }
      attentionSessionRef.current = session
      setAttentionCheckError('')
      setAttentionCheckConfigurationError('')
      setAttentionCheckRetry(null)
    } catch (scheduleError) {
      attentionSessionRef.current = { ...createEmptyAttentionSession(lessonId), initialized: true }
      setAttentionCheckConfigurationError(scheduleError instanceof Error ? scheduleError.message : 'Attention checks could not be scheduled for this video.')
    }
  }

  function getAttentionCheckSessionStorageKey(lessonId) {
    return `lms.video-attention:${course._id}:${enrollment?._id || 'enrollment'}:${lessonId}`
  }

  function createAttentionCheckSessionId() {
    const randomUUID = globalThis.crypto?.randomUUID
    return typeof randomUUID === 'function'
      ? randomUUID.call(globalThis.crypto)
      : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (character) => {
        const value = Math.floor(Math.random() * 16)
        return (character === 'x' ? value : (value & 0x3) | 0x8).toString(16)
      })
  }

  function endCurrentAttentionCheckSession() {
    const lessonId = String(activeEntry?.lesson?._id || activeEntry?.lessonKey || '')
    if (lessonId) sessionStorage.removeItem(getAttentionCheckSessionStorageKey(lessonId))
    attentionSessionRef.current = createEmptyAttentionSession()
    attentionResponseFinalizationRef.current = ''
    attentionTimeoutTriggeredRef.current = ''
    setAttentionCheckChallenge(null)
    setAttentionCheckAnswer([])
    setAttentionCheckSecondsRemaining(10)
    setAttentionCheckLoading(false)
    setAttentionCheckError('')
    setAttentionCheckConfigurationError('')
    setAttentionCheckPlaybackError('')
    setAttentionCheckRetry(null)
  }

  async function requestAttentionQuestion(triggerIndex, positionSeconds) {
    const session = attentionSessionRef.current
    const lessonId = String(activeEntry?.lesson?._id || '')
    if (!lessonId || !session.sessionId) return
    session.pending = true
    session.blocked = true
    session.pendingDetails = { triggerIndex, positionSeconds }
    setAttentionCheckLoading(true)
    setAttentionCheckError('')
    setAttentionCheckRetry(null)
    try {
      const savedAuth = sessionStorage.getItem('lms.auth')
      const auth = savedAuth ? JSON.parse(savedAuth) : null
      if (typeof auth?.token !== 'string') {
        onLogout()
        return
      }
      const response = await fetchWithAuth(`${API_BASE_URL}/courses/${encodeURIComponent(course._id)}/attention-checks/${encodeURIComponent(lessonId)}/start`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${auth.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: session.sessionId,
          triggerIndex,
          positionSeconds,
          language: selectedVideoLanguage,
        }),
      }, API_BASE_URL, auth.token)
      const result = await response.json()
      if (isInvalidSessionResponse(response, result)) {
        onLogout()
        return
      }
      if (response.ok && result.exhausted === true) {
        completeAttentionCheck(triggerIndex)
        return
      }
      if (result.recorded === true && ['answered', 'not_answered'].includes(result.status)) {
        completeAttentionCheck(triggerIndex)
        return
      }
      if (!response.ok || !result.responseId || !result.question) {
        throw new Error(result.message || attentionCheckCopy.questionError)
      }
      setAttentionCheckAnswer([])
      attentionResponseFinalizationRef.current = ''
      attentionTimeoutTriggeredRef.current = ''
      setAttentionCheckSecondsRemaining(10)
      setAttentionCheckChallenge({ ...result, triggerIndex })
    } catch (requestError) {
      session.pending = false
      setAttentionCheckError(requestError instanceof Error ? requestError.message : attentionCheckCopy.questionError)
      setAttentionCheckRetry({ triggerIndex, positionSeconds })
    } finally {
      setAttentionCheckLoading(false)
    }
  }

  function checkAttentionSchedule(video) {
    const session = attentionSessionRef.current
    if (!session.initialized || session.pending || !session.schedule.length) return
    session.lastVideoPositionSeconds = video.currentTime
    const triggerIndex = session.nextIndex
    if (triggerIndex >= session.schedule.length || video.currentTime < session.schedule[triggerIndex]) return
    video.pause()
    void requestAttentionQuestion(triggerIndex, video.currentTime)
  }

  function completeAttentionCheck(triggerIndex) {
    const video = videoPlayerRef.current
    const session = attentionSessionRef.current
    session.nextIndex = Math.max(session.nextIndex, triggerIndex + 1)
    session.pending = false
    session.blocked = false
    session.pendingDetails = null
    session.lastVideoPositionSeconds = Number(video?.currentTime) || 0
    attentionResponseFinalizationRef.current = ''
    attentionTimeoutTriggeredRef.current = ''
    setAttentionCheckChallenge(null)
    setAttentionCheckAnswer([])
    setAttentionCheckPlaybackError('')
    const playback = video?.play()
    if (playback && typeof playback.catch === 'function') {
      playback.catch(() => setAttentionCheckPlaybackError(
        activeVideoLanguage === 'fr'
          ? 'La lecture n’a pas pu reprendre. Appuyez sur Lecture dans les commandes vidéo.'
          : 'Playback could not resume. Press play on the video controls.',
      ))
    }
  }

  async function finalizeAttentionCheck(selectedOptionIndices, notAnswered = false) {
    if (!attentionCheckChallenge) return
    const responseId = attentionCheckChallenge.responseId
    if (!responseId || attentionResponseFinalizationRef.current === responseId) return
    attentionResponseFinalizationRef.current = responseId
    setAttentionCheckLoading(true)
    setAttentionCheckError('')
    try {
      const savedAuth = sessionStorage.getItem('lms.auth')
      const auth = savedAuth ? JSON.parse(savedAuth) : null
      if (typeof auth?.token !== 'string') {
        onLogout()
        return
      }
      const lessonId = String(activeEntry?.lesson?._id || '')
      const response = await fetchWithAuth(`${API_BASE_URL}/courses/${encodeURIComponent(course._id)}/attention-checks/${encodeURIComponent(lessonId)}/submit`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${auth.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(notAnswered
          ? { responseId, notAnswered: true, language: selectedVideoLanguage }
          : { responseId, selectedOptionIndices, language: selectedVideoLanguage }),
      }, API_BASE_URL, auth.token)
      const result = await response.json()
      if (isInvalidSessionResponse(response, result)) {
        onLogout()
        return
      }
      if (!response.ok || result.recorded !== true) {
        if (notAnswered && response.status === 409 && result.code === 'window_active') {
          attentionResponseFinalizationRef.current = ''
          window.setTimeout(() => {
            if (
              attentionCheckChallenge?.responseId === responseId
              && attentionResponseFinalizationRef.current !== responseId
            ) {
              void finalizeAttentionCheck([], true)
            }
          }, 100)
          return
        }
        if (!notAnswered && response.status === 409 && result.code === 'window_ended') {
          attentionResponseFinalizationRef.current = ''
          setAttentionCheckSecondsRemaining(0)
          setAttentionCheckAnswer([])
          setAttentionCheckError('')
          window.setTimeout(() => {
            if (
              attentionCheckChallenge?.responseId === responseId
              && attentionResponseFinalizationRef.current !== responseId
            ) {
              void finalizeAttentionCheck([], true)
            }
          }, 0)
          return
        }
        throw new Error(result.message || attentionCheckCopy.responseError)
      }
      completeAttentionCheck(attentionCheckChallenge.triggerIndex)
    } catch (submitError) {
      attentionResponseFinalizationRef.current = ''
      setAttentionCheckError(submitError instanceof Error ? submitError.message : attentionCheckCopy.responseError)
      if (notAnswered || attentionCheckSecondsRemaining <= 0) {
        window.setTimeout(() => {
          if (
            attentionCheckChallenge?.responseId === responseId
            && attentionResponseFinalizationRef.current !== responseId
          ) {
            void finalizeAttentionCheck([], true)
          }
        }, 1000)
      }
    } finally {
      setAttentionCheckLoading(false)
    }
  }

  async function submitAttentionAnswer(event) {
    event.preventDefault()
    if (!attentionCheckChallenge || !attentionCheckAnswer.length || attentionCheckSecondsRemaining <= 0) return
    await finalizeAttentionCheck(attentionCheckAnswer)
  }

  useEffect(() => {
    const updateFullscreenState = () => {
      setIsVideoPlayerFullscreen(document.fullscreenElement === videoPlayerContainerRef.current)
    }
    document.addEventListener('fullscreenchange', updateFullscreenState)
    return () => document.removeEventListener('fullscreenchange', updateFullscreenState)
  }, [])

  useEffect(() => () => {
    if (videoControlsHideTimeoutRef.current !== null) {
      window.clearTimeout(videoControlsHideTimeoutRef.current)
    }
  }, [])

  function revealVideoControls() {
    setAreVideoControlsVisible(true)
    if (videoControlsHideTimeoutRef.current !== null) {
      window.clearTimeout(videoControlsHideTimeoutRef.current)
    }
    videoControlsHideTimeoutRef.current = window.setTimeout(() => {
      videoControlsHideTimeoutRef.current = null
      setAreVideoControlsVisible(false)
    }, 2000)
  }

  function hideVideoControls() {
    if (videoControlsHideTimeoutRef.current !== null) {
      window.clearTimeout(videoControlsHideTimeoutRef.current)
      videoControlsHideTimeoutRef.current = null
    }
    setAreVideoControlsVisible(false)
  }

  async function toggleVideoPlayerFullscreen() {
    const player = videoPlayerContainerRef.current
    if (!player) return
    setVideoPlayerFullscreenError('')
    try {
      if (document.fullscreenElement === player) {
        await document.exitFullscreen()
      } else if (typeof player.requestFullscreen === 'function') {
        await player.requestFullscreen()
      } else {
        setVideoPlayerFullscreenError('Fullscreen mode is not supported by this browser.')
      }
    } catch {
      setVideoPlayerFullscreenError('Fullscreen mode could not be changed. Please try again.')
    }
  }

  function handleVideoVolumeChange(event) {
    setIsVideoMuted(event.currentTarget.muted)
  }

  function toggleVideoMute() {
    const video = videoPlayerRef.current
    if (!video) return
    const nextMuted = !isVideoMuted
    setIsVideoMuted(nextMuted)
    video.muted = nextMuted
  }

  function toggleVideoPlaybackFromSurface(event) {
    const video = event.currentTarget
    if (
      attentionCheckChallenge ||
      attentionCheckLoading ||
      attentionSessionRef.current.blocked
    ) return

    const bounds = video.getBoundingClientRect()
    if (event.clientY >= bounds.bottom - Math.min(72, bounds.height * 0.2)) return

    const pausedBeforeClick = video.paused
    const timeBeforeClick = video.currentTime
    const mutedBeforeClick = video.muted
    const volumeBeforeClick = video.volume
    const fullscreenBeforeClick = document.fullscreenElement
    window.setTimeout(() => {
      if (
        !video.isConnected ||
        video.paused !== pausedBeforeClick ||
        Math.abs(video.currentTime - timeBeforeClick) > 0.1 ||
        video.muted !== mutedBeforeClick ||
        video.volume !== volumeBeforeClick ||
        document.fullscreenElement !== fullscreenBeforeClick
      ) return

      if (video.paused) {
        const playback = video.play()
        if (playback && typeof playback.catch === 'function') {
          playback.catch(() => setAttentionCheckPlaybackError('Video playback could not start. Press Play to try again.'))
        }
      } else {
        video.pause()
      }
    }, 0)
  }

  useEffect(() => {
    if (!attentionCheckChallenge) {
      setAttentionCheckSecondsRemaining(10)
      return undefined
    }
    const presentedAtMs = Date.parse(attentionCheckChallenge.presentedAt)
    const serverTimeMs = Date.parse(attentionCheckChallenge.serverTime)
    const elapsedBeforeDisplayMs = Number.isFinite(presentedAtMs) && Number.isFinite(serverTimeMs)
      ? Math.max(0, serverTimeMs - presentedAtMs)
      : 0
    const deadlineMs = Date.now() + Math.max(0, 10_000 - elapsedBeforeDisplayMs)
    const updateCountdown = () => {
      setAttentionCheckSecondsRemaining(Math.max(0, Math.ceil((deadlineMs - Date.now()) / 1000)))
    }
    updateCountdown()
    const intervalId = window.setInterval(updateCountdown, 100)
    return () => window.clearInterval(intervalId)
  }, [attentionCheckChallenge])

  useEffect(() => {
    if (!attentionCheckChallenge || attentionCheckSecondsRemaining > 0) return
    const responseId = attentionCheckChallenge.responseId
    if (!responseId || attentionTimeoutTriggeredRef.current === responseId) return
    attentionTimeoutTriggeredRef.current = responseId
    void finalizeAttentionCheck([], true)
  }, [attentionCheckChallenge, attentionCheckSecondsRemaining])

  function handleAttentionVideoSeeking(video) {
    const session = attentionSessionRef.current
    const lessonId = String(activeEntry?.lesson?._id || activeEntry?.lessonKey || '')
    if (!lessonId || session.lessonId !== lessonId) return
    attentionSessionRef.current.lastVideoPositionSeconds = video.currentTime
  }

  useEffect(() => {
    const lessonId = String(activeEntry?.lesson?._id || activeEntry?.lessonKey || '')
    if (attentionSessionRef.current.lessonId === lessonId) return
    attentionSessionRef.current = createEmptyAttentionSession()
    setAttentionCheckChallenge(null)
    setAttentionCheckAnswer([])
    setAttentionCheckLoading(false)
    setAttentionCheckError('')
    setAttentionCheckConfigurationError('')
    setAttentionCheckPlaybackError('')
    setAttentionCheckRetry(null)
    setVideoPlayerFullscreenError('')
    setAutoplayBlockedLessonId('')
  }, [activeLessonId])

  useEffect(() => {
    const matchedLesson = lessons.find(({ lesson }) => String(lesson._id) === requestedLessonId)
    const matchedActivity = activityItems.find((item) => (
      item.type === 'video-lesson'
      && String(item._id || item._learningKey) === requestedLessonId
    ))
    if (matchedLesson && matchedActivity && isCourseItemAccessible(matchedActivity)) {
      const lessonId = String(matchedLesson.lesson._id)
      setActiveLessonId((current) => current === lessonId ? current : lessonId)
      setExpandedModules((current) => (
        current.has(matchedLesson.moduleKey)
          ? current
          : new Set(current).add(matchedLesson.moduleKey)
      ))
    } else if (lessons.length && !lessons.some(({ lesson, lessonKey }) => String(lesson._id || lessonKey) === activeLessonId)) {
      setActiveLessonId(lessons[0].lessonKey)
    }
  }, [requestedLessonId, course._id])

  useEffect(() => {
    if (!requestedActivityId || !['quiz', 'assignment'].includes(requestedActivityType)) return
    const item = allContentItems.find((entry) => (
      entry.type === requestedActivityType
      && String(entry.type === 'quiz' ? entry.quiz?._id || entry._learningKey : entry._learningKey) === requestedActivityId
    ))
    if (!item || !isCourseItemAccessible(item)) return
    videoPlayerRef.current?.pause()
    setActiveContentItemId(item._learningKey)
    setDetailsTab('overview')
    if (item._moduleKey) {
      setExpandedModules((current) => new Set(current).add(item._moduleKey))
    }
  }, [requestedActivityId, requestedActivityType, course._id])

  useEffect(() => {
    if (!activeEntry || activeContentItemId) return
    const item = activityItems.find((activity) => (
      activity.type === 'video-lesson'
      && String(activity._id || activity._learningKey) === String(activeEntry.lesson._id || activeEntry.lessonKey)
    ))
    if (item && isCourseItemAccessible(item)) void setLessonStarted(activeEntry)
  }, [activeLessonId, activeContentItemId, enrollment._id])

  function selectLesson(entry) {
    if (attentionCheckChallenge || attentionCheckLoading || attentionSessionRef.current.blocked) return
    const id = String(entry.lesson._id || entry.lessonKey)
    const activityItem = activityItems.find((item) => (
      item.type === 'video-lesson' && String(item._id || item._learningKey) === id
    ))
    if (!activityItem || !isCourseItemAccessible(activityItem)) return
    if (entry.lesson._progressionLocked) {
      window.dispatchEvent(new Event(STUDENT_LEARNING_PROGRESS_UPDATED_EVENT))
    }
    if (videoPlayerRef.current && activeEntry) {
      recordLearningActivity(activeEntry, videoPlayerRef.current, true)
      saveLessonPlaybackPosition(activeEntry, videoPlayerRef.current.currentTime, true)
      videoPlayerRef.current.pause()
    }
    endCurrentAttentionCheckSession()
    setActiveContentItemId('')
    setDetailsTab('overview')
    setVideoOpenSequence((current) => current + 1)
    setActiveLessonId(id)
    setExpandedModules((current) => new Set(current).add(entry.moduleKey))
    const params = new URLSearchParams(location.search)
    params.set('lesson', id)
    params.delete('activity')
    params.delete('activityType')
    navigate(`${location.pathname}?${params.toString()}`, { replace: true })
  }

  function selectContentItem(item) {
    if (attentionCheckChallenge || attentionCheckLoading || attentionSessionRef.current.blocked) return
    if (!isCourseItemAccessible(item)) return
    if (item.type === 'video-lesson') {
      const lesson = lessons.find((entry) => String(entry.lesson._id || entry.lessonKey) === item._learningKey)
      if (lesson) selectLesson(lesson)
      return
    }
    if (item._progressionLocked) {
      window.dispatchEvent(new Event(STUDENT_LEARNING_PROGRESS_UPDATED_EVENT))
    }
    endCurrentAttentionCheckSession()
    videoPlayerRef.current?.pause()
    setActiveContentItemId(item._learningKey)
    setDetailsTab('overview')
    if (item._moduleKey) {
      setExpandedModules((current) => new Set(current).add(item._moduleKey))
    }
  }

  function addAssignmentSubmission(submission) {
    setAssignmentSubmissions((current) => [
      submission,
      ...current.filter((entry) => String(entry._id) !== String(submission._id)),
    ])
    setCourseCertificateRefresh((current) => current + 1)
  }

  function addQuizAttempt(attempt, courseProgress) {
    setQuizAttempts((current) => [attempt, ...current.filter((entry) => String(entry._id) !== String(attempt._id))])
    if (courseProgress) {
      onEnrollmentUpdated({
        courseProgress,
        ...(courseProgress.status ? { status: courseProgress.status } : {}),
      })
    }
    if (attempt.status === 'submitted') {
      setCourseCertificateRefresh((current) => current + 1)
    }
  }

  function getAssignmentReviewStatus(assignment) {
    const submission = getLatestAssignmentSubmission(assignment?._id)
    if (!submission) return 'not-submitted'
    if (submission.reviewStatus === 'approved') return 'approved'
    if (submission.reviewStatus === 'rejected') return 'rejected'
    if (submission.reviewStatus === 'pending') return 'pending'
    const academicResult = getAssignmentAcademicResult(submission, assignment)
    if (academicResult) return academicResult.status.toLowerCase()
    if (submission.gradingStatus) {
      return 'pending'
    }
    return 'submitted'
  }

  function getAssignmentHasPassed(assignment) {
    const submission = getLatestAssignmentSubmission(assignment?._id)
    return submission?.reviewStatus === 'approved'
      && getAssignmentAcademicResult(submission, assignment)?.status === 'Passed'
  }

  function getAssignmentSidebarLabel(status) {
    if (status === 'approved') return 'Approved'
    if (status === 'rejected') return 'Rejected'
    if (status === 'passed') return 'PASS'
    if (status === 'failed') return 'FAIL'
    if (status === 'pending') return 'Waiting for Admin review'
    if (status === 'submitted') return 'Submitted'
    return 'Assignment'
  }

  function saveLessonPlaybackPosition(entry, positionSeconds, force = false, isPlayingOverride) {
    const lessonId = String(entry?.lesson?._id || '')
    if (!isValidLessonId(lessonId) || !Number.isFinite(positionSeconds) || positionSeconds < 0) return

    const position = Math.min(43200, Math.floor(positionSeconds))
    const isPlaying = typeof isPlayingOverride === 'boolean'
      ? isPlayingOverride
      : videoPlayerRef.current?.paused === false
    let saveState = playbackPositionSaveRef.current.get(lessonId)
    if (!saveState) {
      const savedPosition = Number(lessonPlaybackPositionsRef.current[lessonId])
      saveState = {
        lastSavedPosition: Number.isFinite(savedPosition) ? Math.floor(savedPosition) : 0,
        inFlight: false,
        queuedPosition: null,
      }
      playbackPositionSaveRef.current.set(lessonId, saveState)
    }
    if (saveState.inFlight) {
      if (force) saveState.queuedPosition = { position, isPlaying }
      return
    }
    if (!force && (
      position === saveState.lastSavedPosition
      || Math.abs(position - saveState.lastSavedPosition) < 10
    )) return

    saveState.inFlight = true
    void (async () => {
      try {
        const savedAuth = sessionStorage.getItem('lms.auth')
        const auth = savedAuth ? JSON.parse(savedAuth) : null
        if (typeof auth?.token !== 'string') {
          onLogout()
          return
        }
        const response = await fetchWithAuth(`${API_BASE_URL}/enrollments/${encodeURIComponent(enrollment._id)}/progress`, {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${auth.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ lessonId, positionSeconds: position, isPlaying }),
        }, API_BASE_URL, auth.token)
        const result = await response.json()
        if (isInvalidSessionResponse(response, result)) {
          onLogout()
          return
        }
        if (Number.isFinite(result.maxPositionSeconds)) {
          lessonWatchedPositionsRef.current[lessonId] = result.maxPositionSeconds
        }
        if (!response.ok) throw new Error(result.message || 'Video playback position could not be saved.')
        saveState.lastSavedPosition = position
        lessonPlaybackPositionsRef.current = {
          ...lessonPlaybackPositionsRef.current,
          [lessonId]: position,
        }
        if (Number.isFinite(result.lessonWatchedPositions?.[lessonId])) {
          lessonWatchedPositionsRef.current[lessonId] = result.lessonWatchedPositions[lessonId]
        }
        onEnrollmentUpdated({
          lessonPlaybackPositions: { ...lessonPlaybackPositionsRef.current },
          lessonWatchedPositions: { ...lessonWatchedPositionsRef.current },
        })
      } catch (saveError) {
        setProgressError(saveError instanceof Error ? saveError.message : 'Video playback position could not be saved.')
      } finally {
        saveState.inFlight = false
        const queuedPosition = saveState.queuedPosition
        saveState.queuedPosition = null
        if (queuedPosition && queuedPosition.position !== saveState.lastSavedPosition) {
          saveLessonPlaybackPosition(entry, queuedPosition.position, true, queuedPosition.isPlaying)
        }
      }
    })()
  }

  function getWatchedPosition(lessonId) {
    return Math.max(
      Number(lessonWatchedPositionsRef.current[lessonId]) || 0,
      Number(lessonPlaybackPositionsRef.current[lessonId]) || 0,
    )
  }

  function updateWatchedPosition(entry, video) {
    if (video.paused || video.seeking) return
    const lessonId = String(entry?.lesson?._id || '')
    const position = Number(video.currentTime)
    if (!lessonId || !Number.isFinite(position) || position <= getWatchedPosition(lessonId)) return
    lessonWatchedPositionsRef.current[lessonId] = position
  }

  function resetLearningActivitySample(entry, video) {
    learningActivitySampleRef.current = {
      lessonId: String(entry?.lesson?._id || ''),
      positionSeconds: Number(video?.currentTime) || 0,
      sampledAt: performance.now(),
    }
  }

  function flushLearningActivity(entry) {
    const lessonId = String(entry?.lesson?._id || '')
    if (!isValidLessonId(lessonId)) return
    const activityState = learningActivityPendingRef.current.get(lessonId)
    if (!activityState || activityState.inFlight) return
    const seconds = Math.min(60, Math.floor(activityState.seconds))
    if (seconds < 1) return

    activityState.seconds -= seconds
    activityState.inFlight = true
    let saved = false
    void (async () => {
      try {
        const savedAuth = sessionStorage.getItem('lms.auth')
        const auth = savedAuth ? JSON.parse(savedAuth) : null
        if (typeof auth?.token !== 'string') {
          onLogout()
          return
        }
        const response = await fetchWithAuth(
          `${API_BASE_URL}/enrollments/${encodeURIComponent(enrollment._id)}/learning-activity`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${auth.token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              lessonId,
              seconds,
              activityDate: getLocalLearningDateKey(new Date()),
            }),
          },
          API_BASE_URL,
          auth.token,
        )
        const result = await response.json()
        if (isInvalidSessionResponse(response, result)) {
          onLogout()
          return
        }
        if (!response.ok) throw new Error(result.message || 'Video learning time could not be saved.')
        saved = true
      } catch (activityError) {
        activityState.seconds += seconds
        setProgressError(activityError instanceof Error
          ? activityError.message
          : 'Video learning time could not be saved.')
      } finally {
        activityState.inFlight = false
        if (saved && activityState.seconds >= 15) flushLearningActivity(entry)
      }
    })()
  }

  function recordLearningActivity(entry, video, flush = false) {
    const lessonId = String(entry?.lesson?._id || '')
    if (!isValidLessonId(lessonId) || !video) return
    const now = performance.now()
    const positionSeconds = Number(video.currentTime) || 0
    const previousSample = learningActivitySampleRef.current
    const elapsedSeconds = (now - previousSample.sampledAt) / 1000
    const positionDelta = positionSeconds - previousSample.positionSeconds

    if (
      previousSample.lessonId === lessonId
      && !video.paused
      && !video.seeking
      && elapsedSeconds > 0
      && elapsedSeconds <= 4
      && positionDelta > 0
      && positionDelta <= elapsedSeconds * Math.max(1, Number(video.playbackRate) || 1) + 1
    ) {
      const activityState = learningActivityPendingRef.current.get(lessonId) || { seconds: 0, inFlight: false }
      activityState.seconds += Math.min(2, elapsedSeconds)
      learningActivityPendingRef.current.set(lessonId, activityState)
    }

    learningActivitySampleRef.current = { lessonId, positionSeconds, sampledAt: now }
    const activityState = learningActivityPendingRef.current.get(lessonId)
    if (activityState && (flush || activityState.seconds >= 15)) flushLearningActivity(entry)
  }

  function handleVideoMetadata(video, entry) {
    initializeAttentionCheckSession(video, entry)
    const lessonId = String(entry?.lesson?._id || '')
    const pendingSwitch = pendingVideoLanguageSwitchRef.current
    const restoringLanguage = pendingSwitch?.lessonKey === activeVideoKey
      && pendingSwitch.language === activeVideoLanguage
    video.currentTime = restoringLanguage
      ? Math.min(pendingSwitch.positionSeconds, Math.max(0, video.duration || pendingSwitch.positionSeconds))
      : 0
    if (restoringLanguage) pendingVideoLanguageSwitchRef.current = null
    updateTranscriptPlaybackTime(video)
    setAutoplayBlockedLessonId('')
    if (restoringLanguage && !pendingSwitch.wasPlaying) return
    const playback = video.play()
    if (playback && typeof playback.catch === 'function') {
      playback.catch((playError) => {
        if (playError?.name !== 'AbortError' && activeLessonId === lessonId) {
          setAutoplayBlockedLessonId(lessonId)
        }
      })
    }
  }

  async function setLessonStarted(entry) {
    const lessonId = String(entry.lesson._id || '')
    if (!isValidLessonId(lessonId) || startedLessonIds.current.has(lessonId)) return
    startedLessonIds.current.add(lessonId)
    setProgressError('')
    try {
      const savedAuth = sessionStorage.getItem('lms.auth')
      const auth = savedAuth ? JSON.parse(savedAuth) : null
      if (typeof auth?.token !== 'string') {
        startedLessonIds.current.delete(lessonId)
        onLogout()
        return
      }
      const response = await fetchWithAuth(`${API_BASE_URL}/enrollments/${encodeURIComponent(enrollment._id)}/progress`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${auth.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ lessonId, started: true }),
      }, API_BASE_URL, auth.token)
      const result = await response.json()
      if (isInvalidSessionResponse(response, result)) {
        startedLessonIds.current.delete(lessonId)
        onLogout()
        return
      }
      if (!response.ok) throw new Error(result.message || 'Lesson progress could not be saved.')
      onLearningDataChanged()
    } catch (saveError) {
      startedLessonIds.current.delete(lessonId)
      setProgressError(saveError instanceof Error ? saveError.message : 'Lesson progress could not be saved.')
    }
  }

  async function setLessonCompleted(entry, completed, video = videoPlayerRef.current) {
    const lessonId = String(entry.lesson._id || '')
    const positionSeconds = Number(video?.currentTime)
    const playerDuration = getVideoCompletionDuration(video)
    const videoDuration = playerDuration > 0 ? playerDuration : positionSeconds
    if (!isValidLessonId(lessonId)) {
      setProgressError('This lesson cannot be tracked because it has no saved lesson ID.')
      return
    }
    if (completed && (
      videoDuration <= 0
      || !Number.isFinite(positionSeconds)
    )) {
      setProgressError('Watch the entire video before completing this lesson.')
      return
    }
    if (completed) {
      setOptimisticallyCompletedLessonIds((current) => new Set(current).add(lessonId))
    }
    setSavingLessonId(lessonId)
    setProgressError('')
    try {
      const savedAuth = sessionStorage.getItem('lms.auth')
      const auth = savedAuth ? JSON.parse(savedAuth) : null
      if (typeof auth?.token !== 'string') {
        onLogout()
        return
      }
      const response = await fetchWithAuth(`${API_BASE_URL}/enrollments/${encodeURIComponent(enrollment._id)}/progress`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${auth.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          lessonId,
          completed,
          ...(completed ? {
            positionSeconds,
            videoDurationSeconds: videoDuration,
            isPlaying: false,
          } : {}),
        }),
      }, API_BASE_URL, auth.token)
      const result = await response.json()
      if (isInvalidSessionResponse(response, result)) {
        onLogout()
        return
      }
      if (!response.ok) throw new Error(result.message || 'Lesson progress could not be saved.')
      const savedCompletedLessonIds = (result.completedLessonIds || []).map(String)
      if (completed && !savedCompletedLessonIds.includes(lessonId)) {
        throw new Error('The server did not confirm this lesson completion.')
      }
      if (result.lessonPlaybackPositions) {
        lessonPlaybackPositionsRef.current = result.lessonPlaybackPositions
      }
      if (result.lessonWatchedPositions) {
        lessonWatchedPositionsRef.current = result.lessonWatchedPositions
      }
      onEnrollmentUpdated({
        ...enrollment,
        status: result.status || enrollment.status,
        courseProgress: result.courseProgress || enrollment.courseProgress,
        completedLessonIds: savedCompletedLessonIds,
        lessonPlaybackPositions: { ...lessonPlaybackPositionsRef.current },
        lessonWatchedPositions: { ...lessonWatchedPositionsRef.current },
      })
      if (completed) {
        setOptimisticallyCompletedLessonIds((current) => {
          const next = new Set(current)
          next.delete(lessonId)
          return next
        })
      }
      startedLessonIds.current.add(lessonId)
      if (completed) setCourseCertificateRefresh((current) => current + 1)
      onLearningDataChanged()
    } catch (saveError) {
      const message = saveError instanceof Error ? saveError.message : 'Lesson progress could not be saved.'
      if (completed) {
        setOptimisticallyCompletedLessonIds((current) => {
          const next = new Set(current)
          next.delete(lessonId)
          return next
        })
      }
      setProgressError(completed
        ? `Video finished, but completion could not be synced: ${message}`
        : message)
    } finally {
      setSavingLessonId('')
    }
  }

  function downloadCourseCertificate() {
    const certificate = courseCertificate?.certificate
    const pdfUrl = courseCertificatePdf.certificateId === certificate?.id ? courseCertificatePdf.url : ''
    if (!certificate?.id || !pdfUrl) return
    const link = document.createElement('a')
    link.href = pdfUrl
    link.download = `aiHustle-certificate-${certificate.certificateId}.pdf`
    document.body.append(link)
    link.click()
    link.remove()
  }

  function renderCourseCertificate() {
    return (
      <section className="student-certificate-card student-course-learning__certificate" aria-labelledby="student-course-certificate-title">
        <div className="student-certificate-card__heading">
          <div>
            <span className={`student-certificate-card__status${courseCertificate?.certificate ? ' is-earned' : ' is-locked'}`}>
              {courseCertificate?.certificate ? 'Certificate unlocked' : 'Certificate locked'}
            </span>
            <h3 id="student-course-certificate-title">Course Certificate</h3>
          </div>
          <span className="student-certificate-card__icon" aria-hidden="true">
            <Icon name={courseCertificate?.certificate ? 'award' : 'lock'} size={21} />
          </span>
        </div>
        {courseCertificateError && <p className="student-certificates__error" role="alert">{courseCertificateError}</p>}
        {hasCurrentCourseCertificate && courseCertificate?.certificate ? (
          <div className="student-certificate-card__earned">
            {courseCertificatePdfError && <p className="student-certificates__error" role="alert">{courseCertificatePdfError}</p>}
            {courseCertificatePdfLoading && (
              <p className="student-certificate-card__pending" role="status">Generating your personalized certificate…</p>
            )}
            {courseCertificatePdf.certificateId === courseCertificate.certificate.id && courseCertificatePdf.url && (
              <>
                <iframe
                  className="student-course-learning__certificate-preview"
                  title={`Certificate for ${courseCertificate.certificate.courseName}`}
                  src={courseCertificatePdf.url}
                />
                <div className="student-certificate-card__actions">
                  <button type="button" className="student-button" onClick={downloadCourseCertificate}>
                    Download Certificate PDF
                  </button>
                </div>
              </>
            )}
            {courseCertificatePdfError && (
              <button type="button" className="student-button student-button--quiet" onClick={() => setCourseCertificatePdfRetry((current) => current + 1)}>
                Retry certificate generation
              </button>
            )}
          </div>
        ) : courseCertificateLoading && !hasCurrentCourseCertificate ? (
          <p className="student-certificate-card__pending" role="status">Checking your course requirements…</p>
        ) : courseCertificate?.pendingRequirements?.length ? (
          <div className="student-certificate-card__pending">
            <strong>Complete these requirements to unlock your certificate</strong>
            <ul>
              {courseCertificate.pendingRequirements.map((requirement, index) => (
                <li key={`${requirement.type}-${requirement.title}-${index}`}>
                  <span aria-hidden="true">○</span>
                  <span>{requirement.title}</span>
                  <small>{requirement.type === 'assignment'
                    ? requirement.status === 'awaiting-review' ? 'Awaiting Admin review' : requirement.status === 'resubmit' ? 'Resubmit required' : 'Not submitted'
                    : requirement.type === 'quiz' ? 'Pass required'
                      : requirement.type === 'profile' ? 'Update profile'
                        : requirement.type === 'course' ? 'Admin setup required' : 'Not completed'}</small>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="student-certificate-card__pending" role="status">
            {courseCertificateError ? 'Certificate requirements could not be checked.' : 'Course requirements are being checked.'}
          </p>
        )}
        {courseCertificateError && (
          <button type="button" className="student-button student-button--quiet" onClick={() => setCourseCertificateRefresh((current) => current + 1)}>
            Retry
          </button>
        )}
      </section>
    )
  }

  function moveLesson(offset) {
    const nextEntry = lessons[activeIndex + offset]
    if (nextEntry) selectLesson(nextEntry)
  }

  function moveContent(offset) {
    const nextItem = allContentItems[activeContentIndex + offset]
    if (nextItem && isCourseItemAccessible(nextItem)) selectContentItem(nextItem)
  }

  function renderCourseResources() {
    return (
      <div className="student-course-resources">
        <header className="student-course-resources__header">
          <div className="student-course-resources__heading-group">
            <span className="student-course-resources__eyebrow">
              <Icon name="folderOpen" size={14} />
              <span>Course Materials</span>
            </span>
            <h2>Learning Resources</h2>
            <p>Access study materials and resources shared for this course.</p>
          </div>
          {courseResources.length > 0 && (
            <div className="student-course-resources__stats">
              <span className="student-course-resources__count-badge">
                <strong>{courseResources.length}</strong> {courseResources.length === 1 ? 'resource available' : 'resources available'}
              </span>
            </div>
          )}
        </header>

        {resourceAccessError && (
          <div className="student-course-resources__error-banner" role="alert">
            <Icon name="circleX" size={16} />
            <span>{resourceAccessError}</span>
            <button
              type="button"
              className="student-course-resources__error-dismiss"
              onClick={() => setResourceAccessError('')}
              aria-label="Dismiss error"
            >
              <Icon name="x" size={14} />
            </button>
          </div>
        )}

        {courseResources.length > 0 ? (
          <div className="student-course-resources__grid">
            {courseResources.map((resource, index) => {
              const isInlineNote = Boolean(resource.isInlineNote)
              const formatKey = isInlineNote ? 'txt' : getFormatKey(resource.format, resource.url)
              const formatLabel = getFormatLabel(formatKey)
              const originalFileName = getResourceOriginalFileName(resource)
              const displayTitle = resource.title && resource.title.trim() ? resource.title.trim() : (originalFileName || 'Learning Resource')
              const isDifferentFilename = originalFileName && originalFileName !== displayTitle && !displayTitle.includes(originalFileName)
              const fileSize = formatFileSize(resource.bytes)
              const uploadDate = formatResourceDate(resource.date || resource.createdAt || resource.updatedAt || course?.updatedAt)
              const description = resource.content || resource.description || resource.caption || ''
              const sourceTitle = resource.sourceTitle
              const sourceType = resource.sourceType

              const courseId = course?._id || enrollment?.courseId?._id || enrollment?.courseId
              const downloadFilename = isInlineNote
                ? ''
                : formatKey === 'pdf'
                  ? getResourceDownloadFilename(resource, displayTitle)
                  : displayTitle
              const viewUrl = isInlineNote ? '' : getStudentResourceFileUrl(courseId, resource, false)
              const downloadUrl = isInlineNote ? '' : getStudentResourceFileUrl(courseId, resource, true)
              const isDownloading = downloadingResourceId === resource._key

              return (
                <article
                  className="student-resource-card"
                  key={resource._key || resource._id || `${resource.url}-${index}`}
                >
                  <div className="student-resource-card__header">
                    <div className={`student-resource-card__icon-box is-${formatKey}`}>
                      <FileFormatIcon format={formatKey} />
                      <span className="student-resource-card__format-tag">
                        {formatKey.toUpperCase()}
                      </span>
                    </div>

                    <div className="student-resource-card__info">
                      <h3 className="student-resource-card__title" title={displayTitle}>
                        {displayTitle}
                      </h3>
                      {sourceTitle && (
                        <span className="student-resource-card__source" title={`${sourceType}: ${sourceTitle}`}>
                          {sourceType ? `${sourceType}: ` : ''}{sourceTitle}
                        </span>
                      )}
                      {isDifferentFilename && (
                        <span className="student-resource-card__source" title={originalFileName}>
                          {originalFileName}
                        </span>
                      )}
                    </div>
                  </div>

                  {description && (
                    <p className="student-resource-card__description">
                      {description}
                    </p>
                  )}

                  <div className="student-resource-card__meta">
                    <span className="student-resource-card__meta-item">
                      <Icon name="file" size={13} />
                      <span>{formatLabel}</span>
                    </span>
                    {fileSize && (
                      <>
                        <span className="student-resource-card__meta-dot">•</span>
                        <span className="student-resource-card__meta-item">
                          <span>{fileSize}</span>
                        </span>
                      </>
                    )}
                    {uploadDate && (
                      <>
                        <span className="student-resource-card__meta-dot">•</span>
                        <span className="student-resource-card__meta-item">
                          <Icon name="clock" size={13} />
                          <span>{uploadDate}</span>
                        </span>
                      </>
                    )}
                  </div>

                  {!isInlineNote && <div className="student-resource-card__actions">
                    <a
                      href={viewUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="student-resource-btn student-resource-btn--view"
                      title={`View ${displayTitle}`}
                      onClick={formatKey === 'pdf' ? (event) => handleViewResource(event, resource) : undefined}
                    >
                      <Icon name="eye" size={15} />
                      <span>View</span>
                    </a>
                    <a
                      href={downloadUrl}
                      download={downloadFilename}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={`student-resource-btn student-resource-btn--download${isDownloading ? ' is-loading' : ''}`}
                      title={`Download ${displayTitle}`}
                      onClick={(e) => handleDownloadResource(e, resource, displayTitle)}
                    >
                      <Icon name={isDownloading ? 'loader' : 'download'} size={15} className={isDownloading ? 'is-spinning' : ''} />
                      <span>{isDownloading ? 'Downloading…' : 'Download'}</span>
                    </a>
                  </div>}
                </article>
              )
            })}
          </div>
        ) : (
          <div className="student-course-resources__empty">
            <div className="student-course-resources__empty-icon">
              <Icon name="folderOpen" size={34} />
            </div>
            <h3>No learning resources available for this course yet</h3>
            <p>Study materials and downloadable guides shared for this course will appear here once added by the instructor.</p>
          </div>
        )}
      </div>
    )
  }

  function continueLearning() {
    if (activeContentIndex >= 0 && activeContentIndex < allContentItems.length - 1) {
      moveContent(1)
      return
    }
    setActiveContentItemId('')
    setDetailsTab('overview')
  }

  return (
    <div className="student-course-learning">
      {progressError && !progressError.toLowerCase().includes('failed to fetch') && (
        <p className="student-courses__message is-error" role="alert">{progressError}</p>
      )}
      {allContentItems.length ? (
        <div className="student-course-learning__layout">
          <aside className="student-course-learning__sidebar" aria-label="Course modules and lessons">
            <header className="student-course-learning__sidebar-header">
              <h2 className={typeof course?.title === 'string' && course.title.trim().toLowerCase() === 'python' ? 'is-python' : undefined}>{course?.title || 'Course'}</h2>
            </header>
            {filteredModuleItems.map(({ module, moduleKey, items }) => {
              const expanded = expandedModules.has(moduleKey) || Boolean(contentSearch.trim())
              return (
                <section className={`student-course-learning__module${expanded ? ' is-expanded' : ''}`} key={moduleKey}>
                  <button type="button" aria-expanded={expanded} onClick={() => {
                    setExpandedModules((current) => {
                      const next = new Set(current)
                      if (next.has(moduleKey)) next.delete(moduleKey)
                      else next.add(moduleKey)
                      return next
                    })
                  }}>
                    <span>{module.title}<small>{items.length} {items.length === 1 ? 'item' : 'items'}</small></span><span>{expanded ? '⌃' : '⌄'}</span>
                  </button>
                  {expanded && (items.length
                    ? <ul>{items.map((item) => {
                      const isSelected = item._learningKey === activeContentItemId
                        || (!activeContentItem && detailsTab === 'overview' && item.type === 'video-lesson' && item._learningKey === activeEntry?.lessonKey)
                      const quizPassed = item.type === 'quiz' && hasPassedQuiz(item.quiz?._id)
                      const assignmentReviewStatus = item.type === 'assignment'
                        ? getAssignmentReviewStatus(item)
                        : ''
                      const assignmentPassed = item.type === 'assignment' && getAssignmentHasPassed(item)
                      const assignmentAwaitingReview = assignmentReviewStatus === 'pending'
                      const assignmentRejected = assignmentReviewStatus === 'rejected'
                      const assignmentFailed = item.type === 'assignment'
                        && getAssignmentAcademicResult(getLatestAssignmentSubmission(item._id), item)?.status === 'Failed'
                      const isCompleted = (item.type === 'video-lesson' && completedLessonIds.has(String(item._id)))
                        || quizPassed
                        || assignmentPassed
                      const isLocked = !isCourseItemAccessible(item)
                      const quizAttemptCount = item.quiz?._id
                        ? quizAttempts.filter((attempt) => String(attempt.quizId) === String(item.quiz._id)).length
                        : 0
                      const status = isLocked
                        ? 'Locked until previous activity is complete'
                        : item.type === 'video-lesson'
                        ? isCompleted ? 'Completed' : item.durationSeconds ? `${Math.ceil(item.durationSeconds / 60)} min` : 'Video'
                        : item.type === 'quiz'
                          ? quizPassed ? 'Passed' : `${quizAttemptCount} ${quizAttemptCount === 1 ? 'attempt' : 'attempts'}`
                          : item.type === 'assignment'
                            ? getAssignmentSidebarLabel(assignmentReviewStatus)
                            : getStudentContentLabel(item.type)
                      const itemIconClassName = [
                        'student-course-learning__item-icon',
                        isCompleted && 'is-complete',
                        assignmentAwaitingReview && 'is-awaiting-review',
                        assignmentRejected && 'is-rejected',
                        assignmentFailed && 'is-failed',
                      ].filter(Boolean).join(' ')
                      const statusClassName = assignmentAwaitingReview
                        ? 'is-awaiting-review'
                        : assignmentRejected || assignmentFailed ? 'is-failed' : ''
                      const itemIcon = isLocked
                        ? 'lock'
                        : isCompleted
                        ? 'check'
                        : assignmentAwaitingReview
                          ? 'clock'
                          : assignmentRejected || assignmentFailed
                            ? 'circleX'
                            : item.type === 'assignment' || item.type === 'quiz'
                              ? 'clipboardCheck'
                              : 'play'
                      return (
                        <li key={item._learningKey}>
                          <button
                            id={item._id ? `student-content-${item._id}` : undefined}
                            className={isSelected ? 'is-selected' : ''}
                            type="button"
                            disabled={isLocked}
                            aria-current={isSelected ? 'true' : undefined}
                            onClick={() => selectContentItem(item)}
                          >
                            <span className={itemIconClassName}>
                              {assignmentFailed
                                ? <span className="student-course-learning__failure-mark" aria-hidden="true">!</span>
                                : <Icon name={itemIcon} size={15} />}
                            </span>
                            <span className="student-course-learning__item-copy"><strong>{item.title}</strong><small className={statusClassName}>{status}</small></span>
                            {isSelected && <span className="student-course-learning__play">▶</span>}
                          </button>
                        </li>
                      )
                    })}</ul>
                    : <p className="student-course-learning__empty-module">{contentSearch ? 'No matching content in this module.' : 'No content in this module.'}</p>)}
                </section>
              )
            })}
            {filteredCourseLevelItems.length > 0 && (
              <section className="student-course-learning__module student-course-learning__course-items">
                <strong>Course activities</strong>
                <ul>{filteredCourseLevelItems.map((item) => {
                  const quizPassed = item.type === 'quiz' && hasPassedQuiz(item.quiz?._id)
                  const assignmentReviewStatus = item.type === 'assignment'
                    ? getAssignmentReviewStatus(item)
                    : ''
                  const assignmentPassed = item.type === 'assignment' && getAssignmentHasPassed(item)
                  const assignmentAwaitingReview = assignmentReviewStatus === 'pending'
                  const assignmentRejected = assignmentReviewStatus === 'rejected'
                  const assignmentFailed = item.type === 'assignment'
                    && getAssignmentAcademicResult(getLatestAssignmentSubmission(item._id), item)?.status === 'Failed'
                  const isCompleted = quizPassed || assignmentPassed
                  const isLocked = !isCourseItemAccessible(item)
                  const itemIconClassName = [
                    'student-course-learning__item-icon',
                    isCompleted && 'is-complete',
                    assignmentAwaitingReview && 'is-awaiting-review',
                    assignmentRejected && 'is-rejected',
                    assignmentFailed && 'is-failed',
                  ].filter(Boolean).join(' ')
                  const statusClassName = assignmentAwaitingReview
                    ? 'is-awaiting-review'
                    : assignmentRejected || assignmentFailed ? 'is-failed' : ''
                  return (
                    <li key={item._learningKey}>
                      <button
                        className={item._learningKey === activeContentItemId ? 'is-selected' : ''}
                        type="button"
                        disabled={isLocked}
                        aria-current={item._learningKey === activeContentItemId ? 'true' : undefined}
                        onClick={() => selectContentItem(item)}
                      >
                        <span className={itemIconClassName}>
                          {isLocked
                            ? <Icon name="lock" size={15} />
                            : assignmentFailed
                            ? <span className="student-course-learning__failure-mark" aria-hidden="true">!</span>
                            : <Icon
                                name={isCompleted ? 'check' : assignmentAwaitingReview ? 'clock' : assignmentRejected ? 'circleX' : 'clipboardCheck'}
                                size={15}
                              />}
                        </span>
                        <span className="student-course-learning__item-copy">
                          <strong>{item.title}</strong>
                          <small className={statusClassName}>
                            {isLocked
                              ? 'Locked until previous activity is complete'
                              : item.type === 'assignment'
                              ? getAssignmentSidebarLabel(assignmentReviewStatus)
                              : quizPassed ? 'Passed' : getStudentContentLabel(item.type)}
                          </small>
                        </span>
                      </button>
                    </li>
                  )
                })}</ul>
              </section>
            )}
            <section className="student-course-learning__sidebar-links" aria-label="Course materials">
              {showCourseCertificate && (
                <button
                  className={detailsTab === 'certificate' ? 'is-selected' : ''}
                  type="button"
                  aria-pressed={detailsTab === 'certificate'}
                  onClick={() => {
                    if (attentionCheckChallenge || attentionCheckLoading || attentionSessionRef.current.blocked) return
                    videoPlayerRef.current?.pause()
                    endCurrentAttentionCheckSession()
                    setActiveContentItemId(COURSE_CERTIFICATE_KEY)
                    setDetailsTab('certificate')
                  }}
                >
                  <span className="student-course-learning__item-icon"><Icon name="award" size={15} /></span>
                  <strong>Certificate</strong>
                </button>
              )}
              <button
                className={detailsTab === 'resources' ? 'is-selected' : ''}
                type="button"
                aria-pressed={detailsTab === 'resources'}
                onClick={() => {
                  if (attentionCheckChallenge || attentionCheckLoading || attentionSessionRef.current.blocked) return
                  videoPlayerRef.current?.pause()
                  endCurrentAttentionCheckSession()
                  setActiveContentItemId(COURSE_RESOURCES_KEY)
                  setDetailsTab('resources')
                }}
              >
                <span className="student-course-learning__item-icon"><Icon name="folderOpen" size={15} /></span>
                <strong>Learning Resources</strong>
              </button>
            </section>
            {contentSearch && !filteredModuleItems.some(({ items }) => items.length) && !filteredCourseLevelItems.length && (
              <p className="student-course-learning__empty-module">No course content matches “{contentSearch}”.</p>
            )}
          </aside>
          <div className={`student-course-learning__main${showVideoPlayer ? ' student-course-learning__main--video' : ' student-course-learning__main--activity'}${isActiveAssignment ? ' student-course-learning__main--assignment' : ''}`}>
            {isActiveAssignment && (
              <button
                className="student-course-learning__assignment-back"
                type="button"
                onClick={() => {
                  setActiveContentItemId('')
                  setDetailsTab('overview')
                }}
              >
                ← Back to Course
              </button>
            )}
            {showVideoPlayer && (
              <div className="student-course-learning__active-heading">
                <div>
                  <h2>{activeEntry?.lesson?.title || activeContentItem?.title || 'Select course content'}</h2>
                  <span className="student-course-learning__type student-course-learning__type--video-lesson">
                    <Icon name="book" size={14} />
                    {getStudentContentLabel('video-lesson')}
                  </span>
                </div>
              </div>
            )}
            {showVideoPlayer && (
              <div
                className="student-course-learning__player"
                ref={videoPlayerContainerRef}
                onPointerMove={revealVideoControls}
                onPointerLeave={hideVideoControls}
              >
                {activeVideoUrl
                  ? <video
                    ref={videoPlayerRef}
                    key={videoSourceKey}
                    controls
                    controlsList="nodownload noplaybackrate nofullscreen"
                    disablePictureInPicture
                    playsInline
                    preload="auto"
                    src={activeVideoUrl}
                    onClick={toggleVideoPlaybackFromSurface}
                    onLoadedMetadata={(event) => {
                      const video = event.currentTarget
                      disableVideoTextTracks(video)
                      handleVideoMetadata(video, activeEntry)
                      updateTranscriptPlaybackTime(video)
                      setIsVideoMuted(video.muted)
                    }}
                    onError={() => setFailedVideoSourceKey(videoSourceKey)}
                    onVolumeChange={handleVideoVolumeChange}
                    onPlaying={(event) => resetLearningActivitySample(activeEntry, event.currentTarget)}
                    onPlay={(event) => {
                      updateTranscriptPlaybackTime(event.currentTarget)
                      resetLearningActivitySample(activeEntry, event.currentTarget)
                      saveLessonPlaybackPosition(activeEntry, event.currentTarget.currentTime, true, true)
                      const settings = activeEntry.lesson.attentionCheck
                      if (settings?.enabled === true) {
                        initializeAttentionCheckSession(event.currentTarget)
                        if (attentionSessionRef.current.pending || attentionSessionRef.current.blocked) event.currentTarget.pause()
                      }
                    }}
                    onTimeUpdate={(event) => {
                      updateTranscriptPlaybackTime(event.currentTarget)
                      recordLearningActivity(activeEntry, event.currentTarget)
                      updateWatchedPosition(activeEntry, event.currentTarget)
                      saveLessonPlaybackPosition(activeEntry, event.currentTarget.currentTime)
                      checkAttentionSchedule(event.currentTarget)
                    }}
                    onSeeking={(event) => {
                      updateTranscriptPlaybackTime(event.currentTarget)
                      resetLearningActivitySample(activeEntry, event.currentTarget)
                      handleAttentionVideoSeeking(event.currentTarget)
                    }}
                    onSeeked={(event) => {
                      updateTranscriptPlaybackTime(event.currentTarget)
                      resetLearningActivitySample(activeEntry, event.currentTarget)
                    }}
                    onWaiting={(event) => {
                      resetLearningActivitySample(activeEntry, event.currentTarget)
                    }}
                    onPause={(event) => {
                      updateTranscriptPlaybackTime(event.currentTarget)
                      recordLearningActivity(activeEntry, event.currentTarget, true)
                      saveLessonPlaybackPosition(activeEntry, event.currentTarget.currentTime, true, false)
                    }}
                    onEnded={(event) => {
                      recordLearningActivity(activeEntry, event.currentTarget, true)
                      endCurrentAttentionCheckSession()
                      const video = event.currentTarget
                      updateWatchedPosition(activeEntry, video)
                      updateTranscriptPlaybackTime(video)
                      saveLessonPlaybackPosition(activeEntry, video.currentTime, true, false)
                      if (activeEntry?.lesson?._id && !completedLessonIds.has(String(activeEntry.lesson._id))) {
                        void setLessonCompleted(activeEntry, true, video)
                      }
                    }}
                  >
                    Your browser does not support video playback.
                  </video>
                  : courseContentStatus === 'loading'
                    ? <div className="student-course-learning__video-state student-course-learning__video-state--loading" role="status" aria-busy="true">
                      <span className="student-loader" aria-hidden="true" />
                      <span>Loading video…</span>
                    </div>
                    : courseContentStatus === 'error'
                      ? <div className="student-course-learning__video-state" role="alert">
                        Video details could not be loaded.
                      </div>
                      : activeEntry
                        ? <div className="student-course-learning__no-video">
                          No video is available in English or French for this lesson.
                        </div>
                        : <div className="student-course-learning__no-video">Select a lesson to view its video.</div>}
                {videoMediaFailed && (
                  <div className="student-course-learning__video-state" role="alert">
                    This video could not be loaded. Please try selecting the lesson again.
                  </div>
                )}
                {showVideoPlayer && (
                  <div
                    className={`student-course-learning__custom-controls${!activeVideoUrl || areVideoControlsVisible ? ' is-visible' : ''}${areVideoControlsKeyboardFocused ? ' is-keyboard-focused' : ''}`}
                    role="group"
                    aria-label="Video language and controls"
                    onFocus={(event) => setAreVideoControlsKeyboardFocused(event.target.matches(':focus-visible'))}
                    onBlur={(event) => {
                      if (!event.currentTarget.contains(event.relatedTarget)) {
                        setAreVideoControlsKeyboardFocused(false)
                      }
                    }}
                  >
                    {activeVideoUrl && <button
                      className="student-course-learning__volume-button"
                      type="button"
                      aria-label={isVideoMuted ? 'Unmute video' : 'Mute video'}
                      aria-pressed={isVideoMuted}
                      onClick={toggleVideoMute}
                    >
                      <svg viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M3 9v6h4l5 4V5L7 9H3z" />
                        {isVideoMuted
                          ? <path d="m16 9 5 6m0-6-5 6" />
                          : <><path d="M16 9a5 5 0 0 1 0 6" /><path d="M18.5 6a9 9 0 0 1 0 12" /></>}
                      </svg>
                    </button>}
                    <div className="student-course-learning__language-settings">
                      <button
                        className="student-course-learning__language-settings-button"
                        type="button"
                        aria-label="Video settings"
                        aria-haspopup="menu"
                        aria-expanded={isVideoSettingsMenuOpen}
                        title="Settings"
                        onClick={() => {
                          setIsVideoSettingsMenuOpen((open) => !open)
                          setIsVideoLanguageOptionsOpen(false)
                        }}
                      >
                        <svg viewBox="0 0 24 24" aria-hidden="true">
                          <path d="M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7z" />
                          <path d="m19.4 15 .1.1a1.8 1.8 0 0 1-2.5 2.5l-.1-.1a1.8 1.8 0 0 0-3 .9v.2a1.8 1.8 0 0 1-3.6 0v-.2a1.8 1.8 0 0 0-3-.9l-.1.1a1.8 1.8 0 0 1-2.5-2.5l.1-.1a1.8 1.8 0 0 0-.9-3H3.7a1.8 1.8 0 0 1 0-3.6h.2a1.8 1.8 0 0 0 .9-3l-.1-.1a1.8 1.8 0 0 1 2.5-2.5l.1.1a1.8 1.8 0 0 0 3-.9v-.2a1.8 1.8 0 0 1 3.6 0v.2a1.8 1.8 0 0 0 3 .9l-.1.1a1.8 1.8 0 0 1 2.5 2.5l.1.1a1.8 1.8 0 0 0 .9 3h.2a1.8 1.8 0 0 1 0 3.6h-.2a1.8 1.8 0 0 0-.9 3z" />
                        </svg>
                      </button>
                      {isVideoSettingsMenuOpen && (
                        <div
                          className="student-course-learning__settings-menu"
                          role="menu"
                          aria-label="Video settings"
                        >
                          <p>Settings</p>
                          <button
                            className="student-course-learning__settings-language"
                            type="button"
                            role="menuitem"
                            aria-haspopup="true"
                            aria-expanded={isVideoLanguageOptionsOpen}
                            onClick={() => setIsVideoLanguageOptionsOpen((open) => !open)}
                          >
                            <span>Language</span>
                            <span className="student-course-learning__settings-language-value">
                              {VIDEO_LANGUAGE_LABELS[selectedVideoLanguage]}
                              <span aria-hidden="true">›</span>
                            </span>
                          </button>
                          {isVideoLanguageOptionsOpen && (
                            <div
                              className="student-course-learning__language-options"
                              role="group"
                              aria-label="Language"
                            >
                              {['en', 'fr'].map((language) => (
                                <button
                                  key={language}
                                  className={`student-course-learning__language-option${selectedVideoLanguage === language ? ' is-selected' : ''}`}
                                  type="button"
                                  role="menuitemradio"
                                  aria-checked={selectedVideoLanguage === language}
                                  onClick={() => switchVideoLanguage(language)}
                                >
                                  <span>{VIDEO_LANGUAGE_LABELS[language]}</span>
                                  {selectedVideoLanguage === language && (
                                    <span className="student-course-learning__language-check" aria-label="Selected">✓</span>
                                  )}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                    {activeVideoUrl && <button
                      className="student-course-learning__fullscreen-button"
                      type="button"
                      aria-label={isVideoPlayerFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
                      title={isVideoPlayerFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
                      aria-pressed={isVideoPlayerFullscreen}
                      onClick={() => void toggleVideoPlayerFullscreen()}
                    >
                      <svg viewBox="0 0 24 24" aria-hidden="true">
                        {isVideoPlayerFullscreen
                          ? <path d="M9 3v6H3M21 9h-6V3M15 21v-6h6M3 15h6v6" />
                          : <path d="M3 9V3h6M15 3h6v6M21 15v6h-6M9 21H3v-6" />}
                      </svg>
                    </button>}
                  </div>
                )}
                {attentionCheckLoading && !attentionCheckChallenge && (
                  <div className="student-course-learning__attention-overlay" role="status">{attentionCheckCopy.loading}</div>
                )}
                {attentionCheckChallenge && (
                  <form className="student-course-learning__attention-overlay student-course-learning__attention-overlay--question" onSubmit={submitAttentionAnswer} role="dialog" aria-modal="true" aria-labelledby="student-attention-question">
                    <h3 id="student-attention-question">{attentionCheckChallenge.question.prompt}</h3>
                    {attentionCheckSecondsRemaining > 0
                      ? <p role="timer" aria-live="off">
                        {attentionCheckCopy.remaining(attentionCheckSecondsRemaining)}
                      </p>
                      : <p className="student-course-learning__attention-expired" role="status">
                        {attentionCheckLoading ? attentionCheckCopy.recording : attentionCheckCopy.expired}
                      </p>}
                    <div className="student-course-learning__attention-options">
                      {attentionCheckChallenge.question.options.map((option, index) => {
                        const multiSelect = attentionCheckChallenge.question.type === 'multiple-select'
                        const checked = attentionCheckAnswer.includes(index)
                        return (
                          <label key={`${index}-${option}`}>
                            <input
                              type={multiSelect ? 'checkbox' : 'radio'}
                              name={`attention-${activeEntry?.lesson?._id || 'lesson'}-${attentionCheckChallenge.triggerIndex}`}
                              checked={checked}
                              disabled={attentionCheckLoading || attentionCheckSecondsRemaining <= 0}
                              onChange={(event) => setAttentionCheckAnswer((current) => (
                                multiSelect
                                    ? event.target.checked ? [...current, index] : current.filter((value) => value !== index)
                                    : [index]
                              ))}
                            />
                            <span>{option}</span>
                          </label>
                        )
                      })}
                    </div>
                    {attentionCheckError && <p role="alert">{attentionCheckError}</p>}
                    {attentionCheckSecondsRemaining > 0 && (
                      <button type="submit" disabled={attentionCheckLoading || !attentionCheckAnswer.length}>
                        {attentionCheckLoading ? attentionCheckCopy.recording : attentionCheckCopy.submit}
                      </button>
                    )}
                  </form>
                )}
                {attentionCheckError && !attentionCheckChallenge && !attentionCheckLoading && (
                  <div className="student-course-learning__attention-overlay" role="alert">
                    <p>{attentionCheckError}</p>
                    {attentionCheckRetry && (
                      <button type="button" onClick={() => requestAttentionQuestion(attentionCheckRetry.triggerIndex, attentionCheckRetry.positionSeconds)}>{attentionCheckCopy.retry}</button>
                    )}
                  </div>
                )}
                {videoPlayerFullscreenError && (
                  <div className="student-course-learning__fullscreen-error" role="alert">
                    {videoPlayerFullscreenError}
                  </div>
                )}
              </div>
            )}
            {showVideoPlayer && activeVideoUrl && (
              <>
                {(selectedVideoLanguage !== activeVideoLanguage
                  || selectedVideoLanguage !== activeTranscriptLanguage) && (
                  <p className="student-course-learning__language-notice" role="status">
                    {selectedVideoLanguage !== activeVideoLanguage && (
                      <span>
                        {VIDEO_LANGUAGE_LABELS[selectedVideoLanguage]} audio is unavailable for this lesson. Playing {VIDEO_LANGUAGE_LABELS[activeVideoLanguage]} audio.
                      </span>
                    )}
                    {selectedVideoLanguage !== activeTranscriptLanguage && (
                      <span>
                        {activeTranscriptLanguage
                          ? `${VIDEO_LANGUAGE_LABELS[selectedVideoLanguage]} transcript/subtitles are unavailable. Showing the ${VIDEO_LANGUAGE_LABELS[activeTranscriptLanguage]} transcript.`
                          : `${VIDEO_LANGUAGE_LABELS[selectedVideoLanguage]} transcript/subtitles are unavailable for this lesson.`}
                      </span>
                    )}
                  </p>
                )}
                {videoLanguagePreferenceError && (
                  <p className="student-course-learning__language-notice" role="alert">
                    {videoLanguagePreferenceError}
                  </p>
                )}
              </>
            )}
            {showVideoPlayer && attentionCheckConfigurationError && (
              <p className="student-course-learning__attention-warning" role="alert">
                {attentionCheckConfigurationError} The video can still be watched, but attention checks could not be scheduled. Please contact an administrator.
              </p>
            )}
            {showVideoPlayer && attentionCheckPlaybackError && (
              <p className="student-course-learning__attention-warning" role="status">
                {attentionCheckPlaybackError}{' '}
                <button type="button" onClick={() => {
                  setAttentionCheckPlaybackError('')
                  videoPlayerRef.current?.play()?.catch(() => setAttentionCheckPlaybackError(
                    activeVideoLanguage === 'fr'
                      ? 'La lecture n’a pas pu reprendre. Appuyez sur Lecture dans les commandes vidéo.'
                      : 'Playback could not resume. Press play on the video controls.',
                  ))
                }}>{activeVideoLanguage === 'fr' ? 'Reprendre la vidéo' : 'Resume video'}</button>
              </p>
            )}
            {showVideoPlayer && autoplayBlockedLessonId === String(activeEntry?.lesson?._id || activeEntry?.lessonKey || '') && (
              <p className="student-course-learning__attention-warning" role="status">
                Autoplay was blocked by your browser. Press Play on the video controls to start the lesson.
              </p>
            )}
            {showVideoPlayer && (
              <div className="student-course-learning__video-actions">
                {activeEntry?.lesson && (
                  <div className="student-course-learning__video-completion">
                    <button
                      className={`student-button${completedLessonIds.has(String(activeEntry.lesson._id)) ? ' student-button--quiet' : ''}`}
                      type="button"
                      disabled={
                        savingLessonId === String(activeEntry.lesson._id)
                        || !activeEntry.lesson._id
                        || !completedLessonIds.has(String(activeEntry.lesson._id))
                      }
                      title={completedLessonIds.has(String(activeEntry.lesson._id))
                        ? 'This lesson is complete.'
                        : 'Watch the entire video to complete this lesson.'}
                    >
                      {savingLessonId === String(activeEntry.lesson._id)
                        ? 'Saving…'
                        : completedLessonIds.has(String(activeEntry.lesson._id)) ? 'Completed' : 'Watch video to complete'}
                    </button>
                  </div>
                )}
                <div className="student-course-learning__video-nav">
                  <button type="button" disabled={activeContentIndex <= 0} onClick={() => moveContent(-1)}>← Previous</button>
                  <button
                    type="button"
                    disabled={activeContentIndex < 0 || activeContentIndex >= allContentItems.length - 1 || !isCourseItemAccessible(allContentItems[activeContentIndex + 1])}
                    onClick={() => moveContent(1)}
                  >Next →</button>
                </div>
              </div>
            )}
            <section className="student-course-learning__details">
              {!showVideoPlayer && !isActiveAssignment && detailsTab !== 'resources' && <div className="student-course-learning__active-heading">
                <div>
                  <h2>{detailsTab === 'certificate' ? 'Course Certificate' : activeContentItem?.title || activeEntry?.lesson?.title || 'Select course content'}</h2>
                  {detailsTab === 'certificate'
                    ? <span className="student-course-learning__type student-course-learning__type--certificate"><Icon name="award" size={14} />Certificate</span>
                    : <span className={`student-course-learning__type student-course-learning__type--${activeContentItem?.type || 'video-lesson'}`}>
                      <Icon name={activeContentItem?.type === 'assignment' ? 'clipboardCheck' : activeContentItem?.type === 'quiz' ? 'check' : 'book'} size={14} />
                      {getStudentContentLabel(activeContentItem?.type || 'video-lesson')}
                    </span>}
                </div>
                {!showVideoPlayer && detailsTab !== 'certificate' && !isActiveQuiz && <div className="student-course-learning__detail-nav">
                  <button type="button" disabled={activeContentIndex <= 0} onClick={() => moveContent(-1)}>← Previous</button>
                  <button
                    type="button"
                    disabled={activeContentIndex < 0 || activeContentIndex >= allContentItems.length - 1 || !isCourseItemAccessible(allContentItems[activeContentIndex + 1])}
                    onClick={() => moveContent(1)}
                  >Next →</button>
                </div>}
              </div>}
              {detailsTab === 'overview' && !showVideoPlayer && !isActiveAssignment && (activeContentItem?.description || (!activeContentItem && activeEntry?.lesson?.content)) && (
                <p className="student-course-learning__active-description">
                  {activeContentItem?.description || activeEntry?.lesson?.content}
                </p>
              )}
              {detailsTab !== 'certificate' && detailsTab !== 'resources' && !isActiveAssignment && <div className="student-course-learning__tabs" role="tablist" aria-label="Course information">
                {showVideoPlayer ? (
                  <>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={lessonInfoTab === 'overview'}
                      className={lessonInfoTab === 'overview' ? 'is-active' : ''}
                      onClick={() => setLessonInfoTab('overview')}
                    >
                      <Icon name="book" size={15} />
                      Lesson Overview
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={lessonInfoTab === 'transcript'}
                      className={lessonInfoTab === 'transcript' ? 'is-active' : ''}
                      onClick={() => setLessonInfoTab('transcript')}
                    >
                      <Icon name="book" size={15} />
                      Transcript
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={detailsTab === 'overview'}
                    className={detailsTab === 'overview' ? 'is-active' : ''}
                    onClick={() => {
                      setActiveContentItemId('')
                      setDetailsTab('overview')
                    }}
                  >
                    <Icon name="book" size={15} />
                    Overview
                  </button>
                )}
              </div>}
              {detailsTab === 'certificate' ? (
                <div className="student-course-learning__tab-content">{renderCourseCertificate()}</div>
              ) : detailsTab === 'resources' ? (
                <div className="student-course-learning__tab-content student-course-learning__tab-content--resources">
                  {renderCourseResources()}
                </div>
              ) : showVideoPlayer ? (
                <div className="student-course-learning__tab-content">
                  <section className="student-course-learning__transcript" aria-labelledby="student-course-transcript-title">
                    <h3 id="student-course-transcript-title">Transcript</h3>
                    <input
                      className="student-course-learning__transcript-search"
                      type="search"
                      aria-label={`Search ${transcriptLanguageLabel} transcript`}
                      placeholder={`Search ${transcriptLanguageLabel} transcript`}
                      value={transcriptSearch}
                      onChange={(event) => setTranscriptSearch(event.target.value)}
                    />
                    {!subtitleCues.length && (
                      <p className="student-course-learning__transcript-empty" role="status">
                        Subtitles are unavailable in {transcriptLanguageLabel}.
                      </p>
                    )}
                    {transcriptCues.length ? lessonInfoTab === 'transcript' ? (
                      <div
                        key={`${activeVideoKey}:${activeTranscriptLanguage}`}
                        ref={transcriptScriptRef}
                        className="student-course-learning__transcript-script"
                        aria-label="Video transcript"
                      >
                        <p>
                          {filteredTranscriptCues.map(({ cue, index }) => (
                            <React.Fragment key={`${activeVideoKey}-${cue.startTimeMs}-${index}`}>
                              {index > 0 ? ' ' : ''}
                              <button
                                type="button"
                                ref={(element) => { transcriptScriptCueRefs.current[index] = element }}
                                className={`student-course-learning__transcript-script-cue${index === activeTranscriptCueIndex ? ' is-active' : ''}`}
                                aria-current={index === activeTranscriptCueIndex ? 'true' : undefined}
                                aria-label={`Jump to ${formatTranscriptTime(Math.max(0, cue.startTimeMs + effectiveTranscriptStartOffsetSeconds * 1000))}: ${cue.text}`}
                                onClick={() => seekToTranscriptCue(cue)}
                              >
                                {cue.text}
                              </button>
                            </React.Fragment>
                          ))}
                        </p>
                        {!filteredTranscriptCues.length && (
                          <p className="student-course-learning__transcript-empty">No transcript matches your search.</p>
                        )}
                      </div>
                    ) : (
                      <ol
                        key={`${activeVideoKey}:${activeTranscriptLanguage}`}
                        ref={transcriptCueListRef}
                        className="student-course-learning__transcript-cues"
                        aria-label="Video transcript"
                      >
                        {filteredTranscriptCues.map(({ cue, index }) => (
                          <li
                            key={`${activeVideoKey}-${cue.startTimeMs}-${index}`}
                            ref={(element) => { transcriptCueRefs.current[index] = element }}
                            className={`student-course-learning__transcript-cue${index === activeTranscriptCueIndex ? ' is-active' : ''}`}
                            aria-current={index === activeTranscriptCueIndex ? 'true' : undefined}
                          >
                            <time>{formatTranscriptTime(Math.max(0, cue.startTimeMs + effectiveTranscriptStartOffsetSeconds * 1000))}</time>
                            <button
                              type="button"
                              className="student-course-learning__transcript-text"
                              aria-label={`Jump to ${formatTranscriptTime(Math.max(0, cue.startTimeMs + effectiveTranscriptStartOffsetSeconds * 1000))}: ${cue.text}`}
                              onClick={() => seekToTranscriptCue(cue)}
                            >
                              {cue.text}
                            </button>
                          </li>
                        ))}
                        {!filteredTranscriptCues.length && (
                          <li className="student-course-learning__transcript-empty">No transcript matches your search.</li>
                        )}
                      </ol>
                    ) : transcriptText ? (
                      <div
                        key={`${activeVideoKey}:${activeTranscriptLanguage}`}
                        className="student-course-learning__transcript-script"
                        aria-label="Video transcript"
                      >
                        {transcriptTextBlocks.length
                          ? transcriptTextBlocks.map((block, index) => <p key={`${index}-${block}`}>{block}</p>)
                          : <p className="student-course-learning__transcript-empty">No transcript matches your search.</p>}
                      </div>
                    ) : <p className="student-course-learning__transcript-empty">
                      Transcript not available in {transcriptLanguageLabel}.
                    </p>}
                  </section>
                </div>
              ) : (
                <div className="student-course-learning__tab-content">
                  {activeContentItem?.type === 'quiz' ? (
                    activeContentItem.quiz?.questions?.length ? (
                      <StudentQuizExperience
                        key={activeContentItem._learningKey}
                        courseId={course._id}
                        enrollmentId={enrollment._id}
                        quiz={activeContentItem.quiz}
                        attempts={quizAttempts}
                        onAttemptAdded={addQuizAttempt}
                        onLearningDataChanged={onLearningDataChanged}
                        onLogout={onLogout}
                        showHeader={false}
                      />
                    ) : courseContentStatus === 'loading' ? (
                      <div className="student-quiz-loading" role="status" aria-busy="true">
                        <span className="student-loader" aria-hidden="true" />
                        <span>Loading quiz…</span>
                      </div>
                    ) : <EmptyState icon="check" title="Quiz is not available" description="This quiz does not contain any questions." />
                  ) : activeContentItem?.type === 'assignment' ? (
                    <StudentAssignmentPanel
                      key={activeContentItem._learningKey}
                      courseId={course._id}
                      enrollmentId={enrollment._id}
                      assignment={activeContentItem}
                      submissions={assignmentSubmissions}
                      onSubmitted={addAssignmentSubmission}
                      onLearningDataChanged={onLearningDataChanged}
                      onLogout={onLogout}
                      onContinueLearning={continueLearning}
                      showHeader
                      canSubmit={!getAssignmentHasPassed(activeContentItem)}
                    />
                  ) : activeEntry?.lesson ? (
                    <section className="student-course-learning__lesson">
                      <span className="student-eyebrow">{activeEntry.module?.title || ''}</span>
                    </section>
                  ) : <EmptyState icon="book" title="Select course content" description="Choose a video, quiz, assignment, or note from the course content list." />}
                </div>
              )}
              {(isActiveAssignment || (isActiveQuiz && !hasActiveQuizAttempt)) && (
                <div className={`student-course-learning__detail-nav student-course-learning__detail-nav--bottom${isActiveAssignment ? ' student-course-learning__detail-nav--assignment' : ''}`}>
                  <button type="button" disabled={activeContentIndex <= 0} onClick={() => moveContent(-1)}>← Previous</button>
                  <button
                    type="button"
                    disabled={activeContentIndex < 0 || activeContentIndex >= allContentItems.length - 1 || !isCourseItemAccessible(allContentItems[activeContentIndex + 1])}
                    onClick={() => moveContent(1)}
                  >Next →</button>
                </div>
              )}
            </section>
          </div>
        </div>
      ) : showCourseCertificate ? (
        <div className="student-course-learning__layout">
          <aside className="student-course-learning__sidebar" aria-label="Course modules and lessons">
            <header className="student-course-learning__sidebar-header"><h2>{course?.title || 'Course'}</h2></header>
            <section className="student-course-learning__sidebar-links" aria-label="Course materials">
              <button
                className={detailsTab === 'certificate' ? 'is-selected' : ''}
                type="button"
                aria-pressed={detailsTab === 'certificate'}
                onClick={() => setDetailsTab('certificate')}
              >
                <span className="student-course-learning__item-icon"><Icon name="award" size={15} /></span>
                <strong>Certificate</strong>
              </button>
              <button
                className={detailsTab === 'resources' ? 'is-selected' : ''}
                type="button"
                aria-pressed={detailsTab === 'resources'}
                onClick={() => setDetailsTab('resources')}
              >
                <span className="student-course-learning__item-icon"><Icon name="folderOpen" size={15} /></span>
                <strong>Learning Resources</strong>
              </button>
            </section>
          </aside>
          <div className="student-course-learning__main student-course-learning__main--activity">
            {detailsTab === 'certificate' ? (
              <>
                <div className="student-course-learning__active-heading"><h2>Course Certificate</h2></div>
                <div className="student-course-learning__tab-content">{renderCourseCertificate()}</div>
              </>
            ) : detailsTab === 'resources' ? (
              <div className="student-course-learning__tab-content student-course-learning__tab-content--resources">
                {renderCourseResources()}
              </div>
            ) : <EmptyState icon="book" title="Course content is not available yet" description="This enrolled course does not currently have any lessons or activities." />}
          </div>
        </div>
      ) : <EmptyState icon="book" title="Course content is not available yet" description="This enrolled course does not currently have any lessons or activities." />}
    </div>
  )
}

async function referralsRequest(path, { onLogout, method = 'GET', body, signal }) {
  const savedAuth = sessionStorage.getItem('lms.auth')
  const auth = savedAuth ? JSON.parse(savedAuth) : null
  if (typeof auth?.token !== 'string') {
    onLogout()
    throw new Error('Your session has ended. Please sign in again.')
  }
  const response = await fetchWithAuth(`${API_BASE_URL}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${auth.token}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal,
  }, API_BASE_URL, auth.token)
  const result = await response.json()
  if (isInvalidSessionResponse(response, result)) {
    onLogout()
    throw new Error('Your session has ended. Please sign in again.')
  }
  if (!response.ok) {
    const message = response.status === 404
      ? 'The referral service is unavailable right now. Please try again shortly.'
      : result.message || 'Referral information could not be loaded.'
    const error = new Error(message)
    error.statusCode = response.status
    throw error
  }
  return result
}

function formatReferralDate(value) {
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? 'Date unavailable'
    : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date)
}

function formatReferralDay(value) {
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? 'Date unavailable'
    : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(date)
}

function getReferralExpiryLabel(value) {
  const expiresAt = new Date(value).getTime()
  if (!Number.isFinite(expiresAt)) return 'Expiry unavailable'
  const hoursRemaining = Math.ceil((expiresAt - Date.now()) / (60 * 60 * 1000))
  if (hoursRemaining <= 0) return 'Expired'
  return `Expires in ${hoursRemaining} ${hoursRemaining === 1 ? 'hour' : 'hours'}`
}

function isReferralCodeActive(code, now = Date.now()) {
  const expiresAt = new Date(code?.expiresAt).getTime()
  return code?.status === 'active' && Number.isFinite(expiresAt) && expiresAt > now
}

function getCachedStudentReferralData() {
  const cacheKey = getStudentCertificateCacheKey()
  const cached = cacheKey ? studentReferralCache.get(cacheKey) : null
  if (!cached) return null
  if (Date.now() - cached.savedAt >= studentLearningPageCacheTtlMs) {
    studentReferralCache.delete(cacheKey)
    return null
  }
  return cached.data
}

async function fetchStudentReferralData(onLogout) {
  const cacheKey = getStudentCertificateCacheKey()
  let request = cacheKey ? studentReferralRequests.get(cacheKey) : null
  if (!request) {
    request = referralsRequest('/referrals/me', { onLogout }).then((result) => {
      if (!Array.isArray(result.codes) || !result.stats) {
        throw new Error('The server returned invalid referral information.')
      }
      if (cacheKey) studentReferralCache.set(cacheKey, { data: result, savedAt: Date.now() })
      return result
    })
    if (cacheKey) studentReferralRequests.set(cacheKey, request)
  }
  try {
    return await request
  } finally {
    if (cacheKey && studentReferralRequests.get(cacheKey) === request) {
      studentReferralRequests.delete(cacheKey)
    }
  }
}

function StudentReferrals({ onLogout }) {
  const [initialReferralData] = useState(getCachedStudentReferralData)
  const [referralData, setReferralData] = useState(initialReferralData)
  const [loading, setLoading] = useState(!initialReferralData)
  const [generating, setGenerating] = useState(false)
  const [error, setError] = useState('')
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [notice, setNotice] = useState('')
  const [copiedCode, setCopiedCode] = useState('')
  const [showAllCodes, setShowAllCodes] = useState(false)
  const [expiryCheckTime, setExpiryCheckTime] = useState(() => Date.now())
  const pendingRequestId = useRef('')

  useEffect(() => {
    let active = true
    const cachedData = getCachedStudentReferralData()
    if (cachedData) setReferralData(cachedData)
    setLoading(!cachedData)
    setError('')
    fetchStudentReferralData(onLogout)
      .then((result) => {
        if (active) setReferralData(result)
      })
      .catch((loadError) => {
        if (active) {
          setError(loadError instanceof Error ? loadError.message : 'Referral information could not be loaded.')
        }
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => { active = false }
  }, [onLogout, loadAttempt])

  useEffect(() => {
    const nextExpiry = (referralData?.codes || [])
      .filter((code) => code.status === 'active')
      .map((code) => new Date(code.expiresAt).getTime())
      .filter((expiresAt) => Number.isFinite(expiresAt) && expiresAt > Date.now())
      .sort((left, right) => left - right)[0]
    if (!nextExpiry) return undefined
    const timeout = window.setTimeout(
      () => setExpiryCheckTime(Date.now()),
      Math.max(0, nextExpiry - Date.now()),
    )
    return () => window.clearTimeout(timeout)
  }, [referralData, expiryCheckTime])

  async function generateReferralCode() {
    setGenerating(true)
    setError('')
    setNotice('')
    try {
      if (!pendingRequestId.current) {
        if (typeof window.crypto?.randomUUID !== 'function') {
          throw new Error('Your browser cannot securely start a referral request. Please update your browser.')
        }
        pendingRequestId.current = window.crypto.randomUUID()
      }
      await referralsRequest('/referrals/generate', {
        onLogout,
        method: 'POST',
        body: { requestId: pendingRequestId.current },
      })
      pendingRequestId.current = ''
      setNotice('Your referral code has been generated.')
      const result = await fetchStudentReferralData(onLogout)
      setReferralData(result)
    } catch (generateError) {
      if (generateError?.statusCode === 429) {
        setReferralData((current) => {
          if (!current) return current
          const totalLimit = Number.isSafeInteger(current.stats?.totalLimit)
            ? current.stats.totalLimit
            : 20
          return {
            ...current,
            stats: { ...current.stats, totalGenerated: totalLimit, totalLimit, remaining: 0 },
          }
        })
      }
      setError(generateError instanceof Error ? generateError.message : 'A referral code could not be generated.')
    } finally {
      setGenerating(false)
    }
  }

  async function copyReferralCode(code) {
    if (!isReferralCodeActive(referralCodes.find((entry) => entry.code === code))) {
      setError('This referral code is no longer active.')
      return
    }
    try {
      await navigator.clipboard.writeText(code)
      setCopiedCode(code)
      setNotice('Referral code copied.')
      setError('')
    } catch {
      setError('The referral code could not be copied. Please copy it manually.')
    }
  }

  async function shareReferralCode(code) {
    if (!isReferralCodeActive(referralCodes.find((entry) => entry.code === code))) {
      setError('This referral code is no longer active.')
      return
    }
    const url = new URL('/', window.location.origin)
    url.searchParams.set('mode', 'register')
    url.searchParams.set('referralCode', code)
    const shareData = {
      title: 'Join Morrow Learning',
      text: `Use my referral code ${code} when you sign up.`,
      url: url.toString(),
    }

    if (typeof navigator.share === 'function') {
      try {
        await navigator.share(shareData)
        setNotice('Referral link shared.')
        setError('')
        return
      } catch (shareError) {
        if (shareError?.name === 'AbortError') return
      }
    }

    try {
      await navigator.clipboard.writeText(shareData.url)
      setNotice('Referral link copied.')
      setError('')
    } catch {
      setError('The referral link could not be shared. Please copy the code manually.')
    }
  }

  const rawStats = referralData?.stats || {}
  const referralCodes = referralData?.codes || []
  const totalLimit = Number.isSafeInteger(rawStats.totalLimit) && rawStats.totalLimit >= 0
    ? rawStats.totalLimit
    : 20
  const totalGenerated = Number.isSafeInteger(rawStats.totalGenerated) && rawStats.totalGenerated >= 0
    ? rawStats.totalGenerated
    : 0
  const stats = {
    ...rawStats,
    totalGenerated,
    totalLimit,
    remaining: Number.isSafeInteger(rawStats.remaining) && rawStats.remaining >= 0
      ? rawStats.remaining
      : Math.max(0, totalLimit - totalGenerated),
    successfullyUsed: Number.isSafeInteger(rawStats.successfullyUsed) && rawStats.successfullyUsed >= 0
      ? rawStats.successfullyUsed
      : 0,
    active: referralData
      ? referralCodes.filter((code) => isReferralCodeActive(code, expiryCheckTime)).length
      : Number.isSafeInteger(rawStats.active) && rawStats.active >= 0
        ? rawStats.active
        : 0,
    expired: referralData
      ? referralCodes.filter((code) =>
        code.status === 'expired' ||
        (code.status === 'active' && !isReferralCodeActive(code, expiryCheckTime)),
      ).length
      : Number.isSafeInteger(rawStats.expired) && rawStats.expired >= 0
        ? rawStats.expired
        : 0,
  }
  const summary = [
    { label: 'Total codes generated', value: `${stats.totalGenerated}/${stats.totalLimit}`, tone: 'gold' },
    { label: 'Codes remaining', value: stats.remaining, tone: 'blue' },
    { label: 'Successfully used', value: stats.successfullyUsed, tone: 'mint' },
    { label: 'Active codes', value: stats.active, tone: 'peach' },
    { label: 'Expired codes', value: stats.expired, tone: 'lavender' },
  ]
  const activeReferralCode = referralCodes.find((code) => isReferralCodeActive(code, expiryCheckTime)) || null
  const visibleReferralCodes = showAllCodes ? referralCodes : referralCodes.slice(0, 3)

  return (
    <div className="student-referrals">
      {error && (
        <p className="student-courses__message is-error" role="alert">
          {error}
          {!referralData && !loading && (
            <button
              className="student-button student-button--quiet"
              type="button"
              onClick={() => setLoadAttempt((attempt) => attempt + 1)}
            >
              Try again
            </button>
          )}
        </p>
      )}
      {notice && <p className="student-courses__message" role="status">{notice}</p>}

      <section className="student-referrals__hero">
        <div className="student-referrals__code-panel">
          <div className="student-referrals__code-label">
            <Icon name="gift" size={21} />
            <span>YOUR REFERRAL CODE</span>
          </div>
          <div className="student-referrals__code-value">
            {loading && !referralData
              ? <span className="student-page-skeleton" style={{ width: '150px', height: '32px' }} />
              : activeReferralCode
                ? <strong>{activeReferralCode.code}</strong>
                : <span>No active code yet</span>}
            {activeReferralCode && (
              <button
                className="student-referrals__copy-current"
                type="button"
                aria-label={`Copy referral code ${activeReferralCode.code}`}
                onClick={() => copyReferralCode(activeReferralCode.code)}
              >
                <Icon name="copy" size={18} />
              </button>
            )}
          </div>
          {activeReferralCode && (
            <p className="student-referrals__code-expiry">
              <span aria-hidden="true">✓</span>
              Code generated on {formatReferralDay(activeReferralCode.createdAt)} · {getReferralExpiryLabel(activeReferralCode.expiresAt)}
            </p>
          )}
          <div className="student-referrals__hero-actions">
            {activeReferralCode ? (
              <button
                className="student-referrals__share"
                type="button"
                onClick={() => shareReferralCode(activeReferralCode.code)}
              >
                <Icon name="share" size={16} /> Share Code
              </button>
            ) : (
              <button
                className="student-referrals__share"
                type="button"
                onClick={generateReferralCode}
                disabled={loading || !referralData || generating || stats.totalGenerated >= stats.totalLimit}
              >
                {generating ? 'Generating…' : 'Generate Referral Code'}
              </button>
            )}
            {activeReferralCode && (
              <button
                className="student-referrals__generate"
                type="button"
                onClick={generateReferralCode}
                disabled={loading || !referralData || generating || stats.totalGenerated >= stats.totalLimit}
              >
                {generating ? 'Generating…' : 'Generate another'}
              </button>
            )}
          </div>
          {stats.totalGenerated >= stats.totalLimit && (
            <p className="student-referrals__limit" role="status">
              You’ve reached your overall limit of 20 referral codes.
            </p>
          )}
        </div>
        <div className="student-referrals__hero-divider" aria-hidden="true" />
        <div className="student-referrals__invite">
          <div>
            <h1>Invite Friends, Earn More!</h1>
            <p>Share your referral code with friends. When they sign up, you’ll earn rewards and unlock more benefits.</p>
          </div>
          <svg className="student-referrals__gift-illustration" viewBox="0 0 180 145" fill="none" aria-hidden="true">
            <circle cx="92" cy="68" r="52" fill="#F2EECF" />
            <path d="M25 121c17-17 42-24 67-19 27-6 50 1 67 19" fill="#D9E8D9" />
            <path d="M49 66h86v59H49z" fill="#FFFDF7" stroke="#D6CDB8" strokeWidth="2" />
            <path d="M42 54h100v18H42z" fill="#F3D994" stroke="#D6CDB8" strokeWidth="2" />
            <path d="M84 54v71h17V54z" fill="#6BA58E" />
            <path d="M91 53c-23-1-31-13-24-20 8-7 22 3 24 20Zm2 0c1-21 17-28 24-19 7 9-8 19-24 19Z" fill="#4F967E" />
            <path d="M91 53c-23-1-31-13-24-20 8-7 22 3 24 20Zm2 0c1-21 17-28 24-19 7 9-8 19-24 19Z" stroke="#397C68" strokeWidth="2" />
            <path d="m151 35 9-8m-3 20 12-2m-26-23 2-11" stroke="#E2B74D" strokeWidth="3" strokeLinecap="round" />
          </svg>
        </div>
      </section>

      <section className="student-referrals__summary" aria-label="Referral summary">
        {summary.map((item) => (
          <article className="student-stat" key={item.label}>
            <span className={`student-stat__icon is-${item.tone}`}><Icon name="users" size={18} /></span>
            <span className="student-stat__label">{item.label}</span>
            <strong className="student-stat__value">
              {referralData
                ? item.value
                : loading
                  ? <span className="student-page-skeleton" style={{ width: '48px', height: '16px' }} />
                  : '—'}
            </strong>
          </article>
        ))}
      </section>

      <section className="student-panel student-referrals__history" aria-labelledby="student-referral-history-title">
        <header className="student-referrals__history-heading">
          <h2 id="student-referral-history-title"><Icon name="clock" size={21} /> Referral History</h2>
          {referralCodes.length > 3 && (
            <button
              className="student-referrals__view-all"
              type="button"
              onClick={() => setShowAllCodes((showAll) => !showAll)}
            >
              {showAllCodes ? 'Show Less ↑' : 'View All →'}
            </button>
          )}
        </header>
        {loading && !referralData ? (
          <div className="student-referrals__loading" role="status" aria-label="Loading your referral history">
            <span className="student-page-skeleton" />
            <span className="student-page-skeleton" />
            <span className="student-page-skeleton" />
          </div>
        ) : referralCodes.length ? (
          <div className="student-referrals__table-wrap">
            <table className="student-referrals__table">
              <thead>
                <tr>
                  <th scope="col">Code</th>
                  <th scope="col">Generated On</th>
                  <th scope="col">Expires On</th>
                  <th scope="col">Status</th>
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {visibleReferralCodes.map((code) => (
                  <tr key={code.code}>
                    <td><strong className="student-referrals__history-code">{code.code}</strong></td>
                    <td>{formatReferralDate(code.createdAt)}</td>
                    <td>{formatReferralDate(code.expiresAt)}</td>
                    <td>
                      <span className={`student-referral-card__status is-${code.status === 'active' && !isReferralCodeActive(code, expiryCheckTime) ? 'expired' : code.status}`}>
                        {code.status === 'active' && !isReferralCodeActive(code, expiryCheckTime) ? 'expired' : code.status}
                      </span>
                    </td>
                    <td>
                      {isReferralCodeActive(code, expiryCheckTime) ? (
                        <button
                          className="student-referrals__copy-row"
                          type="button"
                          aria-label={`Copy referral code ${code.code}`}
                          onClick={() => copyReferralCode(code.code)}
                        >
                          <Icon name="copy" size={15} /> {copiedCode === code.code ? 'Copied' : 'Copy'}
                        </button>
                      ) : <span className="student-referrals__no-action">—</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : !error ? (
          <EmptyState
            icon="users"
            title="No referral codes yet"
            description="Generate a code to invite a friend. Your used and expired codes will stay in this history."
          />
        ) : null}
      </section>
    </div>
  )
}

function StudentCourseDetailsPage({ user, onLogout, onLearningDataChanged }) {
  const { courseId } = useParams()
  const [initialCourseDetails] = useState(() => {
    const cachedCourse = getCachedStudentPagePublishedCourses()
      ?.find((item) => String(item._id) === courseId) || null
    const cachedEnrollment = getCachedStudentPageEnrollments()
      ?.find((entry) => (
        String(entry.courseId?._id || entry.courseId) === courseId && entry.status !== 'cancelled'
      ))
    return {
      course: cachedCourse,
      enrollment: cachedCourse && cachedEnrollment
        ? { ...cachedEnrollment, courseId: cachedCourse }
        : null,
    }
  })
  const [course, setCourse] = useState(initialCourseDetails.course)
  const [loading, setLoading] = useState(!initialCourseDetails.course)
  const [enrolling, setEnrolling] = useState(false)
  const [isEnrolled, setIsEnrolled] = useState(Boolean(initialCourseDetails.enrollment))
  const [courseEnrollment, setCourseEnrollment] = useState(initialCourseDetails.enrollment)
  const [error, setError] = useState('')
  const isCollegeStudent = user?.studentType === 'college' || Boolean(user?.collegeId)
  const courseCounts = course ? getCourseCounts(course) : { modules: 0, lessons: 0 }

  useEffect(() => {
    let active = true
    const cachedCourse = getCachedStudentPagePublishedCourses()
      ?.find((item) => String(item._id) === courseId) || null
    const cachedEnrollment = getCachedStudentPageEnrollments()
      ?.find((entry) => (
        String(entry.courseId?._id || entry.courseId) === courseId && entry.status !== 'cancelled'
      ))
    setCourse(cachedCourse)
    setIsEnrolled(Boolean(cachedCourse && cachedEnrollment))
    setCourseEnrollment(cachedCourse && cachedEnrollment
      ? { ...cachedEnrollment, courseId: cachedCourse }
      : null)
    setLoading(!cachedCourse)
    setError('')
    Promise.all([
      fetchStudentPagePublishedCourses(onLogout),
      fetchStudentPageEnrollments(onLogout),
    ])
      .then(([publishedCourses, enrollments]) => {
        if (!active) return
        const selectedCourse = publishedCourses.find((item) => String(item._id) === courseId)
        if (!selectedCourse) {
          setCourse(null)
          setIsEnrolled(false)
          setCourseEnrollment(null)
          throw new Error('This course is not currently published or available.')
        }
        const selectedEnrollment = enrollments.find((entry) => (
          String(entry.courseId?._id || entry.courseId) === courseId && entry.status !== 'cancelled'
        ))
        setIsEnrolled(Boolean(selectedEnrollment))
        setCourseEnrollment(selectedEnrollment ? { ...selectedEnrollment, courseId: selectedCourse } : null)
        setCourse(selectedCourse)
      })
      .catch((loadError) => {
        if (active) {
          setError(loadError instanceof Error ? loadError.message : 'Course details could not be loaded.')
        }
      })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [courseId, onLogout])

  async function enroll() {
    setEnrolling(true)
    setError('')
    try {
      const savedAuth = sessionStorage.getItem('lms.auth')
      const auth = savedAuth ? JSON.parse(savedAuth) : null
      if (typeof auth?.token !== 'string') {
        onLogout()
        return
      }
      const response = await fetchWithAuth(`${API_BASE_URL}/enrollments`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${auth.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ courseId }),
      }, API_BASE_URL, auth.token)
      const result = await response.json()
      if (isInvalidSessionResponse(response, result)) {
        onLogout()
        return
      }
      if (!response.ok) throw new Error(result.message || 'You could not be enrolled in this course.')
      if (!result.enrollment?._id) throw new Error('The server did not confirm your enrollment.')
      const confirmedEnrollment = { ...result.enrollment, courseId: course }
      onLearningDataChanged()
      seedStudentCourseLearning(confirmedEnrollment)
      setCourseEnrollment(confirmedEnrollment)
      setIsEnrolled(true)
    } catch (enrollError) {
      setError(enrollError instanceof Error ? enrollError.message : 'You could not be enrolled in this course.')
    } finally {
      setEnrolling(false)
    }
  }

  return (
    <StudentRoutePage title={course?.title || 'Course details'}>
      {error && <p className="student-courses__message is-error" role="alert">{error}</p>}
      {loading ? <p role="status">Loading course details…</p> : course && (
        <div className="student-course-details">
          <Link className="student-section-link" to="/student/dashboard">← Back to dashboard</Link>
          <section className="student-course-details__intro">
            <header className="student-course-details__header">
              {course.thumbnailUrl
                ? <img
                  className="student-course-details__thumbnail"
                  src={course.thumbnailUrl}
                  alt={`${course.title} course thumbnail`}
                />
                : <div className="student-course-details__thumbnail student-course-details__thumbnail--empty" aria-label="No course thumbnail">
                  <Icon name="book" size={34} />
                </div>}
              <div className="student-course-details__identity">
                <p className="student-course-details__category">
                  {course.category || 'Other'} <span>·</span> {course.difficulty?.replaceAll('-', ' ') || 'Beginner'}
                </p>
                <h1>{course.title}</h1>
                <span className="student-course-details__published">{isEnrolled ? 'Enrolled' : 'Published'}</span>
              </div>
              <div className="student-course-details__enroll">
                {isEnrolled
                  ? <Link
                    className="student-enrolled-course__continue"
                    to={`/student/course/${encodeURIComponent(courseId)}/learn`}
                    onClick={() => seedStudentCourseLearning(courseEnrollment)}
                  >
                    Get Started
                  </Link>
                  : isCollegeStudent
                  ? <p>Enrollment for this course is managed by your college administrator.</p>
                  : <button type="button" className="student-enrolled-course__continue" disabled={enrolling} onClick={enroll}>
                    {enrolling ? 'Enrolling…' : 'Enroll Now'}
                  </button>}
              </div>
            </header>
            {course.description && <p className="student-course-details__description">{course.description}</p>}
            {course.detailedDescription && course.detailedDescription !== course.description && (
              <p className="student-course-details__description student-course-details__description--detailed">
                {course.detailedDescription}
              </p>
            )}
            {!course.description && !course.detailedDescription && (
              <p className="student-course-details__description">No course description added yet.</p>
            )}
          </section>
          <section className="student-course-details__facts" aria-label="Course overview">
            <div><span>Difficulty</span><strong>{course.difficulty?.replaceAll('-', ' ') || 'Beginner'}</strong></div>
            <div><span>Course duration</span><strong>{formatCourseDuration(course.estimatedDurationMinutes)}</strong></div>
            <div><span>Modules</span><strong>{courseCounts.modules}</strong></div>
            <div><span>Lessons</span><strong>{courseCounts.lessons}</strong></div>
          </section>
          {(course.learningObjectives?.length > 0 || course.prerequisites?.length > 0) && (
            <div className="student-course-details__information">
              {course.learningObjectives?.length > 0 && (
                <section className="student-course-details__section">
                  <h2>What you’ll learn</h2>
                  <ul>{course.learningObjectives.map((objective, index) => <li key={`${objective}-${index}`}>{objective}</li>)}</ul>
                </section>
              )}
              {course.prerequisites?.length > 0 && (
                <section className="student-course-details__section">
                  <h2>Prerequisites</h2>
                  <ul>{course.prerequisites.map((prerequisite, index) => <li key={`${prerequisite}-${index}`}>{prerequisite}</li>)}</ul>
                </section>
              )}
            </div>
          )}
          <section className="student-course-details__section">
            <h2>Course modules</h2>
            {course.modules?.length ? course.modules.map((module, moduleIndex) => {
              const moduleKey = String(module._id || `${module.title}-${moduleIndex}`)
              const items = getModuleLearningItems(module, moduleIndex).filter((item) => item.type !== 'note')
              return (
                <details className="student-course-details__module" key={moduleKey} open>
                  <summary className="student-course-details__module-summary">
                    <span className="student-course-details__module-heading">
                      <small>MODULE {moduleIndex + 1}</small>
                      <strong>{module.title}</strong>
                    </span>
                    <span className="student-course-details__module-count">
                      {items.length} {items.length === 1 ? 'item' : 'items'}
                      <span aria-hidden="true">⌄</span>
                    </span>
                  </summary>
                  {module.description && (
                    <p className="student-course-details__module-description">{module.description}</p>
                  )}
                  {items.length ? (
                    <ul className="student-course-details__module-items">
                      {items.map((item) => {
                        const durationMinutes = Math.ceil((Number(item.durationSeconds) || 0) / 60)
                        const itemDescription = item.type === 'video-lesson'
                          ? `Video Lesson${durationMinutes ? ` · ${durationMinutes} min` : ''}`
                          : item.type === 'quiz'
                            ? 'Quiz Checkpoint'
                            : item.type === 'assignment'
                              ? `Module Assessment${Number(item.points) ? ` · ${Number(item.points)} pts` : ''}`
                              : 'Course Resource'
                        const itemIcon = item.type === 'video-lesson' ? 'play' : 'clipboardCheck'
                        return (
                          <li className="student-course-details__module-item" key={item._learningKey}>
                            <span className={`student-course-details__item-icon is-${item.type}`}>
                              <Icon name={itemIcon} size={16} />
                            </span>
                            <span className="student-course-details__item-copy">
                              <strong>{item.title}</strong>
                              <small>{itemDescription}</small>
                            </span>
                            <span className="student-course-details__item-status">Pending</span>
                          </li>
                        )
                      })}
                    </ul>
                  ) : <p className="student-course-details__module-empty">No content has been added to this module.</p>}
                </details>
              )
            }) : <EmptyState icon="book" title="Course content is not available yet" description="This course does not currently have any modules or lessons." />}
          </section>
        </div>
      )}
    </StudentRoutePage>
  )
}

class CourseLearningErrorBoundary extends React.Component {
  constructor(props) {
    super(props)
    this.state = { hasError: false, error: null }
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error }
  }

  componentDidCatch(error, errorInfo) {
    console.error('CourseLearningErrorBoundary caught an error:', error, errorInfo)
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="student-course-learning-error" role="alert">
          <span className="student-state-card__icon"><Icon name="circleX" size={26} /></span>
          <h2>Something went wrong displaying this course</h2>
          <p>{this.state.error?.message || 'An unexpected rendering error occurred. Please try reloading.'}</p>
          <div className="student-course-learning-error__actions">
            <button
              type="button"
              className="student-button"
              onClick={() => {
                this.setState({ hasError: false, error: null })
                window.location.reload()
              }}
            >
              Reload Page
            </button>
            <Link to="/student/courses" className="student-button student-button--quiet">
              Return to My Courses
            </Link>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}

function StudentCourseLearningPage({
  onLogout,
  onLearningDataChanged,
  onCourseTitleChange,
  contentSearch,
}) {
  const { courseId } = useParams()
  const [initialEnrollment] = useState(() => getInitialStudentCourseLearningEnrollment(courseId))
  const [enrollment, setEnrollment] = useState(initialEnrollment)
  const [loading, setLoading] = useState(!initialEnrollment)
  const [courseContentStatus, setCourseContentStatus] = useState(() => (
    hasFreshStudentPageCourseContent(courseId) ? 'ready' : 'loading'
  ))
  const [error, setError] = useState('')
  const courseContentRequestSequence = useRef(0)
  const location = useLocation()
  const searchParams = new URLSearchParams(location.search)
  const requestedLessonId = searchParams.get('lesson')
  const requestedActivityId = searchParams.get('activity')
  const requestedActivityType = searchParams.get('activityType')

  useEffect(() => {
    const title = enrollment?.courseId?.title
    if (typeof title === 'string' && title.trim()) {
      onCourseTitleChange(title)
    }
  }, [enrollment?.courseId?.title, onCourseTitleChange])

  useEffect(() => {
    let active = true
    if (!courseId || courseId === 'undefined' || courseId === 'null') {
      setEnrollment(null)
      setError('Course ID is missing or invalid.')
      setLoading(false)
      setCourseContentStatus('error')
      return undefined
    }

    const requestSequence = ++courseContentRequestSequence.current
    const initialCourseContent = getCachedStudentPageCourseContent(courseId)
    const initialCourseEnrollment = getInitialStudentCourseLearningEnrollment(courseId)
    setEnrollment(initialCourseEnrollment)
    setLoading(!initialCourseEnrollment)
    setCourseContentStatus(initialCourseContent && hasFreshStudentPageCourseContent(courseId) ? 'ready' : 'loading')
    setError('')

    fetchStudentPageCourseContent(courseId, onLogout)
      .then((content) => {
        if (!active || requestSequence !== courseContentRequestSequence.current) return
        const { enrollment: courseEnrollment, assignmentSubmissions = [], quizAttempts = [] } = content || {}
        if (!courseEnrollment || !courseEnrollment.courseId || typeof courseEnrollment.courseId !== 'object') {
          setError('Course details are unavailable for this course.')
          setCourseContentStatus('error')
          return
        }
        const cacheKey = getStudentCourseContentCacheKey(courseId)
        if (cacheKey) studentCourseLearningSeeds.delete(cacheKey)
        setEnrollment({
          ...courseEnrollment,
          assignmentSubmissions,
          quizAttempts,
        })
        setCourseContentStatus('ready')
        setError('')
      })
      .catch((loadError) => {
        if (active && requestSequence === courseContentRequestSequence.current) {
          setError(loadError instanceof Error ? loadError.message : 'Your course could not be loaded.')
          setCourseContentStatus('error')
        }
      })
      .finally(() => {
        if (active && requestSequence === courseContentRequestSequence.current) setLoading(false)
      })
    return () => {
      active = false
      if (requestSequence === courseContentRequestSequence.current) {
        courseContentRequestSequence.current += 1
      }
    }
  }, [courseId, onLogout])

  useEffect(() => {
    let active = true
    if (!courseId || courseId === 'undefined' || courseId === 'null') return undefined

    async function refreshProgress() {
      const requestSequence = ++courseContentRequestSequence.current
      const cacheKey = getStudentCourseContentCacheKey(courseId)
      if (cacheKey) studentCourseContentCache.delete(cacheKey)
      setCourseContentStatus('loading')
      try {
        const content = await fetchStudentCourseContent(courseId, onLogout)
        if (!active || requestSequence !== courseContentRequestSequence.current) return
        const { enrollment: courseEnrollment, assignmentSubmissions = [], quizAttempts = [] } = content || {}
        if (!courseEnrollment || !courseEnrollment.courseId || typeof courseEnrollment.courseId !== 'object') {
          throw new Error('Course details are unavailable for this course.')
        }
        if (cacheKey) studentCourseContentCache.set(cacheKey, { content, savedAt: Date.now() })
        setEnrollment({ ...courseEnrollment, assignmentSubmissions, quizAttempts })
        setCourseContentStatus('ready')
        setError('')
      } catch (loadError) {
        if (active && requestSequence === courseContentRequestSequence.current) {
          setError(loadError instanceof Error ? loadError.message : 'Your course could not be loaded.')
          setCourseContentStatus('error')
        }
      }
    }
    window.addEventListener(STUDENT_LEARNING_PROGRESS_UPDATED_EVENT, refreshProgress)
    return () => {
      active = false
      courseContentRequestSequence.current += 1
      window.removeEventListener(STUDENT_LEARNING_PROGRESS_UPDATED_EVENT, refreshProgress)
    }
  }, [courseId, onLogout])

  async function retryCourseContent() {
    const requestSequence = ++courseContentRequestSequence.current
    setError('')
    setLoading(true)
    setCourseContentStatus('loading')
    try {
      const content = await fetchStudentPageCourseContent(courseId, onLogout)
      if (requestSequence !== courseContentRequestSequence.current) return
      const { enrollment: courseEnrollment, assignmentSubmissions = [], quizAttempts = [] } = content || {}
      if (!courseEnrollment || !courseEnrollment.courseId || typeof courseEnrollment.courseId !== 'object') {
        throw new Error('Course details are unavailable for this course.')
      }
      setEnrollment({ ...courseEnrollment, assignmentSubmissions, quizAttempts })
      setCourseContentStatus('ready')
    } catch (loadError) {
      if (requestSequence === courseContentRequestSequence.current) {
        setError(loadError instanceof Error ? loadError.message : 'Your course could not be loaded.')
        setCourseContentStatus('error')
      }
    } finally {
      if (requestSequence === courseContentRequestSequence.current) setLoading(false)
    }
  }

  return (
    <StudentRoutePage title={enrollment?.courseId?.title || 'Course learning'} className="student-course-learning-page">
      {error && enrollment && <p className="student-courses__message is-error" role="alert">{error}</p>}
      {loading && !enrollment ? (
        <div className="student-course-learning-loading" role="status" aria-live="polite">
          <span className="student-loader" />
          <h2>Loading your course…</h2>
          <p>Preparing lessons, quizzes, assignments, and study materials.</p>
        </div>
      ) : enrollment?.courseId && typeof enrollment.courseId === 'object' ? (
        <CourseLearningErrorBoundary>
          <StudentCourseLearning
            enrollment={enrollment}
            onEnrollmentUpdated={(updates) => setEnrollment((current) => current ? {
              ...current,
              ...updates,
              courseId: current.courseId,
            } : current)}
            onLearningDataChanged={onLearningDataChanged}
            onLogout={onLogout}
            requestedLessonId={requestedLessonId}
            requestedActivityId={requestedActivityId}
            requestedActivityType={requestedActivityType}
            contentSearch={contentSearch}
            courseContentStatus={courseContentStatus}
          />
        </CourseLearningErrorBoundary>
      ) : error ? (
        <div className="student-course-learning-error" role="alert">
          <span className="student-state-card__icon"><Icon name="circleX" size={26} /></span>
          <h2>{error}</h2>
          <p>Please check your enrollment status or try reloading the page.</p>
          <div className="student-course-learning-error__actions">
            <button
              type="button"
              className="student-button"
              onClick={() => void retryCourseContent()}
            >
              Retry
            </button>
            <Link to="/student/courses" className="student-button student-button--quiet">
              Go to My Courses
            </Link>
          </div>
        </div>
      ) : (!enrollment || !enrollment.courseId || typeof enrollment.courseId !== 'object') ? (
        <div className="student-course-learning-error" role="alert">
          <span className="student-state-card__icon"><Icon name="book" size={26} /></span>
          <h2>Course content unavailable</h2>
          <p>The requested course content could not be found or you may not be enrolled yet.</p>
          <div className="student-course-learning-error__actions">
            <Link to="/student/courses" className="student-button">
              Browse My Courses
            </Link>
            <Link to="/student/dashboard" className="student-button student-button--quiet">
              Back to Dashboard
            </Link>
          </div>
        </div>
      ) : <div className="student-course-learning-error" role="alert">
        <span className="student-state-card__icon"><Icon name="book" size={26} /></span>
        <h2>Course content unavailable</h2>
        <p>The requested course content could not be found or you may not be enrolled yet.</p>
        <div className="student-course-learning-error__actions">
          <Link to="/student/courses" className="student-button">Browse My Courses</Link>
          <Link to="/student/dashboard" className="student-button student-button--quiet">Back to Dashboard</Link>
        </div>
      </div>}
    </StudentRoutePage>
  )
}

function StudentCourses({ user, onLogout }) {
  const [progressRefresh, setProgressRefresh] = useState(0)
  const [initialEnrollments] = useState(getCachedStudentPageEnrollments)
  const [enrollments, setEnrollments] = useState(initialEnrollments || [])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(initialEnrollments === null)
  const location = useLocation()
  const requestedFilter = new URLSearchParams(location.search).get('filter')
  const enrollmentFilter = ['enrolled', 'completed', 'active'].includes(requestedFilter) ? requestedFilter : ''

  useEffect(() => {
    const refreshProgress = () => {
      invalidateStudentLearningPageCaches()
      setProgressRefresh((refresh) => refresh + 1)
    }
    window.addEventListener(STUDENT_LEARNING_PROGRESS_UPDATED_EVENT, refreshProgress)
    return () => window.removeEventListener(STUDENT_LEARNING_PROGRESS_UPDATED_EVENT, refreshProgress)
  }, [])

  useEffect(() => {
    let active = true
    const cachedEnrollments = getCachedStudentPageEnrollments()
    if (cachedEnrollments) setEnrollments(cachedEnrollments)
    setLoading(cachedEnrollments === null)
    setError('')
    fetchStudentPageEnrollments(onLogout)
      .then((loadedEnrollments) => {
        if (!active) return
        const cacheKey = getStudentPageCacheKey()
        if (cacheKey) studentEnrollmentCache.set(cacheKey, { enrollments: loadedEnrollments, savedAt: Date.now() })
        setEnrollments(loadedEnrollments)
      })
      .catch((loadError) => {
        if (active) {
          setError(loadError instanceof Error ? loadError.message : 'Unable to load your enrolled courses.')
        }
      })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [onLogout, progressRefresh, user?.id])

  const filteredEnrollments = enrollmentFilter
    ? enrollments.filter((entry) => enrollmentFilter === 'enrolled'
      ? ['active', 'completed'].includes(entry.status)
      : entry.status === enrollmentFilter)
    : enrollments
  const pageTitle = enrollmentFilter === 'completed'
    ? 'Completed Courses'
    : enrollmentFilter === 'active'
      ? 'Courses In Progress'
      : 'My Courses'

  return (
    <StudentRoutePage title={pageTitle} showHeading className="student-courses-page">
      {error && <p className="student-courses__message is-error" role="alert">{error}</p>}
      {loading ? <EnrollmentCourseSkeletons /> : !error && (
        <EnrollmentCourseCards
          enrollments={filteredEnrollments}
          emptyTitle={enrollmentFilter === 'completed'
            ? 'No completed courses yet'
            : enrollmentFilter === 'active'
              ? 'No courses in progress'
              : 'No enrolled courses yet'}
          emptyDescription="Your courses and progress will appear here when an enrollment is available."
        />
      )}
    </StudentRoutePage>
  )
}

function StudentAchievements({ onLogout }) {
  const [enrollments, setEnrollments] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    fetchMyEnrollments(onLogout, controller.signal)
      .then(setEnrollments)
      .catch((loadError) => {
        if (loadError.name !== 'AbortError') setError(loadError instanceof Error ? loadError.message : 'Achievements could not be loaded.')
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [onLogout])

  const completed = enrollments.filter((entry) => entry.status === 'completed')

  return (
    <StudentRoutePage eyebrow="YOUR ACHIEVEMENTS" title="My Achievements">
      {error && <p className="student-courses__message is-error" role="alert">{error}</p>}
      {loading ? <p role="status">Loading your achievements…</p> : !error && (
        completed.length
          ? <div className="student-achievements-list">{completed.map((entry) => (
            <article className="student-achievement-item" key={entry._id}>
              <span className="student-stat__icon is-mint"><Icon name="award" size={19} /></span>
              <div><strong>{entry.courseId?.title || 'Completed course'}</strong><small>Course completion milestone</small></div>
              <span>{entry.updatedAt ? new Date(entry.updatedAt).toLocaleDateString() : 'Date unavailable'}</span>
            </article>
          ))}</div>
          : <EmptyState icon="award" title="No achievements yet" description="Completed-course milestones will appear here when recorded in your enrollment history. Certificates and badges are not yet tracked by the platform." />
      )}
    </StudentRoutePage>
  )
}

function StudentLearningActivity({ onLogout, user }) {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [learningStreak, setLearningStreak] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    fetchStudentLearningSummary(onLogout, controller.signal)
      .then((summary) => setLearningStreak(summary.learningStreak))
      .catch((loadError) => {
        if (loadError.name !== 'AbortError') setError(loadError instanceof Error ? loadError.message : 'Learning activity could not be loaded.')
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [onLogout])

  return (
    <StudentRoutePage eyebrow="YOUR LEARNING ACTIVITY" title="Learning Streak">
      {error && <p className="student-courses__message is-error" role="alert">{error}</p>}
      {loading ? <p role="status">Loading your learning activity…</p> : !error && (
        <StudentLearningActivityPanel
          onLogout={onLogout}
          studentId={user?.id}
          learningStreak={learningStreak}
          streakLoading={false}
          showHeading={false}
        />
      )}
    </StudentRoutePage>
  )
}

function StudentLearningActivityPanel({
  onLogout,
  studentId,
  learningStreak,
  streakLoading,
  showHeading = true,
}) {
  const [calendar] = useState(() => getLearningActivityDateRanges())
  const [days, setDays] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [selectedWeek, setSelectedWeek] = useState('current')
  const [customRangeStart, setCustomRangeStart] = useState(calendar.currentWeek[0])
  const [customRangeEnd, setCustomRangeEnd] = useState(calendar.today)
  const [customRangeLoading, setCustomRangeLoading] = useState(false)
  const [customRangeError, setCustomRangeError] = useState('')
  const [customRangeResolvedKey, setCustomRangeResolvedKey] = useState('')
  const chartGradientId = `learning-activity-area-${useId().replace(/:/g, '')}`
  const goalOptions = [30, 60, 90, 120]
  const goalStorageKey = `lms.learning-goal:${studentId || 'student'}`
  const [goalMinutes, setGoalMinutes] = useState(() => {
    const savedGoal = Number(localStorage.getItem(goalStorageKey))
    return goalOptions.includes(savedGoal) ? savedGoal : 60
  })

  useEffect(() => {
    const controller = new AbortController()
    fetchStudentLearningActivity(onLogout, calendar.start, calendar.end, controller.signal)
      .then((loadedDays) => {
        if (!controller.signal.aborted) {
          setDays((currentDays) => mergeLearningActivityDays(currentDays, loadedDays))
          setError('')
        }
      })
      .catch((loadError) => {
        if (!controller.signal.aborted) {
          setError(loadError instanceof Error ? loadError.message : 'Learning activity could not be loaded.')
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [calendar, onLogout])

  const customRangeKey = `${customRangeStart}|${customRangeEnd}`
  useEffect(() => {
    if (selectedWeek !== 'custom') return undefined

    if (!customRangeStart || !customRangeEnd) {
      setCustomRangeError('Choose both a start and end date.')
      setCustomRangeLoading(false)
      return undefined
    }

    const [startYear, startMonth, startDay] = customRangeStart.split('-').map(Number)
    const [endYear, endMonth, endDay] = customRangeEnd.split('-').map(Number)
    const dateDifference = (
      Date.UTC(endYear, endMonth - 1, endDay)
      - Date.UTC(startYear, startMonth - 1, startDay)
    ) / 86400000
    if (customRangeStart > customRangeEnd) {
      setCustomRangeError('The start date must be on or before the end date.')
      setCustomRangeLoading(false)
      return undefined
    }
    if (dateDifference > 120 || customRangeStart < calendar.minDate || customRangeEnd > calendar.today) {
      setCustomRangeError('Choose a date range within the last 120 days.')
      setCustomRangeLoading(false)
      return undefined
    }

    const controller = new AbortController()
    setCustomRangeLoading(true)
    setCustomRangeError('')
    fetchStudentLearningActivity(onLogout, customRangeStart, customRangeEnd, controller.signal)
      .then((loadedDays) => {
        if (!controller.signal.aborted) {
          setDays((currentDays) => mergeLearningActivityDays(currentDays, loadedDays))
          setCustomRangeResolvedKey(customRangeKey)
        }
      })
      .catch((loadError) => {
        if (!controller.signal.aborted) {
          setCustomRangeError(loadError instanceof Error ? loadError.message : 'Learning activity could not be loaded.')
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setCustomRangeLoading(false)
      })
    return () => controller.abort()
  }, [calendar.minDate, calendar.today, customRangeEnd, customRangeKey, customRangeStart, onLogout, selectedWeek])

  useEffect(() => {
    localStorage.setItem(goalStorageKey, String(goalMinutes))
  }, [goalMinutes, goalStorageKey])

  const activityByDate = new Map(days.map((day) => [day.date, day]))
  const selectedWeekOption = calendar.weeks.find((week) => week.value === selectedWeek)
  const weekDates = selectedWeek === 'custom'
    ? getLearningActivityDates(customRangeStart, customRangeEnd)
    : selectedWeekOption?.dates || calendar.currentWeek
  const weekData = weekDates.map((date) => activityByDate.get(date))
  const activityLoaded = !loading && !error
  const weeklyDataLoaded = selectedWeek === 'custom'
    ? Boolean(customRangeResolvedKey === customRangeKey && !customRangeLoading && !customRangeError)
    : activityLoaded
  const todayActivity = activityByDate.get(calendar.today)
  const totalWeekSeconds = weeklyDataLoaded
    ? weekData.reduce((total, day) => total + (day?.seconds || 0), 0)
    : null
  const averageDaySeconds = totalWeekSeconds === null || !weekDates.length
    ? null
    : totalWeekSeconds / weekDates.length
  const mostActiveDay = weeklyDataLoaded
    ? weekData.reduce((mostActive, day) => (
      day && (!mostActive || day.seconds > mostActive.seconds) ? day : mostActive
    ), null)
    : null
  const maxDaySeconds = Math.max(3600, ...(weeklyDataLoaded ? weekData.map((day) => day?.seconds || 0) : []))
  const todaySeconds = activityLoaded ? todayActivity?.seconds || 0 : null
  const goalProgress = todaySeconds === null
    ? 0
    : Math.min(100, Math.round((todaySeconds / (goalMinutes * 60)) * 100))
  const remainingGoalMinutes = todaySeconds === null
    ? null
    : Math.ceil(Math.max(0, goalMinutes * 60 - todaySeconds) / 60)
  const visibleError = error || (selectedWeek === 'custom' ? customRangeError : '')
  const chartWidth = Math.max(640, weekDates.length * 52)
  const chartHeight = 208
  const chartPadding = { top: 16, right: 14, bottom: 38, left: 44 }
  const chartInnerWidth = chartWidth - chartPadding.left - chartPadding.right
  const chartInnerHeight = chartHeight - chartPadding.top - chartPadding.bottom
  const maxActivityMinutes = Math.max(60, Math.ceil(maxDaySeconds / 60 / 15) * 15)
  const chartPoints = weeklyDataLoaded && weekDates.length
    ? weekDates.map((date, index) => {
      const seconds = weekData[index]?.seconds || 0
      return {
        date,
        seconds,
        x: chartPadding.left + (weekDates.length === 1 ? chartInnerWidth / 2 : (index * chartInnerWidth) / (weekDates.length - 1)),
        y: chartPadding.top + chartInnerHeight - ((seconds / 60) / maxActivityMinutes) * chartInnerHeight,
      }
    })
    : []
  const activityLinePath = createLearningActivityLinePath(chartPoints)
  const activityAreaPath = chartPoints.length
    ? `${activityLinePath} L ${chartPoints[chartPoints.length - 1].x} ${chartPadding.top + chartInnerHeight} L ${chartPoints[0].x} ${chartPadding.top + chartInnerHeight} Z`
    : ''
  const customRangeHasHorizontalScroll = selectedWeek === 'custom' && weekDates.length > 7
  const weekSummaryLabel = selectedWeek === 'custom'
    ? 'Total custom range'
    : `Total ${selectedWeekOption?.label.toLowerCase() || 'this week'}`

  return (
    <section
      className="student-learning-activity"
      aria-labelledby={showHeading ? 'student-learning-activity-title' : undefined}
      aria-label={showHeading ? undefined : 'Your learning activity'}
      aria-busy={loading || customRangeLoading}
    >
      {showHeading && (
        <header className="student-learning-activity__heading">
          <span className="student-eyebrow">YOUR LEARNING ACTIVITY</span>
          <h2 id="student-learning-activity-title">Your Learning Activity</h2>
          <p>Track your daily learning habits and weekly progress.</p>
        </header>
      )}
      {visibleError && <p className="student-courses__message is-error" role="alert">{visibleError}</p>}
      <div className="student-learning-activity__grid">
        <article className="student-learning-activity__card student-learning-activity__daily">
          <div className="student-learning-activity__card-heading">
            <div>
              <span className="student-eyebrow">TODAY’S HABIT</span>
              <h3>Daily Learning Summary</h3>
            </div>
            <label className="student-learning-activity__goal-select">
              <span>Goal:</span>
              <select value={goalMinutes} onChange={(event) => setGoalMinutes(Number(event.target.value))}>
                {goalOptions.map((minutes) => (
                  <option value={minutes} key={minutes}>{minutes} mins</option>
                ))}
              </select>
            </label>
          </div>
          <div className="student-learning-activity__daily-main">
            <div className="student-learning-activity__time">
              <strong>{todaySeconds === null ? '—' : formatLearningActivityDuration(todaySeconds)}</strong>
              <span>Total learning time today</span>
            </div>
            <div
              className="student-learning-activity__goal-ring"
              role="img"
              aria-label={todaySeconds === null
                ? 'Daily learning goal progress unavailable'
                : `${goalProgress}% of daily learning goal`}
              style={{ background: `conic-gradient(#4e8d78 ${goalProgress}%, #e7e5dc ${goalProgress}% 100%)` }}
            >
              <span><strong>{todaySeconds === null ? '—' : `${goalProgress}%`}</strong><small>GOAL</small></span>
            </div>
          </div>
          <div className="student-learning-activity__goal-copy">
            <span>{todaySeconds === null ? 'Daily goal progress unavailable' : `${Math.floor(todaySeconds / 60)} of ${goalMinutes} min daily goal`}</span>
            <strong>{remainingGoalMinutes === null ? '—' : `${remainingGoalMinutes} min to go`}</strong>
          </div>
          <div
            className="student-learning-activity__goal-track"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={goalMinutes}
            aria-valuenow={todaySeconds === null ? 0 : Math.min(goalMinutes, Math.floor(todaySeconds / 60))}
            aria-label="Daily learning goal"
          >
            <span style={{ width: `${goalProgress}%` }} />
          </div>
          <div className="student-learning-activity__daily-counts">
            <div>
              <span className="student-learning-activity__count-icon"><Icon name="check" size={17} /></span>
              <strong>{todaySeconds === null ? '—' : todayActivity?.lessonsCompleted || 0}</strong>
              <small>Lessons completed today</small>
            </div>
            <div>
              <span className="student-learning-activity__count-icon is-video"><Icon name="play" size={17} /></span>
              <strong>{todaySeconds === null ? '—' : todayActivity?.videosWatched || 0}</strong>
              <small>Videos watched today</small>
            </div>
          </div>
        </article>

        <article className="student-learning-activity__card student-learning-activity__weekly">
          <div className="student-learning-activity__card-heading">
            <div>
              <span className="student-eyebrow">7-DAY ACTIVITY</span>
              <h3>Weekly Learning Activity</h3>
            </div>
            <label className="student-learning-activity__week-select">
              <select
                aria-label="Choose activity period"
                value={selectedWeek}
                onChange={(event) => setSelectedWeek(event.target.value)}
              >
                {calendar.weeks.map((week) => (
                  <option value={week.value} key={week.value}>{week.label}</option>
                ))}
                <option value="custom">Custom Date Range</option>
              </select>
            </label>
          </div>
          {selectedWeek === 'custom' && (
            <div className="student-learning-activity__custom-range">
              <label>
                <span>From</span>
                <input
                  type="date"
                  value={customRangeStart}
                  min={calendar.minDate}
                  max={customRangeEnd || calendar.today}
                  onChange={(event) => setCustomRangeStart(event.target.value)}
                />
              </label>
              <label>
                <span>To</span>
                <input
                  type="date"
                  value={customRangeEnd}
                  min={customRangeStart || calendar.minDate}
                  max={calendar.today}
                  onChange={(event) => setCustomRangeEnd(event.target.value)}
                />
              </label>
            </div>
          )}
          <div
            className={`student-learning-activity__chart${customRangeHasHorizontalScroll ? ' is-scrollable' : ''}`}
            role="group"
            aria-label={`${selectedWeek === 'custom' ? 'Custom date range' : selectedWeekOption?.label || 'This week'} daily learning time`}
            aria-busy={!weeklyDataLoaded}
          >
            {!weeklyDataLoaded ? (
              <p className="student-learning-activity__chart-status" role="status">
                {customRangeLoading || loading
                  ? 'Loading learning activity…'
                  : customRangeError
                    ? 'Choose a valid date range to view activity.'
                    : 'Learning activity is unavailable.'}
              </p>
            ) : (
              <svg
                className="student-learning-activity__line-chart"
                width={chartWidth}
                height={chartHeight}
                viewBox={`0 0 ${chartWidth} ${chartHeight}`}
                role="img"
                aria-label="Daily learning time in minutes"
                style={{ minWidth: customRangeHasHorizontalScroll ? `${chartWidth}px` : undefined }}
              >
                <defs>
                  <linearGradient id={chartGradientId} x1="0" x2="0" y1="0" y2="1">
                    <stop offset="0%" stopColor="#5e9b82" stopOpacity=".25" />
                    <stop offset="100%" stopColor="#5e9b82" stopOpacity=".02" />
                  </linearGradient>
                </defs>
                {[maxActivityMinutes, Math.round(maxActivityMinutes / 2), 0].map((minutes) => {
                  const y = chartPadding.top + chartInnerHeight - (minutes / maxActivityMinutes) * chartInnerHeight
                  return (
                    <g className="student-learning-activity__y-tick" key={minutes}>
                      <line x1={chartPadding.left} x2={chartWidth - chartPadding.right} y1={y} y2={y} />
                      <text x={chartPadding.left - 8} y={y + 3} textAnchor="end">{minutes}</text>
                    </g>
                  )
                })}
                <text
                  className="student-learning-activity__axis-label"
                  transform={`translate(12 ${chartPadding.top + chartInnerHeight / 2}) rotate(-90)`}
                  textAnchor="middle"
                >
                  Minutes
                </text>
                <path className="student-learning-activity__area" d={activityAreaPath} fill={`url(#${chartGradientId})`} />
                <path className="student-learning-activity__line" d={activityLinePath} />
                {chartPoints.map((point) => {
                  const date = new Date(`${point.date}T12:00:00`)
                  const weekday = date.toLocaleDateString('en-US', { weekday: 'short' })
                  const dateLabel = date.toLocaleDateString('en-US', { month: 'numeric', day: 'numeric' })
                  const exactDuration = formatLearningActivityDuration(point.seconds)
                  return (
                    <g
                      className="student-learning-activity__point"
                      key={point.date}
                      tabIndex={0}
                      aria-label={`${weekday}, ${dateLabel}: ${exactDuration}`}
                    >
                      <title>{`${date.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}: ${exactDuration}`}</title>
                      <circle className="student-learning-activity__point-hit-area" cx={point.x} cy={point.y} r="10" />
                      <circle className="student-learning-activity__point-dot" cx={point.x} cy={point.y} r="3.5" />
                      <text className="student-learning-activity__x-label" x={point.x} y={chartHeight - 22} textAnchor="middle">{weekday}</text>
                      {selectedWeek === 'custom' && (
                        <text className="student-learning-activity__x-date" x={point.x} y={chartHeight - 8} textAnchor="middle">{dateLabel}</text>
                      )}
                    </g>
                  )
                })}
              </svg>
            )}
          </div>
          <div className="student-learning-activity__week-stats">
            <div><small>{weekSummaryLabel}</small><strong>{totalWeekSeconds === null ? '—' : formatLearningActivityMinutes(totalWeekSeconds)}</strong></div>
            <div><small>Daily average</small><strong>{averageDaySeconds === null ? '—' : `${formatLearningActivityMinutes(averageDaySeconds)} / day`}</strong></div>
            <div>
              <small>Most active day</small>
              <strong>{mostActiveDay?.seconds
                ? new Date(`${mostActiveDay.date}T12:00:00`).toLocaleDateString('en-US', {
                  weekday: 'short',
                  ...(selectedWeek === 'custom' ? { month: 'numeric', day: 'numeric' } : {}),
                })
                : '—'}</strong>
            </div>
          </div>
        </article>
      </div>
      <div className="student-learning-activity__streak">
        <span><Icon name="spark" size={17} /> {streakLoading ? '—' : learningStreak} {learningStreak === 1 ? 'Day' : 'Days'} Streak</span>
      </div>
    </section>
  )
}

function formatLearningActivityDuration(seconds) {
  const totalSeconds = Math.max(0, Math.floor(seconds))
  if (totalSeconds < 60) return `${totalSeconds}s`
  const minutes = Math.floor(totalSeconds / 60)
  const remainder = totalSeconds % 60
  return remainder ? `${minutes}m ${remainder}s` : `${minutes}m`
}

function formatLearningActivityMinutes(seconds) {
  return `${Math.floor(Math.max(0, seconds) / 60)}m`
}

function StudentSearch({ onLogout, navigateTo }) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState([])
  const [status, setStatus] = useState('idle')
  const [error, setError] = useState('')
  const [isOpen, setIsOpen] = useState(false)

  useEffect(() => {
    const normalizedQuery = query.trim().toLowerCase()
    if (normalizedQuery.length < 2) {
      setResults([])
      setError('')
      setStatus('idle')
      return undefined
    }

    const controller = new AbortController()
    const timeoutId = window.setTimeout(async () => {
      setStatus('loading')
      setError('')
      try {
        const savedAuth = sessionStorage.getItem('lms.auth')
        const auth = savedAuth ? JSON.parse(savedAuth) : null
        if (typeof auth?.token !== 'string') {
          onLogout()
          throw new Error('Your session has ended. Please sign in again.')
        }
        const response = await fetchWithAuth(`${API_BASE_URL}/enrollments/me`, {
          headers: { Authorization: `Bearer ${auth.token}` },
          signal: controller.signal,
        }, API_BASE_URL, auth.token)
        const result = await response.json()
        if (isInvalidSessionResponse(response, result)) {
          onLogout()
          throw new Error('Your session has ended. Please sign in again.')
        }
        if (!response.ok) throw new Error(result.message || 'Search is temporarily unavailable.')
        if (!Array.isArray(result.enrollments)) throw new Error('The server returned invalid course search data.')

        const matches = []
        for (const enrollment of result.enrollments) {
          const course = enrollment.courseId
          if (!course || typeof course !== 'object') continue
          const courseText = `${course.title || ''} ${course.description || ''}`.toLowerCase()
          if (courseText.includes(normalizedQuery)) {
            matches.push({
              id: `course-${course._id}`,
              title: course.title,
              detail: 'Course',
              courseId: course._id,
            })
          }
          for (const { module, lesson, lessonKey } of getCourseLessons(course)) {
            const lessonText = `${lesson.title || ''} ${lesson.content || ''} ${module.title || ''}`.toLowerCase()
            if (lessonText.includes(normalizedQuery)) {
              matches.push({
                id: `lesson-${course._id}-${lessonKey}`,
                title: lesson.title,
                detail: `${course.title} · ${module.title}`,
                courseId: course._id,
                lessonId: lesson._id,
              })
            }
          }
        }
        if (!controller.signal.aborted) {
          setResults(matches.slice(0, 8))
          setStatus('ready')
        }
      } catch (searchError) {
        if (!controller.signal.aborted) {
          setError(searchError instanceof Error ? searchError.message : 'Search is temporarily unavailable.')
          setResults([])
          setStatus('error')
        }
      }
    }, 250)

    return () => {
      window.clearTimeout(timeoutId)
      controller.abort()
    }
  }, [query, onLogout])

  function selectResult(result) {
    setQuery('')
    setIsOpen(false)
    const path = `/student/course/${encodeURIComponent(result.courseId)}/learn`
    const params = new URLSearchParams()
    if (result.lessonId) params.set('lesson', result.lessonId)
    navigateTo(params.size ? `${path}?${params.toString()}` : path)
  }

  return (
    <div
      className="student-search-wrap"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setIsOpen(false)
      }}
    >
      <label className="student-search">
        <Icon name="search" size={18} />
        <input
          type="search"
          placeholder="Search courses and lessons..."
          aria-label="Search courses and lessons"
          aria-expanded={isOpen && query.trim().length >= 2}
          aria-controls="student-search-results"
          value={query}
          onFocus={() => setIsOpen(true)}
          onChange={(event) => {
            setQuery(event.currentTarget.value)
            setIsOpen(true)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape') setIsOpen(false)
            if (event.key === 'Enter' && results.length) {
              event.preventDefault()
              selectResult(results[0])
            }
          }}
        />
        <kbd>⌘ K</kbd>
      </label>
      {isOpen && query.trim().length >= 2 && (
        <div className="student-search-results" id="student-search-results" role="listbox" aria-label="Search results">
          {status === 'loading' && <p role="status">Searching your courses…</p>}
          {status === 'error' && <p className="is-error" role="alert">{error}</p>}
          {status === 'ready' && results.length === 0 && (
            <p>No matching enrolled courses or lessons were found.</p>
          )}
          {status === 'ready' && results.map((result) => (
            <button
              className="student-search-result"
              type="button"
              role="option"
              aria-selected="false"
              key={result.id}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => selectResult(result)}
            >
              <span><strong>{result.title}</strong><small>{result.detail}</small></span>
              <Icon name="arrow" size={16} />
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function StudentPurchases() {
  return (
    <StudentRoutePage eyebrow="YOUR ACCOUNT ACTIVITY" title="My Purchases">
      <EmptyState icon="book" title="No purchases yet" description="Purchase history, payment status, transaction details, and invoices are not currently available from the LMS." />
    </StudentRoutePage>
  )
}

function StudentUpdates() {
  return (
    <StudentRoutePage eyebrow="FROM YOUR LEARNING COMMUNITY" title="Updates">
      <EmptyState icon="bell" title="Updates aren’t available yet" description="The LMS does not currently provide an announcements or platform-updates feed for this account." />
    </StudentRoutePage>
  )
}

function StudentDashboard({
  user,
  loading,
  error,
  onRetry,
  onLogout,
  isDark,
  onToggleTheme,
  themePreference,
  onSetTheme,
  onAccountUpdated,
}) {
  const studentWelcomeId = String(
    user?.id || user?._id || user?.email?.trim().toLowerCase() || '',
  )
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const sidebarTimerRef = useRef(null)
  const [profileMenuOpen, setProfileMenuOpen] = useState(false)
  const profileMenuRef = useRef(null)
  const [publishedCourseCategories, setPublishedCourseCategories] = useState([])
  const [selectedCourseCategory, setSelectedCourseCategory] = useState('')
  const [courseLearningTitle, setCourseLearningTitle] = useState('')
  const [courseContentSearch, setCourseContentSearch] = useState('')
  const [courseBookmarked, setCourseBookmarked] = useState(false)
  const [learningSummary, setLearningSummary] = useState(emptyLearningSummary)
  const [learningSummaryLoading, setLearningSummaryLoading] = useState(true)
  const [learningSummaryError, setLearningSummaryError] = useState('')
  const [learningSummaryRefresh, setLearningSummaryRefresh] = useState(0)
  const [welcomeGreeting, setWelcomeGreeting] = useState(
    () => getStudentWelcomeGreeting(studentWelcomeId),
  )
  const welcomeGreetingUserRef = useRef('')
  const location = useLocation()
  const navigate = useNavigate()
  const visibleNavigation = user?.studentType === 'independent'
    ? navigation
    : navigation.filter((item) => item.path !== '/student/referrals')
  const currentPage = visibleNavigation.find((item) => item.path === location.pathname)
  const isCourseLearningPage = /^\/student\/course\/[^/]+\/learn$/.test(location.pathname)
  const isResultsPage = location.pathname === '/student/results'
  const isHelpPage = location.pathname.startsWith('/student/help')
  const secondaryPage = secondaryPages[location.pathname]
  const pageTitle = currentPage?.label || (isHelpPage ? 'Help Center' : secondaryPage?.label || 'Dashboard')
  const pageIcon = currentPage
    ? {
      Dashboard: 'layoutDashboard',
      'My Courses': 'bookOpen',
      Assignments: 'clipboardCheck',
      'Grades & Results': 'chartNoAxesCombined',
      'Learning Resources': 'folderOpen',
      Certificates: 'award',
      'My Referrals': 'users',
      'My Profile': 'userRound',
      Settings: 'settings',
      'Help Center': 'circleHelp',
    }[currentPage.label]
    : isHelpPage ? 'circleHelp' : secondaryPage?.icon || 'layoutDashboard'
  const firstName = user?.fullName?.trim().split(/\s+/)[0] || 'Student'
  const exploreCategories = [
    ...categories,
    ...publishedCourseCategories
      .filter((name) => !categories.some((category) => (
        normalizeCourseCategory(category.label) === normalizeCourseCategory(name)
      )))
      .map((label) => ({ label, icon: 'book' })),
  ]
  const initials = user?.fullName
    ? user.fullName.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase()
    : 'S'
  const completionPercentage = learningSummary.completionPercentage

  useEffect(() => {
    if (loading || !studentWelcomeId || welcomeGreetingUserRef.current === studentWelcomeId) {
      return
    }
    welcomeGreetingUserRef.current = studentWelcomeId
    setWelcomeGreeting(getStudentWelcomeGreeting(studentWelcomeId))
    recordStudentDashboardVisit(studentWelcomeId)
  }, [loading, studentWelcomeId])

  useEffect(() => {
    if (!profileMenuOpen) return undefined

    const closeOnOutsideClick = (event) => {
      if (!profileMenuRef.current?.contains(event.target)) setProfileMenuOpen(false)
    }
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') setProfileMenuOpen(false)
    }

    document.addEventListener('pointerdown', closeOnOutsideClick)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsideClick)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [profileMenuOpen])

  useEffect(() => {
    const refreshProgress = () => {
      invalidateStudentLearningPageCaches()
      setLearningSummaryRefresh((refresh) => refresh + 1)
    }
    window.addEventListener(STUDENT_LEARNING_PROGRESS_UPDATED_EVENT, refreshProgress)
    return () => window.removeEventListener(STUDENT_LEARNING_PROGRESS_UPDATED_EVENT, refreshProgress)
  }, [])

  useEffect(() => {
    setProfileMenuOpen(false)
  }, [location.pathname])

  useEffect(() => {
    if (loading) return undefined
    const controller = new AbortController()
    setLearningSummaryLoading(true)
    fetchStudentLearningSummary(onLogout, controller.signal)
      .then((summary) => {
        if (!controller.signal.aborted) {
          setLearningSummary(summary)
          setLearningSummaryError('')
        }
      })
      .catch((summaryError) => {
        if (!controller.signal.aborted) {
          setLearningSummary(emptyLearningSummary)
          setLearningSummaryError(summaryError instanceof Error
            ? summaryError.message
            : 'Learning statistics could not be loaded.')
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLearningSummaryLoading(false)
      })
    return () => controller.abort()
  }, [loading, user?.id, onLogout, learningSummaryRefresh])

  useEffect(() => {
    window.scrollTo(0, 0)
    document.querySelector('.student-main')?.scrollTo(0, 0)
  }, [location.pathname])

  useEffect(() => {
    if (!isCourseLearningPage) {
      setCourseLearningTitle('')
      setCourseContentSearch('')
      setCourseBookmarked(false)
    }
  }, [isCourseLearningPage])

  useEffect(() => {
    if (!sidebarOpen) {
      if (sidebarTimerRef.current) {
        clearTimeout(sidebarTimerRef.current)
        sidebarTimerRef.current = null
      }
      return undefined
    }

    function closeOnEscape(event) {
      if (event.key === 'Escape') setSidebarOpen(false)
    }

    // Auto-collapse sidebar after 6 seconds of inactivity
    sidebarTimerRef.current = setTimeout(() => {
      setSidebarOpen(false)
    }, 6000)

    window.addEventListener('keydown', closeOnEscape)
    return () => {
      window.removeEventListener('keydown', closeOnEscape)
      if (sidebarTimerRef.current) {
        clearTimeout(sidebarTimerRef.current)
        sidebarTimerRef.current = null
      }
    }
  }, [sidebarOpen])

  function handleSidebarInteraction() {
    if (!sidebarOpen) return
    if (sidebarTimerRef.current) {
      clearTimeout(sidebarTimerRef.current)
    }
    sidebarTimerRef.current = setTimeout(() => {
      setSidebarOpen(false)
    }, 6000)
  }

  function navigateTo(path) {
    navigate(path)
  }

  function handleMyProfileClick(event) {
    if (event) {
      event.preventDefault()
      event.stopPropagation()
    }
    setProfileMenuOpen(false)
    navigate('/student/profile')
  }

  function handleLogoutClick(event) {
    if (event) {
      event.preventDefault()
      event.stopPropagation()
    }
    setProfileMenuOpen(false)
    onLogout()
  }

  function refreshLearningSummary() {
    invalidateStudentLearningPageCaches()
    setLearningSummaryRefresh((refresh) => refresh + 1)
    window.dispatchEvent(new Event(STUDENT_LEARNING_PROGRESS_UPDATED_EVENT))
  }

  return (
    <div className={`student-dashboard${sidebarOpen ? ' is-sidebar-open' : ''}${isCourseLearningPage ? ' is-course-learning' : ''}${isResultsPage ? ' is-results-page' : ''}`}>
      <aside
        id="student-navigation"
        className={`student-sidebar${sidebarOpen ? ' is-open' : ''}`}
        aria-label="Student navigation"
        aria-hidden={!sidebarOpen}
        inert={!sidebarOpen}
        onClick={handleSidebarInteraction}
        onPointerDown={handleSidebarInteraction}
        onKeyDown={handleSidebarInteraction}
      >
        {sidebarOpen && (
          <Link className="student-sidebar__brand" to="/student/dashboard" aria-label="aiHustle home">
            <img src="/logo.png" alt="aiHustle" className="student-brand__image" />
            <span className="student-sidebar__tagline">LEARN. BUILD. LEAD.</span>
          </Link>
        )}
        <p className="student-sidebar__label">LEARNING SPACE</p>
        <nav className="student-sidebar__nav">
          {visibleNavigation.map((item) => (
            <Link
              key={item.label}
              to={item.path}
              className={`student-sidebar__link${item.path === location.pathname ? ' is-active' : ''}`}
              aria-current={item.path === location.pathname ? 'page' : undefined}
              onClick={handleSidebarInteraction}
            >
              <Icon name={item.icon} size={18} />
              <span>{item.label}</span>
            </Link>
          ))}
        </nav>
      </aside>

      <main className="student-main" id="student-overview">
        <header className="student-topbar">
          <button
            className="student-icon-button student-menu-toggle"
            type="button"
            aria-label={sidebarOpen ? 'Close navigation' : 'Open navigation'}
            aria-expanded={sidebarOpen}
            aria-controls="student-navigation"
            onClick={() => setSidebarOpen((open) => !open)}
          >
            <Icon name="menu" />
          </button>
          <div className={`student-breadcrumb student-page-heading${isCourseLearningPage ? ' student-course-learning-topbar__identity' : ''}`}>
            {isCourseLearningPage ? (
              <strong>{courseLearningTitle || 'Course learning'}</strong>
            ) : (
              <>
                <Icon name={pageIcon} size={19} />
                <strong>{pageTitle}</strong>
              </>
            )}
          </div>
          {!sidebarOpen && (
            <Link
              className="student-brand"
              to="/student/dashboard"
              aria-label="aiHustle home"
              onClick={() => {
                if (location.pathname === '/student/dashboard') {
                  window.scrollTo(0, 0)
                  document.querySelector('.student-main')?.scrollTo(0, 0)
                }
              }}
            >
              <img src="/logo.png" alt="aiHustle" className="student-brand__image" />
            </Link>
          )}
          {isCourseLearningPage ? (
            <label className="student-search student-course-learning-topbar__search">
              <Icon name="search" size={17} />
              <input
                type="search"
                value={courseContentSearch}
                onChange={(event) => setCourseContentSearch(event.target.value)}
                placeholder="Search here..."
                aria-label="Search course content"
              />
            </label>
          ) : <StudentSearch onLogout={onLogout} navigateTo={navigateTo} />}
          {isCourseLearningPage && (
            <button
              className={`student-course-learning__bookmark student-course-learning-topbar__bookmark${courseBookmarked ? ' is-active' : ''}`}
              type="button"
              aria-label={courseBookmarked ? 'Remove course bookmark' : 'Bookmark course'}
              aria-pressed={courseBookmarked}
              onClick={() => setCourseBookmarked((saved) => !saved)}
            >
              <Icon name="book" size={17} />
            </button>
          )}
          <div className="student-topbar__actions">
            <ThemeToggle isDark={isDark} onToggle={onToggleTheme} className="student-theme-toggle" />
            <StudentNotificationBell onLogout={onLogout} />
            <div className={`student-profile-menu${profileMenuOpen ? ' is-open' : ''}`} ref={profileMenuRef}>
              <button
                className="student-profile-trigger"
                type="button"
                aria-haspopup="menu"
                aria-expanded={profileMenuOpen}
                aria-controls="student-profile-dropdown"
                onClick={() => setProfileMenuOpen((isOpen) => !isOpen)}
              >
                <span className="student-avatar">{initials}</span>
                <span className="student-profile-trigger__copy">
                  <strong>{user?.fullName || 'Student'}</strong><small>Student</small>
                </span>
              </button>
              {profileMenuOpen && (
                <div className="student-profile-dropdown" id="student-profile-dropdown" role="menu">
                  <strong>{user?.fullName || 'Student'}</strong>
                  <span className="student-profile-dropdown__email">{user?.email || 'Email unavailable'}</span>
                  <button
                    type="button"
                    role="menuitem"
                    className="student-profile-dropdown__profile-btn"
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
                    className="student-profile-dropdown__logout"
                    onClick={handleLogoutClick}
                  >
                    Logout
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        <div className="student-content">
          {loading ? (
            <section className="student-state-card" aria-live="polite">
              <span className="student-loader" />
              <h1>Preparing your learning space</h1>
              <p>Verifying your student account...</p>
            </section>
          ) : error ? (
            <section className="student-state-card student-state-card--error" role="alert">
              <span className="student-state-card__icon"><Icon name="lock" size={22} /></span>
              <h1>We couldn’t verify your session</h1>
              <p>{error}</p>
              <div><button className="student-button" type="button" onClick={onRetry}>Try again</button>
                <button className="student-button student-button--quiet" type="button" onClick={onLogout}>Return to login</button></div>
            </section>
          ) : (
            <Routes>
              <Route path="/student/dashboard" element={
                <>
              <section className="student-welcome">
                <div className="student-welcome__copy">
                  <span className="student-eyebrow"><span /> YOUR LEARNING SPACE</span>
                  <h1>{welcomeGreeting}, {firstName}!</h1>
                  <p>Continue learning, achieve your goals and track your progress.</p>
                  <span className="student-welcome__today"><Icon name="spark" size={16} /> A little progress adds up.</span>
                </div>
                <LearningIllustration />
              </section>

              {learningSummaryError && (
                <p className="student-courses__message is-error" role="alert">{learningSummaryError}</p>
              )}
              <section className="student-stats" aria-label="Student statistics">
                {stats.map((stat) => (
                  <article className="student-stat" key={stat.label}>
                    <span className={`student-stat__icon is-${stat.tone}`}><Icon name={stat.icon} size={19} /></span>
                    <span className="student-stat__label">{stat.label}</span>
                    <strong className="student-stat__value" aria-label={`${learningSummary[stat.value]} ${stat.label.toLowerCase()}`}>
                      {learningSummary[stat.value]}
                    </strong>
                    <small>{learningSummaryLoading ? 'Updating your learning data…' : stat.caption}</small>
                  </article>
                ))}
              </section>

              <section className="student-panel student-progress-panel" aria-labelledby="student-progress-title">
                <div className="student-section-heading">
                  <div><span className="student-eyebrow">YOUR JOURNEY</span><h2 id="student-progress-title">My learning progress</h2></div>
                  <span className="student-data-note">
                    {learningSummaryLoading ? 'Updating progress…' : `${learningSummary.totalLessons} lessons across enrolled courses`}
                  </span>
                </div>
                <div className="student-progress-layout">
                  <div
                    className="student-donut"
                    role="img"
                    aria-label={`Overall learning completion ${completionPercentage}%`}
                    style={{ background: `conic-gradient(#5d9a83 ${completionPercentage}%, #dedfd5 ${completionPercentage}% 100%)` }}
                  >
                    <div><strong>{completionPercentage}%</strong><span>OVERALL</span></div>
                  </div>
                  <div className="student-lesson-counts">
                    {[
                      ['Completed lessons', 'completedLessons', 'mint'],
                      ['Lessons in progress', 'inProgressLessons', 'gold'],
                      ['Lessons not started', 'notStartedLessons', 'gray'],
                    ].map(([label, value, tone]) => (
                      <div className="student-lesson-count" key={label}>
                        <span className={`student-lesson-count__dot is-${tone}`} />
                        <span>{label}</span>
                        <strong>{learningSummary[value]}</strong>
                      </div>
                    ))}
                    <p>Counts update as you start and complete lessons.</p>
                  </div>
                </div>
              </section>

              <section className="student-categories" aria-labelledby="student-categories-title">
                <h2 id="student-categories-title">Explore categories</h2>
                <div className="student-categories__list">
                  {exploreCategories.map((category) => (
                    <button
                      className={`student-category student-category-link${selectedCourseCategory === category.label ? ' is-selected' : ''}`}
                      key={category.label}
                      type="button"
                      aria-pressed={selectedCourseCategory === category.label}
                      onClick={() => setSelectedCourseCategory((current) => (
                        current === category.label ? '' : category.label
                      ))}
                    >
                      <Icon name={category.icon} size={19} />
                      {category.label}
                    </button>
                  ))}
                </div>
              </section>

              <section className="student-panel student-dashboard-my-courses" aria-labelledby="student-courses-eyebrow">
                <div className="student-section-heading">
                  <div><span className="student-eyebrow" id="student-courses-eyebrow">PICK UP WHERE YOU LEFT OFF</span></div>
                  <div className="student-dashboard-courses__actions">
                    {selectedCourseCategory && (
                      <button
                        className="student-section-link"
                        type="button"
                        onClick={() => setSelectedCourseCategory('')}
                      >
                        Clear filter
                      </button>
                    )}
                    <Link className="student-section-link" to="/student/courses">View all</Link>
                  </div>
                </div>
                <StudentDashboardCourses
                  onLogout={onLogout}
                  selectedCategory={selectedCourseCategory}
                />
              </section>

              <StudentAvailableCourses
                user={user}
                onLogout={onLogout}
                onLearningDataChanged={refreshLearningSummary}
                onCategoriesLoaded={setPublishedCourseCategories}
                selectedCategory={selectedCourseCategory}
              />

              <div className="student-two-column">
                <section className="student-panel" aria-labelledby="student-assignments-title">
                  <div className="student-section-heading">
                    <div><span className="student-eyebrow">STAY ON TRACK</span><h2 id="student-assignments-title">Upcoming assignments</h2></div>
                    <Link className="student-section-link student-section-link--muted" to="/student/assignments">View all</Link>
                  </div>
                  <StudentDashboardUpcomingAssignments onLogout={onLogout} />
                </section>
                <section className="student-panel student-announcements" aria-labelledby="student-announcements-title">
                  <div className="student-section-heading">
                    <div><span className="student-eyebrow">FROM YOUR LEARNING COMMUNITY</span><h2 id="student-announcements-title">Announcements</h2></div>
                    <Link className="student-section-link student-section-link--muted" to="/student/announcements">
                      Updates <Icon name="arrow" size={15} />
                    </Link>
                  </div>
                  <NotificationFeed role="student" onLogout={onLogout} />
                </section>
              </div>

              <StudentLearningActivityPanel
                onLogout={onLogout}
                studentId={user?.id}
                learningStreak={learningSummary.learningStreak}
                streakLoading={learningSummaryLoading || Boolean(learningSummaryError)}
              />

              <section className="student-tools" aria-labelledby="student-tools-title">
                <div className="student-section-heading">
                  <div><span className="student-eyebrow">MORE FOR YOUR JOURNEY</span><h2 id="student-tools-title">Student tools</h2></div>
                </div>
                <div className="student-tools-grid">
                  {tools.map((tool) => (
                    <Link className="student-tool-card" id={tool.id} key={tool.id} to={tool.path}>
                      <span className="student-tool-card__icon"><Icon name={tool.icon} size={19} /></span>
                      <span className="student-tool-card__copy">
                        <h3>{tool.title}</h3>
                        <p>{tool.description}</p>
                      </span>
                      <span className="student-tool-card__arrow" aria-hidden="true"><Icon name="arrow" size={18} /></span>
                    </Link>
                  ))}
                </div>
              </section>
              <footer className="student-footer"><span>Made for curious minds</span><span>Keep going, one lesson at a time.</span></footer>
                </>
              } />
              <Route path="/student/course/:courseId/learn" element={
                <StudentCourseLearningPage
                  onLogout={onLogout}
                  onLearningDataChanged={refreshLearningSummary}
                  onCourseTitleChange={setCourseLearningTitle}
                  contentSearch={courseContentSearch}
                />
              } />
              <Route path="/student/course/:courseId" element={
                <StudentCourseDetailsPage user={user} onLogout={onLogout} onLearningDataChanged={refreshLearningSummary} />
              } />
              <Route path="/student/courses" element={<StudentCourses user={user} onLogout={onLogout} />} />
              <Route path="/student/assignments" element={
                <StudentAssignmentsPage onLogout={onLogout} onLearningDataChanged={refreshLearningSummary} />
              } />
              <Route path="/student/results" element={
                <StudentResultsPage onLogout={onLogout} />
              } />
              <Route path="/student/resources" element={
                <StudentResourcesPage onLogout={onLogout} />
              } />
              <Route path="/student/certificates" element={
                <StudentCertificatesPage onLogout={onLogout} />
              } />
              <Route
                path="/student/referrals"
                element={user?.studentType === 'independent'
                  ? <StudentReferrals onLogout={onLogout} />
                  : <Navigate to="/student/dashboard" replace />}
              />
              <Route path="/student/profile" element={<StudentProfile user={user} onLogout={onLogout} onAccountUpdated={onAccountUpdated} />} />
              <Route path="/student/purchases" element={<StudentPurchases />} />
              <Route path="/student/achievements" element={<StudentAchievements onLogout={onLogout} />} />
              <Route path="/student/learning-activity" element={<StudentLearningActivity onLogout={onLogout} user={user} />} />
              <Route path="/student/updates" element={<StudentUpdates />} />
              <Route path="/student/settings" element={
                <StudentRoutePage eyebrow="PREFERENCES" title="Settings">
                  <SettingsPage
                    user={user}
                    onAccountUpdated={onAccountUpdated}
                    themePreference={themePreference}
                    onSetTheme={onSetTheme}
                    onLogout={onLogout}
                  />
                </StudentRoutePage>
              } />
              <Route path="/student/help" element={<HelpCenterHome />} />
              <Route path="/student/help/email" element={<EmailSupportPage user={user} />} />
              <Route path="/student/help/complaint" element={<SubmitComplaintPage />} />
              <Route path="/student/help/submit-ticket" element={<SubmitSupportTicketPage />} />
              <Route path="/student/help/feedback" element={<FeedbackPage />} />
              <Route path="/student/help/faqs" element={<SupportFaqPage />} />
              <Route path="/student/help/requests" element={<SupportRequestsPage />} />
              <Route path="/student/help/requests/:ticketId" element={<SupportTicketDetailPage />} />
              <Route path="/student/announcements" element={
                <StudentNotificationsPage onLogout={onLogout} />
              } />
              <Route path="/student/study-companion" element={
                <StudentRoutePage eyebrow="A HELPFUL STUDY SPACE" title="AI Study Companion">
                  <EmptyState icon="spark" title="Study Companion is not connected" description="Topic explanations, lesson summaries and practice questions are planned for a future release." />
                </StudentRoutePage>
              } />
              <Route path="*" element={<Navigate to="/student/dashboard" replace />} />
            </Routes>
          )}
        </div>
      </main>
    </div>
  )
}




export default StudentDashboard
