import { useEffect, useMemo, useState } from 'react'
import { API_BASE_URL } from './api-base-url.js'
import { fetchWithAuth } from './auth-session.js'
import { disableVideoTextTracks } from './video-playback.js'
import ThemeToggle from './ThemeToggle.jsx'
import './PendingApprovalDashboard.css'

const navigation = [
  { id: 'dashboard', label: 'Dashboard', icon: 'grid' },
  { id: 'previews', label: 'Preview Courses', icon: 'book' },
  { id: 'profile', label: 'My Profile', icon: 'user' },
  { id: 'settings', label: 'Settings', icon: 'settings' },
  { id: 'help', label: 'Help Center', icon: 'help' },
]

function Icon({ name, size = 18 }) {
  const paths = {
    grid: <><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></>,
    book: <><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v16H6.5A2.5 2.5 0 0 0 4 21.5z" /><path d="M4 5.5v16M8 7h8m-8 4h8" /></>,
    user: <><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></>,
    settings: <><circle cx="12" cy="12" r="3" /><path d="m19.4 15 .1.1 1.4 1.1-1.4 2.4-1.7-.7a7.5 7.5 0 0 1-1.5.9l-.3 1.8h-2.8l-.3-1.8a7.5 7.5 0 0 1-1.5-.9l-1.7.7-1.4-2.4 1.4-1.1a7 7 0 0 1 0-1.8l-1.4-1.1 1.4-2.4 1.7.7a7.5 7.5 0 0 1 1.5-.9l.3-1.8h2.8l.3 1.8a7.5 7.5 0 0 1 1.5.9l1.7-.7 1.4 2.4-1.4 1.1a7 7 0 0 1 0 1.8Z" /></>,
    help: <><circle cx="12" cy="12" r="9" /><path d="M9.6 9a2.5 2.5 0 1 1 4.5 1.5c-.9 1.1-2.1 1.3-2.1 3m0 3h.01" /></>,
    search: <><circle cx="10.8" cy="10.8" r="6.8" /><path d="m16 16 4.5 4.5" /></>,
    play: <><circle cx="12" cy="12" r="9" /><path d="m10 8 6 4-6 4z" /></>,
    clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
    lock: <><rect x="5" y="10" width="14" height="11" rx="2" /><path d="M8 10V7a4 4 0 1 1 8 0v3m-4 4v3" /></>,
    check: <path d="m5 12 4 4L19 6" />,
    menu: <><path d="M4 6h16M4 12h16M4 18h16" /></>,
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
function ApprovalIllustration() {
  return (
    <svg className="pending-approval-hero__art" viewBox="0 0 330 190" fill="none" aria-hidden="true">
      <circle cx="260" cy="43" r="58" fill="#28725D" opacity=".23" />
      <path d="M87 129 103 58a9 9 0 0 1 8-7l123-10a8 8 0 0 1 9 9l-9 68-147 11Z" fill="#123C32" stroke="#75AE97" strokeWidth="5" />
      <path d="m102 116 11-50 112-9-7 51-116 8Z" fill="#0C3029" />
      <rect x="133" y="76" width="51" height="39" rx="8" fill="#F9B91D" transform="rotate(-3 133 76)" />
      <path d="m154 84 17 10-16 12-1-22Z" fill="#164C3A" />
      <path d="M77 130h171l-13 12H65l12-12Z" fill="#B5D6C7" />
      <path d="M199 127c13-23 27-27 47-25l22 4c14 3 19 18 10 29l-9 10h-70v-18Z" fill="#E8A918" />
      <path d="M191 140h82v9h-82z" fill="#F8D56A" />
      <path d="M188 151h82v9h-82z" fill="#F4F0E3" />
      <path d="M183 162h87v9h-87z" fill="#39836A" />
    </svg>
  )
}
function formatDuration(seconds) {
  const value = Number(seconds)
  if (!Number.isFinite(value) || value <= 0) return ''
  const minutes = Math.max(1, Math.round(value / 60))
  return `${minutes} min`
}

export default function PendingApprovalDashboard({
  user,
  onLogout,
  isDark,
  onToggleTheme,
}) {
  const [activeSection, setActiveSection] = useState('dashboard')
  const [courses, setCourses] = useState([])
  const [search, setSearch] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [activeVideo, setActiveVideo] = useState(null)
  const fullName = user?.fullName || user?.name || 'Hustler'
  const initials = fullName.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase()

  useEffect(() => {
    const controller = new AbortController()
    async function loadPreviews() {
      setLoading(true)
      setError('')
      try {
        const response = await fetchWithAuth(
          `${API_BASE_URL}/courses/previews`,
          { signal: controller.signal },
          API_BASE_URL,
        )
        const result = await response.json().catch(() => ({}))
        if (!response.ok) {
          throw new Error(result.message || result.detail || 'Preview courses could not be loaded.')
        }
        setCourses(Array.isArray(result.courses) ? result.courses : [])
      } catch (loadError) {
        if (loadError.name !== 'AbortError') {
          setError(loadError instanceof Error ? loadError.message : 'Preview courses could not be loaded.')
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }
    void loadPreviews()
    return () => controller.abort()
  }, [])

  const visibleCourses = useMemo(() => {
    const query = search.trim().toLowerCase()
    if (!query) return courses
    return courses.filter((course) => (
      `${course.title} ${course.category} ${course.description}`.toLowerCase().includes(query)
    ))
  }, [courses, search])

  function showPreview(course, videoIndex = 0) {
    const video = course.previewVideos?.[videoIndex]
    if (video?.videoUrl) setActiveVideo({ course, videoIndex })
  }

  const activeCourse = activeVideo ? courses.find((course) => course.id === activeVideo.course.id) : null
  const currentVideo = activeCourse?.previewVideos?.[activeVideo?.videoIndex]

  return (
    <div className={`pending-approval${isDark ? ' is-dark' : ''}`}>
      <aside className="pending-approval__sidebar">
        <a className="pending-approval__brand" href="/student/dashboard" aria-label="aiHustle dashboard" onClick={(event) => {
          event.preventDefault()
          setActiveSection('dashboard')
        }}>
          <img src="/logo.png" alt="aiHustle" />
        </a>
        <p className="pending-approval__nav-label">LEARNING SPACE</p>
        <nav className="pending-approval__nav" aria-label="Pending Hustler navigation">
          {navigation.map((item) => (
            <button
              type="button"
              key={item.id}
              className={activeSection === item.id ? 'is-active' : ''}
              aria-current={activeSection === item.id ? 'page' : undefined}
              onClick={() => setActiveSection(item.id)}
            >
              <Icon name={item.icon} size={17} />
              <span>{item.label}</span>
            </button>
          ))}
        </nav>
        <div className="pending-approval__sidebar-note">
          <Icon name="lock" size={17} />
          <span>Full learning access unlocks after approval.</span>
        </div>
      </aside>

      <main className="pending-approval__main">
        <header className="pending-approval__topbar">
          <div className="pending-approval__page-title">
            <button className="pending-approval__menu" type="button" onClick={() => setActiveSection('dashboard')} aria-label="Go to dashboard">
              <Icon name="menu" size={18} />
            </button>
            <Icon name="grid" size={18} />
            <strong>{activeSection === 'previews' ? 'Preview Courses' : navigation.find((item) => item.id === activeSection)?.label || 'Dashboard'}</strong>
          </div>
          <label className="pending-approval__search">
            <Icon name="search" size={17} />
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search courses..."
              aria-label="Search preview courses"
            />
          </label>
          <div className="pending-approval__account">
            <ThemeToggle isDark={isDark} onToggle={onToggleTheme} className="student-theme-toggle" />
            <span className="pending-approval__avatar">{initials || 'H'}</span>
            <span className="pending-approval__account-copy">
              <strong>{fullName}</strong>
              <small>Pending Approval</small>
            </span>
            <button className="pending-approval__logout" type="button" onClick={onLogout}>Log out</button>
          </div>
        </header>

        <div className="pending-approval__content">
          {activeSection === 'profile' ? (
            <section className="pending-approval__simple-panel">
              <span className="pending-approval__eyebrow">YOUR ACCOUNT</span>
              <h1>My Profile</h1>
              <dl>
                <div><dt>Name</dt><dd>{fullName}</dd></div>
                <div><dt>Email</dt><dd>{user?.email || 'Not provided'}</dd></div>
                <div><dt>Username</dt><dd>{user?.username || 'Not provided'}</dd></div>
                <div><dt>Account status</dt><dd>Pending Admin Approval</dd></div>
              </dl>
            </section>
          ) : activeSection === 'settings' || activeSection === 'help' ? (
            <section className="pending-approval__simple-panel">
              <span className="pending-approval__eyebrow">{activeSection === 'help' ? 'SUPPORT' : 'PREFERENCES'}</span>
              <h1>{activeSection === 'help' ? 'Help Center' : 'Settings'}</h1>
              <p>{activeSection === 'help'
                ? 'For help with your pending application, contact your aiHustle administrator.'
                : 'Your profile and sign-in details stay connected to this account while it is under review.'}</p>
            </section>
          ) : (
            <>
              <section className="pending-approval__hero-row" aria-label="Account approval status">
                <div className="pending-approval__hero">
                  <div className="pending-approval__hero-copy">
                    <span className="pending-approval__hourglass" aria-hidden="true">⌛</span>
                    <div>
                      <h1>Your account is awaiting<br /><em>Admin approval</em></h1>
                      <p>You can explore a limited set of preview videos<br className="pending-approval__desktop-break" /> while we review your account.</p>
                    </div>
                  </div>
                  <ApprovalIllustration />
                </div>
                <ol className="pending-approval__tracker" aria-label="Approval progress">
                  <li className="is-complete"><span><Icon name="check" size={14} /></span><strong>Account Created ✓</strong></li>
                  <li className="is-current"><span><Icon name="check" size={14} /></span><strong>Under Review</strong></li>
                  <li><span><Icon name="check" size={14} /></span><strong>Approval by Admin</strong></li>
                  <li><span><Icon name="lock" size={13} /></span><strong>Full Access Unlocks</strong></li>
                </ol>
              </section>

              <section className="pending-approval__preview-section" aria-labelledby="pending-preview-title">
                <div className="pending-approval__section-heading">
                  <div>
                    <h2 id="pending-preview-title">{activeSection === 'previews' ? 'Preview Courses' : 'Explore Preview Content'}</h2>
                    <p>Watch selected introductory videos and get familiar with our learning style.</p>
                  </div>
                  <span className="pending-approval__access-pill"><Icon name="play" size={15} /> Preview Access Only</span>
                </div>
                <div className="pending-approval__preview-layout">
                  <div className="pending-approval__course-grid" aria-busy={loading}>
                    {loading ? <p className="pending-approval__message">Loading selected preview videos…</p>
                      : error ? <p className="pending-approval__message is-error" role="alert">{error}</p>
                        : visibleCourses.length === 0 ? (
                          <p className="pending-approval__message">
                            {courses.length
                              ? 'No preview courses match your search.'
                              : 'No preview videos are available yet. An administrator can select existing course videos for preview.'}
                          </p>
                        ) : visibleCourses.map((course) => {
                          const previewVideos = course.previewVideos || []
                          return (
                            <article className="pending-approval__course-card" key={course.id}>
                              <div className="pending-approval__course-image">
                                {course.thumbnailUrl
                                  ? <img src={course.thumbnailUrl} alt="" />
                                  : <div className="pending-approval__thumbnail-placeholder"><strong>{course.category || course.title}</strong><span>aiHustle Preview</span></div>}
                                <span className="pending-approval__preview-label"><Icon name="play" size={13} /> Preview</span>
                              </div>
                              <h3>{course.title} – Course Preview</h3>
                              <p className="pending-approval__course-meta">
                                <span><Icon name="book" size={14} /> {previewVideos.length} Preview Video{previewVideos.length === 1 ? '' : 's'}</span>
                                <span>Free Access</span>
                              </p>
                              <button type="button" className="pending-approval__watch-button" onClick={() => showPreview(course)}>
                                <Icon name="play" size={15} /> Watch Preview
                              </button>
                              {previewVideos.length > 1 && (
                                <details className="pending-approval__video-list">
                                  <summary>Choose a preview video</summary>
                                  {previewVideos.map((video, index) => (
                                    <button key={video.id || `${course.id}-${index}`} type="button" onClick={() => showPreview(course, index)}>
                                      {video.title}{formatDuration(video.durationSeconds) ? ` · ${formatDuration(video.durationSeconds)}` : ''}
                                    </button>
                                  ))}
                                </details>
                              )}
                            </article>
                          )
                        })}
                  </div>
                  <aside className="pending-approval__next">
                    <h3>What’s Next?</h3>
                    <p><span><Icon name="clock" size={18} /></span>Our admin will review your details shortly.</p>
                    <p><span><Icon name="play" size={17} /></span>Meanwhile, watch preview videos.</p>
                    <p><span><Icon name="lock" size={17} /></span>Once approved, you’ll get full access to all courses, quizzes, assignments and certificates.</p>
                  </aside>
                </div>
                <p className="pending-approval__unlock-note">
                  Full access to course videos, quizzes, assignments, notes, grades, and certificates will be unlocked after approval.
                </p>
              </section>
            </>
          )}
        </div>
      </main>

      {activeCourse && currentVideo && (
        <div className="pending-approval__video-overlay" role="presentation" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setActiveVideo(null)
        }}>
          <section className="pending-approval__video-dialog" role="dialog" aria-modal="true" aria-labelledby="pending-video-title">
            <header>
              <div><span className="pending-approval__preview-label"><Icon name="play" size={13} /> Preview</span><h2 id="pending-video-title">{currentVideo.title}</h2><p>{activeCourse.title}</p></div>
              <button type="button" onClick={() => setActiveVideo(null)} aria-label="Close preview">×</button>
            </header>
            <video key={currentVideo.id || currentVideo.videoUrl} controls playsInline controlsList="nodownload" src={currentVideo.videoUrl} onLoadedMetadata={(event) => disableVideoTextTracks(event.currentTarget)}>
              Your browser does not support video playback.
            </video>
            {activeCourse.previewVideos.length > 1 && (
              <footer>
                <button type="button" disabled={activeVideo.videoIndex === 0} onClick={() => setActiveVideo({ course: activeCourse, videoIndex: activeVideo.videoIndex - 1 })}>Previous video</button>
                <span>{activeVideo.videoIndex + 1} of {activeCourse.previewVideos.length}</span>
                <button type="button" disabled={activeVideo.videoIndex >= activeCourse.previewVideos.length - 1} onClick={() => setActiveVideo({ course: activeCourse, videoIndex: activeVideo.videoIndex + 1 })}>Next video</button>
              </footer>
            )}
          </section>
        </div>
      )}
    </div>
  )
}
