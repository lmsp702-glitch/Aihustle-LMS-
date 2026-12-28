import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {
  createRecordingId,
  formatRecordingDuration,
  getRecordingFileExtension,
  getSupportedRecordingMimeType,
} from './mock-interview-recording.js'
import {
  getMockInterviewDashboardCache,
  setMockInterviewDashboardCache,
} from './mock-interview-dashboard-cache.js'

test('selects only a recording format supported by the browser', () => {
  const mediaRecorder = {
    isTypeSupported: (mimeType) => mimeType === 'video/webm;codecs=vp8,opus',
  }

  assert.equal(
    getSupportedRecordingMimeType(mediaRecorder),
    'video/webm;codecs=vp8,opus',
  )
  assert.equal(getSupportedRecordingMimeType({}), '')
})

test('uses valid file extensions and rejects unknown recording formats', () => {
  assert.equal(getRecordingFileExtension('video/webm;codecs=vp8,opus'), 'webm')
  assert.equal(getRecordingFileExtension('video/mp4'), 'mp4')
  assert.throws(() => getRecordingFileExtension('audio/webm'), /unsupported recording format/i)
})

test('formats elapsed recording time without negative or fractional seconds', () => {
  assert.equal(formatRecordingDuration(0), '00:00')
  assert.equal(formatRecordingDuration(61_999), '01:01')
  assert.equal(formatRecordingDuration(3_661_000), '01:01:01')
  assert.equal(formatRecordingDuration(-1), '00:00')
})

