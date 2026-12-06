export const DEFAULT_QUIZ_DURATION_MINUTES = 30
export const MIN_QUIZ_DURATION_MINUTES = 1
export const MAX_QUIZ_DURATION_MINUTES = 600

export function normalizeQuizDurationMinutes(value) {
  if (typeof value === 'boolean') return DEFAULT_QUIZ_DURATION_MINUTES
  const duration = Number(value)
  if (
    !Number.isFinite(duration)
    || !Number.isInteger(duration)
    || duration < MIN_QUIZ_DURATION_MINUTES
    || duration > MAX_QUIZ_DURATION_MINUTES
  ) {
    return DEFAULT_QUIZ_DURATION_MINUTES
  }
  return duration
}

export function getQuizDeadlineMs(attempt, quiz) {
  const savedDeadline = Date.parse(attempt?.deadlineAt || '')
  if (Number.isFinite(savedDeadline)) return savedDeadline

  const startedAt = Date.parse(attempt?.startedAt || '')
  if (!Number.isFinite(startedAt)) return null
  const durationSeconds = Number(attempt?.durationSeconds)
  const fallbackDuration = normalizeQuizDurationMinutes(
    attempt?.timeLimitMinutes ?? quiz?.timeLimitMinutes,
  ) * 60
  return startedAt + (
    Number.isInteger(durationSeconds) && durationSeconds > 0
      ? durationSeconds
      : fallbackDuration
  ) * 1000
}

export function remainingQuizSeconds(deadlineMs, synchronizedServerNowMs, elapsedMonotonicMs = 0) {
  if (!Number.isFinite(deadlineMs) || !Number.isFinite(synchronizedServerNowMs)) return null
  return Math.max(0, Math.ceil(
    (deadlineMs - synchronizedServerNowMs - Math.max(0, elapsedMonotonicMs)) / 1000,
  ))
}

export function formatQuizTimer(seconds) {
  const safeSeconds = Math.max(0, Math.floor(Number(seconds) || 0))
  const minutes = Math.floor(safeSeconds / 60)
  const remainder = safeSeconds % 60
  return `${String(minutes).padStart(2, '0')}:${String(remainder).padStart(2, '0')}`
}
