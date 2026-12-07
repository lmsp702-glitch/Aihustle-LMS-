import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildQuizSubmissionAnswers,
  getQuestionKey,
  getQuizQuestionStatus,
  isQuizAnswerSaved,
  updateQuizAnswerMap,
  validateQuizQuestions,
} from './student-quiz-answers.js'

test('quiz submission payload includes all ten answers using canonical question IDs', () => {
  const questions = [
    { _id: 'ABCDEF0123456789ABCDEF01', type: 'multiple-choice', options: ['A', 'B'] },
    { _id: 'abcdef0123456789abcdef02', type: 'multiple-select', options: ['A', 'B', 'C'] },
    { _id: 'abcdef0123456789abcdef03', type: 'true-false', options: ['True', 'False'] },
    ...Array.from({ length: 7 }, (_, index) => ({
      _id: `abcdef0123456789abcde${String(index + 4).padStart(3, '0')}`,
      type: 'multiple-choice',
      options: ['A', 'B'],
    })),
  ]
  const answersByQuestionId = Object.fromEntries(questions.map((question, index) => [
    getQuestionKey(question),
    index === 1 ? [0, 2] : [index % question.options.length],
  ]))

  const result = buildQuizSubmissionAnswers(questions, answersByQuestionId)

  assert.equal(result.error, undefined)
  assert.equal(result.answers.length, 10)
  assert.deepEqual(result.answers[0], {
    questionId: 'abcdef0123456789abcdef01',
    selectedOptionIndices: [0],
  })
  assert.deepEqual(result.answers[1], {
    questionId: 'abcdef0123456789abcdef02',
    selectedOptionIndices: [0, 2],
  })
  assert.deepEqual(result.answers.map((answer) => answer.questionId), questions.map(getQuestionKey))
})

test('quiz submission reports a genuinely missing answer by question number', () => {
  const questions = [
    { _id: 'abcdef0123456789abcdef01', type: 'multiple-choice', options: ['A', 'B'] },
    { _id: 'abcdef0123456789abcdef02', type: 'true-false', options: ['True', 'False'] },
  ]

  assert.deepEqual(
    buildQuizSubmissionAnswers(questions, { [getQuestionKey(questions[1])]: [1] }),
    { error: 'Save answers for Question 1 before submitting the quiz.' },
  )
})

test('keeps five answers independent after navigating forward and backward', () => {
  const questions = Array.from({ length: 5 }, (_, index) => ({
    _id: `abcdef0123456789abcdef0${index}`,
    type: 'multiple-choice',
    options: ['A', 'B', 'C', 'D'],
  }))
  const selections = [0, 1, 2, 3, 0]
  let answers = {}

  questions.forEach((question, index) => {
    answers = updateQuizAnswerMap(answers, question, selections[index])
  })

  const answersWhenNavigatingBackward = [...questions].reverse().map((question) => (
    answers[getQuestionKey(question)]
  ))
  assert.deepEqual(answersWhenNavigatingBackward, [[0], [3], [2], [1], [0]])

  answers = updateQuizAnswerMap(answers, questions[1], 1)
  answers = updateQuizAnswerMap(answers, questions[0], 0)

  assert.deepEqual(
    buildQuizSubmissionAnswers(questions, answers).answers.map((answer) => answer.selectedOptionIndices),
    [[0], [1], [2], [3], [0]],
  )
  assert.deepEqual(validateQuizQuestions(questions), {})
})

test('reports all question numbers that do not have a saved current answer', () => {
  const questions = Array.from({ length: 3 }, (_, index) => ({
    _id: `abcdef0123456789abcdef0${index}`,
    type: 'multiple-choice',
    options: ['A', 'B'],
  }))
  const savedAnswers = {
    [getQuestionKey(questions[0])]: [0],
    [getQuestionKey(questions[2])]: [1],
  }
  const selectedAnswers = {
    ...savedAnswers,
    [getQuestionKey(questions[2])]: [0],
  }

  assert.deepEqual(
    buildQuizSubmissionAnswers(questions, savedAnswers, selectedAnswers),
    { error: 'Save answers for Questions 2, 3 before submitting the quiz.' },
  )
})

test('rejects a missing saved question ID before submitting answers', () => {
  assert.match(validateQuizQuestions([{ _id: 'local-question' }]).error, /valid saved question ID/)
})

test('tracks saved, opened, and unopened question states from confirmed answers', () => {
  const question = {
    _id: 'abcdef0123456789abcdef01',
    type: 'multiple-select',
    options: ['A', 'B', 'C'],
  }
  const unopenedQuestion = {
    ...question,
    _id: 'abcdef0123456789abcdef02',
  }
  const selectedAnswers = { [getQuestionKey(question)]: [0, 2] }

  assert.equal(getQuizQuestionStatus(question, 0, new Set([0]), selectedAnswers, {}), 'selected')
  assert.equal(getQuizQuestionStatus(question, 0, new Set([0]), {}, {}), 'opened')
  assert.equal(
    getQuizQuestionStatus(question, 0, new Set(), selectedAnswers, { [getQuestionKey(question)]: [0, 2] }),
    'saved',
  )
  assert.equal(getQuizQuestionStatus(unopenedQuestion, 1, new Set(), selectedAnswers, {}), 'unopened')

  const changedAnswers = updateQuizAnswerMap(selectedAnswers, question, 1)
  assert.equal(
    getQuizQuestionStatus(question, 0, new Set([0]), changedAnswers, { [getQuestionKey(question)]: [0, 2] }),
    'selected',
  )
  assert.equal(
    isQuizAnswerSaved(question, changedAnswers, { [getQuestionKey(question)]: changedAnswers[getQuestionKey(question)] }),
    true,
  )
})
