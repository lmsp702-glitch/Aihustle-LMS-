import assert from 'node:assert/strict'
import test from 'node:test'
import {
  getCourseVideoLanguagePreference,
  getCourseVideoLanguageVersion,
  getCourseVideoLanguages,
  getPlayableCourseVideoLanguages,
  resolveCourseTranscriptLanguage,
  resolveCourseVideoLanguage,
  saveCourseVideoLanguagePreference,
  updateCourseVideoLanguageVersion,
} from '../src/course-video-language.js'

test('English reads legacy fields and explicit English version overrides them', () => {
  const lesson = {
    videoUrl: 'legacy-english.mp4',
    transcriptText: 'Legacy English transcript',
    languageVersions: {
      en: { videoUrl: 'english.mp4', subtitleUrl: 'english.vtt' },
    },
  }

  assert.deepEqual(getCourseVideoLanguageVersion(lesson, 'en'), {
    videoUrl: 'english.mp4',
    transcriptText: 'Legacy English transcript',
    subtitleUrl: 'english.vtt',
  })
})

test('French never falls back to English and can be updated independently', () => {
  const lesson = {
    videoUrl: 'english.mp4',
    languageVersions: {
      en: { videoUrl: 'english.mp4', transcriptText: 'English' },
    },
  }
  assert.deepEqual(getCourseVideoLanguageVersion(lesson, 'fr'), {})

  const updated = updateCourseVideoLanguageVersion(lesson, 'fr', {
    videoUrl: 'french.mp4',
    transcriptText: 'Français',
    subtitleUrl: 'french.vtt',
  })
  assert.deepEqual(updated.languageVersions.en, lesson.languageVersions.en)
  assert.deepEqual(updated.languageVersions.fr, {
    videoUrl: 'french.mp4',
    transcriptText: 'Français',
    subtitleUrl: 'french.vtt',
  })
  assert.equal(updated.videoUrl, 'english.mp4')
})

test('course language preference persists independently and applies to subsequent videos', () => {
  const values = new Map()
  const storage = {
    getItem: (key) => values.get(key) || null,
    setItem: (key, value) => values.set(key, value),
  }

  assert.equal(getCourseVideoLanguagePreference('course-1', storage), 'en')
  assert.equal(saveCourseVideoLanguagePreference('course-1', 'fr', storage), true)
  assert.equal(getCourseVideoLanguagePreference('course-1', storage), 'fr')
  assert.equal(getCourseVideoLanguagePreference('course-2', storage), 'en')

  const lessons = [
    { videoUrl: 'english-1.mp4', languageVersions: { fr: { videoUrl: 'french-1.mp4' } } },
    { videoUrl: 'english-2.mp4', languageVersions: { fr: { videoUrl: 'french-2.mp4' } } },
    { videoUrl: 'english-3.mp4', languageVersions: { fr: { videoUrl: 'french-3.mp4' } } },
  ]
  assert.deepEqual(
    lessons.map((lesson) => resolveCourseVideoLanguage(
      lesson,
      getCourseVideoLanguagePreference('course-1', storage),
    )),
    ['fr', 'fr', 'fr'],
  )
  assert.equal(saveCourseVideoLanguagePreference('course-1', 'en', storage), true)
  assert.deepEqual(
    lessons.map((lesson) => resolveCourseVideoLanguage(
      lesson,
      getCourseVideoLanguagePreference('course-1', storage),
    )),
    ['en', 'en', 'en'],
  )
})

test('video and transcript tracks fall back only to tracks available for that lesson', () => {
  const lesson = {
    videoUrl: 'english.mp4',
    transcriptText: 'English transcript',
    languageVersions: {
      fr: { transcriptText: 'Transcription française' },
    },
  }

  assert.deepEqual(getCourseVideoLanguages(lesson), [])
  assert.deepEqual(getPlayableCourseVideoLanguages(lesson), ['en'])
  assert.equal(resolveCourseVideoLanguage(lesson, 'fr'), 'en')
  assert.equal(resolveCourseTranscriptLanguage(lesson, 'fr', 'en'), 'fr')
  assert.equal(resolveCourseTranscriptLanguage({ videoUrl: 'english.mp4' }, 'fr', 'en'), null)
  assert.equal(resolveCourseVideoLanguage({ languageVersions: { fr: { videoUrl: 'french.mp4' } } }, 'en'), 'fr')
  assert.equal(resolveCourseVideoLanguage({ videoUrl: 'english.mp4' }, 'fr'), 'en')
})
