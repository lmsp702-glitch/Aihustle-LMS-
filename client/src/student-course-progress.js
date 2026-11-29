function matchesId(values, id) {
  return values.some((value) => String(value) === String(id))
}

function isActivitySubmitted(attempts, id) {
  return attempts.some((attempt) => (
    String(attempt.quizId ?? attempt.quiz_id ?? '') === String(id)
    && attempt.status === 'submitted'
    && attempt.passed === true
  ))
}

function hasAssignmentSubmission(submissions, id) {
  return submissions.some((submission) => (
    String(submission.assignmentId ?? submission.assignment_id ?? '') === String(id)
  ))
}

function latestDate(values) {
  return values
    .filter(Boolean)
    .map((value) => ({ value, time: new Date(value).getTime() }))
    .filter((entry) => Number.isFinite(entry.time))
    .sort((left, right) => right.time - left.time)[0]?.value || null
}

export function getCourseActivityProgress({
  activities,
  enrollment,
  quizAttempts = [],
  assignmentSubmissions = [],
}) {
  const completedLessonIds = enrollment?.completedLessonIds || []
  const startedLessonIds = enrollment?.startedLessonIds || []
  const completedCount = activities.filter((activity) => {
    if (activity.type === 'video-lesson') {
      return matchesId(completedLessonIds, activity.id)
    }
    if (activity.type === 'quiz') {
      return isActivitySubmitted(quizAttempts, activity.id)
    }
    return activity.type === 'assignment'
      && hasAssignmentSubmission(assignmentSubmissions, activity.id)
  }).length
  const totalCount = activities.length
  const hasStartedVideo = activities.some((activity) => (
    activity.type === 'video-lesson'
    && (matchesId(startedLessonIds, activity.id) || matchesId(completedLessonIds, activity.id))
  ))
  const hasStartedQuiz = quizAttempts.some((attempt) => ['started', 'submitted'].includes(attempt.status))
  const hasStartedAssignment = assignmentSubmissions.length > 0
  const hasStarted = completedCount > 0 || hasStartedVideo || hasStartedQuiz || hasStartedAssignment
  const status = totalCount > 0 && completedCount === totalCount
    ? 'completed'
    : hasStarted ? 'in-progress' : 'not-started'
  const attemptDates = [
    ...quizAttempts.map((attempt) => (
      attempt.submittedAt || attempt.updatedAt || attempt.startedAt || attempt.createdAt
    )),
    ...assignmentSubmissions.map((submission) => (
      submission.reviewedAt || submission.submittedAt || submission.updatedAt || submission.createdAt
    )),
  ]

  return {
    completedCount,
    totalCount,
    percentage: totalCount ? Math.round((completedCount / totalCount) * 100) : 0,
    status,
    lastActivity: latestDate([
      ...attemptDates,
      ...(hasStartedVideo ? [enrollment?.updatedAt] : []),
    ]),
  }
}
