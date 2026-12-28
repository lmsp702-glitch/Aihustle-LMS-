import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import en from './en.js'
import fr from './fr.js'
import {
  DEFAULT_STUDENT_LANGUAGE,
  STUDENT_LANGUAGE_STORAGE_KEY,
  collectDictionaryLeafKeys,
  formatStudentDate,
  formatStudentNumber,
  getStudentLocale,
  normalizeStudentLanguage,
  readSavedStudentLanguage,
  resolveDictionaryValue,
  saveStudentLanguage,
  translateStudentText,
} from './translator.js'
import {
  translateCatalogText,
  translateCategoryLabel,
  translateDifficultyLabel,
  translateRecommendationWhy,
} from './course-content.js'
import { isReturningStudentVisit, recordStudentDashboardVisit } from '../student-welcome.js'
import { getMockInterviewQuestionCount } from '../mock-interview-state.js'

function createMemoryStorage() {
  const store = new Map()
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => {
      store.set(key, String(value))
    },
  }
}

test('defaults to English when no preference is saved or storage value is invalid', () => {
  const storage = createMemoryStorage()
  assert.equal(DEFAULT_STUDENT_LANGUAGE, 'en')
  assert.equal(readSavedStudentLanguage(storage), 'en')

  storage.setItem(STUDENT_LANGUAGE_STORAGE_KEY, 'de')
  assert.equal(readSavedStudentLanguage(storage), 'en')
  assert.equal(normalizeStudentLanguage('es'), 'en')
  assert.equal(normalizeStudentLanguage('fr'), 'fr')
})

test('persists and restores French and English language selections in storage', () => {
  const storage = createMemoryStorage()

  assert.equal(saveStudentLanguage('fr', storage), true)
  assert.equal(storage.getItem(STUDENT_LANGUAGE_STORAGE_KEY), 'fr')
  assert.equal(readSavedStudentLanguage(storage), 'fr')

  assert.equal(saveStudentLanguage('en', storage), true)
  assert.equal(storage.getItem(STUDENT_LANGUAGE_STORAGE_KEY), 'en')
  assert.equal(readSavedStudentLanguage(storage), 'en')
})

test('Mock Interview durations map to the supported question counts', () => {
  assert.equal(getMockInterviewQuestionCount('2'), 2)
  assert.equal(getMockInterviewQuestionCount(2), 2)
  assert.equal(getMockInterviewQuestionCount('10'), 6)
  assert.equal(getMockInterviewQuestionCount('15'), 10)
  assert.equal(getMockInterviewQuestionCount('20'), 13)
  assert.equal(getMockInterviewQuestionCount('30'), null)
})

test('English and French dictionaries share identical leaf keys with non-empty values', () => {
  const enKeys = collectDictionaryLeafKeys(en).sort()
  const frKeys = collectDictionaryLeafKeys(fr).sort()

  assert.deepEqual(enKeys, frKeys)
  assert.ok(enKeys.length > 200, 'Expected comprehensive dictionary coverage')

  for (const key of enKeys) {
    const enValue = translateStudentText('en', key)
    const frValue = translateStudentText('fr', key)
    if (Array.isArray(enValue)) {
      assert.ok(Array.isArray(frValue), `Expected array value in French for ${key}`)
      assert.equal(frValue.length, enValue.length, `Expected matching array length for ${key}`)
    } else {
      assert.equal(typeof enValue, 'string', `Expected string in English for ${key}`)
      assert.equal(typeof frValue, 'string', `Expected string in French for ${key}`)
      assert.ok(enValue.trim().length > 0, `Empty English translation for ${key}`)
      assert.ok(frValue.trim().length > 0, `Empty French translation for ${key}`)
    }
  }
})

test('interpolates parameters and falls back safely for unknown keys', () => {
  assert.equal(
    translateStudentText('fr', 'quiz.questionOf', { current: 2, total: 10 }),
    'Question 2 sur 10',
  )
  assert.equal(
    translateStudentText('en', 'quiz.questionOf', { current: 2, total: 10 }),
    'Question 2 of 10',
  )
  assert.equal(
    translateStudentText('fr', 'missing.translation.key', undefined, 'Custom fallback'),
    'Custom fallback',
  )
  assert.equal(
    translateStudentText('fr', 'missing.translation.key'),
    'missing.translation.key',
  )
})

