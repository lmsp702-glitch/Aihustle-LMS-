import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  readMockInterviewReviewSetup,
  readMockInterviewSetup,
  saveMockInterviewReviewSetup,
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
  { value: '10', label: '10 Minutes', questions: '5–7 questions' },
  { value: '15', label: '15 Minutes', questions: '8–12 questions' },
  { value: '20', label: '20 Minutes', questions: '12–15 questions' },
  { value: '30', label: '30 Minutes', questions: '18–25 questions' },
]

const experienceLabels = {
  fresher: 'Fresher',
  entry: '0 – 1 Year (Entry Level)',
  mid: '1 – 3 Years (Intermediate)',
}

const typeLabels = {
  technical: 'Technical',
  behavioral: 'Behavioral',
  mixed: 'Mixed (Technical + Behavioral)',
}

const difficultyLabels = {
  beginner: 'Beginner',
  intermediate: 'Intermediate',
  advanced: 'Advanced',
}

export default function MockInterviewReview() {
  const [setup] = useState(() => readMockInterviewSetup())
  const [reviewSetup, setReviewSetup] = useState(() => readMockInterviewReviewSetup())
  const {
    duration,
    interviewerExperience,
    interviewerGender,
  } = reviewSetup

  useEffect(() => {
    saveMockInterviewReviewSetup(reviewSetup)
  }, [reviewSetup])

  function updateReviewSetup(field, value) {
    setReviewSetup((current) => ({ ...current, [field]: value }))
  }

  const role = setup.jobRole === 'Other (Specify)'
    ? setup.customJobRole.trim() || 'Other (Specify)'
    : setup.jobRole
  const interviewer = interviewerExperience === 'character'
    ? interviewerGender
      ? `AI Character - ${interviewerGender === 'female' ? 'Female' : 'Male'}`
      : 'AI Character'
    : interviewerExperience === 'voice'
      ? interviewerGender
        ? `Voice Only - ${interviewerGender === 'female' ? 'Female' : 'Male'}`
        : 'Voice Only'
      : 'Not selected'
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
        <span>AI Mock Interview</span>
      </Link>

      <div className="mock-review__heading-row">
        <div>
          <h1>Customize Your Interview</h1>
          <p>Set up your interview experience and start when you're ready.</p>
        </div>
        <div className="mock-review__steps" aria-label="Interview setup progress">
          <div className="mock-review__step is-complete"><span><ReviewIcon name="check" size={15} /></span><strong>Setup</strong></div>
          <div className="mock-review__step is-active"><span>2</span><strong>Review</strong></div>
          <div className="mock-review__step"><span>3</span><strong>Interview</strong></div>
        </div>
      </div>

      <div className="mock-review__layout">
        <section className="mock-review__form" aria-label="Interview customization">
          <div className="mock-review__field">
            <div className="mock-review__field-title">
              <span><ReviewIcon name="clock" size={23} /></span>
              <div><h2>Interview Duration</h2><p>Choose how long you want the interview to be.</p></div>
            </div>
            <div className="mock-review__duration">
              {durationOptions.map((option) => (
                <ChoiceButton
                  key={option.value}
                  selected={duration === option.value}
                  onClick={() => updateReviewSetup('duration', option.value)}
                >
                  <strong>{option.label}</strong>
                  <small>{option.questions}</small>
                </ChoiceButton>
              ))}
            </div>
          </div>

          <div className="mock-review__field">
            <div className="mock-review__field-title">
              <span><ReviewIcon name="monitor" size={23} /></span>
              <div><h2>Interviewer Experience</h2><p>How would you like your AI interviewer to appear?</p></div>
            </div>
            <div className="mock-review__experience">
              <ChoiceButton
                selected={interviewerExperience === 'character'}
                onClick={() => updateReviewSetup('interviewerExperience', 'character')}
                className="mock-review__experience-choice"
              >
                <span className="mock-review__experience-icon"><ReviewIcon name="user" size={22} /></span>
                <span><strong>AI Character</strong><small>A virtual interviewer appears on screen and speaks to you.</small></span>
                <Avatar gender="female" />
              </ChoiceButton>
              <ChoiceButton
                selected={interviewerExperience === 'voice'}
                onClick={() => updateReviewSetup('interviewerExperience', 'voice')}
                className="mock-review__experience-choice"
              >
                <span className="mock-review__experience-icon"><ReviewIcon name="mic" size={22} /></span>
                <span><strong>Voice Only</strong><small>Hear the interviewer without a visible character.</small></span>
                <span className="mock-review__wave" aria-hidden="true"><i /><i /><i /><i /><i /></span>
              </ChoiceButton>
            </div>
          </div>

          <div className="mock-review__field">
            <div className="mock-review__field-title">
              <span><ReviewIcon name="user" size={23} /></span>
              <div><h2>Choose Interviewer Character</h2><p>Select the AI interviewer you'd like to interact with.</p></div>
            </div>
            <div className="mock-review__characters">
              <ChoiceButton selected={interviewerGender === 'male'} onClick={() => updateReviewSetup('interviewerGender', 'male')}>
                <Avatar gender="male" />
                <span><i className="mock-review__radio" />Male Interviewer</span>
              </ChoiceButton>
              <ChoiceButton selected={interviewerGender === 'female'} onClick={() => updateReviewSetup('interviewerGender', 'female')}>
                <Avatar gender="female" />
                <span><i className="mock-review__radio" />Female Interviewer</span>
              </ChoiceButton>
            </div>
          </div>
        </section>

        <aside className="mock-review__sidebar">
          <section className="mock-review__summary">
            <div className="mock-review__summary-heading">
              <h2>Your Interview Setup</h2>
              <span aria-hidden="true">✓</span>
            </div>
            <dl>
              <div><dt><ReviewIcon name="user" size={18} />Role</dt><dd>{role}</dd></div>
              <div><dt><ReviewIcon name="briefcase" size={18} />Experience</dt><dd>{experienceLabels[setup.experience]}</dd></div>
              <div><dt><ReviewIcon name="code" size={18} />Type</dt><dd>{typeLabels[setup.interviewType]}</dd></div>
              <div><dt><ReviewIcon name="chart" size={18} />Difficulty</dt><dd>{difficultyLabels[setup.difficulty]}</dd></div>
              <div><dt><ReviewIcon name="globe" size={18} />Language</dt><dd>{setup.interviewLanguage === 'fr' ? 'French' : 'English'}</dd></div>
              <div><dt><ReviewIcon name="message" size={18} />Answer Mode</dt><dd>{setup.answerMode === 'text' ? 'Text' : 'Voice'}</dd></div>
              <div><dt><ReviewIcon name="clock" size={18} />Interview Duration</dt><dd>{duration ? `${duration} Minutes` : 'Not selected'}</dd></div>
              <div><dt><ReviewIcon name="monitor" size={18} />Interviewer</dt><dd>{interviewer}</dd></div>
            </dl>
            <p className="mock-review__note"><ReviewIcon name="info" size={18} />You can go back and change your interview setup before starting.</p>
          </section>
          <div className="mock-review__actions">
            <Link className="mock-review__back-action" to="/student/mock-interview/setup">
              <ReviewIcon name="arrowLeft" size={18} />Back to Setup
            </Link>
            <button type="button" className="mock-review__start" disabled={!isPageOneComplete || !isReviewComplete}>
              Start Interview <ReviewIcon name="arrowRight" size={18} />
            </button>
          </div>
        </aside>
      </div>
    </div>
  )
}
