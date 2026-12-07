import React, { useEffect, useMemo, useState } from 'react'
import { API_BASE_URL } from './api-base-url.js'
import { fetchWithAuth } from './auth-session.js'
import './AdminAssignmentReviews.css'

async function adminRequest(path, onLogout, { method = 'GET', body, signal } = {}) {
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
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal,
  }, API_BASE_URL, auth.token)
  const text = await response.text()
  let result
  try {
    result = text ? JSON.parse(text) : {}
  } catch {
    throw new Error('The server returned an invalid assignment review response.')
  }
  if (response.status === 401 || response.status === 403) {
    onLogout()
    throw new Error(result.message || 'Your admin session has expired. Sign in again.')
  }
  if (!response.ok) throw new Error(result.message || 'The assignment review could not be completed.')
  return result
}

async function getSubmissionBlob(review, onLogout) {
  let auth
  try {
    auth = JSON.parse(sessionStorage.getItem('lms.auth') || 'null')
  } catch {
    onLogout()
    throw new Error('Your admin session could not be verified. Sign in again.')
  }
  if (auth?.user?.role !== 'main_admin' || typeof auth.token !== 'string') {
    onLogout()
    throw new Error('Your admin session has expired. Sign in again.')
  }
  const response = await fetchWithAuth(
    `${API_BASE_URL}/admin/assignment-reviews/${encodeURIComponent(review.id)}/file`,
    { headers: { Authorization: `Bearer ${auth.token}` } },
    API_BASE_URL,
    auth.token,
  )
  if (response.status === 401 || response.status === 403) {
    onLogout()
    throw new Error('Your admin session has expired. Sign in again.')
  }
  if (!response.ok) {
    const result = await response.json().catch(() => null)
    throw new Error(result?.message || 'The submitted file could not be opened.')
  }
  return response.blob()
}

async function openSubmissionFile(review, onLogout, action) {
  const viewWindow = action === 'view' ? window.open('about:blank', '_blank') : null
  if (action === 'view' && !viewWindow) {
    throw new Error('Allow pop-ups to view the submitted file.')
  }
  try {
    const blob = await getSubmissionBlob(review, onLogout)
    const url = URL.createObjectURL(blob)
    if (action === 'view') {
      viewWindow.location.href = url
      window.setTimeout(() => URL.revokeObjectURL(url), 120_000)
      return
    }
    const link = document.createElement('a')
    link.href = url
    link.download = review.fileName || 'assignment-submission'
    document.body.append(link)
    link.click()
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
  } catch (error) {
    if (viewWindow && !viewWindow.closed) viewWindow.close()
    throw error
  }
}

function statusCategory(status) {
  const normalized = String(status || '').trim().toLowerCase().replace(/[-\s]+/g, '_')
  if (normalized === 'approved') return 'approved'
  if (normalized === 'rejected') return 'rejected'
  if (['submitted', 'pending', 'awaiting_review', 'in_review', 'needs_review', ''].includes(normalized)) {
    return 'pending'
  }
  return 'reviewed'
}

function statusLabel(status) {
  const category = statusCategory(status)
  if (category === 'pending') return 'Pending'
  if (category === 'approved') return 'Approved'
  if (category === 'rejected') return 'Rejected'
  return 'Reviewed'
}

function formatDateTime(value) {
  if (!value) return 'Date unavailable'
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? 'Date unavailable'
    : new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(date)
}

function StatusBadge({ status }) {
  const category = statusCategory(status)
  return (
    <span className={`admin-review-status is-${category}`}>
      {statusLabel(status)}
    </span>
  )
}

function SummaryCard({ label, value, tone }) {
  return (
    <article className={`admin-review-summary-card is-${tone}`}>
      <span>{label}</span>
      <strong>{value ?? '—'}</strong>
    </article>
  )
}

