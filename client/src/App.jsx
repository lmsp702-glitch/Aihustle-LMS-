import React, { useCallback, useEffect, useRef, useState } from 'react'
import AdminSupport from './AdminSupport.jsx'
import AdminDashboard from './AdminDashboard.jsx'
import CollegeAdminDashboard from './CollegeAdminDashboard.jsx'
import SettingsPage from './SettingsPage.jsx'
import AdminProfilePage from './AdminProfilePage.jsx'
import StudentDashboard, { clearStudentDashboardCaches } from './StudentDashboard.jsx'
import PendingApprovalDashboard from './PendingApprovalDashboard.jsx'
import ThemeToggle from './ThemeToggle.jsx'
import StudentLanguageSelector from './StudentLanguageSelector.jsx'
import { StudentLanguageProvider, useStudentLanguage } from './i18n/StudentLanguageContext.jsx'
import WorkspaceTopbar from './WorkspaceTopbar.jsx'
import { Link, Navigate, useLocation } from 'react-router-dom'
import { API_BASE_URL } from './api-base-url.js'
import {
  fetchWithAuth,
  hasActiveAuthSessionOperation,
  isInvalidSessionResponse,
  refreshAuthSession,
} from './auth-session.js'
import './App.css'

function getPasswordStrength(password) {
  return [
    password.length >= 8,
    /[a-z]/.test(password) && /[A-Z]/.test(password),
    /\d/.test(password),
    /[^a-zA-Z0-9]/.test(password),
  ].filter(Boolean).length
}
const GOOGLE_CLIENT_ID = (import.meta.env.VITE_GOOGLE_CLIENT_ID || '').trim()
let googleIdentityServicesPromise
const DASHBOARD_PATHS = {
  student: '/student/dashboard',
  main_admin: '/admin/dashboard',
  college_admin: '/college-admin/dashboard',
}
const DASHBOARD_API_ROLES = {
  student: 'student',
  main_admin: 'main_admin',
  college_admin: 'college_admin',
}
const AUTH_ROLE_KEYS = {
  Student: 'student',
  'Main Admin': 'main_admin',
  'College Sub-Admin': 'college_admin',
}
function loadGoogleIdentityServices() {
  if (window.google?.accounts?.oauth2) {
    return Promise.resolve(window.google.accounts.oauth2)
  }
  if (!googleIdentityServicesPromise) {
    googleIdentityServicesPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script')
      script.src = 'https://accounts.google.com/gsi/client'
      script.async = true
      script.defer = true
      script.onload = () => {
        if (window.google?.accounts?.oauth2) {
          resolve(window.google.accounts.oauth2)
        } else {
          googleIdentityServicesPromise = undefined
          reject(new Error('Google Sign-In could not be loaded. Please try again.'))
        }
      }
      script.onerror = () => {
        googleIdentityServicesPromise = undefined
        reject(new Error('Google Sign-In could not be loaded. Check your connection and try again.'))
      }
      document.head.appendChild(script)
    })
  }
  return googleIdentityServicesPromise
}

async function readApiResponse(response) {
  const responseText = await response.text()
  let result

  try {
    result = JSON.parse(responseText)
  } catch {
    const isGoogleEndpoint = new URL(response.url).pathname.endsWith('/auth/google')
    if (isGoogleEndpoint && response.status === 404) {
      throw new Error(
        'The backend does not recognize Google sign-in (HTTP 404). Restart the backend from the backend folder and try again.',
      )
    }
    throw new Error(
      `The server returned a non-JSON response (HTTP ${response.status}). Check the API URL and backend version.`,
    )
  }
  if (!result || typeof result !== 'object') {
    throw new Error('The server returned an invalid response. Please try again later.')
  }
  return result
}

function extractApiErrorMessage(result, fallback) {
  if (typeof result?.message === 'string' && result.message.trim()) {
    return result.message
  }
  if (typeof result?.detail === 'string' && result.detail.trim()) {
    return result.detail
  }
  if (result && typeof result === 'object') {
    for (const value of Object.values(result)) {
      if (Array.isArray(value) && typeof value[0] === 'string' && value[0].trim()) {
        return value[0]
      }
      if (typeof value === 'string' && value.trim()) {
        return value
      }
    }
  }
  return fallback
}

async function registerAccount(payload) {
  const response = await fetch(`${API_BASE_URL}/auth/register/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const result = await readApiResponse(response)

  if (!response.ok) {
    const error = new Error(
      typeof result.message === 'string' ? result.message : 'Registration failed. Please try again.',
    )
    error.fieldErrors = result.fieldErrors
    throw error
  }

  return result
}

async function validateReferralCode(code) {
  const response = await fetch(`${API_BASE_URL}/referrals/validate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  })
  const result = await readApiResponse(response)
  if (!response.ok || result.valid !== true) {
    throw new Error(
      typeof result.message === 'string'
        ? result.message
        : 'This referral code is invalid, expired, or already used.',
    )
  }
  return result
}

async function checkUsernameAvailability(username, signal) {
  const query = new URLSearchParams({ username })
  const response = await fetch(`${API_BASE_URL}/auth/check-username?${query}`, { signal })
  const result = await readApiResponse(response)

  if (!response.ok) {
    throw new Error(
      typeof result.message === 'string'
        ? result.message
        : 'Username availability could not be checked. Please try again.',
    )
  }
  if (typeof result.available !== 'boolean' || !Array.isArray(result.suggestions)) {
    throw new Error('The server returned an invalid username availability response.')
  }

  return result
}

function BrandMark() {
  const { t } = useStudentLanguage()
  return (
    <a className="brand" href="#" aria-label={t('auth.brandAriaLabel')}>
      <img src="/logo.png" alt={t('auth.brandAlt')} />
    </a>
  )
}

function AuthTopControls({ isDark, onToggleTheme }) {
  return (
    <div className="auth-top-controls">
      <StudentLanguageSelector />
      <ThemeToggle isDark={isDark} onToggle={onToggleTheme} />
    </div>
  )
}

function PasswordField({ id, name = id, label, placeholder, value, onChange, autoComplete, strength, error }) {
  const { t } = useStudentLanguage()
  const [visible, setVisible] = useState(false)
  const actionLabel = visible ? t('auth.hidePasswordAction') : t('auth.showPasswordAction')

  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="password-input">
        <input
          id={id}
          name={name}
          type={visible ? 'text' : 'password'}
          placeholder={placeholder}
          value={value}
          onChange={(event) => {
            event.currentTarget.setCustomValidity('')
            onChange(event)
          }}
          autoComplete={autoComplete}
          minLength={8}
          required
          aria-invalid={Boolean(error)}
          aria-describedby={error ? `${id}-error` : undefined}
        />
        <button
          className="visibility-toggle"
          type="button"
          onClick={() => setVisible((current) => !current)}
          aria-label={t('auth.togglePasswordAria', { action: actionLabel, label: label.toLowerCase() })}
        >
          {actionLabel}
        </button>
      </div>
      {strength !== undefined && (
        <div className="password-strength" aria-live="polite">
          <div className="password-strength-bars" aria-hidden="true">
            {[1, 2, 3, 4].map((level) => (
              <span key={level} className={strength >= level ? `is-level-${strength}` : ''} />
            ))}
          </div>
          <span>
            {value.length === 0
              ? t('auth.passwordStrengthGuide')
              : t(`auth.passwordStrengthLevels.level${strength}`)}
          </span>
        </div>
      )}
      {error && <p id={`${id}-error`} className="field-error" role="alert">{error}</p>}
    </div>
  )
}

