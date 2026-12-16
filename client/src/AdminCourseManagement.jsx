import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  beginAuthSessionOperation,
  fetchWithAuth,
  getFreshAccessToken,
  isInvalidSessionResponse,
  refreshAuthSession,
} from './auth-session.js'
import { API_BASE_URL } from './api-base-url.js'
import { parseManualTranscript } from './srt-transcript.js'
import { normalizeQuizDurationMinutes } from './quiz-duration.js'
import { disableVideoTextTracks } from './video-playback.js'
import {
  getCourseVideoLanguages,
  getCourseVideoLanguageVersion,
  updateCourseVideoLanguageVersion,
} from './course-video-language.js'
import {
  createAttentionQuestionTranslations,
  getAttentionCheckValidationError,
  getAttentionQuestionValidationError,
  getAttentionQuestionVersion,
  isAttentionQuestionSelectedForLanguage,
  serializeAttentionQuestionsByLanguage,
  splitAttentionQuestionsByLanguage,
  updateAttentionQuestionPlaybackSelection,
  updateAttentionQuestionVersion,
} from './video-attention-checks.js'
import './AdminCourseManagement.css'

const defaultCourseCategories = [
  'Python',
  'Prompt Engineering',
  'Digital Marketing',
  'Full Stack Development',
  'UI/UX Design',
]
const courseCategoriesStorageKey = 'lms.main-admin.course-categories'

function readCourseCategories() {
  try {
    const savedCategories = localStorage.getItem(courseCategoriesStorageKey)
    if (savedCategories === null) return [...defaultCourseCategories]
    const parsedCategories = JSON.parse(savedCategories)
    if (!Array.isArray(parsedCategories)) return [...defaultCourseCategories]
    return [...new Set(parsedCategories.filter((category) => typeof category === 'string').map((category) => category.trim()).filter(Boolean))]
  } catch {
    return [...defaultCourseCategories]
  }
}
const difficultyLabels = {
  beginner: 'Beginner',
  intermediate: 'Intermediate',
  advanced: 'Advanced',
  'all-levels': 'All levels',
}
const stepLabels = ['Course Details', 'Course Content', 'Settings', 'Review & Publish']
const videoLanguageLabels = { en: 'English', fr: 'French' }
const CLOUDINARY_VIDEO_CHUNK_BYTES = 20 * 1024 * 1024
const CLOUDINARY_VIDEO_CHUNK_TIMEOUT_MS = 30 * 60 * 1000

function formatSrtTimestamp(milliseconds) {
  const totalMilliseconds = Math.floor(milliseconds)
  const hours = Math.floor(totalMilliseconds / 3600000)
  const minutes = Math.floor((totalMilliseconds % 3600000) / 60000)
  const seconds = Math.floor((totalMilliseconds % 60000) / 1000)
  const remainder = totalMilliseconds % 1000
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')},${String(remainder).padStart(3, '0')}`
}

function formatTranscriptCuesAsSrt(cues) {
  return (Array.isArray(cues) ? cues : [])
    .map((cue, index) => (
      `${index + 1}\n${formatSrtTimestamp(cue.startTimeMs)} --> ${formatSrtTimestamp(cue.endTimeMs)}\n${cue.text}`
    ))
    .join('\n\n')
}

function formatManualTranscriptEditorValue(lesson) {
  if (lesson.transcriptSource === 'manual' && lesson.transcriptFormat === 'text') {
    return lesson.transcriptText || ''
  }
  return formatTranscriptCuesAsSrt(lesson.transcriptCues)
}

function normalizeTranscriptStartOffsetSeconds(value) {
  const offset = Number(value)
  if (!Number.isFinite(offset)) return 0
  return Math.round(Math.max(-43200, Math.min(43200, offset)) * 1000) / 1000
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

function localKey() {
  return globalThis.crypto?.randomUUID?.() || `course-item-${Date.now()}-${Math.random().toString(16).slice(2)}`
}

function formatUploadBytes(value) {
  const megabytes = Math.max(0, value || 0) / (1024 * 1024)
  return `${megabytes.toFixed(megabytes >= 100 ? 0 : 1)} MB`
}

function formatUploadDuration(milliseconds) {
  if (!Number.isFinite(milliseconds) || milliseconds < 0) return '—'
  const seconds = Math.round(milliseconds / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  const remainingSeconds = seconds % 60
  return `${minutes}m ${String(remainingSeconds).padStart(2, '0')}s`
}

function newMongoId() {
  const bytes = globalThis.crypto?.getRandomValues
    ? globalThis.crypto.getRandomValues(new Uint8Array(12))
    : Array.from({ length: 12 }, () => Math.floor(Math.random() * 256))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function emptyCourse() {
  return {
    title: '',
    description: '',
    detailedDescription: '',
    category: defaultCourseCategories[0],
    difficulty: 'beginner',
    thumbnailUrl: '',
    thumbnailPublicId: '',
    learningObjectives: [],
    prerequisites: [],
    tags: [],
    skills: [],
    practicalBenefits: [],
    estimatedDurationMinutes: 0,
    generateCertificate: true,
    assignments: [],
    quizzes: [],
    status: 'published',
    modules: [],
  }
}

function newModule(index) {
  return { _id: newMongoId(), _localId: localKey(), title: `Module ${index + 1}`, description: '', lessons: [], quiz: null, contentItems: [] }
}

function emptyAttentionCheck() {
  return {
    enabled: false,
    questionsDuringVideo: 1,
    minIntervalSeconds: 120,
    maxIntervalSeconds: 300,
    questionsByLanguage: { en: [], fr: [] },
    unassignedQuestions: [],
  }
}

function attentionCheckDraft(attentionCheck) {
  const {
    questions: savedQuestions = [],
    questionsByLanguage,
    unassignedQuestions = [],
    ...settings
  } = attentionCheck || {}
  const questions = savedQuestions || []
  const legacySelection = attentionCheck?.enabled === true
    && attentionCheck.questionsDuringVideo === undefined
    && questions.every((question) => question.selectedForPlayback === undefined)
  const languageQuestionCount = ['en', 'fr'].reduce(
    (count, language) => count + (questionsByLanguage?.[language]?.length || 0),
    0,
  )
  const normalizedQuestions = questions.map((question) => ({
    ...question,
    _id: question._id || question.questionId || newMongoId(),
    _localId: question._localId || question._id || localKey(),
    selectedForPlayback: question.selectedForPlayback === true || legacySelection,
  }))
  const splitQuestions = questionsByLanguage ? null : splitAttentionQuestionsByLanguage(normalizedQuestions)
  const independentQuestionLists = questionsByLanguage
    ? Object.fromEntries(['en', 'fr'].map((language) => [
      language,
      (questionsByLanguage[language] || []).map((question) => ({
        ...question,
        options: [...(question.options || [])],
        correctOptionIndices: [...(question.correctOptionIndices || [])],
        translations: { ...(question.translations || {}) },
      })),
    ]))
    : { en: splitQuestions.en, fr: splitQuestions.fr }
  return {
    ...emptyAttentionCheck(),
    ...settings,
    questionsDuringVideo: attentionCheck?.questionsDuringVideo ?? Math.max(1, questions.length || languageQuestionCount),
    questionsByLanguage: independentQuestionLists,
    unassignedQuestions: questionsByLanguage
      ? unassignedQuestions.map((question) => ({ ...question }))
      : splitQuestions.unassigned,
  }
}

function emptyContentItem(type) {
  if (type === 'quiz') {
    return {
      type,
      title: 'New quiz',
      requiredForCertificate: true,
      quiz: {
        title: 'New quiz',
        passingPercentage: 70,
        maxAttempts: 3,
        timeLimitMinutes: 30,
        requiredForCertificate: true,
        questions: [],
        questionsByLanguage: { fr: [] },
      },
    }
  }
  return {
    ...(type === 'video-lesson' ? { _id: newMongoId() } : {}),
    type,
    title: type === 'video-lesson' ? 'New lesson' : type === 'assignment' ? 'New assignment' : 'New learning resource',
    description: '',
    content: '',
    videoUrl: '',
    videoPublicId: '',
    videoFileName: '',
    videoFormat: '',
    videoBytes: 0,
    durationSeconds: 0,
    transcriptUrl: '',
    transcriptPublicId: '',
    transcriptFileName: '',
    transcriptFormat: '',
    transcriptBytes: 0,
    transcriptSource: '',
    transcriptText: '',
    transcriptCues: [],
    transcriptStartOffsetSeconds: 0,
    ...(type === 'video-lesson' ? {
      languageVersions: { en: {}, fr: {} },
    } : {}),
    requiredForCertificate: true,
    resources: [],
    ...(type === 'video-lesson' ? { attentionCheck: emptyAttentionCheck() } : {}),
    dueDate: '',
    points: type === 'assignment' ? 100 : 0,
    ...(type === 'assignment' ? { passingMarks: 70, rubric: [] } : {}),
  }
}

function emptyLesson() {
  return { _id: newMongoId(), title: '', description: '', content: '', videoUrl: '', videoPublicId: '', durationSeconds: 0, transcriptCues: [], transcriptStartOffsetSeconds: 0, resources: [], attentionCheck: emptyAttentionCheck() }
}

function emptyQuestion() {
  return { _localId: localKey(), prompt: '', type: 'multiple-choice', options: ['', ''], correctOptionIndices: [0], marks: 1 }
}

function cloneQuizQuestion(question) {
  return {
    ...question,
    options: [...(question.options || [])],
    correctOptionIndices: [...(question.correctOptionIndices || [])],
  }
}

function emptyAttentionQuestion(language) {
  const id = newMongoId()
  const english = { prompt: '', options: ['', ''], correctOptionIndices: [0], explanation: '' }
  return {
    _id: id,
    _sourceId: id,
    _localId: localKey(),
    ...english,
    type: 'multiple-choice',
    selectedForPlayback: false,
    _draftLanguages: [language],
    translations: { [language]: english },
  }
}

function serializeAttentionCheck(attentionCheck) {
  return {
    enabled: attentionCheck.enabled,
    questionsDuringVideo: Number(attentionCheck.questionsDuringVideo),
    minIntervalSeconds: Number(attentionCheck.minIntervalSeconds),
    maxIntervalSeconds: Number(attentionCheck.maxIntervalSeconds),
    questions: serializeAttentionQuestionsByLanguage(
      attentionCheck.questionsByLanguage || { en: [], fr: [] },
      newMongoId,
      attentionCheck.unassignedQuestions || [],
    ),
  }
}

function buildAttentionLessonContent(lesson, module) {
  return [
    `Module title: ${module.title || ''}`,
    `Module description: ${module.description || ''}`,
    `Lesson title: ${lesson.title || ''}`,
    `Lesson description: ${lesson.description || ''}`,
    `Lesson content: ${lesson.content || ''}`,
  ].filter((section) => !section.endsWith(': ')).join('\n\n').slice(0, 30000)
}

function courseFromServer(course) {
  return {
    ...emptyCourse(),
    ...course,
    generateCertificate: course.generateCertificate !== false,
    learningObjectives: course.learningObjectives || [],
    prerequisites: course.prerequisites || [],
    tags: course.tags || [],
    skills: course.skills || [],
    practicalBenefits: course.practicalBenefits || [],
    assignments: (course.assignments || []).map((assignment) => ({
      ...assignment,
      points: assignment.points ?? assignment.maximumMarks ?? assignment.maximum_marks ?? 100,
      passingMarks: assignment.passingMarks ?? assignment.passing_marks ?? '',
      requiredForCertificate: assignment.requiredForCertificate !== false,
    })),
    quizzes: (course.quizzes || []).map((quiz) => ({
      ...quiz,
      timeLimitMinutes: normalizeQuizDurationMinutes(quiz.timeLimitMinutes),
      requiredForCertificate: quiz.requiredForCertificate !== false,
    })),
    modules: normalizeArray(course.modules).map((module) => {
      const moduleLessons = normalizeLessons(module?.lessons)
      const legacyItems = [
        ...moduleLessons.map((lesson) => ({ ...lesson, type: 'video-lesson' })),
        ...(module.quiz ? [{ type: 'quiz', title: module.quiz.title, requiredForCertificate: module.quiz.requiredForCertificate !== false, quiz: module.quiz }] : []),
      ]
      return {
        ...module,
        _localId: module._id || localKey(),
        lessons: moduleLessons.map((lesson) => ({
          ...lesson,
          _localId: lesson._id || localKey(),
          transcriptStartOffsetSeconds: normalizeTranscriptStartOffsetSeconds(lesson.transcriptStartOffsetSeconds),
          attentionCheck: attentionCheckDraft(lesson.attentionCheck),
          resources: normalizeArray(lesson.resources).map((resource) => ({ ...resource, _localId: resource._id || localKey() })),
        })),
        quiz: module.quiz ? {
          ...module.quiz,
          timeLimitMinutes: normalizeQuizDurationMinutes(module.quiz.timeLimitMinutes),
          questions: (module.quiz.questions || []).map((question) => ({
            ...question,
            _localId: question._id || localKey(),
            correctOptionIndices: question.correctOptionIndices || [],
          })),
        } : null,
        contentItems: (module.contentItems?.length ? module.contentItems : legacyItems).map((item) => ({
          ...item,
          _localId: item._id || localKey(),
          points: item.points ?? item.maximumMarks ?? item.maximum_marks ?? (item.type === 'assignment' ? 100 : 0),
          ...(item.type === 'assignment' ? {
            passingMarks: item.passingMarks ?? item.passing_marks ?? '',
          } : {}),
          ...(item.type === 'assignment' ? { rubric: (item.rubric || []).map((criterion) => ({ ...criterion })) } : {}),
          requiredForCertificate: item.requiredForCertificate !== false && item.quiz?.requiredForCertificate !== false,
          ...(item.type === 'video-lesson' ? {
            attentionCheck: attentionCheckDraft(item.attentionCheck),
            transcriptCues: [...(item.transcriptCues || [])],
            transcriptStartOffsetSeconds: normalizeTranscriptStartOffsetSeconds(item.transcriptStartOffsetSeconds),
            videoStored: Boolean(item.videoUrl && item.videoPublicId),
            transcriptStored: Boolean((item.transcriptUrl && item.transcriptPublicId) || item.transcriptSource === 'manual'),
          } : {}),
          resources: (item.resources || []).map((resource) => ({ ...resource, _localId: resource._id || localKey() })),
          quiz: item.quiz ? {
            ...item.quiz,
            timeLimitMinutes: normalizeQuizDurationMinutes(item.quiz.timeLimitMinutes),
            questions: (item.quiz.questions || []).map((question) => ({
              ...question,
              _localId: question._id || localKey(),
              correctOptionIndices: question.correctOptionIndices || [],
            })),
          } : undefined,
        })),
      }
    }),
  }
}

function serializeCourse(course, status = course.status) {
  return {
    title: course.title,
    description: course.description,
    detailedDescription: course.detailedDescription,
    category: course.category,
    difficulty: course.difficulty,
    thumbnailUrl: course.thumbnailUrl,
    thumbnailPublicId: course.thumbnailPublicId,
    learningObjectives: course.learningObjectives,
    prerequisites: course.prerequisites,
    tags: course.tags,
    skills: course.skills,
    practicalBenefits: course.practicalBenefits,
    estimatedDurationMinutes: Number(course.estimatedDurationMinutes) || 0,
    generateCertificate: course.generateCertificate !== false,
    assignments: (course.assignments || []).map((assignment) => ({
      ...(assignment._id ? { _id: assignment._id } : {}),
      title: assignment.title,
      description: assignment.description || '',
      dueDate: apiDateValue(assignment.dueDate),
      points: assignment.points === undefined ? 100 : Number(assignment.points) || 0,
      ...(assignment.passingMarks === '' || assignment.passingMarks == null
        ? {}
        : { passingMarks: Number(assignment.passingMarks) }),
      rubric: (assignment.rubric || []).map((criterion) => ({
        name: criterion.name,
        description: criterion.description || '',
        maximumMarks: Number(criterion.maximumMarks),
      })),
      requiredForCertificate: assignment.requiredForCertificate !== false,
    })),
    quizzes: (course.quizzes || []).map((quiz) => ({
      ...(quiz._id ? { _id: quiz._id } : {}),
      title: quiz.title,
      description: quiz.description || '',
      passingPercentage: Number(quiz.passingPercentage) || 70,
      maxAttempts: Number(quiz.maxAttempts) || 3,
      timeLimitMinutes: normalizeQuizDurationMinutes(quiz.timeLimitMinutes),
      requiredForCertificate: quiz.requiredForCertificate !== false,
      questions: (quiz.questions || []).map((question) => ({
        ...(question._id ? { _id: question._id } : {}),
        prompt: question.prompt,
        type: question.type || 'multiple-choice',
        options: question.options || [],
        correctOptionIndices: Array.isArray(question.correctOptionIndices) && question.correctOptionIndices.length
          ? question.correctOptionIndices
          : Number.isInteger(question.correctOptionIndex) ? [question.correctOptionIndex] : [],
        marks: Number(question.marks) || 1,
        explanation: question.explanation || '',
      })),
      questionsByLanguage: {
        fr: (quiz.questionsByLanguage?.fr || []).map((question) => ({
          ...(question._id ? { _id: question._id } : {}),
          prompt: question.prompt,
          type: question.type || 'multiple-choice',
          options: question.options || [],
          correctOptionIndices: question.correctOptionIndices || [],
          marks: Number(question.marks) || 1,
          explanation: question.explanation || '',
        })),
      },
    })),
    status,
    modules: course.modules.map((module) => ({
      ...(module._id ? { _id: module._id } : {}),
      title: module.title,
      description: module.description,
      lessons: module.contentItems.filter((item) => item.type === 'video-lesson').map((lesson) => ({
        ...(lesson._id ? { _id: lesson._id } : {}),
        title: lesson.title,
        description: lesson.description || '',
        content: lesson.content,
        videoUrl: lesson.videoUrl,
        videoPublicId: lesson.videoPublicId,
        videoFileName: lesson.videoFileName || '',
        videoFormat: lesson.videoFormat,
        videoBytes: Number(lesson.videoBytes) || 0,
        durationSeconds: Number(lesson.durationSeconds) || 0,
        languageVersions: lesson.languageVersions || {},
        previewEnabled: lesson.previewEnabled === true,
        transcriptUrl: lesson.transcriptUrl || '',
        transcriptPublicId: lesson.transcriptPublicId || '',
        transcriptFileName: lesson.transcriptFileName || '',
        transcriptFormat: lesson.transcriptFormat || '',
        transcriptBytes: Number(lesson.transcriptBytes) || 0,
        transcriptSource: lesson.transcriptSource || '',
        transcriptText: lesson.transcriptText || '',
        transcriptStartOffsetSeconds: normalizeTranscriptStartOffsetSeconds(lesson.transcriptStartOffsetSeconds),
        transcriptCues: (lesson.transcriptCues || []).map((cue) => ({
          startTimeMs: cue.startTimeMs,
          endTimeMs: cue.endTimeMs,
          text: cue.text,
        })),
        requiredForCertificate: lesson.requiredForCertificate !== false,
        attentionCheck: serializeAttentionCheck(lesson.attentionCheck || emptyAttentionCheck()),
        resources: lesson.resources.map((resource) => ({
          ...(resource._id ? { _id: resource._id } : {}),
          title: resource.title,
          url: resource.url,
          publicId: resource.publicId,
          resourceType: resource.resourceType,
          format: resource.format,
          bytes: Number(resource.bytes) || 0,
        })),
      })),
      ...(module.contentItems.find((item) => item.type === 'quiz')?.quiz ? {
        quiz: serializeModuleQuiz(
          module.contentItems.find((item) => item.type === 'quiz').quiz,
          module.contentItems.find((item) => item.type === 'quiz').requiredForCertificate !== false,
        ),
      } : {}),
      contentItems: module.contentItems.map((item, index) => ({
        ...(item._id ? { _id: item._id } : {}),
        type: item.type,
        title: item.title,
        description: item.description || '',
        content: item.content || '',
        videoUrl: item.videoUrl || '',
        videoPublicId: item.videoPublicId || '',
        videoFileName: item.videoFileName || '',
        videoFormat: item.videoFormat || '',
        videoBytes: Number(item.videoBytes) || 0,
        durationSeconds: Number(item.durationSeconds) || 0,
        ...(item.type === 'video-lesson' ? {
          previewEnabled: item.previewEnabled === true,
          languageVersions: item.languageVersions || {},
        } : {}),
        requiredForCertificate: item.requiredForCertificate !== false,
        resources: (item.resources || []).map((resource) => ({
          ...(resource._id ? { _id: resource._id } : {}),
          title: resource.title,
          url: resource.url,
          publicId: resource.publicId,
          resourceType: resource.resourceType,
          format: resource.format,
          bytes: Number(resource.bytes) || 0,
        })),
        dueDate: apiDateValue(item.dueDate),
        points: item.points === undefined ? (item.type === 'assignment' ? 100 : 0) : Number(item.points) || 0,
        ...(item.type === 'assignment' ? {
          ...(item.passingMarks === '' || item.passingMarks == null
            ? {}
            : { passingMarks: Number(item.passingMarks) }),
          rubric: (item.rubric || []).map((criterion) => ({
            name: criterion.name,
            description: criterion.description || '',
            maximumMarks: Number(criterion.maximumMarks),
          })),
        } : {}),
        ...(item.type === 'video-lesson' ? {
          transcriptUrl: item.transcriptUrl || '',
          transcriptPublicId: item.transcriptPublicId || '',
          transcriptFileName: item.transcriptFileName || '',
          transcriptFormat: item.transcriptFormat || '',
          transcriptBytes: Number(item.transcriptBytes) || 0,
          transcriptSource: item.transcriptSource || '',
          transcriptText: item.transcriptText || '',
          transcriptStartOffsetSeconds: normalizeTranscriptStartOffsetSeconds(item.transcriptStartOffsetSeconds),
          transcriptCues: (item.transcriptCues || []).map((cue) => ({
            startTimeMs: cue.startTimeMs,
            endTimeMs: cue.endTimeMs,
            text: cue.text,
          })),
          attentionCheck: serializeAttentionCheck(item.attentionCheck || emptyAttentionCheck()),
        } : {}),
        ...(item.quiz ? { quiz: serializeModuleQuiz(item.quiz, item.requiredForCertificate !== false) } : {}),
        order: index,
      })),
    })),
  }
}

function serializeModuleQuiz(quiz, requiredForCertificate = quiz.requiredForCertificate !== false) {
  const serializeQuestion = (question) => ({
    ...(question._id ? { _id: question._id } : {}),
    prompt: question.prompt,
    type: question.type || 'multiple-choice',
    options: question.options,
    correctOptionIndices: question.correctOptionIndices || [],
    marks: Number(question.marks) || 1,
    explanation: question.explanation || '',
  })
  return {
    ...(quiz._id ? { _id: quiz._id } : {}),
    title: quiz.title,
    passingPercentage: Number(quiz.passingPercentage) || 70,
    maxAttempts: Number(quiz.maxAttempts) || 3,
    timeLimitMinutes: normalizeQuizDurationMinutes(quiz.timeLimitMinutes),
    requiredForCertificate,
    questions: (quiz.questions || []).filter((question) => question.prompt.trim()).map(serializeQuestion),
    questionsByLanguage: {
      fr: (quiz.questionsByLanguage?.fr || [])
        .filter((question) => question.prompt.trim())
        .map(serializeQuestion),
    },
  }
}

function firstErrorMessage(value, field = '') {
  if (typeof value === 'string') return field ? `${field}: ${value}` : value
  if (Array.isArray(value)) {
    for (const item of value) {
      const message = firstErrorMessage(item, field)
      if (message) return message
    }
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      const message = firstErrorMessage(item, field ? `${field}.${key}` : key)
      if (message) return message
    }
  }
  return ''
}

function apiErrorMessage(result) {
  if (typeof result?.message === 'string' && result.message) return result.message
  if (typeof result?.detail === 'string' && result.detail) return result.detail
  return firstErrorMessage(result)
}

function createQuizGenerationRequestId() {
  const bytes = new Uint8Array(16)
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes)
  } else {
    bytes.forEach((_, index) => { bytes[index] = Math.floor(Math.random() * 256) })
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

async function adminCourseRequest(path, onLogout, { method = 'GET', body, signal } = {}) {
  let auth
  try {
    auth = JSON.parse(sessionStorage.getItem('lms.auth') || 'null')
  } catch {
    onLogout()
    throw new Error('Your saved administrator session is invalid. Please sign in again.')
  }
  if (auth?.user?.role !== 'main_admin' || typeof auth.token !== 'string') {
    onLogout()
    throw new Error('Your administrator session has ended.')
  }
  const response = await fetchWithAuth(`${API_BASE_URL}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${auth.token}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    ...(signal ? { signal } : {}),
  }, API_BASE_URL, auth.token)
  const text = await response.text()
  let result
  try {
    result = text ? JSON.parse(text) : {}
  } catch {
    throw new Error('The server returned an invalid response.')
  }
  if (isInvalidSessionResponse(response, result)) onLogout()
  if (!response.ok) {
    const requestError = new Error(apiErrorMessage(result) || 'The course request could not be completed.')
    requestError.status = response.status
    throw requestError
  }
  return result
}

async function adminToken(onLogout) {
  let auth
  try {
    auth = JSON.parse(sessionStorage.getItem('lms.auth') || 'null')
  } catch {
    onLogout()
    throw new Error('Your saved administrator session is invalid. Please sign in again.')
  }
  if (auth?.user?.role !== 'main_admin' || typeof auth.token !== 'string') {
    onLogout()
    throw new Error('Your administrator session has ended.')
  }
  const token = await getFreshAccessToken(API_BASE_URL, auth.token)
  let latestAuth
  try {
    latestAuth = JSON.parse(sessionStorage.getItem('lms.auth') || 'null')
  } catch {
    onLogout()
    throw new Error('Your saved administrator session is invalid. Please sign in again.')
  }
  if (latestAuth?.user?.role !== 'main_admin') {
    onLogout()
    throw new Error('Your administrator session has ended.')
  }
  return token
}

async function uploadWithProgress(path, file, onLogout, onProgress, fields = {}, timeout = 10 * 60 * 1000) {
  const token = await adminToken(onLogout)
  const formData = new FormData()
  formData.append('file', file)
  for (const [name, value] of Object.entries(fields)) formData.append(name, value)
  const uploadUrl = `${API_BASE_URL}${path}`
  const isCourseVideoUpload = /\/media\/video\/?$/.test(path)
  const logVideoStage = (stage, details = {}) => {
    if (isCourseVideoUpload) console.info('[course-video-upload]', { stage, ...details })
  }

  return new Promise((resolve, reject) => {
    const send = (accessToken, retried = false) => {
      const request = new XMLHttpRequest()
      request.open('POST', uploadUrl)
      request.setRequestHeader('Authorization', `Bearer ${accessToken}`)
      request.upload.addEventListener('progress', (event) => {
        if (event.lengthComputable) {
          onProgress(Math.round((event.loaded / event.total) * 100))
          if (event.loaded === event.total) logVideoStage('browser_request_body_sent', { bytes: event.total })
        }
      })
      request.addEventListener('load', () => {
        logVideoStage('server_response_received', { status: request.status })
        let result
        try {
          result = request.responseText ? JSON.parse(request.responseText) : {}
        } catch {
          reject(new Error(`The server returned an invalid upload response (HTTP ${request.status || 'unknown'}).`))
          return
        }
        if (isInvalidSessionResponse({ status: request.status }, result)) {
          if (!retried) {
            let currentAuth
            try {
              currentAuth = JSON.parse(sessionStorage.getItem('lms.auth') || 'null')
            } catch {
              currentAuth = null
            }
            void refreshAuthSession(API_BASE_URL, {
              ...currentAuth,
              token: accessToken,
            }).then((refreshedAuth) => {
              if (refreshedAuth?.token && refreshedAuth.token !== accessToken) {
                send(refreshedAuth.token, true)
                return
              }
              onLogout()
              reject(new Error('Your session expired. Please sign in again.'))
            }).catch((refreshError) => {
              onLogout()
              reject(refreshError instanceof Error
                ? refreshError
                : new Error('Your session could not be refreshed. Please sign in again.'))
            })
            return
          }
          onLogout()
        }
        if (request.status < 200 || request.status >= 300) {
          reject(new Error(apiErrorMessage(result) || `The upload failed (HTTP ${request.status || 'unknown'}).`))
          return
        }
        resolve(result)
      })
      request.addEventListener('error', () => {
        logVideoStage('network_error')
        reject(new Error('The upload connection failed. Check your connection and try again.'))
      })
      request.addEventListener('abort', () => reject(new Error('The upload was cancelled.')))
      request.addEventListener('timeout', () => {
        logVideoStage('request_timeout', { timeout_ms: timeout })
        reject(new Error('The upload timed out before the server confirmed it. Retry the upload.'))
      })
      request.timeout = timeout
      logVideoStage('request_started', { url: uploadUrl, bytes: file.size })
      request.send(formData)
    }

    send(token)
  })
}

function assertVideoUploadActive(operation) {
  if (operation.cancelled) throw new Error('The video upload was cancelled.')
}

function uploadCloudinaryVideoRequest(signature, file, operation, onProgress, onStatus, onMetrics, chunk) {
  return new Promise((resolve, reject) => {
    let request
    let settled = false
    let requestStartedAt = 0
    let uploadCompletedAt = null
    const finish = (callback, value) => {
      if (settled) return
      settled = true
      if (operation.request === request) operation.request = null
      callback(value)
    }

    try {
      assertVideoUploadActive(operation)
      const formData = new FormData()
      formData.append('file', file, signature.filenameOverride)
      formData.append('api_key', signature.apiKey)
      formData.append('timestamp', String(signature.timestamp))
      formData.append('public_id', signature.publicId)
      formData.append('filename_override', signature.filenameOverride)
      formData.append('overwrite', signature.overwrite)
      formData.append('type', signature.type)
      formData.append('signature', signature.signature)

      request = new XMLHttpRequest()
      operation.request = request
      request.open(
        'POST',
        `https://api.cloudinary.com/v1_1/${encodeURIComponent(signature.cloudName)}/video/upload`,
      )
      request.timeout = CLOUDINARY_VIDEO_CHUNK_TIMEOUT_MS
      if (chunk) {
        if (chunk.chunked) {
          request.setRequestHeader('Content-Range', `bytes ${chunk.start}-${chunk.end - 1}/${chunk.total}`)
          request.setRequestHeader('X-Unique-Upload-Id', chunk.uploadId)
        }
      }
      request.upload.addEventListener('progress', (event) => {
        if (event.lengthComputable) {
          const fraction = event.total > 0 ? event.loaded / event.total : 0
          const chunkBytesSent = Math.min(file.size, Math.floor(file.size * fraction))
          const uploadedBytes = Math.min(
            chunk?.total || file.size,
            (chunk?.start || 0) + chunkBytesSent,
          )
          const completedBodyMs = operation.completedBodyMs || 0
          const currentBodyMs = performance.now() - requestStartedAt
          const measuredBodyMs = completedBodyMs + currentBodyMs
          const bytesPerSecond = measuredBodyMs > 0 ? uploadedBytes / (measuredBodyMs / 1000) : 0
          const remainingBytes = Math.max(0, (chunk?.total || file.size) - uploadedBytes)
          const completedChunks = operation.completedChunks || 0
          const averageCloudinaryWaitMs = completedChunks > 0
            ? (operation.completedCloudinaryWaitMs || 0) / completedChunks
            : 0
          const remainingChunks = Math.max(0, (chunk?.count || 1) - completedChunks - 1)
          const metrics = {
            uploadedBytes,
            totalBytes: chunk?.total || file.size,
            currentChunk: chunk?.index || 1,
            totalChunks: chunk?.count || 1,
            bytesPerSecond,
            remainingSeconds: bytesPerSecond > 0
              ? (remainingBytes / bytesPerSecond) + (remainingChunks * averageCloudinaryWaitMs / 1000)
              : null,
            cloudinaryWaitMs: operation.completedCloudinaryWaitMs || 0,
            verificationMs: 0,
            completed: false,
          }
          onProgress(Math.min(99, Math.floor((uploadedBytes / (chunk?.total || file.size)) * 100)))
          onMetrics(metrics)
        }
      })
      request.upload.addEventListener('load', () => {
        uploadCompletedAt = performance.now()
        onStatus?.(
          chunk?.index === chunk?.count
            ? 'Video bytes sent; waiting for Cloudinary to finish processing…'
            : `Chunk ${chunk?.index || 1} sent; waiting for Cloudinary response…`,
        )
      })
      request.addEventListener('load', () => {
        const requestCompletedAt = performance.now()
        const uploadFinishedAt = uploadCompletedAt ?? requestCompletedAt
        const timing = {
          bytes: file.size,
          transferMs: Math.max(0, uploadFinishedAt - requestStartedAt),
          cloudinaryWaitMs: Math.max(0, requestCompletedAt - uploadFinishedAt),
          totalMs: Math.max(0, requestCompletedAt - requestStartedAt),
          status: request.status,
        }
        console.info('[course-video-upload] chunk_completed', {
          chunk: `${chunk?.index || 1}/${chunk?.count || 1}`,
          bytes: timing.bytes,
          transfer_ms: Math.round(timing.transferMs),
          cloudinary_response_wait_ms: Math.round(timing.cloudinaryWaitMs),
          total_ms: Math.round(timing.totalMs),
          transfer_bytes_per_second: timing.transferMs > 0
            ? Math.round(timing.bytes / (timing.transferMs / 1000))
            : 0,
          status: timing.status,
        })
        operation.completedBodyMs = (operation.completedBodyMs || 0) + timing.transferMs
        operation.completedCloudinaryWaitMs = (
          operation.completedCloudinaryWaitMs || 0
        ) + timing.cloudinaryWaitMs
        operation.completedChunks = (operation.completedChunks || 0) + 1
        let result
        try {
          result = request.responseText ? JSON.parse(request.responseText) : {}
        } catch {
          finish(reject, new Error(`Cloudinary returned an invalid response (HTTP ${request.status || 'unknown'}).`))
          return
        }
        if (request.status < 200 || request.status >= 300 || result.error) {
          const detail = result.error?.message
          const message = detail || `Cloudinary rejected the upload (HTTP ${request.status || 'unknown'}).`
          if (request.status === 401 || request.status === 403 || /signature.*(invalid|expired)|timestamp.*expired/i.test(message)) {
            finish(reject, new Error(`${message} Request a fresh upload signature and retry.`))
            return
          }
          finish(reject, new Error(message))
          return
        }
        finish(resolve, { result, timing })
      })
      request.addEventListener('error', () => {
        console.warn('[course-video-upload] chunk_failed', {
          chunk: `${chunk?.index || 1}/${chunk?.count || 1}`,
          bytes: file.size,
          elapsed_ms: Math.round(performance.now() - requestStartedAt),
          phase: uploadCompletedAt === null ? 'transfer' : 'cloudinary_response',
        })
        finish(reject, new Error('The connection to Cloudinary failed. Check your connection and retry the video upload.'))
      })
      request.addEventListener('abort', () => {
        finish(reject, new Error('The video upload was cancelled.'))
      })
      request.addEventListener('timeout', () => {
        console.warn('[course-video-upload] chunk_timed_out', {
          chunk: `${chunk?.index || 1}/${chunk?.count || 1}`,
          bytes: file.size,
          elapsed_ms: Math.round(performance.now() - requestStartedAt),
          phase: uploadCompletedAt === null ? 'transfer' : 'cloudinary_response',
        })
        finish(reject, new Error('A Cloudinary upload chunk timed out. Retry the upload.'))
      })
      onStatus?.(`Sending chunk ${chunk?.index || 1} of ${chunk?.count || 1} to Cloudinary…`)
      requestStartedAt = performance.now()
      request.send(formData)
    } catch (error) {
      finish(reject, error instanceof Error ? error : new Error('The Cloudinary upload could not be started.'))
    }
  })
}

