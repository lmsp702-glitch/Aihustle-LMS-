import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { API_BASE_URL } from './api-base-url.js'
import { fetchWithAuth, isInvalidSessionResponse } from './auth-session.js'
import { useOptionalStudentLanguage } from './i18n/StudentLanguageContext.jsx'
import {
  getMockInterviewQuestionCount,
  readMockInterviewReviewSetup,
  readMockInterviewSetup,
  saveMockInterviewReviewSetup,
  saveMockInterviewSession,
} from './mock-interview-state.js'
import './MockInterviewReview.css'

function ReviewIcon({ name, size = 20 }) {
  const paths = {
    arrowLeft: <><path d="m15 18-6-6 6-6" /><path d="M9 12h10" /></>,
    arrowRight: <><path d="M5 12h14M14 7l5 5-5 5" /></>,
    clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
    monitor: <><rect x="3" y="4" width="18" height="13" rx="2" /><path d="M8 21h8M12 17v4" /></>,
    user: <><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></>,
    mic: <><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3M9 21h6" /></>,
    check: <><path d="m5 12 4 4L19 6" /></>,
    info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></>,
    briefcase: <><rect x="3" y="7" width="18" height="13" rx="2" /><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 12h18" /></>,
    code: <><path d="m8 9-4 3 4 3M16 9l4 3-4 3M14 6l-4 12" /></>,
    chart: <><path d="M4 20V10h4v10M10 20V4h4v16M16 20v-7h4v7" /></>,
    globe: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18" /></>,
    message: <><path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5 8 8 0 0 1-3.5-.8L4 20l1.5-4A7.5 7.5 0 1 1 20 11.5Z" /></>,
  }

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[name]}
    </svg>
  )
}

function ChoiceButton({ selected, onClick, children, className = '' }) {
  return (
    <button
      type="button"
      className={`mock-review__choice${selected ? ' is-selected' : ''} ${className}`.trim()}
      onClick={onClick}
    >
      {children}
      {selected && <span className="mock-review__choice-check"><ReviewIcon name="check" size={14} /></span>}
    </button>
  )
}

function Avatar({ gender }) {
  const isFemale = gender === 'female'
  return (
    <div className={`mock-review__avatar mock-review__avatar--${gender}`} aria-hidden="true">
      <svg viewBox="0 0 120 95">
        <rect width="120" height="95" rx="8" fill={isFemale ? '#e9e0f6' : '#dce8e6'} />
        <circle cx="60" cy="36" r="22" fill={isFemale ? '#efbd9d' : '#e2ad86'} />
        <path
          d={isFemale
            ? 'M38 38c0-23 11-34 23-34 16 0 25 15 23 37-7-7-11-15-13-24-8 10-19 17-33 21Z'
            : 'M38 35c0-22 10-31 23-31 14 0 24 11 24 31-8-7-13-14-16-22-8 10-18 16-31 22Z'}
          fill={isFemale ? '#4d352d' : '#2f302f'}
        />
        <circle cx="52" cy="38" r="1.8" fill="#47342e" />
        <circle cx="68" cy="38" r="1.8" fill="#47342e" />
        <path d="M54 48c4 3 8 3 12 0" fill="none" stroke="#9b6658" strokeWidth="2" strokeLinecap="round" />
        <path d="M27 95c4-25 16-37 33-37 18 0 30 12 34 37H27Z" fill={isFemale ? '#7740a7' : '#263f3a'} />
      </svg>
    </div>
  )
}

const durationOptions = [
  { value: '10', count: 6 },
  { value: '15', count: 10 },
  { value: '20', count: 13 },
  { value: '30', count: 20 },
]

const roleDisplayKeys = {
  'Frontend Developer': 'mockInterview.setup.roles.frontendDeveloper',
  'Backend Developer': 'mockInterview.setup.roles.backendDeveloper',
  'Full Stack Developer': 'mockInterview.setup.roles.fullStackDeveloper',
  'Mobile App Developer': 'mockInterview.setup.roles.mobileAppDeveloper',
  'Python Developer': 'mockInterview.setup.roles.pythonDeveloper',
  'Java Developer': 'mockInterview.setup.roles.javaDeveloper',
  'Data Analyst': 'mockInterview.setup.roles.dataAnalyst',
  'UI/UX Designer': 'mockInterview.setup.roles.uiUxDesigner',
  'DevOps Engineer': 'mockInterview.setup.roles.devOpsEngineer',
  'Software Tester / QA': 'mockInterview.setup.roles.softwareTesterQa',
  'Product Manager': 'mockInterview.setup.roles.productManager',
  'Other (Specify)': 'mockInterview.setup.roles.otherSpecify',
}

