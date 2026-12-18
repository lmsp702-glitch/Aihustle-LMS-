import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { API_BASE_URL } from './api-base-url.js'
import { fetchWithAuth, isInvalidSessionResponse } from './auth-session.js'
import AdminCertificateTemplateSettings from './AdminCertificateTemplateSettings.jsx'
import { useOptionalStudentLanguage } from './i18n/StudentLanguageContext.jsx'
import './SettingsPage.css'

const usernamePattern = /^[a-zA-Z0-9._-]{3,30}$/

function maskEmail(email) {
  const [localPart, domain] = String(email || '').split('@')
  if (!localPart || !domain) return ''
  return `${localPart[0]}${'*'.repeat(Math.max(3, Math.min(8, localPart.length - 1)))}@${domain}`
}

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

async function settingsRequest(path, options = {}, t) {
  const headers = new Headers(options.headers)
  headers.set('Authorization', `Bearer ${getToken(t)}`)
  if (options.body) headers.set('Content-Type', 'application/json')
  const response = await fetchWithAuth(
    `${API_BASE_URL}/settings${path}`,
    { ...options, headers },
    API_BASE_URL,
    headers.get('Authorization')?.replace(/^Bearer\s+/i, ''),
  )
  if (!response.ok) {
    const result = await response.json().catch(() => ({}))
    const error = new Error(result.message || (t ? t('settings.requestError') : 'The settings request could not be completed.'))
    error.status = response.status
    error.isInvalidSession = isInvalidSessionResponse(response, result)
    if (typeof result.retryAfterSeconds === 'number') {
      error.retryAfterSeconds = result.retryAfterSeconds
    }
    throw error
  }
  return response
}

function SettingsSection({ title, description, children, className = '' }) {
  return (
    <section className={`settings-section ${className}`.trim()}>
      <header className="settings-section__heading">
        <h2>{title}</h2>
        {description && <p>{description}</p>}
      </header>
      {children}
    </section>
  )
}

function ComingSoon({ label, children }) {
  return <p className="settings-coming-soon"><span>{label}</span>{children}</p>
}

