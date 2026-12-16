import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createAttentionCheckSchedule,
  createAttentionQuestionTranslations,
  getAttentionCheckValidationError,
  getAttentionQuestionValidationError,
  getAttentionQuestionLanguages,
  getAttentionQuestionVersion,
  isValidAttentionQuestionForLanguages,
  removeAttentionQuestionLanguage,
  isAttentionQuestionSelectedForLanguage,
  serializeAttentionQuestionsByLanguage,
  splitAttentionQuestionsByLanguage,
  updateAttentionQuestionPlaybackSelection,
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

test('generated attention questions belong only to their generated language', () => {
  const generated = {
    type: 'multiple-choice',
    prompt: 'Question française ?',
    options: ['Réponse A', 'Réponse B'],
    correctOptionIndices: [0],
  }

  assert.deepEqual(
    createAttentionQuestionTranslations(generated, 'fr'),
    {
      fr: {
        prompt: 'Question française ?',
        options: ['Réponse A', 'Réponse B'],
        correctOptionIndices: [0],
        explanation: '',
      },
    },
  )
})

test('attention question languages keep independent question counts and reject incomplete entries', () => {
  const makeQuestion = (language, index) => ({
    type: 'multiple-choice',
    selectedForPlayback: false,
    translations: {
      [language]: {
        prompt: `${language} question ${index}`,
        options: ['First', 'Second'],
        correctOptionIndices: [0],
        explanation: '',
      },
    },
  })
  const questions = [
    makeQuestion('en', 1),
    makeQuestion('en', 2),
    makeQuestion('en', 3),
    makeQuestion('fr', 1),
    makeQuestion('fr', 2),
  ]

  assert.equal(questions.filter((question) => getAttentionQuestionLanguages(question).includes('en')).length, 3)
  assert.equal(questions.filter((question) => getAttentionQuestionLanguages(question).includes('fr')).length, 2)
  assert.equal(isValidAttentionQuestionForLanguages(questions[0], ['en', 'fr']), true)
  assert.equal(isValidAttentionQuestionForLanguages({
    ...questions[0],
    selectedForPlayback: true,
  }, ['en', 'fr']), false)
  assert.equal(isValidAttentionQuestionForLanguages({
    type: 'multiple-choice',
    selectedForPlayback: false,
    _draftLanguages: ['fr'],
    translations: { fr: { prompt: '', options: ['', ''], correctOptionIndices: [], explanation: '' } },
  }, ['en', 'fr']), false)
})

