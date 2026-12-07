import assert from 'node:assert/strict'
import test from 'node:test'
import {
  filterVideoAttentionResponsesForCourse,
  groupVideoAttentionResponses,
} from './video-attention-response-groups.js'

test('filters by course and groups every response under its video ID', () => {
  const responses = [
    { _id: 'response-1', courseId: { _id: 'course-a' }, lessonId: 'video-1', lessonTitle: 'Introduction' },
    { _id: 'response-2', courseId: 'course-a', lessonId: 'video-1', lessonTitle: 'Introduction' },
    { _id: 'response-3', courseId: 'course-b', lessonId: 'video-2', lessonTitle: 'Introduction' },
  ]

  const selectedCourseResponses = filterVideoAttentionResponsesForCourse(responses, 'course-a')
  const groups = groupVideoAttentionResponses(selectedCourseResponses)

  assert.deepEqual(selectedCourseResponses.map((response) => response._id), ['response-1', 'response-2'])
  assert.equal(groups.length, 1)
  assert.equal(groups[0].id, 'video:video-1')
  assert.deepEqual(groups[0].responses.map((response) => response._id), ['response-1', 'response-2'])
})