test('formats dates and numbers using locale conventions for English and French', () => {
  assert.equal(getStudentLocale('en'), 'en-US')
  assert.equal(getStudentLocale('fr'), 'fr-FR')

  const sampleDate = new Date('2026-04-15T12:00:00Z')
  const enDate = formatStudentDate('en', sampleDate, { month: 'long', day: 'numeric', year: 'numeric' })
  const frDate = formatStudentDate('fr', sampleDate, { month: 'long', day: 'numeric', year: 'numeric' })

  assert.match(enDate, /April/i)
  assert.match(frDate, /avril/i)
  assert.equal(formatStudentNumber('en', 1250), '1,250')
  assert.notEqual(formatStudentNumber('fr', 1250), '1,250')
})

test('tracks returning student visit state for dynamic welcome greeting translation', () => {
  const storage = createMemoryStorage()
  assert.equal(isReturningStudentVisit('student-42', storage), false)
  assert.equal(recordStudentDashboardVisit('student-42', storage), true)
  assert.equal(isReturningStudentVisit('student-42', storage), true)
})

test('every static t(key) call in translated student components exists in en and fr dictionaries', () => {
  const componentPaths = [
    new URL('../App.jsx', import.meta.url),
    new URL('../StudentDashboard.jsx', import.meta.url),
    new URL('../StudentLanguageSelector.jsx', import.meta.url),
    new URL('../ThemeToggle.jsx', import.meta.url),
    new URL('../StudentNotificationBell.jsx', import.meta.url),
    new URL('../StudentNotificationsPage.jsx', import.meta.url),
    new URL('../NotificationFeed.jsx', import.meta.url),
    new URL('../StudentQuizPanel.jsx', import.meta.url),
    new URL('../StudentProfile.jsx', import.meta.url),
    new URL('../SettingsPage.jsx', import.meta.url),
    new URL('../SupportCenter.jsx', import.meta.url),
    new URL('../MockInterviewDashboard.jsx', import.meta.url),
    new URL('../MockInterviewSetup.jsx', import.meta.url),
    new URL('../MockInterviewReview.jsx', import.meta.url),
    new URL('../MockInterviewSession.jsx', import.meta.url),
    new URL('../MockInterviewResults.jsx', import.meta.url),
  ]
  const keyPattern = /\bt\(\s*['"]([a-zA-Z0-9_.-]+)['"]/g
  const missing = []

  for (const fileUrl of componentPaths) {
    const source = fs.readFileSync(fileUrl, 'utf8')
    for (const match of source.matchAll(keyPattern)) {
      const key = match[1]
      if (resolveDictionaryValue(en, key) === undefined) missing.push(`${fileUrl.pathname} (en): ${key}`)
      if (resolveDictionaryValue(fr, key) === undefined) missing.push(`${fileUrl.pathname} (fr): ${key}`)
    }
  }

  assert.deepEqual(missing, [])
})

test('translates catalog titles, descriptions, outcomes, skills, benefits, and prerequisites in French while preserving English', () => {
  const tEn = (key, params, fallback) => translateStudentText('en', key, params, fallback)
  const tFr = (key, params, fallback) => translateStudentText('fr', key, params, fallback)

  const sampleCatalogCourses = [
    {
      title: 'Python',
      description: 'Learn Python programming from the basics and develop practical coding skills through hands-on learning.',
      learningObjectives: ['Understand Python fundamentals', 'Create and use functions'],
      skills: ['Python Programming', 'Debugging Basics'],
      practicalBenefits: ['Build simple Python applications', 'Automate basic repetitive tasks'],
      prerequisites: ['Basic computer knowledge'],
      category: 'Python',
      difficulty: 'Beginner',
    },
    {
      title: 'Digital Marketing – From Basics to Practical Skills',
      description: 'Learn digital marketing fundamentals, social media marketing, SEO, content creation, email marketing and online advertising through practical lessons.',
      learningObjectives: ['Understand search engine optimization (SEO)', 'Plan digital marketing campaigns'],
      skills: ['Digital Marketing Fundamentals', 'Marketing Analytics'],
      practicalBenefits: ['Improve website visibility through SEO'],
      prerequisites: ['Basic internet browsing skills'],
      category: 'Digital Marketing',
      difficulty: 'beginner',
    },
    {
      title: 'Prompt Engineering',
      description: 'Learn how to write effective AI prompts, communicate with generative AI tools, and create better outputs for real-world tasks.',
      learningObjectives: ['Understand zero-shot and few-shot prompting'],
      skills: ['Prompt Writing', 'Prompt Optimization'],
      practicalBenefits: ['Write better prompts for AI tools'],
      prerequisites: ['Basic understanding of the internet'],
      category: 'Prompt Engineering',
      difficulty: 'Beginner',
    },
    {
      title: 'Full Stack Development',
      description: 'Learn to build complete, responsive web applications by mastering frontend development, backend programming, databases, and API integration through practical projects.',
      learningObjectives: ['Build backend applications using Python and Django', 'Create and integrate REST APIs'],
      skills: ['Frontend Development', 'Django Development'],
      practicalBenefits: ['Develop and connect frontend and backend systems'],
      prerequisites: ['No prior full stack development experience required'],
      category: 'Full Stack Development',
      difficulty: 'intermediate',
    },
    {
      title: 'UI/UX Design',
      description: 'Learn the fundamentals of UI/UX design, user research, wireframing, prototyping and creating intuitive digital experiences using industry-standard design tools.',
      learningObjectives: ['Create interactive prototypes using Figma', 'Design user interfaces'],
      skills: ['UI Design', 'UX Research', 'Figma', 'Wireframing'],
      practicalBenefits: ['Experience creating interactive prototypes in Figma'],
      prerequisites: ['Interest in website and mobile application design'],
      category: 'UI/UX Design',
      difficulty: 'beginner',
    },
  ]

  for (const course of sampleCatalogCourses) {
    assert.equal(translateCatalogText(course.title, 'en', tEn), course.title)
    assert.equal(translateCatalogText(course.description, 'en', tEn), course.description)

    const frDescription = translateCatalogText(course.description, 'fr', tFr)
    assert.notEqual(frDescription, course.description)
    assert.ok(frDescription.length > 10)

    for (const objective of course.learningObjectives) {
      assert.equal(translateCatalogText(objective, 'en', tEn), objective)
      assert.notEqual(translateCatalogText(objective, 'fr', tFr), objective)
    }

    for (const skill of course.skills) {
      assert.equal(translateCatalogText(skill, 'en', tEn), skill)
      if (!['Figma', 'Wireframing'].includes(skill)) {
        assert.notEqual(translateCatalogText(skill, 'fr', tFr), skill)
      }
    }

    for (const benefit of course.practicalBenefits) {
      assert.equal(translateCatalogText(benefit, 'en', tEn), benefit)
      assert.notEqual(translateCatalogText(benefit, 'fr', tFr), benefit)
    }

    for (const prerequisite of course.prerequisites) {
      assert.equal(translateCatalogText(prerequisite, 'en', tEn), prerequisite)
      assert.notEqual(translateCatalogText(prerequisite, 'fr', tFr), prerequisite)
    }

    assert.ok(translateCategoryLabel(course.category, tFr).length > 0)
    assert.notEqual(translateDifficultyLabel(course.difficulty, tFr), course.difficulty)
  }

  assert.equal(translateCatalogText('Python', 'fr', tFr), 'Python')
  assert.equal(translateCatalogText('Design UI/UX', 'en', tEn), 'Design UI/UX')
  assert.equal(translateCatalogText('UI/UX Design', 'fr', tFr), 'Design UI/UX')
  assert.equal(translateDifficultyLabel('Beginner', tFr), fr.courses.difficulties.beginner)
})

test('translates all backend CourseRecommendationsView recommendation reasons in French', () => {
  const tEn = (key, params, fallback) => translateStudentText('en', key, params, fallback)
  const tFr = (key, params, fallback) => translateStudentText('fr', key, params, fallback)

  const reasons = [
    'Builds on skills from your previous learning: Python Programming, Logical Thinking. Also covers skills not listed in your previous learning: Writing Python Scripts.',
    'Continues your previous learning in Digital Marketing. Course-listed skills include: Search Engine Optimization, Content Creation.',
    'Builds on topics and learning outcomes from your previous learning.',
    'Recommended as an introductory course based on its listed difficulty.',
    'Recommended from the available course catalog. Course-listed skills include: Prompt Writing, AI Communication.',
  ]

  for (const why of reasons) {
    assert.equal(translateRecommendationWhy({ why }, 'en', tEn), why)

    const frWhy = translateRecommendationWhy({ why }, 'fr', tFr)
    assert.notEqual(frWhy, why)
    assert.doesNotMatch(frWhy, /Builds on|Continues your|Recommended|Also covers|Course-listed skills/)
  }

  assert.match(
    translateRecommendationWhy({ why: reasons[0] }, 'fr', tFr),
    /Programmation Python/,
  )
  assert.match(
    translateRecommendationWhy({ why: reasons[1] }, 'fr', tFr),
    /Marketing numérique/,
  )
  assert.match(
    translateRecommendationWhy({ why: reasons[4] }, 'fr', tFr),
    /Rédaction de prompts/,
  )
  assert.equal(
    translateRecommendationWhy({ why: '' }, 'fr', tFr),
    fr.resources.whyUnavailable,
  )
})

test('StudentProfile removes manual skill editing controls and refreshes on learning progress updates', () => {
  const profileSource = fs.readFileSync(new URL('../StudentProfile.jsx', import.meta.url), 'utf8')

  assert.doesNotMatch(profileSource, /handleSaveSkill|handleDeleteSkill|SkillModal|profile\.addSkill|activeModal\s*===\s*'skill'/)
  assert.match(profileSource, /student-overview-skill__label/)
  assert.match(profileSource, /STUDENT_LEARNING_PROGRESS_UPDATED_EVENT/)
  assert.match(profileSource, /handleDownloadResume/)
  assert.match(profileSource, /content-type/)
  assert.match(profileSource, /isDownloadingResume/)
  assert.notEqual(en.profile.skillsEmpty, 'Add skills to show what you are learning.')
  assert.notEqual(fr.profile.skillsEmpty, 'Ajoutez des compétences pour mettre en valeur votre parcours.')
})

test('SettingsPage handles 2FA loading completion, unavailable fallback, and retry button', () => {
  const settingsSource = fs.readFileSync(new URL('../SettingsPage.jsx', import.meta.url), 'utf8')

  assert.match(settingsSource, /isCheckingTwoFactor/)
  assert.match(settingsSource, /twoFactorStatusError/)
  assert.match(settingsSource, /settings\.statusUnavailable/)
  assert.match(settingsSource, /loadAccountSettings/)
  assert.match(settingsSource, /common\.retry/)
})

test('MockInterviewReview wires authenticated Gemini question generation and navigates to session', () => {
  const reviewSource = fs.readFileSync(new URL('../MockInterviewReview.jsx', import.meta.url), 'utf8')
  const sessionSource = fs.readFileSync(new URL('../MockInterviewSession.jsx', import.meta.url), 'utf8')

  assert.match(reviewSource, /mock-interviews\/generate-questions/)
  assert.match(reviewSource, /fetchWithAuth/)
  assert.match(reviewSource, /saveMockInterviewSession/)
  assert.match(reviewSource, /\/student\/mock-interview\/session\?sessionId=/)
  assert.match(reviewSource, /isGenerating/)
  assert.match(reviewSource, /generationError/)
  assert.match(reviewSource, /mockInterview\.notSelected/)
  assert.match(sessionSource, /mock-interviews\/sessions\//)
  assert.match(sessionSource, /answerMode === 'voice'/)
  assert.match(sessionSource, /readMockInterviewDraftAnswers/)
  assert.match(sessionSource, /saveMockInterviewDraftAnswers/)
  assert.match(sessionSource, /querySessionId/)
})

test('MockInterviewSession submits answers for evaluation and MockInterviewResults fetches saved results', () => {
  const sessionSource = fs.readFileSync(new URL('../MockInterviewSession.jsx', import.meta.url), 'utf8')
  const resultsSource = fs.readFileSync(new URL('../MockInterviewResults.jsx', import.meta.url), 'utf8')
  const dashboardSource = fs.readFileSync(new URL('../StudentDashboard.jsx', import.meta.url), 'utf8')

  assert.match(sessionSource, /\/submit/)
  assert.match(sessionSource, /isSubmitting/)
  assert.match(sessionSource, /submitError/)
  assert.match(sessionSource, /alreadyCompleted/)
  assert.match(sessionSource, /\/student\/mock-interview\/results\?sessionId=/)
  assert.match(resultsSource, /\/mock-interviews\/sessions\/.*\/results/)
  assert.match(resultsSource, /overallScore/)
  assert.match(resultsSource, /questionEvaluations/)
  assert.match(resultsSource, /suggestedBetterAnswer/)
  assert.match(dashboardSource, /path="\/student\/mock-interview\/results"/)
  assert.match(dashboardSource, /<MockInterviewResults\s+onLogout=\{onLogout\}\s*\/>/)
})

test('Mock Interview uses global website language across setup, review, session submission, and results', () => {
  const setupSource = fs.readFileSync(new URL('../MockInterviewSetup.jsx', import.meta.url), 'utf8')
  const reviewSource = fs.readFileSync(new URL('../MockInterviewReview.jsx', import.meta.url), 'utf8')
  const sessionSource = fs.readFileSync(new URL('../MockInterviewSession.jsx', import.meta.url), 'utf8')

  assert.doesNotMatch(setupSource, /InterviewLanguageDropdown|interviewLanguage/)
  assert.match(setupSource, /const \{ language, t \} = useOptionalStudentLanguage\(\)/)
  assert.doesNotMatch(reviewSource, /interviewLanguage/)
  assert.match(reviewSource, /const \{ language, t \} = useOptionalStudentLanguage\(\)/)
  assert.match(sessionSource, /const \{ language, t \} = useOptionalStudentLanguage\(\)/)
  assert.match(sessionSource, /JSON\.stringify\(\{ answers: answersPayload, language \}\)/)
})

test('MockInterviewSession implements TTS auto-reading, EN/FR voice commands, explain API, and manual fallback', () => {
  const sessionSource = fs.readFileSync(new URL('../MockInterviewSession.jsx', import.meta.url), 'utf8')
  const reviewSource = fs.readFileSync(new URL('../MockInterviewReview.jsx', import.meta.url), 'utf8')

  assert.match(reviewSource, /interviewerGender/)
  assert.match(reviewSource, /interviewerExperience/)
  assert.match(sessionSource, /SpeechSynthesisUtterance/)
  assert.match(sessionSource, /preferredVoiceGender/)
  assert.match(sessionSource, /voiceschanged/)
  assert.match(sessionSource, /enableAiVoicePlayback/)
  assert.match(sessionSource, /voiceWarning/)
  assert.match(sessionSource, /detectVoiceCommand/)
  assert.match(sessionSource, /handleVoiceCommand/)
  assert.match(sessionSource, /handleRepeatQuestion/)
  assert.match(sessionSource, /handleSkipQuestion/)
  assert.match(sessionSource, /handleDoneWithQuestion/)
  assert.match(sessionSource, /handleExplainQuestion/)
  assert.match(sessionSource, /\/questions\/.*\/explain/)
  assert.match(sessionSource, /mock-session__manual-textarea/)
  assert.match(sessionSource, /cancelAiSpeech/)
})

test('MockInterviewSession preserves browser media, voice input, and LMS answer submission', () => {
  const sessionSource = fs.readFileSync(new URL('../MockInterviewSession.jsx', import.meta.url), 'utf8')

  assert.match(sessionSource, /navigator\.mediaDevices\.getUserMedia/)
  assert.match(sessionSource, /navigator\.mediaDevices\.getDisplayMedia/)
  assert.match(sessionSource, /video: deviceId \? \{ deviceId: \{ exact: deviceId \} \} : true/)
  assert.match(sessionSource, /screenShareStreamRef\.current = stream/)
  assert.match(sessionSource, /track\.onended = \(\) =>/)
  assert.match(sessionSource, /stopMediaStream\(cameraStreamRef\.current\)/)
  assert.match(sessionSource, /stopMediaStream\(screenShareStreamRef\.current\)/)
  assert.match(sessionSource, /pauseMicrophoneForRecognition\(\)/)
  assert.match(sessionSource, /SpeechRecognitionApi/)
  assert.match(sessionSource, /recognition\.lang = .*=== 'fr' \? 'fr-FR' : 'en-US'/)
  assert.match(sessionSource, /recognition\.onresult =/)
  assert.match(sessionSource, /appendRecognizedAnswer\(sessionId, questionId, answerText\)/)
  assert.match(sessionSource, /onClick=\{\(\) => selectQuestion\(currentIndex \+ 1\)\}/)
  assert.match(sessionSource, /mock-session__speech-nav/)
  assert.doesNotMatch(sessionSource, /mock-session__answer-panel|mockInterview\.session\.answerWorkspace/)
  assert.match(sessionSource, /disabled=\{isCameraBusy\}/)
  assert.match(sessionSource, /disabled=\{isScreenShareBusy\}/)
  assert.match(sessionSource, /requestFullscreen/)
  assert.match(sessionSource, /draftStateRef\.current\.answers/)
  assert.match(sessionSource, /currentQuestion\.question/)
  assert.match(sessionSource, /mock-interviews\/sessions\/\$\{encodeURIComponent\(session\.sessionId\)\}\/submit/)
  assert.match(sessionSource, /aria-valuenow=\{currentIndex \+ 1\}/)
  assert.match(sessionSource, /mock-session__camera-pip/)
  assert.match(sessionSource, /mock-session__screen-share-video/)
  assert.match(sessionSource, /localMicrophoneNotice/)
  assert.equal(typeof en.mockInterview.session.interviewerReady, 'string')
  assert.equal(typeof fr.mockInterview.session.interviewerReady, 'string')
})