function AuthForm({ mode, role, onMessage, onRegistrationSuccess }) {
  const { t } = useStudentLanguage()
  const [identifier, setIdentifier] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [username, setUsername] = useState('')
  const [registrationEmail, setRegistrationEmail] = useState('')
  const [registrationEmailCode, setRegistrationEmailCode] = useState('')
  const [registrationEmailChallengeAddress, setRegistrationEmailChallengeAddress] = useState('')
  const [registrationEmailVerificationToken, setRegistrationEmailVerificationToken] = useState('')
  const [registrationEmailError, setRegistrationEmailError] = useState('')
  const [registrationEmailStatus, setRegistrationEmailStatus] = useState('')
  const [registrationEmailResendCountdown, setRegistrationEmailResendCountdown] = useState(0)
  const [isSendingRegistrationEmailCode, setIsSendingRegistrationEmailCode] = useState(false)
  const [isVerifyingRegistrationEmailCode, setIsVerifyingRegistrationEmailCode] = useState(false)
  const [referralCode, setReferralCode] = useState(
    () => new URLSearchParams(window.location.search).get('referralCode') || '',
  )
  const [referralCodeStatus, setReferralCodeStatus] = useState('')
  const [referralCodeMessage, setReferralCodeMessage] = useState('')
  const [isCheckingReferralCode, setIsCheckingReferralCode] = useState(false)
  const [educationQualification, setEducationQualification] = useState('')
  const [livingWithWhom, setLivingWithWhom] = useState('')
  const [usernameStatus, setUsernameStatus] = useState('idle')
  const [usernameSuggestions, setUsernameSuggestions] = useState([])
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [isGoogleSubmitting, setIsGoogleSubmitting] = useState(false)
  const [googleClientLoadError, setGoogleClientLoadError] = useState('')
  const [fieldErrors, setFieldErrors] = useState({})
  const [loginChallenge, setLoginChallenge] = useState(null)
  const [loginOtp, setLoginOtp] = useState('')
  const [loginOtpError, setLoginOtpError] = useState('')
  const [isVerifyingLoginOtp, setIsVerifyingLoginOtp] = useState(false)
  const [isResendingLoginOtp, setIsResendingLoginOtp] = useState(false)
  const [loginOtpResendCountdown, setLoginOtpResendCountdown] = useState(0)
  const googleAttempt = useRef(null)
  const googleCodeHandler = useRef(null)
  const googleCodeClient = useRef(null)
  const referralCodeInput = useRef(null)
  const onMessageRef = useRef(onMessage)
  const isRegistering = mode === 'register'
  const roleKey = AUTH_ROLE_KEYS[role]
  const isMainAdminLogin = roleKey === 'main_admin'
  const isAdministrativeRole = roleKey === 'main_admin' || roleKey === 'college_admin'

  onMessageRef.current = onMessage

  async function checkRegistrationReferralCode(value) {
    const normalizedCode = value.trim().toUpperCase()
    if (!normalizedCode) {
      setReferralCodeStatus('')
      setReferralCodeMessage('')
      return
    }

    setIsCheckingReferralCode(true)
    setReferralCodeStatus('checking')
    setReferralCodeMessage('')
    try {
      await validateReferralCode(normalizedCode)
      if (referralCodeInput.current?.value.trim().toUpperCase() === normalizedCode) {
        setReferralCodeStatus('valid')
        setReferralCodeMessage(t('auth.referralCodeValid'))
      }
    } catch (error) {
      if (referralCodeInput.current?.value.trim().toUpperCase() === normalizedCode) {
        setReferralCodeStatus('invalid')
        setReferralCodeMessage(error instanceof Error ? error.message : t('auth.referralCodeInvalidFallback'))
      }
    } finally {
      if (referralCodeInput.current?.value.trim().toUpperCase() === normalizedCode) {
        setIsCheckingReferralCode(false)
      }
    }
  }

  useEffect(() => {
    if (!isRegistering) {
      setUsernameStatus('idle')
      setUsernameSuggestions([])
      return undefined
    }

    const normalizedUsername = username.trim().toLowerCase()
    if (!normalizedUsername) {
      setUsernameStatus('idle')
      setUsernameSuggestions([])
      return undefined
    }
    if (!/^[a-zA-Z0-9._-]{3,30}$/.test(normalizedUsername)) {
      setUsernameStatus('invalid')
      setUsernameSuggestions([])
      return undefined
    }

    const controller = new AbortController()
    const timeoutId = window.setTimeout(async () => {
      setUsernameStatus('checking')
      try {
        const result = await checkUsernameAvailability(normalizedUsername, controller.signal)
        if (controller.signal.aborted) return
        setUsernameStatus(result.available ? 'available' : 'taken')
        setUsernameSuggestions(result.available ? [] : result.suggestions)
      } catch {
        if (!controller.signal.aborted) {
          setUsernameStatus('error')
          setUsernameSuggestions([])
        }
      }
    }, 450)

    return () => {
      window.clearTimeout(timeoutId)
      controller.abort()
    }
  }, [isRegistering, username])

  useEffect(() => {
    if (!loginChallenge) return undefined
    setLoginOtpResendCountdown(loginChallenge.resendAfterSeconds || 60)
    const timerId = window.setInterval(
      () => setLoginOtpResendCountdown((current) => Math.max(0, current - 1)),
      1000,
    )
    return () => window.clearInterval(timerId)
  }, [loginChallenge])

  useEffect(() => {
    if (!isRegistering || registrationEmailResendCountdown <= 0) return undefined
    const timerId = window.setTimeout(
      () => setRegistrationEmailResendCountdown((current) => Math.max(0, current - 1)),
      1000,
    )
    return () => window.clearTimeout(timerId)
  }, [isRegistering, registrationEmailResendCountdown])

  useEffect(() => {
    if (isAdministrativeRole || !GOOGLE_CLIENT_ID) return undefined

    let cancelled = false
    loadGoogleIdentityServices()
      .then((googleOAuth) => {
        if (cancelled) return
        googleCodeClient.current = googleOAuth.initCodeClient({
          client_id: GOOGLE_CLIENT_ID,
          scope: 'openid email profile',
          ux_mode: 'popup',
          select_account: true,
          callback: (codeResponse) => googleCodeHandler.current?.(codeResponse),
          error_callback: (error) => {
            const attempt = googleAttempt.current
            if (!attempt?.active || attempt.codeReceived) return
            attempt.active = false
            window.clearTimeout(attempt.timeoutId)
            setIsGoogleSubmitting(false)
            onMessageRef.current(
              error.type === 'popup_closed'
                ? t('auth.errors.googleCancelled')
                : error.type === 'popup_failed_to_open'
                  ? t('auth.errors.googlePopupBlocked')
                  : t('auth.errors.googleStartFailed'),
              'error',
            )
          },
        })
        setGoogleClientLoadError('')
      })
      .catch(() => {
        if (!cancelled) {
          setGoogleClientLoadError(t('auth.errors.googleLoadFailed'))
        }
      })

    return () => {
      cancelled = true
      googleCodeClient.current = null
    }
  }, [isAdministrativeRole, t])

  function updateRegistrationEmail(value) {
    const normalizedEmail = value.trim().toLowerCase()
    if (normalizedEmail !== registrationEmailChallengeAddress) {
      setRegistrationEmailChallengeAddress('')
      setRegistrationEmailCode('')
      setRegistrationEmailVerificationToken('')
      setRegistrationEmailError('')
      setRegistrationEmailStatus('')
      setRegistrationEmailResendCountdown(0)
    }
    setRegistrationEmail(value)
  }

  async function sendRegistrationEmailCode() {
    const email = registrationEmail.trim().toLowerCase()
    setRegistrationEmailError('')
    setRegistrationEmailStatus('')
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setRegistrationEmailError(t('auth.validation.invalidEmail'))
      return
    }

    setIsSendingRegistrationEmailCode(true)
    try {
      const response = await fetch(`${API_BASE_URL}/auth/registration/email/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      })
      const result = await readApiResponse(response)
      if (!response.ok) {
        if (typeof result.retryAfterSeconds === 'number') {
          setRegistrationEmailResendCountdown(result.retryAfterSeconds)
        }
        throw new Error(extractApiErrorMessage(result, t('auth.errors.verificationSendFailed')))
      }
      setRegistrationEmailChallengeAddress(email)
      setRegistrationEmailCode('')
      setRegistrationEmailVerificationToken('')
      setRegistrationEmailResendCountdown(
        result.resendAfterSeconds ?? result.retryAfterSeconds ?? 60,
      )
      setRegistrationEmailStatus(result.message || t('auth.verificationCodeSent'))
    } catch (error) {
      setRegistrationEmailError(error instanceof TypeError
        ? t('auth.errors.network')
        : error instanceof Error ? error.message : t('auth.errors.verificationSendFailed'))
    } finally {
      setIsSendingRegistrationEmailCode(false)
    }
  }

  async function verifyRegistrationEmailCode() {
    const email = registrationEmail.trim().toLowerCase()
    setRegistrationEmailError('')
    setRegistrationEmailStatus('')
    if (!/^\d{6}$/.test(registrationEmailCode)) {
      setRegistrationEmailError(t('auth.validation.enterSixDigitCode'))
      return
    }

    setIsVerifyingRegistrationEmailCode(true)
    try {
      const response = await fetch(`${API_BASE_URL}/auth/registration/email/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, code: registrationEmailCode }),
      })
      const result = await readApiResponse(response)
      if (!response.ok) {
        throw new Error(extractApiErrorMessage(result, t('auth.errors.verificationCheckFailed')))
      }
      if (typeof result.emailVerificationToken !== 'string') {
        throw new Error(t('auth.errors.emailVerificationUnconfirmed'))
      }
      setRegistrationEmailChallengeAddress(email)
      setRegistrationEmailVerificationToken(result.emailVerificationToken)
      setRegistrationEmailCode('')
      setRegistrationEmailStatus(result.message || t('auth.emailVerifiedSuccess'))
    } catch (error) {
      setRegistrationEmailError(error instanceof TypeError
        ? t('auth.errors.network')
        : error instanceof Error ? error.message : t('auth.errors.verificationCheckFailed'))
    } finally {
      setIsVerifyingRegistrationEmailCode(false)
    }
  }

  function getLocalizedFieldValidationMessage(field) {
    const fieldName = field.name || field.id
    if (field.validity.customError && field.validationMessage) {
      return field.validationMessage
    }
    if (field.validity.valueMissing) {
      if (fieldName === 'identifier') return t('auth.validation.identifierRequired')
      if (fieldName === 'password') return t('auth.validation.passwordRequired')
      if (fieldName === 'fullName') return t('auth.validation.fullNameRequired')
      if (fieldName === 'email') return t('auth.validation.emailRequired')
      if (fieldName === 'username') return t('auth.validation.usernameRequired')
      if (fieldName === 'confirmPassword') return t('auth.validation.confirmPasswordRequired')
      return t('auth.validation.requiredField')
    }
    if (field.validity.tooShort) {
      if (fieldName === 'password' || fieldName === 'confirmPassword') {
        return t('auth.validation.passwordTooShort', { min: field.minLength || 8 })
      }
      if (fieldName === 'username') {
        return t('auth.validation.invalidUsernameFormat')
      }
    }
    if (field.validity.typeMismatch && field.type === 'email') {
      return t('auth.validation.invalidEmail')
    }
    return field.validationMessage
  }

  async function handleSubmit(event) {
    event.preventDefault()
    const form = event.currentTarget
    const identifier = form.elements.identifier

    if (!isRegistering && identifier.value.includes('@')) {
      identifier.setCustomValidity(
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(identifier.value)
          ? ''
          : t('auth.validation.invalidEmailOrUsername'),
      )
    } else if (!isRegistering && identifier.value.trim()) {
      identifier.setCustomValidity(
        /^[a-zA-Z0-9._-]{3,30}$/.test(identifier.value)
          ? ''
          : t('auth.validation.invalidUsernameFormat'),
      )
    } else if (!isRegistering) {
      identifier.setCustomValidity('')
    }

    if (isRegistering) {
      const usernameInput = form.elements.username
      const normalizedUsername = usernameInput.value.trim().toLowerCase()
      const usernameIsValid = /^[a-zA-Z0-9._-]{3,30}$/.test(normalizedUsername)
      usernameInput.setCustomValidity(
        normalizedUsername && !usernameIsValid
          ? t('auth.validation.invalidUsernameFormat')
          : '',
      )
    }

    const nextFieldErrors = {}
    for (const field of form.querySelectorAll('input, select, textarea')) {
      if (!field.checkValidity()) {
        nextFieldErrors[field.name || field.id] = getLocalizedFieldValidationMessage(field)
      }
    }
    if (isRegistering && confirmPassword && password !== confirmPassword) {
      nextFieldErrors.confirmPassword = t('auth.validation.passwordsMismatch')
    }
    if (
      isRegistering &&
      (!registrationEmailVerificationToken ||
        registrationEmail.trim().toLowerCase() !== registrationEmailChallengeAddress)
    ) {
      if (!nextFieldErrors.email) {
        nextFieldErrors.emailVerification = t('auth.validation.verifyEmailBeforeCreate')
      }
    }
    setFieldErrors(nextFieldErrors)
    if (Object.keys(nextFieldErrors).length > 0) {
      return
    }

    setIsSubmitting(true)
    onMessage('')
    try {
      let response
      let result
      let authenticatedRole = roleKey
      const registrationDetails = isRegistering
        ? Object.fromEntries(
            [...new FormData(form).entries()].filter(([name, value]) => (
              typeof value === 'string' &&
              !/(password|token|secret|credential|auth|otp|hash)/i.test(name)
            )),
          )
        : undefined
      const loginRoles = isMainAdminLogin
        ? ['main_admin']
        : ['student', 'main_admin', 'college_admin']
      for (const candidateRole of isRegistering ? ['student'] : loginRoles) {
        response = await fetch(`${API_BASE_URL}/auth/${isRegistering ? 'register' : 'login'}/`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(isRegistering
            ? {
                fullName: form.elements.fullName.value,
                email: registrationEmail,
                username: form.elements.username.value,
                password,
                confirmPassword,
                emailVerificationToken: registrationEmailVerificationToken,
                role: 'student',
                accountType: 'hustler',
                registrationDetails,
                ...(form.elements.referralCode.value.trim()
                  ? { referralCode: form.elements.referralCode.value.trim() }
                  : {}),
              }
            : {
                identifier: identifier.value,
                password,
                role: candidateRole,
              }),
        })
        result = await readApiResponse(response)
        if (response.ok) {
          authenticatedRole = candidateRole
          break
        }
        if (!isRegistering && response.status === 401) continue
        const errorMessage = extractApiErrorMessage(
          result,
          isRegistering ? t('auth.errors.registrationFailed') : t('auth.errors.loginFailed'),
        )
        if (
          isRegistering &&
          response.status === 400 &&
          /verify this email/i.test(errorMessage)
        ) {
          setRegistrationEmailVerificationToken('')
          setRegistrationEmailStatus('')
          setRegistrationEmailError(errorMessage)
        }
        throw new Error(errorMessage)
      }

      if (!response.ok) {
        throw new Error(t('auth.errors.invalidCredentials'))
      }

      if (isRegistering) {
        if (response.status !== 201 || typeof result.user?.id !== 'string') {
          throw new Error(t('auth.errors.registrationUnconfirmed'))
        }

        onRegistrationSuccess(result.message || t('auth.errors.registrationPendingFallback'))
        return
      }

      if (result.requiresTwoFactor === true) {
        if (typeof result.challengeToken !== 'string' || typeof result.maskedEmail !== 'string') {
          throw new Error(t('auth.errors.invalidLoginChallenge'))
        }
        setLoginChallenge(result)
        setLoginOtp('')
        setLoginOtpError('')
        return
      }

      if (
        typeof result.token !== 'string' ||
        typeof result.user?.id !== 'string' ||
        result.user.role !== authenticatedRole
      ) {
        throw new Error(t('auth.errors.incompleteLoginDetails'))
      }

      sessionStorage.setItem('lms.auth', JSON.stringify({
        token: result.token,
        refreshToken: result.refresh,
        user: result.user,
      }))
      window.location.assign(DASHBOARD_PATHS[result.user.role])
    } catch (error) {
      onMessage(
        error instanceof TypeError
          ? t('auth.errors.network')
          : error instanceof Error
            ? error.message
            : isRegistering ? t('auth.errors.registrationFailed') : t('auth.errors.loginFailed'),
        'error',
      )
    } finally {
      setIsSubmitting(false)
    }
  }

  async function verifyLoginOtp(event) {
    event.preventDefault()
    setLoginOtpError('')
    if (!/^\d{6}$/.test(loginOtp)) {
      setLoginOtpError(t('auth.validation.enterSixDigitCode'))
      return
    }

    setIsVerifyingLoginOtp(true)
    try {
      const response = await fetch(`${API_BASE_URL}/auth/two-factor/verify`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challengeToken: loginChallenge.challengeToken, code: loginOtp }),
      })
      const result = await readApiResponse(response)
      if (!response.ok) throw new Error(result.message || t('auth.errors.verificationCheckFailed'))
      if (
        typeof result.token !== 'string' ||
        typeof result.user?.id !== 'string' ||
        result.user.role !== 'student'
      ) {
        throw new Error(t('auth.errors.incompleteLoginDetails'))
      }
      sessionStorage.setItem('lms.auth', JSON.stringify({
        token: result.token,
        refreshToken: result.refresh,
        user: result.user,
      }))
      window.location.assign(DASHBOARD_PATHS[result.user.role])
    } catch (error) {
      setLoginOtpError(
        error instanceof TypeError
          ? t('auth.errors.network')
          : error instanceof Error ? error.message : t('auth.errors.verificationCheckFailed'),
      )
    } finally {
      setIsVerifyingLoginOtp(false)
    }
  }

  async function resendLoginOtp() {
    if (!loginChallenge?.challengeToken) return
    setLoginOtpError('')
    setIsResendingLoginOtp(true)
    try {
      const response = await fetch(`${API_BASE_URL}/auth/two-factor/resend`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challengeToken: loginChallenge.challengeToken }),
      })
      const result = await readApiResponse(response)
      if (!response.ok) {
        if (typeof result.retryAfterSeconds === 'number') {
          setLoginOtpResendCountdown(result.retryAfterSeconds)
        }
        throw new Error(result.message || t('auth.errors.otpResendFailed'))
      }
      setLoginChallenge(result)
      setLoginOtp('')
    } catch (error) {
      setLoginOtpError(error instanceof TypeError
        ? t('auth.errors.network')
        : error instanceof Error ? error.message : t('auth.errors.otpResendFailed'))
    } finally {
      setIsResendingLoginOtp(false)
    }
  }

  async function cancelLoginOtp() {
    if (!loginChallenge?.challengeToken) {
      setLoginChallenge(null)
      return
    }
    setLoginOtpError('')
    try {
      const response = await fetch(`${API_BASE_URL}/auth/two-factor/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ challengeToken: loginChallenge.challengeToken }),
      })
      const result = await readApiResponse(response)
      if (response.status === 410) {
        setLoginChallenge(null)
        setLoginOtp('')
        return
      }
      if (!response.ok) throw new Error(result.message || t('auth.errors.otpCancelFailed'))
    } catch (error) {
      setLoginOtpError(error instanceof TypeError
        ? t('auth.errors.network')
        : error instanceof Error ? error.message : t('auth.errors.otpCancelFailed'))
      return
    }
    setLoginChallenge(null)
    setLoginOtp('')
    setLoginOtpError('')
  }

  useEffect(() => {
    googleCodeHandler.current = async (codeResponse) => {
      const attempt = googleAttempt.current
      if (!attempt?.active || attempt.codeReceived) return
      attempt.codeReceived = true
      window.clearTimeout(attempt.timeoutId)
      if (typeof codeResponse?.error === 'string') {
        attempt.active = false
        setIsGoogleSubmitting(false)
        onMessage(
          codeResponse.error === 'access_denied'
            ? t('auth.errors.googleCancelled')
            : t('auth.errors.googleFailed'),
          'error',
        )
        return
      }
      console.info('Google OAuth callback received', {
        hasAuthorizationCode: typeof codeResponse?.code === 'string' && Boolean(codeResponse.code),
      })
      if (typeof codeResponse?.code !== 'string' || !codeResponse.code) {
        attempt.active = false
        setIsGoogleSubmitting(false)
        onMessage(t('auth.errors.googleNoCode'), 'error')
        return
      }

      try {
        const googleEndpoint = attempt.isRegistration
          ? '/auth/google/register'
          : '/auth/google'
        const response = await fetch(`${API_BASE_URL}${googleEndpoint}`, {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XmlHttpRequest',
          },
          body: JSON.stringify({
            code: codeResponse.code,
            role: attempt.role,
          }),
        })
        const result = await readApiResponse(response)
        if (!response.ok) {
          if (result.message === 'A valid Google credential is required.') {
            throw new Error(t('auth.errors.googleOutdatedRoute'))
          }
          throw new Error(
            typeof result.message === 'string'
              ? result.message
              : t('auth.errors.googleFailed'),
          )
        }

        if (attempt.isRegistration) {
          if (
            response.status !== 201 ||
            typeof result.user?.id !== 'string' ||
            result.user.accountType !== 'hustler' ||
            result.user.approvalStatus !== 'pending'
          ) {
            throw new Error(t('auth.errors.googleRegisterUnconfirmed'))
          }
          attempt.active = false
          onRegistrationSuccess(
            result.message || t('auth.errors.registrationPendingFallback'),
          )
          return
        }

        if (result.requiresTwoFactor === true) {
          if (typeof result.challengeToken !== 'string' || typeof result.maskedEmail !== 'string') {
            throw new Error(t('auth.errors.invalidLoginChallenge'))
          }
          attempt.active = false
          setLoginChallenge(result)
          setLoginOtp('')
          setLoginOtpError('')
          return
        }

        if (
          typeof result.token !== 'string' ||
          typeof result.refresh !== 'string' ||
          typeof result.user?.id !== 'string' ||
          result.user.role !== attempt.role
        ) {
          throw new Error(t('auth.errors.incompleteLoginDetails'))
        }

        attempt.active = false
        sessionStorage.setItem('lms.auth', JSON.stringify({
          token: result.token,
          refreshToken: result.refresh,
          user: result.user,
        }))
        window.location.assign(DASHBOARD_PATHS[result.user.role])
      } catch (error) {
        attempt.active = false
        onMessage(
          error instanceof TypeError
            ? t('auth.errors.network')
            : error instanceof Error
              ? error.message
              : t('auth.errors.googleFailed'),
          'error',
        )
      } finally {
        setIsGoogleSubmitting(false)
      }
    }
  }, [onMessage, onRegistrationSuccess, t])

  function handleGoogleSignIn() {
    if (!GOOGLE_CLIENT_ID) {
      onMessage(t('auth.errors.googleNotConfigured'), 'error')
      return
    }
    if (!googleCodeClient.current) {
      onMessage(googleClientLoadError || t('auth.errors.googleStillLoading'), 'error')
      return
    }
    if (googleAttempt.current?.active) return

    setIsGoogleSubmitting(true)
    onMessage('')
    googleAttempt.current = {
      role: roleKey,
      isRegistration: isRegistering,
      active: true,
      codeReceived: false,
      timeoutId: window.setTimeout(() => {
        const attempt = googleAttempt.current
        if (!attempt?.active || attempt.codeReceived) return
        attempt.active = false
        setIsGoogleSubmitting(false)
        onMessage(t('auth.errors.googleTimedOut'), 'error')
      }, 120000),
    }
    try {
      googleCodeClient.current.requestCode()
    } catch {
      window.clearTimeout(googleAttempt.current.timeoutId)
      googleAttempt.current.active = false
      setIsGoogleSubmitting(false)
      onMessage(t('auth.errors.googleStartFailed'), 'error')
    }
  }

  const title = isRegistering
    ? t('auth.registerTitle')
    : isAdministrativeRole
      ? t('auth.adminWelcomeBack')
      : t('auth.learnerSubtitle')

  if (loginChallenge) {
    return (
      <section className="auth-form login-form login-otp" aria-labelledby="login-otp-title">
        <div className="form-heading">
          <p className="eyebrow">{t('auth.otpEyebrow')}</p>
          <h1 id="login-otp-title">{t('auth.otpHeading')}</h1>
          <p className="form-subtitle">{t('auth.otpSubtitle', { email: loginChallenge.maskedEmail })}</p>
        </div>
        <form className="form-fields" onSubmit={verifyLoginOtp}>
          <div className="field">
            <label htmlFor="login-email-otp">{t('auth.otpLabel')}</label>
            <input
              id="login-email-otp"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
              placeholder={t('auth.otpPlaceholder')}
              value={loginOtp}
              onChange={(event) => {
                setLoginOtp(event.currentTarget.value.replace(/\D/g, '').slice(0, 6))
                setLoginOtpError('')
              }}
              required
            />
          </div>
          <button className="primary-button" type="submit" disabled={isVerifyingLoginOtp || isResendingLoginOtp}>
            {isVerifyingLoginOtp ? t('auth.verifyingCode') : t('auth.verifyAndLogIn')}
          </button>
        </form>
        {loginOtpError && <p className="form-message" data-status="error" role="alert">{loginOtpError}</p>}
        <div className="login-otp__actions">
          <button
            className="text-button"
            type="button"
            onClick={resendLoginOtp}
            disabled={isVerifyingLoginOtp || isResendingLoginOtp || loginOtpResendCountdown > 0}
          >
            {isResendingLoginOtp ? t('auth.sendingCode') : loginOtpResendCountdown > 0 ? t('auth.resendOtpIn', { seconds: loginOtpResendCountdown }) : t('auth.resendOtp')}
          </button>
          <button className="text-button" type="button" onClick={cancelLoginOtp} disabled={isVerifyingLoginOtp || isResendingLoginOtp}>
            {t('auth.useAnotherAccount')}
          </button>
        </div>
      </section>
    )
  }

  return (
    <form
      className={isRegistering ? 'auth-form' : 'auth-form login-form'}
      onSubmit={handleSubmit}
      onChange={(event) => {
        const fieldName = event.target.name || event.target.id
        const errorKeys = fieldName === 'email' ? ['email', 'emailVerification'] : [fieldName]
        setFieldErrors((current) => {
          if (!errorKeys.some((key) => current[key])) return current
          const next = { ...current }
          errorKeys.forEach((key) => delete next[key])
          return next
        })
      }}
      noValidate
    >
      <div className="form-heading">
        {isRegistering && <p className="eyebrow">{t('auth.createAccountEyebrow')}</p>}
        <h1>{isRegistering ? title : isMainAdminLogin ? t('auth.adminLoginHeading') : t('auth.loginHeading')}</h1>
        <p className="form-subtitle">
          {isRegistering
            ? t('auth.registerSubtitle')
            : isMainAdminLogin
              ? t('auth.adminSubtitle')
            : title}
        </p>
      </div>

      <div className="form-fields">
        {isRegistering && (
          <div className="field">
            <label htmlFor="full-name">{t('auth.fullNameLabel')}</label>
            <input
              id="full-name"
              name="fullName"
              type="text"
              autoComplete="name"
              required
              aria-invalid={Boolean(fieldErrors.fullName)}
              aria-describedby={fieldErrors.fullName ? 'full-name-error' : undefined}
            />
            {fieldErrors.fullName && <p id="full-name-error" className="field-error" role="alert">{fieldErrors.fullName}</p>}
          </div>
        )}

        {isRegistering ? (
          <div className="field">
            <label htmlFor="email">{t('auth.emailAddressLabel')}</label>
            <div className="registration-email-entry">
              <input
                id="email"
                name="email"
                type="email"
                autoComplete="email"
                value={registrationEmail}
                onChange={(event) => updateRegistrationEmail(event.currentTarget.value)}
                required
                aria-invalid={Boolean(fieldErrors.email || fieldErrors.emailVerification)}
                aria-describedby={fieldErrors.email ? 'email-field-error' : fieldErrors.emailVerification ? 'email-verification-error' : undefined}
              />
              <button
                className="registration-email-button"
                type="button"
                onClick={sendRegistrationEmailCode}
                disabled={
                  isSendingRegistrationEmailCode ||
                  !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(registrationEmail.trim()) ||
                  registrationEmailResendCountdown > 0
                }
              >
                {isSendingRegistrationEmailCode
                  ? t('auth.sending')
                  : registrationEmailResendCountdown > 0
                    ? (registrationEmailChallengeAddress
                      ? t('auth.sentCountdown', { seconds: registrationEmailResendCountdown })
                      : t('auth.tryAgainCountdown', { seconds: registrationEmailResendCountdown }))
                    : registrationEmailChallengeAddress
                      ? t('auth.sendNewCode')
                      : t('auth.sendVerificationCode')}
              </button>
            </div>
            {registrationEmailChallengeAddress && !registrationEmailVerificationToken && (
              <div className="registration-email-code">
                <label htmlFor="registration-email-code">{t('auth.sixDigitCodeLabel')}</label>
                <input
                  id="registration-email-code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="\d{6}"
                  maxLength={6}
                  value={registrationEmailCode}
                  onChange={(event) => {
                    setRegistrationEmailError('')
                    setRegistrationEmailCode(
                      event.currentTarget.value.replace(/\D/g, '').slice(0, 6),
                    )
                  }}
                  aria-describedby="registration-email-message"
                />
                <div className="registration-email-actions">
                  <button
                    className="registration-email-button"
                    type="button"
                    onClick={verifyRegistrationEmailCode}
                    disabled={isVerifyingRegistrationEmailCode || registrationEmailCode.length !== 6}
                  >
                    {isVerifyingRegistrationEmailCode ? t('auth.verifying') : t('auth.verifyButton')}
                  </button>
                  <button
                    className="registration-email-resend"
                    type="button"
                    onClick={sendRegistrationEmailCode}
                    disabled={isSendingRegistrationEmailCode || registrationEmailResendCountdown > 0}
                  >
                    {registrationEmailResendCountdown > 0
                      ? t('auth.resendCodeCountdown', { seconds: registrationEmailResendCountdown })
                      : t('auth.resendCodeButton')}
                  </button>
                </div>
              </div>
            )}
            {registrationEmailVerificationToken && (
              <p className="registration-email-status is-verified" role="status" aria-live="polite">
                {t('auth.emailVerifiedSuccess')}
              </p>
            )}
            {registrationEmailStatus && !registrationEmailVerificationToken && (
              <p id="registration-email-message" className="registration-email-status" role="status" aria-live="polite">
                {registrationEmailStatus}
              </p>
            )}
            {registrationEmailError && (
              <p
                id="registration-email-message"
                className="registration-email-status is-error"
                role="alert"
                aria-live="assertive"
              >
                {registrationEmailError}
              </p>
            )}
          </div>
        ) : (
          <div className="field">
            <label htmlFor="identifier">{isMainAdminLogin ? t('auth.usernameLabel') : t('auth.usernameOrEmailLabel')}</label>
            <input
              id="identifier"
              name="identifier"
              type="text"
              autoComplete="off"
              value={identifier}
              placeholder={isMainAdminLogin ? t('auth.adminUsernamePlaceholder') : t('auth.identifierPlaceholder')}
              onChange={(event) => {
                setIdentifier(event.currentTarget.value)
                event.currentTarget.setCustomValidity('')
              }}
              aria-invalid={Boolean(fieldErrors.identifier)}
              aria-describedby={fieldErrors.identifier ? 'identifier-error' : undefined}
              required
            />
            {fieldErrors.identifier && <p id="identifier-error" className="field-error" role="alert">{fieldErrors.identifier}</p>}
          </div>
        )}

        {isRegistering && (
          <div className="field">
            <label htmlFor="registration-referral-code">{t('auth.referralCodeLabel')}</label>
            <div className="referral-code-input">
              <input
                id="registration-referral-code"
                name="referralCode"
                type="text"
                autoComplete="off"
                maxLength={64}
                value={referralCode}
                ref={referralCodeInput}
                aria-describedby="registration-referral-status"
                onChange={(event) => {
                  setReferralCode(event.currentTarget.value)
                  setReferralCodeStatus('')
                  setReferralCodeMessage('')
                  setIsCheckingReferralCode(false)
                }}
                onBlur={(event) => checkRegistrationReferralCode(event.currentTarget.value)}
              />
              <button
                className="text-button"
                type="button"
                disabled={isCheckingReferralCode || !referralCode.trim()}
                onClick={() => checkRegistrationReferralCode(referralCodeInput.current?.value || '')}
              >
                {isCheckingReferralCode ? t('auth.checking') : t('auth.checkCode')}
              </button>
            </div>
            <span
              id="registration-referral-status"
              className={`referral-code-status${referralCodeStatus ? ` is-${referralCodeStatus}` : ''}`}
              role="status"
              aria-live="polite"
            >
              {referralCodeMessage}
            </span>
          </div>
        )}

        {isRegistering && (
          <div className="field">
            <label htmlFor="username">{t('auth.usernameLabel')}</label>
            <input
              id="username"
              name="username"
              type="text"
              autoComplete="username"
              minLength={3}
              maxLength={30}
              title={t('auth.usernameTitleRule')}
              value={username}
              aria-invalid={Boolean(fieldErrors.username)}
              aria-describedby={fieldErrors.username
                ? 'username-availability username-field-error'
                : 'username-availability'}
              required
              onChange={(event) => {
                event.currentTarget.setCustomValidity('')
                setUsername(event.currentTarget.value)
                setUsernameSuggestions([])
                setUsernameStatus(
                  /^[a-zA-Z0-9._-]{3,30}$/.test(event.currentTarget.value.trim())
                    ? 'checking'
                    : event.currentTarget.value.trim()
                      ? 'invalid'
                      : 'idle',
                )
              }}
            />
            <div
              id="username-availability"
              className={`username-availability is-${usernameStatus}`}
              role="status"
              aria-live="polite"
            >
              {usernameStatus === 'checking' && (
                <><span className="username-availability__spinner" aria-hidden="true" />{t('auth.checkingUsername')}</>
              )}
              {usernameStatus === 'available' && t('auth.usernameAvailable')}
              {usernameStatus === 'taken' && t('auth.usernameTaken')}
              {usernameStatus === 'invalid' && t('auth.usernameTitleRule')}
              {usernameStatus === 'error' && t('auth.usernameUnavailableError')}
            </div>
            {fieldErrors.username && <p id="username-field-error" className="field-error" role="alert">{fieldErrors.username}</p>}
            {usernameStatus === 'taken' && usernameSuggestions.length > 0 && (
              <div className="username-suggestions" aria-label={t('auth.usernameSuggestionsAria')}>
                <span>{t('auth.tryOneOfThese')}</span>
                <div>
                  {usernameSuggestions.map((suggestion) => (
                    <button
                      key={suggestion}
                      type="button"
                      onClick={() => {
                        setUsername(suggestion)
                        setUsernameStatus('checking')
                        setUsernameSuggestions([])
                      }}
                    >
                      {suggestion}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        <PasswordField
          id="password"
          label={t('auth.passwordLabel')}
          placeholder={isRegistering ? undefined : t('auth.passwordPlaceholder')}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          autoComplete={isRegistering ? 'new-password' : 'off'}
          error={fieldErrors.password}
        />

        {isRegistering && (
          <PasswordField
            id="confirm-password"
            name="confirmPassword"
            label={t('auth.confirmPasswordLabel')}
            value={confirmPassword}
            onChange={(event) => setConfirmPassword(event.target.value)}
            autoComplete="new-password"
            error={fieldErrors.confirmPassword}
          />
        )}

        {isRegistering && (
          <>
            <div className="field">
              <label htmlFor="education-qualification">{t('auth.educationLabel')}</label>
              <select
                id="education-qualification"
                name="educationQualification"
                value={educationQualification}
                onChange={(event) => {
                  setEducationQualification(event.currentTarget.value)
                }}
              >
                <option value="">{t('auth.selectQualification')}</option>
                <option value="School Student">{t('auth.qualifications.School Student')}</option>
                <option value="Higher Secondary">{t('auth.qualifications.Higher Secondary')}</option>
                <option value="Diploma">{t('auth.qualifications.Diploma')}</option>
                <option value="Undergraduate">{t('auth.qualifications.Undergraduate')}</option>
                <option value="Postgraduate">{t('auth.qualifications.Postgraduate')}</option>
                <option value="Other">{t('auth.qualifications.Other')}</option>
              </select>
            </div>

            <div className="field">
              <label htmlFor="user-expectations">{t('auth.expectationsLabel')}</label>
              <textarea
                id="user-expectations"
                name="userExpectations"
                placeholder={t('auth.expectationsPlaceholder')}
                rows={3}
              />
            </div>

            <div className="field">
              <label htmlFor="location">{t('auth.locationLabel')}</label>
              <input
                id="location"
                name="location"
                type="text"
                autoComplete="address-level2"
                placeholder={t('auth.locationPlaceholder')}
              />
            </div>

            <div className="field">
              <label htmlFor="living-with-whom">{t('auth.livingArrangementLabel')}</label>
              <select
                id="living-with-whom"
                name="livingWithWhom"
                value={livingWithWhom}
                onChange={(event) => {
                  setLivingWithWhom(event.currentTarget.value)
                }}
              >
                <option value="">{t('auth.selectOption')}</option>
                <option value="Family">{t('auth.livingArrangements.Family')}</option>
                <option value="Friends">{t('auth.livingArrangements.Friends')}</option>
                <option value="Alone">{t('auth.livingArrangements.Alone')}</option>
                <option value="Relatives">{t('auth.livingArrangements.Relatives')}</option>
                <option value="Hostel / PG">{t('auth.livingArrangements.Hostel / PG')}</option>
                <option value="Other">{t('auth.livingArrangements.Other')}</option>
              </select>
            </div>
          </>
        )}

      </div>

      {!isRegistering && (
        <div className="form-options">
          <span className="secure-note">
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <path d="M4.5 7V5a3.5 3.5 0 0 1 7 0v2M3.5 7h9v7h-9z" />
            </svg>
            {t('auth.secureAccountNote')}
          </span>
          <Link
            className="text-button"
            to="/forgot-password"
          >
            {t('auth.forgotPasswordLink')}
          </Link>
        </div>
      )}
      {fieldErrors.email && <p id="email-field-error" className="field-error" role="alert">{fieldErrors.email}</p>}
      {fieldErrors.emailVerification && <p id="email-verification-error" className="field-error" role="alert">{fieldErrors.emailVerification}</p>}
      <button
        className="primary-button"
        type="submit"
        disabled={
          isSubmitting ||
          isGoogleSubmitting
        }
        aria-busy={isSubmitting || isGoogleSubmitting}
      >
        {isSubmitting
          ? isRegistering ? t('auth.creatingAccount') : t('auth.loggingIn')
          : isRegistering ? t('auth.createAccount') : t('auth.logIn')}
        {!isSubmitting && <span aria-hidden="true">→</span>}
      </button>

      {!isAdministrativeRole && !isRegistering && (
        <>
          <div className="separator"><span>{t('auth.orSeparator')}</span></div>
          <button
            className="google-button"
            type="button"
            onClick={handleGoogleSignIn}
            disabled={isSubmitting || isGoogleSubmitting}
            aria-busy={isGoogleSubmitting}
          >
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path fill="#4285F4" d="M19.6 10.23c0-.68-.06-1.36-.18-2H10v3.78h5.39a4.62 4.62 0 0 1-2 3.03v2.52h3.23c1.89-1.74 2.98-4.3 2.98-7.33Z" />
              <path fill="#34A853" d="M10 20c2.7 0 4.97-.9 6.63-2.44l-3.23-2.52c-.9.6-2.04.95-3.4.95-2.61 0-4.83-1.76-5.62-4.13H1.04v2.6A10 10 0 0 0 10 20Z" />
              <path fill="#FBBC05" d="M4.38 11.86a6 6 0 0 1 0-3.72v-2.6H1.04a10 10 0 0 0 0 8.92l3.34-2.6Z" />
              <path fill="#EA4335" d="M10 3.96c1.47 0 2.78.5 3.82 1.5l2.86-2.86C14.96.99 12.7 0 10 0a10 10 0 0 0-8.96 5.54l3.34 2.6C5.17 5.72 7.39 3.96 10 3.96Z" />
            </svg>
            {isGoogleSubmitting
              ? t('auth.connectingGoogle')
              : isRegistering ? t('auth.signUpWithGoogle') : t('auth.continueWithGoogle')}
          </button>
        </>
      )}
    </form>
  )
}

function ActivationPage() {
  const { t } = useStudentLanguage()
  const location = useLocation()
  const token = new URLSearchParams(location.search).get('token') || ''
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)

  async function activateAccount(event) {
    event.preventDefault()
    setError('')
    setMessage('')
    const form = event.currentTarget
    const password = form.elements.password.value
    const confirmPassword = form.elements.confirmPassword.value
    if (password !== confirmPassword) {
      setError(t('auth.validation.passwordsMismatch'))
      return
    }

    setIsSubmitting(true)
    try {
      const response = await fetch(`${API_BASE_URL}/auth/activate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, password, confirmPassword }),
      })
      const result = await readApiResponse(response)
      if (!response.ok) throw new Error(result.message || t('auth.errors.activationFailed'))
      setMessage(result.message)
      form.reset()
    } catch (activationError) {
      setError(activationError instanceof Error ? activationError.message : t('auth.errors.activationFailed'))
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <main className="activation-page">
      <section className="dashboard-card">
        <BrandMark />
        <p className="dashboard-eyebrow">COLLEGE SUB-ADMIN</p>
        <h1>{t('auth.activateTitle')}</h1>
        {!token ? (
          <p role="alert">{t('auth.errors.resetMissingToken')}</p>
        ) : message ? (
          <>
            <p role="status">{message}</p>
            <a className="dashboard-button" href="/">{t('auth.continueToLogin')}</a>
          </>
        ) : (
          <form className="activation-form" onSubmit={activateAccount}>
            <label htmlFor="activation-password">{t('auth.passwordLabel')}</label>
            <input id="activation-password" name="password" type="password" minLength="8" maxLength="72" autoComplete="new-password" required />
            <label htmlFor="activation-confirm-password">{t('auth.confirmPasswordLabel')}</label>
            <input id="activation-confirm-password" name="confirmPassword" type="password" minLength="8" maxLength="72" autoComplete="new-password" required />
            {error && <p role="alert">{error}</p>}
            <button className="dashboard-button" type="submit" disabled={isSubmitting}>
              {isSubmitting ? t('auth.activatingAccount') : t('auth.activateButton')}
            </button>
          </form>
        )}
      </section>
    </main>
  )
}