function validateCourseVideoSignature(signature) {
  if (
    !signature
    || signature.resourceType !== 'video'
    || typeof signature.cloudName !== 'string'
    || !signature.cloudName
    || typeof signature.apiKey !== 'string'
    || typeof signature.publicId !== 'string'
    || typeof signature.filenameOverride !== 'string'
    || typeof signature.signature !== 'string'
    || !Number.isInteger(signature.timestamp)
    || signature.overwrite !== 'false'
    || signature.type !== 'upload'
    || typeof signature.uploadId !== 'string'
  ) {
    throw new Error('The server returned incomplete video upload authorization.')
  }
  const expiresAt = Date.parse(signature.expiresAt)
  if (!Number.isFinite(expiresAt) || Date.now() >= expiresAt) {
    throw new Error('The video upload authorization has expired. Select the file again to request a fresh signature.')
  }
}

async function uploadDirectVideoToCloudinary(signature, file, operation, onProgress, onStatus, onMetrics) {
  validateCourseVideoSignature(signature)
  const useChunks = file.size > CLOUDINARY_VIDEO_CHUNK_BYTES
  const chunkSize = useChunks ? CLOUDINARY_VIDEO_CHUNK_BYTES : file.size
  const chunkCount = Math.ceil(file.size / chunkSize)
  const uploadId = signature.uploadId
  let cloudinaryResponse
  let totalTransferMs = 0
  let totalCloudinaryWaitMs = 0
  let totalChunkRequestMs = 0
  operation.completedBodyMs = 0
  operation.completedCloudinaryWaitMs = 0
  operation.completedChunks = 0
  onMetrics({
    uploadedBytes: 0,
    totalBytes: file.size,
    currentChunk: 0,
    totalChunks: chunkCount,
    bytesPerSecond: 0,
    remainingSeconds: null,
    cloudinaryWaitMs: 0,
    verificationMs: 0,
    completed: false,
  })
  console.info('[course-video-upload] upload_started', {
    bytes: file.size,
    chunk_bytes: chunkSize,
    chunks: chunkCount,
    mode: useChunks ? 'sequential_chunks' : 'single_request',
  })

  for (let index = 0; index < chunkCount; index += 1) {
    assertVideoUploadActive(operation)
    const start = index * chunkSize
    const end = Math.min(start + chunkSize, file.size)
    const isLastChunk = index === chunkCount - 1
    const payload = useChunks ? file.slice(start, end) : file
    const chunk = {
      start,
      end,
      total: file.size,
      uploadId,
      index: index + 1,
      count: chunkCount,
      chunked: useChunks,
    }
    const uploadResult = await uploadCloudinaryVideoRequest(
      signature,
      payload,
      operation,
      onProgress,
      onStatus,
      onMetrics,
      chunk,
    )
    cloudinaryResponse = uploadResult.result
    totalTransferMs += uploadResult.timing.transferMs
    totalCloudinaryWaitMs += uploadResult.timing.cloudinaryWaitMs
    totalChunkRequestMs += uploadResult.timing.totalMs
    operation.completedBodyMs = totalTransferMs
    operation.completedCloudinaryWaitMs = totalCloudinaryWaitMs
    operation.completedChunks = index + 1
    const uploadedBytes = end
    const bytesPerSecond = totalTransferMs > 0 ? uploadedBytes / (totalTransferMs / 1000) : 0
    const remainingBytes = Math.max(0, file.size - uploadedBytes)
    const averageWaitMs = operation.completedChunks > 0
      ? totalCloudinaryWaitMs / operation.completedChunks
      : 0
    onMetrics({
      uploadedBytes,
      totalBytes: file.size,
      currentChunk: index + 1,
      totalChunks: chunkCount,
      bytesPerSecond,
      remainingSeconds: bytesPerSecond > 0
        ? (remainingBytes / bytesPerSecond) + ((chunkCount - index - 1) * averageWaitMs / 1000)
        : null,
      cloudinaryWaitMs: totalCloudinaryWaitMs,
      verificationMs: 0,
      completed: false,
    })
    if (useChunks && !isLastChunk && cloudinaryResponse.done === true) {
      throw new Error('Cloudinary ended the video upload before all chunks were sent.')
    }
    if (useChunks && isLastChunk && cloudinaryResponse.done !== true) {
      throw new Error('Cloudinary has not confirmed completion of the final video chunk.')
    }
  }

  if (
    cloudinaryResponse?.public_id !== signature.publicId
    || cloudinaryResponse?.resource_type !== 'video'
    || typeof cloudinaryResponse?.secure_url !== 'string'
    || !cloudinaryResponse.secure_url.startsWith('https://')
  ) {
    throw new Error('Cloudinary did not confirm the expected video asset. The lesson was not updated.')
  }
  operation.verifying = true
  onProgress(100)
  console.info('[course-video-upload] cloudinary_upload_completed', {
    bytes: file.size,
    chunks: chunkCount,
    transfer_ms: Math.round(totalTransferMs),
    cloudinary_response_wait_ms: Math.round(totalCloudinaryWaitMs),
    total_request_ms: Math.round(totalChunkRequestMs),
  })
  return {
    ...cloudinaryResponse,
    timings: {
      transferMs: totalTransferMs,
      cloudinaryWaitMs: totalCloudinaryWaitMs,
      totalRequestMs: totalChunkRequestMs,
      chunkCount,
    },
  }
}

function videoUploadAttemptKey(courseId, moduleId, lessonId, file, language = 'en') {
  return JSON.stringify([
    courseId,
    moduleId,
    lessonId,
    language,
    file.name,
    file.size,
    file.lastModified,
  ])
}

function requireVerifiedCourseVideo(result, expectedPublicId) {
  if (
    result?.verified !== true
    || typeof result.url !== 'string'
    || result.publicId !== expectedPublicId
    || result.resourceType !== 'video'
  ) {
    throw new Error('The LMS did not verify and save this Cloudinary video. The lesson was not updated.')
  }
  return result
}

function collectCourseAssets(course) {
  const assets = []
  const seen = new Set()
  const addAsset = (publicId, resourceType) => {
    if (!publicId) return
    const key = `${resourceType}:${publicId}`
    if (seen.has(key)) return
    seen.add(key)
    assets.push({ publicId, resourceType })
  }
  addAsset(course.thumbnailPublicId, 'image')
  for (const module of normalizeArray(course.modules)) {
    const items = module.contentItems?.length ? module.contentItems : [
      ...normalizeLessons(module.lessons),
    ]
    for (const item of items) {
      addAsset(item.videoPublicId, 'video')
      addAsset(item.transcriptPublicId, 'raw')
      addAsset(item.subtitlePublicId, 'raw')
      for (const version of Object.values(item.languageVersions || {})) {
        addAsset(version?.videoPublicId, 'video')
        addAsset(version?.transcriptPublicId, 'raw')
        addAsset(version?.subtitlePublicId, 'raw')
      }
      for (const resource of normalizeArray(item.resources)) {
        addAsset(resource.publicId, resource.resourceType || 'raw')
      }
    }
  }
  return assets
}

function courseCounts(course) {
  const lessons = normalizeArray(course.modules).reduce((total, module) => total + (
    module.contentItems?.length
      ? module.contentItems.filter((item) => item.type === 'video-lesson').length
      : normalizeLessons(module.lessons).length
  ), 0)
  return { modules: (course.modules || []).length, lessons }
}

function formatDuration(minutes) {
  const value = Number(minutes) || 0
  if (value < 60) return `${value} min`
  const hours = Math.floor(value / 60)
  const remainder = value % 60
  return remainder ? `${hours} hr ${remainder} min` : `${hours} hr`
}

function apiDateValue(value) {
  if (!value) return ''
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : date.toISOString()
}

function CoverImage({ url, title, className = '' }) {
  return url
    ? <img className={className} src={url} alt={`${title || 'Course'} thumbnail`} />
    : <div className={`${className} ac-cover-fallback`} aria-label="No course thumbnail"><span aria-hidden="true">▤</span></div>
}

function CourseStats({ stats }) {
  const metrics = [
    ['Total courses', stats.totalCourses, '▤'],
    ['Published', stats.publishedCourses, '✓'],
    ['Drafts', stats.draftCourses, '◷'],
    ['Course enrollments', stats.totalEnrolledStudents, '♙'],
  ]
  return (
    <div className="ac-stats" aria-label="Course statistics">
      {metrics.map(([label, value, icon]) => (
        <article className="ac-stat" key={label}>
          <span className="ac-stat__icon" aria-hidden="true">{icon}</span>
          <span className="ac-stat__label">{label}</span>
          <strong>{Number(value || 0).toLocaleString()}</strong>
        </article>
      ))}
    </div>
  )
}

