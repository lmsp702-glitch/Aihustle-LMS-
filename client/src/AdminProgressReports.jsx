import React, { useCallback, useEffect, useId, useState } from 'react'
import { API_BASE_URL } from './api-base-url.js'
import { fetchWithAuth } from './auth-session.js'
import {
  filterVideoAttentionResponsesForCourse,
  groupVideoAttentionResponses,
} from './video-attention-response-groups.js'
import './AdminProgressReports.css'

const STUDENT_PAGE_SIZE = 100

async function requestAdminJson(path, onLogout, signal, { method = 'GET', body: requestBody } = {}) {
  let auth
  try {
    const storedAuth = sessionStorage.getItem('lms.auth')
    auth = storedAuth ? JSON.parse(storedAuth) : null
  } catch {
    onLogout()
    throw new Error('Your admin session could not be verified. Sign in again.')
  }
  if (auth?.user?.role !== 'main_admin' || typeof auth.token !== 'string') {
    onLogout()
    throw new Error('Your admin session has expired. Sign in again.')
  }

  const response = await fetchWithAuth(`${API_BASE_URL}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${auth.token}`,
      ...(requestBody ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(requestBody ? { body: JSON.stringify(requestBody) } : {}),
    signal,
  }, API_BASE_URL, auth.token)
  const text = await response.text()
  let body
  try {
    body = text ? JSON.parse(text) : {}
  } catch {
    throw new Error('The server returned an invalid report response.')
  }
  if (response.status === 401 || response.status === 403) {
    onLogout()
    throw new Error(body.message || 'Your admin session has expired. Sign in again.')
  }
  if (!response.ok) throw new Error(body.message || 'The report could not be loaded.')
  return body
}

async function requestAdminFile(path, onLogout) {
  let auth
  try {
    const storedAuth = sessionStorage.getItem('lms.auth')
    auth = storedAuth ? JSON.parse(storedAuth) : null
  } catch {
    onLogout()
    throw new Error('Your admin session could not be verified. Sign in again.')
  }
  if (auth?.user?.role !== 'main_admin' || typeof auth.token !== 'string') {
    onLogout()
    throw new Error('Your admin session has expired. Sign in again.')
  }

  const response = await fetchWithAuth(`${API_BASE_URL}${path}`, {
    headers: { Authorization: `Bearer ${auth.token}` },
  }, API_BASE_URL, auth.token)
  if (response.status === 401 || response.status === 403) {
    let message
    try {
      message = (await response.json()).message
    } catch {
      message = ''
    }
    onLogout()
    throw new Error(message || 'Your admin session has expired. Sign in again.')
  }
  if (!response.ok) {
    let message
    try {
      message = (await response.json()).message
    } catch {
      message = ''
    }
    throw new Error(message || 'The file could not be loaded.')
  }
  return response.blob()
}

function formatDate(value) {
  if (!value) return 'Date unavailable'
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? 'Date unavailable'
    : new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date)
}

function formatDuration(seconds) {
  if (!Number.isFinite(seconds)) return 'Not tracked'
  if (seconds < 60) return `${Math.round(seconds)} sec`
  const minutes = Math.floor(seconds / 60)
  const remainder = Math.round(seconds % 60)
  return remainder ? `${minutes} min ${remainder} sec` : `${minutes} min`
}

function formatMarks(obtained, maximum) {
  if (!Number.isFinite(obtained) || !Number.isFinite(maximum)) return 'Not recorded'
  return `${obtained} / ${maximum}`
}

function formatMarkSummary(summary) {
  if (!summary) return 'Not recorded'
  const marks = formatMarks(summary.marksObtained, summary.maximumMarks)
  return Number.isFinite(summary.percentage) ? `${marks} · ${summary.percentage}%` : marks
}

function formatEvaluationStatus(value) {
  if (value === 'evaluated') return 'Evaluated'
  if (value === 're_evaluation_required') return 'Re-evaluation Required'
  if (value === 'not_submitted') return 'Not submitted'
  return 'Pending'
}

function formatLessonStatus(value) {
  if (value === 'completed') return 'Completed'
  if (value === 'in_progress') return 'In progress'
  if (value === 'pending') return 'Pending'
  return 'Not started'
}

function formatCourseStatus(value) {
  if (value === 'completed') return 'Completed'
  if (value === 'in-progress' || value === 'in_progress') return 'In Progress'
  return 'Not Started'
}

function quizOptionText(option) {
  if (typeof option === 'string') return option
  return option?.text || option?.label || 'Option unavailable'
}

const REPORT_ICON_PATHS = {
  name: 'M20 21a8 8 0 0 0-16 0M12 13a4 4 0 1 0 0-8 4 4 0 0 0 0 8z',
  email: 'M4 6h16v12H4zM4 7l8 6 8-6',
  userId: 'M4 5h16v14H4zM8 10h3M8 14h8M15 9h1',
  activity: 'M12 8v4l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z',
  enrollments: 'M4 5.5A2.5 2.5 0 0 1 6.5 3H20v17H6.5A2.5 2.5 0 0 0 4 22zM4 5.5v16.5',
  completed: 'm5 12 4 4L19 6',
  inProgress: 'M12 8v4l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z',
  completion: 'M3 3v18h18M8 14l4-4 4 4 5-7',
  marks: 'm12 3 2.7 5.5 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.8 1-6.1-4.4-4.3 6.1-.9z',
}