function ForgotPasswordPage({ isDark, onToggleTheme }) {
  const { t } = useStudentLanguage()
  const [email, setEmail] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState(false)
  const [message, setMessage] = useState('')

  async function handleForgotPasswordSubmit(event) {
    event.preventDefault()
    setError('')
    const trimmedEmail = email.trim().toLowerCase()
    if (!trimmedEmail) {
      setError(t('auth.validation.enterRegisteredEmail'))
      return
    }

    setIsSubmitting(true)
    try {
      const response = await fetch(`${API_BASE_URL}/auth/forgot-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: trimmedEmail }),
      })
      const result = await readApiResponse(response)
      if (!response.ok) {
        throw new Error(result.message || t('auth.errors.forgotRequestFailed'))
      }
      setSuccess(true)
      setMessage(result.message || t('auth.forgotSentDefault'))
    } catch (err) {
      setError(err instanceof Error ? err.message : t('auth.errors.forgotSendFailed'))
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <main className="activation-page" data-theme={isDark ? 'dark' : 'light'}>
      <AuthTopControls isDark={isDark} onToggleTheme={onToggleTheme} />
      <section className="dashboard-card auth-card">
        <BrandMark />
        <p className="dashboard-eyebrow">{t('auth.forgotEyebrow')}</p>
        <h1>{t('auth.forgotTitle')}</h1>
        <p className="auth-card__description">
          {t('auth.forgotDescription')}
        </p>

        {success ? (
          <div className="auth-card__state">
            <div className="auth-card__icon is-success" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M20 6L9 17l-5-5" />
              </svg>
            </div>
            <h2>{t('auth.otpHeading')}</h2>
            <p className="auth-card__state-message">{message}</p>
            <p className="auth-card__state-note">
              {t('auth.forgotCheckSpam')}
            </p>
            <div className="auth-card__actions">
              <Link className="primary-button" to="/">
                {t('auth.returnToLogin')}
              </Link>
              <button
                type="button"
                className="text-button"
                onClick={() => {
                  setSuccess(false)
                  setError('')
                  setMessage('')
                }}
              >
                {t('auth.sendAnotherLink')}
              </button>
            </div>
          </div>
        ) : (
          <form className="activation-form" onSubmit={handleForgotPasswordSubmit}>
            <div className="field">
              <label htmlFor="recovery-email">{t('auth.registeredEmailLabel')}</label>
              <input
                id="recovery-email"
                type="email"
                name="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value)
                  setError('')
                }}
                placeholder={t('auth.registeredEmailPlaceholder')}
                required
                autoComplete="email"
                autoFocus
              />
            </div>
            {error && <p className="field-error" role="alert">{error}</p>}
            <button
              className="primary-button"
              type="submit"
              disabled={isSubmitting}
              aria-busy={isSubmitting}
            >
              {isSubmitting ? t('auth.sendingResetLink') : t('auth.sendResetLink')}
              {!isSubmitting && <span aria-hidden="true">→</span>}
            </button>
            <div className="auth-card__footer">
              <Link className="text-button" to="/">
                ← {t('auth.returnToLogin')}
              </Link>
            </div>
          </form>
        )}
      </section>
    </main>
  )
}

function ResetPasswordPage({ isDark, onToggleTheme }) {
  const { t } = useStudentLanguage()
  const location = useLocation()
  const token = new URLSearchParams(location.search).get('token') || ''
  const [isValidating, setIsValidating] = useState(true)
  const [tokenValid, setTokenValid] = useState(false)
  const [validationError, setValidationError] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState(false)
  const [successMessage, setSuccessMessage] = useState('')

  useEffect(() => {
    if (!token) {
      setIsValidating(false)
      setTokenValid(false)
      setValidationError(t('auth.errors.resetMissingToken'))
      return
    }

    let active = true
    async function validateToken() {
      try {
        const response = await fetch(`${API_BASE_URL}/auth/reset-password/validate?token=${encodeURIComponent(token)}`)
        const data = await readApiResponse(response)
        if (!active) return
        if (!response.ok) {
          setTokenValid(false)
          setValidationError(data.message || t('auth.errors.resetInvalidToken'))
        } else {
          setTokenValid(true)
          setValidationError('')
        }
      } catch {
        if (!active) return
        setTokenValid(false)
        setValidationError(t('auth.errors.resetValidateNetwork'))
      } finally {
        if (active) setIsValidating(false)
      }
    }

    validateToken()
    return () => { active = false }
  }, [token, t])

  async function handleResetPasswordSubmit(event) {
    event.preventDefault()
    setError('')
    if (password.length < 8) {
      setError(t('auth.validation.passwordTooShort', { min: 8 }))
      return
    }
    if (password.length > 72) {
      setError(t('auth.validation.passwordTooLong'))
      return
    }
    if (password !== confirmPassword) {
      setError(t('auth.validation.passwordsMismatch'))
      return
    }

    setIsSubmitting(true)
    try {
      const response = await fetch(`${API_BASE_URL}/auth/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, password, confirmPassword }),
      })
      const data = await readApiResponse(response)
      if (!response.ok) {
        throw new Error(data.message || t('auth.errors.resetFailedFallback'))
      }
      setSuccess(true)
      setSuccessMessage(data.message || t('auth.resetSuccessDefault'))
    } catch (err) {
      setError(err instanceof Error ? err.message : t('auth.errors.resetFailed'))
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <main className="activation-page" data-theme={isDark ? 'dark' : 'light'}>
      <AuthTopControls isDark={isDark} onToggleTheme={onToggleTheme} />
      <section className="dashboard-card auth-card">
        <BrandMark />
        <p className="dashboard-eyebrow">{t('auth.resetEyebrow')}</p>

        {isValidating ? (
          <div className="auth-card__state">
            <span className="username-availability__spinner" aria-hidden="true" style={{ width: 28, height: 28, borderWidth: 3 }} />
            <h2>{t('auth.verifyingResetLink')}</h2>
            <p className="auth-card__state-note">{t('auth.checkingTokenNote')}</p>
          </div>
        ) : !tokenValid ? (
          <div className="auth-card__state">
            <div className="auth-card__icon is-error" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="10" />
                <line x1="15" y1="9" x2="9" y2="15" />
                <line x1="9" y1="9" x2="15" y2="15" />
              </svg>
            </div>
            <h2>{t('auth.resetInvalidTitle')}</h2>
            <p className="auth-card__state-message">{validationError}</p>
            <p className="auth-card__state-note">
              {t('auth.resetExpiryNote')}
            </p>
            <div className="auth-card__actions">
              <Link className="primary-button" to="/forgot-password">
                {t('auth.requestNewLink')}
              </Link>
              <Link className="text-button" to="/">
                {t('auth.returnToLogin')}
              </Link>
            </div>
          </div>
        ) : success ? (
          <div className="auth-card__state">
            <div className="auth-card__icon is-success" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M20 6L9 17l-5-5" />
              </svg>
            </div>
            <h2>{t('auth.resetSuccessTitle')}</h2>
            <p className="auth-card__state-message">{successMessage}</p>
            <p className="auth-card__state-note">
              {t('auth.resetSuccessNote')}
            </p>
            <div className="auth-card__actions">
              <Link className="primary-button" to="/">
                {t('auth.logInNow')}
              </Link>
            </div>
          </div>
        ) : (
          <>
            <h1>{t('auth.createNewPasswordTitle')}</h1>
            <p className="auth-card__description">
              {t('auth.createNewPasswordDesc')}
            </p>

            <form className="activation-form" onSubmit={handleResetPasswordSubmit}>
              <PasswordField
                id="reset-new-password"
                name="password"
                label={t('auth.newPasswordLabel')}
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value)
                  setError('')
                }}
                autoComplete="new-password"
                strength={getPasswordStrength(password)}
              />

              <PasswordField
                id="reset-confirm-password"
                name="confirmPassword"
                label={t('auth.confirmNewPasswordLabel')}
                value={confirmPassword}
                onChange={(e) => {
                  setConfirmPassword(e.target.value)
                  setError('')
                }}
                autoComplete="new-password"
              />

              {error && <p className="field-error" role="alert">{error}</p>}

              <button
                className="primary-button"
                type="submit"
                disabled={isSubmitting}
                aria-busy={isSubmitting}
              >
                {isSubmitting ? t('auth.resettingPassword') : t('auth.resetPasswordButton')}
                {!isSubmitting && <span aria-hidden="true">→</span>}
              </button>

              <div className="auth-card__footer">
                <Link className="text-button" to="/">
                  {t('auth.cancelAndReturnLogin')}
                </Link>
              </div>
            </form>
          </>
        )}
      </section>
    </main>
  )
}

