import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { API_BASE_URL } from './api-base-url.js'
import { fetchWithAuth } from './auth-session.js'
import {
  buildMailtoHref,
  getLatestAdminReply,
  readSupportErrorMessage,
} from './support-helpers.js'
import { useOptionalStudentLanguage } from './i18n/StudentLanguageContext.jsx'
import './SupportCenter.css'

const ticketCategories = [
  'Account and Login',
  'Course and Enrollment',
  'Assignments and Results',
  'Payments and Purchases',
  'Technical Issue',
  'Other',
]
const priorities = ['Low', 'Medium', 'High']

function getToken(t) {
  const storedAuth = sessionStorage.getItem('lms.auth')
  let token
  try {
    token = storedAuth ? JSON.parse(storedAuth)?.token : null
  } catch {
    throw new Error(t ? t('common.settingsSessionInvalid') : 'Your saved session is invalid. Please sign in again.')
  }
  if (typeof token !== 'string' || !token) {
    throw new Error(t ? t('common.settingsSessionExpired') : 'Your session has expired. Please sign in again.')
  }
  return token
}

async function supportRequest(path, options = {}, t) {
  const headers = new Headers(options.headers)
  const token = getToken(t)
  headers.set('Authorization', `Bearer ${token}`)
  if (options.body && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json')
  }
  const response = await fetchWithAuth(
    `${API_BASE_URL}/support${path}`,
    {
      cache: 'no-store',
      ...options,
      headers,
    },
    API_BASE_URL,
    token,
  )
  let result
  try {
    result = await response.json()
  } catch {
    throw new Error(t ? t('common.serverInvalidResponse') : 'The server returned an invalid response. Please try again.')
  }
  if (!response.ok) {
    throw new Error(readSupportErrorMessage(result, t ? t('support.supportRequestFailed') : 'The support request failed.'))
  }
  return result
}

async function complaintRequest(path, options = {}, t) {
  const headers = new Headers(options.headers)
  const token = getToken(t)
  headers.set('Authorization', `Bearer ${token}`)
  if (options.body) headers.set('Content-Type', 'application/json')
  const response = await fetchWithAuth(
    `${API_BASE_URL}/complaints${path}`,
    {
      cache: 'no-store',
      ...options,
      headers,
    },
    API_BASE_URL,
    token,
  )
  let result
  try {
    result = await response.json()
  } catch {
    throw new Error(t ? t('common.serverInvalidResponse') : 'The server returned an invalid response. Please try again.')
  }
  if (!response.ok) {
    throw new Error(readSupportErrorMessage(result, t ? t('support.complaintRequestFailed') : 'The complaint request failed.'))
  }
  return result
}

async function feedbackRequest(path, options = {}, t) {
  const headers = new Headers(options.headers)
  const token = getToken(t)
  headers.set('Authorization', `Bearer ${token}`)
  if (options.body) headers.set('Content-Type', 'application/json')
  const response = await fetchWithAuth(
    `${API_BASE_URL}/feedback${path}`,
    {
      cache: 'no-store',
      ...options,
      headers,
    },
    API_BASE_URL,
    token,
  )
  let result
  try {
    result = await response.json()
  } catch {
    throw new Error(t ? t('common.serverInvalidResponse') : 'The server returned an invalid response. Please try again.')
  }
  if (!response.ok) {
    throw new Error(readSupportErrorMessage(result, t ? t('support.feedbackRequestFailed') : 'The feedback request failed.'))
  }
  return result
}

function Icon({ name }) {
  const paths = {
    email: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m4 7 8 6 8-6" /></>,
    ticket: <><path d="M4 5h16v4a3 3 0 0 0 0 6v4H4v-4a3 3 0 0 0 0-6z" /><path d="M12 8v2m0 4v2" /></>,
    message: <><path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5 8 8 0 0 1-3.5-.8L4 20l1.5-4A7.5 7.5 0 1 1 20 11.5Z" /><path d="M8 11h.01M12 11h.01M16 11h.01" /></>,
    faq: <><circle cx="12" cy="12" r="9" /><path d="M9.6 9a2.5 2.5 0 1 1 4.5 1.5c-.9 1.1-2.1 1.3-2.1 3m0 3h.01" /></>,
    list: <><path d="M9 6h11M9 12h11M9 18h11" /><path d="M4 6h.01M4 12h.01M4 18h.01" /></>,
    search: <><circle cx="10.8" cy="10.8" r="6.8" /><path d="m16 16 4.5 4.5" /></>,
    arrow: <><path d="M5 12h14m-6-6 6 6-6 6" /></>,
    upload: <><path d="M12 16V4m-5 5 5-5 5 5" /><path d="M5 14v5h14v-5" /></>,
    download: <><path d="M12 4v12m-5-5 5 5 5-5" /><path d="M5 19h14" /></>,
    tag: <><path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V4h9l8.6 8.6a.6.6 0 0 1 0 .8Z" /><circle cx="7.5" cy="8" r="1" /></>,
    grid: <><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></>,
    flag: <><path d="M5 21V5m0 0c5-4 9 4 14 0v11c-5 4-9-4-14 0" /></>,
    document: <><path d="M7 3h7l5 5v13H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z" /><path d="M14 3v6h6M9 13h6m-6 4h6" /></>,
    send: <><path d="m22 2-7 20-4-9-9-4Z" /><path d="M22 2 11 13" /></>,
    reset: <><path d="M3 12a9 9 0 1 0 2.6-6.4L3 8" /><path d="M3 3v5h5" /><path d="M12 7v5l3 2" /></>,
    cloudUpload: <><path d="M17.5 19H9a7 7 0 1 1 6.7-9h1.8a4.5 4.5 0 0 1 0 9Z" /><path d="m9 15 3-3 3 3m-3-3v7" /></>,
  }
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[name] || paths.faq}
    </svg>
  )
}