function CourseCard({ course, onEdit, onPreview, onToggleStatus, onDelete }) {
  const counts = courseCounts(course)
  return (
    <article className="ac-course-card">
      <CoverImage className="ac-course-card__image" url={course.thumbnailUrl} title={course.title} />
      <div className="ac-course-card__body">
        <div className="ac-course-card__heading">
          <div>
            <p className="ac-course-card__category">{course.category || 'Other'} <span>·</span> {difficultyLabels[course.difficulty] || 'Beginner'}</p>
            <h2>{course.title}</h2>
          </div>
          <span className={`ac-status ac-status--${course.status}`}>{course.status === 'published' ? 'Published' : 'Draft'}</span>
        </div>
        <p className="ac-course-card__description">{course.description || course.detailedDescription || 'No course description added yet.'}</p>
        <div className="ac-course-card__meta">
          <span>{counts.modules} modules</span><span>{counts.lessons} lessons</span><span>{formatDuration(course.estimatedDurationMinutes)}</span><span>{Number(course.activeEnrolledStudents) || 0} active students enrolled</span>
        </div>
        <div className="ac-course-card__actions">
          <button type="button" className="ac-button ac-button--quiet" onClick={() => onPreview(course)} aria-label={`Preview ${course.title}`}>
            <span aria-hidden="true">◉</span> Preview
          </button>
          {course.status !== 'published' && (
            <>
              <button type="button" className="ac-button ac-button--quiet" onClick={() => onEdit(course)} aria-label={`Edit ${course.title}`}>
                <span aria-hidden="true">✎</span> Edit
              </button>
              <button type="button" className="ac-button ac-button--quiet ac-button--danger" onClick={() => onDelete(course)} aria-label={`Delete ${course.title}`}>
                <span aria-hidden="true">▤</span> Delete
              </button>
            </>
          )}
          <button type="button" className="ac-button ac-button--gold" onClick={() => course.status === 'published' ? onToggleStatus(course) : onPreview(course)}>
            {course.status === 'published' ? 'Move to draft' : 'Review & publish'}
          </button>
        </div>
      </div>
    </article>
  )
}

function StepIndicator({ step, onStep }) {
  return (
    <nav className="ac-steps" aria-label="Course creation steps">
      {stepLabels.map((label, index) => {
        const number = index + 1
        const complete = number < step
        return (
          <React.Fragment key={label}>
            {index > 0 && <span className={`ac-steps__line${complete ? ' is-complete' : ''}`} aria-hidden="true" />}
            <button type="button" className={`ac-step${number === step ? ' is-active' : ''}${complete ? ' is-complete' : ''}`} onClick={() => onStep(number)}>
              <span className="ac-step__number">{complete ? '✓' : number}</span><span>{label}</span>
            </button>
          </React.Fragment>
        )
      })}
    </nav>
  )
}

function LessonPanel({
  draft,
  setDraft,
  onSave,
  onCancel,
  onVideoUpload,
  onResourceUpload,
  isUploadingVideo,
  isUploadingResource,
  uploadProgress,
  error,
}) {
  const videoInput = useRef(null)
  const resourceInput = useRef(null)
  const [isDraggingVideo, setIsDraggingVideo] = useState(false)
  const update = (field, value) => setDraft((current) => ({ ...current, [field]: value }))
  return (
    <aside className="ac-side-panel">
      <div className="ac-side-panel__heading">
        <div className="ac-side-panel__title"><span className="ac-side-panel__mark" aria-hidden="true">▶</span><h3>{draft._localId ? 'Edit Lesson' : 'Add New Lesson'}</h3></div>
        <button type="button" className="ac-icon-button" onClick={onCancel} aria-label="Close lesson editor">×</button>
      </div>
      <form className="ac-editor-form" onSubmit={onSave}>
        <label className="ac-field"><span>Lesson title <b>*</b></span><input autoFocus value={draft.title} maxLength="200" required onChange={(event) => update('title', event.target.value)} placeholder="Introduction to React" /></label>
        <label className="ac-field"><span>Description</span><textarea rows="3" maxLength="20000" value={draft.content} onChange={(event) => update('content', event.target.value)} placeholder="What will students learn in this lesson?" /></label>
        <fieldset className="ac-editor-fieldset">
          <legend>Video upload <b>*</b></legend>
          <div
            className={`ac-upload-box${isDraggingVideo ? ' is-dragging' : ''}`}
            onDragOver={(event) => { event.preventDefault(); setIsDraggingVideo(true) }}
            onDragLeave={() => setIsDraggingVideo(false)}
            onDrop={(event) => {
              event.preventDefault()
              setIsDraggingVideo(false)
              const file = event.dataTransfer.files?.[0]
              if (file) onVideoUpload(file)
            }}
          >
            {draft.videoPublicId ? <span className="ac-upload-box__file">Cloudinary video uploaded</span> : <><strong>Drag & drop a video file here</strong><small>or click to browse · MP4, MOV, WebM, AVI, MKV, or OGV · Max 2 GB</small></>}
            <button type="button" className="ac-button ac-button--quiet" disabled={isUploadingVideo || isUploadingResource} onClick={() => videoInput.current?.click()}>{isUploadingVideo ? `Uploading ${uploadProgress}%` : draft.videoPublicId ? 'Replace video' : 'Browse files'}</button>
            <input ref={videoInput} type="file" accept="video/mp4,video/quicktime,video/webm,video/ogg,video/x-msvideo,video/x-matroska,.m4v,.mkv,.avi,.ogv" hidden onChange={onVideoUpload} />
            {isUploadingVideo && <div className="ac-upload-progress"><progress max="100" value={uploadProgress} /><small>{uploadProgress >= 100 ? 'Finishing upload to Cloudinary…' : `Uploading to server · ${uploadProgress}%`}</small></div>}
          </div>
          {draft.videoPublicId && draft.videoUrl && <div className="ac-video-preview"><video controls preload="metadata" src={draft.videoUrl} onLoadedMetadata={(event) => disableVideoTextTracks(event.currentTarget)} /><small>{draft.videoFormat ? `${draft.videoFormat.toUpperCase()} · ` : ''}{draft.durationSeconds ? `${Math.round(draft.durationSeconds / 60)} min` : 'Video ready'}</small></div>}
          <label className="ac-field ac-field--nested ac-duration-field"><span>Video Duration (minutes)</span><span className="ac-duration-input"><span aria-hidden="true">◷</span><input type="number" min="0" max="720" value={draft.durationSeconds ? Math.round((Number(draft.durationSeconds) || 0) / 60) : ''} placeholder="Enter duration" onChange={(event) => update('durationSeconds', Number(event.target.value) * 60)} /></span></label>
        </fieldset>
        <div className="ac-editor-fieldset">
          <div className="ac-resource-heading"><span>Additional Resources</span><small>Optional</small></div>
          <button type="button" className="ac-resource-add" disabled={isUploadingResource || isUploadingVideo} onClick={() => resourceInput.current?.click()}>
            <span aria-hidden="true">↥</span>{isUploadingResource ? `Uploading resource · ${uploadProgress}%` : 'Add PDF or reference file'}
          </button>
          <input ref={resourceInput} type="file" accept="application/pdf,.pdf,image/png,image/jpeg,image/webp" hidden onChange={onResourceUpload} />
          {draft.resources?.length > 0 && <ul className="ac-resource-list">{draft.resources.map((resource, index) => (
            <li key={resource._localId || resource._id || `${resource.title}-${index}`}>
              <a href={resource.url} target="_blank" rel="noreferrer">{resource.title}</a>
              <button type="button" className="ac-icon-button ac-icon-button--small" onClick={() => update('resources', draft.resources.filter((_, position) => position !== index))} aria-label={`Remove ${resource.title}`}>×</button>
            </li>
          ))}</ul>}
        </div>
        {error && <p className="ac-inline-error" role="alert">{error}</p>}
        <div className="ac-panel-actions"><button type="button" className="ac-button ac-button--outline" onClick={onCancel} disabled={isUploadingVideo || isUploadingResource}>Cancel</button><button type="submit" className="ac-button ac-button--gold" disabled={isUploadingVideo || isUploadingResource}>Save lesson</button></div>
      </form>
    </aside>
  )
}

function QuizPanel({ quiz, setQuiz, onSave, onCancel, moduleTitle, error }) {
  const updateQuestion = (questionIndex, field, value) => setQuiz((current) => ({
    ...current,
    questions: current.questions.map((question, index) => index === questionIndex ? { ...question, [field]: value } : question),
  }))
  const updateOption = (questionIndex, optionIndex, value) => setQuiz((current) => ({
    ...current,
    questions: current.questions.map((question, index) => index !== questionIndex ? question : {
      ...question,
      options: question.options.map((option, position) => position === optionIndex ? value : option),
    }),
  }))
  const updateAnswer = (questionIndex, optionIndex, checked, type) => setQuiz((current) => ({
    ...current,
    questions: current.questions.map((question, index) => {
      if (index !== questionIndex) return question
      const selected = question.correctOptionIndices || []
      return {
        ...question,
        correctOptionIndices: type === 'multiple-select'
          ? checked ? [...new Set([...selected, optionIndex])] : selected.filter((item) => item !== optionIndex)
          : [optionIndex],
      }
    }),
  }))
  return (
    <aside className="ac-side-panel ac-quiz-panel">
      <div className="ac-side-panel__heading"><div><p className="ac-eyebrow">{moduleTitle}</p><h3>Module quiz</h3></div><button type="button" className="ac-icon-button" onClick={onCancel} aria-label="Close quiz editor">×</button></div>
      <div className="ac-editor-form">
        <label className="ac-field"><span>Quiz title <b>*</b></span><input value={quiz.title} maxLength="200" onChange={(event) => setQuiz((current) => ({ ...current, title: event.target.value }))} placeholder="Module quiz" /></label>
        <div className="ac-quiz-settings">
          <label className="ac-field"><span>Passing score (%)</span><input type="number" min="1" max="100" value={quiz.passingPercentage} onChange={(event) => setQuiz((current) => ({ ...current, passingPercentage: event.target.value }))} /></label>
          <label className="ac-field"><span>Max attempts</span><input type="number" min="1" max="20" value={quiz.maxAttempts} onChange={(event) => setQuiz((current) => ({ ...current, maxAttempts: event.target.value }))} /></label>
          <label className="ac-field"><span>Time limit (min)</span><input type="number" min="1" max="600" value={quiz.timeLimitMinutes} onChange={(event) => setQuiz((current) => ({ ...current, timeLimitMinutes: event.target.value }))} /></label>
        </div>
        <div className="ac-quiz-question-list">
          {quiz.questions.map((question, questionIndex) => (
            <section className="ac-quiz-question" key={question._localId || question._id || questionIndex}>
              <div className="ac-quiz-question__top"><strong>Question {questionIndex + 1}</strong><button type="button" className="ac-text-button" onClick={() => setQuiz((current) => ({ ...current, questions: current.questions.filter((_, index) => index !== questionIndex) }))}>Remove</button></div>
              <label className="ac-field"><span>Question prompt</span><textarea rows="2" maxLength="2000" value={question.prompt} onChange={(event) => updateQuestion(questionIndex, 'prompt', event.target.value)} placeholder="Enter a question" /></label>
              <label className="ac-field"><span>Question type</span><select value={question.type} onChange={(event) => {
                const type = event.target.value
                if (type === 'true-false') {
                  updateQuestion(questionIndex, 'type', type)
                  updateQuestion(questionIndex, 'options', ['True', 'False'])
                  updateQuestion(questionIndex, 'correctOptionIndices', [0])
                } else updateQuestion(questionIndex, 'type', type)
              }}><option value="multiple-choice">Multiple choice</option><option value="multiple-select">Multiple select</option><option value="true-false">True / False</option></select></label>
              <div className="ac-answer-options"><span>Answer options</span>
                {question.options.map((option, optionIndex) => (
                  <div className="ac-answer-option" key={optionIndex}>
                    <input
                      aria-label={`Mark option ${optionIndex + 1} correct`}
                      type={question.type === 'multiple-select' ? 'checkbox' : 'radio'}
                      name={`correct-${question._localId || questionIndex}`}
                      checked={(question.correctOptionIndices || []).includes(optionIndex)}
                      onChange={(event) => updateAnswer(questionIndex, optionIndex, event.currentTarget.checked, question.type)}
                    />
                    <input value={option} disabled={question.type === 'true-false'} maxLength="500" onChange={(event) => updateOption(questionIndex, optionIndex, event.target.value)} placeholder={`Option ${optionIndex + 1}`} />
                    {question.type !== 'true-false' && question.options.length > 2 && <button type="button" className="ac-icon-button ac-icon-button--small" onClick={() => {
                      const nextOptions = question.options.filter((_, index) => index !== optionIndex)
                      const nextAnswers = question.correctOptionIndices.filter((index) => index !== optionIndex).map((index) => index > optionIndex ? index - 1 : index)
                      updateQuestion(questionIndex, 'options', nextOptions)
                      updateQuestion(questionIndex, 'correctOptionIndices', nextAnswers)
                    }} aria-label="Remove answer option">×</button>}
                  </div>
                ))}
                {question.type !== 'true-false' && question.options.length < 10 && <button type="button" className="ac-text-button" onClick={() => updateQuestion(questionIndex, 'options', [...question.options, ''])}>+ Add answer option</button>}
                <small>Select the correct {question.type === 'multiple-select' ? 'answers' : 'answer'} using the controls.</small>
              </div>
              <label className="ac-field ac-field--marks"><span>Marks</span><input type="number" min="1" max="1000" value={question.marks} onChange={(event) => updateQuestion(questionIndex, 'marks', event.target.value)} /></label>
            </section>
          ))}
        </div>
        <button type="button" className="ac-button ac-button--outline ac-add-question" onClick={() => setQuiz((current) => ({ ...current, questions: [...current.questions, emptyQuestion()] }))}>+ Add question</button>
        {error && <p className="ac-inline-error" role="alert">{error}</p>}
        <div className="ac-panel-actions"><button type="button" className="ac-button ac-button--outline" onClick={onCancel}>Cancel</button><button type="button" className="ac-button ac-button--gold" onClick={onSave}>Save quiz</button></div>
      </div>
    </aside>
  )
}

function PreviewContent({ course, onBack, onEdit, onSave, isSaving, error }) {
  const counts = courseCounts(course)
  return (
    <div className="ac-preview-page">
      <div className="ac-builder-topline"><button type="button" className="ac-back-link" onClick={onBack}>← Back to courses</button><span className={`ac-status ac-status--${course.status}`}>{course.status === 'published' ? 'Published' : 'Draft'}</span></div>
      <div className="ac-preview-hero">
        <CoverImage className="ac-preview-hero__image" url={course.thumbnailUrl} title={course.title} />
        <div className="ac-preview-hero__copy"><p className="ac-eyebrow">{course.category} · {difficultyLabels[course.difficulty]}</p><h1>{course.title || 'Untitled course'}</h1><p>{course.description || course.detailedDescription || 'No description added yet.'}</p><div className="ac-course-card__meta"><span>{counts.modules} modules</span><span>{counts.lessons} lessons</span><span>{formatDuration(course.estimatedDurationMinutes)}</span></div></div>
      </div>
      {course.detailedDescription && <section className="ac-preview-section"><h2>About this course</h2><p>{course.detailedDescription}</p></section>}
      {course.learningObjectives?.length > 0 && <section className="ac-preview-section"><h2>Learning objectives</h2><ul>{course.learningObjectives.map((objective) => <li key={objective}>{objective}</li>)}</ul></section>}
      <section className="ac-preview-section"><h2>Course content</h2>
        {course.modules.length === 0 ? <p className="ac-muted">No modules have been added.</p> : course.modules.map((module, index) => (
          <article className="ac-preview-module" key={module._localId || module._id || index}>
            <div><span className="ac-preview-module__number">{String(index + 1).padStart(2, '0')}</span><div><h3>{module.title}</h3>{module.description && <p>{module.description}</p>}</div></div>
            <ul>{(module.contentItems?.length ? module.contentItems : [
              ...normalizeLessons(module.lessons).map((lesson) => ({ ...lesson, type: 'video-lesson' })),
              ...(module.quiz ? [{ type: 'quiz', title: module.quiz.title, quiz: module.quiz }] : []),
            ]).map((item, itemIndex) => (
              <li key={item._localId || item._id || itemIndex}>
                <span>{item.title}</span>
                <span>{item.type === 'quiz' ? `Quiz · ${item.quiz?.questions?.length || 0} questions` : item.type === 'assignment' ? 'Assignment' : item.type === 'note' ? 'Learning resource' : 'Video lesson'}</span>
                <span>{item.resources?.length || 0} resources</span>
              </li>
            ))}</ul>
          </article>
        ))}
      </section>
      {error && <p className="ac-inline-error" role="alert">{error}</p>}
      <div className="ac-preview-actions"><button type="button" className="ac-button ac-button--outline" onClick={onEdit}>Edit course</button><button type="button" className="ac-button ac-button--outline" onClick={() => onSave('draft')} disabled={isSaving}>{isSaving ? 'Saving…' : 'Save as draft'}</button><button type="button" className="ac-button ac-button--gold" onClick={() => onSave('published')} disabled={isSaving}>{isSaving ? 'Saving…' : 'Publish course'}</button></div>
    </div>
  )
}