function getCachedDashboardUser(role) {
  try {
    const storedAuth = sessionStorage.getItem('lms.auth')
    const auth = storedAuth ? JSON.parse(storedAuth) : null
    const user = auth?.user
    if (
      typeof auth?.token !== 'string' ||
      !auth.token ||
      user?.role !== role ||
      typeof user.id !== 'string' ||
      !user.id
    ) {
      return null
    }
    return user
  } catch {
    return null
  }
}

function DashboardPage({ role, isDark, onToggleTheme, themePreference, onSetTheme }) {
  const location = useLocation()
  const [user, setUser] = useState(() => getCachedDashboardUser(role))
  const [error, setError] = useState('')
  const [mainAdminSidebarOpen, setMainAdminSidebarOpen] = useState(false)
  const [mainAdminSidebarCollapsed, setMainAdminSidebarCollapsed] = useState(true)
  const signOutStarted = useRef(false)
  const pendingSignOut = useRef(false)
  const roleLabels = {
    student: 'Student',
    main_admin: 'Main Admin',
    college_admin: 'College Sub-Admin',
  }
  const loginPath = '/'

  useEffect(() => {
    if (role !== 'main_admin') return undefined

    const handlePageShow = () => {
      if (getCachedDashboardUser(role)) return
      setUser(null)
      window.location.replace(loginPath)
    }

    window.addEventListener('pageshow', handlePageShow)
    return () => window.removeEventListener('pageshow', handlePageShow)
  }, [loginPath, role])

  useEffect(() => {
    const controller = new AbortController()

    async function verifyDashboardAccess() {
      try {
        const storedAuth = sessionStorage.getItem('lms.auth')
        let auth = storedAuth ? JSON.parse(storedAuth) : null
        if (typeof auth?.token !== 'string') {
          auth = await refreshAuthSession(API_BASE_URL)
        }
        if (typeof auth?.token !== 'string') {
          if (role === 'student') clearStudentDashboardCaches()
          if (storedAuth) {
            sessionStorage.removeItem('lms.auth')
            sessionStorage.setItem('lms.auth.notice', 'Your session expired. Please sign in again.')
          }
          window.location.replace(loginPath)
          return
        }

        const response = await fetchWithAuth(`${API_BASE_URL}/auth/dashboard/${DASHBOARD_API_ROLES[role]}`, {
          headers: { Authorization: `Bearer ${auth.token}` },
          signal: controller.signal,
        }, API_BASE_URL, auth.token)
        const result = await readApiResponse(response)
        if (isInvalidSessionResponse(response, result)) {
          if (role === 'student') clearStudentDashboardCaches()
          sessionStorage.removeItem('lms.auth')
          sessionStorage.setItem('lms.auth.notice', 'Your session expired. Please sign in again.')
          window.location.replace(loginPath)
          return
        }
        const userIsActive =
          result.user?.isActive === true &&
          ['active', 'approved'].includes(String(result.user?.status || '').toLowerCase())
        if (!response.ok) {
          setError(result.message || 'Your account could not access this dashboard.')
          return
        }
        if (result.user?.role !== role) {
          setError('This account does not match the selected dashboard role.')
          return
        }
        if (role === 'college_admin' && !userIsActive) {
          setError('Your college administrator account is not active.')
          return
        }

        setUser(result.user)
      } catch (requestError) {
        if (requestError.name !== 'AbortError') {
          setError('We couldn’t verify your session. Check the connection and try again.')
        }
      }
    }

    verifyDashboardAccess()
    return () => controller.abort()
  }, [role, loginPath])

  useEffect(() => {
    if (role !== 'student' || String(user?.approvalStatus || '').toLowerCase() === 'approved') return undefined

    let active = true
    let checking = false
    async function refreshApprovalStatus() {
      if (checking) return
      checking = true
      try {
        const storedAuth = sessionStorage.getItem('lms.auth')
        const auth = storedAuth ? JSON.parse(storedAuth) : null
        if (typeof auth?.token !== 'string') return
        const response = await fetchWithAuth(
          `${API_BASE_URL}/auth/dashboard/student`,
          { headers: { Authorization: `Bearer ${auth.token}` } },
          API_BASE_URL,
          auth.token,
        )
        if (!response.ok) return
        const result = await response.json()
        if (!active || result.user?.id !== user?.id) return
        if (String(result.user?.approvalStatus || '').toLowerCase() === 'approved') {
          clearStudentDashboardCaches()
          setUser(result.user)
          sessionStorage.setItem('lms.auth', JSON.stringify({
            ...auth,
            user: result.user,
          }))
        }
      } catch (requestError) {
        if (requestError.name !== 'AbortError') {
          console.warn('[approval-status] refresh_failed')
        }
      } finally {
        checking = false
      }
    }

    const timer = window.setInterval(refreshApprovalStatus, 5000)
    window.addEventListener('focus', refreshApprovalStatus)
    return () => {
      active = false
      window.clearInterval(timer)
      window.removeEventListener('focus', refreshApprovalStatus)
    }
  }, [role, user?.id, user?.approvalStatus])

  const signOut = useCallback(() => {
    if (hasActiveAuthSessionOperation()) {
      pendingSignOut.current = true
      return
    }
    pendingSignOut.current = false
    if (signOutStarted.current) return
    signOutStarted.current = true
    if (role === 'student') clearStudentDashboardCaches()
    if (role === 'main_admin') setUser(null)
    sessionStorage.removeItem('lms.auth')
    window.location.replace(loginPath)
  }, [loginPath, role])

  useEffect(() => {
    const handleAuthOperationIdle = () => {
      if (pendingSignOut.current) signOut()
    }
    window.addEventListener('lms:auth-operation-idle', handleAuthOperationIdle)
    return () => window.removeEventListener('lms:auth-operation-idle', handleAuthOperationIdle)
  }, [signOut])

  useEffect(() => {
    const handleExpiredSession = (event) => {
      try {
        sessionStorage.setItem(
          'lms.auth.notice',
          event.detail?.message || 'Your session expired. Please sign in again.',
        )
      } catch {}
      signOut()
    }
    window.addEventListener('lms:auth-expired', handleExpiredSession)
    return () => window.removeEventListener('lms:auth-expired', handleExpiredSession)
  }, [signOut])

  function updateAccount(updatedAccount) {
    setUser((current) => current ? { ...current, ...updatedAccount } : current)
    const storedAuth = sessionStorage.getItem('lms.auth')
    if (!storedAuth) return
    try {
      const auth = JSON.parse(storedAuth)
      if (role === 'student' && updatedAccount.id && updatedAccount.id !== auth.user?.id) {
        clearStudentDashboardCaches()
      }
      sessionStorage.setItem('lms.auth', JSON.stringify({
        ...auth,
        user: { ...auth.user, ...updatedAccount },
      }))
    } catch {
      if (role === 'student') clearStudentDashboardCaches()
      sessionStorage.removeItem('lms.auth')
      window.location.replace('/')
    }
  }

  if (role === 'student') {
    if (user && String(user.approvalStatus || '').toLowerCase() !== 'approved') {
      return (
        <PendingApprovalDashboard
          user={user}
          onLogout={signOut}
          isDark={isDark}
          onToggleTheme={onToggleTheme}
        />
      )
    }
    return (
      <StudentDashboard
        key={user?.id || 'student-session'}
        user={user}
        loading={!user && !error}
        error={error}
        onRetry={() => window.location.reload()}
        onLogout={signOut}
        isDark={isDark}
        onToggleTheme={onToggleTheme}
        themePreference={themePreference}
        onSetTheme={onSetTheme}
        onAccountUpdated={updateAccount}
      />
    )
  }

  if (role === 'main_admin' && user && location.pathname.startsWith('/admin/profile')) {
    return (
      <>
        <WorkspaceTopbar
          title="Admin Profile"
          name={user.fullName}
          email={user.email}
          roleLabel={roleLabels[role]}
          dashboardPath="/admin/dashboard"
          helpPath="/admin/support"
          settingsPath="/admin/settings"
          isDark={isDark}
          onToggleTheme={onToggleTheme}
          onLogout={signOut}
        />
        <AdminProfilePage
          user={user}
          onAccountUpdated={updateAccount}
          onLogout={signOut}
          isDark={isDark}
          standalone
        />
      </>
    )
  }
  if (role === 'main_admin' && user) {
    return (
      <AdminDashboard
        user={user}
        onAccountUpdated={updateAccount}
        onLogout={signOut}
        isDark={isDark}
        onToggleTheme={onToggleTheme}
        themePreference={themePreference}
        onSetTheme={onSetTheme}
        sidebarOpen={mainAdminSidebarOpen}
        sidebarCollapsed={mainAdminSidebarCollapsed}
        onSidebarOpenChange={setMainAdminSidebarOpen}
        onSidebarCollapsedChange={setMainAdminSidebarCollapsed}
      />
    )
  }
  if (
    role === 'college_admin' &&
    user &&
    (location.pathname.startsWith('/admin/support') || location.pathname.startsWith('/college-admin/support'))
  ) {
    return (
      <AdminSupport
        user={user}
        onLogout={signOut}
        isDark={isDark}
        onToggleTheme={onToggleTheme}
        dashboardPath="/college-admin/dashboard"
        supportPath="/college-admin/support"
        settingsPath="/college-admin/settings"
        roleLabel={roleLabels[role]}
      />
    )
  }
  if (role === 'college_admin' && user && location.pathname.startsWith('/college-admin/settings')) {
    return (
      <>
        <WorkspaceTopbar
          title="Settings"
          name={user.fullName}
          email={user.email}
          roleLabel={roleLabels[role]}
          dashboardPath="/college-admin/dashboard"
          helpPath="/college-admin/support"
          isDark={isDark}
          onToggleTheme={onToggleTheme}
          onLogout={signOut}
        />
        <SettingsPage
          user={user}
          onAccountUpdated={updateAccount}
          themePreference={themePreference}
          onSetTheme={onSetTheme}
          onLogout={signOut}
          standalone
        />
      </>
    )
  }
  if (role === 'college_admin' && user) {
    return (
      <CollegeAdminDashboard
        user={user}
        onLogout={signOut}
        isDark={isDark}
        onToggleTheme={onToggleTheme}
      />
    )
  }
  return (
    <main className="dashboard-landing">
      <section className="dashboard-card" aria-live="polite">
        <BrandMark />
        {error ? (
          <>
            <h1>Session verification failed</h1>
            <p>{error}</p>
            <button className="dashboard-button" type="button" onClick={() => window.location.reload()}>
              Try again
            </button>
            <button className="dashboard-signout" type="button" onClick={signOut}>
              Return to login
            </button>
          </>
        ) : user ? (
          <>
            <p className="dashboard-eyebrow">{roleLabels[role]} ACCOUNT</p>
            <h1>Welcome{user.fullName ? `, ${user.fullName}` : ''}.</h1>
            <p>You’re signed in to your {roleLabels[role].toLowerCase()} learning space.</p>
            <button className="dashboard-button" type="button" onClick={signOut}>
              Log out
            </button>
          </>
        ) : (
          <p>Verifying your account…</p>
        )}
      </section>
    </main>
  )
}