function SupportPage({ eyebrow, title, children, backTo = '/student/help', backLabel, className = '' }) {
  const { t } = useOptionalStudentLanguage()
  const resolvedBackLabel = backLabel || t('support.backToHelpCenter')
  return (
    <div className="support-center-page">
      <Link className="support-back-link" to={backTo}><span aria-hidden="true">←</span> {resolvedBackLabel}</Link>
      <section className={`student-panel student-route-page support-page-panel ${className}`}>
        <div className="student-section-heading">
          <div>
            <span className="student-eyebrow">{eyebrow}</span>
            <h2>{title}</h2>
          </div>
        </div>
        {children}
      </section>
    </div>
  )
}

function SupportEmptyState({ title, description }) {
  return (
    <div className="support-empty-state">
      <span className="support-empty-state__icon"><Icon name="ticket" /></span>
      <h3>{title}</h3>
      <p>{description}</p>
    </div>
  )
}

export function HelpCenterHome() {
  const { t } = useOptionalStudentLanguage()
  const cards = [
    { title: t('support.cardEmailTitle'), description: t('support.cardEmailDesc'), icon: 'email', to: '/student/help/email' },
    { title: t('support.cardTicketTitle'), description: t('support.cardTicketDesc'), icon: 'ticket', to: '/student/help/submit-ticket' },
    { title: t('support.cardFeedbackTitle'), description: t('support.cardFeedbackDesc'), icon: 'message', to: '/student/help/feedback' },
    { title: t('support.cardFaqsTitle'), description: t('support.cardFaqsDesc'), icon: 'faq', to: '/student/help/faqs' },
    { title: t('support.cardRequestsTitle'), description: t('support.cardRequestsDesc'), icon: 'list', to: '/student/help/requests' },
  ]

  return (
    <div className="support-center-page">
      <section className="support-center-hero">
        <span className="student-eyebrow">{t('support.heroEyebrow')}</span>
        <h1>{t('support.heroTitle')}</h1>
        <p>{t('support.heroSubtitle')}</p>
      </section>
      <div className="support-center-options">
        {cards.map((card) => (
          <Link className="student-panel support-option-card" to={card.to} key={card.to}>
            <span className="support-option-card__icon"><Icon name={card.icon} /></span>
            <span className="support-option-card__copy">
              <strong>{card.title}</strong>
              <small>{card.description}</small>
            </span>
            <Icon name="arrow" />
          </Link>
        ))}
      </div>
    </div>
  )
}

