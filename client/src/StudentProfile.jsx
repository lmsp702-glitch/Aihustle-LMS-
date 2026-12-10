import React, { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { API_BASE_URL } from './api-base-url.js'
import { fetchWithAuth, isInvalidSessionResponse } from './auth-session.js'
import { useStudentLanguage } from './i18n/StudentLanguageContext.jsx'
import './StudentProfile.css'

function ProfileIcon({ name, size = 16 }) {
  const iconPaths = {
    user: <><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></>,
    edit: <><path d="m4 20 4.5-1 10-10a2.1 2.1 0 0 0-3-3l-10 10L4 20Z" /><path d="m14 7 3 3" /></>,
    download: <><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="m7 10 5 5 5-5M12 15V3" /></>,
    trash: <><path d="M3 6h18m-2 0v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6m3 0V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" /></>,
    plus: <><path d="M12 5v14M5 12h14" /></>,
    check: <><path d="M20 6 9 17l-5-5" /></>,
    x: <><path d="M18 6 6 18M6 6l12 12" /></>,
    award: <><circle cx="12" cy="8" r="5" /><path d="m8.5 12-1 9 4.5-2.5 4.5 2.5-1-9" /></>,
    book: <><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v16H6.5A2.5 2.5 0 0 0 4 21.5z" /><path d="M4 5.5v16M8 7h8m-8 4h8" /></>,
    code: <><path d="m8 7-5 5 5 5m8-10 5 5-5 5m-3-12-2 14" /></>,
    briefcase: <><rect x="3" y="7" width="18" height="14" rx="2" /><path d="M8 7V4h8v3m-13 5h18m-11 0v2h4v-2" /></>,
    graduation: <><path d="M22 10v6M2 10l10-5 10 5-10 5z" /><path d="M6 12v5c3 3 9 3 12 0v-5" /></>,
    link: <><path d="M10 13a5 5 0 0 0 7.1 0l2-2a5 5 0 0 0-7.1-7.1l-1.1 1.1" /><path d="M14 11a5 5 0 0 0-7.1 0l-2 2A5 5 0 0 0 12 20l1.1-1.1" /></>,
    globe: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a15 15 0 0 1 0 18M12 3a15 15 0 0 0 0 18" /></>,
    pin: <><path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z" /><circle cx="12" cy="10" r="2.5" /></>,
    mail: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m3 7 9 6 9-6" /></>,
    layers: <><path d="m12 3 9 5-9 5-9-5 9-5Z" /><path d="m3 12 9 5 9-5M3 16l9 5 9-5" /></>,
    tag: <><path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8Z" /><circle cx="7.5" cy="7.5" r="1" /></>,
    activity: <><path d="M3 12h4l3-8 4 16 3-8h4" /></>,
    settings: <><path d="M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8Z" /><path d="m19.4 15 .1.1 1.4 1.1-1.4 2.4-1.7-.6a8 8 0 0 1-1.6.9l-.3 1.8h-2.8l-.3-1.8a8 8 0 0 1-1.6-.9l-1.7.6-1.4-2.4 1.4-1.1a7 7 0 0 1 0-1.9l-1.4-1.1 1.4-2.4 1.7.6a8 8 0 0 1 1.6-.9l.3-1.8h2.8l.3 1.8a8 8 0 0 1 1.6.9l1.7-.6 1.4 2.4-1.4 1.1a7 7 0 0 1-.1 1.8Z" /></>,
    github: <><path d="M9 19c-5 1.5-5-2.5-7-3m14 6v-3.87a3.37 3.37 0 0 0-.94-2.61c3.14-.35 6.44-1.54 6.44-7A5.44 5.44 0 0 0 20 4.77 5.07 5.07 0 0 0 19.91 1S18.73.65 16 2.48a13.38 13.38 0 0 0-7 0C6.27.65 5.09 1 5.09 1A5.07 5.07 0 0 0 5 4.77a5.44 5.44 0 0 0-1.5 3.78c0 5.42 3.3 6.61 6.44 7A3.37 3.37 0 0 0 9 18.13V22" /></>,
    external: <><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6m4-3h6v6m-11 5L21 3" /></>,
    camera: <><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" /><circle cx="12" cy="13" r="4" /></>,
    spark: <><path d="m12 2 1.7 6.3L20 10l-6.3 1.7L12 18l-1.7-6.3L4 10l6.3-1.7z" /><path d="m19 15 .8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" /></>,
    chart: <><path d="M4 19V5m0 14h17" /><path d="m7 15 4-4 3 2 5-6m-4 0h4v4" /></>,
  }

  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {iconPaths[name] || iconPaths.spark}
    </svg>
  )
}

const SKILL_CATEGORIES = [
  'Programming Languages',
  'Frontend Development',
  'Backend Development',
  'Databases',
  'Frameworks & Libraries',
  'Tools & Technologies',
  'Other Technical Skills',
]

const PROFICIENCY_LEVELS = ['Beginner', 'Intermediate', 'Advanced']

const EMPLOYMENT_TYPES = [
  'Internship',
  'Work experience',
  'Freelance work',
  'Leadership',
  'Volunteering',
  'Other',
]

function ensureSafeUrl(url) {
  if (!url || typeof url !== 'string') return ''
  const trimmed = url.trim()
  if (!trimmed) return ''
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  return `https://${trimmed}`
}