test('blank legacy placeholders stay hidden while explicitly added empty questions remain visible', () => {
  const question = {
    type: 'true-false',
    selectedForPlayback: false,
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

  assert.deepEqual(getAttentionQuestionLanguages(question), ['en'])
  assert.deepEqual(getAttentionQuestionLanguages({ ...question, _draftLanguages: ['fr'] }), ['en', 'fr'])
})

test('deleting one language version preserves the other and only removes the record when empty', () => {
  const question = {
    type: 'multiple-choice',
    prompt: 'Question in English',
    options: ['A', 'B'],
    correctOptionIndices: [0],
    selectedForPlayback: false,
    translations: {
      en: {
        prompt: 'Question in English',
        options: ['A', 'B'],
        correctOptionIndices: [0],
        explanation: '',
      },
      fr: {
        prompt: 'Question en français',
        options: ['Un', 'Deux'],
        correctOptionIndices: [1],
        explanation: '',
      },
    },
  }

  const afterEnglishDeletion = removeAttentionQuestionLanguage(question, 'en')
  assert.deepEqual(getAttentionQuestionLanguages(afterEnglishDeletion), ['fr'])
  assert.equal(getAttentionQuestionVersion(afterEnglishDeletion, 'fr').prompt, 'Question en français')
  assert.equal(question.translations.en.prompt, 'Question in English')
  assert.equal(removeAttentionQuestionLanguage(afterEnglishDeletion, 'fr'), null)
})

test('playback selections are independent by language and unchecking releases a slot', () => {
  const questions = [
    { selectedForPlayback: false },
    { selectedForPlayback: false },
  ]
  questions[0] = updateAttentionQuestionPlaybackSelection(questions[0], 'en', true)
  questions[1] = updateAttentionQuestionPlaybackSelection(questions[1], 'fr', true)

  assert.equal(questions.filter((question) => isAttentionQuestionSelectedForLanguage(question, 'en')).length, 1)
  assert.equal(questions.filter((question) => isAttentionQuestionSelectedForLanguage(question, 'fr')).length, 1)
  questions[0] = updateAttentionQuestionPlaybackSelection(questions[0], 'en', false)
  assert.equal(questions.filter((question) => isAttentionQuestionSelectedForLanguage(question, 'en')).length, 0)
  assert.equal(isAttentionQuestionSelectedForLanguage(questions[1], 'fr'), true)
})

test('English and French question lists and playback selections round-trip independently', () => {
  const savedQuestions = [
    ...[1, 2, 3].map((index) => ({
      _id: `english-${index}`,
      type: 'multiple-choice',
      prompt: `English question ${index}`,
      options: ['First', 'Second'],
      correctOptionIndices: [0],
      selectedForPlaybackByLanguage: { en: index <= 2 },
      translations: {
        en: {
          prompt: `English question ${index}`,
          options: ['First', 'Second'],
          correctOptionIndices: [0],
          explanation: '',
        },
      },
    })),
    ...[1, 2].map((index) => ({
      _id: `french-${index}`,
      type: 'multiple-choice',
      selectedForPlaybackByLanguage: { fr: index <= 2 },
      translations: {
        fr: {
          prompt: `Question française ${index}`,
          options: ['Première', 'Deuxième'],
          correctOptionIndices: [1],
          explanation: '',
        },
      },
    })),
  ]

  const lists = splitAttentionQuestionsByLanguage(savedQuestions)
  assert.equal(lists.en.length, 3)
  assert.equal(lists.fr.length, 2)
  lists.en[0] = updateAttentionQuestionVersion(lists.en[0], 'en', 'prompt', 'Edited English question')
  assert.equal(getAttentionQuestionVersion(lists.fr[0], 'fr').prompt, 'Question française 1')
  assert.equal(
    lists.en.filter((question) => isAttentionQuestionSelectedForLanguage(question, 'en')).length,
    2,
  )
  assert.equal(
    lists.fr.filter((question) => isAttentionQuestionSelectedForLanguage(question, 'fr')).length,
    2,
  )
  const attentionCheck = {
    enabled: true,
    questionsDuringVideo: 2,
    minIntervalSeconds: 30,
    maxIntervalSeconds: 60,
    questionsByLanguage: lists,
  }
  assert.equal(getAttentionCheckValidationError(attentionCheck, ['en', 'fr']), '')

  const reloadedLists = splitAttentionQuestionsByLanguage(
    serializeAttentionQuestionsByLanguage(lists, () => 'generated-id'),
  )
  assert.equal(reloadedLists.en.length, 3)
  assert.equal(reloadedLists.fr.length, 2)
  assert.equal(getAttentionQuestionVersion(reloadedLists.en[0], 'en').prompt, 'Edited English question')
  assert.equal(getAttentionQuestionVersion(reloadedLists.fr[0], 'fr').prompt, 'Question française 1')
  assert.equal(
    reloadedLists.en.filter((question) => isAttentionQuestionSelectedForLanguage(question, 'en')).length,
    2,
  )
  assert.equal(
    reloadedLists.fr.filter((question) => isAttentionQuestionSelectedForLanguage(question, 'fr')).length,
    2,
  )
  assert.equal(
    getAttentionCheckValidationError({ ...attentionCheck, questionsByLanguage: reloadedLists }, ['en', 'fr']),
    '',
  )
})

test('bilingual saved questions retain their persisted record and language-specific selections', () => {
  const savedQuestion = {
    _id: 'shared-question',
    type: 'multiple-choice',
    prompt: 'English prompt',
    options: ['Yes', 'No'],
    correctOptionIndices: [0],
    selectedForPlayback: true,
    selectedForPlaybackByLanguage: { en: true, fr: false },
    translations: {
      en: {
        prompt: 'English prompt',
        options: ['Yes', 'No'],
        correctOptionIndices: [0],
        explanation: '',
      },
      fr: {
        prompt: 'Question française',
        options: ['Oui', 'Non'],
        correctOptionIndices: [1],
        explanation: '',
      },
    },
  }
  const lists = splitAttentionQuestionsByLanguage([savedQuestion])
  const [serializedQuestion] = serializeAttentionQuestionsByLanguage(lists, () => 'generated-id')

  assert.equal(lists.en.length, 1)
  assert.equal(lists.fr.length, 1)
  assert.equal(serializedQuestion._id, savedQuestion._id)
  assert.deepEqual(serializedQuestion.selectedForPlaybackByLanguage, { en: true, fr: false })
  assert.deepEqual(serializedQuestion.translations, savedQuestion.translations)
})

test('question splitting and serialization preserve saved records with no complete language version', () => {
  const incompleteQuestion = {
    _id: 'legacy-empty',
    type: 'multiple-choice',
    prompt: '',
    options: ['', ''],
    correctOptionIndices: [],
    translations: {},
  }
  const lists = splitAttentionQuestionsByLanguage([incompleteQuestion])

  assert.equal(lists.en.length, 0)
  assert.equal(lists.fr.length, 0)
  assert.deepEqual(lists.unassigned, [incompleteQuestion])
  assert.deepEqual(
    serializeAttentionQuestionsByLanguage(lists, () => 'generated-id', lists.unassigned),
    [{
      _id: 'legacy-empty',
      prompt: '',
      type: 'multiple-choice',
      options: ['', ''],
      correctOptionIndices: [],
      explanation: '',
      selectedForPlayback: false,
      translations: {},
    }],
  )
})

test('save diagnostics identify the exact language question missing a correct answer', () => {
  const question = {
    type: 'multiple-choice',
    selectedForPlayback: false,
    _draftLanguages: ['fr'],
    translations: {
      fr: {
        prompt: 'Quelle commande affiche la version ?',
        options: ['python3.run', 'install python'],
        correctOptionIndices: [],
        explanation: 'Les commandes permettent de vérifier la version.',
      },
    },
  }

  assert.equal(
    getAttentionQuestionValidationError(question, ['en', 'fr'], { fr: 2 }),
    'Question 2 (French): Select a correct answer.',
  )
  question.translations.fr.correctOptionIndices = [0]
  assert.equal(getAttentionQuestionValidationError(question, ['en', 'fr'], { fr: 2 }), '')
})

test('attention-check save diagnostics identify invalid intervals and language selection counts', () => {
  const attentionCheck = {
    enabled: false,
    questionsDuringVideo: 2,
    minIntervalSeconds: 10,
    maxIntervalSeconds: 30,
    questionsByLanguage: { en: [], fr: [] },
  }

  attentionCheck.minIntervalSeconds = 9
  assert.equal(
    getAttentionCheckValidationError(attentionCheck, ['en']),
    'Set the minimum attention-check interval to a whole number from 10 to 7200 seconds.',
  )

  attentionCheck.minIntervalSeconds = 10
  attentionCheck.maxIntervalSeconds = 9
  assert.equal(
    getAttentionCheckValidationError(attentionCheck, ['en']),
    'Set the maximum attention-check interval to a whole number from 10 to 7200 seconds.',
  )

  attentionCheck.maxIntervalSeconds = 30
  attentionCheck.questionsByLanguage.fr = [
    { selectedForPlayback: true, selectedForPlaybackByLanguage: { fr: true } },
    { selectedForPlayback: true, selectedForPlaybackByLanguage: { fr: true } },
    { selectedForPlayback: true, selectedForPlaybackByLanguage: { fr: true } },
  ]
  assert.equal(
    getAttentionCheckValidationError(attentionCheck, ['en']),
    'French playback selection has 3 questions; the configured limit is 2.',
  )

  attentionCheck.questionsByLanguage.fr = []
  attentionCheck.enabled = true
  assert.equal(
    getAttentionCheckValidationError(attentionCheck, ['en']),
    'Select exactly 2 English playback questions; currently 0 are selected.',
  )

  attentionCheck.enabled = false
  attentionCheck.questionsByLanguage.fr = [{
    type: 'multiple-choice',
    selectedForPlayback: false,
    translations: {
      fr: {
        prompt: 'Question complète',
        options: ['Correcte', 'Incorrecte'],
        correctOptionIndices: [0],
        explanation: '',
      },
    },
  }]
  assert.equal(getAttentionCheckValidationError(attentionCheck, ['en']), '')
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
    createAttentionQuestionTranslations(question, 'en'),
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