export function EmailSupportPage({ user }) {
  const { t } = useOptionalStudentLanguage()
  const [profile, setProfile] = useState({
    fullName: user?.fullName || '',
    email: user?.email || '',
  })
  const [supportEmail, setSupportEmail] = useState('')
  const [subject, setSubject] = useState('')
  const [message, setMessage] = useState('')
  const [profileError, setProfileError] = useState('')
  const [isLoadingProfile, setIsLoadingProfile] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [savedRequestId, setSavedRequestId] = useState('')
  const [mailtoFallbackHref, setMailtoFallbackHref] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const submissionLock = useRef(false)

  useEffect(() => {
    let active = true
    complaintRequest('/profile', {}, t)
      .then((result) => {
        if (!result.student) throw new Error(t('support.profileLoadError'))
        if (active) {
          setProfile(result.student)
          if (typeof result.supportEmail === 'string' && result.supportEmail.trim()) {
            setSupportEmail(result.supportEmail.trim())
          }
        }
      })
      .catch((profileRequestError) => {
        if (active) {
          setProfileError(profileRequestError instanceof Error
            ? profileRequestError.message
            : t('support.profileLoadError'))
        }
      })
      .finally(() => {
        if (active) setIsLoadingProfile(false)
      })
    return () => { active = false }
  }, [t])

  async function submitEmail(event) {
    event.preventDefault()
    if (submissionLock.current) return
    submissionLock.current = true
    setIsSubmitting(true)
    setError('')
    setNotice('')
    setSavedRequestId('')
    setMailtoFallbackHref('')
    const draftSubject = subject
    const draftMessage = message
    try {
      const result = await complaintRequest('/email-support', {
        method: 'POST',
        body: JSON.stringify({ subject: draftSubject, message: draftMessage }),
      }, t)
      const resolvedSupportEmail = typeof result.supportEmail === 'string' && result.supportEmail.trim()
        ? result.supportEmail.trim()
        : supportEmail
      if (resolvedSupportEmail) setSupportEmail(resolvedSupportEmail)
      setSubject('')
      setMessage('')
      const requestId = result.complaint?.complaintId || ''
      setSavedRequestId(requestId)
      if (result.emailSent === false) {
        setError(result.message || t('support.emailSavedNoticeFallback'))
        setMailtoFallbackHref(buildMailtoHref(resolvedSupportEmail, draftSubject, draftMessage, profile))
      } else {
        setNotice(t('support.emailSentSuccess', { id: requestId }).replace(/\s{2,}/g, ' ').trim())
      }
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : t('support.emailSubmitError'))
      if (supportEmail) {
        setMailtoFallbackHref(buildMailtoHref(supportEmail, draftSubject, draftMessage, profile))
      }
    } finally {
      submissionLock.current = false
      setIsSubmitting(false)
    }
  }

  const directMailtoHref = buildMailtoHref(supportEmail, subject, message, profile)

  return (
    <SupportPage eyebrow={t('support.emailEyebrow')} title={t('support.cardEmailTitle')}>
      <p className="support-page-intro">
        {t('support.emailIntro')}
        {supportEmail ? <> {t('support.emailSentTo')} <strong>{supportEmail}</strong>.</> : null}
      </p>
      {isLoadingProfile ? <p className="support-loading" role="status">{t('support.loadingProfile')}</p> : profileError ? (
        <div className="support-notice is-error" role="alert">
          <p>{profileError}</p>
          {directMailtoHref ? (
            <p className="support-mailto-fallback">
              {t('support.reachViaEmailApp')}{' '}
              <a href={directMailtoHref}>{supportEmail}</a>
            </p>
          ) : null}
        </div>
      ) : (
        <form className="support-form" onSubmit={submitEmail}>
          <div className="support-form__grid">
            <label>{t('support.nameLabel')}<input autoComplete="name" value={profile.fullName || ''} readOnly required /></label>
            <label>{t('support.emailLabel')}<input type="email" autoComplete="email" value={profile.email || ''} readOnly required /></label>
          </div>
          <label>{t('support.subjectLabel')}<input value={subject} onChange={(event) => {
            setSubject(event.currentTarget.value)
            setError('')
          }} required minLength={3} maxLength={160} disabled={isSubmitting} /></label>
          <label>{t('support.messageLabel')}<textarea value={message} onChange={(event) => {
            setMessage(event.currentTarget.value)
            setError('')
          }} required minLength={10} maxLength={10000} rows={7} disabled={isSubmitting} /></label>
          {error && (
            <div className="support-notice is-error" role="alert">
              <p>{error}</p>
              {mailtoFallbackHref && (
                <p className="support-mailto-fallback">
                  {t('support.openEmailAppPrompt')}{' '}
                  <a href={mailtoFallbackHref}>{t('support.emailTarget', { email: supportEmail })}</a>
                </p>
              )}
            </div>
          )}
          {notice && (
            <div className="support-notice is-success" role="status">
              <p>{notice}</p>
              {savedRequestId && (
                <p className="support-mailto-fallback">
                  <Link to="/student/help/requests">{t('support.viewInRequests')}</Link>
                </p>
              )}
            </div>
          )}
          <div className="support-email-actions">
            <button className="student-button" type="submit" disabled={isSubmitting}>
              {isSubmitting ? t('common.sending') : t('support.sendSupportMessage')}
            </button>
            {directMailtoHref && (
              <a className="support-text-button" href={directMailtoHref}>
                {t('support.openInEmailApp', { email: supportEmail })}
              </a>
            )}
          </div>
        </form>
      )}
    </SupportPage>
  )
}

function fileAsBase64(file, t) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result !== 'string') {
        reject(new Error(t('support.attachmentReadError')))
        return
      }
      resolve(reader.result.slice(reader.result.indexOf(',') + 1))
    }
    reader.onerror = () => reject(new Error(t('support.attachmentReadError')))
    reader.readAsDataURL(file)
  })
}