function App() {
  const location = useLocation()
  const isAdminLogin = location.pathname === '/admin/login'
  const [mode, setMode] = useState(
    () => !isAdminLogin && new URLSearchParams(window.location.search).get('mode') === 'register'
      ? 'register'
      : 'login',
  )
  const [message, setMessage] = useState(() => {
    try {
      const deletedNotice = sessionStorage.getItem('lms.account_deleted_notice')
      if (deletedNotice) {
        sessionStorage.removeItem('lms.account_deleted_notice')
        return { text: deletedNotice, type: 'success' }
      }
    } catch {}
    return null
  })

  useEffect(() => {
    try {
      const deletedNotice = sessionStorage.getItem('lms.account_deleted_notice')
      if (deletedNotice && location.pathname === '/') {
        sessionStorage.removeItem('lms.account_deleted_notice')
        setMessage({ text: deletedNotice, type: 'success' })
      }
      const authNotice = sessionStorage.getItem('lms.auth.notice')
      if (authNotice && location.pathname === '/') {
        sessionStorage.removeItem('lms.auth.notice')
        setMessage({ text: authNotice, type: 'error' })
      }
    } catch {}
  }, [location.pathname])
  const [themePreference, setThemePreference] = useState(() => {
    const storedTheme = localStorage.getItem('lms.theme')
    return storedTheme === 'dark' ? 'dark' : 'light'
  })
  const isDark = themePreference === 'dark'
  useEffect(() => {
    document.documentElement.dataset.theme = isDark ? 'dark' : 'light'
    document.documentElement.dataset.tableDensity = localStorage.getItem('lms.table-density') === 'compact'
      ? 'compact'
      : 'comfortable'
    localStorage.setItem('lms.theme', themePreference)
  }, [isDark, themePreference])
  const activeMode = isAdminLogin ? 'login' : mode
  const isRegistering = activeMode === 'register'
  const dashboardRole = location.pathname.startsWith('/student/')
    ? 'student'
    : (location.pathname.startsWith('/admin/') && !isAdminLogin) || location.pathname === '/admin'
      ? 'main_admin'
      : location.pathname.startsWith('/college-admin/')
        ? 'college_admin'
        : Object.entries(DASHBOARD_PATHS)
          .find(([, path]) => path === location.pathname)?.[0]

  function switchMode(nextMode) {
    setMode(nextMode)
    setMessage(null)
  }

  function completeRegistration(text) {
    setMode('login')
    setMessage({ text, type: 'success' })
  }

  function toggleTheme() {
    setThemePreference(isDark ? 'light' : 'dark')
  }

  if (location.pathname === '/student') {
    return (
      <Navigate
        to={{ pathname: DASHBOARD_PATHS.student, search: location.search, hash: location.hash }}
        replace
      />
    )
  }

  if (location.pathname === '/admin') {
    return (
      <Navigate
        to={{ pathname: DASHBOARD_PATHS.main_admin, search: location.search, hash: location.hash }}
        replace
      />
    )
  }

  if (location.pathname === '/user' || location.pathname.startsWith('/user/')) {
    const legacyPath = location.pathname.slice('/user'.length) || '/dashboard'
    return (
      <Navigate
        to={{
          pathname: `/student${legacyPath}`,
          search: location.search,
          hash: location.hash,
        }}
        replace
      />
    )
  }

  if (dashboardRole) {
    return (
      <DashboardPage
        role={dashboardRole}
        isDark={isDark}
        onToggleTheme={toggleTheme}
        themePreference={themePreference}
        onSetTheme={setThemePreference}
      />
    )
  }
  return (
    <StudentLanguageProvider>
      <AuthRoutesView
        pathname={location.pathname}
        isDark={isDark}
        onToggleTheme={toggleTheme}
        isRegistering={isRegistering}
        isAdminLogin={isAdminLogin}
        activeMode={activeMode}
        message={message}
        setMessage={setMessage}
        completeRegistration={completeRegistration}
        switchMode={switchMode}
      />
    </StudentLanguageProvider>
  )
}

