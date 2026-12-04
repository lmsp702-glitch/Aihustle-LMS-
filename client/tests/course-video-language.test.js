import assert from 'node:assert/strict'
import test from 'node:test'
import {
  getCourseVideoLanguageVersion,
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
