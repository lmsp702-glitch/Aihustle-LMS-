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

function parseQuizTimestamp(value) {
  if (typeof value !== 'string') return null
  let timestamp = value.trim()
  const parts = timestamp.match(
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/i,
  )
  if (!parts) return null
  const [, yearText, monthText, dayText, hourText, minuteText, secondText] = parts
  const year = Number(yearText)
  const month = Number(monthText)
  const day = Number(dayText)
  const hour = Number(hourText)
  const minute = Number(minuteText)
  const second = Number(secondText)
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  if (
    year < 1
    || month < 1
    || month > 12
    || day < 1
    || day > daysInMonth[month - 1]
    || hour > 23
    || minute > 59
    || second > 59
  ) {
    return null
  }
  timestamp = timestamp.replace(' ', 'T')
  if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(timestamp)) timestamp += 'Z'
  const parsed = Date.parse(timestamp)
  return Number.isFinite(parsed) ? parsed : null
}

export function getQuizDeadlineMs(attempt, quiz) {
  const savedDeadline = parseQuizTimestamp(attempt?.deadlineAt)
  if (savedDeadline !== null) return savedDeadline

  const startedAt = parseQuizTimestamp(attempt?.startedAt)
    ?? parseQuizTimestamp(attempt?.createdAt)
  if (startedAt === null) return null
  const durationSeconds = attempt?.durationSeconds
  const fallbackDuration = normalizeQuizDurationMinutes(
    attempt?.timeLimitMinutes ?? quiz?.timeLimitMinutes,
  ) * 60
  return startedAt + (
    Number.isInteger(durationSeconds)
    && durationSeconds >= 60
    && durationSeconds <= MAX_QUIZ_DURATION_MINUTES * 60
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