function AuthRoutesView({
  pathname,
  isDark,
  onToggleTheme,
  isRegistering,
  isAdminLogin,
  activeMode,
  message,
  setMessage,
  completeRegistration,
  switchMode,
}) {
  const { t } = useStudentLanguage()

  if (pathname === '/activate') {
    return <ActivationPage />
  }
  if (pathname === '/forgot-password') {
    return <ForgotPasswordPage isDark={isDark} onToggleTheme={onToggleTheme} />
  }
  if (pathname === '/reset-password') {
    return <ResetPasswordPage isDark={isDark} onToggleTheme={onToggleTheme} />
  }

  return (
    <main
      className={`auth-page${isRegistering ? ' auth-page--register' : ''}${isAdminLogin ? ' auth-page--admin-login' : ''}`}
      data-theme={isDark ? 'dark' : 'light'}
    >
      {!isRegistering && <AuthTopControls isDark={isDark} onToggleTheme={onToggleTheme} />}
      <section className="welcome-panel" aria-label={t('auth.welcomeAriaLabel')}>
        <div className="welcome-top">
          <BrandMark />
          <span className="welcome-note">{t('auth.welcomeNote')}</span>
        </div>

        <div className="welcome-copy">
          <span className="welcome-kicker"><span /> {t('auth.welcomeKicker')}</span>
          <h2>{t('auth.welcomeHeadlineLine1')}<br />{t('auth.welcomeHeadlineBefore')}<span>{t('auth.welcomeHeadlineAccent')}</span></h2>
          <p>{t('auth.welcomeBody')}</p>
        </div>

        {isRegistering && (
          <svg
            className="welcome-illustration"
            viewBox="0 0 500 250"
            fill="none"
            aria-hidden="true"
          >
            <ellipse cx="249" cy="216" rx="188" ry="15" fill="#E6E9DA" />
            <path d="M92 121V78a48 48 0 0 1 48-48h220a32 32 0 0 1 32 32v59" stroke="#D8DDCF" strokeWidth="2" />
            <path d="M111 120V79a29 29 0 0 1 29-29h57" stroke="#B8CDBE" strokeWidth="3" strokeLinecap="round" />
            <circle cx="372" cy="76" r="13" fill="#E7C976" opacity=".8" />
            <path d="M80 190h342" stroke="#C9A97C" strokeWidth="8" strokeLinecap="round" />
            <path d="m115 198-8 22m275-22 8 22" stroke="#A98761" strokeWidth="6" strokeLinecap="round" />
            <path d="M111 184h34v-25a17 17 0 0 0-17-17h-1a16 16 0 0 0-16 16v26Z" fill="#8BAE9C" />
            <path d="M128 143v-20" stroke="#8BAE9C" strokeWidth="4" strokeLinecap="round" />
            <path d="M127 125c-14-13-13-24-9-29 12 4 17 13 14 25m-2-2c2-17 11-24 18-24 2 13-4 23-16 29" stroke="#6F9B83" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M209 162c0-22 18-40 40-40h7c18 0 33 15 33 33v24h-80v-17Z" fill="#6F9B83" />
            <path d="M220 87c0-17 13-30 30-30s30 13 30 30v5c0 17-13 30-30 30s-30-13-30-30v-5Z" fill="#D9A985" />
            <path d="M219 89c-5-20 8-38 28-38 14 0 24 8 28 21-7-3-13-8-17-15-6 10-19 16-37 16l-2 16Z" fill="#45564D" />
            <path d="M223 105c8 10 18 15 31 16" stroke="#C88F6A" strokeWidth="3" strokeLinecap="round" />
            <path d="M250 129v15" stroke="#D9A985" strokeWidth="5" strokeLinecap="round" />
            <path d="M263 148h80l9 37h-97l8-37Z" fill="#DCE8E0" stroke="#7D9E8C" strokeWidth="3" strokeLinejoin="round" />
            <path d="M273 157h60" stroke="#A7BDB0" strokeWidth="3" strokeLinecap="round" />
            <path d="m242 159 24 23m69-1 16-16" stroke="#D9A985" strokeWidth="7" strokeLinecap="round" />
            <path d="M262 185h90" stroke="#718A7B" strokeWidth="4" strokeLinecap="round" />
            <path d="M359 180h39v-7h-39z" fill="#E7C976" />
            <path d="M364 170h34v-7h-34z" fill="#E9E5D6" />
            <path d="M371 160h27v-7h-27z" fill="#8BAE9C" />
            <path d="M387 146c6-11 13-15 19-14-1 8-7 14-17 17m-3-2c-2-11-8-16-14-16 0 8 5 14 14 18" stroke="#789B81" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M383 149v10m-9 0h19" stroke="#A98761" strokeWidth="3" strokeLinecap="round" />
            <path d="m173 74 4 9 10 1-7 6 2 9-9-5-8 5 2-9-7-6 10-1 3-9Z" fill="#E5C36F" opacity=".85" />
            <circle cx="315" cy="80" r="4" fill="#83A994" />
            <circle cx="188" cy="121" r="3" fill="#83A994" />
          </svg>
        )}

        <div className="learning-card" aria-hidden="true">
          <div className="card-icon">
            <svg viewBox="0 0 32 32" fill="none">
              <path d="M7 6.5h11.5A3.5 3.5 0 0 1 22 10v15.5H10A3 3 0 0 1 7 22.5v-16Z" />
              <path d="M22 11h3v14.5h-3M11 12h7M11 16h7M11 20h5" />
            </svg>
          </div>
          <div className="card-copy">
            <span>{t('auth.learningCardEyebrow')}</span>
            <strong>{t('auth.learningCardTitle')}</strong>
          </div>
          <div className="card-sparkle">✳</div>
          <div className="progress-track"><span /></div>
          <div className="progress-label"><span>{t('auth.learningCardProgress')}</span><span>✦</span></div>
        </div>

        <div className="hero-features" aria-label={t('auth.heroFeaturesAria')}>
          <div className="hero-feature">
            <span className="feature-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none">
                <path d="m2.5 9 9.5-5 9.5 5-9.5 5-9.5-5Z" />
                <path d="M6.5 11.2v4.3c3.2 2.7 7.8 2.7 11 0v-4.3M21.5 9v6" />
              </svg>
            </span>
            <strong>{t('auth.featureLearnTitle')}</strong>
            <span className="feature-description">{t('auth.featureLearnDesc')}</span>
          </div>
          <div className="hero-feature">
            <span className="feature-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none">
                <circle cx="9" cy="8" r="3" />
                <path d="M3.5 19v-1.5A5.5 5.5 0 0 1 9 12a5.5 5.5 0 0 1 5.5 5.5V19h-11Z" />
                <path d="M16 5.3a3 3 0 0 1 0 5.8m2 2a5.5 5.5 0 0 1 2.5 4.6V19h-4" />
              </svg>
            </span>
            <strong>{t('auth.featureTeachTitle')}</strong>
            <span className="feature-description">{t('auth.featureTeachDesc')}</span>
          </div>
          <div className="hero-feature">
            <span className="feature-icon" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none">
                <path d="M4 19V5M4 19h17" />
                <path d="m7 15 4-4 3 2 5-6M15.5 7H19v3.5" />
              </svg>
            </span>
            <strong>{t('auth.featureGrowTitle')}</strong>
            <span className="feature-description">{t('auth.featureGrowDesc')}</span>
          </div>
        </div>

        <span className="welcome-orbit orbit-one" aria-hidden="true" />
        <span className="welcome-orbit orbit-two" aria-hidden="true" />
      </section>

      <section className={`form-panel${isRegistering ? '' : ' form-panel--login'}`} aria-label={t('auth.accountAccessAria')}>
        {isRegistering && <AuthTopControls isDark={isDark} onToggleTheme={onToggleTheme} />}
        <div className="mobile-brand"><BrandMark /></div>
        <div className="auth-shell">
          <AuthForm
            key={`${activeMode}-${isAdminLogin ? 'admin' : 'learner'}`}
            mode={activeMode}
            role={isAdminLogin ? 'Main Admin' : 'Student'}
            onMessage={(text, type = 'success') => setMessage(text ? { text, type } : null)}
            onRegistrationSuccess={completeRegistration}
          />
          <div
            className="form-message"
            data-status={message?.type || 'success'}
            role={message?.type === 'error' ? 'alert' : 'status'}
            aria-live={message?.type === 'error' ? 'assertive' : 'polite'}
          >
            {message?.text || ''}
          </div>

          {isAdminLogin ? (
            <p className="auth-mode-prompt"><Link to="/">{t('auth.backToLearnerLogin')}</Link></p>
          ) : (
            <>
              <p className="auth-mode-prompt">
                {isRegistering ? t('auth.hasAccountPrompt') : t('auth.noAccountPrompt')}
                <button
                  type="button"
                  onClick={() => switchMode(isRegistering ? 'login' : 'register')}
                >
                  {isRegistering ? t('auth.logInAction') : t('auth.signUpAction')}
                </button>
              </p>
              <p className="terms-note">
                {t('auth.termsBefore')}<a href="#terms">{t('auth.termsLink')}</a>{t('auth.termsBetween')}<a href="#privacy">{t('auth.privacyLink')}</a>{t('auth.termsAfter')}
              </p>
            </>
          )}
        </div>
        {!isRegistering && <div className="form-bottom"><span>{t('welcome.footerMadeFor')}</span><span>{t('auth.footerCopyright')}</span></div>}
      </section>
    </main>
  )
}

export default App