function AssignmentReviewDialog({ review, onLogout, onClose, onSave, saving }) {
  const [marks, setMarks] = useState(review.marks ?? '')
  const [feedback, setFeedback] = useState(review.feedback || '')
  const [decision, setDecision] = useState('')
  const [error, setError] = useState('')
  const [fileBusy, setFileBusy] = useState('')
  const reviewed = ['approved', 'rejected'].includes(String(review.status).toLowerCase())
  const numericMarks = marks === '' ? Number.NaN : Number(marks)
  const totalMarks = Number(review.maximumMarks)
  const passingMarks = Number(review.passingMarks)
  const totalMarksAreValid = Number.isFinite(totalMarks) && totalMarks > 0
  const passingMarksAreValid = totalMarksAreValid
    && Number.isFinite(passingMarks)
    && passingMarks > 0
    && passingMarks <= totalMarks
  const marksAreValid = Number.isFinite(numericMarks)
    && numericMarks >= 0
    && totalMarksAreValid
    && numericMarks <= totalMarks
  const canApprove = marksAreValid && passingMarksAreValid && numericMarks >= passingMarks
  const canReject = marksAreValid && passingMarksAreValid && numericMarks < passingMarks
  const canSave = decision === 'approved' ? canApprove : decision === 'rejected' && canReject

  async function submitReview(event) {
    event.preventDefault()
    setError('')
    if (!canSave) {
      setError('Enter valid marks, choose the matching decision, and provide feedback before saving.')
      return
    }
    try {
      await onSave(review, { decision, marks, feedback })
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'The review could not be saved.')
    }
  }

  async function handleFileAction(action) {
    setFileBusy(action)
    setError('')
    try {
      await openSubmissionFile(review, onLogout, action)
    } catch (fileError) {
      setError(fileError instanceof Error ? fileError.message : 'The submitted file could not be opened.')
    } finally {
      setFileBusy('')
    }
  }

  return (
    <div className="admin-review-dialog-backdrop" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose()
    }}>
      <section
        className="admin-review-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="admin-review-dialog-title"
      >
        <header className="admin-review-dialog__header">
          <div>
            <span className="admin-human-reviews__eyebrow">Submission review</span>
            <h2 id="admin-review-dialog-title">{review.assignmentTitle}</h2>
            <p>{review.courseName}</p>
          </div>
          <button type="button" className="admin-review-icon-button" aria-label="Close review" onClick={onClose}>×</button>
        </header>

        <div className="admin-review-dialog__body">
          <section className="admin-review-detail-section">
            <div className="admin-review-detail-section__heading">
              <h3>Assignment instructions</h3>
              <StatusBadge status={review.status} />
            </div>
            <p className="admin-review-instructions">{review.instructions || 'No assignment instructions were provided.'}</p>
          </section>

          <section className="admin-review-detail-section">
            <h3>Student and submission</h3>
            <dl className="admin-review-detail-grid">
              <div><dt>Student</dt><dd>{review.studentName || 'Name unavailable'}</dd></div>
              <div><dt>Email</dt><dd>{review.studentEmail || 'Email unavailable'}</dd></div>
              {review.studentType && <div><dt>Student type</dt><dd>{review.studentType}</dd></div>}
              <div><dt>Submitted</dt><dd>{formatDateTime(review.submittedAt)}</dd></div>
              <div><dt>File</dt><dd>{review.fileName || 'Filename unavailable'}</dd></div>
              <div><dt>Attempt</dt><dd>{review.attemptNumber ? `${review.attemptNumber} of 3` : 'Not available'}</dd></div>
              <div><dt>Total marks</dt><dd>{Number.isFinite(totalMarks) ? totalMarks : 'Not configured'}</dd></div>
              <div><dt>Passing marks</dt><dd>{passingMarksAreValid ? passingMarks : 'Not configured'}</dd></div>
            </dl>
            <div className="admin-review-file-actions">
              <button type="button" className="admin-button admin-button--secondary" onClick={() => handleFileAction('view')} disabled={Boolean(fileBusy)}>
                {fileBusy === 'view' ? 'Opening…' : 'View submission'}
              </button>
              <button type="button" className="admin-button admin-button--secondary" onClick={() => handleFileAction('download')} disabled={Boolean(fileBusy)}>
                {fileBusy === 'download' ? 'Preparing…' : 'Download'}
              </button>
            </div>
          </section>

          {reviewed ? (
            <section className="admin-review-detail-section">
              <h3>Review result</h3>
              <dl className="admin-review-detail-grid">
                <div><dt>Status</dt><dd><StatusBadge status={review.status} /></dd></div>
                <div><dt>Marks awarded</dt><dd>{review.marks ?? '—'} / {review.maximumMarks}</dd></div>
                <div><dt>Reviewed on</dt><dd>{formatDateTime(review.reviewedAt)}</dd></div>
              </dl>
              <p className="admin-review-feedback-summary">{review.feedback || 'No feedback was recorded.'}</p>
            </section>
          ) : (
            <form className="admin-review-form" onSubmit={submitReview}>
              <h3>Evaluate submission</h3>
              <label>
                Marks awarded (out of {totalMarksAreValid ? totalMarks : '—'})
                <input
                  type="number"
                  min="0"
                  max={review.maximumMarks}
                  step="any"
                  required
                  value={marks}
                  onChange={(event) => {
                    setMarks(event.target.value)
                    setDecision('')
                  }}
                />
              </label>
              {!passingMarksAreValid && (
                <p className="admin-review-inline-error">
                  Configure passing marks above zero and no higher than total marks in Course Management before reviewing.
                </p>
              )}
              <label>
                Feedback for student
                <textarea rows="4" maxLength="5000" required value={feedback} onChange={(event) => setFeedback(event.target.value)} />
              </label>
              <div className="admin-review-decision-actions">
                <button
                  type="button"
                  className={`admin-button admin-button--approve${decision === 'approved' ? ' is-selected' : ''}`}
                  disabled={!canApprove || saving}
                  aria-pressed={decision === 'approved'}
                  onClick={() => setDecision('approved')}
                >Approve</button>
                <button
                  type="button"
                  className={`admin-button admin-button--reject${decision === 'rejected' ? ' is-selected' : ''}`}
                  disabled={!canReject || saving}
                  aria-pressed={decision === 'rejected'}
                  onClick={() => setDecision('rejected')}
                >Reject</button>
                <button className="admin-button admin-button--primary" type="submit" disabled={saving || !canSave}>
                  {saving ? 'Saving…' : 'Save review'}
                </button>
              </div>
              {error && <p className="admin-review-inline-error" role="alert">{error}</p>}
            </form>
          )}
          {reviewed && error && <p className="admin-review-inline-error" role="alert">{error}</p>}
        </div>
      </section>
    </div>
  )
}