export function SubmitSupportTicketPage() {
  const { t, formatNumber } = useOptionalStudentLanguage()
  const navigate = useNavigate()
  const fileInputRef = useRef(null)
  const [values, setValues] = useState({ subject: '', category: '', priority: 'Medium', description: '' })
  const [otherCategoryDetail, setOtherCategoryDetail] = useState('')
  const [file, setFile] = useState(null)
  const [error, setError] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)

  function updateValue(event) {
    const { name, value } = event.currentTarget
    setValues((current) => ({ ...current, [name]: value }))
    if (name === 'category' && value !== 'Other') setOtherCategoryDetail('')
    setError('')
  }

  function updateOtherCategoryDetail(event) {
    setOtherCategoryDetail(event.currentTarget.value)
    setError('')
  }

  function setSelectedFile(selected, input) {
    if (selected && (selected.size > 5 * 1024 * 1024 || !['image/png', 'image/jpeg', 'image/webp', 'application/pdf'].includes(selected.type))) {
      setFile(null)
      if (input) input.value = ''
      else if (fileInputRef.current) fileInputRef.current.value = ''
      setError(t('support.fileSizeTypeError'))
      return
    }
    setFile(selected)
    setError('')
  }

  function updateFile(event) {
    setSelectedFile(event.currentTarget.files?.[0] || null, event.currentTarget)
  }

  function resetTicketForm() {
    setValues({ subject: '', category: '', priority: 'Medium', description: '' })
    setOtherCategoryDetail('')
    setFile(null)
    if (fileInputRef.current) fileInputRef.current.value = ''
    setError('')
  }

  async function submitTicket(event) {
    event.preventDefault()
    const otherDetails = values.category === 'Other' ? otherCategoryDetail.trim() : ''
    if (values.category === 'Other' && !otherDetails) {
      setError(t('support.otherCategoryRequired'))
      return
    }
    const description = otherDetails
      ? `${values.description.trim()}\n\nOther category: ${otherDetails}`
      : values.description.trim()
    if (description.length > 10000) {
      setError(t('support.descriptionLengthError'))
      return
    }
    setIsSubmitting(true)
    setError('')
    try {
      const attachment = file
        ? { fileName: file.name, contentType: file.type, data: await fileAsBase64(file, t) }
        : undefined
      const result = await supportRequest('/tickets', {
        method: 'POST',
        body: JSON.stringify({ ...values, description, ...(attachment ? { attachment } : {}) }),
      }, t)
      navigate(`/student/help/requests/${encodeURIComponent(result.ticket.ticketId)}`, {
        replace: true,
        state: { created: true },
      })
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : t('support.ticketSubmitError'))
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <SupportPage eyebrow={t('support.ticketEyebrow')} title={t('support.ticketTitle')} className="support-ticket-page-panel">
      <div className="support-ticket-layout">
        <form className="support-form support-ticket-form" onSubmit={submitTicket}>
          <h3 className="support-ticket-form-heading">{t('support.ticketFormHeading')}</h3>
          <label className="support-ticket-field">
            <span className="support-ticket-label">{t('support.subjectLabel')} <b>*</b></span>
            <span className="support-ticket-control">
              <Icon name="tag" />
              <input name="subject" autoComplete="off" value={values.subject} onChange={updateValue} required minLength={3} maxLength={160} placeholder={t('support.subjectPlaceholder')} />
            </span>
          </label>
          <div className="support-form__grid">
            <label className="support-ticket-field">
              <span className="support-ticket-label">{t('support.categoryLabel')} <b>*</b></span>
              <span className="support-ticket-control">
                <Icon name="grid" />
                <select name="category" value={values.category} onChange={updateValue} required>
                  <option value="">{t('support.chooseCategory')}</option>
                  {ticketCategories.map((category) => (
                    <option key={category} value={category}>
                      {t(`support.categories.${category}`, undefined, category)}
                    </option>
                  ))}
                </select>
                <span className="support-ticket-chevron" aria-hidden="true" />
              </span>
            </label>
            <label className="support-ticket-field">
              <span className="support-ticket-label">{t('support.priorityLabel')} <b>*</b></span>
              <span className="support-ticket-control">
                <Icon name="flag" />
                <select name="priority" value={values.priority} onChange={updateValue} required>
                  {priorities.map((priority) => (
                    <option key={priority} value={priority}>
                      {t(`support.priorities.${priority}`, undefined, priority)}
                    </option>
                  ))}
                </select>
                <span className="support-ticket-chevron" aria-hidden="true" />
              </span>
            </label>
          </div>
          {values.category === 'Other' && (
            <label className="support-ticket-field">
              <span className="support-ticket-label">{t('support.otherCategoryLabel')} <b>*</b></span>
              <span className="support-ticket-control">
                <Icon name="message" />
                <input
                  name="otherCategoryDetail"
                  value={otherCategoryDetail}
                  onChange={updateOtherCategoryDetail}
                  required
                  maxLength={500}
                  placeholder={t('support.pleaseSpecify')}
                />
              </span>
            </label>
          )}
          <label className="support-ticket-field">
            <span className="support-ticket-label">{t('support.detailedDescriptionLabel')} <b>*</b></span>
            <span className="support-ticket-textarea-wrap">
              <Icon name="document" />
              <textarea name="description" value={values.description} onChange={updateValue} required minLength={10} maxLength={10000} rows={5} placeholder={t('support.descriptionPlaceholder')} />
            </span>
            <span className="support-ticket-character-count">{formatNumber(values.description.length)} / {formatNumber(10000)}</span>
          </label>
          <label
            className="support-ticket-upload"
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => {
              event.preventDefault()
              setSelectedFile(event.dataTransfer.files?.[0] || null)
            }}
          >
            <input ref={fileInputRef} type="file" accept="image/png,image/jpeg,image/webp,application/pdf" onChange={updateFile} />
            <Icon name="cloudUpload" />
            <span className="support-ticket-upload__copy">
              <span><strong>{t('support.clickToUpload')}</strong> {t('support.dragAndDrop')}</span>
              <small>{t('support.attachmentHint')}{file ? ` · ${t('support.selectedFile', { name: file.name })}` : ''}</small>
            </span>
          </label>
          {error && <div className="support-notice is-error" role="alert">{error}</div>}
          <div className="support-ticket-actions">
            <button className="student-button support-ticket-submit" type="submit" disabled={isSubmitting}>
              <Icon name="send" /> {isSubmitting ? t('common.submitting') : t('support.submitTicketButton')}
            </button>
            <button className="support-ticket-reset" type="button" onClick={resetTicketForm} disabled={isSubmitting}>
              <Icon name="reset" /> {t('support.resetButton')}
            </button>
          </div>
        </form>
      </div>
    </SupportPage>
  )
}

