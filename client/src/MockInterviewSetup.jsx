import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useStudentLanguage } from './i18n/StudentLanguageContext.jsx'
import {
  readMockInterviewLanguage,
  saveMockInterviewLanguage,
} from './mock-interview-language.js'
import {
  readMockInterviewSetup,
  saveMockInterviewSetup,
} from './mock-interview-state.js'
import './MockInterviewSetup.css'

function SetupIcon({ name, size = 20 }) {
  const paths = {
    arrowLeft: <><path d="m15 18-6-6 6-6" /><path d="M9 12h10" /></>,
    briefcase: <><rect x="3" y="7" width="18" height="13" rx="2" /><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 12h18M10 12v2h4v-2" /></>,
    chart: <><path d="M4 20V10h4v10M10 20V4h4v16M16 20v-7h4v7" /></>,
    layers: <><path d="m12 3 9 5-9 5-9-5 9-5Z" /><path d="m3 12 9 5 9-5M3 16l9 5 9-5" /></>,
    target: <><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="5" /><circle cx="12" cy="12" r="1" /></>,
    globe: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18" /></>,
    mic: <><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3M9 21h6" /></>,
    code: <><path d="m8 9-4 3 4 3M16 9l4 3-4 3M14 6l-4 12" /></>,
    user: <><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></>,
    grid: <><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></>,
    message: <><path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5 8 8 0 0 1-3.5-.8L4 20l1.5-4A7.5 7.5 0 1 1 20 11.5Z" /></>,
    bulb: <><path d="M9 18h6M10 22h4M8.5 14.5a6 6 0 1 1 7 0c-1.1.8-1.5 1.7-1.5 3.5h-4c0-1.8-.4-2.7-1.5-3.5Z" /></>,
    spark: <><path d="m12 2 1.7 5.3L19 9l-5.3 1.7L12 16l-1.7-5.3L5 9l5.3-1.7L12 2Z" /><path d="m5 14 .8 2.2L8 17l-2.2.8L5 20l-.8-2.2L2 17l2.2-.8L5 14Z" /></>,
    trend: <><path d="m3 17 6-6 4 4 8-9" /><path d="M15 6h6v6" /></>,
    check: <><path d="m5 12 4 4L19 6" /></>,
    info: <><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></>,
    chevron: <><path d="m7 10 5 5 5-5" /></>,
    arrowRight: <><path d="M5 12h14M14 7l5 5-5 5" /></>,
  }

  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[name]}
    </svg>
  )
}

function ChoiceButton({ selected, children, onClick, className = '' }) {
  return (
    <button type="button" className={`mock-setup__choice${selected ? ' is-selected' : ''} ${className}`.trim()} onClick={onClick}>
      <span>{children}</span>
      {selected && <span className="mock-setup__choice-check"><SetupIcon name="check" size={14} /></span>}
    </button>
  )
}

function SetupIllustration() {
  return (
    <div className="mock-setup__illustration" aria-hidden="true">
      <svg viewBox="0 0 110 90">
        <path d="M19 21h63a6 6 0 0 1 6 6v45a6 6 0 0 1-6 6H19a6 6 0 0 1-6-6V27a6 6 0 0 1 6-6Z" fill="#f4eeff" stroke="#a886e8" strokeWidth="3" />
        <path d="M30 12h41v18H30z" fill="#fff" stroke="#7d55d2" strokeWidth="3" />
        <path d="M35 39h32M35 51h32M35 63h20" stroke="#d3c4f3" strokeWidth="4" strokeLinecap="round" />
        <path d="m57 39 5 5 10-13M57 52l5 5 10-13M57 65l5 5 10-13" fill="none" stroke="#7046ca" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M79 62c11-8 24-1 20 11-3 9-16 10-22 2" fill="#f4cd65" />
      </svg>
    </div>
  )
}

const jobRoleOptions = [
  { label: 'Frontend Developer', icon: 'code' },
  { label: 'Backend Developer', icon: 'briefcase' },
  { label: 'Full Stack Developer', icon: 'layers' },
  { label: 'Mobile App Developer', icon: 'briefcase' },
  { label: 'Python Developer', icon: 'code' },
  { label: 'Java Developer', icon: 'code' },
  { label: 'Data Analyst', icon: 'chart' },
  { label: 'UI/UX Designer', icon: 'spark' },
  { label: 'DevOps Engineer', icon: 'grid' },
  { label: 'Software Tester / QA', icon: 'target' },
  { label: 'Product Manager', icon: 'user' },
  { label: 'Other (Specify)', icon: 'spark' },
]