function ReportIcon({ name }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" focusable="false">
      <path d={REPORT_ICON_PATHS[name]} />
    </svg>
  )
}

function getCourseLessons(course) {
  if (Array.isArray(course.lessons)) return course.lessons
  return [
    ...(course.completedLessons || []).map((lesson) => ({ ...lesson, status: 'completed' })),
    ...(course.pendingLessons || []).map((lesson) => ({ ...lesson, status: 'pending' })),
  ]
}

function getCourseCertificates(certificates, courseId) {
  if (courseId == null) return []
  return (certificates || []).filter((certificate) => (
    certificate.courseId != null && String(certificate.courseId) === String(courseId)
  ))
}

function getUnassignedCertificates(certificates, courses) {
  return (certificates || []).filter((certificate) => !courses.some((course) => (
    course.courseId != null
      && certificate.courseId != null
      && String(course.courseId) === String(certificate.courseId)
  )))
}

function CourseCertificateCard({ certificate, onView, onDownload }) {
  return (
    <article className="admin-progress-course-certificate">
      <div className="admin-progress-course-certificate__message">
        <strong>Certificate Earned</strong>
      </div>
      <div className="admin-progress-course-certificate__actions">
        <button type="button" className="admin-progress-link" onClick={() => onView(certificate)}>View Certificate</button>
        <button type="button" className="admin-progress-link" onClick={() => onDownload(certificate)}>Download Certificate</button>
      </div>
    </article>
  )
}