export function SubmitComplaintPage() {
  const { t } = useOptionalStudentLanguage()
  const [profile, setProfile] = useState(null)
  const [isLoadingProfile, setIsLoadingProfile] = useState(true)
  const [profileError, setProfileError] = useState('')
  const [values, setValues] = useState({ subject: '', category: '', description: '' })
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)

  useEffect(() => {
    let active = true
    complaintRequest('/profile', {}, t)
      .then((result) => {
        if (!result.student) throw new Error(t('support.profileLoadError'))
        if (active) setProfile(result.student)
      })
      .catch((requestError) => {
        if (active) {
          setProfileError(requestError instanceof Error
            ? requestError.message
            : t('support.profileLoadError'))
        }
      })
      .finally(() => {
        if (active) setIsLoadingProfile(false)
      })
    return () => { active = false }
  }, [t])

  function updateValue(event) {
    const { name, value } = event.currentTarget
    setValues((current) => ({ ...current, [name]: value }))
    setError('')
    setNotice('')
  }

  async function submitComplaint(event) {
    event.preventDefault()
    setIsSubmitting(true)
    setError('')
    setNotice('')
    try {
      const result = await complaintRequest('/', {
        method: 'POST',
        body: JSON.stringify(values),
      }, t)
      setValues({ subject: '', category: '', description: '' })
      setNotice(t('support.complaintSubmitted', { id: result.complaint?.complaintId || '' }).replace(/\s{2,}/g, ' ').trim())
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : t('support.complaintSubmitError'))
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <SupportPage eyebrow={t('support.complaintEyebrow')} title={t('support.complaintTitle')}>
      <p className="support-page-intro">{t('support.complaintIntro')}</p>
      {isLoadingProfile ? <p className="support-loading" role="status">{t('support.loadingProfile')}</p> : profileError ? (
        <div className="support-notice is-error" role="alert">{profileError}</div>
      ) : profile ? (
        <form className="support-form" onSubmit={submitComplaint}>
          <div className="support-form__grid">
            <label>{t('support.fullNameLabel')}<input value={profile.fullName || t('common.notAvailable')} readOnly /></label>
            <label>{t('support.emailLabel')}<input value={profile.email || t('common.notAvailable')} readOnly /></label>
            {profile.studentType === 'college' && (
              <>
                <label>{t('support.studentIdLabel')}<input value={profile.studentId || t('common.notAvailable')} readOnly /></label>
                <label>{t('support.collegeIdLabel')}<input value={profile.collegeId || t('common.notAvailable')} readOnly /></label>
              </>
            )}
          </div>
          <label>{t('support.subjectLabel')}<input name="subject" value={values.subject} onChange={updateValue} required minLength={3} maxLength={160} /></label>
          <label>{t('support.categoryLabel')}
            <select name="category" value={values.category} onChange={updateValue} required>
              <option value="">{t('support.chooseCategory')}</option>
              {ticketCategories.map((category) => (
                <option key={category} value={category}>
                  {t(`support.categories.${category}`, undefined, category)}
                </option>
              ))}
            </select>
          </label>
          <label>{t('support.detailedDescriptionLabel')}<textarea name="description" value={values.description} onChange={updateValue} required minLength={10} maxLength={10000} rows={7} /></label>
          {error && <div className="support-notice is-error" role="alert">{error}</div>}
          {notice && <div className="support-notice is-success" role="status">{notice}</div>}
          <button className="student-button" type="submit" disabled={isSubmitting}>
            {isSubmitting ? t('common.submitting') : t('support.submitComplaintButton')}
          </button>
        </form>
      ) : null}
    </SupportPage>
  )
}