function JobRoleDropdown({ value, onChange }) {
  const [isOpen, setIsOpen] = useState(false)
  const [isClosing, setIsClosing] = useState(false)
  const [search, setSearch] = useState('')
  const dropdownRef = useRef(null)
  const searchRef = useRef(null)
  const closeTimeoutRef = useRef(null)
  const filteredOptions = jobRoleOptions.filter((option) => (
    option.label.toLowerCase().includes(search.trim().toLowerCase())
  ))

  function closeMenu() {
    if (closeTimeoutRef.current) clearTimeout(closeTimeoutRef.current)
    setIsClosing(true)
    closeTimeoutRef.current = setTimeout(() => {
      setIsOpen(false)
      setIsClosing(false)
    }, 180)
  }

  useEffect(() => {
    if (!isOpen) return undefined
    searchRef.current?.focus()

    function handleOutsideClick(event) {
      if (!dropdownRef.current?.contains(event.target)) closeMenu()
    }

    function handleEscape(event) {
      if (event.key === 'Escape') closeMenu()
    }

    document.addEventListener('pointerdown', handleOutsideClick)
    document.addEventListener('keydown', handleEscape)
    return () => {
      document.removeEventListener('pointerdown', handleOutsideClick)
      document.removeEventListener('keydown', handleEscape)
    }
  }, [isOpen])

  useEffect(() => () => {
    if (closeTimeoutRef.current) clearTimeout(closeTimeoutRef.current)
  }, [])

  function selectRole(role) {
    onChange(role)
    setSearch('')
    closeMenu()
  }

  return (
    <div className={`mock-setup__role-dropdown${isOpen ? ' is-open' : ''}`} ref={dropdownRef}>
      <button
        type="button"
        className="mock-setup__role-trigger"
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        onClick={() => {
          if (isOpen) {
            closeMenu()
          } else {
            setIsClosing(false)
            setIsOpen(true)
          }
        }}
      >
        <span><SetupIcon name="briefcase" size={19} /></span>
        <strong>{value}</strong>
        <SetupIcon name="chevron" size={18} />
      </button>
      {isOpen && (
        <div className={`mock-setup__role-menu${isClosing ? ' is-closing' : ''}`}>
          <div className="mock-setup__role-search">
            <input
              ref={searchRef}
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search job role..."
              aria-label="Search job role"
            />
          </div>
          <div className="mock-setup__role-options" role="listbox" aria-label="Job roles">
            {filteredOptions.map((option) => (
              <button
                type="button"
                role="option"
                aria-selected={value === option.label}
                className={`mock-setup__role-option${value === option.label ? ' is-selected' : ''}`}
                key={option.label}
                onClick={() => selectRole(option.label)}
              >
                <span className="mock-setup__role-option-icon"><SetupIcon name={option.icon} size={18} /></span>
                <span>{option.label}</span>
                {value === option.label && (
                  <span className="mock-setup__role-option-check"><SetupIcon name="check" size={15} /></span>
                )}
              </button>
            ))}
            {filteredOptions.length === 0 && (
              <p className="mock-setup__role-empty">No job roles found.</p>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

export default function MockInterviewSetup() {
  const { language: dashboardLanguage } = useStudentLanguage()
  const navigate = useNavigate()
  const [setup, setSetup] = useState(() => {
    const savedSetup = readMockInterviewSetup()
    return {
      ...savedSetup,
      interviewLanguage: readMockInterviewLanguage(dashboardLanguage),
    }
  })

  const {
    jobRole,
    customJobRole,
    experience,
    interviewType,
    difficulty,
    interviewLanguage,
    answerMode,
  } = setup

  function updateSetup(field, value) {
    setSetup((current) => ({ ...current, [field]: value }))
  }

  useEffect(() => {
    saveMockInterviewLanguage(interviewLanguage)
  }, [interviewLanguage])

  function handleInterviewLanguageChange(event) {
    updateSetup('interviewLanguage', event.target.value)
  }

  function continueToReview() {
    saveMockInterviewSetup(setup)
    navigate('/student/mock-interview/review')
  }

  const summary = {
    role: jobRole === 'Other (Specify)'
      ? customJobRole.trim() || 'Other (Specify)'
      : jobRole,
    experience: {
      fresher: 'Fresher',
      entry: '0 – 1 Year (Entry Level)',
      mid: '1 – 3 Years (Intermediate)',
    }[experience],
    interviewType: {
      technical: 'Technical',
      behavioral: 'Behavioral',
      mixed: 'Mixed',
    }[interviewType],
    difficulty: {
      beginner: 'Beginner',
      intermediate: 'Intermediate',
      advanced: 'Advanced',
    }[difficulty],
    language: interviewLanguage === 'fr' ? 'French' : 'English',
    answerMode: answerMode === 'text' ? 'Text' : 'Voice',
  }

  return (
    <div className="mock-setup">
      <Link className="mock-setup__back" to="/student/mock-interview">
        <SetupIcon name="arrowLeft" size={18} />
        <span>Back to Mock Interview</span>
      </Link>

      <div className="mock-setup__heading-row">
        <div>
          <h1>Set Up Your Interview</h1>
        </div>
        <div className="mock-setup__steps" aria-label="Interview setup progress">
          <div className="mock-setup__step is-active">
            <span>1</span>
            <strong>Setup</strong>
          </div>
          <div className="mock-setup__step">
            <span>2</span>
            <strong>Review</strong>
          </div>
          <div className="mock-setup__step">
            <span>3</span>
            <strong>Interview</strong>
          </div>
        </div>
      </div>

      <div className="mock-setup__layout">
        <section className="mock-setup__form-card" aria-label="Interview preferences">
          <div className="mock-setup__field">
            <div className="mock-setup__field-title">
              <span><SetupIcon name="briefcase" size={23} /></span>
              <div><h2>Job Role / Position</h2><p>What role do you want to practice for?</p></div>
            </div>
            <JobRoleDropdown
              value={jobRole}
              onChange={(value) => updateSetup('jobRole', value)}
            />
            {jobRole === 'Other (Specify)' && (
              <input
                className="mock-setup__custom-role"
                type="text"
                value={customJobRole}
                onChange={(event) => updateSetup('customJobRole', event.target.value)}
                placeholder="Enter your job role/position"
                aria-label="Custom job role"
                required
              />
            )}
          </div>

          <div className="mock-setup__field">
            <div className="mock-setup__field-title">
              <span><SetupIcon name="chart" size={23} /></span>
              <div><h2>Experience Level</h2><p>Your level of experience in this role</p></div>
            </div>
            <div className="mock-setup__choices mock-setup__choices--experience">
              <ChoiceButton selected={experience === 'fresher'} onClick={() => updateSetup('experience', 'fresher')}>
                <strong>Fresher</strong><small>0 – 1 year</small>
              </ChoiceButton>
              <ChoiceButton selected={experience === 'entry'} onClick={() => updateSetup('experience', 'entry')}>
                <strong>0 – 1 Year</strong><small>(Entry Level)</small>
              </ChoiceButton>
              <ChoiceButton selected={experience === 'mid'} onClick={() => updateSetup('experience', 'mid')}>
                <strong>1 – 3 Years</strong><small>Intermediate</small>
              </ChoiceButton>
            </div>
          </div>

          <div className="mock-setup__field">
            <div className="mock-setup__field-title">
              <span><SetupIcon name="layers" size={23} /></span>
              <div><h2>Interview Type <SetupIcon name="info" size={15} /></h2><p>The kind of interview you want to practice</p></div>
            </div>
            <div className="mock-setup__choices mock-setup__choices--type">
              <ChoiceButton selected={interviewType === 'technical'} onClick={() => updateSetup('interviewType', 'technical')}>
                <SetupIcon name="code" size={22} />
                <span><strong>Technical</strong><small>Skills & problem solving</small></span>
              </ChoiceButton>
              <ChoiceButton selected={interviewType === 'behavioral'} onClick={() => updateSetup('interviewType', 'behavioral')}>
                <SetupIcon name="user" size={22} />
                <span><strong>Behavioral</strong><small>Past experience & soft skills</small></span>
              </ChoiceButton>
              <ChoiceButton selected={interviewType === 'mixed'} onClick={() => updateSetup('interviewType', 'mixed')}>
                <SetupIcon name="grid" size={22} />
                <span><strong>Mixed</strong><small>Technical + Behavioral</small></span>
              </ChoiceButton>
            </div>
          </div>

          <div className="mock-setup__field">
            <div className="mock-setup__field-title">
              <span><SetupIcon name="target" size={23} /></span>
              <div><h2>Difficulty Level <SetupIcon name="info" size={15} /></h2></div>
            </div>
            <div className="mock-setup__choices mock-setup__choices--difficulty">
              {['Beginner', 'Intermediate', 'Advanced'].map((level) => (
                <ChoiceButton key={level} selected={difficulty === level.toLowerCase()} onClick={() => updateSetup('difficulty', level.toLowerCase())}>
                  <strong>{level}</strong>
                </ChoiceButton>
              ))}
            </div>
          </div>

          <div className="mock-setup__field mock-setup__field--split">
            <div>
              <div className="mock-setup__field-title">
                <span><SetupIcon name="globe" size={23} /></span>
                <div><h2>Interview Language <SetupIcon name="info" size={15} /></h2></div>
              </div>
              <label className="mock-setup__select mock-setup__select--compact">
                <select
                  aria-label="Interview language"
                  value={interviewLanguage}
                  onChange={handleInterviewLanguageChange}
                >
                  <option value="en">English</option>
                  <option value="fr">French</option>
                </select>
                <SetupIcon name="chevron" size={18} />
              </label>
            </div>
            <div>
              <div className="mock-setup__field-title">
                <span><SetupIcon name="mic" size={23} /></span>
                <div><h2>Answer Mode <SetupIcon name="info" size={15} /></h2></div>
              </div>
              <div className="mock-setup__choices mock-setup__choices--mode">
                <ChoiceButton selected={answerMode === 'voice'} onClick={() => updateSetup('answerMode', 'voice')}>
                  <SetupIcon name="mic" size={20} /><strong>Voice</strong>
                </ChoiceButton>
                <ChoiceButton selected={answerMode === 'text'} onClick={() => updateSetup('answerMode', 'text')}>
                  <SetupIcon name="message" size={20} /><strong>Text</strong>
                </ChoiceButton>
              </div>
            </div>
          </div>
        </section>

        <aside className="mock-setup__sidebar">
          <section className="mock-setup__summary">
            <div className="mock-setup__summary-heading">
              <h2>Your Interview Setup</h2>
              <SetupIllustration />
            </div>
            <dl>
              <div>
                <dt><SetupIcon name="user" size={18} />Role</dt>
                <dd>{summary.role}</dd>
              </div>
              <div><dt><SetupIcon name="briefcase" size={18} />Experience</dt><dd>{summary.experience}</dd></div>
              <div><dt><SetupIcon name="code" size={18} />Type</dt><dd>{summary.interviewType}</dd></div>
              <div><dt><SetupIcon name="chart" size={18} />Difficulty</dt><dd>{summary.difficulty}</dd></div>
              <div>
                <dt><SetupIcon name="globe" size={18} />Language</dt>
                <dd>{summary.language}</dd>
              </div>
              <div><dt><SetupIcon name="message" size={18} />Answer Mode</dt><dd>{summary.answerMode}</dd></div>
            </dl>
            <button type="button" className="mock-setup__continue" onClick={continueToReview}>
              <span>Continue to Review</span>
              <SetupIcon name="arrowRight" size={20} />
            </button>
          </section>

          <section className="mock-setup__expect">
            <h2><SetupIcon name="bulb" size={25} />What to Expect</h2>
            <p><SetupIcon name="spark" size={20} />AI will ask role-based questions.</p>
            <p><SetupIcon name="mic" size={20} />You can answer using voice or text.</p>
            <p><SetupIcon name="trend" size={20} />Get instant feedback and a performance report.</p>
          </section>
        </aside>
      </div>
    </div>
  )
}