export default function AdminCourseManagement({ onLogout }) {
  const [courses, setCourses] = useState([])
  const [stats, setStats] = useState({ totalCourses: 0, publishedCourses: 0, draftCourses: 0, totalEnrolledStudents: 0 })
  const [isLoading, setIsLoading] = useState(true)
  const [isSaving, setIsSaving] = useState(false)
  const [isUploading, setIsUploading] = useState('')
  const [uploadProgress, setUploadProgress] = useState(0)
  const [videoUploadStatus, setVideoUploadStatus] = useState('')
  const [videoUploadMetrics, setVideoUploadMetrics] = useState(null)
  const [cloudinaryHealth, setCloudinaryHealth] = useState('checking')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [search, setSearch] = useState('')
  const [categoryFilter, setCategoryFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState('all')
  const [deleteCandidate, setDeleteCandidate] = useState(null)
  const [view, setView] = useState('list')
  const [step, setStep] = useState(1)
  const [courseCategories, setCourseCategories] = useState(readCourseCategories)
  const [selectedCourseCategory, setSelectedCourseCategory] = useState('')
  const [categoryEditor, setCategoryEditor] = useState(null)
  const [categoryDraft, setCategoryDraft] = useState('')
  const [categoryManagerError, setCategoryManagerError] = useState('')
  const [categoryPendingDelete, setCategoryPendingDelete] = useState('')
  const [course, setCourse] = useState(emptyCourse)
  const [thumbnailPreview, setThumbnailPreview] = useState('')
  const [editingId, setEditingId] = useState('')
  const [previewFromList, setPreviewFromList] = useState(false)
  const [lessonTarget, setLessonTarget] = useState(null)
  const [lessonDraft, setLessonDraft] = useState(emptyLesson)
  const [quizTarget, setQuizTarget] = useState(null)
  const [quizDraft, setQuizDraft] = useState(null)
  const [activeContentEditor, setActiveContentEditor] = useState(null)
  const [contentDraft, setContentDraft] = useState(null)
  const [isSavingContentItem, setIsSavingContentItem] = useState(false)
  const [contentItemSaveStatus, setContentItemSaveStatus] = useState('')
  const [contentItemSaveError, setContentItemSaveError] = useState('')
  const [videoVersionLanguage, setVideoVersionLanguage] = useState('en')
  const [attentionQuestionLanguage, setAttentionQuestionLanguage] = useState('en')
  const [quizQuestionLanguage, setQuizQuestionLanguage] = useState('en')
  const [contentDrag, setContentDrag] = useState(null)
  const [aiQuestionCount, setAiQuestionCount] = useState(5)
  const [quizQuestionCounts, setQuizQuestionCounts] = useState({ en: 5, fr: 5 })
  const [aiDifficulty, setAiDifficulty] = useState('intermediate')
  const [aiQuestionTypes, setAiQuestionTypes] = useState(['multiple-choice'])
  const [aiLessonContent, setAiLessonContent] = useState('')
  const [isGeneratingQuiz, setIsGeneratingQuiz] = useState(false)
  const [quizGenerationStatus, setQuizGenerationStatus] = useState('')
  const [panelError, setPanelError] = useState('')
  const [transcriptUploadError, setTranscriptUploadError] = useState('')
  const [manualTranscriptEditorOpen, setManualTranscriptEditorOpen] = useState(false)
  const [manualTranscriptText, setManualTranscriptText] = useState('')
  const [manualTranscriptTexts, setManualTranscriptTexts] = useState({})
  const [manualTranscriptError, setManualTranscriptError] = useState('')
  const [manualTranscriptStatus, setManualTranscriptStatus] = useState('')
  const [reorderEnabled, setReorderEnabled] = useState(false)
  const [draggedModuleIndex, setDraggedModuleIndex] = useState(null)
  const [collapsedModules, setCollapsedModules] = useState({})
  const detailsForm = useRef(null)
  const originalAssets = useRef([])
  const pendingAssets = useRef([])
  const thumbnailPreviewUrl = useRef('')
  const activeVideoUploadRef = useRef(null)
  const activeContentEditorRef = useRef(activeContentEditor)
  const quizGenerationActive = useRef(false)
  const quizGenerationRequestIds = useRef(new Map())
  const pendingVideoVerificationsRef = useRef(new Map())

  useEffect(() => {
    activeContentEditorRef.current = activeContentEditor
  }, [activeContentEditor])

  useEffect(() => {
    setManualTranscriptEditorOpen(false)
    setVideoVersionLanguage('en')
    const transcriptTexts = Object.fromEntries(['en', 'fr'].map((language) => (
      [language, formatManualTranscriptEditorValue(getCourseVideoLanguageVersion(contentDraft, language))]
    )))
    setManualTranscriptTexts(transcriptTexts)
    setManualTranscriptText(transcriptTexts.en)
    setManualTranscriptError('')
    setManualTranscriptStatus('')
  }, [contentDraft?._id])

  async function loadCourses() {
    setError('')
    setIsLoading(true)
    try {
      const result = await adminCourseRequest('/admin/courses', onLogout)
      if (!Array.isArray(result.courses)) {
        throw new Error('The server returned an invalid course catalog response. Please try again.')
      }
      const statValues = [
        result.stats?.totalCourses,
        result.stats?.publishedCourses,
        result.stats?.draftCourses,
        result.stats?.totalEnrolledStudents,
      ]
      if (!statValues.every((value) => Number.isSafeInteger(value) && value >= 0)) {
        throw new Error('The server returned invalid course statistics. Please try again.')
      }
      setCourses(result.courses)
      setStats(result.stats)
      return true
    } catch (loadError) {
      setError(loadError instanceof TypeError
        ? 'Could not connect to the LMS server. Check that the backend is running and try again.'
        : loadError instanceof Error && loadError.message === 'Something went wrong. Please try again.'
          ? 'The server could not load course data (HTTP 500). Try again later.'
          : loadError instanceof Error ? loadError.message : 'Unable to load courses.')
      return false
    } finally {
      setIsLoading(false)
    }
  }

  async function checkCloudinaryHealth() {
    setCloudinaryHealth('checking')
    try {
      const result = await adminCourseRequest('/admin/cloudinary/health', onLogout)
      setCloudinaryHealth(result.connected ? 'connected' : 'unavailable')
    } catch {
      setCloudinaryHealth('unavailable')
    }
  }

  useEffect(() => { loadCourses() }, [])
  useEffect(() => { checkCloudinaryHealth() }, [])
  useEffect(() => () => {
    if (thumbnailPreviewUrl.current) URL.revokeObjectURL(thumbnailPreviewUrl.current)
  }, [])

  const filteredCourses = useMemo(() => courses.filter((item) => {
    const query = search.trim().toLowerCase()
    const matchesText = !query || [item.title, item.description, item.category].some((value) => String(value || '').toLowerCase().includes(query))
    const matchesCategory = categoryFilter === 'all' || (item.category || 'Other') === categoryFilter
    const matchesStatus = statusFilter === 'all' || item.status === statusFilter
    return matchesText && matchesCategory && matchesStatus
  }), [courses, search, categoryFilter, statusFilter])
  const catalogCategories = useMemo(() => [...new Set([
    ...courseCategories,
    ...courses.map((item) => item.category || 'Other'),
  ])].sort((left, right) => left.localeCompare(right)), [courseCategories, courses])

  function persistCourseCategories(nextCategories) {
    setCourseCategories(nextCategories)
    try {
      localStorage.setItem(courseCategoriesStorageKey, JSON.stringify(nextCategories))
    } catch {
      setCategoryManagerError('Course options could not be saved in this browser.')
    }
  }

  function startAddingCourseCategory() {
    setCategoryDraft('')
    setCategoryEditor({ mode: 'add' })
    setCategoryManagerError('')
    setCategoryPendingDelete('')
  }

  function startEditingCourseCategory(category) {
    setCategoryDraft(category)
    setCategoryEditor({ mode: 'edit', original: category })
    setCategoryManagerError('')
    setCategoryPendingDelete('')
  }

  function saveCourseCategory(event) {
    event.preventDefault()
    const normalizedName = categoryDraft.trim()
    if (!normalizedName || normalizedName.length > 80) {
      setCategoryManagerError('Enter a course name between 1 and 80 characters.')
      return
    }
    const duplicate = courseCategories.some((category) => (
      category.toLowerCase() === normalizedName.toLowerCase() && category !== categoryEditor.original
    ))
    if (duplicate) {
      setCategoryManagerError('That course name already exists.')
      return
    }

    const nextCategories = categoryEditor.mode === 'add'
      ? [...courseCategories, normalizedName]
      : courseCategories.map((category) => category === categoryEditor.original ? normalizedName : category)
    persistCourseCategories(nextCategories)
    if (categoryEditor.mode === 'add' || selectedCourseCategory === categoryEditor.original) {
      setSelectedCourseCategory(normalizedName)
    }
    setCategoryEditor(null)
    setCategoryManagerError('')
  }

  function deleteCourseCategory(category) {
    const nextCategories = courseCategories.filter((item) => item !== category)
    persistCourseCategories(nextCategories)
    if (selectedCourseCategory === category) setSelectedCourseCategory('')
    setCategoryPendingDelete('')
    setCategoryEditor(null)
  }

  function beginNewCourse() {
    setCourse(emptyCourse())
    setSelectedCourseCategory('')
    setCategoryEditor(null)
    setCategoryManagerError('')
    setCategoryPendingDelete('')
    setEditingId('')
    originalAssets.current = []
    pendingAssets.current = []
    setStep(1)
    setView('category')
    setPreviewFromList(false)
    setLessonTarget(null)
    setQuizTarget(null)
    setActiveContentEditor(null)
    setContentDraft(null)
    setContentItemSaveStatus('')
    setContentItemSaveError('')
    setError('')
    setNotice('')
  }

  function beginEdit(courseToEdit) {
    const editableCourse = courseFromServer(courseToEdit)
    setCourse(editableCourse)
    setEditingId(courseToEdit._id)
    originalAssets.current = collectCourseAssets(editableCourse)
    pendingAssets.current = []
    setStep(1)
    setView('builder')
    setPreviewFromList(false)
    setLessonTarget(null)
    setQuizTarget(null)
    setActiveContentEditor(null)
    setContentDraft(null)
    setContentItemSaveStatus('')
    setContentItemSaveError('')
    setError('')
    setNotice('')
  }

  function continueWithCourseCategory() {
    if (!selectedCourseCategory) return
    setCourse((current) => ({ ...current, title: selectedCourseCategory, category: selectedCourseCategory }))
    setStep(1)
    setView('builder')
  }

  function openPreview(courseToPreview) {
    const previewCourse = courseFromServer(courseToPreview)
    setCourse(previewCourse)
    setEditingId(courseToPreview._id)
    originalAssets.current = collectCourseAssets(previewCourse)
    pendingAssets.current = []
    setPreviewFromList(true)
    setView('preview')
    setError('')
    setNotice('')
  }

  function backToList(message = '') {
    const pending = pendingAssets.current
    pendingAssets.current = []
    if (pending.length) void deleteMediaAssets(pending)
    setView('list')
    setLessonTarget(null)
    setQuizTarget(null)
    setActiveContentEditor(null)
    setContentDraft(null)
    setContentItemSaveStatus('')
    setContentItemSaveError('')
    setNotice(message)
    setError('')
  }

  function cancelCourseDetails() {
    if (!editingId) {
      setView('category')
      setError('')
      return
    }
    backToList()
  }

  function updateCourse(field, value) {
    setCourse((current) => ({ ...current, [field]: value }))
    setError('')
  }

  async function deleteMediaAssets(assets) {
    return Promise.allSettled(assets.map((asset) => adminCourseRequest('/admin/course-assets/delete', onLogout, {
      method: 'POST',
      body: { publicId: asset.publicId, resourceType: asset.resourceType },
    })))
  }

  function openNewLessonPanel(moduleIndex = 0) {
    setLessonTarget({ moduleIndex, lessonIndex: -1 })
    setLessonDraft(emptyLesson())
    setQuizTarget(null)
    setPanelError('')
  }

  async function continueToContent(event) {
    event.preventDefault()
    if (detailsForm.current && !detailsForm.current.reportValidity()) return
    setIsSaving(true)
    setError('')
    try {
      if (!editingId) {
        const coursePayload = serializeCourse(course, 'published')
        const result = await adminCourseRequest('/admin/courses', onLogout, {
          method: 'POST',
          body: coursePayload,
        })
        setEditingId(result.course._id)
        setCourse((current) => ({ ...current, _id: result.course._id }))
        originalAssets.current = collectCourseAssets(coursePayload)
      }
      setStep(2)
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'The course could not be created.')
    } finally {
      setIsSaving(false)
    }
  }

  function enterStep(nextStep) {
    if (nextStep > step && step === 1 && detailsForm.current && !detailsForm.current.reportValidity()) return
    setError('')
    setStep(nextStep)
  }

  async function uploadAsset(file, resourceType) {
    if (!file) return null
    if (resourceType !== 'image' || file.size > 10 * 1024 * 1024) throw new Error('Choose an image up to 10 MB.')
    const signature = await adminCourseRequest('/admin/course-assets/signature', onLogout, { method: 'POST', body: { resourceType } })
    const uploadBody = new FormData()
    uploadBody.append('file', file)
    uploadBody.append('api_key', signature.apiKey)
    uploadBody.append('timestamp', String(signature.timestamp))
    uploadBody.append('folder', signature.folder)
    uploadBody.append('public_id', signature.publicId)
    uploadBody.append('signature', signature.signature)
    const response = await fetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(signature.cloudName)}/${resourceType}/upload`, { method: 'POST', body: uploadBody })
    let result
    try { result = await response.json() } catch { throw new Error('The media provider returned an invalid response.') }
    if (!response.ok || !result.secure_url || typeof result.public_id !== 'string') {
      throw new Error(result.error?.message || 'The file could not be uploaded.')
    }
    return { url: result.secure_url, publicId: result.public_id, duration: result.duration }
  }

  function startVideoUpload() {
    if (activeVideoUploadRef.current) return null
    const operation = {
      cancelled: false,
      verifying: false,
      request: null,
      controller: new AbortController(),
    }
    activeVideoUploadRef.current = operation
    return operation
  }

  function cancelVideoUpload() {
    const operation = activeVideoUploadRef.current
    if (!operation || operation.verifying) return
    operation.cancelled = true
    setVideoUploadStatus('Cancelling video upload…')
    operation.controller.abort()
    operation.request?.abort()
  }

  async function uploadCourseMedia(
    file,
    assetType,
    module,
    lessonId,
    videoOperation = null,
    videoLanguage = 'en',
  ) {
    if (!editingId || !module?._id) throw new Error('Save course details and add a module before uploading lesson media.')
    if (assetType === 'video' && !lessonId) throw new Error('Save the lesson details before uploading media.')
    if (!Number.isSafeInteger(file.size) || file.size <= 0) throw new Error('Choose a non-empty video or resource file.')
    const extension = file.name.split('.').pop()?.toLowerCase()
    const allowedVideo = new Map([
      ['mp4', ['video/mp4']], ['m4v', ['video/mp4', 'video/x-m4v']], ['mov', ['video/quicktime']],
      ['webm', ['video/webm']], ['ogv', ['video/ogg', 'application/ogg']], ['avi', ['video/x-msvideo', 'video/avi']],
      ['mkv', ['video/x-matroska']],
    ])
    const allowedResources = new Map([
      ['pdf', ['application/pdf']], ['png', ['image/png']], ['jpg', ['image/jpeg']],
      ['jpeg', ['image/jpeg']], ['webp', ['image/webp']],
    ])
    const allowed = assetType === 'video'
      ? allowedVideo
      : allowedResources
    const limit = assetType === 'video'
      ? 2 * 1024 * 1024 * 1024
      : 50 * 1024 * 1024
    const acceptedMimes = allowed.get(extension)
    const mimeMatches = acceptedMimes?.includes(file.type) || (
      assetType === 'video' && (!file.type || file.type === 'application/octet-stream')
    )
    if (!mimeMatches) {
      throw new Error(assetType === 'video'
        ? 'Choose an MP4, MOV, WebM, AVI, MKV, or OGV video file.'
        : 'Choose a PDF, PNG, JPEG, or WebP resource.')
    }
    if (file.size > limit) throw new Error(`This file exceeds the ${assetType === 'video' ? '2 GB' : '50 MB'} upload limit.`)
    if (assetType === 'video') {
      if (!videoOperation) throw new Error('The secure video upload could not be started. Please try again.')
      const videoApiPath = (
        `/admin/courses/${encodeURIComponent(editingId)}`
        + `/modules/${encodeURIComponent(module._id)}`
        + `/lessons/${encodeURIComponent(lessonId)}/media/video`
      )
      const attemptKey = videoUploadAttemptKey(editingId, module._id, lessonId, file, videoLanguage)
      const pendingVerification = pendingVideoVerificationsRef.current.get(attemptKey)
      if (pendingVerification) {
        videoOperation.verifying = true
        setUploadProgress(100)
        const verificationStartedAt = performance.now()
        setVideoUploadStatus('Retrying LMS verification without re-uploading the video…')
        try {
          const result = await adminCourseRequest(`${videoApiPath}/verify`, onLogout, {
            method: 'POST',
            body: { uploadId: pendingVerification.uploadId },
          })
          requireVerifiedCourseVideo(result, pendingVerification.publicId)
          pendingVideoVerificationsRef.current.delete(attemptKey)
          pendingAssets.current.push({ publicId: result.publicId, resourceType: result.resourceType })
          const verificationMs = performance.now() - verificationStartedAt
          setVideoUploadMetrics((current) => ({
            ...(current || {}),
            totalBytes: file.size,
            uploadedBytes: file.size,
            verificationMs,
            completed: true,
          }))
          console.info('[course-video-upload] verification_retry_completed', {
            django_verification_ms: Math.round(verificationMs),
            video_bytes_reuploaded: 0,
          })
          setVideoUploadStatus('Video uploaded and verified.')
          return result
        } catch (verificationError) {
          setVideoUploadMetrics((current) => ({
            ...(current || {}),
            verificationMs: performance.now() - verificationStartedAt,
            completed: false,
          }))
          if ([400, 404, 410].includes(verificationError.status)) {
            pendingVideoVerificationsRef.current.delete(attemptKey)
          }
          throw verificationError
        }
      }
      let courseSaveMs = 0
      let signatureRequestMs = 0
      setVideoUploadStatus('Requesting secure Cloudinary upload authorization…')
      let signature
      const requestSignature = async () => {
        const startedAt = performance.now()
        try {
          return await adminCourseRequest(`${videoApiPath}/signature`, onLogout, {
            method: 'POST',
            body: { fileName: file.name, fileSize: file.size, language: videoLanguage },
            signal: videoOperation.controller.signal,
          })
        } finally {
          signatureRequestMs += performance.now() - startedAt
        }
      }
      try {
        signature = await requestSignature()
      } catch (signatureError) {
        if (signatureError.status !== 404) throw signatureError
        setVideoUploadStatus('Saving the new course module before requesting upload authorization…')
        const courseSaveStartedAt = performance.now()
        await adminCourseRequest(`/admin/courses/${encodeURIComponent(editingId)}`, onLogout, {
          method: 'PUT',
          body: serializeCourse(course, course.status),
          signal: videoOperation.controller.signal,
        })
        courseSaveMs = performance.now() - courseSaveStartedAt
        assertVideoUploadActive(videoOperation)
        setVideoUploadStatus('Requesting secure Cloudinary upload authorization…')
        signature = await requestSignature()
      }
      assertVideoUploadActive(videoOperation)
      setUploadProgress(0)
      const uploadedAsset = await uploadDirectVideoToCloudinary(
        signature,
        file,
        videoOperation,
        setUploadProgress,
        setVideoUploadStatus,
        (metrics) => setVideoUploadMetrics({
          ...metrics,
          courseSaveMs,
          signatureRequestMs,
          transferMs: metrics.transferMs || 0,
          cloudinaryWaitMs: metrics.cloudinaryWaitMs || 0,
          verificationMs: metrics.verificationMs || 0,
        }),
      )
      assertVideoUploadActive(videoOperation)
      pendingVideoVerificationsRef.current.set(attemptKey, {
        uploadId: signature.uploadId,
        publicId: signature.publicId,
      })
      videoOperation.verifying = true
      setVideoUploadStatus('Verifying the Cloudinary video and saving lesson metadata…')
      let result
      const verificationStartedAt = performance.now()
      try {
        result = await adminCourseRequest(`${videoApiPath}/verify`, onLogout, {
          method: 'POST',
          body: { uploadId: signature.uploadId },
        })
        requireVerifiedCourseVideo(result, signature.publicId)
      } catch (verificationError) {
        if ([400, 404, 410].includes(verificationError.status)) {
          pendingVideoVerificationsRef.current.delete(attemptKey)
        }
        throw verificationError
      } finally {
        const verificationMs = performance.now() - verificationStartedAt
        setVideoUploadMetrics((current) => ({
          ...(current || {}),
          courseSaveMs,
          signatureRequestMs,
          transferMs: uploadedAsset.timings.transferMs,
          cloudinaryWaitMs: uploadedAsset.timings.cloudinaryWaitMs,
          totalCloudinaryRequestMs: uploadedAsset.timings.totalRequestMs,
          verificationMs,
        }))
        console.info('[course-video-upload] stage_timings', {
          course_save_ms: Math.round(courseSaveMs),
          signature_request_ms: Math.round(signatureRequestMs),
          file_transfer_ms: Math.round(uploadedAsset.timings.transferMs),
          cloudinary_response_wait_ms: Math.round(uploadedAsset.timings.cloudinaryWaitMs),
          cloudinary_total_request_ms: Math.round(uploadedAsset.timings.totalRequestMs),
          django_verification_ms: Math.round(verificationMs),
          chunks: uploadedAsset.timings.chunkCount,
        })
      }
      pendingVideoVerificationsRef.current.delete(attemptKey)
      pendingAssets.current.push({ publicId: result.publicId, resourceType: result.resourceType })
      setVideoUploadMetrics((current) => ({ ...current, completed: true }))
      setVideoUploadStatus('Video uploaded and verified.')
      return result
    }
    setUploadProgress(0)
    const result = await uploadWithProgress(
      `/admin/courses/${encodeURIComponent(editingId)}/modules/${encodeURIComponent(module._id)}/media/${assetType}`,
      file,
      onLogout,
      setUploadProgress,
    )
    pendingAssets.current.push({ publicId: result.publicId, resourceType: result.resourceType })
    return result
  }

  function addModule() {
    const moduleIndex = course.modules.length
    const module = newModule(moduleIndex)
    setCourse((current) => ({ ...current, modules: [...current.modules, module] }))
    setCollapsedModules((current) => ({ ...current, [module._localId]: false }))
    setActiveContentEditor({ moduleIndex, itemIndex: -1 })
    setContentDraft(emptyContentItem('video-lesson'))
    setAiLessonContent('')
    setQuizGenerationStatus('')
    setPanelError('')
    setContentItemSaveStatus('')
    setContentItemSaveError('')
    setError('')
  }

  function updateModule(moduleIndex, field, value) {
    setCourse((current) => ({
      ...current,
      modules: current.modules.map((module, index) => index === moduleIndex ? { ...module, [field]: value } : module),
    }))
  }

  function openContentEditor(moduleIndex, type, itemIndex = -1) {
    const module = course.modules[moduleIndex]
    const existing = itemIndex >= 0 ? module.contentItems[itemIndex] : null
    const draft = existing
      ? {
        ...existing,
        ...(type === 'video-lesson' ? { _id: existing._id || newMongoId() } : {}),
        resources: [...(existing.resources || [])],
        ...(type === 'video-lesson' ? { attentionCheck: attentionCheckDraft(existing.attentionCheck) } : {}),
        quiz: existing.quiz ? {
          ...existing.quiz,
          questions: (existing.quiz.questions || []).map(cloneQuizQuestion),
          questionsByLanguage: {
            ...(existing.quiz.questionsByLanguage || {}),
            fr: (existing.quiz.questionsByLanguage?.fr || []).map(cloneQuizQuestion),
          },
        } : undefined,
      }
      : emptyContentItem(type)
    setActiveContentEditor({ moduleIndex, itemIndex })
    setContentDraft(draft)
    if (type === 'video-lesson') {
      setVideoVersionLanguage('en')
      setAttentionQuestionLanguage('en')
      const transcriptTexts = Object.fromEntries(['en', 'fr'].map((language) => (
        [language, formatManualTranscriptEditorValue(getCourseVideoLanguageVersion(draft, language))]
      )))
      setManualTranscriptTexts(transcriptTexts)
      setManualTranscriptText(transcriptTexts.en)
    }
    setAiLessonContent(module.contentItems.filter((item) => item.type === 'video-lesson' || item.type === 'note').map((item) => item.content || '').filter(Boolean).join('\n\n'))
    setAiQuestionCount(5)
    setQuizQuestionLanguage('en')
    setQuizQuestionCounts({ en: 5, fr: 5 })
    setAiDifficulty('intermediate')
    setAiQuestionTypes(['multiple-choice'])
    setQuizGenerationStatus('')
    setTranscriptUploadError('')
    setPanelError('')
    setContentItemSaveStatus('')
    setContentItemSaveError('')
  }

  async function persistCourseContent(nextCourse) {
    if (!editingId) {
      throw new Error('Save the course details before saving course content.')
    }
    const payload = serializeCourse(nextCourse, nextCourse.status)
    const result = await adminCourseRequest(`/admin/courses/${encodeURIComponent(editingId)}`, onLogout, {
      method: 'PUT',
      body: payload,
    })
    if (!result?.course || String(result.course._id) !== String(editingId)) {
      throw new Error('The server did not confirm that the course content was saved.')
    }

    const savedCourse = courseFromServer(result.course)
    const savedAssets = collectCourseAssets(savedCourse)
    const savedAssetIds = new Set(savedAssets.map((asset) => asset.publicId))
    const assetsToClean = [...originalAssets.current, ...pendingAssets.current]
      .filter((asset, index, assets) => (
        !savedAssetIds.has(asset.publicId)
        && assets.findIndex((entry) => entry.publicId === asset.publicId) === index
      ))
    const cleanupResults = await deleteMediaAssets(assetsToClean)
    const cleanupWarning = cleanupResults.some((resultItem) => (
      resultItem.status === 'rejected' || resultItem.value?.shared
    ))

    originalAssets.current = savedAssets
    pendingAssets.current = pendingAssets.current.filter((asset) => !savedAssetIds.has(asset.publicId))
    return { course: savedCourse, cleanupWarning }
  }

  async function saveContentItem(event) {
    event.preventDefault()
    if (isSavingContentItem) return
    if (!activeContentEditor || !contentDraft?.title.trim()) {
      setPanelError('Enter a title for this course item.')
      return
    }
    if (contentDraft.type === 'video-lesson' && !['en', 'fr'].some((language) => {
      const version = getCourseVideoLanguageVersion(contentDraft, language)
      return Boolean(version.videoUrl?.trim() && version.videoPublicId)
    })) {
      setPanelError('Upload an English or French video to Cloudinary before saving this lesson.')
      return
    }
    if (contentDraft.type === 'assignment') {
      const maximumMarks = Number(contentDraft.points)
      const passingMarks = Number(contentDraft.passingMarks)
      if (
        !Number.isFinite(maximumMarks)
        || maximumMarks <= 0
        || !Number.isFinite(passingMarks)
        || passingMarks <= 0
        || passingMarks > maximumMarks
      ) {
        setPanelError('Set passing marks above zero and no higher than the total marks.')
        return
      }
    }
    if (contentDraft.type === 'quiz') {
      const questionSets = [
        ['en', contentDraft.quiz.questions || []],
        ['fr', contentDraft.quiz.questionsByLanguage?.fr || []],
      ]
      const questions = questionSets.flatMap(([language, languageQuestions]) => (
        languageQuestions
          .filter((question) => question.prompt.trim())
          .map((question) => ({ ...question, language }))
      ))
      const validQuestions = questions.filter((question) => (
        question.options.length >= 2 &&
        question.options.length <= 10 &&
        question.options.every((option) => option.trim()) &&
        question.correctOptionIndices.length >= (question.type === 'multiple-select' ? 2 : 1) &&
        (question.type === 'multiple-select' || question.correctOptionIndices.length === 1) &&
        new Set(question.correctOptionIndices).size === question.correctOptionIndices.length &&
        question.correctOptionIndices.every((index) => question.options[index]?.trim()) &&
        (question.type !== 'true-false' || (
          question.options.length === 2
          && question.options[0] === (question.language === 'fr' ? 'Vrai' : 'True')
          && question.options[1] === (question.language === 'fr' ? 'Faux' : 'False')
        ))
      ))
      if (!validQuestions.length || validQuestions.length !== questions.length) {
        setPanelError('Add at least one valid question. Finish or remove any incomplete questions before saving.')
        return
      }
    }
    if (contentDraft.type === 'video-lesson') {
      const attentionCheckError = getAttentionCheckValidationError(
        contentDraft.attentionCheck,
        getCourseVideoLanguages(contentDraft),
      )
      if (attentionCheckError) {
        setPanelError(attentionCheckError)
        return
      }
    }
    const { moduleIndex, itemIndex } = activeContentEditor
    const saved = {
      ...contentDraft,
      title: contentDraft.title.trim(),
      _localId: contentDraft._localId || localKey(),
      ...(contentDraft.type === 'quiz' ? {
        quiz: {
          ...contentDraft.quiz,
          title: contentDraft.title.trim(),
          questions: (contentDraft.quiz.questions || []).filter((question) => question.prompt.trim()),
          questionsByLanguage: {
            ...(contentDraft.quiz.questionsByLanguage || {}),
            fr: (contentDraft.quiz.questionsByLanguage?.fr || []).filter((question) => question.prompt.trim()),
          },
        },
      } : {}),
      ...(contentDraft.type === 'video-lesson' ? {
        attentionCheck: {
          ...contentDraft.attentionCheck,
          minIntervalSeconds: Number(contentDraft.attentionCheck.minIntervalSeconds),
          maxIntervalSeconds: Number(contentDraft.attentionCheck.maxIntervalSeconds),
        },
      } : {}),
    }
    const nextCourse = {
      ...course,
      modules: course.modules.map((module, index) => {
        if (index !== moduleIndex) return module
        const contentItems = [...module.contentItems]
        if (itemIndex < 0) contentItems.push(saved)
        else contentItems[itemIndex] = saved
        return { ...module, contentItems }
      }),
    }
    setIsSavingContentItem(true)
    setContentItemSaveStatus('Saving item…')
    setContentItemSaveError('')
    setPanelError('')
    try {
      const { course: savedCourse, cleanupWarning } = await persistCourseContent(nextCourse)
      setCourse(savedCourse)
      setActiveContentEditor(null)
      setContentDraft(null)
      setPanelError('')
      setContentItemSaveStatus(cleanupWarning
        ? 'Item saved. Some media is still in use or could not be removed.'
        : 'Item saved.')
    } catch (saveError) {
      setContentItemSaveStatus('')
      setPanelError(saveError instanceof Error ? saveError.message : 'The course item could not be saved.')
    } finally {
      setIsSavingContentItem(false)
    }
  }

  async function deleteContentItem(moduleIndex, itemIndex) {
    if (isSavingContentItem) return
    const nextCourse = {
      ...course,
      modules: course.modules.map((module, index) => index === moduleIndex
        ? { ...module, contentItems: module.contentItems.filter((_, itemPosition) => itemPosition !== itemIndex) }
        : module),
    }
    setIsSavingContentItem(true)
    setContentItemSaveStatus('Deleting item…')
    setContentItemSaveError('')
    try {
      const { course: savedCourse, cleanupWarning } = await persistCourseContent(nextCourse)
      setCourse(savedCourse)
      setActiveContentEditor(null)
      setContentDraft(null)
      setContentItemSaveStatus(cleanupWarning
        ? 'Item deleted. Some media is still in use or could not be removed.'
        : 'Item deleted.')
    } catch (deleteError) {
      setContentItemSaveStatus('')
      setContentItemSaveError(deleteError instanceof Error ? deleteError.message : 'The course item could not be deleted.')
    } finally {
      setIsSavingContentItem(false)
    }
  }

  function moveContentItem(moduleIndex, fromIndex, toIndex) {
    setCourse((current) => ({
      ...current,
      modules: current.modules.map((module, index) => {
        if (index !== moduleIndex || toIndex < 0 || toIndex >= module.contentItems.length || fromIndex === toIndex) return module
        const contentItems = [...module.contentItems]
        const [moved] = contentItems.splice(fromIndex, 1)
        contentItems.splice(toIndex, 0, moved)
        return { ...module, contentItems }
      }),
    }))
  }

  async function generateQuizQuestions() {
    if (quizGenerationActive.current) return
    const generationEditor = activeContentEditor
    const language = quizQuestionLanguage
    const questionCount = Number(quizQuestionCounts[language])
    if (!aiLessonContent.trim()) {
      setPanelError('Add lesson content for the AI to use when generating questions.')
      return
    }
    if (!aiQuestionTypes.length) {
      setPanelError('Choose at least one question type.')
      return
    }
    quizGenerationActive.current = true
    setIsGeneratingQuiz(true)
    setPanelError('')
    if (activeContentEditorRef.current === generationEditor) {
      setQuizGenerationStatus('Starting Gemini question generation…')
    }
    try {
      const questions = await fetchGeneratedQuestions(aiLessonContent, questionCount, generationEditor, language)
      if (activeContentEditorRef.current !== generationEditor) return
      setContentDraft((current) => {
        const existingQuestions = language === 'fr'
          ? current.quiz.questionsByLanguage?.fr || []
          : current.quiz.questions || []
        const nextQuestions = [...existingQuestions, ...questions]
        return {
          ...current,
          quiz: language === 'fr'
            ? {
              ...current.quiz,
              questionsByLanguage: { ...(current.quiz.questionsByLanguage || {}), fr: nextQuestions },
            }
            : { ...current.quiz, questions: nextQuestions },
        }
      })
    } catch (generationError) {
      if (activeContentEditorRef.current === generationEditor) {
        setPanelError(generationError instanceof Error ? generationError.message : 'Quiz questions could not be generated.')
        setQuizGenerationStatus('Question generation failed. No new questions were added; review the error and retry.')
      }
    } finally {
      quizGenerationActive.current = false
      setIsGeneratingQuiz(false)
    }
  }

  async function fetchGeneratedQuestions(
    lessonContent,
    questionCount = Number(aiQuestionCount),
    editorSession = activeContentEditor,
    language = 'en',
  ) {
    const questionTypes = [...aiQuestionTypes]
    const difficulty = aiDifficulty
    const requestFingerprint = JSON.stringify({ lessonContent, questionCount, difficulty, questionTypes, language })
    let requestId = quizGenerationRequestIds.current.get(requestFingerprint)
    if (!requestId) {
      requestId = createQuizGenerationRequestId()
      quizGenerationRequestIds.current.set(requestFingerprint, requestId)
    }

    let job
    try {
      job = await adminCourseRequest('/admin/courses/generate-quiz-questions', onLogout, {
        method: 'POST',
        body: { lessonContent, questionCount, difficulty, questionTypes, language, requestId },
      })
    } catch (requestError) {
      if (requestError?.status === 409) {
        quizGenerationRequestIds.current.delete(requestFingerprint)
      }
      throw requestError
    }
    if (typeof job.jobId !== 'string' || !job.jobId) {
      throw new Error('The server did not return a question-generation job ID. Retry to safely check the same request.')
    }

    while (job.status === 'queued' || job.status === 'running') {
      const completedCount = Number.isInteger(job.completedCount) ? job.completedCount : 0
      if (activeContentEditorRef.current === editorSession) {
        setQuizGenerationStatus(
          job.status === 'queued'
            ? 'Gemini question generation is queued…'
            : `Generating with Gemini… ${completedCount} of ${questionCount} questions ready.`,
        )
      }
      await new Promise((resolve) => window.setTimeout(resolve, 1200))
      job = await adminCourseRequest(
        `/admin/courses/generate-quiz-questions/${encodeURIComponent(job.jobId)}`,
        onLogout,
      )
    }

    if (job.status === 'failed') {
      quizGenerationRequestIds.current.delete(requestFingerprint)
      throw new Error(job.message || 'Gemini could not generate questions. No questions were added.')
    }
    if (job.status !== 'completed') {
      throw new Error('Gemini did not return the requested questions. No questions were added; retry to check the same request.')
    }
    const questionsAreValid = Array.isArray(job.questions)
      && job.questions.length === questionCount
      && job.questions.every((question) => (
        question
        && typeof question.prompt === 'string'
        && Array.isArray(question.options)
        && Array.isArray(question.correctOptionIndices)
      ))
    if (!questionsAreValid) {
      quizGenerationRequestIds.current.delete(requestFingerprint)
      throw new Error('Gemini returned invalid question data. No questions were added; please retry.')
    }

    quizGenerationRequestIds.current.delete(requestFingerprint)
    if (activeContentEditorRef.current === editorSession) {
      setQuizGenerationStatus(`Generated ${job.questions.length} questions. Review and edit them before saving.`)
    }
    return job.questions.map((question) => ({
      ...question,
      _localId: localKey(),
    }))
  }

  async function generateAttentionQuestions() {
    if (quizGenerationActive.current) return
    if (!activeContentEditor || !contentDraft) return
    const generationEditor = activeContentEditor
    const module = course.modules[activeContentEditor.moduleIndex]
    const questionCount = Number(contentDraft.attentionCheck.questionsDuringVideo)
    const lessonContent = buildAttentionLessonContent(contentDraft, module)
    if (!lessonContent.trim()) {
      setPanelError('Add a lesson title, description, or content before generating attention check questions.')
      return
    }
    if (!Number.isInteger(questionCount) || questionCount < 1 || questionCount > 100) {
      setPanelError('Choose a valid number of attention check questions from 1 to 100.')
      return
    }
    if (!aiQuestionTypes.length) {
      setPanelError('Choose at least one question type.')
      return
    }
    quizGenerationActive.current = true
    setIsGeneratingQuiz(true)
    setPanelError('')
    if (activeContentEditorRef.current === generationEditor) {
      setQuizGenerationStatus('Starting Gemini attention-question generation…')
    }
    try {
      const questions = await fetchGeneratedQuestions(
        lessonContent,
        questionCount,
        generationEditor,
        attentionQuestionLanguage,
      )
      if (activeContentEditorRef.current !== generationEditor) return
      const generatedQuestions = questions.map((question, questionIndex) => {
        const type = question.type || 'multiple-choice'
        if (!['multiple-choice', 'multiple-select', 'true-false'].includes(type)) {
          throw new Error(`Generated ${videoLanguageLabels[attentionQuestionLanguage]} question ${questionIndex + 1} has an unsupported question type. No questions were added; please retry.`)
        }
        const translations = createAttentionQuestionTranslations(question, attentionQuestionLanguage)
        const version = translations[attentionQuestionLanguage]
        const english = attentionQuestionLanguage === 'en'
          ? version
          : { prompt: '', options: [], correctOptionIndices: [], explanation: '' }
        const validationQuestion = {
          ...question,
          ...english,
          type,
          selectedForPlayback: false,
          _draftLanguages: [attentionQuestionLanguage],
          translations,
        }
        const validationError = getAttentionQuestionValidationError(
          validationQuestion,
          [attentionQuestionLanguage],
          { [attentionQuestionLanguage]: questionIndex + 1, default: questionIndex + 1 },
        )
        if (validationError) {
          throw new Error(`Generated ${videoLanguageLabels[attentionQuestionLanguage]} question ${questionIndex + 1} is incomplete: ${validationError}`)
        }
        const id = newMongoId()
        return {
          ...question,
          _id: id,
          _sourceId: id,
          _localId: question._localId || localKey(),
          ...english,
          type,
          selectedForPlayback: false,
          translations,
        }
      })
      setContentDraft((current) => ({
        ...current,
        attentionCheck: {
          ...current.attentionCheck,
          questionsByLanguage: {
            ...current.attentionCheck.questionsByLanguage,
            [attentionQuestionLanguage]: [
              ...current.attentionCheck.questionsByLanguage[attentionQuestionLanguage],
              ...generatedQuestions,
            ],
          },
        },
      }))
    } catch (generationError) {
      if (activeContentEditorRef.current === generationEditor) {
        setPanelError(generationError instanceof Error ? generationError.message : 'Attention check questions could not be generated.')
        setQuizGenerationStatus('Question generation failed. No new questions were added; review the error and retry.')
      }
    } finally {
      quizGenerationActive.current = false
      setIsGeneratingQuiz(false)
    }
  }

  async function uploadContentVideo(fileOrEvent) {
    const file = typeof File !== 'undefined' && fileOrEvent instanceof File ? fileOrEvent : fileOrEvent.currentTarget.files?.[0]
    if (fileOrEvent.currentTarget) fileOrEvent.currentTarget.value = ''
    if (!file || !activeContentEditor) return
    const operation = startVideoUpload()
    if (!operation) return
    const finishAuthOperation = beginAuthSessionOperation()
    setIsUploading('video')
    setPanelError('')
    setVideoUploadStatus('Preparing secure video upload…')
    setVideoUploadMetrics({
      uploadedBytes: 0,
      totalBytes: file.size,
      currentChunk: 0,
      totalChunks: 0,
      bytesPerSecond: 0,
      remainingSeconds: null,
      verificationMs: 0,
      completed: false,
    })
    try {
      const result = await uploadCourseMedia(
        file,
        'video',
        course.modules[activeContentEditor.moduleIndex],
        contentDraft._id,
        operation,
        videoVersionLanguage,
      )
      const videoFields = {
        videoUrl: result.url,
        videoPublicId: result.publicId,
        videoFileName: result.originalName || file.name,
        videoFormat: result.format,
        videoBytes: result.bytes,
        durationSeconds: result.duration ? Math.round(result.duration) : getCourseVideoLanguageVersion(contentDraft, videoVersionLanguage).durationSeconds || 0,
        videoStored: true,
      }
      setContentDraft((current) => updateCourseVideoLanguageVersion(
        current,
        videoVersionLanguage,
        videoFields,
      ))
    } catch (uploadError) {
      const message = operation.cancelled
        ? 'Video upload cancelled. You can select the file again to retry.'
        : uploadError instanceof Error ? uploadError.message : 'The video could not be uploaded.'
      setVideoUploadStatus(operation.cancelled ? 'Video upload cancelled.' : '')
      setPanelError(message)
    } finally {
      if (activeVideoUploadRef.current === operation) activeVideoUploadRef.current = null
      setIsUploading('')
      setUploadProgress(0)
      finishAuthOperation()
    }
  }

  async function uploadContentTranscript(event) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file || !activeContentEditor || contentDraft?.type !== 'video-lesson') return
    setTranscriptUploadError('')
    setManualTranscriptError('')
    setManualTranscriptStatus('')
    const extension = file.name.toLowerCase().split('.').pop()
    if (!['srt', 'vtt'].includes(extension)) {
      setTranscriptUploadError('Choose an SRT or VTT transcript and subtitle file.')
      return
    }
    if (file.size > 2 * 1024 * 1024) {
      setTranscriptUploadError('The SRT/VTT file exceeds the 2 MB upload limit.')
      return
    }
    const module = course.modules[activeContentEditor.moduleIndex]
    if (!editingId || !module?._id || !contentDraft._id) {
      setTranscriptUploadError('Save the course details and add a module before uploading a transcript.')
      return
    }
    const languageVersion = getCourseVideoLanguageVersion(contentDraft, videoVersionLanguage)
    if (!languageVersion.videoUrl || !languageVersion.videoPublicId) {
      setTranscriptUploadError(`Upload the ${videoLanguageLabels[videoVersionLanguage]} video before attaching its transcript.`)
      return
    }

    setIsUploading('transcript')
    setUploadProgress(0)
    setPanelError('')
    try {
      const result = await uploadWithProgress(
        `/admin/courses/${encodeURIComponent(editingId)}/modules/${encodeURIComponent(module._id)}/lessons/${encodeURIComponent(contentDraft._id)}/media/transcript`,
        file,
        onLogout,
        setUploadProgress,
        {
          lesson: JSON.stringify(contentDraft),
          language: videoVersionLanguage,
          moduleTitle: module.title,
        },
      )
      if (
        result.saved !== true
        || !result.transcriptUrl
        || !result.transcriptPublicId
        || !Array.isArray(result.transcriptCues)
        || !Array.isArray(result.subtitleCues)
      ) {
        throw new Error('The server did not confirm that the transcript and lesson were saved. Retry the upload.')
      }
      pendingAssets.current.push({ publicId: result.transcriptPublicId, resourceType: 'raw' })
      const transcriptFields = {
        transcriptUrl: result.transcriptUrl,
        transcriptPublicId: result.transcriptPublicId,
        transcriptFileName: result.transcriptFileName,
        transcriptFormat: result.transcriptFormat,
        transcriptBytes: result.transcriptBytes,
        transcriptSource: result.transcriptSource,
        transcriptText: '',
        transcriptCues: result.transcriptCues,
        transcriptStored: true,
        transcriptStartOffsetSeconds: languageVersion.transcriptStartOffsetSeconds ?? 0,
        subtitleUrl: '',
        subtitlePublicId: '',
        subtitleFileName: '',
        subtitleFormat: '',
        subtitleBytes: 0,
        subtitleCues: result.subtitleCues,
        subtitleStored: false,
      }
      setContentDraft((current) => updateCourseVideoLanguageVersion(
        current,
        videoVersionLanguage,
        transcriptFields,
      ))
      setManualTranscriptStatus('')
      if (result.cleanupWarning) setTranscriptUploadError('Transcript and subtitles saved, but a replaced transcript/subtitle file could not be removed from Cloudinary.')
    } catch (transcriptError) {
      setTranscriptUploadError(transcriptError instanceof Error ? transcriptError.message : 'The transcript could not be uploaded.')
    } finally {
      setIsUploading('')
      setUploadProgress(0)
    }
  }

  async function saveManualTranscript() {
    if (!activeContentEditor || !contentDraft || contentDraft.type !== 'video-lesson') return
    if (!manualTranscriptText.trim()) {
      setManualTranscriptError('Enter a transcript before saving.')
      return
    }
    if (!editingId || !course.modules[activeContentEditor.moduleIndex]?._id || !contentDraft._id) {
      setManualTranscriptError('Save the course details and add a module before saving a transcript.')
      return
    }
    const languageVersion = getCourseVideoLanguageVersion(contentDraft, videoVersionLanguage)
    if (!languageVersion.videoUrl || !languageVersion.videoPublicId) {
      setManualTranscriptError(`Upload the ${videoLanguageLabels[videoVersionLanguage]} video before attaching its transcript.`)
      return
    }

    let parsedTranscript
    try {
      parsedTranscript = parseManualTranscript(manualTranscriptText)
    } catch (validationError) {
      setManualTranscriptError(validationError instanceof Error ? validationError.message : 'Enter a valid transcript.')
      return
    }

    const module = course.modules[activeContentEditor.moduleIndex]
    setIsUploading('manual-transcript')
    setTranscriptUploadError('')
    setManualTranscriptError('')
    setManualTranscriptStatus('')
    try {
      const result = await adminCourseRequest(
        `/admin/courses/${encodeURIComponent(editingId)}/modules/${encodeURIComponent(module._id)}/lessons/${encodeURIComponent(contentDraft._id)}/media/transcript`,
        onLogout,
        {
          method: 'PUT',
          body: {
            lesson: contentDraft,
            transcript: manualTranscriptText,
            language: videoVersionLanguage,
          },
        },
      )
      if (
        result.saved !== true
        || result.transcriptSource !== 'manual'
        || result.transcriptFormat !== parsedTranscript.format
        || !Array.isArray(result.transcriptCues)
        || typeof result.transcriptText !== 'string'
      ) {
        throw new Error('The server did not confirm that the manual transcript was saved. Retry the save.')
      }
      const transcriptFields = {
        transcriptUrl: result.transcriptUrl || '',
        transcriptPublicId: result.transcriptPublicId || '',
        transcriptFileName: result.transcriptFileName,
        transcriptFormat: result.transcriptFormat,
        transcriptBytes: result.transcriptBytes,
        transcriptSource: result.transcriptSource,
        transcriptText: result.transcriptText,
        transcriptCues: result.transcriptCues,
        transcriptStored: true,
        transcriptStartOffsetSeconds: result.transcriptStartOffsetSeconds,
      }
      setContentDraft((current) => updateCourseVideoLanguageVersion(
        current,
        videoVersionLanguage,
        transcriptFields,
      ))
      setManualTranscriptTexts((current) => ({ ...current, [videoVersionLanguage]: manualTranscriptText }))
      setManualTranscriptStatus('Manual transcript saved.')
    } catch (saveError) {
      setManualTranscriptError(saveError instanceof Error ? saveError.message : 'The manual transcript could not be saved.')
    } finally {
      setIsUploading('')
    }
  }

  async function removeContentTranscript() {
    if (!activeContentEditor || !contentDraft) return
    const module = course.modules[activeContentEditor.moduleIndex]
    setIsUploading('transcript')
    setTranscriptUploadError('')
    try {
      if (editingId && module?._id && contentDraft._id) {
        const result = await adminCourseRequest(
          `/admin/courses/${encodeURIComponent(editingId)}/modules/${encodeURIComponent(module._id)}/lessons/${encodeURIComponent(contentDraft._id)}/media/transcript`,
          onLogout,
          {
            method: 'DELETE',
            body: { lesson: contentDraft, language: videoVersionLanguage, kind: 'transcript' },
          },
        )
        if (result.cleanupWarning) setTranscriptUploadError('Transcript and subtitles removed, but a media file could not be removed from Cloudinary.')
      }
      setContentDraft((current) => updateCourseVideoLanguageVersion(
        current,
        videoVersionLanguage,
        {
          transcriptUrl: '',
          transcriptPublicId: '',
          transcriptFileName: '',
          transcriptFormat: '',
          transcriptBytes: 0,
          transcriptSource: '',
          transcriptText: '',
          transcriptCues: [],
          transcriptStored: false,
          subtitleUrl: '',
          subtitlePublicId: '',
          subtitleFileName: '',
          subtitleFormat: '',
          subtitleBytes: 0,
          subtitleCues: [],
          subtitleStored: false,
        },
      ))
      setManualTranscriptText('')
      setManualTranscriptTexts((current) => ({ ...current, [videoVersionLanguage]: '' }))
      setManualTranscriptStatus('')
      setManualTranscriptError('')
    } catch (transcriptError) {
      setTranscriptUploadError(transcriptError instanceof Error ? transcriptError.message : 'The transcript could not be removed.')
    } finally {
      setIsUploading('')
    }
  }

  async function uploadContentResource(event) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file || !activeContentEditor) return
    setIsUploading('resource')
    setPanelError('')
    try {
      const result = await uploadCourseMedia(file, 'resource', course.modules[activeContentEditor.moduleIndex])
      setContentDraft((current) => ({
        ...current,
        resources: [...current.resources, { _localId: localKey(), title: file.name, url: result.url, publicId: result.publicId, resourceType: result.resourceType, format: result.format, bytes: result.bytes }],
      }))
    } catch (uploadError) {
      setPanelError(uploadError instanceof Error ? uploadError.message : 'The resource could not be uploaded.')
    } finally {
      setIsUploading('')
      setUploadProgress(0)
    }
  }

  async function uploadThumbnail(event) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file) return
    const supportedImageExtensions = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif'])
    const extension = file.name.split('.').pop()?.toLowerCase()
    if (!file.type.startsWith('image/') && !supportedImageExtensions.has(extension)) {
      setError('Choose a JPG, PNG, WebP, GIF, or AVIF image.')
      return
    }
    if (file.size > 10 * 1024 * 1024) {
      setError('Choose an image up to 10 MB.')
      return
    }
    if (thumbnailPreviewUrl.current) URL.revokeObjectURL(thumbnailPreviewUrl.current)
    thumbnailPreviewUrl.current = URL.createObjectURL(file)
    setThumbnailPreview(thumbnailPreviewUrl.current)
    setIsUploading('thumbnail')
    setError('')
    try {
      const result = await uploadAsset(file, 'image')
      setCourse((current) => ({ ...current, thumbnailUrl: result.url, thumbnailPublicId: result.publicId }))
      if (result.publicId) pendingAssets.current.push({ publicId: result.publicId, resourceType: 'image' })
    } catch (uploadError) {
      setError(uploadError instanceof Error ? uploadError.message : 'The thumbnail could not be uploaded.')
    } finally {
      if (thumbnailPreviewUrl.current) URL.revokeObjectURL(thumbnailPreviewUrl.current)
      thumbnailPreviewUrl.current = ''
      setThumbnailPreview('')
      setIsUploading('')
    }
  }

  async function uploadLessonVideo(fileOrEvent) {
    const file = typeof File !== 'undefined' && fileOrEvent instanceof File
      ? fileOrEvent
      : fileOrEvent.currentTarget.files?.[0]
    if (fileOrEvent.currentTarget) fileOrEvent.currentTarget.value = ''
    if (!file) return
    const operation = startVideoUpload()
    if (!operation) return
    const finishAuthOperation = beginAuthSessionOperation()
    setIsUploading('video')
    setPanelError('')
    setVideoUploadStatus('Preparing secure video upload…')
    setVideoUploadMetrics({
      uploadedBytes: 0,
      totalBytes: file.size,
      currentChunk: 0,
      totalChunks: 0,
      bytesPerSecond: 0,
      remainingSeconds: null,
      verificationMs: 0,
      completed: false,
    })
    try {
      const result = await uploadCourseMedia(
        file,
        'video',
        course.modules[lessonTarget?.moduleIndex],
        lessonDraft._id,
        operation,
      )
      setLessonDraft((current) => ({ ...current, videoUrl: result.url, videoPublicId: result.publicId, videoFormat: result.format, videoBytes: result.bytes, durationSeconds: result.duration ? Math.round(result.duration) : current.durationSeconds, videoStored: true }))
    } catch (uploadError) {
      const message = operation.cancelled
        ? 'Video upload cancelled. You can select the file again to retry.'
        : uploadError instanceof Error ? uploadError.message : 'The video could not be uploaded.'
      setVideoUploadStatus(operation.cancelled ? 'Video upload cancelled.' : '')
      setPanelError(message)
    } finally {
      if (activeVideoUploadRef.current === operation) activeVideoUploadRef.current = null
      setIsUploading('')
      setUploadProgress(0)
      finishAuthOperation()
    }
  }

  async function uploadLessonResource(event) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file) return
    setIsUploading('resource')
    setPanelError('')
    try {
      const result = await uploadCourseMedia(file, 'resource', course.modules[lessonTarget?.moduleIndex])
      setLessonDraft((current) => ({
        ...current,
        resources: [...current.resources, { _localId: localKey(), title: file.name, url: result.url, publicId: result.publicId, resourceType: result.resourceType, format: result.format, bytes: result.bytes }],
      }))
    } catch (uploadError) {
      setPanelError(uploadError instanceof Error ? uploadError.message : 'The resource could not be uploaded.')
    } finally {
      setIsUploading('')
      setUploadProgress(0)
    }
  }

  function openLessonEditor(moduleIndex, lessonIndex = -1) {
    const existing = lessonIndex >= 0 ? course.modules[moduleIndex].lessons[lessonIndex] : emptyLesson()
    setLessonTarget({ moduleIndex, lessonIndex })
    setLessonDraft({ ...existing, _id: existing._id || newMongoId(), resources: (existing.resources || []).map((resource) => ({ ...resource })) })
    setQuizTarget(null)
    setPanelError('')
  }

  function saveLesson(event) {
    event.preventDefault()
    if (!lessonTarget || !lessonDraft.title.trim()) return
    if (!lessonDraft.videoUrl?.trim() || !lessonDraft.videoPublicId) {
      setPanelError('Wait for the video upload to finish before saving this lesson.')
      return
    }
    setCourse((current) => ({
      ...current,
      modules: current.modules.map((module, moduleIndex) => {
        if (moduleIndex !== lessonTarget.moduleIndex) return module
        const lessons = [...module.lessons]
        const saved = { ...lessonDraft, title: lessonDraft.title.trim(), _localId: lessonDraft._localId || localKey() }
        if (lessonTarget.lessonIndex < 0) lessons.push(saved)
        else lessons[lessonTarget.lessonIndex] = saved
        return { ...module, lessons }
      }),
    }))
    setLessonTarget(null)
    setPanelError('')
  }

  function openQuizEditor(moduleIndex) {
    const existing = course.modules[moduleIndex].quiz || {
      title: `${course.modules[moduleIndex].title} Quiz`,
      passingPercentage: 70,
      maxAttempts: 3,
      timeLimitMinutes: 30,
      questions: [],
    }
    setQuizTarget({ moduleIndex })
    setQuizDraft({ ...existing, timeLimitMinutes: normalizeQuizDurationMinutes(existing.timeLimitMinutes), questions: existing.questions.map((question) => ({ ...question, _localId: question._localId || question._id || localKey(), options: [...question.options], correctOptionIndices: [...question.correctOptionIndices] })) })
    setLessonTarget(null)
    setPanelError('')
  }

  function saveQuiz() {
    if (!quizTarget) return
    const completeQuestions = quizDraft.questions.filter((question) => question.prompt.trim())
    if (!quizDraft.title.trim() || !completeQuestions.length || completeQuestions.some((question) => (
      question.options.some((option) => !option.trim()) || !question.correctOptionIndices.length ||
      question.correctOptionIndices.some((index) => !question.options[index]?.trim())
    ))) {
      setPanelError('Add a quiz title, at least one complete question, and select the correct answer for each question.')
      return
    }
    const savedQuiz = { ...quizDraft, questions: completeQuestions }
    setCourse((current) => ({
      ...current,
      modules: current.modules.map((module, index) => index === quizTarget.moduleIndex ? { ...module, quiz: savedQuiz } : module),
    }))
    setQuizTarget(null)
    setPanelError('')
  }

  function moveModule(fromIndex, toIndex) {
    if (toIndex < 0 || toIndex >= course.modules.length || fromIndex === toIndex) return
    setCourse((current) => {
      const modules = [...current.modules]
      const [moved] = modules.splice(fromIndex, 1)
      modules.splice(toIndex, 0, moved)
      return { ...current, modules }
    })
  }

  async function saveCourse(status) {
    const invalidAssignmentThreshold = course.assignments.some((assignment) => {
      const maximumMarks = Number(assignment.points)
      const passingMarks = Number(assignment.passingMarks)
      return !Number.isFinite(maximumMarks)
        || maximumMarks <= 0
        || !Number.isFinite(passingMarks)
        || passingMarks <= 0
        || passingMarks > maximumMarks
    })
    if (invalidAssignmentThreshold) {
      setError('Each course-level assignment needs passing marks above zero and no higher than its total marks.')
      return
    }
    setIsSaving(true)
    setError('')
    try {
      const payload = serializeCourse(course, status)
      const result = await adminCourseRequest(editingId ? `/admin/courses/${encodeURIComponent(editingId)}` : '/admin/courses', onLogout, {
        method: editingId ? 'PUT' : 'POST',
        body: payload,
      })
      const savedAssets = collectCourseAssets(payload)
      const savedAssetIds = new Set(savedAssets.map((asset) => asset.publicId))
      const cleanupAssets = [...originalAssets.current, ...pendingAssets.current]
        .filter((asset, index, assets) => !savedAssetIds.has(asset.publicId) && assets.findIndex((entry) => entry.publicId === asset.publicId) === index)
      const cleanupResults = await deleteMediaAssets(cleanupAssets)
      const cleanupWarning = cleanupResults.some((resultItem) => (
        resultItem.status === 'rejected' || resultItem.value?.shared
      ))
      originalAssets.current = savedAssets
      pendingAssets.current = []
      await loadCourses()
      const successMessage = result.message || (status === 'published' ? 'Course published.' : 'Course saved as draft.')
      backToList(cleanupWarning ? `${successMessage} Some media is still in use or could not be removed.` : successMessage)
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'The course could not be saved.')
    } finally {
      setIsSaving(false)
    }
  }

  async function toggleCourseStatus(courseToUpdate) {
    const status = courseToUpdate.status === 'published' ? 'draft' : 'published'
    setError('')
    setNotice('')
    try {
      const result = await adminCourseRequest(`/admin/courses/${encodeURIComponent(courseToUpdate._id)}/status`, onLogout, { method: 'PATCH', body: { status } })
      setNotice(result.message)
      await loadCourses()
    } catch (statusError) {
      setError(statusError instanceof Error ? statusError.message : 'The course status could not be changed.')
    }
  }

  async function deleteCourse(courseToDelete) {
    if (!courseToDelete?._id || courseToDelete.status !== 'draft') return
    const previousCourses = [...courses]
    const previousStats = { ...stats }
    setDeleteCandidate(null)
    setError('')
    setNotice('Deleting draft course…')
    setCourses((current) => current.filter((item) => item._id !== courseToDelete._id))
    setStats((current) => ({
      ...current,
      totalCourses: Math.max((Number(current.totalCourses) || 0) - 1, 0),
      draftCourses: Math.max((Number(current.draftCourses) || 0) - 1, 0),
    }))

    try {
      const result = await adminCourseRequest(`/admin/courses/${encodeURIComponent(courseToDelete._id)}`, onLogout, { method: 'DELETE' })
      setNotice('')
      const refreshed = await loadCourses()
      if (result.assetCleanupFailed) {
        setError('The course was deleted, but some associated Cloudinary files could not be removed.')
      } else if (refreshed) {
        setNotice(result.message || 'Draft course deleted.')
      }
    } catch (deleteError) {
      setCourses(previousCourses)
      setStats(previousStats)
      setError(deleteError instanceof Error ? deleteError.message : 'The draft course could not be deleted.')
      setNotice('')
    }
  }

  function renderCourseList() {
    return (
      <div className="ac-library">
        <div className="ac-page-heading">
          <div><p className="ac-eyebrow">COURSE MANAGEMENT</p><h1>Courses</h1><p>Build, organize, and publish courses for the LMS.</p></div>
          <div className="ac-page-heading__actions">
            <div className={`ac-cloudinary-status ac-cloudinary-status--${cloudinaryHealth}`} role="status">
              <span aria-hidden="true" />Cloudinary {cloudinaryHealth === 'checking' ? 'checking' : cloudinaryHealth}
              {cloudinaryHealth === 'unavailable' && <button type="button" onClick={checkCloudinaryHealth}>Retry</button>}
            </div>
            <button type="button" className="ac-button ac-button--gold ac-add-course" onClick={beginNewCourse}><span aria-hidden="true">＋</span> Add new course</button>
          </div>
        </div>
        <CourseStats stats={stats} />
        {notice && <p className="ac-success" role="status">{notice}</p>}
        {error && <p className="ac-inline-error" role="alert">{error}</p>}
        <section className="ac-library-section">
          <div className="ac-library-heading"><div><p className="ac-eyebrow">YOUR CATALOG</p><h2>All courses <span>{filteredCourses.length}</span></h2></div></div>
          <div className="ac-filters">
            <label className="ac-search"><span aria-hidden="true">⌕</span><input aria-label="Search courses" placeholder="Search courses..." value={search} onChange={(event) => setSearch(event.target.value)} /></label>
            <label className="ac-filter"><span>Category</span><select value={categoryFilter} onChange={(event) => setCategoryFilter(event.target.value)}><option value="all">All categories</option>{catalogCategories.map((category) => <option key={category}>{category}</option>)}</select></label>
            <label className="ac-filter"><span>Status</span><select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}><option value="all">All statuses</option><option value="published">Published</option><option value="draft">Draft</option><option value="archived">Archived</option></select></label>
          </div>
          {isLoading ? <div className="ac-empty-state"><span className="ac-spinner" />Loading courses...</div>
            : error && courses.length === 0 ? <div className="ac-empty-state"><span aria-hidden="true">!</span><strong>Courses could not be loaded</strong><p>Check that the server is available, then try again.</p><button type="button" className="ac-button ac-button--gold" onClick={loadCourses}>Retry</button></div>
            : filteredCourses.length === 0 ? <div className="ac-empty-state"><span aria-hidden="true">▤</span><strong>{courses.length ? 'No matching courses' : 'No courses yet'}</strong><p>{courses.length ? 'Try another search or filter.' : 'Create the first course for your catalog.'}</p>{!courses.length && <button type="button" className="ac-button ac-button--gold" onClick={beginNewCourse}>Add new course</button>}</div>
              : <div className="ac-course-grid">{filteredCourses.map((item) => <CourseCard key={item._id} course={item} onEdit={beginEdit} onPreview={openPreview} onToggleStatus={toggleCourseStatus} onDelete={() => setDeleteCandidate(item)} />)}</div>}
        </section>

        {deleteCandidate && (
          <div className="ac-delete-confirm-overlay" role="dialog" aria-modal="true" aria-labelledby="delete-course-title">
              <div className="ac-delete-confirm">
                <p className="ac-eyebrow">DELETE DRAFT</p>
                <h3 id="delete-course-title">Delete this course?</h3>
                <p>"{deleteCandidate.title || 'Untitled course'}" will be permanently removed. This action cannot be undone.</p>
                <div className="ac-delete-confirm__actions">
                  <button type="button" className="ac-button ac-button--outline" onClick={() => setDeleteCandidate(null)}>Cancel</button>
                  <button type="button" className="ac-button ac-button--gold" onClick={() => deleteCourse(deleteCandidate)}>Delete</button>
                </div>
              </div>
          </div>
        )}
      </div>
    )
  }

  function renderCategoryPicker() {
    const categoryMarks = {
      Python: 'Py',
      'Prompt Engineering': '✧',
      'Digital Marketing': '↗',
      'Full Stack Development': '⌘',
      'UI/UX Design': '◫',
    }
    return (
      <section className="ac-category-picker" aria-labelledby="ac-category-picker-title">
        <div className="ac-category-picker__heading"><p className="ac-eyebrow">NEW COURSE</p><h1 id="ac-category-picker-title">Which course are you adding?</h1><p>Choose a category to start building your course.</p></div>
        <div className="ac-category-picker__grid" role="group" aria-label="Course category">
          {courseCategories.map((category) => {
            const isEditing = categoryEditor?.mode === 'edit' && categoryEditor.original === category
            const isConfirmingDelete = categoryPendingDelete === category
            return (
              <article className={`ac-category-choice${selectedCourseCategory === category ? ' is-selected' : ''}`} key={category}>
                <button type="button" className="ac-category-choice__select" aria-pressed={selectedCourseCategory === category} onClick={() => setSelectedCourseCategory(category)}>
                  <span className="ac-category-choice__mark" aria-hidden="true">{categoryMarks[category] || '✦'}</span>
                  <span className="ac-category-choice__name">{category}</span>
                  <span className="ac-category-choice__radio" aria-hidden="true" />
                </button>
                <div className="ac-category-choice__controls">
                  <button type="button" className="ac-icon-button ac-icon-button--small" aria-label={`Edit ${category}`} onClick={() => startEditingCourseCategory(category)}>✎</button>
                  <button type="button" className="ac-icon-button ac-icon-button--small ac-icon-button--danger" aria-label={`Delete ${category}`} onClick={() => { setCategoryPendingDelete(category); setCategoryEditor(null); setCategoryManagerError('') }}>×</button>
                </div>
                {isEditing && <form className="ac-category-inline-form" onSubmit={saveCourseCategory}>
                  <label className="ac-field"><span>Edit course name</span><input autoFocus maxLength="80" value={categoryDraft} onChange={(event) => setCategoryDraft(event.target.value)} /></label>
                  {categoryManagerError && <p className="ac-inline-error" role="alert">{categoryManagerError}</p>}
                  <div><button type="button" className="ac-text-button" onClick={() => { setCategoryEditor(null); setCategoryManagerError('') }}>Cancel</button><button type="submit" className="ac-text-button">Save</button></div>
                </form>}
                {isConfirmingDelete && <div className="ac-category-delete-confirm"><span>Remove {category}?</span><button type="button" className="ac-text-button" onClick={() => setCategoryPendingDelete('')}>Cancel</button><button type="button" className="ac-text-button ac-text-button--danger" onClick={() => deleteCourseCategory(category)}>Delete</button></div>}
              </article>
            )
          })}
          {categoryEditor?.mode === 'add' ? <form className="ac-category-add-form" onSubmit={saveCourseCategory}>
            <span className="ac-category-choice__mark" aria-hidden="true">＋</span>
            <label className="ac-field"><span>Course name</span><input autoFocus maxLength="80" value={categoryDraft} onChange={(event) => setCategoryDraft(event.target.value)} placeholder="Enter a course name" /></label>
            {categoryManagerError && <p className="ac-inline-error" role="alert">{categoryManagerError}</p>}
            <div><button type="button" className="ac-text-button" onClick={() => { setCategoryEditor(null); setCategoryManagerError('') }}>Cancel</button><button type="submit" className="ac-button ac-button--gold">Save course</button></div>
          </form> : <button type="button" className="ac-category-add" onClick={startAddingCourseCategory}><span className="ac-category-choice__mark" aria-hidden="true">＋</span><span className="ac-category-choice__name">Add Course</span><span className="ac-category-add__hint">Enter a custom course name</span></button>}
        </div>
        <div className="ac-category-picker__actions">
          <button type="button" className="ac-button ac-button--outline" onClick={() => backToList()}>Cancel</button>
          <button type="button" className="ac-button ac-button--gold" disabled={!selectedCourseCategory} onClick={continueWithCourseCategory}>Continue to course details <span aria-hidden="true">→</span></button>
        </div>
      </section>
    )
  }

  function renderDetailsStep() {
    return (
      <form className="ac-details-step" ref={detailsForm} onSubmit={continueToContent}>
        <div className="ac-details-grid">
          <div className="ac-details-fields">
            <label className="ac-field"><span>Course title <b>*</b></span><input required maxLength="200" value={course.title} onChange={(event) => updateCourse('title', event.target.value)} placeholder="Full Stack Web Development" /></label>
            <label className="ac-field"><span>Short description <b>*</b></span><textarea required minLength="10" maxLength="1000" rows="3" value={course.description} onChange={(event) => updateCourse('description', event.target.value)} placeholder="A concise introduction shown in the course catalog." /></label>
            <label className="ac-field"><span>Detailed description</span><textarea maxLength="10000" rows="6" value={course.detailedDescription} onChange={(event) => updateCourse('detailedDescription', event.target.value)} placeholder="Describe the course, its audience, and what learners will build." /></label>
            <section className="ac-thumbnail-upload" aria-labelledby="ac-thumbnail-upload-title">
              <div>
                <h3 id="ac-thumbnail-upload-title">Course thumbnail</h3>
                <p>Choose an image up to 10 MB. It will appear on the course card and preview.</p>
              </div>
              <CoverImage className="ac-thumbnail-upload__preview" url={thumbnailPreview || course.thumbnailUrl} title={course.title} />
              <div className="ac-thumbnail-upload__actions">
                <label className={`ac-button ac-button--outline${isUploading === 'thumbnail' ? ' is-disabled' : ''}`} htmlFor="ac-course-thumbnail">
                  {isUploading === 'thumbnail' ? 'Uploading…' : course.thumbnailUrl ? 'Change thumbnail' : 'Upload thumbnail'}
                  <input
                    className="ac-thumbnail-upload__input"
                    id="ac-course-thumbnail"
                    type="file"
                    accept="image/*"
                    onChange={uploadThumbnail}
                    disabled={isUploading === 'thumbnail'}
                  />
                </label>
                {course.thumbnailUrl && (
                  <button
                    type="button"
                    className="ac-button ac-button--quiet ac-button--danger"
                    onClick={() => {
                      setCourse((current) => ({ ...current, thumbnailUrl: '', thumbnailPublicId: '' }))
                      setError('')
                    }}
                    disabled={isUploading === 'thumbnail'}
                  >
                    Remove thumbnail
                  </button>
                )}
              </div>
            </section>
            <label className="ac-field"><span>Difficulty level</span><select value={course.difficulty} onChange={(event) => updateCourse('difficulty', event.target.value)}>{Object.entries(difficultyLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
            <label className="ac-field"><span>Estimated duration (minutes)</span><input type="number" min="0" max="100000" value={course.estimatedDurationMinutes} onChange={(event) => updateCourse('estimatedDurationMinutes', event.target.value)} /></label>
            <label className="ac-field"><span>Learning objectives <small>One per line</small></span><textarea rows="4" value={course.learningObjectives.join('\n')} onChange={(event) => updateCourse('learningObjectives', event.target.value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean))} placeholder="Build responsive web interfaces\nUnderstand modern JavaScript" /></label>
            <label className="ac-field"><span>Prerequisites <small>One per line</small></span><textarea rows="3" value={course.prerequisites.join('\n')} onChange={(event) => updateCourse('prerequisites', event.target.value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean))} placeholder="Basic computer skills" /></label>
            <label className="ac-field"><span>Tags <small>One per line</small></span><textarea rows="3" value={course.tags.join('\n')} onChange={(event) => updateCourse('tags', event.target.value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean))} placeholder="data analysis\nartificial intelligence" /></label>
            <label className="ac-field"><span>Skills students will gain <small>One per line</small></span><textarea rows="3" value={course.skills.join('\n')} onChange={(event) => updateCourse('skills', event.target.value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean))} placeholder="Model evaluation\nData visualization" /></label>
            <label className="ac-field"><span>Practical benefits <small>One per line</small></span><textarea rows="3" value={course.practicalBenefits.join('\n')} onChange={(event) => updateCourse('practicalBenefits', event.target.value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean))} placeholder="Build and evaluate a practical project" /></label>
          </div>
        </div>
        {error && <p className="ac-inline-error" role="alert">{error}</p>}
        <div className="ac-builder-footer"><button type="button" className="ac-button ac-button--outline" onClick={cancelCourseDetails}>Cancel</button><button type="submit" className="ac-button ac-button--gold" disabled={isSaving}>{isSaving ? 'Creating course…' : <>Continue to content <span aria-hidden="true">→</span></>}</button></div>
      </form>
    )
  }

  function renderContentStep() {
    const attentionQuestionCount = Number(contentDraft?.attentionCheck?.questionsDuringVideo)
    const quizQuestions = quizQuestionLanguage === 'fr'
      ? contentDraft?.quiz?.questionsByLanguage?.fr || []
      : contentDraft?.quiz?.questions || []
    const selectedLanguageVersion = getCourseVideoLanguageVersion(contentDraft, videoVersionLanguage)
    const visibleAttentionQuestionEntries = contentDraft?.attentionCheck?.questionsByLanguage?.[attentionQuestionLanguage]
      ?.map((question, questionIndex) => ({ question, questionIndex }))
      || []
    const selectedQuestionCount = visibleAttentionQuestionEntries.filter(({ question }) => (
      isAttentionQuestionSelectedForLanguage(question, attentionQuestionLanguage)
    )).length
    const playbackQuestionCount = Number(contentDraft?.attentionCheck?.questionsDuringVideo)
    const isPlaybackSelectionLimitReached = Number.isInteger(playbackQuestionCount)
      && playbackQuestionCount > 0
      && selectedQuestionCount >= playbackQuestionCount
    const isAttentionQuestionCountValid = Number.isInteger(attentionQuestionCount)
      && attentionQuestionCount >= 1
      && attentionQuestionCount <= 100
    const updateDraft = (field, value) => setContentDraft((current) => ({ ...current, [field]: value }))
    const updateSelectedLanguageField = (field, value) => setContentDraft((current) => (
      updateCourseVideoLanguageVersion(current, videoVersionLanguage, { [field]: value })
    ))
    const selectVideoVersionLanguage = (language) => {
      setVideoVersionLanguage(language)
      setManualTranscriptText(
        manualTranscriptTexts[language]
          ?? formatManualTranscriptEditorValue(getCourseVideoLanguageVersion(contentDraft, language)),
      )
      setManualTranscriptError('')
      setManualTranscriptStatus('')
      setTranscriptUploadError('')
    }
    const updateQuiz = (field, value) => setContentDraft((current) => ({ ...current, quiz: { ...current.quiz, [field]: value } }))
    const updateQuizQuestions = (language, questions) => setContentDraft((current) => ({
      ...current,
      quiz: language === 'fr'
        ? {
          ...current.quiz,
          questionsByLanguage: { ...(current.quiz.questionsByLanguage || {}), fr: questions },
        }
        : { ...current.quiz, questions },
    }))
    const updateQuestion = (questionIndex, field, value) => setContentDraft((current) => ({
      ...current,
      quiz: {
        ...current.quiz,
        ...(quizQuestionLanguage === 'fr'
          ? {
            questionsByLanguage: {
              ...(current.quiz.questionsByLanguage || {}),
              fr: (current.quiz.questionsByLanguage?.fr || []).map((question, index) => (
                index === questionIndex ? { ...question, [field]: value } : question
              )),
            },
          }
          : {
            questions: (current.quiz.questions || []).map((question, index) => (
              index === questionIndex ? { ...question, [field]: value } : question
            )),
          }),
      },
    }))
    const addQuestion = () => updateQuizQuestions(quizQuestionLanguage, [...quizQuestions, emptyQuestion()])
    const updateAttentionCheck = (field, value) => setContentDraft((current) => ({
      ...current,
      attentionCheck: { ...current.attentionCheck, [field]: value },
    }))
    const updateAttentionQuestion = (questionIndex, field, value) => setContentDraft((current) => ({
      ...current,
      attentionCheck: {
        ...current.attentionCheck,
        questionsByLanguage: {
          ...current.attentionCheck.questionsByLanguage,
          [attentionQuestionLanguage]: current.attentionCheck.questionsByLanguage[attentionQuestionLanguage].map((question, index) => (
            index === questionIndex
              ? field === 'selectedForPlayback'
                ? updateAttentionQuestionPlaybackSelection(question, attentionQuestionLanguage, value)
                : field === 'type'
                  ? { ...question, [field]: value }
                  : updateAttentionQuestionVersion(question, attentionQuestionLanguage, field, value)
              : question
          )),
        },
      },
    }))
    const removeAttentionQuestion = (questionIndex) => setContentDraft((current) => ({
      ...current,
      attentionCheck: {
        ...current.attentionCheck,
        questionsByLanguage: {
          ...current.attentionCheck.questionsByLanguage,
          [attentionQuestionLanguage]: current.attentionCheck.questionsByLanguage[attentionQuestionLanguage]
            .filter((_, index) => index !== questionIndex),
        },
      },
    }))
    const addAttentionQuestion = () => updateAttentionCheck('questionsByLanguage', {
      ...contentDraft.attentionCheck.questionsByLanguage,
      [attentionQuestionLanguage]: [
        ...contentDraft.attentionCheck.questionsByLanguage[attentionQuestionLanguage],
        emptyAttentionQuestion(attentionQuestionLanguage),
      ],
    })
    const typeLabels = {
      'video-lesson': 'Video lesson',
      quiz: 'Quiz',
      assignment: 'Assignment',
      note: 'Learning resource',
    }

    return (
      <div className="ac-content-step">
        <div className="ac-content-intro">
          <div><p className="ac-eyebrow">COURSE BUILDER</p><h2>Course content</h2><p>Add modules, then arrange lessons and learning activities in the order students should see them.</p></div>
        </div>
        {contentItemSaveStatus && <p className="ac-success" role="status">{contentItemSaveStatus}</p>}
        {contentItemSaveError && <p className="ac-inline-error" role="alert">{contentItemSaveError}</p>}
        <section className="ac-modules-container" aria-label="Course modules">
          <div className="ac-modules-container__heading">
            <div><h3>Course modules</h3><p>Organize course material into expandable sections.</p></div>
            <button type="button" className="ac-button ac-button--gold" onClick={addModule} disabled={isSavingContentItem}><span aria-hidden="true">＋</span> Add Module</button>
          </div>
          {course.modules.length === 0 ? (
            <div className="ac-content-empty"><span aria-hidden="true">▤</span><h3>No modules yet</h3><p>Add a module to start building your course content.</p></div>
          ) : (
            <div className="ac-module-list">
              {course.modules.map((module, moduleIndex) => (
              <article
                className={`ac-module${contentDrag?.kind === 'module' && contentDrag.fromIndex === moduleIndex ? ' is-dragging' : ''}`}
                key={module._localId || module._id}
                onDragOver={(event) => { if (contentDrag?.kind === 'module') event.preventDefault() }}
                onDrop={(event) => {
                  event.preventDefault()
                  if (contentDrag?.kind === 'module') moveModule(contentDrag.fromIndex, moduleIndex)
                  setContentDrag(null)
                }}
              >
                <header className="ac-module__header">
                  <button type="button" className="ac-content-drag" draggable aria-label={`Reorder module ${module.title}`} onDragStart={() => setContentDrag({ kind: 'module', fromIndex: moduleIndex })} onDragEnd={() => setContentDrag(null)}>⠿</button>
                  <span className="ac-module__folder" aria-hidden="true">▰</span>
                  <label className="ac-module__title">
                    <span className="ac-sr-only">Module {moduleIndex + 1} title</span>
                    <input value={module.title} maxLength="200" onChange={(event) => updateModule(moduleIndex, 'title', event.target.value)} />
                    <small>{module.contentItems.length} {module.contentItems.length === 1 ? 'item' : 'items'}</small>
                  </label>
                  <button type="button" className="ac-icon-button ac-module__expand" aria-label={`${collapsedModules[module._localId] ? 'Expand' : 'Collapse'} ${module.title}`} aria-expanded={!collapsedModules[module._localId]} aria-controls={`module-body-${module._localId}`} onClick={() => setCollapsedModules((current) => ({ ...current, [module._localId]: !current[module._localId] }))}>{collapsedModules[module._localId] ? '⌄' : '⌃'}</button>
                  <button type="button" className="ac-icon-button ac-icon-button--danger" aria-label={`Delete ${module.title}`} onClick={() => {
                    setCourse((current) => ({ ...current, modules: current.modules.filter((_, index) => index !== moduleIndex) }))
                    setActiveContentEditor(null)
                    setContentDraft(null)
                  }}>×</button>
                </header>
                <div className="ac-module__body" id={`module-body-${module._localId}`} hidden={Boolean(collapsedModules[module._localId])}>
                  <label className="ac-field"><span>Module description</span><input value={module.description || ''} maxLength="2000" placeholder="What this module covers" onChange={(event) => updateModule(moduleIndex, 'description', event.target.value)} /></label>
                  {module.contentItems.length === 0 && <p className="ac-module-empty">No content in this module yet.</p>}
                  <div className="ac-content-item-list">
                    {module.contentItems.map((item, itemIndex) => (
                      <div
                        key={item._localId || item._id || `${item.type}-${itemIndex}`}
                        className={`ac-content-item${contentDrag?.kind === 'item' && contentDrag.moduleIndex === moduleIndex && contentDrag.fromIndex === itemIndex ? ' is-dragging' : ''}`}
                        onDragOver={(event) => { if (contentDrag?.kind === 'item' && contentDrag.moduleIndex === moduleIndex) event.preventDefault() }}
                        onDrop={(event) => {
                          event.preventDefault()
                          if (contentDrag?.kind === 'item' && contentDrag.moduleIndex === moduleIndex) moveContentItem(moduleIndex, contentDrag.fromIndex, itemIndex)
                          setContentDrag(null)
                        }}
                      >
                        <button type="button" className="ac-content-drag" draggable aria-label={`Reorder ${item.title}`} onDragStart={(event) => { event.stopPropagation(); setContentDrag({ kind: 'item', moduleIndex, fromIndex: itemIndex }) }} onDragEnd={() => setContentDrag(null)}>⠿</button>
                        <span className={`ac-content-type ac-content-type--${item.type}`} aria-hidden="true">{item.type === 'video-lesson' ? '▶' : item.type === 'quiz' ? '?' : item.type === 'assignment' ? '✓' : '▤'}</span>
                        <div className="ac-content-item__text"><strong>{item.title || typeLabels[item.type]}</strong><small>{typeLabels[item.type]}{item.type === 'video-lesson' && item.previewEnabled ? ' · Preview video' : ''}{item.type === 'quiz' ? ` · ${item.quiz?.questions?.length || 0} questions` : ''}</small></div>
                        <div className="ac-content-item__actions">
                          <button type="button" className="ac-icon-button ac-icon-button--small" aria-label={`Edit ${item.title}`} onClick={() => openContentEditor(moduleIndex, item.type, itemIndex)} disabled={isSavingContentItem}>✎</button>
                          <button type="button" className="ac-icon-button ac-icon-button--small ac-icon-button--danger" aria-label={`Delete ${item.title}`} onClick={() => deleteContentItem(moduleIndex, itemIndex)} disabled={isSavingContentItem}>×</button>
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="ac-add-content-actions" aria-label={`Add content to ${module.title}`}>
                    {Object.entries(typeLabels).map(([type, label]) => <button type="button" className="ac-button ac-button--outline" key={type} onClick={() => openContentEditor(moduleIndex, type)} disabled={isSavingContentItem}>＋ {type === 'video-lesson' ? 'Add Video' : `Add ${label}`}</button>)}
                  </div>
                  {activeContentEditor?.moduleIndex === moduleIndex && contentDraft && (
                    <form className="ac-content-editor" onSubmit={saveContentItem}>
                      <label className="ac-field"><span>Title <b>*</b></span><input autoFocus required maxLength="200" value={contentDraft.title} onChange={(event) => updateDraft('title', event.target.value)} /></label>
                      {contentDraft.type !== 'note' && (
                        <label className="ac-ai-quiz__types">
                          <input
                            type="checkbox"
                            checked={contentDraft.requiredForCertificate !== false}
                            onChange={(event) => updateDraft('requiredForCertificate', event.target.checked)}
                          />
                          Required to earn the course certificate
                        </label>
                      )}
                      {contentDraft.type === 'video-lesson' && <>
                        <label className="ac-field"><span>Lesson description</span><textarea rows="3" maxLength="10000" value={contentDraft.description || ''} onChange={(event) => updateDraft('description', event.target.value)} placeholder="Briefly describe this lesson." /></label>
                        <label className="ac-field"><span>Lesson content</span><textarea rows="4" maxLength="20000" value={contentDraft.content || ''} onChange={(event) => updateDraft('content', event.target.value)} placeholder="Add the lesson text used to teach or explain this video." /></label>
                        <label className="ac-field">
                          <span>Video language</span>
                          <select
                            value={videoVersionLanguage}
                            disabled={Boolean(isUploading)}
                            onChange={(event) => selectVideoVersionLanguage(event.target.value)}
                          >
                            <option value="en">English</option>
                            <option value="fr">French</option>
                          </select>
                        </label>
                        <label className="ac-resource-add ac-content-upload"><span aria-hidden="true">↑</span>{isUploading === 'video' ? `Uploading ${videoLanguageLabels[videoVersionLanguage]} video · ${uploadProgress}%` : selectedLanguageVersion.videoPublicId ? `Replace ${videoLanguageLabels[videoVersionLanguage]} video` : `Upload ${videoLanguageLabels[videoVersionLanguage]} video`}<input type="file" accept="video/mp4,video/quicktime,video/webm,video/x-msvideo,video/x-matroska,video/ogg,.m4v,.mkv,.avi,.ogv" onChange={uploadContentVideo} disabled={Boolean(isUploading)} /></label>
                        {isUploading === 'video' && <>
                          <progress className="ac-content-progress" max="100" value={uploadProgress} aria-label={`Video upload ${uploadProgress}%`} />
                          <small className="ac-content-uploaded">{videoUploadStatus}</small>
                          <small className="ac-content-uploaded">
                            {formatUploadBytes(videoUploadMetrics?.uploadedBytes)} / {formatUploadBytes(videoUploadMetrics?.totalBytes)}
                            {videoUploadMetrics?.totalChunks
                              ? ` · Chunk ${videoUploadMetrics.currentChunk || 1} of ${videoUploadMetrics.totalChunks}`
                              : ''}
                          </small>
                          <small className="ac-content-uploaded">
                            Speed: {videoUploadMetrics?.bytesPerSecond > 0
                              ? `${(videoUploadMetrics.bytesPerSecond / (1024 * 1024)).toFixed(2)} MB/s`
                              : 'Measuring…'}
                            {Number.isFinite(videoUploadMetrics?.remainingSeconds)
                              ? ` · Approx. ${formatUploadDuration(videoUploadMetrics.remainingSeconds * 1000)} remaining`
                              : ''}
                          </small>
                          <button
                            type="button"
                            className="ac-text-button"
                            onClick={cancelVideoUpload}
                            disabled={videoUploadStatus.startsWith('Verifying')}
                          >
                            {videoUploadStatus.startsWith('Verifying') ? 'Verifying video…' : 'Cancel upload'}
                          </button>
                        </>}
                        {videoUploadMetrics?.completed && <small className="ac-content-uploaded">
                          Transfer {formatUploadDuration(videoUploadMetrics.transferMs)}
                          {' · '}Cloudinary response {formatUploadDuration(videoUploadMetrics.cloudinaryWaitMs)}
                          {' · '}Django verification {formatUploadDuration(videoUploadMetrics.verificationMs)}
                        </small>}
                        <small className="ac-content-uploaded">
                          {videoLanguageLabels[videoVersionLanguage]} video: {selectedLanguageVersion.videoStored ? 'Uploaded' : selectedLanguageVersion.videoPublicId ? 'Pending course save' : 'Not uploaded'}
                          {selectedLanguageVersion.videoFileName ? ` · ${selectedLanguageVersion.videoFileName}` : ''}
                        </small>
                        {contentDraft.videoUrl && contentDraft.videoPublicId && (
                          <label className="ac-ai-quiz__types">
                            <input
                              type="checkbox"
                              checked={contentDraft.previewEnabled === true}
                              onChange={(event) => updateDraft('previewEnabled', event.target.checked)}
                            />
                            Preview Video for Hustlers awaiting approval
                            <small>Uses this existing course video. Preview playback does not count toward course progress.</small>
                          </label>
                        )}
                        <label className="ac-field">
                          <span>Transcript video start offset (seconds)</span>
                          <input
                            type="number"
                            min="-43200"
                            max="43200"
                            step="0.001"
                            value={selectedLanguageVersion.transcriptStartOffsetSeconds ?? 0}
                            onChange={(event) => updateSelectedLanguageField('transcriptStartOffsetSeconds', event.target.value)}
                          />
                            <small>Use this when transcript or subtitle timestamps start later or earlier than the selected video.</small>
                        </label>
                        <label className="ac-resource-add ac-content-upload">
                          <span aria-hidden="true">↑</span>
                          {isUploading === 'transcript'
                            ? `Uploading ${videoLanguageLabels[videoVersionLanguage]} transcript & subtitles · ${uploadProgress}%`
                            : selectedLanguageVersion.transcriptPublicId
                              ? `Replace ${videoLanguageLabels[videoVersionLanguage]} transcript & subtitles (SRT/VTT)`
                              : `Upload ${videoLanguageLabels[videoVersionLanguage]} transcript & subtitles (SRT/VTT)`}
                          <input
                            type="file"
                            accept=".srt,.vtt"
                            onChange={uploadContentTranscript}
                            disabled={Boolean(isUploading)}
                          />
                        </label>
                        {isUploading === 'transcript' && <><progress className="ac-content-progress" max="100" value={uploadProgress} aria-label={`Transcript and subtitle upload ${uploadProgress}%`} /><small className="ac-content-uploaded">{uploadProgress >= 100 ? 'Saving transcript and subtitles to the lesson…' : `Uploading to server · ${uploadProgress}%`}</small></>}
                        {transcriptUploadError && <p className="ac-inline-error" role="alert">{transcriptUploadError}</p>}
                        {selectedLanguageVersion.transcriptStored || selectedLanguageVersion.transcriptCues?.length > 0 ? (
                          <div className="ac-resource-heading">
                            <small className="ac-content-uploaded">
                              {selectedLanguageVersion.transcriptSource === 'manual'
                                ? 'Manual transcript: Saved'
                                : `${videoLanguageLabels[videoVersionLanguage]} transcript & subtitles (SRT/VTT): ${selectedLanguageVersion.transcriptStored ? 'Uploaded' : 'Not uploaded'}`}
                              {selectedLanguageVersion.transcriptSource !== 'manual' && selectedLanguageVersion.transcriptFileName ? ` · ${selectedLanguageVersion.transcriptFileName}` : ''}
                              {selectedLanguageVersion.transcriptCues?.length ? ` · ${selectedLanguageVersion.transcriptCues.length} cues` : ''}
                            </small>
                            <button
                              type="button"
                              className="ac-text-button ac-text-button--danger"
                              disabled={Boolean(isUploading)}
                              onClick={removeContentTranscript}
                            >
                              Remove transcript & subtitles
                            </button>
                          </div>
                        ) : <small className="ac-content-uploaded">{videoLanguageLabels[videoVersionLanguage]} transcript & subtitles (SRT/VTT): Not uploaded</small>}
                        <button
                          type="button"
                          className="ac-text-button"
                          disabled={Boolean(isUploading)}
                          onClick={() => {
                            if (manualTranscriptEditorOpen) {
                              setManualTranscriptEditorOpen(false)
                            } else {
                              setManualTranscriptText(
                                manualTranscriptTexts[videoVersionLanguage]
                                  ?? formatManualTranscriptEditorValue(selectedLanguageVersion),
                              )
                              setTranscriptUploadError('')
                              setManualTranscriptError('')
                              setManualTranscriptStatus('')
                              setManualTranscriptEditorOpen(true)
                            }
                          }}
                        >
                          {manualTranscriptEditorOpen
                            ? 'Close Manual Transcript Editor'
                            : selectedLanguageVersion.transcriptSource === 'manual'
                              ? 'Edit Manual Transcript'
                              : 'Add Transcript Manually'}
                        </button>
                        {manualTranscriptEditorOpen && (
                          <section className="ac-ai-quiz" aria-labelledby="ac-manual-transcript-title">
                            <h5 id="ac-manual-transcript-title">Manual transcript</h5>
                            <p className="ac-manual-quiz-help">
                              Use timestamped SRT cues for synchronized highlighting. Correct individual cue times here if they drift; use the offset above only when all cues share the same shift.
                            </p>
                            <label className="ac-field">
                              <span>Transcript text</span>
                              <textarea
                                rows={12}
                                value={manualTranscriptText}
                                onChange={(event) => {
                                  setManualTranscriptText(event.target.value)
                                  setManualTranscriptTexts((current) => ({
                                    ...current,
                                    [videoVersionLanguage]: event.target.value,
                                  }))
                                  setManualTranscriptError('')
                                  setManualTranscriptStatus('')
                                }}
                                placeholder="Paste plain text or timestamped SRT. Use one cue per sentence with accurate start and end times."
                                aria-label="Manual transcript text"
                                disabled={Boolean(isUploading)}
                              />
                            </label>
                            {manualTranscriptError && <p className="ac-inline-error" role="alert">{manualTranscriptError}</p>}
                            {manualTranscriptStatus && <p className="ac-success" role="status">{manualTranscriptStatus}</p>}
                            <div className="ac-panel-actions">
                              <button
                                type="button"
                                className="ac-button ac-button--gold"
                                onClick={saveManualTranscript}
                                disabled={Boolean(isUploading) || !manualTranscriptText.trim()}
                              >
                                {isUploading === 'manual-transcript' ? 'Saving transcript…' : 'Save Manual Transcript'}
                              </button>
                            </div>
                          </section>
                        )}
                        <section className="ac-ai-quiz" aria-labelledby="ac-attention-check-title">
                          <h5 id="ac-attention-check-title">Video Attention Check</h5>
                          <p className="ac-manual-quiz-help">Optionally pause this video at random intervals and ask one of these questions.</p>
                          <label className="ac-ai-quiz__types">
                            <input
                              type="checkbox"
                              checked={contentDraft.attentionCheck.enabled}
                              onChange={(event) => updateAttentionCheck('enabled', event.target.checked)}
                            />
                            Enable attention checks for this lesson
                          </label>
                          {contentDraft.attentionCheck.enabled && (
                            <label className="ac-field"><span>Number of questions during the video</span><input type="number" min="1" max="100" step="1" value={contentDraft.attentionCheck.questionsDuringVideo} onChange={(event) => updateAttentionCheck('questionsDuringVideo', event.target.value)} /></label>
                          )}
                          <div className="ac-form-columns">
                            <label className="ac-field"><span>Minimum interval (seconds)</span><input type="number" min="10" max="7200" step="1" value={contentDraft.attentionCheck.minIntervalSeconds} onChange={(event) => updateAttentionCheck('minIntervalSeconds', event.target.value)} /></label>
                            <label className="ac-field"><span>Maximum interval (seconds)</span><input type="number" min="10" max="7200" step="1" value={contentDraft.attentionCheck.maxIntervalSeconds} onChange={(event) => updateAttentionCheck('maxIntervalSeconds', event.target.value)} /></label>
                          </div>
                          <p className="ac-manual-quiz-help">AI questions use this lesson’s title, description, and lesson content.</p>
                          <label className="ac-field"><span>Question language</span><select value={attentionQuestionLanguage} onChange={(event) => setAttentionQuestionLanguage(event.target.value)}><option value="en">English</option><option value="fr">French</option></select></label>
                          <div className="ac-form-columns">
                            <label className="ac-field"><span>Difficulty</span><select value={aiDifficulty} onChange={(event) => setAiDifficulty(event.target.value)}>{Object.entries(difficultyLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
                          </div>
                          <div className="ac-ai-quiz__types"><span>Question types</span>{[['multiple-choice', 'MCQ'], ['multiple-select', 'Multiple select'], ['true-false', 'True / False']].map(([value, label]) => <label key={value}><input type="checkbox" checked={aiQuestionTypes.includes(value)} onChange={(event) => setAiQuestionTypes((current) => event.target.checked ? [...current, value] : current.filter((type) => type !== value))} />{label}</label>)}</div>
                          <button type="button" className="ac-button ac-button--outline" disabled={isGeneratingQuiz || !isAttentionQuestionCountValid} onClick={generateAttentionQuestions}>{isGeneratingQuiz ? 'Generating…' : `Generate ${attentionQuestionCount} ${videoLanguageLabels[attentionQuestionLanguage]} question${attentionQuestionCount === 1 ? '' : 's'} with AI`}</button>
                          {quizGenerationStatus && <p className="ac-quiz-generation-status" role="status">{quizGenerationStatus}</p>}
                          <h5 className="ac-manual-quiz-heading">Questions (optional)</h5>
                          <p className="ac-manual-quiz-help">Choose exactly {contentDraft.attentionCheck.questionsDuringVideo} question{Number(contentDraft.attentionCheck.questionsDuringVideo) === 1 ? '' : 's'} for playback. Review generated questions or add and edit questions manually. Correct answers are not sent to students.</p>
                          <p className="ac-manual-quiz-help">Selected for playback: {selectedQuestionCount} / {contentDraft.attentionCheck.questionsDuringVideo}</p>
                          <div className="ac-quiz-question-list">
                            {visibleAttentionQuestionEntries.map(({ question, questionIndex }, visibleQuestionIndex) => {
                              const version = getAttentionQuestionVersion(question, attentionQuestionLanguage)
                              return (
                              <section className="ac-quiz-question" key={question._localId || question._id || questionIndex}>
                                <div className="ac-quiz-question__top"><strong>Question {visibleQuestionIndex + 1}</strong><button type="button" className="ac-icon-button ac-icon-button--small ac-icon-button--danger" aria-label={`Delete attention question ${visibleQuestionIndex + 1}`} onClick={() => removeAttentionQuestion(questionIndex)}>×</button></div>
                                <label className="ac-ai-quiz__types"><input type="checkbox" checked={isAttentionQuestionSelectedForLanguage(question, attentionQuestionLanguage)} disabled={!isAttentionQuestionSelectedForLanguage(question, attentionQuestionLanguage) && isPlaybackSelectionLimitReached} onChange={(event) => updateAttentionQuestion(questionIndex, 'selectedForPlayback', event.target.checked)} />Use this question during video playback</label>
                                <label className="ac-field"><span>Question type</span><select value={question.type} onChange={(event) => {
                                  const nextType = event.target.value
                                  const options = nextType === 'true-false'
                                    ? attentionQuestionLanguage === 'fr' ? ['Vrai', 'Faux'] : ['True', 'False']
                                    : version.options.length >= 2 ? version.options : ['', '']
                                  updateAttentionQuestion(questionIndex, 'type', nextType)
                                  updateAttentionQuestion(questionIndex, 'options', options)
                                  updateAttentionQuestion(questionIndex, 'correctOptionIndices', [0])
                                }}><option value="multiple-choice">MCQ</option><option value="multiple-select">Multiple select</option><option value="true-false">True / False</option></select></label>
                                <label className="ac-field"><span>{videoLanguageLabels[attentionQuestionLanguage]} question</span><textarea rows="2" maxLength="2000" value={version.prompt} onChange={(event) => updateAttentionQuestion(questionIndex, 'prompt', event.target.value)} /></label>
                                <div className="ac-answer-options"><span>Options and correct answer ({videoLanguageLabels[attentionQuestionLanguage]})</span>{version.options.map((option, optionIndex) => <label className="ac-answer-option" key={optionIndex}><input type={question.type === 'multiple-select' ? 'checkbox' : 'radio'} name={`attention-question-${question._localId || questionIndex}-${attentionQuestionLanguage}`} checked={version.correctOptionIndices.includes(optionIndex)} onChange={(event) => {
                                  const selected = question.type === 'multiple-select'
                                    ? event.target.checked ? [...version.correctOptionIndices, optionIndex] : version.correctOptionIndices.filter((selectedIndex) => selectedIndex !== optionIndex)
                                    : [optionIndex]
                                  updateAttentionQuestion(questionIndex, 'correctOptionIndices', selected)
                                }} /><input aria-label={`Attention question ${visibleQuestionIndex + 1}, ${videoLanguageLabels[attentionQuestionLanguage]} option ${optionIndex + 1}`} value={option} disabled={question.type === 'true-false'} onChange={(event) => updateAttentionQuestion(questionIndex, 'options', version.options.map((entry, index) => index === optionIndex ? event.target.value : entry))} /><button type="button" className="ac-icon-button ac-icon-button--small ac-icon-button--danger" disabled={question.type === 'true-false' || version.options.length <= 2} aria-label={`Remove option ${optionIndex + 1}`} onClick={() => {
                                  updateAttentionQuestion(questionIndex, 'options', version.options.filter((_, index) => index !== optionIndex))
                                  updateAttentionQuestion(questionIndex, 'correctOptionIndices', version.correctOptionIndices.filter((index) => index !== optionIndex).map((index) => index > optionIndex ? index - 1 : index))
                                }}>×</button></label>)}
                                  {question.type !== 'true-false' && <button type="button" className="ac-text-button" disabled={version.options.length >= 10} onClick={() => updateAttentionQuestion(questionIndex, 'options', [...version.options, ''])}>+ Add option</button>}
                                </div>
                                <label className="ac-field"><span>{videoLanguageLabels[attentionQuestionLanguage]} explanation</span><textarea rows="2" maxLength="2000" value={version.explanation} onChange={(event) => updateAttentionQuestion(questionIndex, 'explanation', event.target.value)} /></label>
                              </section>
                              )
                            })}
                          </div>
                          <button type="button" className="ac-button ac-button--outline" onClick={addAttentionQuestion}>+ Add attention question manually</button>
                        </section>
                      </>}
                      {contentDraft.type === 'assignment' && <>
                        <label className="ac-field"><span>Instructions</span><textarea rows="4" maxLength="10000" value={contentDraft.description} onChange={(event) => updateDraft('description', event.target.value)} /></label>
                        <div className="ac-form-columns">
                          <label className="ac-field"><span>Total marks</span><input type="number" min="1" max="100000" value={contentDraft.points} onChange={(event) => updateDraft('points', event.target.value)} /></label>
                          <label className="ac-field"><span>Passing marks</span><input type="number" min="1" max={contentDraft.points} step="any" value={contentDraft.passingMarks ?? ''} onChange={(event) => updateDraft('passingMarks', event.target.value)} /></label>
                        </div>
                        <section className="ac-ai-quiz" aria-label="Assignment marking rubric">
                          <h5>Marking rubric (optional)</h5>
                          <p className="ac-manual-quiz-help">Add criteria and maximum marks. The criterion marks must total the assignment points.</p>
                          {(contentDraft.rubric || []).map((criterion, criterionIndex) => (
                            <div className="ac-quiz-question" key={`rubric-${criterionIndex}`}>
                              <label className="ac-field"><span>Criterion</span><input maxLength="120" value={criterion.name} onChange={(event) => updateDraft('rubric', contentDraft.rubric.map((entry, index) => index === criterionIndex ? { ...entry, name: event.target.value } : entry))} /></label>
                              <label className="ac-field"><span>Maximum marks</span><input type="number" min="0.01" max={contentDraft.points} step="any" value={criterion.maximumMarks} onChange={(event) => updateDraft('rubric', contentDraft.rubric.map((entry, index) => index === criterionIndex ? { ...entry, maximumMarks: event.target.value } : entry))} /></label>
                              <label className="ac-field"><span>Criterion guidance</span><textarea rows="2" maxLength="1000" value={criterion.description || ''} onChange={(event) => updateDraft('rubric', contentDraft.rubric.map((entry, index) => index === criterionIndex ? { ...entry, description: event.target.value } : entry))} /></label>
                              <button type="button" className="ac-text-button ac-text-button--danger" onClick={() => updateDraft('rubric', contentDraft.rubric.filter((_, index) => index !== criterionIndex))}>Remove criterion</button>
                            </div>
                          ))}
                          <button type="button" className="ac-button ac-button--outline" disabled={(contentDraft.rubric || []).length >= 20} onClick={() => updateDraft('rubric', [...(contentDraft.rubric || []), { name: '', description: '', maximumMarks: '' }])}>+ Add rubric criterion</button>
                        </section>
                      </>}
                      {contentDraft.type === 'note' && <>
                        <label className="ac-field"><span>Learning resource details</span><textarea rows="5" maxLength="20000" value={contentDraft.content} onChange={(event) => updateDraft('content', event.target.value)} placeholder="Add reading notes or resource details for students." /></label>
                        <label className="ac-resource-add ac-content-upload"><span aria-hidden="true">＋</span>{isUploading === 'resource' ? 'Uploading file…' : 'Attach PDF or resource'}<input type="file" accept="application/pdf,image/png,image/jpeg,image/webp" onChange={uploadContentResource} disabled={Boolean(isUploading)} /></label>
                        {contentDraft.resources.length > 0 && <ul className="ac-resource-list">{contentDraft.resources.map((resource, index) => <li key={resource._localId || resource._id || index}><a href={resource.url} target="_blank" rel="noreferrer">{resource.title}</a><button type="button" className="ac-text-button ac-text-button--danger" onClick={() => updateDraft('resources', contentDraft.resources.filter((_, resourceIndex) => resourceIndex !== index))}>Remove</button></li>)}</ul>}
                      </>}
                      {contentDraft.type === 'quiz' && <>
                        <div className="ac-quiz-settings"><label className="ac-field"><span>Passing %</span><input type="number" min="1" max="100" value={contentDraft.quiz.passingPercentage} onChange={(event) => updateQuiz('passingPercentage', event.target.value)} /></label><label className="ac-field"><span>Attempts</span><input type="number" min="1" max="20" value={contentDraft.quiz.maxAttempts} onChange={(event) => updateQuiz('maxAttempts', event.target.value)} /></label><label className="ac-field"><span>Time (min)</span><input type="number" min="1" max="600" value={contentDraft.quiz.timeLimitMinutes} onChange={(event) => updateQuiz('timeLimitMinutes', event.target.value)} /></label></div>
                        <section className="ac-ai-quiz">
                          <h5>AI Generate Quiz</h5>
                          <label className="ac-field"><span>Lesson content for question generation</span><textarea rows="3" maxLength="20000" value={aiLessonContent} onChange={(event) => setAiLessonContent(event.target.value)} placeholder="Paste or edit lesson content for the AI to use." /></label>
                          <label className="ac-field"><span>Question Language</span><select value={quizQuestionLanguage} onChange={(event) => setQuizQuestionLanguage(event.target.value)}><option value="en">English</option><option value="fr">French</option></select></label>
                          <div className="ac-form-columns"><label className="ac-field"><span>Questions</span><input type="number" min="1" max="20" value={quizQuestionCounts[quizQuestionLanguage]} onChange={(event) => setQuizQuestionCounts((current) => ({ ...current, [quizQuestionLanguage]: event.target.value }))} /></label><label className="ac-field"><span>Difficulty</span><select value={aiDifficulty} onChange={(event) => setAiDifficulty(event.target.value)}>{Object.entries(difficultyLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label></div>
                          <div className="ac-ai-quiz__types"><span>Question types</span>{[['multiple-choice', 'MCQ'], ['multiple-select', 'Multiple select'], ['true-false', 'True / False']].map(([value, label]) => <label key={value}><input type="checkbox" checked={aiQuestionTypes.includes(value)} onChange={(event) => setAiQuestionTypes((current) => event.target.checked ? [...current, value] : current.filter((type) => type !== value))} />{label}</label>)}</div>
                          <button type="button" className="ac-button ac-button--outline" disabled={isGeneratingQuiz} onClick={generateQuizQuestions}>{isGeneratingQuiz ? 'Generating…' : 'Generate questions'}</button>
                          {quizGenerationStatus && <p className="ac-quiz-generation-status" role="status">{quizGenerationStatus}</p>}
                        </section>
                        <h5 className="ac-manual-quiz-heading">Manual questions (optional)</h5>
                        <p className="ac-manual-quiz-help">Generate questions above or add them manually. Review and edit any questions before saving; the quiz needs at least one valid question.</p>
                        <div className="ac-quiz-question-list">
                          {quizQuestions.map((question, questionIndex) => (
                            <section className="ac-quiz-question" key={question._localId || question._id || questionIndex}>
                              <div className="ac-quiz-question__top"><strong>{videoLanguageLabels[quizQuestionLanguage]} question {questionIndex + 1}</strong><button type="button" className="ac-icon-button ac-icon-button--small ac-icon-button--danger" aria-label={`Delete ${videoLanguageLabels[quizQuestionLanguage]} question ${questionIndex + 1}`} onClick={() => updateQuizQuestions(quizQuestionLanguage, quizQuestions.filter((_, index) => index !== questionIndex))}>×</button></div>
                              <label className="ac-field"><span>Question type</span><select value={question.type} onChange={(event) => {
                                const nextType = event.target.value
                                const options = nextType === 'true-false'
                                  ? quizQuestionLanguage === 'fr' ? ['Vrai', 'Faux'] : ['True', 'False']
                                  : question.options.length >= 2 ? question.options : ['', '']
                                updateQuestion(questionIndex, 'type', nextType)
                                updateQuestion(questionIndex, 'options', options)
                                updateQuestion(questionIndex, 'correctOptionIndices', [0])
                              }}><option value="multiple-choice">MCQ</option><option value="multiple-select">Multiple select</option><option value="true-false">True / False</option></select></label>
                              <label className="ac-field"><span>{videoLanguageLabels[quizQuestionLanguage]} question</span><textarea rows="2" maxLength="2000" value={question.prompt} onChange={(event) => updateQuestion(questionIndex, 'prompt', event.target.value)} /></label>
                              <div className="ac-answer-options"><span>Options and correct answer ({videoLanguageLabels[quizQuestionLanguage]})</span>{question.options.map((option, optionIndex) => <label className="ac-answer-option" key={optionIndex}><input type={question.type === 'multiple-select' ? 'checkbox' : 'radio'} name={`content-question-${quizQuestionLanguage}-${question._localId || questionIndex}`} checked={question.correctOptionIndices.includes(optionIndex)} onChange={(event) => {
                                const selected = question.type === 'multiple-select'
                                  ? event.target.checked ? [...question.correctOptionIndices, optionIndex] : question.correctOptionIndices.filter((selectedIndex) => selectedIndex !== optionIndex)
                                  : [optionIndex]
                                updateQuestion(questionIndex, 'correctOptionIndices', selected)
                              }} /><input aria-label={`Option ${optionIndex + 1}`} value={option} disabled={question.type === 'true-false'} onChange={(event) => updateQuestion(questionIndex, 'options', question.options.map((entry, index) => index === optionIndex ? event.target.value : entry))} /><button type="button" className="ac-icon-button ac-icon-button--small ac-icon-button--danger" disabled={question.type === 'true-false' || question.options.length <= 2} aria-label={`Remove option ${optionIndex + 1}`} onClick={() => {
                                updateQuestion(questionIndex, 'options', question.options.filter((_, index) => index !== optionIndex))
                                updateQuestion(questionIndex, 'correctOptionIndices', question.correctOptionIndices.filter((index) => index !== optionIndex).map((index) => index > optionIndex ? index - 1 : index))
                              }}>×</button></label>)}
                                {question.type !== 'true-false' && <button type="button" className="ac-text-button" onClick={() => updateQuestion(questionIndex, 'options', [...question.options, ''])}>+ Add option</button>}
                              </div>
                              <label className="ac-field"><span>{videoLanguageLabels[quizQuestionLanguage]} explanation</span><textarea rows="2" maxLength="2000" value={question.explanation || ''} onChange={(event) => updateQuestion(questionIndex, 'explanation', event.target.value)} /></label>
                            </section>
                          ))}
                        </div>
                        <button type="button" className="ac-button ac-button--outline" onClick={addQuestion}>+ Add question manually</button>
                      </>}
                      {panelError && <p className="ac-inline-error" role="alert">{panelError}</p>}
                      <div className="ac-panel-actions"><button type="button" className="ac-button ac-button--outline" disabled={isSavingContentItem} onClick={() => { setActiveContentEditor(null); setContentDraft(null); setPanelError('') }}>Cancel</button><button type="submit" className="ac-button ac-button--gold" disabled={Boolean(isUploading) || isGeneratingQuiz || isSavingContentItem}>{isSavingContentItem ? 'Saving…' : 'Save item'}</button></div>
                    </form>
                  )}
                </div>
              </article>
              ))}
            </div>
          )}
        </section>
        {(course.assignments.length > 0 || course.quizzes.length > 0) && (
          <section className="ac-modules-container ac-legacy-activities" aria-label="Course-level activities">
            <div className="ac-modules-container__heading">
              <div><h3>Course-level activities</h3><p>These existing course activities remain separate from module content.</p></div>
            </div>
            {course.quizzes.map((quiz, index) => (
              <label className="ac-ai-quiz__types" key={quiz._id || `quiz-${index}`}>
                <input
                  type="checkbox"
                  checked={quiz.requiredForCertificate !== false}
                  onChange={(event) => updateCourse('quizzes', course.quizzes.map((entry, itemIndex) => (
                    itemIndex === index ? { ...entry, requiredForCertificate: event.target.checked } : entry
                  )))}
                />
                Quiz: {quiz.title || `Quiz ${index + 1}`} is required for the course certificate
              </label>
            ))}
            {course.assignments.map((assignment, index) => (
              <div className="ac-legacy-assignment-settings" key={assignment._id || `assignment-${index}`}>
                <label className="ac-ai-quiz__types">
                  <input
                    type="checkbox"
                    checked={assignment.requiredForCertificate !== false}
                    onChange={(event) => updateCourse('assignments', course.assignments.map((entry, itemIndex) => (
                      itemIndex === index ? { ...entry, requiredForCertificate: event.target.checked } : entry
                    )))}
                  />
                  Assignment: {assignment.title || `Assignment ${index + 1}`} is required for the course certificate
                </label>
                <div className="ac-form-columns">
                  <label className="ac-field">
                    <span>Total marks</span>
                    <input
                      type="number"
                      min="1"
                      max="100000"
                      value={assignment.points}
                      onChange={(event) => updateCourse('assignments', course.assignments.map((entry, itemIndex) => (
                        itemIndex === index ? { ...entry, points: event.target.value } : entry
                      )))}
                    />
                  </label>
                  <label className="ac-field">
                    <span>Passing marks</span>
                    <input
                      type="number"
                      min="1"
                      max={assignment.points}
                      step="any"
                      value={assignment.passingMarks ?? ''}
                      onChange={(event) => updateCourse('assignments', course.assignments.map((entry, itemIndex) => (
                        itemIndex === index ? { ...entry, passingMarks: event.target.value } : entry
                      )))}
                    />
                  </label>
                </div>
              </div>
            ))}
          </section>
        )}
        {error && <p className="ac-inline-error" role="alert">{error}</p>}
        <div className="ac-builder-footer">
          <button type="button" className="ac-button ac-button--outline" onClick={() => enterStep(1)}>← Back</button>
          <button type="button" className="ac-button ac-button--gold" onClick={() => enterStep(3)}>Continue <span aria-hidden="true">→</span></button>
        </div>
      </div>
    )
  }

  function renderSettingsStep() {
    return (
      <div className="ac-settings-step">
        <div className="ac-builder-intro"><p className="ac-eyebrow">STEP 03 · SETTINGS</p></div>
        <section className="ac-settings-panel">
          <div><span className="ac-settings-icon" aria-hidden="true">✓</span><div><h3>Course completion certificate</h3><p>Issue a certificate after all required course activities are completed, using the active Main Admin template.</p></div></div>
          <label className="ac-ai-quiz__types">
            <input
              type="checkbox"
              checked={course.generateCertificate !== false}
              onChange={(event) => updateCourse('generateCertificate', event.target.checked)}
            />
            Generate course completion certificate
          </label>
        </section>
        <section className="ac-settings-panel"><div><span className="ac-settings-icon" aria-hidden="true">◷</span><div><h3>Course visibility</h3><p>Only published courses are served to students.</p></div></div><label className="ac-field"><span>Save status</span><select value={course.status} onChange={(event) => updateCourse('status', event.target.value)}><option value="draft">Draft · Admins only</option><option value="published">Published · Available to students</option></select></label></section>
        <section className="ac-settings-panel"><div><span className="ac-settings-icon" aria-hidden="true">◉</span><div><h3>Course details</h3><p>{course.category} · {difficultyLabels[course.difficulty]} · {formatDuration(course.estimatedDurationMinutes)}</p></div></div><button type="button" className="ac-button ac-button--outline" onClick={() => enterStep(1)}>Edit details</button></section>
        {error && <p className="ac-inline-error" role="alert">{error}</p>}
        <div className="ac-builder-footer"><button type="button" className="ac-button ac-button--outline" onClick={() => enterStep(2)}>← Course content</button><button type="button" className="ac-button ac-button--gold" onClick={() => enterStep(4)}>Review course <span aria-hidden="true">→</span></button></div>
      </div>
    )
  }

  if (view === 'list') return <div className="admin-course-workspace">{renderCourseList()}</div>
  if (view === 'category') return <div className="admin-course-workspace">{renderCategoryPicker()}</div>
  if (view === 'preview') return <div className="admin-course-workspace"><PreviewContent course={course} onBack={() => previewFromList ? backToList() : setView('builder')} onEdit={() => { setView('builder'); setStep(1); setPreviewFromList(false) }} onSave={saveCourse} isSaving={isSaving} error={error} /></div>

  return (
    <div className="admin-course-workspace">
      <div className="ac-builder-title-row ac-builder-title-row--steps-only">
        <StepIndicator step={step} onStep={(nextStep) => nextStep <= step && enterStep(nextStep)} />
      </div>
      <section className={`ac-builder-surface${step === 2 ? ' ac-builder-surface--content' : ''}`}>
        {step === 1 ? renderDetailsStep() : step === 2 ? renderContentStep() : step === 3 ? renderSettingsStep() : <PreviewContent course={course} onBack={() => enterStep(3)} onEdit={() => enterStep(1)} onSave={saveCourse} isSaving={isSaving} error={error} />}
      </section>
    </div>
  )
}