export function SupportRequestsPage() {
  const { t, formatDate } = useOptionalStudentLanguage()
  const [tickets, setTickets] = useState([])
  const [complaints, setComplaints] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const loadRequests = useCallback(async (isActive = () => true) => {
    setLoading(true)
    setError('')
    const [ticketsResult, complaintsResult] = await Promise.allSettled([
      supportRequest('/tickets/mine', {}, t),
      complaintRequest('/mine', {}, t),
    ])
    if (!isActive()) return
    if (ticketsResult.status === 'fulfilled') {
      setTickets(Array.isArray(ticketsResult.value.tickets) ? ticketsResult.value.tickets : [])
    }
    if (complaintsResult.status === 'fulfilled') {
      setComplaints(Array.isArray(complaintsResult.value.complaints) ? complaintsResult.value.complaints : [])
    }
    if (ticketsResult.status === 'rejected' && complaintsResult.status === 'rejected') {
      const reason = ticketsResult.reason
      setError(reason instanceof Error ? reason.message : t('support.loadRequestsError'))
    } else if (ticketsResult.status === 'rejected') {
      const reason = ticketsResult.reason
      setError(reason instanceof Error ? reason.message : t('support.loadTicketsError'))
    }
    setLoading(false)
  }, [t])

  useEffect(() => {
    let active = true
    loadRequests(() => active)
    return () => { active = false }
  }, [loadRequests])

  const hasRequests = tickets.length > 0 || complaints.length > 0

  return (
    <SupportPage eyebrow={t('support.requestsEyebrow')} title={t('support.requestsTitle')}>
      <div className="support-requests-toolbar">
        <Link className="student-button" to="/student/help/submit-ticket">
          {t('support.cardTicketTitle')}
        </Link>
        <button
          className="student-button student-button--quiet"
          type="button"
          onClick={() => loadRequests()}
          disabled={loading}
        >
          {loading ? t('common.refreshing') : t('common.refresh')}
        </button>
      </div>
      {loading ? <p className="support-loading" role="status">{t('support.loadingRequests')}</p> : error && !hasRequests ? (
        <div className="support-notice is-error" role="alert">{error}</div>
      ) : !hasRequests ? (
        <SupportEmptyState title={t('support.noRequestsTitle')} description={t('support.noRequestsDescription')} />
      ) : (
        <div className="support-requests-sections">
          {error && <div className="support-notice is-error" role="alert">{error}</div>}
          {tickets.length > 0 && (
            <div className="support-ticket-list">
              {tickets.map((ticket) => {
                const latestAdminReply = getLatestAdminReply(ticket.replies)
                const translatedCategory = t(`support.categories.${ticket.category}`, undefined, ticket.category)
                const translatedPriority = t(`support.priorities.${ticket.priority}`, undefined, ticket.priority)
                const translatedStatus = t(`support.statuses.${ticket.status}`, undefined, ticket.status)
                return (
                  <Link className="support-ticket-row" to={`/student/help/requests/${encodeURIComponent(ticket.ticketId)}`} key={ticket.ticketId}>
                    <span className="support-ticket-row__main">
                      <strong>{ticket.subject}</strong>
                      <small>{ticket.ticketId} · {translatedCategory} · {t('support.priorityTag', { priority: translatedPriority })}</small>
                      {ticket.description && (
                        <span className="support-ticket-row__description">{ticket.description}</span>
                      )}
                      {latestAdminReply && (
                        <span className="support-ticket-row__reply">
                          {t('support.supportReplyPrefix')} {latestAdminReply.message}
                        </span>
                      )}
                    </span>
                    <span className="support-ticket-row__meta">
                      <span className={`support-status is-${ticket.status.toLowerCase().replaceAll(' ', '-')}`}>{translatedStatus}</span>
                      <small>{formatDate(ticket.createdAt, { dateStyle: 'medium', timeStyle: 'short' })}</small>
                    </span>
                  </Link>
                )
              })}
            </div>
          )}
          {complaints.length > 0 && (
            <section className="support-complaints-history">
              <h3>{t('support.emailSupportAndComplaints')}</h3>
              <div className="support-ticket-list">
                {complaints.map((item) => {
                  const latestReply = getLatestAdminReply(item.replies)
                  const rawStatus = item.status || 'Unsolved'
                  const translatedStatus = t(`support.statuses.${rawStatus}`, undefined, rawStatus)
                  const sourceLabel = item.source === 'Email Support'
                    ? t('support.cardEmailTitle')
                    : t(`support.categories.${item.category}`, undefined, item.category)
                  return (
                    <article className="support-ticket-row support-ticket-row--static" key={item.complaintId || item.id}>
                      <span className="support-ticket-row__main">
                        <strong>{item.subject}</strong>
                        <small>{item.complaintId} · {sourceLabel}</small>
                        {item.description && (
                          <span className="support-ticket-row__description">{item.description}</span>
                        )}
                        {latestReply && (
                          <span className="support-ticket-row__reply">
                            {t('support.supportReplyPrefix')} {latestReply.message}
                          </span>
                        )}
                      </span>
                      <span className="support-ticket-row__meta">
                        <span className={`support-status is-${String(rawStatus).toLowerCase().replaceAll(' ', '-')}`}>
                          {translatedStatus}
                        </span>
                        <small>{formatDate(item.createdAt, { dateStyle: 'medium', timeStyle: 'short' })}</small>
                      </span>
                    </article>
                  )
                })}
              </div>
            </section>
          )}
        </div>
      )}
    </SupportPage>
  )
}