export default function AdminAssignmentReviews({ onLogout, onBack }) {
  const [reviews, setReviews] = useState([])
  const [summary, setSummary] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [savingIds, setSavingIds] = useState({})
  const [refresh, setRefresh] = useState(0)
  const [search, setSearch] = useState('')
  const [courseFilter, setCourseFilter] = useState('all')
  const [statusFilter, setStatusFilter] = useState('all')
  const [sortOrder, setSortOrder] = useState('newest')
  const [selectedReview, setSelectedReview] = useState(null)

  useEffect(() => {
    const controller = new AbortController()
    let active = true
    setLoading(true)
    setError('')
    adminRequest('/admin/assignment-reviews', onLogout, { signal: controller.signal })
      .then((result) => {
        if (!active) return
        setReviews(Array.isArray(result.reviews) ? result.reviews : [])
        setSummary(result.summary && typeof result.summary === 'object' ? result.summary : null)
      })
      .catch((loadError) => {
        if (active && loadError?.name !== 'AbortError') {
          setError(loadError instanceof Error ? loadError.message : 'Assignment submissions could not be loaded.')
        }
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
      controller.abort()
    }
  }, [onLogout, refresh])

  async function saveReview(review, result) {
    setSavingIds((current) => ({ ...current, [review.id]: true }))
    try {
      const response = await adminRequest(
        `/admin/assignment-reviews/${encodeURIComponent(review.id)}`,
        onLogout,
        { method: 'PUT', body: result },
      )
      setReviews((current) => current.map((entry) => (
        entry.id === review.id ? response.review : entry
      )))
      setSummary((current) => {
        if (!current) return current
        const previousCategory = statusCategory(review.status)
        const nextCategory = statusCategory(response.review.status)
        if (previousCategory === nextCategory) return current
        const countKey = {
          pending: 'pendingReviews',
          approved: 'approved',
          rejected: 'rejected',
        }
        const nextSummary = { ...current }
        if (countKey[previousCategory]) {
          nextSummary[countKey[previousCategory]] = Math.max(
            0,
            (nextSummary[countKey[previousCategory]] || 0) - 1,
          )
        }
        if (countKey[nextCategory]) {
          nextSummary[countKey[nextCategory]] = (nextSummary[countKey[nextCategory]] || 0) + 1
        }
        return nextSummary
      })
      setSelectedReview((current) => (
        current?.id === review.id ? response.review : current
      ))
    } finally {
      setSavingIds((current) => ({ ...current, [review.id]: false }))
    }
  }

  const courses = useMemo(() => {
    const uniqueCourses = new Map()
    reviews.forEach((review) => {
      const key = String(review.courseId || review.courseName || '')
      if (key) uniqueCourses.set(key, review.courseName || 'Course')
    })
    return [...uniqueCourses.entries()].sort((first, second) => first[1].localeCompare(second[1]))
  }, [reviews])

  const visibleReviews = useMemo(() => {
    const query = search.trim().toLowerCase()
    return reviews
      .filter((review) => {
        const matchesSearch = !query || [
          review.studentName,
          review.studentEmail,
          review.assignmentTitle,
        ].some((value) => String(value || '').toLowerCase().includes(query))
        const courseKey = String(review.courseId || review.courseName || '')
        const matchesCourse = courseFilter === 'all' || courseKey === courseFilter
        const matchesStatus = statusFilter === 'all' || statusCategory(review.status) === statusFilter
        return matchesSearch && matchesCourse && matchesStatus
      })
      .sort((first, second) => {
        const firstDate = new Date(first.submittedAt || 0).getTime() || 0
        const secondDate = new Date(second.submittedAt || 0).getTime() || 0
        return sortOrder === 'newest' ? secondDate - firstDate : firstDate - secondDate
      })
  }, [reviews, search, courseFilter, statusFilter, sortOrder])

  return (
    <section className="admin-human-reviews" aria-labelledby="admin-human-reviews-title">
      <header className="admin-human-reviews__heading">
        <div>
          <span className="admin-human-reviews__eyebrow">Manual grading</span>
          <h2 id="admin-human-reviews-title">Assignment Reviews</h2>
          <p>Review student submissions, evaluate work, and provide feedback.</p>
        </div>
        <div className="admin-human-reviews__header-actions">
          {onBack && (
            <button type="button" className="admin-button admin-button--secondary" onClick={onBack}>
              Back to Courses
            </button>
          )}
          <button type="button" className="admin-button admin-button--primary" onClick={() => setRefresh((value) => value + 1)} disabled={loading}>
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </header>

      <div className="admin-review-summary" aria-label="Assignment review summary">
        <SummaryCard label="Total Submissions" value={summary?.totalSubmissions} tone="teal" />
        <SummaryCard label="Pending Reviews" value={summary?.pendingReviews} tone="amber" />
        <SummaryCard label="Approved" value={summary?.approved} tone="green" />
        <SummaryCard label="Rejected" value={summary?.rejected} tone="red" />
      </div>

      {error && <p className="admin-human-review__error" role="alert">{error}</p>}

      <section className="admin-review-list-panel" aria-label="Assignment submissions">
        <div className="admin-review-toolbar">
          <label className="admin-review-search">
            <span>Search submissions</span>
            <input
              type="search"
              placeholder="Student, email, or assignment"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          <label>
            <span>Course</span>
            <select value={courseFilter} onChange={(event) => setCourseFilter(event.target.value)}>
              <option value="all">All courses</option>
              {courses.map(([id, name]) => <option value={id} key={id}>{name}</option>)}
            </select>
          </label>
          <label>
            <span>Status</span>
            <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
              <option value="all">All statuses</option>
              <option value="pending">Pending</option>
              <option value="approved">Approved</option>
              <option value="rejected">Rejected</option>
              <option value="reviewed">Reviewed</option>
            </select>
          </label>
          <label>
            <span>Submitted</span>
            <select value={sortOrder} onChange={(event) => setSortOrder(event.target.value)}>
              <option value="newest">Newest first</option>
              <option value="oldest">Oldest first</option>
            </select>
          </label>
        </div>

        {loading ? (
          <p className="admin-review-empty" role="status">Loading assignment submissions…</p>
        ) : visibleReviews.length === 0 ? (
          <p className="admin-review-empty">
            {reviews.length ? 'No submissions match these filters.' : 'No assignment submissions are available to review.'}
          </p>
        ) : (
          <>
            <div className="admin-review-table-wrap">
              <table className="admin-review-table">
                <thead>
                  <tr>
                    <th>Student</th>
                    <th>Assignment</th>
                    <th>Course</th>
                    <th>Submitted On</th>
                    <th>Attempt</th>
                    <th>Marks</th>
                    <th>Status</th>
                    <th><span className="admin-review-visually-hidden">Action</span></th>
                  </tr>
                </thead>
                <tbody>
                  {visibleReviews.map((review) => (
                    <tr key={review.id}>
                      <td>
                        <strong>{review.studentName || 'Name unavailable'}</strong>
                        <span>{review.studentEmail || 'Email unavailable'}</span>
                      </td>
                      <td>
                        <strong>{review.assignmentTitle || 'Assignment'}</strong>
                        {review.instructions && <span className="admin-review-truncate">{review.instructions}</span>}
                      </td>
                      <td>{review.courseName || 'Course unavailable'}</td>
                      <td>{formatDateTime(review.submittedAt)}</td>
                      <td>{review.attemptNumber || '—'}</td>
                      <td>{review.marks ?? '—'} / {review.maximumMarks ?? '—'}</td>
                      <td><StatusBadge status={review.status} /></td>
                      <td>
                        <button type="button" className="admin-button admin-button--secondary admin-review-view-button" onClick={() => setSelectedReview(review)}>
                          View Review
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="admin-review-mobile-list">
              {visibleReviews.map((review) => (
                <article className="admin-review-mobile-card" key={review.id}>
                  <div className="admin-review-mobile-card__heading">
                    <div>
                      <strong>{review.studentName || 'Name unavailable'}</strong>
                      <span>{review.studentEmail || 'Email unavailable'}</span>
                    </div>
                    <StatusBadge status={review.status} />
                  </div>
                  <h3>{review.assignmentTitle || 'Assignment'}</h3>
                  <p>{review.courseName || 'Course unavailable'}</p>
                  <dl>
                    <div><dt>Submitted</dt><dd>{formatDateTime(review.submittedAt)}</dd></div>
                    <div><dt>Attempt</dt><dd>{review.attemptNumber || '—'}</dd></div>
                    <div><dt>Marks</dt><dd>{review.marks ?? '—'} / {review.maximumMarks ?? '—'}</dd></div>
                  </dl>
                  <button type="button" className="admin-button admin-button--secondary" onClick={() => setSelectedReview(review)}>
                    View Review
                  </button>
                </article>
              ))}
            </div>
          </>
        )}
      </section>

      {selectedReview && (
        <AssignmentReviewDialog
          key={selectedReview.id}
          review={selectedReview}
          onLogout={onLogout}
          onClose={() => setSelectedReview(null)}
          onSave={saveReview}
          saving={Boolean(savingIds[selectedReview.id])}
        />
      )}
    </section>
  )
}
