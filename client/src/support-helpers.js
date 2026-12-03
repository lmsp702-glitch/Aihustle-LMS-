export function readSupportErrorMessage(result, fallback) {
  if (typeof result?.message === 'string' && result.message.trim()) return result.message
  if (typeof result?.detail === 'string' && result.detail.trim()) return result.detail
  return fallback
}

export function buildMailtoHref(supportEmail, subject, message, profile) {
  const recipient = typeof supportEmail === 'string' ? supportEmail.trim() : ''
  if (!recipient) return ''
  const mailSubject = (subject || '').trim() || 'AIHustle LMS Support Request'
  const details = [
    message ? message.trim() : '',
    '',
    profile?.fullName ? `Name: ${profile.fullName}` : '',
    profile?.email ? `Account Email: ${profile.email}` : '',
    profile?.studentId ? `Student ID: ${profile.studentId}` : '',
  ]
    .filter((line, index, arr) => line !== '' || (index > 0 && arr[index - 1] !== ''))
    .join('\n')
    .trim()
  const params = new URLSearchParams({
    subject: mailSubject,
    body: details,
  })
  return `mailto:${encodeURIComponent(recipient)}?${params.toString().replace(/\+/g, '%20')}`
}

export function getLatestAdminReply(replies) {
  if (!Array.isArray(replies) || replies.length === 0) return null
  for (let index = replies.length - 1; index >= 0; index -= 1) {
    const item = replies[index]
    if (item && (item.authorRole === 'admin' || item.authorRole === 'main_admin')) {
      return item
    }
  }
  return null
}
