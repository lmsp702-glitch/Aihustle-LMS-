import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildMailtoHref, getLatestAdminReply, readSupportErrorMessage } from './support-helpers.js'

test('buildMailtoHref creates a properly encoded mailto link with configured support email and student details', () => {
  const href = buildMailtoHref(
    'aihustle.notification@gmail.com',
    'Course video issue',
    'Video does not play on lesson 2.',
    { fullName: 'Alice Learner', email: 'alice@example.com', studentId: 'STU-101' },
  )

  assert.ok(href.startsWith('mailto:aihustle.notification%40gmail.com?'))
  assert.ok(href.includes('subject=Course%20video%20issue'))
  assert.ok(href.includes('Video%20does%20not%20play%20on%20lesson%202.'))
  assert.ok(href.includes('Name%3A%20Alice%20Learner'))
  assert.ok(href.includes('Account%20Email%3A%20alice%40example.com'))
  assert.ok(href.includes('Student%20ID%3A%20STU-101'))
  assert.equal(buildMailtoHref('', 'Subject', 'Body', {}), '')
})

test('getLatestAdminReply returns the most recent admin or main_admin response', () => {
  const replies = [
    { _id: '1', authorRole: 'admin', message: 'First admin reply' },
    { _id: '2', authorRole: 'student', message: 'Student follow-up' },
    { _id: '3', authorRole: 'main_admin', message: 'Latest admin reply' },
  ]
  assert.equal(getLatestAdminReply(replies)?.message, 'Latest admin reply')
  assert.equal(getLatestAdminReply([{ _id: '1', authorRole: 'student', message: 'Only student' }]), null)
  assert.equal(getLatestAdminReply([]), null)
})

test('readSupportErrorMessage prefers message then detail then fallback', () => {
  assert.equal(readSupportErrorMessage({ message: 'Ticket not found.' }, 'Fallback'), 'Ticket not found.')
  assert.equal(readSupportErrorMessage({ detail: 'Authentication credentials were not provided.' }, 'Fallback'), 'Authentication credentials were not provided.')
  assert.equal(readSupportErrorMessage({}, 'Fallback'), 'Fallback')
})