export function SupportTicketDetailPage() {
  const { t, formatDate } = useOptionalStudentLanguage()
  const { ticketId } = useParams()
  const navigate = useNavigate()
  const [ticket, setTicket] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [reply, setReply] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [notice, setNotice] = useState('')

  useEffect(() => {
    let active = true
    setLoading(true)
    setError('')
    supportRequest(`/tickets/mine/${encodeURIComponent(ticketId)}`, {}, t)
      .then((result) => {
        if (active) setTicket(result.ticket)
      })
      .catch((requestError) => {
        if (active) setError(requestError instanceof Error ? requestError.message : t('support.loadRequestError'))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => { active = false }
  }, [ticketId, t])

  async function sendReply(event) {
    event.preventDefault()
    setIsSubmitting(true)
    setError('')
    try {
      const result = await supportRequest(`/tickets/mine/${encodeURIComponent(ticketId)}/replies`, {
        method: 'POST',
        body: JSON.stringify({ message: reply }),
      }, t)
      setTicket(result.ticket)
      setReply('')
      setNotice(t('support.replyAdded'))
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : t('support.replyError'))
    } finally {
      setIsSubmitting(false)
    }
  }

  async function downloadAttachment() {
    try {
      const token = getToken(t)
      const response = await fetchWithAuth(
        `${API_BASE_URL}/support/tickets/mine/${encodeURIComponent(ticketId)}/attachment?id=${encodeURIComponent(ticket.attachment.id)}`,
        { headers: { Authorization: `Bearer ${token}` } },
        API_BASE_URL,
        token,
      )
      if (!response.ok) {
        const result = await response.json().catch(() => ({}))
        throw new Error(result.message || t('support.attachmentDownloadError'))
      }
      const url = URL.createObjectURL(await response.blob())
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = ticket.attachment.fileName
      anchor.click()
      URL.revokeObjectURL(url)
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : t('support.attachmentDownloadError'))
    }
  }

  const canReply = ticket && ['Open', 'Waiting for User'].includes(ticket.status)
  const created = window.history.state?.usr?.created

  return (
    <SupportPage eyebrow={ticket?.ticketId || t('support.detailEyebrowFallback')} title={ticket?.subject || t('support.detailTitleFallback')}>
      {loading ? <p className="support-loading" role="status">{t('support.loadingRequest')}</p> : error && !ticket ? (
        <div className="support-notice is-error" role="alert">{error}</div>
      ) : ticket ? (
        <div className="support-ticket-detail">
          {created && <div className="support-notice is-success" role="status">{t('support.requestSubmittedBanner')} <strong>{ticket.ticketId}</strong></div>}
          {notice && <div className="support-notice is-success" role="status">{notice}</div>}
          {error && <div className="support-notice is-error" role="alert">{error}</div>}
          <div className="support-ticket-summary">
            <span><strong>{t('support.categoryLabel')}</strong>{t(`support.categories.${ticket.category}`, undefined, ticket.category)}</span>
            <span><strong>{t('support.priorityLabel')}</strong>{t(`support.priorities.${ticket.priority}`, undefined, ticket.priority)}</span>
            <span><strong>{t('results.colStatus')}</strong><span className={`support-status is-${ticket.status.toLowerCase().replaceAll(' ', '-')}`}>{t(`support.statuses.${ticket.status}`, undefined, ticket.status)}</span></span>
            <span><strong>{t('support.submittedLabel')}</strong>{formatDate(ticket.createdAt, { dateStyle: 'medium', timeStyle: 'short' })}</span>
          </div>
          <section className="support-ticket-description">
            <h3>{t('support.requestDetailsHeading')}</h3>
            <p>{ticket.description}</p>
            {ticket.attachment && (
              <button className="support-text-button" type="button" onClick={downloadAttachment}>
                <Icon name="download" /> {t('support.downloadAttachment', { fileName: ticket.attachment.fileName })}
              </button>
            )}
          </section>
          <section className="support-conversation">
            <h3>{t('support.conversationHeading')}</h3>
            {ticket.replies?.length ? ticket.replies.map((item) => (
              <article className={`support-message is-${item.authorRole}`} key={item._id}>
                <div><strong>{item.authorRole === 'admin' || item.authorRole === 'main_admin' ? t('support.supportTeam') : t('support.youLabel')}</strong><time>{formatDate(item.createdAt, { dateStyle: 'medium', timeStyle: 'short' })}</time></div>
                <p>{item.message}</p>
              </article>
            )) : <p className="support-muted">{t('support.noRepliesYet')}</p>}
          </section>
          <section className="support-status-history">
            <h3>{t('support.statusHistoryHeading')}</h3>
            {ticket.statusHistory?.length ? (
              <ol>{ticket.statusHistory.map((entry) => (
                <li key={entry._id}>
                  <span>{entry.from ? `${t(`support.statuses.${entry.from}`, undefined, entry.from)} → ` : ''}{t(`support.statuses.${entry.to}`, undefined, entry.to)}</span>
                  <time>{formatDate(entry.createdAt, { dateStyle: 'medium', timeStyle: 'short' })}</time>
                </li>
              ))}</ol>
            ) : <p className="support-muted">{t('support.noStatusChanges')}</p>}
          </section>
          {canReply && (
            <form className="support-form support-reply-form" onSubmit={sendReply}>
              <label>{t('support.replyLabel')}<textarea value={reply} onChange={(event) => setReply(event.currentTarget.value)} required maxLength={5000} rows={4} /></label>
              <button className="student-button" type="submit" disabled={isSubmitting}>{isSubmitting ? t('common.sending') : t('support.sendReply')}</button>
            </form>
          )}
          <button className="student-button student-button--quiet" type="button" onClick={() => navigate('/student/help/requests')}>{t('support.backToMyRequests')}</button>
        </div>
      ) : null}
    </SupportPage>
  )
}