export default function MockInterviewReview({ onLogout }) {
  const navigate = useNavigate()
  const { t } = useOptionalStudentLanguage()
  const [setup] = useState(() => readMockInterviewSetup())
  const [reviewSetup, setReviewSetup] = useState(() => readMockInterviewReviewSetup())
  const [isGenerating, setIsGenerating] = useState(false)
  const [generationError, setGenerationError] = useState('')
  const {
    duration,
    interviewerExperience,
    interviewerGender,
  } = reviewSetup

  useEffect(() => {
    saveMockInterviewReviewSetup(reviewSetup)
  }, [reviewSetup])

  function updateReviewSetup(field, value) {
    setGenerationError('')
    setReviewSetup((current) => ({ ...current, [field]: value }))
  }

  const questionCount = getMockInterviewQuestionCount(duration)

  async function startInterview() {
    if (!isPageOneComplete || !isReviewComplete || isGenerating) return

    let auth = null
    try {
      const savedAuth = sessionStorage.getItem('lms.auth')
      auth = savedAuth ? JSON.parse(savedAuth) : null
    } catch {
      auth = null
    }
    if (typeof auth?.token !== 'string' || !auth.token) {
      onLogout?.()
      setGenerationError(t('mockInterview.sessionEnded'))
      return
    }

    setIsGenerating(true)
    setGenerationError('')
    try {
      const response = await fetchWithAuth(
        `${API_BASE_URL}/mock-interviews/generate-questions`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${auth.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            jobRole: role,
            experience: setup.experience,
            interviewType: setup.interviewType,
            difficulty: setup.difficulty,
            language: setup.interviewLanguage || 'en',
            duration,
            questionCount,
            answerMode: setup.answerMode || 'text',
            interviewerExperience,
            interviewerGender: interviewerGender || 'female',
          }),
        },
        API_BASE_URL,
        auth.token,
      )
      const result = await response.json().catch(() => ({}))
      if (isInvalidSessionResponse(response, result)) {
        onLogout?.()
        throw new Error(t('mockInterview.sessionEnded'))
      }
      if (!response.ok) {
        throw new Error(result.message || t('mockInterview.generateErrorFallback'))
      }
      if (!result?.sessionId || !Array.isArray(result.questions) || result.questions.length === 0) {
        throw new Error(t('mockInterview.generateErrorFallback'))
      }
      saveMockInterviewSession(result)
      navigate(`/student/mock-interview/session?sessionId=${encodeURIComponent(result.sessionId)}`)
    } catch (error) {
      setGenerationError(
        error instanceof Error && error.message
          ? error.message
          : t('mockInterview.generateErrorFallback'),
      )
    } finally {
      setIsGenerating(false)
    }
  }

  const role = setup.jobRole === 'Other (Specify)'
    ? setup.customJobRole.trim() || ''
    : setup.jobRole
  const roleDisplay = setup.jobRole === 'Other (Specify)'
    ? setup.customJobRole.trim() || t('mockInterview.notSelected')
    : roleDisplayKeys[setup.jobRole]
      ? t(roleDisplayKeys[setup.jobRole])
      : setup.jobRole || t('mockInterview.notSelected')
  const experienceDisplay = {
    fresher: t('mockInterview.experiences.fresher'),
    entry: t('mockInterview.experiences.entry'),
    mid: t('mockInterview.experiences.mid'),
  }[setup.experience] || t('mockInterview.notSelected')
  const typeDisplay = {
    technical: t('mockInterview.categories.technical'),
    behavioral: t('mockInterview.categories.behavioral'),
    mixed: t('mockInterview.categories.mixedFull'),
  }[setup.interviewType] || t('mockInterview.notSelected')
  const difficultyDisplay = {
    beginner: t('mockInterview.difficulties.beginner'),
    intermediate: t('mockInterview.difficulties.intermediate'),
    advanced: t('mockInterview.difficulties.advanced'),
  }[setup.difficulty] || t('mockInterview.notSelected')
  const languageDisplay = {
    en: t('common.englishLanguage'),
    fr: t('common.frenchLanguage'),
  }[setup.interviewLanguage] || t('mockInterview.notSelected')
  const answerModeDisplay = {
    voice: t('mockInterview.answerModes.voice'),
    text: t('mockInterview.answerModes.text'),
  }[setup.answerMode] || t('mockInterview.notSelected')
  const genderLabel = interviewerGender === 'female'
    ? t('mockInterview.review.femaleLabel')
    : interviewerGender === 'male'
      ? t('mockInterview.review.maleLabel')
      : ''
  const interviewer = interviewerExperience === 'character'
    ? genderLabel
      ? t('mockInterview.review.interviewerWithGender', { experience: t('mockInterview.review.aiCharacter'), gender: genderLabel })
      : t('mockInterview.review.aiCharacter')
    : interviewerExperience === 'voice'
      ? genderLabel
        ? t('mockInterview.review.interviewerWithGender', { experience: t('mockInterview.review.voiceOnly'), gender: genderLabel })
        : t('mockInterview.review.voiceOnly')
      : t('mockInterview.notSelected')
  const isPageOneComplete = Boolean(
    setup.jobRole
    && setup.experience
    && setup.interviewType
    && setup.difficulty
    && setup.interviewLanguage
    && setup.answerMode
    && (setup.jobRole !== 'Other (Specify)' || setup.customJobRole.trim()),
  )
  const isReviewComplete = Boolean(
    duration
    && interviewerExperience
    && (interviewerExperience === 'voice' || interviewerGender),
  )

  return (
    <div className="mock-review">
      <Link className="mock-review__back" to="/student/mock-interview">
        <ReviewIcon name="arrowLeft" size={18} />
        <span>{t('mockInterview.review.backToDashboard')}</span>
      </Link>

      <div className="mock-review__heading-row">
        <div>
          <h1>{t('mockInterview.review.title')}</h1>
          <p>{t('mockInterview.review.subtitle')}</p>
        </div>
        <div className="mock-review__steps" aria-label={t('mockInterview.stepsAria')}>
          <div className="mock-review__step is-complete"><span><ReviewIcon name="check" size={15} /></span><strong>{t('mockInterview.steps.setup')}</strong></div>
          <div className="mock-review__step is-active"><span>2</span><strong>{t('mockInterview.steps.review')}</strong></div>
          <div className="mock-review__step"><span>3</span><strong>{t('mockInterview.steps.interview')}</strong></div>
        </div>
      </div>

      <div className="mock-review__layout">
        <section className="mock-review__form" aria-label={t('mockInterview.review.formAria')}>
          <div className="mock-review__field">
            <div className="mock-review__field-title">
              <span><ReviewIcon name="clock" size={23} /></span>
              <div><h2>{t('mockInterview.review.durationTitle')}</h2><p>{t('mockInterview.review.durationSubtitle')}</p></div>
            </div>
            <div className="mock-review__duration">
              {durationOptions.map((option) => (
                <ChoiceButton
                  key={option.value}
                  selected={duration === option.value}
                  onClick={() => updateReviewSetup('duration', option.value)}
                >
                  <strong>{t('mockInterview.review.minutesOption', { minutes: option.value })}</strong>
                  <small>{t('mockInterview.questionsCountLabel', { count: option.count })}</small>
                </ChoiceButton>
              ))}
            </div>
          </div>

          <div className="mock-review__field">
            <div className="mock-review__field-title">
              <span><ReviewIcon name="monitor" size={23} /></span>
              <div><h2>{t('mockInterview.review.experienceTitle')}</h2><p>{t('mockInterview.review.experienceSubtitle')}</p></div>
            </div>
            <div className="mock-review__experience">
              <ChoiceButton
                selected={interviewerExperience === 'character'}
                onClick={() => updateReviewSetup('interviewerExperience', 'character')}
                className="mock-review__experience-choice"
              >
                <span className="mock-review__experience-icon"><ReviewIcon name="user" size={22} /></span>
                <span><strong>{t('mockInterview.review.aiCharacter')}</strong><small>{t('mockInterview.review.aiCharacterSub')}</small></span>
                <Avatar gender="female" />
              </ChoiceButton>
              <ChoiceButton
                selected={interviewerExperience === 'voice'}
                onClick={() => updateReviewSetup('interviewerExperience', 'voice')}
                className="mock-review__experience-choice"
              >
                <span className="mock-review__experience-icon"><ReviewIcon name="mic" size={22} /></span>
                <span><strong>{t('mockInterview.review.voiceOnly')}</strong><small>{t('mockInterview.review.voiceOnlySub')}</small></span>
                <span className="mock-review__wave" aria-hidden="true"><i /><i /><i /><i /><i /></span>
              </ChoiceButton>
            </div>
          </div>

          <div className="mock-review__field">
            <div className="mock-review__field-title">
              <span><ReviewIcon name="user" size={23} /></span>
              <div><h2>{t('mockInterview.review.chooseCharacterTitle')}</h2><p>{t('mockInterview.review.chooseCharacterSubtitle')}</p></div>
            </div>
            <div className="mock-review__characters">
              <ChoiceButton selected={interviewerGender === 'male'} onClick={() => updateReviewSetup('interviewerGender', 'male')}>
                <Avatar gender="male" />
                <span><i className="mock-review__radio" />{t('mockInterview.review.maleInterviewer')}</span>
              </ChoiceButton>
              <ChoiceButton selected={interviewerGender === 'female'} onClick={() => updateReviewSetup('interviewerGender', 'female')}>
                <Avatar gender="female" />
                <span><i className="mock-review__radio" />{t('mockInterview.review.femaleInterviewer')}</span>
              </ChoiceButton>
            </div>
          </div>
        </section>

        <aside className="mock-review__sidebar">
          <section className="mock-review__summary">
            <div className="mock-review__summary-heading">
              <h2>{t('mockInterview.review.summaryTitle')}</h2>
              <span aria-hidden="true">✓</span>
            </div>
            <dl>
              <div><dt><ReviewIcon name="user" size={18} />{t('mockInterview.setup.summaryRole')}</dt><dd>{roleDisplay}</dd></div>
              <div><dt><ReviewIcon name="briefcase" size={18} />{t('mockInterview.setup.summaryExperience')}</dt><dd>{experienceDisplay}</dd></div>
              <div><dt><ReviewIcon name="code" size={18} />{t('mockInterview.setup.summaryType')}</dt><dd>{typeDisplay}</dd></div>
              <div><dt><ReviewIcon name="chart" size={18} />{t('mockInterview.setup.summaryDifficulty')}</dt><dd>{difficultyDisplay}</dd></div>
              <div><dt><ReviewIcon name="globe" size={18} />{t('mockInterview.setup.summaryLanguage')}</dt><dd>{languageDisplay}</dd></div>
              <div><dt><ReviewIcon name="message" size={18} />{t('mockInterview.setup.summaryAnswerMode')}</dt><dd>{answerModeDisplay}</dd></div>
              <div><dt><ReviewIcon name="clock" size={18} />{t('mockInterview.review.summaryDuration')}</dt><dd>{duration ? t('mockInterview.review.minutesWithCount', { minutes: duration, questionsLabel: t('mockInterview.questionsCountLabel', { count: questionCount }) }) : t('mockInterview.notSelected')}</dd></div>
              <div><dt><ReviewIcon name="monitor" size={18} />{t('mockInterview.review.summaryInterviewer')}</dt><dd>{interviewer}</dd></div>
            </dl>
            <p className="mock-review__note"><ReviewIcon name="info" size={18} />{t('mockInterview.review.note')}</p>
          </section>
          {isGenerating && (
            <p className="mock-review__status" role="status">
              {t('mockInterview.generatingBanner', {
                count: questionCount || '',
                language: setup.interviewLanguage === 'fr' ? t('common.frenchLanguage') : t('common.englishLanguage'),
              })}
            </p>
          )}
          {generationError && (
            <div className="mock-review__error" role="alert">
              <p>{generationError}</p>
              <button
                type="button"
                className="mock-review__retry"
                onClick={startInterview}
                disabled={isGenerating}
              >
                {t('common.retry')}
              </button>
            </div>
          )}
          <div className="mock-review__actions">
            <Link className="mock-review__back-action" to="/student/mock-interview/setup">
              <ReviewIcon name="arrowLeft" size={18} />{t('mockInterview.review.backToSetup')}
            </Link>
            <button
              type="button"
              className="mock-review__start"
              onClick={startInterview}
              disabled={!isPageOneComplete || !isReviewComplete || isGenerating}
            >
              {isGenerating ? t('mockInterview.generatingQuestions') : t('mockInterview.startInterview')} <ReviewIcon name="arrowRight" size={18} />
            </button>
          </div>
        </aside>
      </div>
    </div>
  )
}
