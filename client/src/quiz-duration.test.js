import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DEFAULT_QUIZ_DURATION_MINUTES,
  formatQuizTimer,
  getQuizDeadlineMs,
  normalizeQuizDurationMinutes,
  remainingQuizSeconds,
} from './quiz-duration.js'

test('invalid or missing quiz durations use the 30-minute default', () => {
  for (const value of [undefined, null, '', 0, -1, 1.5, 601, 'invalid']) {
    assert.equal(normalizeQuizDurationMinutes(value), DEFAULT_QUIZ_DURATION_MINUTES)
  }
})

test('valid configured durations are preserved', () => {
  assert.equal(normalizeQuizDurationMinutes(45), 45)
  assert.equal(normalizeQuizDurationMinutes('12'), 12)
})

test('timer resumes from the saved server deadline and formats as MM:SS', () => {
  const attempt = {
    startedAt: '2026-12-06T09:00:00.000Z',
    deadlineAt: '2026-12-06T09:45:00.000Z',
    durationSeconds: 2700,
  }
  const deadline = getQuizDeadlineMs(attempt, { timeLimitMinutes: 30 })

  assert.equal(
    remainingQuizSeconds(deadline, Date.parse('2026-12-06T09:32:15.000Z')),
    765,
  )
  assert.equal(
    remainingQuizSeconds(deadline, Date.parse('2026-12-06T09:32:15.000Z'), 15000),
    750,
  )
  assert.equal(formatQuizTimer(1800), '30:00')
  assert.equal(formatQuizTimer(65), '01:05')
})

test('timer starts from the saved deadline and counts down to zero', () => {
  const startedAt = Date.parse('2026-12-06T09:00:00.000Z')
  const deadline = getQuizDeadlineMs({
    startedAt: '2026-12-06T09:00:00.000Z',
    durationSeconds: 120,
  }, { timeLimitMinutes: 30 })

  assert.equal(remainingQuizSeconds(deadline, startedAt), 120)
  assert.equal(remainingQuizSeconds(deadline, startedAt + 1000), 119)
  assert.equal(remainingQuizSeconds(deadline, deadline), 0)
})

test('legacy active attempts derive a fixed deadline from their start time', () => {
  const deadline = getQuizDeadlineMs(
    { startedAt: '2026-12-06T09:00:00.000Z', timeLimitMinutes: 12 },
    { timeLimitMinutes: 30 },
  )

  assert.equal(deadline, Date.parse('2026-12-06T09:12:00.000Z'))
})

test('legacy attempts use createdAt and reject duration values the server ignores', () => {
  const deadline = getQuizDeadlineMs(
    {
      createdAt: '2026-12-06T09:00:00.000Z',
      durationSeconds: 1,
      timeLimitMinutes: 12,
    },
    { timeLimitMinutes: 30 },
  )

  assert.equal(deadline, Date.parse('2026-12-06T09:12:00.000Z'))
})

test('invalid parseable-looking and impossible deadlines fall back to the saved start time', () => {
  for (const deadlineAt of ['0', '2026-02-31T09:00:00.000Z']) {
    const deadline = getQuizDeadlineMs({
      deadlineAt,
      startedAt: '2026-12-06T09:00:00.000Z',
      durationSeconds: 60,
    }, { timeLimitMinutes: 30 })

    assert.equal(deadline, Date.parse('2026-12-06T09:01:00.000Z'))
  }
})