function SettingsPage({
  user,
  onAccountUpdated,
  themePreference,
  onSetTheme,
  onLogout,
  standalone = false,
}) {
  const { t, formatDate } = useOptionalStudentLanguage()
  const hasCachedAccount = Boolean(user?.id && user?.username && user?.email)
  const [account, setAccount] = useState(() => hasCachedAccount ? user : null)
  const isCollegeStudent = account?.accountType === 'College Student'
    || account?.accountType === 'college'
    || account?.studentType === 'college'
    || (!account && user?.studentType === 'college')
  const [name, setName] = useState(() => hasCachedAccount ? user.fullName || '' : '')
  const [username, setUsername] = useState(() => hasCachedAccount ? user.username : '')
  const [emailInput, setEmailInput] = useState(() => hasCachedAccount ? user.email : '')
  const [verificationCode, setVerificationCode] = useState('')
  const [pendingEmail, setPendingEmail] = useState('')
  const [twoFactorEnabled, setTwoFactorEnabled] = useState(
    () => typeof user?.twoFactorEnabled === 'boolean' ? user.twoFactorEnabled : null,
  )
  const [twoFactorEnabledAt, setTwoFactorEnabledAt] = useState(user?.twoFactorEnabledAt || null)
  const [twoFactorEmail, setTwoFactorEmail] = useState(() => maskEmail(user?.email))
  const [isCheckingTwoFactor, setIsCheckingTwoFactor] = useState(true)
  const [twoFactorStatusError, setTwoFactorStatusError] = useState('')
  const [twoFactorChallenge, setTwoFactorChallenge] = useState(null)
  const [twoFactorCode, setTwoFactorCode] = useState('')
  const [twoFactorError, setTwoFactorError] = useState('')
  const [twoFactorNotice, setTwoFactorNotice] = useState('')
  const [isRequestingTwoFactor, setIsRequestingTwoFactor] = useState(false)
  const [isVerifyingTwoFactor, setIsVerifyingTwoFactor] = useState(false)
  const [isResendingTwoFactor, setIsResendingTwoFactor] = useState(false)
  const [twoFactorResendCountdown, setTwoFactorResendCountdown] = useState(0)
  const [usernameState, setUsernameState] = useState(() => hasCachedAccount ? 'current' : 'idle')
  const [profileError, setProfileError] = useState('')
  const [profileNotice, setProfileNotice] = useState('')
  const [isSavingProfile, setIsSavingProfile] = useState(false)
  const [emailError, setEmailError] = useState('')
  const [emailNotice, setEmailNotice] = useState('')
  const [isRequestingEmailCode, setIsRequestingEmailCode] = useState(false)
  const [isVerifyingEmail, setIsVerifyingEmail] = useState(false)
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showPasswords, setShowPasswords] = useState(false)
  const [passwordError, setPasswordError] = useState('')
  const [passwordNotice, setPasswordNotice] = useState('')
  const [isSavingPassword, setIsSavingPassword] = useState(false)
  const [pageError, setPageError] = useState('')
  const [isLoading, setIsLoading] = useState(!hasCachedAccount)
  const [exportState, setExportState] = useState({ loading: false, error: '', notice: '' })
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false)
  const [isDeletingAccount, setIsDeletingAccount] = useState(false)
  const [deletePassword, setDeletePassword] = useState('')
  const [deleteConfirmText, setDeleteConfirmText] = useState('')
  const [deleteError, setDeleteError] = useState('')
  const [deleteModalError, setDeleteModalError] = useState('')

  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const loadAccountSettings = useCallback(async ({ signal } = {}) => {
    setPageError('')
    setTwoFactorStatusError('')
    setIsCheckingTwoFactor(true)
    try {
      const response = await settingsRequest('/', signal ? { signal } : {}, t)
      const payload = await response.json().catch(() => null)
      const result = payload?.account
      if (!result || typeof result !== 'object' || typeof result.twoFactorEnabled !== 'boolean') {
        throw new Error(t('settings.twoFactorLoadError'))
      }
      if (!mountedRef.current || signal?.aborted) return
      const settingsAccount = (
        result.accountType === 'College Student' ||
        result.accountType === 'college' ||
        result.studentType === 'college'
      ) && result.studentId
        ? { ...result, username: result.studentId.trim().toLowerCase() }
        : result
      setAccount(settingsAccount)
      setName(settingsAccount.fullName)
      setUsername(settingsAccount.username)
      setEmailInput(result.email)
      setPendingEmail(result.pendingEmail || '')
      setUsernameState('current')
      setTwoFactorEnabled(result.twoFactorEnabled === true)
      setTwoFactorEnabledAt(result.twoFactorEnabledAt || null)
      setTwoFactorEmail(result.twoFactorEmail || maskEmail(result.email))
    } catch (error) {
      if (error?.name === 'AbortError' || signal?.aborted || !mountedRef.current) return
      if (error?.isInvalidSession) {
        onLogout?.()
        return
      }
      const message = error instanceof Error && error.message
        ? error.message
        : t('settings.twoFactorLoadError')
      setPageError(message)
      setTwoFactorStatusError(message)
    } finally {
      if (mountedRef.current && !signal?.aborted) {
        setIsCheckingTwoFactor(false)
        setIsLoading(false)
      }
    }
  }, [onLogout, t])

  useEffect(() => {
    const controller = new AbortController()
    loadAccountSettings({ signal: controller.signal })
    return () => controller.abort()
  }, [loadAccountSettings])

  useEffect(() => {
    if (!twoFactorChallenge || twoFactorResendCountdown <= 0) return undefined
    const timerId = window.setTimeout(
      () => setTwoFactorResendCountdown((current) => Math.max(0, current - 1)),
      1000,
    )
    return () => window.clearTimeout(timerId)
  }, [twoFactorChallenge, twoFactorResendCountdown])

  useEffect(() => {
    if (!account || !username.trim()) {
      setUsernameState('idle')
      return undefined
    }
    if (
      account.accountType === 'College Student' ||
      account.accountType === 'college' ||
      account.studentType === 'college'
    ) {
      setUsernameState('current')
      return undefined
    }
    const normalized = username.trim().toLowerCase()
    if (normalized === account.username) {
      setUsernameState('current')
      return undefined
    }
    if (!usernamePattern.test(normalized)) {
      setUsernameState('invalid')
      return undefined
    }
    const controller = new AbortController()
    setUsernameState('checking')
    const timeoutId = window.setTimeout(async () => {
      try {
        const query = new URLSearchParams({ username: normalized })
        const response = await settingsRequest(`/username-availability?${query}`, { signal: controller.signal }, t)
        const result = await response.json()
        if (controller.signal.aborted) return
        if (typeof result.available !== 'boolean' || typeof result.isCurrent !== 'boolean') {
          throw new Error(t('settings.usernameInvalidResponse'))
        }
        setUsernameState(result.isCurrent ? 'current' : result.available ? 'available' : 'taken')
      } catch (error) {
        if (error.name !== 'AbortError') setUsernameState('error')
      }
    }, 450)
    return () => {
      window.clearTimeout(timeoutId)
      controller.abort()
    }
  }, [username, account, t])

  async function saveProfile(event) {
    event.preventDefault()
    setProfileError('')
    setProfileNotice('')
    if (name.trim().length < 2 || name.trim().length > 120) {
      setProfileError(t('settings.displayNameLengthError'))
      return
    }
    if (!isCollegeStudent) {
      if (!usernamePattern.test(username.trim())) {
        setProfileError(t('settings.usernameValidationError'))
        return
      }
      if (!['available', 'current'].includes(usernameState)) {
        setProfileError(t('settings.usernameConfirmAvailableError'))
        return
      }
    }
    setIsSavingProfile(true)
    try {
      const response = await settingsRequest('/profile', {
        method: 'PATCH',
        body: JSON.stringify({ fullName: name, username }),
      }, t)
      const result = await response.json()
      setAccount(result.account)
      setName(result.account.fullName)
      setUsername(result.account.username)
      setEmailInput(result.account.email)
      setPendingEmail(result.account.pendingEmail || '')
      onAccountUpdated?.(result.account)
      setProfileNotice(t('settings.profileSaved'))
    } catch (error) {
      setProfileError(error instanceof Error ? error.message : t('settings.profileSaveError'))
    } finally {
      setIsSavingProfile(false)
    }
  }

  async function requestEmailChange() {
    setEmailError('')
    setEmailNotice('')
    const newEmail = emailInput.trim().toLowerCase()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmail) || newEmail.length > 254) {
      setEmailError(t('settings.enterValidEmail'))
      return
    }
    if (newEmail === account?.email?.toLowerCase()) {
      setEmailError(t('settings.enterNewEmail'))
      return
    }
    setIsRequestingEmailCode(true)
    try {
      const response = await settingsRequest('/email-change/request', {
        method: 'POST',
        body: JSON.stringify({ email: newEmail }),
      }, t)
      const result = await response.json()
      setPendingEmail(result.account.pendingEmail || '')
      setEmailNotice(result.message)
      setVerificationCode('')
    } catch (error) {
      setEmailError(error instanceof Error ? error.message : t('settings.codeSendError'))
    } finally {
      setIsRequestingEmailCode(false)
    }
  }

  async function verifyEmailChange() {
    setEmailError('')
    setEmailNotice('')
    if (!/^\d{8}$/.test(verificationCode.trim())) {
      setEmailError(t('settings.enterEightDigitCode'))
      return
    }
    setIsVerifyingEmail(true)
    try {
      const response = await settingsRequest('/email-change/verify', {
        method: 'POST',
        body: JSON.stringify({ code: verificationCode.trim() }),
      }, t)
      const result = await response.json()
      setAccount(result.account)
      setName(result.account.fullName)
      setUsername(result.account.username)
      setEmailInput(result.account.email)
      setPendingEmail('')
      setVerificationCode('')
      setTwoFactorEmail(maskEmail(result.account.email))
      onAccountUpdated?.(result.account)
      setEmailNotice(result.message)
    } catch (error) {
      setEmailError(error instanceof Error ? error.message : t('settings.emailVerifyError'))
    } finally {
      setIsVerifyingEmail(false)
    }
  }

  async function changePassword(event) {
    event.preventDefault()
    setPasswordError('')
    setPasswordNotice('')
    if (newPassword.length < 8 || new TextEncoder().encode(newPassword).length > 72) {
      setPasswordError(t('settings.passwordLengthError'))
      return
    }
    if (newPassword !== confirmPassword) {
      setPasswordError(t('settings.passwordMismatchError'))
      return
    }
    if (newPassword === currentPassword) {
      setPasswordError(t('settings.passwordSameError'))
      return
    }
    setIsSavingPassword(true)
    try {
      const response = await settingsRequest('/password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      }, t)
      const result = await response.json()
      setCurrentPassword('')
      setNewPassword('')
      setConfirmPassword('')
      setPasswordNotice(result.message)
    } catch (error) {
      setPasswordError(error instanceof Error ? error.message : t('settings.passwordChangeError'))
    } finally {
      setIsSavingPassword(false)
    }
  }

  async function beginTwoFactorChange(action) {
    if (action === 'disable' && !window.confirm(t('settings.disableConfirm'))) return
    setTwoFactorError('')
    setTwoFactorNotice('')
    setIsRequestingTwoFactor(true)
    try {
      const response = await settingsRequest('/two-factor/challenge', {
        method: 'POST',
        body: JSON.stringify({ action }),
      }, t)
      const result = await response.json()
      setTwoFactorChallenge(result)
      setTwoFactorCode('')
      setTwoFactorResendCountdown(result.resendAfterSeconds || 60)
      setTwoFactorEmail(result.maskedEmail || twoFactorEmail)
    } catch (error) {
      setTwoFactorError(error instanceof Error ? error.message : t('settings.twoFactorSendError'))
    } finally {
      setIsRequestingTwoFactor(false)
    }
  }

  async function resendTwoFactorCode() {
    if (!twoFactorChallenge?.challengeToken) return
    setTwoFactorError('')
    setTwoFactorNotice('')
    setIsResendingTwoFactor(true)
    try {
      const response = await settingsRequest('/two-factor/resend', {
        method: 'POST',
        body: JSON.stringify({ challengeToken: twoFactorChallenge.challengeToken }),
      }, t)
      const result = await response.json()
      setTwoFactorChallenge(result)
      setTwoFactorResendCountdown(result.resendAfterSeconds || 60)
      setTwoFactorEmail(result.maskedEmail || twoFactorEmail)
      setTwoFactorCode('')
    } catch (error) {
      if (typeof error?.retryAfterSeconds === 'number') {
        setTwoFactorResendCountdown(error.retryAfterSeconds)
      }
      setTwoFactorError(error instanceof Error ? error.message : t('settings.twoFactorResendError'))
    } finally {
      setIsResendingTwoFactor(false)
    }
  }

  async function verifyTwoFactorChange(event) {
    event.preventDefault()
    setTwoFactorError('')
    setTwoFactorNotice('')
    if (!/^\d{6}$/.test(twoFactorCode)) {
      setTwoFactorError(t('settings.enterSixDigitCode'))
      return
    }
    setIsVerifyingTwoFactor(true)
    try {
      const response = await settingsRequest('/two-factor/verify', {
        method: 'POST',
        body: JSON.stringify({
          challengeToken: twoFactorChallenge.challengeToken,
          code: twoFactorCode,
        }),
      }, t)
      const result = await response.json()
      setTwoFactorEnabled(result.account.twoFactorEnabled)
      setTwoFactorEnabledAt(result.account.twoFactorEnabledAt)
      setTwoFactorEmail(result.account.twoFactorEmail || twoFactorEmail)
      setTwoFactorChallenge(null)
      setTwoFactorCode('')
      setTwoFactorNotice(result.message)
      onAccountUpdated?.({
        twoFactorEnabled: result.account.twoFactorEnabled,
        twoFactorEnabledAt: result.account.twoFactorEnabledAt,
      })
    } catch (error) {
      setTwoFactorError(error instanceof Error ? error.message : t('settings.twoFactorVerifyError'))
    } finally {
      setIsVerifyingTwoFactor(false)
    }
  }

  async function cancelTwoFactorChange() {
    if (!twoFactorChallenge?.challengeToken) return
    setTwoFactorError('')
    try {
      await settingsRequest('/two-factor/cancel', {
        method: 'POST',
        body: JSON.stringify({ challengeToken: twoFactorChallenge.challengeToken }),
      }, t)
      setTwoFactorChallenge(null)
      setTwoFactorCode('')
      setTwoFactorResendCountdown(0)
    } catch (error) {
      if (error.status === 410) {
        setTwoFactorChallenge(null)
        setTwoFactorCode('')
        setTwoFactorResendCountdown(0)
        setTwoFactorError(t('settings.twoFactorExpired'))
        return
      }
      setTwoFactorError(error instanceof Error ? error.message : t('settings.twoFactorCancelError'))
    }
  }

  async function downloadData() {
    setExportState({ loading: true, error: '', notice: '' })
    try {
      const response = await settingsRequest('/data-export', {}, t)
      const blob = await response.blob()
      if (!blob.size) throw new Error(t('settings.emptyDataReportError'))
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = 'lms-account-data.json'
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      setExportState({ loading: false, error: '', notice: t('settings.dataReportSuccess') })
    } catch (error) {
      setExportState({
        loading: false,
        error: error instanceof Error ? error.message : t('settings.dataReportError'),
        notice: '',
      })
    }
  }

  function openDeleteDialog() {
    setDeleteError('')
    setDeleteModalError('')
    setDeletePassword('')
    setDeleteConfirmText('')
    setIsDeleteDialogOpen(true)
  }

  function closeDeleteDialog() {
    if (isDeletingAccount) return
    setIsDeleteDialogOpen(false)
    setDeleteModalError('')
    setDeletePassword('')
    setDeleteConfirmText('')
  }

  async function handleDeleteAccount(event) {
    if (event) event.preventDefault()
    if (isDeletingAccount) return

    if (account?.hasPassword && !deletePassword) {
      setDeleteModalError(t('settings.deletePasswordRequired'))
      return
    }

    if (deleteConfirmText.trim().toUpperCase() !== 'DELETE') {
      setDeleteModalError(t('settings.deleteTypeRequired'))
      return
    }

    setIsDeletingAccount(true)
    setDeleteModalError('')
    setDeleteError('')

    try {
      const response = await settingsRequest('/account', {
        method: 'DELETE',
        body: JSON.stringify({
          password: deletePassword,
          confirmText: deleteConfirmText.trim(),
        }),
      }, t)
      const result = await response.json().catch(() => ({}))

      sessionStorage.removeItem('lms.auth')
      sessionStorage.setItem(
        'lms.account_deleted_notice',
        result.message || t('settings.deleteAccountDeletedNotice'),
      )

      try {
        await fetch(`${API_BASE_URL}/auth/logout`, {
          method: 'POST',
          credentials: 'include',
        })
      } catch {
        // Continue even if server logout request fails
      }

      if (typeof onLogout === 'function') {
        onLogout()
      } else {
        window.location.replace('/')
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : t('settings.deleteAccountError')
      setDeleteModalError(message)
      setDeleteError(message)
      setIsDeletingAccount(false)
    }
  }

  const savedAccount = account || user
  const usernameMessage = {
    checking: t('settings.usernameChecking'),
    available: t('settings.usernameAvailable'),
    taken: t('settings.usernameTaken'),
    invalid: t('settings.usernameInvalid'),
    error: t('settings.usernameError'),
  }[usernameState]
  const rawAccountType = account?.accountType
  const isCollegeAccount = isCollegeStudent || account?.studentType === 'college' || user?.role === 'college_admin'
  const accountType = rawAccountType === 'hustler' || rawAccountType === 'Hustler'
    ? t('common.hustler')
    : rawAccountType === 'college' || rawAccountType === 'College Student'
      ? t('common.collegeStudent')
      : rawAccountType === 'College Admin'
        ? t('common.collegeAdmin')
        : rawAccountType === 'Platform Admin'
          ? t('common.platformAdmin')
          : rawAccountType || (
            user?.role === 'main_admin' || user?.role === 'college_admin'
              ? user.collegeId ? t('common.collegeAdmin') : t('common.platformAdmin')
              : user?.studentType === 'college' ? t('common.collegeStudent') : t('common.hustler')
          )
  const dashboardPath = {
    student: '/student/dashboard',
    main_admin: '/admin/dashboard',
    college_admin: '/college-admin/dashboard',
  }[user?.role] || '/student/dashboard'

  return (
    <div className={`settings-page${standalone ? ' settings-page--standalone' : ''}`}>
      {standalone && (
        <>
          <Link className="admin-back-dashboard" to={dashboardPath}>
            <span aria-hidden="true">←</span> {t('common.backToDashboard')}
          </Link>
          <header className="settings-page__standalone-heading">
          <span className="student-eyebrow">{t('settings.standaloneEyebrow')}</span>
          <h1>{t('settings.title')}</h1>
          <p>{t('settings.standaloneSubtitle')}</p>
          </header>
        </>
      )}
      <div className={standalone ? 'main-admin-settings__content-card' : undefined}>
      {isLoading ? <p className="settings-loading" role="status">{t('settings.loading')}</p> : !account ? (
        <div className="settings-two-factor__status-error" role="alert">
          <p className="settings-message is-error">{pageError || t('settings.loadFallbackError')}</p>
          <button
            className="settings-secondary-button"
            type="button"
            onClick={() => loadAccountSettings()}
            disabled={isCheckingTwoFactor}
          >
            {t('common.retry')}
          </button>
        </div>
      ) : (
        <>
          <SettingsSection
            title={t('settings.accountInfoTitle')}
            description={user?.role === 'student'
              ? isCollegeStudent
                ? t('settings.collegeStudentDesc')
                : t('settings.studentDesc')
              : t('settings.adminDesc')}
          >
            <form className="settings-form" onSubmit={saveProfile} noValidate>
              <div className="settings-account-summary">
                <div className="settings-avatar" aria-hidden="true">
                  {(savedAccount?.fullName || 'U').trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase()}
                </div>
                <div><strong>{savedAccount?.fullName || t('settings.accountHolderFallback')}</strong><span>{savedAccount?.email || t('common.emailUnavailable')}</span></div>
                <span className="settings-account-type">{accountType}</span>
              </div>
              <div className="settings-form__grid">
                <div className="settings-field-group settings-account-field--name">
                  <label htmlFor="settings-display-name">{t('settings.displayNameLabel')}</label>
                  <input id="settings-display-name" value={name} onChange={(event) => { setName(event.currentTarget.value); setProfileNotice('') }} autoComplete="name" required minLength={2} maxLength={120} />
                </div>
                <div className="settings-field-group settings-account-field--username">
                  <label htmlFor="settings-username">{isCollegeStudent ? t('settings.usernameCollegeLabel') : t('settings.usernameLabel')}</label>
                  <input
                    id="settings-username"
                    value={username}
                    onChange={(event) => { setUsername(event.currentTarget.value); setUsernameState('idle'); setProfileNotice('') }}
                    autoComplete="username"
                    readOnly={isCollegeStudent}
                    required={!isCollegeStudent}
                    minLength={isCollegeStudent ? undefined : 3}
                    maxLength={isCollegeStudent ? undefined : 30}
                    aria-describedby={isCollegeStudent ? undefined : usernameMessage ? 'settings-username-status' : undefined}
                  />
                  {isCollegeStudent
                    ? <small>{t('settings.usernameMatchesIdNote')}</small>
                    : usernameMessage && <small id="settings-username-status" className={`settings-field-status is-${usernameState}`} role="status">{usernameMessage}</small>}
                </div>
                {user?.role === 'student' ? (
                  <div className="settings-field-group settings-account-field--email">
                    <label htmlFor="settings-email">{t('settings.emailLabel')}</label>
                    <input
                      id="settings-email"
                      type="email"
                      value={emailInput}
                      onChange={(event) => {
                        setEmailInput(event.currentTarget.value)
                        setEmailError('')
                        setEmailNotice('')
                      }}
                      autoComplete="email"
                      aria-describedby="settings-email-note"
                    />
                    <small id="settings-email-note">
                      {pendingEmail ? t('settings.pendingEmailNote', { email: pendingEmail }) : t('settings.emailNoteDefault')}
                    </small>
                    <button className="settings-secondary-button" type="button" onClick={requestEmailChange} disabled={isRequestingEmailCode || isVerifyingEmail}>
                      {isRequestingEmailCode ? t('settings.sendingCode') : t('settings.sendVerificationCode')}
                    </button>
                    {pendingEmail && (
                      <span className="settings-email-verification">
                        <input
                          inputMode="numeric"
                          autoComplete="one-time-code"
                          value={verificationCode}
                          onChange={(event) => setVerificationCode(event.currentTarget.value.replace(/\D/g, '').slice(0, 8))}
                          placeholder={t('settings.eightDigitPlaceholder')}
                          aria-label={t('settings.emailCodeAria')}
                          maxLength={8}
                        />
                        <button className="settings-secondary-button" type="button" onClick={verifyEmailChange} disabled={isRequestingEmailCode || isVerifyingEmail}>
                          {isVerifyingEmail ? t('common.verifying') : t('settings.verifyEmail')}
                        </button>
                      </span>
                    )}
                  </div>
                ) : (
                  <div className="settings-field-group settings-account-field--email">
                    <label htmlFor="settings-email-readonly">{t('settings.emailLabel')}</label>
                    <input id="settings-email-readonly" value={savedAccount?.email || ''} readOnly />
                  </div>
                )}
                <div className="settings-field-group settings-account-field--type">
                  <label htmlFor="settings-account-type">{t('settings.accountTypeLabel')}</label>
                  <input id="settings-account-type" value={accountType || t('common.notAvailable')} readOnly />
                </div>
                {isCollegeAccount && (
                  <label>{t('settings.collegeLabel')}<input value={account?.collegeName || t('settings.collegeNameUnavailable')} readOnly /></label>
                )}
              </div>
              <div className="settings-photo-row">
                <div><strong>{t('settings.profilePhotoLabel')}</strong><span>{t('settings.profilePhotoNote')}</span></div>
                <span className="settings-pill">{t('common.comingSoon')}</span>
              </div>
              {profileError && <p className="settings-message is-error" role="alert">{profileError}</p>}
              {profileNotice && <p className="settings-message is-success" role="status">{profileNotice}</p>}
              {emailError && <p className="settings-message is-error" role="alert">{emailError}</p>}
              {emailNotice && <p className="settings-message is-success" role="status">{emailNotice}</p>}
              <button className="student-button" type="submit" disabled={isSavingProfile || isLoading || (!isCollegeStudent && !['available', 'current'].includes(usernameState))}>
                {isSavingProfile ? t('common.saving') : t('settings.saveAccountInfo')}
              </button>
            </form>
          </SettingsSection>

          {user?.role === 'main_admin' && (
            <SettingsSection
              title={t('settings.certificateManagementTitle')}
              description={t('settings.certificateManagementDesc')}
            >
              <AdminCertificateTemplateSettings onLogout={onLogout} />
            </SettingsSection>
          )}

          <SettingsSection title={t('settings.changePasswordTitle')} description={t('settings.changePasswordDesc')}>
            {account?.hasPassword ? (
              <form className="settings-form settings-password-form" onSubmit={changePassword}>
                <label>{t('settings.currentPasswordLabel')}<input type={showPasswords ? 'text' : 'password'} value={currentPassword} onChange={(event) => setCurrentPassword(event.currentTarget.value)} autoComplete="current-password" required /></label>
                <label>{t('settings.newPasswordLabel')}<input type={showPasswords ? 'text' : 'password'} value={newPassword} onChange={(event) => setNewPassword(event.currentTarget.value)} autoComplete="new-password" minLength={8} required /></label>
                <label>{t('settings.confirmNewPasswordLabel')}<input type={showPasswords ? 'text' : 'password'} value={confirmPassword} onChange={(event) => setConfirmPassword(event.currentTarget.value)} autoComplete="new-password" required /></label>
                <label className="settings-checkbox"><input type="checkbox" checked={showPasswords} onChange={(event) => setShowPasswords(event.currentTarget.checked)} />{t('settings.showPasswords')}</label>
                <ul className="settings-password-rules"><li className={newPassword.length >= 8 ? 'is-met' : ''}>{t('settings.ruleMinLength')}</li><li className={newPassword && newPassword === confirmPassword ? 'is-met' : ''}>{t('settings.ruleMatch')}</li><li>{t('settings.ruleMaxBytes')}</li></ul>
                {passwordError && <p className="settings-message is-error" role="alert">{passwordError}</p>}
                {passwordNotice && <p className="settings-message is-success" role="status">{passwordNotice}</p>}
                <button className="student-button" type="submit" disabled={isSavingPassword}>{isSavingPassword ? t('settings.updating') : t('settings.changePasswordButton')}</button>
              </form>
            ) : <ComingSoon label={t('common.comingSoon')}>{t('settings.googleNoPasswordNote')}</ComingSoon>}
          </SettingsSection>

          {user?.role === 'student' && (
            <SettingsSection
              title={t('settings.twoFactorTitle')}
              description={t('settings.twoFactorDesc')}
            >
              <div className="settings-two-factor">
                <div className="settings-two-factor__summary">
                  <div>
                    <strong>{t('settings.registeredEmail')}</strong>
                    <span>{twoFactorEmail || t('common.emailUnavailable')}</span>
                  </div>
                  <span className={`settings-pill${twoFactorEnabled ? ' is-connected' : ''}`}>
                    {isCheckingTwoFactor && twoFactorEnabled === null
                      ? t('settings.checkingStatus')
                      : twoFactorEnabled === true
                        ? t('settings.enabled')
                        : twoFactorEnabled === false
                          ? t('settings.disabled')
                          : t('settings.statusUnavailable')}
                  </span>
                </div>
                {twoFactorStatusError && (
                  <div className="settings-two-factor__status-error" role="alert">
                    <p className="settings-message is-error">{twoFactorStatusError}</p>
                    <button
                      className="settings-secondary-button"
                      type="button"
                      onClick={() => loadAccountSettings()}
                      disabled={isCheckingTwoFactor}
                    >
                      {t('common.retry')}
                    </button>
                  </div>
                )}
                {twoFactorChallenge ? (
                  <form className="settings-two-factor__verification" onSubmit={verifyTwoFactorChange}>
                    <p>
                      {t('settings.enterSixDigitPrompt')} <strong>{twoFactorChallenge.maskedEmail || twoFactorEmail}</strong>.{' '}
                      {t('settings.codeExpiresFiveMinutes')}
                    </p>
                    <label htmlFor="settings-two-factor-code">{t('settings.emailCodeAria')}</label>
                    <input
                      id="settings-two-factor-code"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      value={twoFactorCode}
                      onChange={(event) => {
                        setTwoFactorCode(event.currentTarget.value.replace(/\D/g, '').slice(0, 6))
                        setTwoFactorError('')
                      }}
                      placeholder={t('settings.sixDigitPlaceholder')}
                      maxLength={6}
                      required
                    />
                    <div className="settings-two-factor__actions">
                      <button className="student-button" type="submit" disabled={isVerifyingTwoFactor || isResendingTwoFactor}>
                        {isVerifyingTwoFactor ? t('common.verifying') : t('settings.verifyCode')}
                      </button>
                      <button
                        className="settings-secondary-button"
                        type="button"
                        onClick={resendTwoFactorCode}
                        disabled={isVerifyingTwoFactor || isResendingTwoFactor || twoFactorResendCountdown > 0}
                      >
                        {isResendingTwoFactor
                          ? t('common.sending')
                          : twoFactorResendCountdown > 0
                            ? t('settings.resendIn', { seconds: twoFactorResendCountdown })
                            : t('settings.resendCode')}
                      </button>
                      <button className="settings-secondary-button" type="button" onClick={cancelTwoFactorChange} disabled={isVerifyingTwoFactor || isResendingTwoFactor}>
                        {t('common.cancel')}
                      </button>
                    </div>
                  </form>
                ) : (
                  <label className="settings-two-factor__toggle">
                    <input
                      type="checkbox"
                      checked={twoFactorEnabled === true}
                      disabled={isCheckingTwoFactor || twoFactorEnabled === null || isLoading || isRequestingTwoFactor}
                      onChange={(event) => beginTwoFactorChange(event.currentTarget.checked ? 'enable' : 'disable')}
                    />
                    <span>
                      <strong>{twoFactorEnabled ? t('settings.twoFactorIsOn') : t('settings.enableTwoFactor')}</strong>
                      <small>
                        {twoFactorEnabled
                          ? t('settings.twoFactorActiveDetail', {
                            datePart: twoFactorEnabledAt
                              ? t('settings.twoFactorEnabledDatePart', { date: formatDate(twoFactorEnabledAt) })
                              : '',
                          })
                          : t('settings.twoFactorInactiveDetail')}
                      </small>
                    </span>
                    {isRequestingTwoFactor && <span className="settings-two-factor__spinner" role="status">{t('common.sending')}</span>}
                  </label>
                )}
                {twoFactorError && <p className="settings-message is-error" role="alert">{twoFactorError}</p>}
                {twoFactorNotice && <p className="settings-message is-success" role="status">{twoFactorNotice}</p>}
              </div>
            </SettingsSection>
          )}

          {user?.role !== 'main_admin' && user?.role !== 'student' && (
            <>
              <SettingsSection title={t('settings.connectedAccountsTitle')} description={t('settings.connectedAccountsDesc')}>
                <div className="settings-connected-account">
                  <span className="settings-google-mark" aria-hidden="true">G</span>
                  <div><strong>Google</strong><span>{account?.googleConnected ? `${t('settings.connected')}${account.googleEmail ? ` · ${account.googleEmail}` : ''}` : t('settings.notConnected')}</span></div>
                  <span className={`settings-pill${account?.googleConnected ? ' is-connected' : ''}`}>{account?.googleConnected ? t('settings.connected') : t('settings.notConnected')}</span>
                </div>
                <p className="settings-note">{t('settings.connectedAccountsNote')}</p>
              </SettingsSection>

              <SettingsSection title={t('settings.activeSessionsTitle')} description={t('settings.activeSessionsDesc')}>
                <ComingSoon label={t('common.comingSoon')}>{t('settings.activeSessionsComingSoon')}</ComingSoon>
              </SettingsSection>

              <SettingsSection title={t('settings.yourDataTitle')} description={t('settings.yourDataDesc')}>
                <p className="settings-note">{t('settings.yourDataNote')}</p>
                {exportState.error && <p className="settings-message is-error" role="alert">{exportState.error}</p>}
                {exportState.notice && <p className="settings-message is-success" role="status">{exportState.notice}</p>}
                <button className="student-button student-button--quiet" type="button" onClick={downloadData} disabled={exportState.loading || isLoading}>
                  {exportState.loading ? t('settings.preparingReport') : t('settings.downloadMyData')}
                </button>
              </SettingsSection>
            </>
          )}

          {user?.role === 'main_admin' ? (
            <SettingsSection title={t('settings.deleteAccountTitle')} description={t('settings.deleteAdminDesc')} className="settings-delete-section">
              <div className="settings-delete-warning">
                <strong>{t('settings.deleteAdminHeading')}</strong>
                <p>{t('settings.deleteAdminBody')}</p>
              </div>
            </SettingsSection>
          ) : user?.role === 'college_admin' ? (
            <SettingsSection title={t('settings.deleteAccountTitle')} description={t('settings.deleteCollegeAdminDesc')} className="settings-delete-section">
              <div className="settings-delete-warning">
                <strong>{t('settings.deleteCollegeAdminHeading')}</strong>
                <p>{t('settings.deleteCollegeAdminBody')}</p>
              </div>
            </SettingsSection>
          ) : (
            <SettingsSection
              title={t('settings.deleteAccountTitle')}
              description={t('settings.deleteStudentDesc')}
              className="settings-delete-section"
            >
              <div className="settings-delete-warning">
                <strong>{t('settings.deleteWarningHeading')}</strong>
                <p>{t('settings.deleteWarningBody')}</p>
                {deleteError && <p className="settings-message is-error" role="alert">{deleteError}</p>}
                <button
                  type="button"
                  className="settings-delete-button"
                  onClick={openDeleteDialog}
                  disabled={isDeletingAccount}
                >
                  {t('settings.deleteAccountButton')}
                </button>
              </div>
            </SettingsSection>
          )}

          {isDeleteDialogOpen && (
            <div
              className="settings-delete-confirm-overlay"
              role="dialog"
              aria-modal="true"
              aria-labelledby="delete-account-title"
              onClick={(e) => {
                if (e.target === e.currentTarget && !isDeletingAccount) closeDeleteDialog()
              }}
            >
              <div className="settings-delete-confirm-modal">
                <h3 id="delete-account-title">{t('settings.deleteModalTitle')}</h3>
                <p>{t('settings.deleteModalBody')}</p>

                <form onSubmit={handleDeleteAccount}>
                  {account?.hasPassword && (
                    <div className="settings-form-group">
                      <label htmlFor="settings-delete-password">{t('settings.deletePasswordLabel')}</label>
                      <input
                        id="settings-delete-password"
                        type="password"
                        value={deletePassword}
                        onChange={(e) => setDeletePassword(e.target.value)}
                        placeholder={t('settings.deletePasswordPlaceholder')}
                        autoComplete="current-password"
                        disabled={isDeletingAccount}
                        required
                      />
                    </div>
                  )}

                  <div className="settings-form-group">
                    <label htmlFor="settings-delete-confirm-text">
                      {t('settings.deleteTypePromptBefore')} <strong>{t('settings.deleteTypeKeyword')}</strong> {t('settings.deleteTypePromptAfter')}
                    </label>
                    <input
                      id="settings-delete-confirm-text"
                      type="text"
                      value={deleteConfirmText}
                      onChange={(e) => setDeleteConfirmText(e.target.value)}
                      placeholder={t('settings.deleteTypeKeyword')}
                      disabled={isDeletingAccount}
                      required
                    />
                  </div>

                  {deleteModalError && (
                    <p className="settings-message is-error" role="alert" style={{ marginBottom: '14px' }}>
                      {deleteModalError}
                    </p>
                  )}

                  <div className="settings-delete-confirm-actions">
                    <button
                      type="button"
                      className="settings-secondary-button"
                      onClick={closeDeleteDialog}
                      disabled={isDeletingAccount}
                    >
                      {t('common.cancel')}
                    </button>
                    <button
                      type="submit"
                      className="settings-button-danger"
                      disabled={
                        isDeletingAccount ||
                        (account?.hasPassword && !deletePassword) ||
                        deleteConfirmText.trim().toUpperCase() !== 'DELETE'
                      }
                    >
                      {isDeletingAccount ? t('settings.deletingAccount') : t('settings.permanentlyDeleteButton')}
                    </button>
                  </div>
                </form>
              </div>
            </div>
          )}
        </>
      )}
      </div>
    </div>
  )
}

export default SettingsPage