test('creates UUIDs with cryptographic browser randomness', () => {
  const uuid = createRecordingId({
    getRandomValues: (bytes) => {
      bytes.fill(0)
      return bytes
    },
  })

  assert.match(uuid, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.throws(() => createRecordingId({}), /secure recording identifiers/i)
})

test('session control captures tab video/audio and mixes it with the microphone', () => {
  const source = fs.readFileSync(
    new URL('./MockInterviewRecordingControl.jsx', import.meta.url),
    'utf8',
  )
  const sessionSource = fs.readFileSync(
    new URL('./MockInterviewSession.jsx', import.meta.url),
    'utf8',
  )

  assert.match(source, /getDisplayMedia\(\{[\s\S]*?audio:\s*\{/)
  assert.match(source, /getAudioTracks\(\)[\s\S]*?tabAudioRequired/)
  assert.match(source, /createMediaStreamSource\(tabAudio\)/)
  assert.match(source, /createMediaStreamSource\(microphoneStream\)/)
  assert.match(source, /createMediaStreamDestination\(\)/)
  assert.match(source, /new MediaRecorderApi\(recordingStream/)
  assert.match(source, /recorder\.pause\(\)/)
  assert.match(source, /recorder\.resume\(\)/)
  assert.match(sessionSource, /<MockInterviewRecordingControl[\s\S]*?sessionId=\{session\.sessionId\}/)
})

test('recordings dashboard uses owner-scoped upload, playback and delete API routes', () => {
  const dashboardSource = fs.readFileSync(
    new URL('./MockInterviewRecordings.jsx', import.meta.url),
    'utf8',
  )

  assert.match(dashboardSource, /\/mock-interviews\/recordings/)
  assert.match(dashboardSource, /\/file\$\{downloadQuery\}/)
  assert.match(dashboardSource, /method:\s*'DELETE'/)
  assert.match(dashboardSource, /<video[\s\S]*?controls/)
  assert.match(dashboardSource, /recording\.thumbnailUrl/)
})

test('recordings button navigates from the recent interviews header and shows a live count', () => {
  const dashboardSource = fs.readFileSync(
    new URL('./MockInterviewDashboard.jsx', import.meta.url),
    'utf8',
  )
  const buttonSource = fs.readFileSync(
    new URL('./MockInterviewRecordingsButton.jsx', import.meta.url),
    'utf8',
  )
  const routesSource = fs.readFileSync(
    new URL('./StudentDashboard.jsx', import.meta.url),
    'utf8',
  )
  const english = fs.readFileSync(new URL('./i18n/en.js', import.meta.url), 'utf8')
  const french = fs.readFileSync(new URL('./i18n/fr.js', import.meta.url), 'utf8')
  const styles = fs.readFileSync(
    new URL('./MockInterviewDashboard.css', import.meta.url),
    'utf8',
  )

  assert.match(dashboardSource, /mock-interview__recent-header[\s\S]*?MockInterviewRecordingsButton/)
  assert.match(buttonSource, /to="\/student\/mock-interview\/recordings"/)
  assert.match(buttonSource, /initialRecordings: recordingCount === null \? null : recordings/)
  assert.match(buttonSource, /mock-dashboard__recordings-toggle-icon/)
  assert.match(buttonSource, /recordingCount \?\? ''/)
  assert.match(buttonSource, /mock-dashboard__recordings-count">\{recordingCount \?\? '—'\}/)
  assert.match(buttonSource, /window\.addEventListener\('focus', refreshCount\)/)
  assert.doesNotMatch(buttonSource, /<span[^>]*>\s*\+\s*<\/span>/)
  assert.match(routesSource, /path="\/student\/mock-interview\/recordings"/)
  assert.match(styles, /\.mock-interview__recent-header\s*\{[\s\S]*?display:\s*flex/)
  assert.match(styles, /\.mock-dashboard__recordings-toggle\s*\{[\s\S]*?margin-left:\s*auto/)
  assert.match(styles, /\.mock-dashboard__recordings-toggle\s*\{[\s\S]*?background:\s*#eaf3e9/)
  assert.match(english, /title: 'Video Recordings'/)
  assert.match(french, /title: 'Enregistrements vidéo'/)
})

test('recordings page supports search, sorting, dynamic role filters and deletion', () => {
  const pageSource = fs.readFileSync(
    new URL('./MockInterviewRecordings.jsx', import.meta.url),
    'utf8',
  )
  const english = fs.readFileSync(new URL('./i18n/en.js', import.meta.url), 'utf8')
  const french = fs.readFileSync(new URL('./i18n/fr.js', import.meta.url), 'utf8')

  assert.match(pageSource, /type="search"/)
  assert.match(pageSource, /value=\{sortOrder\}/)
  assert.match(pageSource, /sortOrder === 'newest'/)
  assert.match(pageSource, /standardRoleFilters/)
  assert.match(pageSource, /otherRoles\.forEach/)
  assert.match(pageSource, /location\.state\?\.initialRecordings/)
  assert.match(pageSource, /mock-recordings-skeletons/)
  assert.match(pageSource, /\/file\$\{downloadQuery\}/)
  assert.match(pageSource, /method:\s*'DELETE'/)
  assert.match(pageSource, /setRecordings\(\(current\) => current\.filter/)
  assert.match(pageSource, /window\.confirm/)
  assert.match(english, /pageTitle: 'Interview Recordings'/)
  assert.match(french, /pageTitle: 'Enregistrements d’entretien'/)
})

test('dashboard remount restores cached interview history and refreshed recording totals', () => {
  const dashboardSource = fs.readFileSync(
    new URL('./MockInterviewDashboard.jsx', import.meta.url),
    'utf8',
  )
  const recordingsPageSource = fs.readFileSync(
    new URL('./MockInterviewRecordings.jsx', import.meta.url),
    'utf8',
  )
  const authToken = 'mock-interview-cache-test-token'
  const interview = { sessionId: 'session-1', status: 'completed' }
  const recording = { recordingId: 'recording-1' }

  setMockInterviewDashboardCache(authToken, {
    interviews: [interview],
    recordings: [recording],
  })
  assert.deepEqual(getMockInterviewDashboardCache(authToken), {
    interviews: [interview],
    recordings: [recording],
  })

  setMockInterviewDashboardCache(authToken, { recordings: [] })
  assert.deepEqual(getMockInterviewDashboardCache(authToken), {
    interviews: [interview],
    recordings: [],
  })
  assert.equal(getMockInterviewDashboardCache('another-user-token'), null)
  assert.match(dashboardSource, /hasCachedInterviews/)
  assert.match(dashboardSource, /useState\(\(\) => !hasCachedInterviews\)/)
  assert.match(dashboardSource, /setMockInterviewDashboardCache\(authToken, \{ interviews: result\.interviews \}\)/)
  assert.match(dashboardSource, /if \(active\) setInterviews\(result\.interviews\)/)
  assert.doesNotMatch(dashboardSource, /controller\.abort\(\)/)
  assert.match(dashboardSource, /interviews\.length > 0 && \(/)
  assert.match(recordingsPageSource, /setMockInterviewDashboardCache\(authToken, \{\s*recordings:/)
})
