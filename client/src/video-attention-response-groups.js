export function filterVideoAttentionResponsesForCourse(responses, courseId) {
  const selectedCourseId = String(courseId || '')
  return responses.filter((entry) => {
    const responseCourseId = String(entry.courseId?._id || entry.courseId || '')
    return responseCourseId === selectedCourseId
  })
}

export function groupVideoAttentionResponses(responses) {
  const grouped = new Map()
  responses.forEach((entry) => {
    const videoId = String(entry.lessonId || entry.lesson_id || '')
    const title = entry.lessonTitle || 'Video title unavailable'
    const key = videoId ? `video:${videoId}` : `title:${title.trim().toLocaleLowerCase()}`
    const group = grouped.get(key) || { id: key, title, responses: [] }
    group.responses.push(entry)
    grouped.set(key, group)
  })
  return [...grouped.values()]
}