export function SupportFaqPage() {
  const { t, dictionary } = useOptionalStudentLanguage()
  const [search, setSearch] = useState('')
  const normalizedSearch = search.trim().toLowerCase()
  const faqsByCategory = dictionary.support?.faqs || []
  const categories = faqsByCategory
    .map((item) => ({
      ...item,
      items: item.items.filter(([question, answer]) => `${question} ${answer} ${item.category}`.toLowerCase().includes(normalizedSearch)),
    }))
    .filter((item) => item.items.length)

  return (
    <SupportPage eyebrow={t('support.faqsEyebrow')} title={t('support.cardFaqsTitle')}>
      <label className="support-faq-search">
        <Icon name="search" />
        <input type="search" placeholder={t('support.faqsSearchPlaceholder')} value={search} onChange={(event) => setSearch(event.currentTarget.value)} />
      </label>
      {categories.length ? categories.map(({ category, items }) => (
        <section className="support-faq-category" key={category}>
          <h3>{category}</h3>
          {items.map(([question, answer]) => (
            <details className="support-faq-item" key={question}>
              <summary>{question}</summary>
              <p>{answer}</p>
            </details>
          ))}
        </section>
      )) : <SupportEmptyState title={t('support.noMatchingFaqsTitle')} description={t('support.noMatchingFaqsDescription')} />}
    </SupportPage>
  )
}

export function FeedbackPage() {
  const { t, formatDate, formatNumber } = useOptionalStudentLanguage()
  const [message, setMessage] = useState('')
  const [feedbackList, setFeedbackList] = useState([])
  const [loading, setLoading] = useState(true)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const loadMyFeedback = useCallback(async (isActive = () => true) => {
    setLoading(true)
    setError('')
    try {
      const result = await feedbackRequest('/mine', {}, t)
      if (isActive()) {
        setFeedbackList(Array.isArray(result.feedback) ? result.feedback : [])
      }
    } catch (requestError) {
      if (isActive()) {
        setError(requestError instanceof Error ? requestError.message : t('support.feedbackLoadError'))
      }
    } finally {
      if (isActive()) setLoading(false)
    }
  }, [t])

  useEffect(() => {
    let active = true
    loadMyFeedback(() => active)
    return () => { active = false }
  }, [loadMyFeedback])

  async function submitFeedback(event) {
    event.preventDefault()
    if (!message.trim()) {
      setError(t('support.enterFeedbackError'))
      return
    }
    setIsSubmitting(true)
    setError('')
    setNotice('')
    try {
      const result = await feedbackRequest('/', {
        method: 'POST',
        body: JSON.stringify({ message }),
      }, t)
      setMessage('')
      if (result.feedback) {
        setFeedbackList((current) => [result.feedback, ...current])
      }
      setNotice(t('support.feedbackSubmitSuccess'))
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : t('support.feedbackSubmitError'))
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <SupportPage eyebrow={t('support.feedbackEyebrow')} title={t('support.cardFeedbackTitle')}>
      <p className="support-page-intro">{t('support.feedbackIntro')}</p>
      <form className="support-form" onSubmit={submitFeedback}>
        <label>
          {t('support.yourFeedbackLabel')}
          <textarea
            value={message}
            onChange={(event) => {
              setMessage(event.currentTarget.value)
              setError('')
            }}
            required
            minLength={1}
            maxLength={5000}
            rows={5}
            placeholder={t('support.feedbackPlaceholder')}
            disabled={isSubmitting}
          />
        </label>
        <span className="support-ticket-character-count">{formatNumber(message.length)} / {formatNumber(5000)}</span>
        {error && <div className="support-notice is-error" role="alert">{error}</div>}
        {notice && <div className="support-notice is-success" role="status">{notice}</div>}
        <button className="student-button" type="submit" disabled={isSubmitting}>
          {isSubmitting ? t('common.submitting') : t('support.submitFeedbackButton')}
        </button>
      </form>
      <section className="support-complaints-history" aria-label={t('support.submittedFeedbackAria')}>
        <h3>{t('support.submittedFeedbackHeading')}</h3>
        {loading ? (
          <p className="support-loading" role="status">{t('support.loadingFeedback')}</p>
        ) : feedbackList.length === 0 ? (
          <p className="support-muted">{t('support.noFeedbackYet')}</p>
        ) : (
          <div className="support-ticket-list">
            {feedbackList.map((item) => {
              const latestReply = getLatestAdminReply(item.replies)
              return (
                <article className="support-ticket-row support-ticket-row--static" key={item._id || item.id}>
                  <span className="support-ticket-row__main">
                    <span className="support-ticket-row__description">{item.message}</span>
                    {latestReply && (
                      <span className="support-ticket-row__reply">
                        {t('support.adminReplyPrefix')} {latestReply.message}
                      </span>
                    )}
                  </span>
                  <span className="support-ticket-row__meta">
                    <small>{formatDate(item.createdAt, { dateStyle: 'medium', timeStyle: 'short' })}</small>
                  </span>
                </article>
              )
            })}
          </div>
        )}
      </section>
    </SupportPage>
  )
}