function AssignmentSubmissionCard({ submission, onOpenFile }) {
  const supportsInlinePreview = ['application/pdf', 'text/plain'].includes(submission.contentType)
  return (
    <article className="admin-progress-submission">
      <div className="admin-progress-submission__header">
        <div>
          <h5>{submission.assignmentName || 'Assignment or practical submission'}</h5>
          <span>{submission.noSubmission ? 'No submission yet' : `Submitted ${formatDate(submission.submittedAt)}`}</span>
        </div>
        <span className={`admin-progress-status admin-progress-status--${submission.evaluationStatus || 'pending'}`}>
          {formatEvaluationStatus(submission.evaluationStatus)}
        </span>
      </div>
      {submission.instructions && <p className="admin-progress-submission__instructions">{submission.instructions}</p>}
      {submission.answer && (
        <div className="admin-progress-submission__answer">
          <strong>Written answer</strong>
          <p>{submission.answer}</p>
        </div>
      )}
      {submission.fileName && (
        <div className="admin-progress-submission__file">
          <span>{submission.fileName}{submission.fileSize ? ` · ${(submission.fileSize / 1024).toFixed(1)} KB` : ''}</span>
          {supportsInlinePreview && (
            <button type="button" className="admin-progress-link" onClick={() => onOpenFile(submission, 'view')}>Preview</button>
          )}
          <button type="button" className="admin-progress-link" onClick={() => onOpenFile(submission, 'download')}>Download</button>
        </div>
      )}
      <div className="admin-progress-submission__result">
        <span>Marks: <strong>{formatMarks(submission.marksObtained, submission.maximumMarks)}</strong></span>
        {['Passed', 'Failed'].includes(submission.academicStatus) && (
          <span className={`admin-progress-academic-result is-${submission.academicStatus.toLowerCase()}`}>
            <span aria-hidden="true">{submission.academicStatus === 'Passed' ? '✓' : '!'}</span>
            Academic result: <strong>{submission.academicStatus}</strong>
          </span>
        )}
        {submission.correctness && <span>Result: <strong>{submission.correctness.replace(/_/g, ' ')}</strong></span>}
        {submission.feedback && <p><strong>Feedback:</strong> {submission.feedback}</p>}
      </div>
      {submission.gradingStatus && (
        <p className="admin-progress-empty">
          AI evaluation status: {submission.gradingStatus}.
          {submission.humanReviewRequest?.reason
            ? ` Student’s reason for human re-evaluation: ${submission.humanReviewRequest.reason}`
            : submission.aiEvaluation
              ? ' Human evaluation is available only in the student-requested review queue.'
              : ' No AI marks are available; retry AI grading from the student assignment page.'}
        </p>
      )}
      {submission.attemptState && (
        <div className="admin-progress-attempt-state">
          <strong>Attempt {submission.attemptNumber || submission.attemptState.currentAttemptNumber || '—'} of {submission.attemptState.maxAttempts || 3}</strong>
          <span>Academic failures in the current 24-hour window: {submission.attemptState.failedAttempts}</span>
          <span>Remaining attempts: {submission.attemptState.remainingAttempts}</span>
          {submission.attemptState.lockoutUntil && (
            <span>Submissions unlock: {formatDate(submission.attemptState.lockoutUntil)}</span>
          )}
        </div>
      )}
      {submission.humanReviewRequest && (
        <div className="admin-progress-human-review-request">
          <strong>Student-requested human re-evaluation</strong>
          {submission.humanReviewRequest.reasons?.length > 0
            ? <ul>{submission.humanReviewRequest.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
            : <p>{submission.humanReviewRequest.reason || 'No disagreement reason recorded.'}</p>}
          {submission.humanReviewRequest.otherExplanation && (
            <p><strong>Other explanation:</strong> {submission.humanReviewRequest.otherExplanation}</p>
          )}
          {submission.humanReviewRequest.comments && (
            <p><strong>Additional comments:</strong> {submission.humanReviewRequest.comments}</p>
          )}
        </div>
      )}
      {submission.attemptHistory?.length > 0 && (
        <details className="admin-progress-attempt-history">
          <summary>Assignment attempt history ({submission.attemptHistory.length})</summary>
          <ol>
            {submission.attemptHistory.map((attempt, index) => {
              const evaluation = attempt.humanEvaluation || attempt.aiEvaluation
              const marks = attempt.finalMarks ?? attempt.marksObtained ?? attempt.aiEvaluation?.totalMarks
              const maximumMarks = attempt.aiEvaluation?.maximumMarks ?? evaluation?.maximumMarks
              return (
                <li key={attempt.id || `${attempt.submittedAt}-${index}`}>
                  <strong>Attempt {attempt.attemptNumber || '—'} · {formatMarks(marks, maximumMarks)}</strong>
                  {['Passed', 'Failed'].includes(attempt.academicStatus) && (
                    <span className={`admin-progress-academic-result is-${attempt.academicStatus.toLowerCase()}`}>
                      <span aria-hidden="true">{attempt.academicStatus === 'Passed' ? '✓' : '!'}</span>
                      {attempt.academicStatus}
                    </span>
                  )}
                  <span>{attempt.gradingStatus || 'Submitted'} · {formatDate(attempt.submittedAt)}</span>
                  {attempt.aiEvaluation?.criteria?.length > 0 && (
                    <ul>
                      {attempt.aiEvaluation.criteria.map((criterion, criterionIndex) => (
                        <li key={`${attempt.id}-${criterion.name}-${criterionIndex}`}>
                          <strong>{criterion.name}: {criterion.marks} / {criterion.maximumMarks}</strong>
                          {criterion.feedback && <p>{criterion.feedback}</p>}
                        </li>
                      ))}
                    </ul>
                  )}
                  {attempt.aiEvaluation?.overallFeedback && <p><strong>AI feedback:</strong> {attempt.aiEvaluation.overallFeedback}</p>}
                  {attempt.finalFeedback && <p><strong>Human feedback:</strong> {attempt.finalFeedback}</p>}
                </li>
              )
            })}
          </ol>
        </details>
      )}
      {submission.evaluationHistory?.length > 0 && (
        <details className="admin-progress-evaluation-history">
          <summary>Evaluation history ({submission.evaluationHistory.length})</summary>
          <ol>
            {submission.evaluationHistory.map((entry, index) => (
              <li key={entry.id || `${entry.evaluatedAt}-${index}`}>
                <strong>{formatMarks(entry.marksObtained, entry.maximumMarks)}</strong>
                <span>{entry.correctness ? entry.correctness.replace(/_/g, ' ') : ''}</span>
                <time>{formatDate(entry.evaluatedAt)}</time>
                {entry.evaluatorId && <code>Evaluator {entry.evaluatorId}</code>}
                {entry.feedback && <p>{entry.feedback}</p>}
              </li>
            ))}
          </ol>
        </details>
      )}
    </article>
  )
}

function VideoAttentionResponseSection({ responses, loading, error }) {
  const [isExpanded, setIsExpanded] = useState(false)
  const [expandedQuizIds, setExpandedQuizIds] = useState(() => new Set())
  const contentId = useId()
  const quizzes = groupVideoAttentionResponses(responses)

  return (
    <section className="admin-progress-course-section admin-attention-course-section">
      <button
        type="button"
        className="admin-attention-course__toggle"
        aria-expanded={isExpanded}
        aria-controls={contentId}
        onClick={() => setIsExpanded((expanded) => !expanded)}
      >
        <span>Video Attention Quiz</span>
        <span className="admin-attention-course__count" aria-label={`${quizzes.length} video attention quizzes`}>
          {quizzes.length}
        </span>
        <span className="admin-attention-course__chevron" aria-hidden="true" />
      </button>
      <div className="admin-attention-course__content" id={contentId} hidden={!isExpanded}>
        {loading && <p className="admin-progress-empty" role="status">Loading video attention responses…</p>}
        {error && <p className="admin-progress-error" role="alert">{error}</p>}
        {!loading && !error && quizzes.length === 0 && (
          <p className="admin-progress-empty">No video attention responses are recorded for this course.</p>
        )}
        {!loading && !error && quizzes.length > 0 && (
          <div className="admin-attention-quiz-list">
            {quizzes.map((quiz, index) => {
              const isQuizExpanded = expandedQuizIds.has(quiz.id)
              const detailsId = `${contentId}-quiz-${index}`
              const hasResponded = quiz.responses.some((entry) => entry.status === 'answered')
              return (
                <article className="admin-attention-quiz" key={quiz.id}>
                  <button
                    type="button"
                    className="admin-attention-quiz__toggle"
                    aria-expanded={isQuizExpanded}
                    aria-controls={detailsId}
                    onClick={() => setExpandedQuizIds((current) => {
                      const next = new Set(current)
                      if (next.has(quiz.id)) next.delete(quiz.id)
                      else next.add(quiz.id)
                      return next
                    })}
                  >
                    <strong>{quiz.title}</strong>
                    <span className={`admin-attention-response__result ${hasResponded ? 'is-responded' : 'is-not-responded'}`}>
                      {hasResponded ? 'Responded' : 'Not Responded'}
                    </span>
                    <span className="admin-attention-quiz__chevron" aria-hidden="true" />
                  </button>
                  <div className="admin-attention-quiz__details" id={detailsId} hidden={!isQuizExpanded}>
                    {quiz.responses.map((entry, responseIndex) => {
                      const selectedAnswers = (entry.selectedOptionIndices || [])
                        .filter((optionIndex) => Number.isInteger(optionIndex) && optionIndex >= 0)
                        .map((optionIndex) => quizOptionText(entry.options?.[optionIndex]) || `Option ${optionIndex + 1}`)
                      const responseDate = entry.respondedAt || entry.presentedAt
                      return (
                        <article className="admin-attention-response-record" key={entry._id || `${quiz.id}-${responseIndex}`}>
                          <span className={`admin-attention-response__result ${entry.status === 'answered' ? 'is-responded' : 'is-not-responded'}`}>
                            {entry.status === 'answered' ? 'Responded' : 'Not Responded'}
                          </span>
                          <p><strong>Submitted answers:</strong> {selectedAnswers.length ? selectedAnswers.join(', ') : 'No answer recorded'}</p>
                          <p><strong>Response date:</strong> {responseDate ? formatDate(responseDate) : 'Not recorded'}</p>
                          <p><strong>Question:</strong> {entry.questionPrompt || 'Question details are not stored for this response.'}</p>
                          <dl>
                            <div><dt>Response time</dt><dd>{Number.isFinite(entry.responseTimeMs) ? `${(entry.responseTimeMs / 1000).toFixed(1)} s` : 'Not recorded'}</dd></div>
                            <div><dt>Video position</dt><dd>{Number.isFinite(entry.videoPositionSeconds) ? `${Math.floor(entry.videoPositionSeconds)} s` : 'Not recorded'}</dd></div>
                            <div><dt>Presented</dt><dd>{entry.presentedAt ? formatDate(entry.presentedAt) : 'Not recorded'}</dd></div>
                          </dl>
                        </article>
                      )
                    })}
                  </div>
                </article>
              )
            })}
          </div>
        )}
      </div>
    </section>
  )
}

function StudentProgressDialog({
  student,
  report,
  videoAttentionResponses,
  videoAttentionLoading,
  videoAttentionError,
  loading,
  error,
  onClose,
  onPrint,
  onOpenSubmissionFile,
  onViewCertificate,
  onDownloadCertificate,
}) {
  const unassignedCertificates = report
    ? getUnassignedCertificates(report.certificates, report.courseProgress)
    : []
  const overallCompletionPercent = Number.isFinite(report?.summary?.overallCompletionPercent)
    ? Math.min(100, Math.max(0, report.summary.overallCompletionPercent))
    : null

  return (
    <div className="admin-progress-dialog-backdrop" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose()
    }}>
      <section className="admin-progress-dialog" role="dialog" aria-modal="true" aria-labelledby="admin-progress-dialog-title">
        <header className="admin-progress-dialog__header">
          <div>
            <p className="admin-eyebrow">INDIVIDUAL STUDENT REPORT</p>
            <h2 id="admin-progress-dialog-title">{report?.student?.name || student?.fullName || 'Student progress'}</h2>
            {(report?.student || student) && <p>{report?.student?.email || student?.email} · {report?.student?.id || student?._id}</p>}
          </div>
          <button type="button" className="admin-button admin-button--secondary admin-progress-back" onClick={onClose}>Back to student list</button>
          <button type="button" className="admin-button admin-button--secondary admin-progress-print" onClick={onPrint}>Print / Save as PDF</button>
          <button type="button" className="admin-progress-dialog__close" aria-label="Close progress report" onClick={onClose}>×</button>
        </header>

        {loading && <p className="admin-progress-empty" role="status">Loading progress records…</p>}
        {error && <p className="admin-progress-error" role="alert">{error}</p>}
        {!loading && report && (
          <div className="admin-progress-dialog__body">
            <section className="admin-progress-detail-section">
              <h3>Student information</h3>
              <dl className="admin-progress-personal-details">
                <div className="admin-progress-personal-details__item--name">
                  <dt><ReportIcon name="name" />Name</dt>
                  <dd>{report.student.fullName || report.student.name || 'Not recorded'}</dd>
                </div>
                <div className="admin-progress-personal-details__item--email">
                  <dt><ReportIcon name="email" />Email</dt>
                  <dd>{report.student.email || 'Not recorded'}</dd>
                </div>
                <div className="admin-progress-personal-details__item--user-id">
                  <dt><ReportIcon name="userId" />User ID</dt>
                  <dd>{report.student.id || report.student._id || 'Not recorded'}</dd>
                </div>
                <div className="admin-progress-personal-details__item--activity">
                  <dt><ReportIcon name="activity" />Last Activity</dt>
                  <dd>{formatDate(report.summary.lastActivityAt)}</dd>
                </div>
              </dl>
            </section>
            <section className="admin-progress-detail-summary" aria-label="Course progress summary">
              <div className="admin-progress-detail-summary__card admin-progress-detail-summary__card--enrolled">
                <span className="admin-progress-detail-summary__label"><ReportIcon name="enrollments" />Enrolled courses</span>
                <strong>{report.summary.enrolledCourses}</strong>
              </div>
              <div className="admin-progress-detail-summary__card admin-progress-detail-summary__card--completed">
                <span className="admin-progress-detail-summary__label"><ReportIcon name="completed" />Completed</span>
                <strong>{report.summary.completedCourses}</strong>
              </div>
              <div className="admin-progress-detail-summary__card admin-progress-detail-summary__card--in-progress">
                <span className="admin-progress-detail-summary__label"><ReportIcon name="inProgress" />In progress</span>
                <strong>{report.summary.inProgressCourses}</strong>
              </div>
              <div className="admin-progress-detail-summary__card admin-progress-detail-summary__card--completion">
                <span className="admin-progress-detail-summary__label"><ReportIcon name="completion" />Overall completion</span>
                <strong>{overallCompletionPercent === null ? 'Not tracked' : `${overallCompletionPercent}%`}</strong>
                {overallCompletionPercent !== null && (
                  <div
                    className="admin-progress-detail-summary__progress"
                    role="progressbar"
                    aria-label="Overall course completion"
                    aria-valuemin="0"
                    aria-valuemax="100"
                    aria-valuenow={overallCompletionPercent}
                  >
                    <span style={{ width: `${overallCompletionPercent}%` }} />
                  </div>
                )}
              </div>
              <div className="admin-progress-detail-summary__card admin-progress-detail-summary__card--marks">
                <span className="admin-progress-detail-summary__label"><ReportIcon name="marks" />Total marks</span>
                <strong>{formatMarkSummary(report.overallPerformance)}</strong>
              </div>
            </section>

            <section className="admin-progress-detail-section">
              <h3>Course-wise performance</h3>
              {report.courseProgress.length ? (
                <div className="admin-progress-course-list">
                  {report.courseProgress.map((course) => {
                    const lessons = getCourseLessons(course)
                    const courseCertificates = getCourseCertificates(report.certificates, course.courseId)
                    const courseAttentionResponses = filterVideoAttentionResponsesForCourse(
                      videoAttentionResponses,
                      course.courseId,
                    )
                    const completionPercent = Number.isFinite(course.completionPercent)
                      ? Math.min(100, Math.max(0, course.completionPercent))
                      : null
                    const completedLessons = lessons.filter((lesson) => lesson.status === 'completed').length
                    const inProgressLessons = lessons.filter((lesson) => lesson.status === 'in_progress').length
                    const pendingLessons = lessons.filter((lesson) => lesson.status === 'pending').length
                    return (
                    <details className="admin-progress-course" key={course.enrollmentId}>
                      <summary className="admin-progress-course__summary">
                        <div className="admin-progress-course__header">
                          {course.courseThumbnailUrl
                            ? <img className="admin-progress-course__thumbnail" src={course.courseThumbnailUrl} alt="" />
                            : <span className="admin-progress-course__thumbnail admin-progress-course__thumbnail--empty" aria-hidden="true">Course</span>}
                          <div>
                            <h4>{course.courseName}</h4>
                            <span>Course ID: {course.courseId} · Enrolled {formatDate(course.enrolledAt)}</span>
                          </div>
                          <span className="admin-progress-course__view">View Course Details</span>
                        </div>
                        <div className="admin-progress-course__summary-progress">
                          {completionPercent === null
                            ? <span>Progress not tracked</span>
                            : (
                              <>
                                <div
                                  className="admin-progress-course__progress-track"
                                  role="progressbar"
                                  aria-label={`${course.courseName} completion`}
                                  aria-valuemin="0"
                                  aria-valuemax="100"
                                  aria-valuenow={completionPercent}
                                >
                                  <span style={{ width: `${completionPercent}%` }} />
                                </div>
                                <strong>{completionPercent}%</strong>
                              </>
                            )}
                        </div>
                      </summary>
                      <div className="admin-progress-course__details">
                        <button
                          type="button"
                          className="admin-button admin-button--secondary admin-progress-course__back"
                          onClick={(event) => {
                            const courseDetails = event.currentTarget.closest('details')
                            if (courseDetails) courseDetails.open = false
                          }}
                        >
                          Back to student report
                        </button>
                        <section className="admin-progress-course-section">
                          <h5>Course overview</h5>
                          <div className="admin-progress-course__metrics">
                            <span>Progress <strong>{course.completionPercent === null ? 'Not tracked' : `${course.completionPercent}%`}</strong></span>
                            <span>Lessons <strong>{lessons.length
                              ? `${lessons.length} total · ${completedLessons} completed · ${inProgressLessons} in progress · ${pendingLessons} pending`
                              : 'Not tracked'}</strong></span>
                            <span>Activities <strong>{course.totalActivityCount
                              ? `${course.completedActivityCount} of ${course.totalActivityCount} completed`
                              : 'Not tracked'}</strong></span>
                            <span>Marks <strong>{formatMarkSummary(course.marksSummary)}</strong></span>
                            <span>Status <strong>{formatCourseStatus(course.status)}</strong></span>
                            <span>Assignments <strong>{course.assignmentSummary
                              ? `${course.assignmentSummary.submittedCount} of ${course.assignmentSummary.totalCount} submitted`
                              : 'Not tracked'}</strong></span>
                          </div>
                        </section>

                        <details className="admin-progress-course-section admin-progress-course-section--dropdown">
                          <summary className="admin-progress-course-section__summary">
                            <h5>Lessons and learning progress</h5>
                            <span className="admin-progress-course-section__chevron" aria-hidden="true" />
                          </summary>
                          <div className="admin-progress-course-section__content">
                          {lessons.length ? (
                            <ul className="admin-progress-lessons">
                              {lessons.map((lesson) => (
                                    <li key={lesson.id}>
                                      <span>{lesson.title}</span>
                                      <span className={`admin-progress-status admin-progress-status--${lesson.status}`}>{formatLessonStatus(lesson.status)}</span>
                                      <span className="admin-progress-lesson-watch">
                                        {Number.isFinite(lesson.watchProgressPercent)
                                          ? `${lesson.watchProgressPercent}% furthest video position · ${formatDuration(lesson.watchedSeconds)} active`
                                          : `Video watch data: ${formatDuration(lesson.watchedSeconds)}`}
                                      </span>
                                      <time>                                      {lesson.status === 'completed'
                                        ? lesson.completedAt ? formatDate(lesson.completedAt) : 'Completion date not recorded'
                                        : '—'}</time>
                                </li>
                              ))}
                            </ul>
                          ) : <p className="admin-progress-empty">No lesson progress is recorded.</p>}
                          </div>
                        </details>

                        <details className="admin-progress-course-section admin-progress-course-section--dropdown">
                          <summary className="admin-progress-course-section__summary">
                            <h5>Quizzes and marks</h5>
                            <span className="admin-progress-course-section__chevron" aria-hidden="true" />
                          </summary>
                          <div className="admin-progress-course-section__content">
                          {course.quizAttempts?.length ? course.quizAttempts.map((attempt) => (
                            <article className="admin-progress-quiz" key={attempt.id}>
                              <div className="admin-progress-quiz__header">
                                <div><strong>{attempt.quizName || 'Quiz'}</strong><span>{formatDate(attempt.submittedAt || attempt.startedAt)}</span></div>
                                <strong>{formatMarks(attempt.earnedPoints, attempt.totalPoints)}</strong>
                              </div>
                              <p>
                                {attempt.questionCount ?? attempt.questions?.length ?? 0} questions · {attempt.correctAnswers ?? '—'} correct · {attempt.scorePercentage === null ? 'Not scored' : `${attempt.scorePercentage}%`}
                                {attempt.passed === null || attempt.passed === undefined ? ` · ${attempt.status}` : ` · ${attempt.passed ? 'Passed' : 'Failed'}`}
                              </p>
                              {attempt.questionResults?.length > 0 && (
                                <details className="admin-progress-quiz__answers">
                                  <summary>View Answers ({attempt.questionResults.length} questions)</summary>
                                  <ol>
                                    {attempt.questionResults.map((question, index) => {
                                      const selected = new Set(question.selectedOptionIndices || [])
                                      const correct = new Set(question.correctOptionIndices || [])
                                      return (
                                        <li key={question.id || index}>
                                          <strong>{question.question}</strong>
                                          <span>Your answer: {[...selected].length
                                            ? [...selected].map((optionIndex) => quizOptionText(question.options?.[optionIndex])).join(', ')
                                            : 'Not recorded'}</span>
                                          <span>Correct answer: {[...correct].length
                                            ? [...correct].map((optionIndex) => quizOptionText(question.options?.[optionIndex])).join(', ')
                                            : 'Not recorded'}</span>
                                          {question.options?.length > 0 && (
                                            <ul className="admin-progress-quiz__options">
                                              {question.options.map((option, optionIndex) => (
                                                <li key={optionIndex}>
                                                  {quizOptionText(option)}
                                                  {selected.has(optionIndex) ? ' · Selected' : ''}
                                                  {correct.has(optionIndex) ? ' · Correct answer' : ''}
                                                </li>
                                              ))}
                                            </ul>
                                          )}
                                          <span>
                                            Marks: {formatMarks(question.marksObtained, question.maximumMarks)}
                                            {' · '}
                                            {question.isCorrect === null
                                              ? 'Result not recorded'
                                              : question.isCorrect ? 'Correct' : 'Incorrect'}
                                          </span>
                                        </li>
                                      )
                                    })}
                                  </ol>
                                </details>
                              )}
                            </article>
                          )) : <p className="admin-progress-empty">No quiz attempts yet.</p>}
                          </div>
                        </details>

                        <details className="admin-progress-course-section admin-progress-course-section--dropdown">
                          <summary className="admin-progress-course-section__summary">
                            <h5>Assignments and practical submissions</h5>
                            <span className="admin-progress-course-section__chevron" aria-hidden="true" />
                          </summary>
                          <div className="admin-progress-course-section__content">
                          {course.assignmentSummary && (
                            <p className="admin-progress-assignment-summary">
                              {course.assignmentSummary.totalCount === null
                                ? 'Assignment completion is not tracked for this course.'
                                : `${course.assignmentSummary.submittedCount} of ${course.assignmentSummary.totalCount} assignments submitted`}
                            </p>
                          )}
                          {course.submissions?.length ? course.submissions.map((submission) => (
                            <AssignmentSubmissionCard
                              key={submission.id}
                              submission={submission}
                              onOpenFile={onOpenSubmissionFile}
                            />
                          )) : <p className="admin-progress-empty">No submission yet.</p>}
                          </div>
                        </details>

                        <section className="admin-progress-course-section">
                          <h5>Earned Certificate</h5>
                          {!report.certificateRecordsAvailable
                            ? <p className="admin-progress-empty">Certificate records are unavailable.</p>
                            : courseCertificates.length
                              ? (
                                <div className="admin-progress-course-certificates">
                                  {courseCertificates.map((certificate) => (
                                    <CourseCertificateCard
                                      key={certificate.id}
                                      certificate={certificate}
                                      onView={onViewCertificate}
                                      onDownload={onDownloadCertificate}
                                    />
                                  ))}
                                </div>
                              )
                              : <p className="admin-progress-empty">No certificate earned yet.</p>}
                        </section>

                        <VideoAttentionResponseSection
                          responses={courseAttentionResponses}
                          loading={videoAttentionLoading}
                          error={videoAttentionError}
                        />
                      </div>
                    </details>
                    )
                  })}
                </div>
              ) : <p className="admin-progress-empty">No active course enrollments are recorded for this student.</p>}
            </section>

            {report.certificateRecordsAvailable && unassignedCertificates.length > 0 && (
              <section className="admin-progress-detail-section">
                <h3>Certificates from courses not currently enrolled</h3>
                <div className="admin-progress-course-certificates">
                  {unassignedCertificates.map((certificate) => (
                    <CourseCertificateCard
                      key={certificate.id}
                      certificate={certificate}
                      onView={onViewCertificate}
                      onDownload={onDownloadCertificate}
                    />
                  ))}
                </div>
              </section>
            )}

          </div>
        )}
      </section>
    </div>
  )
}