export default function StudentProfile({ user, onLogout, onAccountUpdated }) {
  const { t, formatDate, formatNumber } = useStudentLanguage()
  const [profileData, setProfileData] = useState(null)
  const [accountData, setAccountData] = useState(null)
  const [platformCerts, setPlatformCerts] = useState([])
  const [enrollments, setEnrollments] = useState([])
  const [completion, setCompletion] = useState({ percentage: 0, steps: [], suggestions: [] })
  const [learningSummary, setLearningSummary] = useState(null)
  const [activeTab, setActiveTab] = useState('overview')
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState('')
  const [statusMessage, setStatusMessage] = useState('')
  const [isDownloadingResume, setIsDownloadingResume] = useState(false)
  const [isUploadingAvatar, setIsUploadingAvatar] = useState(false)
  const [showSuggestions, setShowSuggestions] = useState(false)
  const [showAllSkills, setShowAllSkills] = useState(false)

  // Modals state
  const [activeModal, setActiveModal] = useState(null)
  const [editingItem, setEditingItem] = useState(null)
  const fileInputRef = useRef(null)

  function getAuth() {
    try {
      const savedAuth = sessionStorage.getItem('lms.auth')
      return savedAuth ? JSON.parse(savedAuth) : null
    } catch {
      return null
    }
  }

  async function loadProfile() {
    const auth = getAuth()
    if (!auth?.token) {
      onLogout()
      return
    }

    try {
      setIsLoading(true)
      setError('')
      const [profileRes, summaryRes] = await Promise.all([
        fetchWithAuth(`${API_BASE_URL}/student/profile`, {
          headers: { Authorization: `Bearer ${auth.token}` },
        }, API_BASE_URL, auth.token),
        fetchWithAuth(`${API_BASE_URL}/learning/summary`, {
          headers: { Authorization: `Bearer ${auth.token}` },
        }, API_BASE_URL, auth.token).catch(() => null),
      ])

      const profileJson = await profileRes.json()
      if (isInvalidSessionResponse(profileRes, profileJson)) {
        onLogout()
        return
      }

      if (!profileRes.ok) {
        throw new Error(profileJson.message || t('profile.loadError'))
      }

      setProfileData(profileJson.profile || {})
      setAccountData(profileJson.account || {})
      setPlatformCerts(profileJson.platformCertificates || [])
      setEnrollments(profileJson.enrollments || [])
      setCompletion(profileJson.completion || { percentage: 0, steps: [], suggestions: [] })

      if (summaryRes?.ok) {
        const summaryJson = await summaryRes.json()
        setLearningSummary(summaryJson.summary || null)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('profile.loadError'))
    } finally {
      setIsLoading(false)
    }
  }

  useEffect(() => {
    loadProfile()
  }, [])

  async function handleAvatarUpload(event) {
    const file = event.target.files?.[0]
    if (!file) return

    const auth = getAuth()
    if (!auth?.token) return onLogout()

    const formData = new FormData()
    formData.append('avatar', file)

    try {
      setIsUploadingAvatar(true)
      const response = await fetchWithAuth(`${API_BASE_URL}/student/profile/avatar`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${auth.token}` },
        body: formData,
      }, API_BASE_URL, auth.token)
      const result = await response.json()
      if (!response.ok) throw new Error(result.message || t('profile.avatarUploadError'))

      setAccountData((prev) => ({ ...prev, avatarUrl: result.avatarUrl }))
      if (onAccountUpdated) {
        onAccountUpdated({ ...user, avatarUrl: result.avatarUrl })
      }
      setStatusMessage(t('profile.avatarUpdated'))
      setTimeout(() => setStatusMessage(''), 3000)
      loadProfile()
    } catch (uploadErr) {
      setError(uploadErr instanceof Error ? uploadErr.message : t('profile.avatarUploadFailed'))
    } finally {
      setIsUploadingAvatar(false)
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  async function handleAvatarDelete() {
    const auth = getAuth()
    if (!auth?.token) return onLogout()

    try {
      setIsUploadingAvatar(true)
      const response = await fetchWithAuth(`${API_BASE_URL}/student/profile/avatar`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${auth.token}` },
      }, API_BASE_URL, auth.token)
      const result = await response.json()
      if (!response.ok) throw new Error(result.message || t('profile.avatarRemoveError'))

      setAccountData((prev) => ({ ...prev, avatarUrl: '' }))
      if (onAccountUpdated) {
        onAccountUpdated({ ...user, avatarUrl: '' })
      }
      setStatusMessage(t('profile.avatarRemoved'))
      setTimeout(() => setStatusMessage(''), 3000)
      loadProfile()
    } catch (delErr) {
      setError(delErr instanceof Error ? delErr.message : t('profile.avatarRemoveFailed'))
    } finally {
      setIsUploadingAvatar(false)
    }
  }

  async function handleDownloadResume() {
    const auth = getAuth()
    if (!auth?.token) return onLogout()

    try {
      setIsDownloadingResume(true)
      const response = await fetchWithAuth(`${API_BASE_URL}/student/profile/resume`, {
        headers: { Authorization: `Bearer ${auth.token}` },
      }, API_BASE_URL, auth.token)

      if (!response.ok) {
        const errorJson = await response.json().catch(() => ({}))
        throw new Error(errorJson.message || t('profile.resumeError'))
      }

      const blob = await response.blob()
      const url = window.URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${(accountData?.fullName || user?.fullName || 'Student').replace(/[^a-zA-Z0-9_-]/g, '_')}_Resume.pdf`
      document.body.appendChild(a)
      a.click()
      window.URL.revokeObjectURL(url)
      document.body.removeChild(a)
      setStatusMessage(t('profile.resumeDownloaded'))
      setTimeout(() => setStatusMessage(''), 3000)
    } catch (resumeErr) {
      setError(resumeErr instanceof Error ? resumeErr.message : t('profile.resumeFailed'))
    } finally {
      setIsDownloadingResume(false)
    }
  }

  async function saveProfilePatch(patch) {
    const auth = getAuth()
    if (!auth?.token) return onLogout()

    try {
      const response = await fetchWithAuth(`${API_BASE_URL}/student/profile`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${auth.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(patch),
      }, API_BASE_URL, auth.token)

      const result = await response.json()
      if (!response.ok) throw new Error(result.message || t('profile.updateError'))

      setProfileData(result.profile)
      if (result.account) {
        setAccountData(result.account)
        if (onAccountUpdated) {
          onAccountUpdated({ ...user, ...result.account })
        }
      }
      if (result.completion) setCompletion(result.completion)
      setActiveModal(null)
      setEditingItem(null)
      setStatusMessage(t('profile.profileUpdated'))
      setTimeout(() => setStatusMessage(''), 3000)
    } catch (patchErr) {
      setError(patchErr instanceof Error ? patchErr.message : t('profile.updateFailed'))
    }
  }

  // Skills CRUD
  function handleSaveSkill(skill) {
    const existingSkills = profileData?.skills || []
    let updated = []
    if (editingItem?._id) {
      updated = existingSkills.map((s) => (s._id === editingItem._id ? { ...s, ...skill } : s))
    } else {
      updated = [...existingSkills, skill]
    }
    saveProfilePatch({ skills: updated })
  }

  function handleDeleteSkill(skillId) {
    const updated = (profileData?.skills || []).filter((s) => s._id !== skillId)
    saveProfilePatch({ skills: updated })
  }

  // Projects CRUD
  function handleSaveProject(project) {
    const existing = profileData?.projects || []
    let updated = []
    if (editingItem?._id) {
      updated = existing.map((p) => (p._id === editingItem._id ? { ...p, ...project } : p))
    } else {
      updated = [...existing, project]
    }
    saveProfilePatch({ projects: updated })
  }

  function handleDeleteProject(projectId) {
    const updated = (profileData?.projects || []).filter((p) => p._id !== projectId)
    saveProfilePatch({ projects: updated })
  }

  // Experience CRUD
  function handleSaveExperience(exp) {
    const existing = profileData?.experience || []
    let updated = []
    if (editingItem?._id) {
      updated = existing.map((e) => (e._id === editingItem._id ? { ...e, ...exp } : e))
    } else {
      updated = [...existing, exp]
    }
    saveProfilePatch({ experience: updated })
  }

  function handleDeleteExperience(expId) {
    const updated = (profileData?.experience || []).filter((e) => e._id !== expId)
    saveProfilePatch({ experience: updated })
  }

  // Education CRUD
  function handleSaveEducation(edu) {
    const existing = profileData?.education || []
    let updated = []
    if (editingItem?._id) {
      updated = existing.map((e) => (e._id === editingItem._id ? { ...e, ...edu } : e))
    } else {
      updated = [...existing, edu]
    }
    saveProfilePatch({ education: updated })
  }

  function handleDeleteEducation(eduId) {
    const updated = (profileData?.education || []).filter((e) => e._id !== eduId)
    saveProfilePatch({ education: updated })
  }

  // External Certifications CRUD
  function handleSaveExternalCert(cert) {
    const existing = profileData?.externalCertifications || []
    let updated = []
    if (editingItem?._id) {
      updated = existing.map((c) => (c._id === editingItem._id ? { ...c, ...cert } : c))
    } else {
      updated = [...existing, cert]
    }
    saveProfilePatch({ externalCertifications: updated })
  }

  function handleDeleteExternalCert(certId) {
    const updated = (profileData?.externalCertifications || []).filter((c) => c._id !== certId)
    saveProfilePatch({ externalCertifications: updated })
  }

  const currentUser = accountData || user
  const fullName = currentUser?.fullName || t('common.student')
  const initials = fullName.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase() || 'S'
  const avatarUrl = currentUser?.avatarUrl || ''
  const headline = profileData?.headline || currentUser?.headline || ''
  const bio = profileData?.bio || currentUser?.bio || ''
  const location = profileData?.location || currentUser?.location || ''
  const phone = profileData?.phone || currentUser?.phone || ''
  const collegeName = currentUser?.collegeName || null
  const department = currentUser?.department || null
  const batch = currentUser?.batch || null

  const enrolledCount = learningSummary?.enrolledCourses ?? enrollments.length
  const completedCount = learningSummary?.completedCourses ?? enrollments.filter((e) => e.status === 'completed').length
  const inProgressCount = enrollments.filter((e) => e.status === 'active').length
  const streakDays = learningSummary?.learningStreak ?? 0
  const progressPercent = learningSummary?.completionPercentage ?? 0
  const completedLessons = learningSummary?.completedLessons ?? 0
  const inProgressLessons = learningSummary?.inProgressLessons ?? 0
  const notStartedLessons = learningSummary?.notStartedLessons ?? 0
  const skills = profileData?.skills || []
  const learningInterests = Array.isArray(profileData?.careerInterests?.interestedTechnologies)
    ? profileData.careerInterests.interestedTechnologies
    : []
  const visibleSkills = showAllSkills ? skills : skills.slice(0, 6)
  const lessonProgress = Math.min(100, Math.max(0, Number(progressPercent) || 0))

  if (isLoading && !profileData) {
    return (
      <div className="student-state-card" aria-live="polite">
        <span className="student-spinner" aria-hidden="true" />
        <p>{t('profile.loading')}</p>
      </div>
    )
  }

  return (
    <div className="student-portfolio-page">
      {statusMessage && (
        <div className="student-profile-alert is-success" role="status">
          <ProfileIcon name="check" size={16} /> {statusMessage}
        </div>
      )}
      {error && (
        <div className="student-profile-alert is-error" role="alert">
          <ProfileIcon name="x" size={16} /> {error}
        </div>
      )}

      <section className="student-overview-hero" aria-label={t('profile.heroAria')}>
        <div className="student-overview-hero__identity">
          <div className="student-overview-avatar-wrap">
            <div className="student-overview-avatar">
              {avatarUrl ? <img src={avatarUrl} alt={fullName} /> : <span>{initials}</span>}
            </div>
            <button
              type="button"
              className="student-overview-avatar__camera"
              onClick={() => fileInputRef.current?.click()}
              disabled={isUploadingAvatar}
              aria-label={isUploadingAvatar ? t('profile.uploadingPhotoAria') : t('profile.changePhotoAria')}
            >
              <ProfileIcon name="camera" size={17} />
            </button>
            <input
              type="file"
              ref={fileInputRef}
              accept="image/*"
              hidden
              onChange={handleAvatarUpload}
              disabled={isUploadingAvatar}
            />
          </div>

          <div className="student-overview-hero__details">
            <h1>{fullName}</h1>
            <p className="student-overview-hero__role">{t('common.student')}</p>
            <div className="student-overview-hero__contacts">
              {location && <span><ProfileIcon name="pin" size={17} />{location}</span>}
              {currentUser?.email && <span><ProfileIcon name="mail" size={17} />{currentUser.email}</span>}
            </div>
          </div>
        </div>

        <svg className="student-overview-hero__art" viewBox="0 0 240 150" aria-hidden="true">
          <ellipse cx="123" cy="127" rx="98" ry="13" fill="#d9e8d9" opacity=".6" />
          <circle cx="69" cy="59" r="26" fill="#ffe5a0" opacity=".72" />
          <path d="M37 118c9-22 26-28 45-22 8-24 47-28 59-5 24-10 48 4 52 27Z" fill="#e1eedc" opacity=".85" />
          <path d="m122 44 47 17-47 18-47-18 47-17Z" fill="#5b9e82" />
          <path d="M91 67v18c18 12 44 12 62 0V67l-31 12-31-12Z" fill="#79b392" />
          <path d="M166 61v25" stroke="#38795f" strokeWidth="3" />
          <circle cx="166" cy="89" r="4" fill="#e5b646" />
          <path d="M82 97h76l-7 11H89l-7-11Z" fill="#f3c448" />
          <path d="M89 92h66l-6 10H95l-6-10Z" fill="#fffdf5" stroke="#e6bd52" strokeWidth="2" />
          <path d="M75 111h92l-8 12H83l-8-12Z" fill="#e6b943" />
          <path d="M83 106h76l-6 10H89l-6-10Z" fill="#fffdf5" stroke="#e6bd52" strokeWidth="2" />
          <path d="m194 29 3 8 8 3-8 3-3 8-3-8-8-3 8-3 3-8Zm-24 18 2 5 5 2-5 2-2 5-2-5-5-2 5-2 2-5Z" fill="#f3ca5f" />
        </svg>

        <button
          type="button"
          className="student-overview-edit-btn"
          onClick={() => setActiveModal('editBasic')}
        >
          <ProfileIcon name="edit" size={16} /> {t('profile.editProfile')}
        </button>
      </section>

      {/* Tabs Navigation */}
      <nav className="student-portfolio-nav" aria-label={t('profile.tabsAria')}>
        <button
          type="button"
          className={`student-portfolio-tab${activeTab === 'overview' ? ' is-active' : ''}`}
          onClick={() => setActiveTab('overview')}
          aria-pressed={activeTab === 'overview'}
        >
          <ProfileIcon name="book" size={16} /> {t('profile.tabOverview')}
        </button>
        <button
          type="button"
          className={`student-portfolio-tab${activeTab === 'certifications' ? ' is-active' : ''}`}
          onClick={() => setActiveTab('certifications')}
          aria-pressed={activeTab === 'certifications'}
        >
          <ProfileIcon name="award" size={16} /> {t('profile.tabCertifications')}
        </button>
        <button
          type="button"
          className={`student-portfolio-tab${activeTab === 'activity' ? ' is-active' : ''}`}
          onClick={() => setActiveTab('activity')}
          aria-pressed={activeTab === 'activity'}
        >
          <ProfileIcon name="activity" size={16} /> {t('profile.tabActivity')}
        </button>
        <button
          type="button"
          className={`student-portfolio-tab${activeTab === 'account' ? ' is-active' : ''}`}
          onClick={() => setActiveTab('account')}
          aria-pressed={activeTab === 'account'}
        >
          <ProfileIcon name="settings" size={16} /> {t('profile.tabAccount')}
        </button>
      </nav>

      {/* Tab Panels */}
      <div className="student-portfolio-panel-grid">
        {/* TAB 1: PROFILE OVERVIEW */}
        {activeTab === 'overview' && (
          <>
            <div className="student-overview-grid">
              <section className="student-overview-card student-overview-card--about" aria-label={t('profile.aboutMeTitle')}>
                <header className="student-overview-card__header">
                  <div className="student-overview-card__title">
                    <span className="student-overview-card__icon"><ProfileIcon name="user" size={21} /></span>
                    <h2>{t('profile.aboutMeTitle')}</h2>
                  </div>
                  <button
                    type="button"
                    className="student-overview-card__edit"
                    onClick={() => setActiveModal('editBasic')}
                    aria-label={t('profile.editAboutMeAria')}
                  >
                    <ProfileIcon name="edit" size={17} />
                  </button>
                </header>
                <p className="student-overview-about">
                  {bio || t('profile.aboutMePlaceholder')}
                </p>
              </section>

              <section className="student-overview-card student-overview-card--skills" aria-label={t('profile.skillsTitle')}>
                <header className="student-overview-card__header">
                  <div className="student-overview-card__title">
                    <span className="student-overview-card__icon"><ProfileIcon name="layers" size={21} /></span>
                    <h2>{t('profile.skillsTitle')}</h2>
                  </div>
                  <button
                    type="button"
                    className="student-overview-add-btn"
                    onClick={() => {
                      setEditingItem(null)
                      setActiveModal('skill')
                    }}
                  >
                    <ProfileIcon name="plus" size={15} /> {t('profile.addSkill')}
                  </button>
                </header>
                {skills.length ? (
                  <div className="student-overview-skill-list">
                    {visibleSkills.map((skill) => (
                      <span className="student-overview-skill" key={skill._id || `${skill.name}-${skill.category}`}>
                        <button
                          type="button"
                          className="student-overview-skill__edit"
                          onClick={() => {
                            setEditingItem(skill)
                            setActiveModal('skill')
                          }}
                          title={t('profile.editSkillTitle', { name: skill.name })}
                        >
                          <span className="student-overview-skill__mark" aria-hidden="true">
                            {skill.name.slice(0, 2).toUpperCase()}
                          </span>
                          {skill.name}
                        </button>
                        <button
                          type="button"
                          className="student-overview-skill__remove"
                          onClick={() => handleDeleteSkill(skill._id)}
                          aria-label={t('profile.removeSkillAria', { name: skill.name })}
                        >
                          ×
                        </button>
                      </span>
                    ))}
                    {skills.length > 6 && (
                      <button
                        type="button"
                        className="student-overview-skill-more"
                        onClick={() => setShowAllSkills((value) => !value)}
                      >
                        {showAllSkills ? t('profile.showLess') : t('profile.moreCount', { count: formatNumber(skills.length - 6) })}
                      </button>
                    )}
                  </div>
                ) : (
                  <p className="student-overview-empty">{t('profile.skillsEmpty')}</p>
                )}
              </section>

              <section className="student-overview-card student-overview-card--summary" aria-label={t('profile.learningSummaryTitle')}>
                <header className="student-overview-card__header">
                  <div className="student-overview-card__title">
                    <span className="student-overview-card__icon"><ProfileIcon name="chart" size={21} /></span>
                    <h2>{t('profile.learningSummaryTitle')}</h2>
                  </div>
                </header>
                <div className="student-overview-summary">
                  <div
                    className="student-overview-donut"
                    style={{ background: `conic-gradient(#57a27e ${lessonProgress}%, #deded7 ${lessonProgress}% 100%)` }}
                    role="img"
                    aria-label={t('profile.overallProgressAria', { percentage: lessonProgress })}
                  >
                    <div className="student-overview-donut__center">
                      <strong>{lessonProgress}%</strong>
                      <span>{t('profile.overallProgress')}</span>
                    </div>
                  </div>
                  <ul className="student-overview-legend">
                    <li><span className="student-overview-legend__dot is-complete" />{t('progress.completedLessons')}<strong>{formatNumber(completedLessons)}</strong></li>
                    <li><span className="student-overview-legend__dot is-progress" />{t('progress.inProgressLessons')}<strong>{formatNumber(inProgressLessons)}</strong></li>
                    <li><span className="student-overview-legend__dot is-not-started" />{t('progress.notStartedLessons')}<strong>{formatNumber(notStartedLessons)}</strong></li>
                  </ul>
                </div>
              </section>

              <section className="student-overview-card student-overview-card--interests" aria-label={t('profile.interestsTitle')}>
                <header className="student-overview-card__header">
                  <div className="student-overview-card__title">
                    <span className="student-overview-card__icon"><ProfileIcon name="tag" size={21} /></span>
                    <h2>{t('profile.interestsTitle')}</h2>
                  </div>
                  <button
                    type="button"
                    className="student-overview-card__edit"
                    onClick={() => setActiveModal('careerSocial')}
                    aria-label={t('profile.editInterestsAria')}
                  >
                    <ProfileIcon name="edit" size={17} />
                  </button>
                </header>
                {learningInterests.length ? (
                  <div className="student-overview-interest-list">
                    {learningInterests.map((interest) => (
                      <span className="student-overview-interest" key={interest}>{interest}</span>
                    ))}
                  </div>
                ) : (
                  <p className="student-overview-empty">{t('profile.interestsEmpty')}</p>
                )}
              </section>
            </div>

            {/* Portfolio and experience */}
            <section className="student-portfolio-card" aria-label={t('profile.projectsTitle')}>
              <header className="student-portfolio-card__header">
                <div className="student-portfolio-card__header-left">
                  <ProfileIcon name="spark" size={20} />
                  <div>
                    <h3>{t('profile.projectsTitle')}</h3>
                    <p>{t('profile.projectsSubtitle')}</p>
                  </div>
                </div>
                <button
                  type="button"
                  className="student-portfolio-add-btn"
                  onClick={() => {
                    setEditingItem(null)
                    setActiveModal('project')
                  }}
                >
                  <ProfileIcon name="plus" size={14} /> {t('profile.addProject')}
                </button>
              </header>

              {(!profileData?.projects || profileData.projects.length === 0) ? (
                <div className="student-empty">
                  <span className="student-empty__icon"><ProfileIcon name="spark" size={22} /></span>
                  <h3>{t('profile.noProjectsTitle')}</h3>
                  <p>{t('profile.noProjectsDescription')}</p>
                </div>
              ) : (
                <div className="student-projects-grid">
                  {profileData.projects.map((proj) => (
                    <article className="student-project-card" key={proj._id || proj.title}>
                      <div className="student-project-card__top">
                        <div>
                          <h4>{proj.title}</h4>
                          {proj.role && <span className="student-project-card__role">{proj.role}</span>}
                        </div>
                        <div className="student-item-action-btns">
                          <button
                            type="button"
                            className="student-icon-action-btn"
                            onClick={() => {
                              setEditingItem(proj)
                              setActiveModal('project')
                            }}
                            title={t('profile.editProjectTitle')}
                          >
                            <ProfileIcon name="edit" size={14} />
                          </button>
                          <button
                            type="button"
                            className="student-icon-action-btn is-delete"
                            onClick={() => handleDeleteProject(proj._id)}
                            title={t('profile.deleteProjectTitle')}
                          >
                            <ProfileIcon name="trash" size={14} />
                          </button>
                        </div>
                      </div>

                      <p className="student-project-card__desc">{proj.description}</p>

                      {Array.isArray(proj.technologies) && proj.technologies.length > 0 && (
                        <div className="student-project-card__tags">
                          {proj.technologies.map((tech) => (
                            <span className="student-project-card__tag" key={tech}>{tech}</span>
                          ))}
                        </div>
                      )}

                      <footer className="student-project-card__footer">
                        <div className="student-project-card__links">
                          {proj.githubUrl && (
                            <a
                              href={ensureSafeUrl(proj.githubUrl)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="student-project-link"
                            >
                              <ProfileIcon name="github" size={14} /> {t('profile.githubLink')}
                            </a>
                          )}
                          {proj.liveUrl && (
                            <a
                              href={ensureSafeUrl(proj.liveUrl)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="student-project-link"
                            >
                              <ProfileIcon name="external" size={14} /> {t('profile.liveDemoLink')}
                            </a>
                          )}
                        </div>
                        {proj.completionDate && (
                          <small style={{ fontSize: '11px', color: 'var(--student-muted)' }}>
                            {proj.completionDate}
                          </small>
                        )}
                      </footer>
                    </article>
                  ))}
                </div>
              )}
            </section>

            {/* 3. Professional Experience */}
            <section className="student-portfolio-card" aria-label={t('profile.experienceTitle')}>
              <header className="student-portfolio-card__header">
                <div className="student-portfolio-card__header-left">
                  <ProfileIcon name="briefcase" size={20} />
                  <div>
                    <h3>{t('profile.experienceTitle')}</h3>
                    <p>{t('profile.experienceSubtitle')}</p>
                  </div>
                </div>
                <button
                  type="button"
                  className="student-portfolio-add-btn"
                  onClick={() => {
                    setEditingItem(null)
                    setActiveModal('experience')
                  }}
                >
                  <ProfileIcon name="plus" size={14} /> {t('profile.addExperience')}
                </button>
              </header>

              {(!profileData?.experience || profileData.experience.length === 0) ? (
                <div className="student-empty">
                  <span className="student-empty__icon"><ProfileIcon name="briefcase" size={22} /></span>
                  <h3>{t('profile.noExperienceTitle')}</h3>
                  <p>{t('profile.noExperienceDescription')}</p>
                </div>
              ) : (
                <div className="student-timeline-list">
                  {profileData.experience.map((exp) => (
                    <article className="student-timeline-item" key={exp._id || exp.position}>
                      <div className="student-timeline-item__top">
                        <div>
                          <h4 className="student-timeline-item__title">{exp.position}</h4>
                          <div className="student-timeline-item__org">{exp.organization}</div>
                        </div>
                        <div className="student-item-action-btns">
                          <button
                            type="button"
                            className="student-icon-action-btn"
                            onClick={() => {
                              setEditingItem(exp)
                              setActiveModal('experience')
                            }}
                            title={t('profile.editExperienceTitle')}
                          >
                            <ProfileIcon name="edit" size={14} />
                          </button>
                          <button
                            type="button"
                            className="student-icon-action-btn is-delete"
                            onClick={() => handleDeleteExperience(exp._id)}
                            title={t('profile.deleteExperienceTitle')}
                          >
                            <ProfileIcon name="trash" size={14} />
                          </button>
                        </div>
                      </div>

                      <div className="student-timeline-item__meta">
                        <span className="student-portfolio-pill">
                          {t(`profile.employmentTypes.${exp.employmentType}`, undefined, exp.employmentType)}
                        </span>
                        <span>
                          {exp.startDate} – {exp.isCurrent ? t('profile.present') : (exp.endDate || t('profile.present'))}
                        </span>
                      </div>

                      {exp.description && (
                        <p className="student-timeline-item__desc">{exp.description}</p>
                      )}
                    </article>
                  ))}
                </div>
              )}
            </section>

            {/* 4. Education */}
            <section className="student-portfolio-card" aria-label={t('profile.educationTitle')}>
              <header className="student-portfolio-card__header">
                <div className="student-portfolio-card__header-left">
                  <ProfileIcon name="graduation" size={20} />
                  <div>
                    <h3>{t('profile.educationTitle')}</h3>
                    <p>{t('profile.educationSubtitle')}</p>
                  </div>
                </div>
                <button
                  type="button"
                  className="student-portfolio-add-btn"
                  onClick={() => {
                    setEditingItem(null)
                    setActiveModal('education')
                  }}
                >
                  <ProfileIcon name="plus" size={14} /> {t('profile.addEducation')}
                </button>
              </header>

              {(!profileData?.education || profileData.education.length === 0) ? (
                <div className="student-empty">
                  <span className="student-empty__icon"><ProfileIcon name="graduation" size={22} /></span>
                  <h3>{t('profile.noEducationTitle')}</h3>
                  <p>{t('profile.noEducationDescription')}</p>
                </div>
              ) : (
                <div className="student-timeline-list">
                  {profileData.education.map((edu) => (
                    <article className="student-timeline-item" key={edu._id || edu.institution}>
                      <div className="student-timeline-item__top">
                        <div>
                          <h4 className="student-timeline-item__title">{edu.degree}</h4>
                          <div className="student-timeline-item__org">
                            {edu.institution}
                            {edu.fieldOfStudy ? ` · ${edu.fieldOfStudy}` : ''}
                          </div>
                        </div>
                        <div className="student-item-action-btns">
                          <button
                            type="button"
                            className="student-icon-action-btn"
                            onClick={() => {
                              setEditingItem(edu)
                              setActiveModal('education')
                            }}
                            title={t('profile.editEducationTitle')}
                          >
                            <ProfileIcon name="edit" size={14} />
                          </button>
                          <button
                            type="button"
                            className="student-icon-action-btn is-delete"
                            onClick={() => handleDeleteEducation(edu._id)}
                            title={t('profile.deleteEducationTitle')}
                          >
                            <ProfileIcon name="trash" size={14} />
                          </button>
                        </div>
                      </div>

                      <div className="student-timeline-item__meta">
                        <span>
                          {edu.startYear ? `${edu.startYear} – ` : ''}
                          {edu.isCurrent ? t('profile.currentlyStudying') : (edu.endYear || t('profile.present'))}
                        </span>
                        {edu.academicDetails && <span>• {edu.academicDetails}</span>}
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </section>
          </>
        )}

        {/* TAB 2: CERTIFICATIONS & ACHIEVEMENTS */}
        {activeTab === 'certifications' && (
          <>
            {/* aiHustle Platform Certificates */}
            <section className="student-portfolio-card" aria-label={t('profile.platformCertsTitle')}>
              <header className="student-portfolio-card__header">
                <div className="student-portfolio-card__header-left">
                  <ProfileIcon name="award" size={20} />
                  <div>
                    <h3>{t('profile.platformCertsTitle')}</h3>
                    <p>{t('profile.platformCertsSubtitle')}</p>
                  </div>
                </div>
                <Link to="/student/certificates" className="student-portfolio-add-btn">
                  {t('profile.viewAllCertificates')}
                </Link>
              </header>

              {platformCerts.length === 0 ? (
                <div className="student-empty">
                  <span className="student-empty__icon"><ProfileIcon name="award" size={22} /></span>
                  <h3>{t('profile.noCertsTitle')}</h3>
                  <p>{t('profile.noCertsDescription')}</p>
                </div>
              ) : (
                <div className="student-certs-grid">
                  {platformCerts.map((cert) => (
                    <article className="student-cert-card is-platform" key={cert.certificateId}>
                      <div className="student-cert-card__top">
                        <h4>{cert.courseName}</h4>
                        <span className="student-cert-badge is-platform">
                          <ProfileIcon name="check" size={11} /> {t('profile.platformVerified')}
                        </span>
                      </div>
                      <div className="student-cert-card__id">{t('profile.certIdPrefix')} {cert.certificateId}</div>
                      <div className="student-cert-card__meta">
                        {t('profile.issuedPrefix')} {formatDate(cert.completedAt || cert.issuedAt)}
                      </div>
                      <div style={{ marginTop: 'auto', display: 'flex', gap: '8px', paddingTop: '8px' }}>
                        <Link
                          to={`/student/certificates`}
                          className="student-portfolio-btn student-portfolio-btn--secondary"
                          style={{ fontSize: '11.5px', padding: '4px 10px' }}
                        >
                          {t('profile.viewCertificate')}
                        </Link>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </section>

            {/* Achievements & Milestones */}
            <section className="student-portfolio-card" aria-label={t('profile.milestonesTitle')}>
              <header className="student-portfolio-card__header">
                <div className="student-portfolio-card__header-left">
                  <ProfileIcon name="spark" size={20} />
                  <div>
                    <h3>{t('profile.milestonesTitle')}</h3>
                    <p>{t('profile.milestonesSubtitle')}</p>
                  </div>
                </div>
              </header>

              <div className="student-achievements-row">
                <div className={`student-achievement-card${completedCount > 0 ? '' : ' is-unearned'}`}>
                  <div className="student-achievement-card__icon"><ProfileIcon name="award" size={22} /></div>
                  <div>
                    <h4>{t('profile.milestoneCompleterTitle')}</h4>
                    <p>{completedCount > 0 ? t('profile.milestoneCompleterEarned', { count: formatNumber(completedCount) }) : t('profile.milestoneCompleterPending')}</p>
                  </div>
                </div>

                <div className={`student-achievement-card${enrolledCount > 0 ? '' : ' is-unearned'}`}>
                  <div className="student-achievement-card__icon"><ProfileIcon name="book" size={22} /></div>
                  <div>
                    <h4>{t('profile.milestoneLearnerTitle')}</h4>
                    <p>{enrolledCount > 0 ? t('profile.milestoneLearnerEarned', { count: formatNumber(enrolledCount) }) : t('profile.milestoneLearnerPending')}</p>
                  </div>
                </div>

                <div className={`student-achievement-card${streakDays >= 3 ? '' : ' is-unearned'}`}>
                  <div className="student-achievement-card__icon"><ProfileIcon name="spark" size={22} /></div>
                  <div>
                    <h4>{t('profile.milestoneStreakTitle')}</h4>
                    <p>{streakDays > 0 ? t('profile.milestoneStreakEarned', { days: formatNumber(streakDays) }) : t('profile.milestoneStreakPending')}</p>
                  </div>
                </div>

                <div className={`student-achievement-card${progressPercent >= 50 ? '' : ' is-unearned'}`}>
                  <div className="student-achievement-card__icon"><ProfileIcon name="chart" size={22} /></div>
                  <div>
                    <h4>{t('profile.milestoneAchieverTitle')}</h4>
                    <p>{progressPercent >= 50 ? t('profile.milestoneAchieverEarned', { percentage: progressPercent }) : t('profile.milestoneAchieverPending')}</p>
                  </div>
                </div>
              </div>
            </section>

            {/* External Certifications */}
            <section className="student-portfolio-card" aria-label={t('profile.externalCertsTitle')}>
              <header className="student-portfolio-card__header">
                <div className="student-portfolio-card__header-left">
                  <ProfileIcon name="graduation" size={20} />
                  <div>
                    <h3>{t('profile.externalCertsTitle')}</h3>
                    <p>{t('profile.externalCertsSubtitle')}</p>
                  </div>
                </div>
                <button
                  type="button"
                  className="student-portfolio-add-btn"
                  onClick={() => {
                    setEditingItem(null)
                    setActiveModal('externalCert')
                  }}
                >
                  <ProfileIcon name="plus" size={14} /> {t('profile.addCredential')}
                </button>
              </header>

              {(!profileData?.externalCertifications || profileData.externalCertifications.length === 0) ? (
                <div className="student-empty">
                  <span className="student-empty__icon"><ProfileIcon name="graduation" size={22} /></span>
                  <h3>{t('profile.noExternalCertsTitle')}</h3>
                  <p>{t('profile.noExternalCertsDescription')}</p>
                </div>
              ) : (
                <div className="student-certs-grid">
                  {profileData.externalCertifications.map((cert) => (
                    <article className="student-cert-card" key={cert._id || cert.name}>
                      <div className="student-cert-card__top">
                        <h4>{cert.name}</h4>
                        <div className="student-item-action-btns">
                          <button
                            type="button"
                            className="student-icon-action-btn"
                            onClick={() => {
                              setEditingItem(cert)
                              setActiveModal('externalCert')
                            }}
                            title={t('profile.editCertificateTitle')}
                          >
                            <ProfileIcon name="edit" size={14} />
                          </button>
                          <button
                            type="button"
                            className="student-icon-action-btn is-delete"
                            onClick={() => handleDeleteExternalCert(cert._id)}
                            title={t('profile.deleteCertificateTitle')}
                          >
                            <ProfileIcon name="trash" size={14} />
                          </button>
                        </div>
                      </div>

                      <div className="student-cert-card__id">{cert.issuingOrganization}</div>
                      {cert.issueDate && (
                        <div className="student-cert-card__meta">{t('profile.issuedPrefix')} {cert.issueDate}</div>
                      )}

                      {cert.credentialUrl && (
                        <div style={{ marginTop: 'auto', paddingTop: '6px' }}>
                          <a
                            href={ensureSafeUrl(cert.credentialUrl)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="student-project-link"
                          >
                            <ProfileIcon name="external" size={13} /> {t('profile.verifyCredential')}
                          </a>
                        </div>
                      )}
                    </article>
                  ))}
                </div>
              )}
            </section>
          </>
        )}

        {/* TAB 4: ACCOUNT & SETTINGS */}
        {activeTab === 'account' && (
          <div className="student-career-grid">
            <section className="student-portfolio-card" aria-label={t('profile.careerInterestsTitle')}>
              <header className="student-portfolio-card__header">
                <div className="student-portfolio-card__header-left">
                  <ProfileIcon name="briefcase" size={20} />
                  <div>
                    <h3>{t('profile.careerInterestsTitle')}</h3>
                    <p>{t('profile.careerInterestsSubtitle')}</p>
                  </div>
                </div>
                <button
                  type="button"
                  className="student-portfolio-add-btn"
                  onClick={() => setActiveModal('careerSocial')}
                >
                  <ProfileIcon name="edit" size={14} /> {t('common.edit')}
                </button>
              </header>

              <dl>
                <div className="student-career-field">
                  <dt>{t('profile.desiredJobRole')}</dt>
                  <dd>{profileData?.careerInterests?.desiredRole || t('common.notSpecified')}</dd>
                </div>
                <div className="student-career-field">
                  <dt>{t('profile.preferredIndustry')}</dt>
                  <dd>{profileData?.careerInterests?.preferredIndustry || t('common.notSpecified')}</dd>
                </div>
                <div className="student-career-field">
                  <dt>{t('profile.targetTechnologies')}</dt>
                  <dd>
                    {Array.isArray(profileData?.careerInterests?.interestedTechnologies) && profileData.careerInterests.interestedTechnologies.length > 0
                      ? profileData.careerInterests.interestedTechnologies.join(', ')
                      : t('common.notSpecified')}
                  </dd>
                </div>
                <div className="student-career-field">
                  <dt>{t('profile.careerGoalsVision')}</dt>
                  <dd style={{ fontWeight: 400, lineHeight: 1.5 }}>
                    {profileData?.careerInterests?.careerGoals || t('profile.careerGoalsEmpty')}
                  </dd>
                </div>
              </dl>
            </section>

            <section className="student-portfolio-card" aria-label={t('profile.socialLinksTitle')}>
              <header className="student-portfolio-card__header">
                <div className="student-portfolio-card__header-left">
                  <ProfileIcon name="link" size={20} />
                  <div>
                    <h3>{t('profile.socialLinksTitle')}</h3>
                    <p>{t('profile.socialLinksSubtitle')}</p>
                  </div>
                </div>
                <button
                  type="button"
                  className="student-portfolio-add-btn"
                  onClick={() => setActiveModal('careerSocial')}
                >
                  <ProfileIcon name="edit" size={14} /> {t('common.edit')}
                </button>
              </header>

              <div className="student-social-links-list">
                <div className="student-social-link-row">
                  <strong>{t('profile.linkedinLabel')}</strong>
                  {profileData?.socialLinks?.linkedin ? (
                    <a href={ensureSafeUrl(profileData.socialLinks.linkedin)} target="_blank" rel="noopener noreferrer">
                      {profileData.socialLinks.linkedin}
                    </a>
                  ) : (
                    <span style={{ color: 'var(--student-muted)' }}>{t('profile.notConnected')}</span>
                  )}
                </div>

                <div className="student-social-link-row">
                  <strong>{t('profile.githubLabel')}</strong>
                  {profileData?.socialLinks?.github ? (
                    <a href={ensureSafeUrl(profileData.socialLinks.github)} target="_blank" rel="noopener noreferrer">
                      {profileData.socialLinks.github}
                    </a>
                  ) : (
                    <span style={{ color: 'var(--student-muted)' }}>{t('profile.notConnected')}</span>
                  )}
                </div>

                <div className="student-social-link-row">
                  <strong>{t('profile.portfolioLabel')}</strong>
                  {profileData?.socialLinks?.portfolio ? (
                    <a href={ensureSafeUrl(profileData.socialLinks.portfolio)} target="_blank" rel="noopener noreferrer">
                      {profileData.socialLinks.portfolio}
                    </a>
                  ) : (
                    <span style={{ color: 'var(--student-muted)' }}>{t('profile.notConnected')}</span>
                  )}
                </div>

                <div className="student-social-link-row">
                  <strong>{t('profile.otherLinkLabel')}</strong>
                  {profileData?.socialLinks?.other ? (
                    <a href={ensureSafeUrl(profileData.socialLinks.other)} target="_blank" rel="noopener noreferrer">
                      {profileData.socialLinks.other}
                    </a>
                  ) : (
                    <span style={{ color: 'var(--student-muted)' }}>{t('profile.notConnected')}</span>
                  )}
                </div>
              </div>
            </section>
          </div>
        )}

        {/* ACCOUNT DETAILS */}
        {activeTab === 'account' && (
          <>
            <section className="student-portfolio-card" aria-label={t('profile.accountInfoTitle')}>
              <header className="student-portfolio-card__header">
                <div className="student-portfolio-card__header-left">
                  <ProfileIcon name="user" size={20} />
                  <div>
                    <h3>{t('profile.accountInfoTitle')}</h3>
                    <p>{t('profile.accountInfoSubtitle')}</p>
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '8px' }}>
                  {avatarUrl && (
                    <button
                      type="button"
                      className="student-portfolio-btn student-portfolio-btn--secondary"
                      style={{ fontSize: '12px', padding: '6px 12px' }}
                      onClick={handleAvatarDelete}
                      disabled={isUploadingAvatar}
                    >
                      <ProfileIcon name="trash" size={14} /> {t('profile.removePhoto')}
                    </button>
                  )}
                  <button
                    type="button"
                    className="student-portfolio-btn student-portfolio-btn--secondary"
                    style={{ fontSize: '12px', padding: '6px 12px' }}
                    onClick={() => setActiveModal('editBasic')}
                  >
                    <ProfileIcon name="edit" size={14} /> {t('profile.editInfo')}
                  </button>
                  <Link
                    to="/student/settings"
                    className="student-portfolio-btn student-portfolio-btn--secondary"
                    style={{ fontSize: '12px', padding: '6px 12px' }}
                  >
                    {t('profile.accountSettingsLink')}
                  </Link>
                  <button
                    type="button"
                    className="student-portfolio-btn student-portfolio-btn--secondary"
                    style={{ fontSize: '12px', padding: '6px 12px' }}
                    onClick={handleDownloadResume}
                    disabled={isDownloadingResume}
                  >
                    <ProfileIcon name="download" size={14} />
                    {isDownloadingResume ? t('profile.generatingResume') : t('profile.downloadResume')}
                  </button>
                </div>
              </header>

              <dl className="student-profile-details">
                <div><dt>{t('profile.fullNameLabel')}</dt><dd>{fullName}</dd></div>
                <div><dt>{t('profile.usernameLabel')}</dt><dd>{currentUser?.username || t('common.notAvailable')}</dd></div>
                <div><dt>{t('profile.emailLabel')}</dt><dd>{currentUser?.email || t('common.notAvailable')}</dd></div>
                <div>
                  <dt>{t('profile.emailVerificationLabel')}</dt>
                  <dd>
                    <span className="student-portfolio-pill is-verified">
                      <ProfileIcon name="check" size={12} />
                      {currentUser?.emailVerified ? t('profile.verifiedBadge') : t('profile.registeredBadge')}
                    </span>
                  </dd>
                </div>
                <div>
                  <dt>{t('profile.accountTypeLabel')}</dt>
                  <dd>{currentUser?.studentType === 'college' ? t('common.collegeStudent') : t('common.hustler')}</dd>
                </div>
                {currentUser?.studentType === 'college' && (
                  <>
                    <div><dt>{t('profile.collegeLabel')}</dt><dd>{collegeName || t('common.notRecorded')}</dd></div>
                    {department && <div><dt>{t('profile.departmentLabel')}</dt><dd>{department}</dd></div>}
                    {batch && <div><dt>{t('profile.batchLabel')}</dt><dd>{batch}</dd></div>}
                  </>
                )}
                <div><dt>{t('profile.phoneNumberLabel')}</dt><dd>{phone || t('common.notProvided')}</dd></div>
              </dl>
            </section>

            <section className="student-portfolio-card" aria-label={t('profile.profileStrengthTitle', { percentage: completion.percentage })}>
              <header className="student-portfolio-card__header">
                <div className="student-portfolio-card__header-left">
                  <ProfileIcon name="chart" size={20} />
                  <div>
                    <h3>{t('profile.profileStrengthTitle', { percentage: completion.percentage })}</h3>
                    <p>{t('profile.profileStrengthSubtitle')}</p>
                  </div>
                </div>
                {completion.suggestions?.length > 0 && (
                  <button
                    type="button"
                    className="student-portfolio-add-btn"
                    onClick={() => setShowSuggestions((value) => !value)}
                  >
                    {showSuggestions ? t('profile.hideSuggestions') : t('profile.viewSuggestions')}
                  </button>
                )}
              </header>
              <div className="student-portfolio-completion__track" aria-label={t('profile.percentCompleteAria', { percentage: completion.percentage })}>
                <div
                  className="student-portfolio-completion__fill"
                  style={{ width: `${completion.percentage}%` }}
                />
              </div>
              {showSuggestions && completion.suggestions?.length > 0 && (
                <div className="student-portfolio-suggestions">
                  <h4>{t('profile.recommendedNextSteps')}</h4>
                  <ul>
                    {completion.suggestions.map((suggestion, index) => (
                      <li key={`${suggestion}-${index}`}>{suggestion}</li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          </>
        )}

        {/* TAB 3: LEARNING ACTIVITY */}
        {activeTab === 'activity' && (
          <>
            <section className="student-portfolio-card" aria-label={t('profile.learningOverviewTitle')}>
              <header className="student-portfolio-card__header">
                <div className="student-portfolio-card__header-left">
                  <ProfileIcon name="book" size={20} />
                  <div>
                    <h3>{t('profile.learningOverviewTitle')}</h3>
                    <p>{t('profile.learningOverviewSubtitle')}</p>
                  </div>
                </div>
              </header>

              <div className="student-stats" aria-label={t('profile.learningStatsAria')}>
                <Link className="student-stat is-peach student-profile-stat-link" to="/student/courses?filter=enrolled">
                  <span className="student-stat__icon is-peach"><ProfileIcon name="book" size={19} /></span>
                  <span className="student-stat__label">{t('profile.enrolledCoursesCard')}</span>
                  <strong className="student-stat__value">{formatNumber(enrolledCount)}</strong>
                  <small>{t('profile.openEnrolledCourses')}</small>
                </Link>

                <Link className="student-stat is-mint student-profile-stat-link" to="/student/courses?filter=completed">
                  <span className="student-stat__icon is-mint"><ProfileIcon name="award" size={19} /></span>
                  <span className="student-stat__label">{t('profile.completedCoursesCard')}</span>
                  <strong className="student-stat__value">{formatNumber(completedCount)}</strong>
                  <small>{t('profile.viewCompletedCourses')}</small>
                </Link>

                <Link className="student-stat is-gold student-profile-stat-link" to="/student/courses?filter=active">
                  <span className="student-stat__icon is-gold"><ProfileIcon name="chart" size={19} /></span>
                  <span className="student-stat__label">{t('profile.inProgressCard')}</span>
                  <strong className="student-stat__value">{formatNumber(inProgressCount)}</strong>
                  <small>{t('profile.continueCurrentLearning')}</small>
                </Link>

                <Link className="student-stat is-blue student-profile-stat-link" to="/student/learning-activity">
                  <span className="student-stat__icon is-blue"><ProfileIcon name="spark" size={19} /></span>
                  <span className="student-stat__label">{t('profile.learningStreakCard')}</span>
                  <strong className="student-stat__value">{t('profile.daysCount', { count: formatNumber(streakDays) })}</strong>
                  <small>{t('profile.viewDailyActivity')}</small>
                </Link>
              </div>
            </section>

            {/* Recent Learning Activity (Replaces empty Updates) */}
            <section className="student-portfolio-card" aria-label={t('profile.recentActivityTitle')}>
              <header className="student-portfolio-card__header">
                <div className="student-portfolio-card__header-left">
                  <ProfileIcon name="spark" size={20} />
                  <div>
                    <h3>{t('profile.recentActivityTitle')}</h3>
                    <p>{t('profile.recentActivitySubtitle')}</p>
                  </div>
                </div>
              </header>

              {enrollments.length === 0 ? (
                <div className="student-empty">
                  <span className="student-empty__icon"><ProfileIcon name="spark" size={22} /></span>
                  <h3>{t('profile.noActivityTitle')}</h3>
                  <p>{t('profile.noActivityDescription')}</p>
                </div>
              ) : (
                <div className="student-activity-list">
                  {enrollments.slice(0, 5).map((enr) => {
                    const course = enr.courseId
                    const isDone = enr.status === 'completed'
                    return (
                      <div className="student-activity-item" key={enr._id}>
                        <div className="student-activity-item__icon">
                          <ProfileIcon name={isDone ? 'award' : 'book'} size={18} />
                        </div>
                        <div className="student-activity-item__details">
                          <strong>{course?.title || t('common.course')}</strong>
                          <small>
                            {t('profile.activityItemMeta', {
                              status: isDone ? t('courses.completed') : t('courses.inProgress'),
                              date: formatDate(enr.updatedAt || enr.createdAt),
                            })}
                          </small>
                        </div>
                        <Link
                          to={`/student/course/${course?._id || enr.courseId}/learn`}
                          className="student-portfolio-btn student-portfolio-btn--secondary"
                          style={{ fontSize: '11px', padding: '4px 10px' }}
                        >
                          {isDone ? t('profile.reviewButton') : t('profile.continueButton')}
                        </Link>
                      </div>
                    )
                  })}
                </div>
              )}
            </section>
          </>
        )}
      </div>

      {/* MODALS */}
      {/* 1. Edit Basic Profile Modal */}
      {activeModal === 'editBasic' && (
        <EditBasicModal
          initialValues={{
            fullName,
            headline,
            bio,
            location,
            phone,
          }}
          t={t}
          onClose={() => setActiveModal(null)}
          onSave={(values) => saveProfilePatch(values)}
        />
      )}

      {/* 2. Skill Modal */}
      {activeModal === 'skill' && (
        <SkillModal
          initialValues={editingItem}
          t={t}
          onClose={() => {
            setActiveModal(null)
            setEditingItem(null)
          }}
          onSave={handleSaveSkill}
        />
      )}

      {/* 3. Project Modal */}
      {activeModal === 'project' && (
        <ProjectModal
          initialValues={editingItem}
          t={t}
          onClose={() => {
            setActiveModal(null)
            setEditingItem(null)
          }}
          onSave={handleSaveProject}
        />
      )}

      {/* 4. Experience Modal */}
      {activeModal === 'experience' && (
        <ExperienceModal
          initialValues={editingItem}
          t={t}
          onClose={() => {
            setActiveModal(null)
            setEditingItem(null)
          }}
          onSave={handleSaveExperience}
        />
      )}

      {/* 5. Education Modal */}
      {activeModal === 'education' && (
        <EducationModal
          initialValues={editingItem}
          t={t}
          onClose={() => {
            setActiveModal(null)
            setEditingItem(null)
          }}
          onSave={handleSaveEducation}
        />
      )}

      {/* 6. External Cert Modal */}
      {activeModal === 'externalCert' && (
        <ExternalCertModal
          initialValues={editingItem}
          t={t}
          onClose={() => {
            setActiveModal(null)
            setEditingItem(null)
          }}
          onSave={handleSaveExternalCert}
        />
      )}

      {/* 7. Career & Social Modal */}
      {activeModal === 'careerSocial' && (
        <CareerSocialModal
          initialValues={{
            careerInterests: profileData?.careerInterests || {},
            socialLinks: profileData?.socialLinks || {},
          }}
          t={t}
          onClose={() => setActiveModal(null)}
          onSave={(values) => saveProfilePatch(values)}
        />
      )}
    </div>
  )
}

// Modal Components
function EditBasicModal({ initialValues, onClose, onSave, t }) {
  const [fullName, setFullName] = useState(initialValues.fullName || '')
  const [headline, setHeadline] = useState(initialValues.headline || '')
  const [bio, setBio] = useState(initialValues.bio || '')
  const [location, setLocation] = useState(initialValues.location || '')
  const [phone, setPhone] = useState(initialValues.phone || '')

  function handleSubmit(e) {
    e.preventDefault()
    onSave({ fullName, headline, bio, location, phone })
  }

  return (
    <div className="student-modal-overlay" onClick={onClose}>
      <div className="student-modal" onClick={(e) => e.stopPropagation()}>
        <div className="student-modal__header">
          <h3>{t('profile.modals.editBasicTitle')}</h3>
          <button type="button" className="student-modal__close" onClick={onClose} aria-label={t('common.close')}>✕</button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="student-modal__body">
            <div className="student-form-group">
              <label>{t('profile.modals.fullNameRequired')}</label>
              <input
                type="text"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                required
                maxLength={120}
              />
            </div>
            <div className="student-form-group">
              <label>{t('profile.modals.headlineLabel')}</label>
              <input
                type="text"
                value={headline}
                onChange={(e) => setHeadline(e.target.value)}
                maxLength={160}
                placeholder={t('profile.modals.headlinePlaceholder')}
              />
            </div>
            <div className="student-form-row">
              <div className="student-form-group">
                <label>{t('profile.modals.locationLabel')}</label>
                <input
                  type="text"
                  value={location}
                  onChange={(e) => setLocation(e.target.value)}
                  maxLength={120}
                  placeholder={t('profile.modals.locationPlaceholder')}
                />
              </div>
              <div className="student-form-group">
                <label>{t('profile.modals.phoneLabel')}</label>
                <input
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  maxLength={40}
                  placeholder={t('profile.modals.phonePlaceholder')}
                />
              </div>
            </div>
            <div className="student-form-group">
              <label>{t('profile.modals.bioLabel')}</label>
              <textarea
                rows={4}
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                maxLength={2000}
                placeholder={t('profile.modals.bioPlaceholder')}
              />
            </div>
          </div>
          <div className="student-modal__footer">
            <button type="button" className="student-portfolio-btn student-portfolio-btn--secondary" onClick={onClose}>
              {t('common.cancel')}
            </button>
            <button type="submit" className="student-portfolio-btn student-portfolio-btn--primary">
              {t('profile.modals.saveChanges')}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

function SkillModal({ initialValues, onClose, onSave, t }) {
  const [name, setName] = useState(initialValues?.name || '')
  const [category, setCategory] = useState(initialValues?.category || 'Programming Languages')
  const [proficiency, setProficiency] = useState(initialValues?.proficiency || 'Intermediate')

  function handleSubmit(e) {
    e.preventDefault()
    if (!name.trim()) return
    onSave({
      ...(initialValues?._id ? { _id: initialValues._id } : {}),
      name: name.trim(),
      category,
      proficiency,
    })
  }

  return (
    <div className="student-modal-overlay" onClick={onClose}>
      <div className="student-modal" onClick={(e) => e.stopPropagation()}>
        <div className="student-modal__header">
          <h3>{initialValues ? t('profile.modals.editSkillTitle') : t('profile.modals.addSkillTitle')}</h3>
          <button type="button" className="student-modal__close" onClick={onClose} aria-label={t('common.close')}>✕</button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="student-modal__body">
            <div className="student-form-group">
              <label>{t('profile.modals.skillNameRequired')}</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                maxLength={80}
                placeholder={t('profile.modals.skillNamePlaceholder')}
                autoFocus
              />
            </div>
            <div className="student-form-group">
              <label>{t('profile.modals.categoryRequired')}</label>
              <select value={category} onChange={(e) => setCategory(e.target.value)}>
                {SKILL_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>{t(`profile.skillCategories.${cat}`, undefined, cat)}</option>
                ))}
              </select>
            </div>
            <div className="student-form-group">
              <label>{t('profile.modals.proficiencyRequired')}</label>
              <select value={proficiency} onChange={(e) => setProficiency(e.target.value)}>
                {PROFICIENCY_LEVELS.map((lvl) => (
                  <option key={lvl} value={lvl}>{t(`profile.proficiencyLevels.${lvl}`, undefined, lvl)}</option>
                ))}
              </select>
            </div>
          </div>
          <div className="student-modal__footer">
            <button type="button" className="student-portfolio-btn student-portfolio-btn--secondary" onClick={onClose}>
              {t('common.cancel')}
            </button>
            <button type="submit" className="student-portfolio-btn student-portfolio-btn--primary">
              {t('profile.modals.saveSkill')}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

function ProjectModal({ initialValues, onClose, onSave, t }) {
  const [title, setTitle] = useState(initialValues?.title || '')
  const [role, setRole] = useState(initialValues?.role || '')
  const [completionDate, setCompletionDate] = useState(initialValues?.completionDate || '')
  const [technologies, setTechnologies] = useState(
    Array.isArray(initialValues?.technologies) ? initialValues.technologies.join(', ') : ''
  )
  const [githubUrl, setGithubUrl] = useState(initialValues?.githubUrl || '')
  const [liveUrl, setLiveUrl] = useState(initialValues?.liveUrl || '')
  const [description, setDescription] = useState(initialValues?.description || '')

  function handleSubmit(e) {
    e.preventDefault()
    if (!title.trim()) return
    onSave({
      ...(initialValues?._id ? { _id: initialValues._id } : {}),
      title: title.trim(),
      role: role.trim(),
      completionDate: completionDate.trim(),
      technologies: technologies.split(',').map((item) => item.trim()).filter(Boolean),
      githubUrl: githubUrl.trim(),
      liveUrl: liveUrl.trim(),
      description: description.trim(),
    })
  }

  return (
    <div className="student-modal-overlay" onClick={onClose}>
      <div className="student-modal" onClick={(e) => e.stopPropagation()}>
        <div className="student-modal__header">
          <h3>{initialValues ? t('profile.modals.editProjectTitle') : t('profile.modals.addProjectTitle')}</h3>
          <button type="button" className="student-modal__close" onClick={onClose} aria-label={t('common.close')}>✕</button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="student-modal__body">
            <div className="student-form-group">
              <label>{t('profile.modals.projectTitleRequired')}</label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                required
                maxLength={120}
                placeholder={t('profile.modals.projectTitlePlaceholder')}
                autoFocus
              />
            </div>
            <div className="student-form-row">
              <div className="student-form-group">
                <label>{t('profile.modals.yourRoleLabel')}</label>
                <input
                  type="text"
                  value={role}
                  onChange={(e) => setRole(e.target.value)}
                  maxLength={120}
                  placeholder={t('profile.modals.yourRolePlaceholder')}
                />
              </div>
              <div className="student-form-group">
                <label>{t('profile.modals.completionDateLabel')}</label>
                <input
                  type="text"
                  value={completionDate}
                  onChange={(e) => setCompletionDate(e.target.value)}
                  maxLength={60}
                  placeholder={t('profile.modals.completionDatePlaceholder')}
                />
              </div>
            </div>
            <div className="student-form-group">
              <label>{t('profile.modals.technologiesUsedLabel')}</label>
              <input
                type="text"
                value={technologies}
                onChange={(e) => setTechnologies(e.target.value)}
                placeholder={t('profile.modals.technologiesUsedPlaceholder')}
              />
            </div>
            <div className="student-form-row">
              <div className="student-form-group">
                <label>{t('profile.modals.githubUrlLabel')}</label>
                <input
                  type="url"
                  value={githubUrl}
                  onChange={(e) => setGithubUrl(e.target.value)}
                  placeholder="https://github.com/username/project"
                />
              </div>
              <div className="student-form-group">
                <label>{t('profile.modals.liveUrlLabel')}</label>
                <input
                  type="url"
                  value={liveUrl}
                  onChange={(e) => setLiveUrl(e.target.value)}
                  placeholder="https://myproject.vercel.app"
                />
              </div>
            </div>
            <div className="student-form-group">
              <label>{t('profile.modals.projectDescLabel')}</label>
              <textarea
                rows={4}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                maxLength={2000}
                placeholder={t('profile.modals.projectDescPlaceholder')}
              />
            </div>
          </div>
          <div className="student-modal__footer">
            <button type="button" className="student-portfolio-btn student-portfolio-btn--secondary" onClick={onClose}>
              {t('common.cancel')}
            </button>
            <button type="submit" className="student-portfolio-btn student-portfolio-btn--primary">
              {t('profile.modals.saveProject')}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

function ExperienceModal({ initialValues, onClose, onSave, t }) {
  const [organization, setOrganization] = useState(initialValues?.organization || '')
  const [position, setPosition] = useState(initialValues?.position || '')
  const [employmentType, setEmploymentType] = useState(initialValues?.employmentType || 'Internship')
  const [startDate, setStartDate] = useState(initialValues?.startDate || '')
  const [endDate, setEndDate] = useState(initialValues?.endDate || '')
  const [isCurrent, setIsCurrent] = useState(Boolean(initialValues?.isCurrent))
  const [description, setDescription] = useState(initialValues?.description || '')

  function handleSubmit(e) {
    e.preventDefault()
    if (!organization.trim() || !position.trim()) return
    onSave({
      ...(initialValues?._id ? { _id: initialValues._id } : {}),
      organization: organization.trim(),
      position: position.trim(),
      employmentType,
      startDate: startDate.trim(),
      endDate: isCurrent ? '' : endDate.trim(),
      isCurrent,
      description: description.trim(),
    })
  }

  return (
    <div className="student-modal-overlay" onClick={onClose}>
      <div className="student-modal" onClick={(e) => e.stopPropagation()}>
        <div className="student-modal__header">
          <h3>{initialValues ? t('profile.modals.editExperienceTitle') : t('profile.modals.addExperienceTitle')}</h3>
          <button type="button" className="student-modal__close" onClick={onClose} aria-label={t('common.close')}>✕</button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="student-modal__body">
            <div className="student-form-group">
              <label>{t('profile.modals.orgRequired')}</label>
              <input
                type="text"
                value={organization}
                onChange={(e) => setOrganization(e.target.value)}
                required
                maxLength={140}
                placeholder={t('profile.modals.orgPlaceholder')}
                autoFocus
              />
            </div>
            <div className="student-form-row">
              <div className="student-form-group">
                <label>{t('profile.modals.positionRequired')}</label>
                <input
                  type="text"
                  value={position}
                  onChange={(e) => setPosition(e.target.value)}
                  required
                  maxLength={120}
                  placeholder={t('profile.modals.positionPlaceholder')}
                />
              </div>
              <div className="student-form-group">
                <label>{t('profile.modals.employmentTypeRequired')}</label>
                <select value={employmentType} onChange={(e) => setEmploymentType(e.target.value)}>
                  {EMPLOYMENT_TYPES.map((type) => (
                    <option key={type} value={type}>{t(`profile.employmentTypes.${type}`, undefined, type)}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="student-form-row">
              <div className="student-form-group">
                <label>{t('profile.modals.startDateRequired')}</label>
                <input
                  type="text"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  required
                  placeholder={t('profile.modals.startDatePlaceholder')}
                />
              </div>
              <div className="student-form-group">
                <label>{t('profile.modals.endDateLabel')}</label>
                <input
                  type="text"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  disabled={isCurrent}
                  placeholder={isCurrent ? t('profile.present') : t('profile.modals.endDatePlaceholder')}
                />
              </div>
            </div>
            <label className="student-checkbox-label">
              <input
                type="checkbox"
                checked={isCurrent}
                onChange={(e) => setIsCurrent(e.target.checked)}
              />
              <span>{t('profile.modals.currentlyWorkHere')}</span>
            </label>
            <div className="student-form-group">
              <label>{t('profile.modals.responsibilitiesLabel')}</label>
              <textarea
                rows={4}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                maxLength={2000}
                placeholder={t('profile.modals.responsibilitiesPlaceholder')}
              />
            </div>
          </div>
          <div className="student-modal__footer">
            <button type="button" className="student-portfolio-btn student-portfolio-btn--secondary" onClick={onClose}>
              {t('common.cancel')}
            </button>
            <button type="submit" className="student-portfolio-btn student-portfolio-btn--primary">
              {t('profile.modals.saveExperience')}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

function EducationModal({ initialValues, onClose, onSave, t }) {
  const [institution, setInstitution] = useState(initialValues?.institution || '')
  const [degree, setDegree] = useState(initialValues?.degree || 'Bachelor of Technology')
  const [fieldOfStudy, setFieldOfStudy] = useState(initialValues?.fieldOfStudy || '')
  const [startYear, setStartYear] = useState(initialValues?.startYear || '')
  const [endYear, setEndYear] = useState(initialValues?.endYear || '')
  const [isCurrent, setIsCurrent] = useState(Boolean(initialValues?.isCurrent))
  const [academicDetails, setAcademicDetails] = useState(initialValues?.academicDetails || '')

  function handleSubmit(e) {
    e.preventDefault()
    if (!institution.trim() || !degree.trim()) return
    onSave({
      ...(initialValues?._id ? { _id: initialValues._id } : {}),
      institution: institution.trim(),
      degree: degree.trim(),
      fieldOfStudy: fieldOfStudy.trim(),
      startYear: startYear.trim(),
      endYear: isCurrent ? '' : endYear.trim(),
      isCurrent,
      academicDetails: academicDetails.trim(),
    })
  }

  return (
    <div className="student-modal-overlay" onClick={onClose}>
      <div className="student-modal" onClick={(e) => e.stopPropagation()}>
        <div className="student-modal__header">
          <h3>{initialValues ? t('profile.modals.editEducationTitle') : t('profile.modals.addEducationTitle')}</h3>
          <button type="button" className="student-modal__close" onClick={onClose} aria-label={t('common.close')}>✕</button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="student-modal__body">
            <div className="student-form-group">
              <label>{t('profile.modals.institutionRequired')}</label>
              <input
                type="text"
                value={institution}
                onChange={(e) => setInstitution(e.target.value)}
                required
                maxLength={160}
                placeholder={t('profile.modals.institutionPlaceholder')}
                autoFocus
              />
            </div>
            <div className="student-form-row">
              <div className="student-form-group">
                <label>{t('profile.modals.degreeRequired')}</label>
                <input
                  type="text"
                  value={degree}
                  onChange={(e) => setDegree(e.target.value)}
                  required
                  maxLength={120}
                  placeholder={t('profile.modals.degreePlaceholder')}
                />
              </div>
              <div className="student-form-group">
                <label>{t('profile.modals.fieldOfStudyLabel')}</label>
                <input
                  type="text"
                  value={fieldOfStudy}
                  onChange={(e) => setFieldOfStudy(e.target.value)}
                  maxLength={120}
                  placeholder={t('profile.modals.fieldOfStudyPlaceholder')}
                />
              </div>
            </div>
            <div className="student-form-row">
              <div className="student-form-group">
                <label>{t('profile.modals.startYearLabel')}</label>
                <input
                  type="text"
                  value={startYear}
                  onChange={(e) => setStartYear(e.target.value)}
                  placeholder={t('profile.modals.startYearPlaceholder')}
                />
              </div>
              <div className="student-form-group">
                <label>{t('profile.modals.endYearLabel')}</label>
                <input
                  type="text"
                  value={endYear}
                  onChange={(e) => setEndYear(e.target.value)}
                  disabled={isCurrent}
                  placeholder={isCurrent ? t('profile.present') : t('profile.modals.endYearPlaceholder')}
                />
              </div>
            </div>
            <label className="student-checkbox-label">
              <input
                type="checkbox"
                checked={isCurrent}
                onChange={(e) => setIsCurrent(e.target.checked)}
              />
              <span>{t('profile.modals.currentlyStudyingLabel')}</span>
            </label>
            <div className="student-form-group">
              <label>{t('profile.modals.academicDetailsLabel')}</label>
              <input
                type="text"
                value={academicDetails}
                onChange={(e) => setAcademicDetails(e.target.value)}
                maxLength={200}
                placeholder={t('profile.modals.academicDetailsPlaceholder')}
              />
            </div>
          </div>
          <div className="student-modal__footer">
            <button type="button" className="student-portfolio-btn student-portfolio-btn--secondary" onClick={onClose}>
              {t('common.cancel')}
            </button>
            <button type="submit" className="student-portfolio-btn student-portfolio-btn--primary">
              {t('profile.modals.saveEducation')}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

function ExternalCertModal({ initialValues, onClose, onSave, t }) {
  const [name, setName] = useState(initialValues?.name || '')
  const [issuingOrganization, setIssuingOrganization] = useState(initialValues?.issuingOrganization || '')
  const [issueDate, setIssueDate] = useState(initialValues?.issueDate || '')
  const [credentialUrl, setCredentialUrl] = useState(initialValues?.credentialUrl || '')

  function handleSubmit(e) {
    e.preventDefault()
    if (!name.trim() || !issuingOrganization.trim()) return
    onSave({
      ...(initialValues?._id ? { _id: initialValues._id } : {}),
      name: name.trim(),
      issuingOrganization: issuingOrganization.trim(),
      issueDate: issueDate.trim(),
      credentialUrl: credentialUrl.trim(),
    })
  }

  return (
    <div className="student-modal-overlay" onClick={onClose}>
      <div className="student-modal" onClick={(e) => e.stopPropagation()}>
        <div className="student-modal__header">
          <h3>{initialValues ? t('profile.modals.editExternalCertTitle') : t('profile.modals.addExternalCertTitle')}</h3>
          <button type="button" className="student-modal__close" onClick={onClose} aria-label={t('common.close')}>✕</button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="student-modal__body">
            <div className="student-form-group">
              <label>{t('profile.modals.certNameRequired')}</label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                maxLength={160}
                placeholder={t('profile.modals.certNamePlaceholder')}
                autoFocus
              />
            </div>
            <div className="student-form-group">
              <label>{t('profile.modals.issuingOrgRequired')}</label>
              <input
                type="text"
                value={issuingOrganization}
                onChange={(e) => setIssuingOrganization(e.target.value)}
                required
                maxLength={140}
                placeholder={t('profile.modals.issuingOrgPlaceholder')}
              />
            </div>
            <div className="student-form-row">
              <div className="student-form-group">
                <label>{t('profile.modals.issueDateLabel')}</label>
                <input
                  type="text"
                  value={issueDate}
                  onChange={(e) => setIssueDate(e.target.value)}
                  placeholder={t('profile.modals.issueDatePlaceholder')}
                />
              </div>
              <div className="student-form-group">
                <label>{t('profile.modals.credentialUrlLabel')}</label>
                <input
                  type="url"
                  value={credentialUrl}
                  onChange={(e) => setCredentialUrl(e.target.value)}
                  placeholder="https://www.credly.com/badges/..."
                />
              </div>
            </div>
          </div>
          <div className="student-modal__footer">
            <button type="button" className="student-portfolio-btn student-portfolio-btn--secondary" onClick={onClose}>
              {t('common.cancel')}
            </button>
            <button type="submit" className="student-portfolio-btn student-portfolio-btn--primary">
              {t('profile.modals.saveCredential')}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

function CareerSocialModal({ initialValues, onClose, onSave, t }) {
  const [desiredRole, setDesiredRole] = useState(initialValues?.careerInterests?.desiredRole || '')
  const [preferredIndustry, setPreferredIndustry] = useState(initialValues?.careerInterests?.preferredIndustry || '')
  const [interestedTechnologies, setInterestedTechnologies] = useState(
    Array.isArray(initialValues?.careerInterests?.interestedTechnologies)
      ? initialValues.careerInterests.interestedTechnologies.join(', ')
      : ''
  )
  const [careerGoals, setCareerGoals] = useState(initialValues?.careerInterests?.careerGoals || '')

  const [linkedin, setLinkedin] = useState(initialValues?.socialLinks?.linkedin || '')
  const [github, setGithub] = useState(initialValues?.socialLinks?.github || '')
  const [portfolio, setPortfolio] = useState(initialValues?.socialLinks?.portfolio || '')
  const [other, setOther] = useState(initialValues?.socialLinks?.other || '')

  function handleSubmit(e) {
    e.preventDefault()
    onSave({
      careerInterests: {
        desiredRole: desiredRole.trim(),
        preferredIndustry: preferredIndustry.trim(),
        interestedTechnologies: interestedTechnologies.split(',').map((item) => item.trim()).filter(Boolean),
        careerGoals: careerGoals.trim(),
      },
      socialLinks: {
        linkedin: linkedin.trim(),
        github: github.trim(),
        portfolio: portfolio.trim(),
        other: other.trim(),
      },
    })
  }

  return (
    <div className="student-modal-overlay" onClick={onClose}>
      <div className="student-modal" onClick={(e) => e.stopPropagation()}>
        <div className="student-modal__header">
          <h3>{t('profile.modals.editCareerSocialTitle')}</h3>
          <button type="button" className="student-modal__close" onClick={onClose} aria-label={t('common.close')}>✕</button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="student-modal__body">
            <h4 style={{ margin: '0 0 6px 0', fontSize: '13px', color: 'var(--student-ink)' }}>{t('profile.modals.careerGoalsHeading')}</h4>
            <div className="student-form-row">
              <div className="student-form-group">
                <label>{t('profile.desiredJobRole')}</label>
                <input
                  type="text"
                  value={desiredRole}
                  onChange={(e) => setDesiredRole(e.target.value)}
                  placeholder={t('profile.modals.desiredRolePlaceholder')}
                />
              </div>
              <div className="student-form-group">
                <label>{t('profile.preferredIndustry')}</label>
                <input
                  type="text"
                  value={preferredIndustry}
                  onChange={(e) => setPreferredIndustry(e.target.value)}
                  placeholder={t('profile.modals.preferredIndustryPlaceholder')}
                />
              </div>
            </div>
            <div className="student-form-group">
              <label>{t('profile.modals.targetTechLabel')}</label>
              <input
                type="text"
                value={interestedTechnologies}
                onChange={(e) => setInterestedTechnologies(e.target.value)}
                placeholder={t('profile.modals.targetTechPlaceholder')}
              />
            </div>
            <div className="student-form-group">
              <label>{t('profile.careerGoalsVision')}</label>
              <textarea
                rows={3}
                value={careerGoals}
                onChange={(e) => setCareerGoals(e.target.value)}
                placeholder={t('profile.modals.careerVisionPlaceholder')}
              />
            </div>

            <h4 style={{ margin: '12px 0 6px 0', fontSize: '13px', color: 'var(--student-ink)' }}>{t('profile.modals.professionalLinksHeading')}</h4>
            <div className="student-form-group">
              <label>{t('profile.modals.linkedinUrlLabel')}</label>
              <input
                type="url"
                value={linkedin}
                onChange={(e) => setLinkedin(e.target.value)}
                placeholder="https://linkedin.com/in/username"
              />
            </div>
            <div className="student-form-group">
              <label>{t('profile.modals.githubProfileUrlLabel')}</label>
              <input
                type="url"
                value={github}
                onChange={(e) => setGithub(e.target.value)}
                placeholder="https://github.com/username"
              />
            </div>
            <div className="student-form-row">
              <div className="student-form-group">
                <label>{t('profile.modals.personalPortfolioUrlLabel')}</label>
                <input
                  type="url"
                  value={portfolio}
                  onChange={(e) => setPortfolio(e.target.value)}
                  placeholder="https://myportfolio.dev"
                />
              </div>
              <div className="student-form-group">
                <label>{t('profile.modals.otherProfessionalLinkLabel')}</label>
                <input
                  type="url"
                  value={other}
                  onChange={(e) => setOther(e.target.value)}
                  placeholder={t('profile.modals.otherProfessionalPlaceholder')}
                />
              </div>
            </div>
          </div>
          <div className="student-modal__footer">
            <button type="button" className="student-portfolio-btn student-portfolio-btn--secondary" onClick={onClose}>
              {t('common.cancel')}
            </button>
            <button type="submit" className="student-portfolio-btn student-portfolio-btn--primary">
              {t('profile.modals.saveChanges')}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
