import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getCourseActivityProgress } from './student-course-progress.js'

const activities = [
  { type: 'video-lesson', id: 'video-1' },
  { type: 'quiz', id: 'quiz-1' },
  { type: 'quiz', id: 'quiz-2' },
  { type: 'assignment', id: 'assignment-1' },
]

test('reports not started until any course activity has begun', () => {
  const progress = getCourseActivityProgress({
    activities,
    enrollment: {
      status: 'in-progress',
      completedLessonIds: [],
      startedLessonIds: [],
    },
  })

  assert.deepEqual(progress, {
    completedCount: 0,
    totalCount: 4,
    percentage: 0,
    status: 'not-started',
    lastActivity: null,
  })
})

test('updates progress and status from completed and in-progress course activity', () => {
  const progress = getCourseActivityProgress({
    activities,
    enrollment: {
      completedLessonIds: ['video-1'],
      startedLessonIds: ['video-1'],
      courseProgress: 0,
    },
    quizAttempts: [
      { quizId: 'quiz-1', status: 'submitted', passed: true, submittedAt: '2026-11-28T10:00:00Z' },
      { quizId: 'quiz-2', status: 'submitted', passed: false, submittedAt: '2026-11-28T11:00:00Z' },
    ],
    assignmentSubmissions: [
      { assignment_id: 'assignment-1', status: 'submitted', submittedAt: '2026-11-28T12:00:00Z' },
    ],
  })

  assert.equal(progress.completedCount, 3)
  assert.equal(progress.totalCount, 4)
  assert.equal(progress.percentage, 75)
  assert.equal(progress.status, 'in-progress')
  assert.equal(progress.lastActivity, '2026-11-28T12:00:00Z')
})

test('shows a started failed quiz as in progress without counting it as complete', () => {
  const progress = getCourseActivityProgress({
    activities: [{ type: 'quiz', id: 'quiz-1' }],
    enrollment: {},
    quizAttempts: [{ quizId: 'quiz-1', status: 'submitted', passed: false }],
  })

  assert.equal(progress.completedCount, 0)
  assert.equal(progress.percentage, 0)
  assert.equal(progress.status, 'in-progress')
})

test('shows an active quiz attempt as in progress before it is submitted', () => {
  const progress = getCourseActivityProgress({
    activities: [{ type: 'quiz', id: 'quiz-1' }],
    enrollment: {},
    quizAttempts: [{ quizId: 'quiz-1', status: 'started', startedAt: '2026-11-28T10:00:00Z' }],
  })

  assert.equal(progress.completedCount, 0)
  assert.equal(progress.totalCount, 1)
  assert.equal(progress.status, 'in-progress')
  assert.equal(progress.lastActivity, '2026-11-28T10:00:00Z')
})

test('marks a course completed only when every required activity is complete', () => {
  const progress = getCourseActivityProgress({
    activities: [
      { type: 'video-lesson', id: 'video-1' },
      { type: 'quiz', id: 'quiz-1' },
    ],
    enrollment: { completedLessonIds: ['video-1'] },
    quizAttempts: [{ quizId: 'quiz-1', status: 'submitted', passed: true }],
  })

  assert.equal(progress.percentage, 100)
  assert.equal(progress.status, 'completed')
})
