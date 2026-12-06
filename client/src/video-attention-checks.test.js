import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createAttentionQuestionTranslations,
  createAttentionCheckSchedule,
  getAttentionQuestionVersion,
  isValidAttentionQuestionForLanguages,
  updateAttentionQuestionVersion,
} from './video-attention-checks.js'
import { getCourseVideoLanguages } from './course-video-language.js'

test('attention check intervals between questions stay within configured bounds', () => {
  const duration = 180
  const schedule = createAttentionCheckSchedule(duration, 3, 30, 60, () => 0.5)
  const intervals = [schedule[0], ...schedule.slice(1).map((position, index) => position - schedule[index])]

  assert.equal(schedule.length, 3)
  assert.ok(intervals.every((interval) => interval >= 30 && interval <= 60))
})

test('a single attention check fits in a longer video when its first interval is valid', () => {
  const schedule = createAttentionCheckSchedule(190, 1, 30, 75, () => 0.5)

  assert.deepEqual(schedule, [52.5])
})

test('attention check scheduling rejects video durations that cannot fit all intervals', () => {
  assert.throws(
    () => createAttentionCheckSchedule(39, 2, 20, 40),
    /cannot fit the configured attention checks/i,
  )
})

test('English legacy attention questions stay readable without a French fallback', () => {
  const question = {
    prompt: 'Which answer is correct?',
    options: ['First', 'Second'],
    correctOptionIndices: [1],
  }

  assert.equal(getAttentionQuestionVersion(question, 'en').prompt, question.prompt)
  assert.equal(getAttentionQuestionVersion(question, 'fr').prompt, '')
  assert.deepEqual(getAttentionQuestionVersion(question, 'fr').options, ['', ''])
})

test('updating one attention question language preserves the other translation', () => {
  const question = {
    prompt: 'What is evaporation?',
    options: ['Liquid to gas', 'Gas to liquid'],
    correctOptionIndices: [0],
    translations: {
      fr: {
        prompt: 'Qu’est-ce que l’évaporation ?',
        options: ['Liquide vers gaz', 'Gaz vers liquide'],
        correctOptionIndices: [0],
      },
    },
  }

  const updated = updateAttentionQuestionVersion(question, 'en', 'prompt', 'Define evaporation.')

  assert.equal(updated.prompt, 'Define evaporation.')
  assert.equal(getAttentionQuestionVersion(updated, 'fr').prompt, question.translations.fr.prompt)
})

test('English-only lessons require English and omit generated French placeholders', () => {
  const lesson = {
    videoUrl: 'english.mp4',
    videoPublicId: 'english-video',
    languageVersions: {},
  }
  const question = {
    type: 'true-false',
    selectedForPlayback: true,
    prompt: 'The Earth orbits the Sun.',
    options: ['True', 'False'],
    correctOptionIndices: [0],
    translations: {
      en: {
        prompt: 'The Earth orbits the Sun.',
        options: ['True', 'False'],
        correctOptionIndices: [0],
        explanation: '',
      },
      fr: {
        prompt: '',
        options: ['Vrai', 'Faux'],
        correctOptionIndices: [],
        explanation: '',
      },
    },
  }

  assert.deepEqual(getCourseVideoLanguages(lesson), ['en'])
  assert.equal(isValidAttentionQuestionForLanguages(question, getCourseVideoLanguages(lesson)), true)
  assert.deepEqual(
    createAttentionQuestionTranslations(question, 'en', ['en']),
    { en: question.translations.en },
  )
})

test('bilingual lessons require complete English and French question versions', () => {
  const lesson = {
    videoUrl: 'english.mp4',
    videoPublicId: 'english-video',
    languageVersions: {
      fr: { videoUrl: 'french.mp4', videoPublicId: 'french-video' },
    },
  }
  const question = {
    type: 'true-false',
    selectedForPlayback: true,
    prompt: 'The Earth orbits the Sun.',
    options: ['True', 'False'],
    correctOptionIndices: [0],
    translations: {
      en: {
        prompt: 'The Earth orbits the Sun.',
        options: ['True', 'False'],
        correctOptionIndices: [0],
        explanation: '',
      },
      fr: {
        prompt: '',
        options: ['Vrai', 'Faux'],
        correctOptionIndices: [],
        explanation: '',
      },
    },
  }

  assert.deepEqual(getCourseVideoLanguages(lesson), ['en', 'fr'])
  assert.equal(isValidAttentionQuestionForLanguages(question, getCourseVideoLanguages(lesson)), false)
  question.translations.fr = {
    prompt: 'La Terre tourne autour du Soleil.',
    options: ['Vrai', 'Faux'],
    correctOptionIndices: [0],
    explanation: '',
  }
  assert.equal(isValidAttentionQuestionForLanguages(question, getCourseVideoLanguages(lesson)), true)
})