export default function AdminProgressReports({ onLogout }) {
  const [students, setStudents] = useState([])
  const [studentTotal, setStudentTotal] = useState(0)
  const [studentPage, setStudentPage] = useState(1)
  const [studentError, setStudentError] = useState('')
  const [isLoadingStudents, setIsLoadingStudents] = useState(false)
  const [selectedStudent, setSelectedStudent] = useState(null)
  const [progressReport, setProgressReport] = useState(null)
  const [videoAttentionResponses, setVideoAttentionResponses] = useState([])
  const [videoAttentionError, setVideoAttentionError] = useState('')
  const [isLoadingVideoAttention, setIsLoadingVideoAttention] = useState(false)
  const [progressError, setProgressError] = useState('')
  const [isLoadingProgress, setIsLoadingProgress] = useState(false)

  const loadStudents = useCallback(async (page, append = false, signal) => {
    setIsLoadingStudents(true)
    setStudentError('')
    try {
      const params = new URLSearchParams({
        page: String(page),
        pageSize: String(STUDENT_PAGE_SIZE),
        completionStatus: 'all',
        sortBy: 'progress',
        sortOrder: 'desc',
      })
      const result = await requestAdminJson(`/admin/reports/progress/students?${params}`, onLogout, signal)
      if (!Array.isArray(result.students) || !Number.isInteger(result.total)) {
        throw new Error('The server returned invalid student report data.')
      }
      setStudents((current) => append ? [...current, ...result.students] : result.students)
      setStudentTotal(result.total)
      setStudentPage(result.page)
    } catch (error) {
      if (error.name !== 'AbortError') setStudentError(error instanceof Error ? error.message : 'Unable to load students.')
    } finally {
      if (!signal?.aborted) setIsLoadingStudents(false)
    }
  }, [onLogout])

  useEffect(() => {
    const controller = new AbortController()
    loadStudents(1, false, controller.signal)
    return () => controller.abort()
  }, [loadStudents])

  const openProgressReport = async (student) => {
    setSelectedStudent(student)
    setProgressReport(null)
    setVideoAttentionResponses([])
    setProgressError('')
    setVideoAttentionError('')
    setIsLoadingProgress(true)
    setIsLoadingVideoAttention(true)
    const reportRequest = requestAdminJson(
      `/admin/reports/progress/${encodeURIComponent(student.studentType)}/${encodeURIComponent(student._id)}`,
      onLogout,
    )
      .then(setProgressReport)
      .catch((error) => {
        setProgressError(error instanceof Error ? error.message : 'Unable to load student progress.')
      })
      .finally(() => setIsLoadingProgress(false))
    const attentionParams = new URLSearchParams({
      studentId: String(student._id),
      studentType: String(student.studentType),
    })
    const attentionRequest = requestAdminJson(
      `/admin/video-attention-responses?${attentionParams}`,
      onLogout,
    )
      .then((result) => {
        if (!Array.isArray(result.responses)) {
          throw new Error('The server returned invalid video attention response data.')
        }
        setVideoAttentionResponses(result.responses)
      })
      .catch((error) => {
        setVideoAttentionError(error instanceof Error
          ? error.message
          : 'Unable to load video attention responses.')
      })
      .finally(() => setIsLoadingVideoAttention(false))
    await Promise.all([reportRequest, attentionRequest])
  }

  const openCertificate = async (certificate, action) => {
    const download = action === 'download'
    const certificateUrl = download ? certificate.downloadUrl : certificate.viewUrl
    if (typeof certificateUrl !== 'string' || !certificateUrl.startsWith('/admin/reports/progress/certificates/')) {
      setProgressError('This certificate does not have a valid file URL.')
      return
    }
    const viewWindow = download ? null : window.open('about:blank', '_blank')
    if (!download && !viewWindow) {
      setProgressError('Allow pop-ups to view the certificate.')
      return
    }
    try {
      const file = await requestAdminFile(certificateUrl, onLogout)
      const fileUrl = URL.createObjectURL(file)
      if (download) {
        const link = document.createElement('a')
        link.href = fileUrl
        link.download = `${certificate.certificateId}.pdf`
        document.body.appendChild(link)
        link.click()
        link.remove()
      } else {
        viewWindow.opener = null
        viewWindow.location.href = fileUrl
      }
      window.setTimeout(() => URL.revokeObjectURL(fileUrl), 60_000)
    } catch (error) {
      viewWindow?.close()
      setProgressError(error instanceof Error ? error.message : 'The certificate could not be loaded.')
    }
  }

  const openSubmissionFile = async (submission, action) => {
    const download = action === 'download'
    if (typeof submission.fileUrl !== 'string' || !submission.fileUrl.startsWith('/admin/assignment-reviews/')) {
      setProgressError('This submission does not have a valid file URL.')
      return
    }
    const viewWindow = download ? null : window.open('about:blank', '_blank')
    if (!download && !viewWindow) {
      setProgressError('Allow pop-ups to preview this submission.')
      return
    }
    if (viewWindow) viewWindow.opener = null
    try {
      const file = await requestAdminFile(submission.fileUrl, onLogout)
      const fileUrl = URL.createObjectURL(file)
      if (download) {
        const link = document.createElement('a')
        link.href = fileUrl
        link.download = submission.fileName || `submission-${submission.id}`
        document.body.appendChild(link)
        link.click()
        link.remove()
      } else {
        viewWindow.location.href = fileUrl
      }
      window.setTimeout(() => URL.revokeObjectURL(fileUrl), 60_000)
    } catch (error) {
      viewWindow?.close()
      setProgressError(error instanceof Error ? error.message : 'The submission file could not be loaded.')
    }
  }

  const refresh = () => {
    loadStudents(1)
  }

  return (
    <div className="admin-progress-reports">
      <section className="admin-progress-students">
        <div className="admin-progress-students__heading">
          <div><h3>Student progress reports</h3><span>{studentTotal} Hustlers</span></div>
          <button type="button" className="admin-button admin-button--secondary" onClick={refresh} disabled={isLoadingStudents}>
            {isLoadingStudents ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
        {studentError && <p className="admin-progress-error" role="alert">{studentError}</p>}
        {isLoadingStudents && students.length === 0
          ? <p className="admin-progress-empty" role="status">Loading student records…</p>
          : !studentError && students.length === 0
            ? <p className="admin-progress-empty">No Hustler records are available.</p>
            : (
              <>
                <div className="admin-progress-table-wrap">
                  <table className="admin-progress-table">
                    <thead>
                      <tr><th>Student name</th><th>User ID</th><th>Email</th><th>Enrollments</th><th>Progress</th><th>View Details</th></tr>
                    </thead>
                    <tbody>
                      {students.map((student) => (
                        <tr key={`${student.studentType}-${student._id}`}>
                          <td>
                            <strong>{student.fullName || student.username || 'Name unavailable'}</strong>
                            <span className="admin-progress-student-type">Hustler</span>
                          </td>
                          <td><code>{student._id}</code></td>
                          <td>{student.email || 'Email unavailable'}</td>
                          <td>{student.enrolledCourses}</td>
                          <td>{Number.isFinite(student.completionPercent) ? `${student.completionPercent}%` : 'Not tracked'}</td>
                          <td><button type="button" className="admin-progress-link" onClick={() => openProgressReport(student)}>View Details</button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {students.length < studentTotal && (
                  <div className="admin-progress-load-more">
                    <button
                      type="button"
                      className="admin-button admin-button--secondary"
                      onClick={() => loadStudents(studentPage + 1, true)}
                      disabled={isLoadingStudents}
                    >
                      {isLoadingStudents ? 'Loading…' : 'Load more students'}
                    </button>
                  </div>
                )}
              </>
            )}
      </section>

      {selectedStudent && (
        <StudentProgressDialog
          student={selectedStudent}
          report={progressReport}
          videoAttentionResponses={videoAttentionResponses}
          videoAttentionLoading={isLoadingVideoAttention}
          videoAttentionError={videoAttentionError}
          loading={isLoadingProgress}
          error={progressError}
          onPrint={() => window.print()}
          onOpenSubmissionFile={openSubmissionFile}
          onViewCertificate={(certificate) => openCertificate(certificate, 'view')}
          onDownloadCertificate={(certificate) => openCertificate(certificate, 'download')}
          onClose={() => {
            setSelectedStudent(null)
            setProgressReport(null)
            setVideoAttentionResponses([])
            setVideoAttentionError('')
            setProgressError('')
          }}
        />
      )}
    </div>
  )
}
