export function createAttentionCheckSchedule(durationSeconds, questionCount, minIntervalSeconds, maxIntervalSeconds, random = Math.random) {
  const duration = Number(durationSeconds)
  const count = Number(questionCount)
  const minInterval = Number(minIntervalSeconds)
  const maxInterval = Number(maxIntervalSeconds)

  if (
    !Number.isFinite(duration)
    || !Number.isInteger(count)
    || count < 1
    || !Number.isFinite(minInterval)
    || !Number.isFinite(maxInterval)
    || minInterval < 1
    || maxInterval < minInterval
    || duration < count * minInterval
  ) {
    throw new Error('The video duration cannot fit the configured attention checks and intervals.')
  }

  let position = 0
  const schedule = []
  for (let index = 0; index < count; index += 1) {
    const remainingQuestions = count - index - 1
    const high = Math.min(maxInterval, duration - position - remainingQuestions * minInterval)
    if (high < minInterval) {
      throw new Error('The video duration cannot fit the configured attention checks and intervals.')
    }
    const boundedRandom = Math.min(1, Math.max(0, random()))
    position += minInterval + boundedRandom * (high - minInterval)
    schedule.push(position)
  }

  return schedule
}

export function getAttentionQuestionVersion(question, language) {
  const savedVersion = question?.translations?.[language]
  if (language === 'en') {
    return {
      prompt: typeof savedVersion?.prompt === 'string' ? savedVersion.prompt : typeof question?.prompt === 'string' ? question.prompt : '',
      options: Array.isArray(savedVersion?.options) ? savedVersion.options : Array.isArray(question?.options) ? question.options : [],
      correctOptionIndices: Array.isArray(savedVersion?.correctOptionIndices)
        ? savedVersion.correctOptionIndices
        : Array.isArray(question?.correctOptionIndices) ? question.correctOptionIndices : [],
      explanation: typeof savedVersion?.explanation === 'string'
        ? savedVersion.explanation
        : typeof question?.explanation === 'string' ? question.explanation : '',
    }
  }
  if (savedVersion && typeof savedVersion === 'object') {
    return {
      prompt: typeof savedVersion.prompt === 'string' ? savedVersion.prompt : '',
      options: Array.isArray(savedVersion.options) ? savedVersion.options : [],
      correctOptionIndices: Array.isArray(savedVersion.correctOptionIndices) ? savedVersion.correctOptionIndices : [],
      explanation: typeof savedVersion.explanation === 'string' ? savedVersion.explanation : '',
    }
  }
  return {
    prompt: '',
    options: question?.type === 'true-false' ? ['Vrai', 'Faux'] : ['', ''],
    correctOptionIndices: [],
    explanation: '',
  }
}

function hasAttentionQuestionVersionContent(version, question, language) {
  const booleanOptions = language === 'fr' ? ['Vrai', 'Faux'] : ['True', 'False']
  const isDefaultBooleanOptions = question?.type === 'true-false'
    && version.options.length === 2
    && version.options.every((option, index) => option === booleanOptions[index])
  return Boolean(
    (typeof version.prompt === 'string' && version.prompt.trim())
    || (!isDefaultBooleanOptions && version.options.some((option) => typeof option === 'string' && option.trim()))
    || (typeof version.explanation === 'string' && version.explanation.trim()),
  )
}

export function getAttentionQuestionLanguages(question, languages = ['en', 'fr']) {
  return languages.filter((language) => (
    question?._draftLanguages?.includes(language)
    || hasAttentionQuestionVersionContent(getAttentionQuestionVersion(question, language), question, language)
  ))
}

export function splitAttentionQuestionsByLanguage(questions) {
  const questionLists = { en: [], fr: [], unassigned: [] }
  for (const [questionIndex, question] of (questions || []).entries()) {
    const sourceId = question._id || question.questionId || question._localId || `saved-question-${questionIndex}`
    const languages = getAttentionQuestionLanguages(question)
    if (!languages.length) {
      questionLists.unassigned.push({ ...question })
      continue
    }
    for (const language of languages) {
      const questionData = { ...question }
      delete questionData.selectedForPlaybackByLanguage
      delete questionData.translations
      delete questionData._draftLanguages
      const version = getAttentionQuestionVersion(question, language)
      const selectedForPlayback = isAttentionQuestionSelectedForLanguage(question, language)
      const english = language === 'en'
        ? version
        : { prompt: '', options: [], correctOptionIndices: [], explanation: '' }
      questionLists[language].push({
        ...questionData,
        _id: question._id || question.questionId,
        _sourceId: String(sourceId),
        _localId: `${question._localId || sourceId}-${language}`,
        ...english,
        type: question.type || 'multiple-choice',
        selectedForPlayback,
        selectedForPlaybackByLanguage: { [language]: selectedForPlayback },
        translations: { [language]: version },
      })
    }
  }
  return questionLists
}

export function serializeAttentionQuestionsByLanguage(questionLists, createId, unassignedQuestions = []) {
  const serializedQuestions = []
  const groupedQuestions = new Map()
  const usedIds = new Set()
  for (const language of ['en', 'fr']) {
    for (const question of questionLists?.[language] || []) {
      const type = question.type || 'multiple-choice'
      const sourceId = String(question._sourceId || question._id || question._localId)
      const groupKey = `${sourceId}:${type}`
      let serializedQuestion = groupedQuestions.get(groupKey)
      if (!serializedQuestion) {
        let id = question._id
        if (!id) {
          if (typeof createId !== 'function') {
            throw new Error('A question ID generator is required to save attention questions.')
          }
          id = createId()
        }
        if (usedIds.has(String(id))) {
          if (typeof createId !== 'function') {
            throw new Error('A question ID generator is required when localized question types differ.')
          }
          id = createId()
        }
        usedIds.add(String(id))
        serializedQuestion = {
          ...(id ? { _id: id } : {}),
          prompt: '',
          type,
          options: [],
          correctOptionIndices: [],
          explanation: '',
          selectedForPlayback: false,
          selectedForPlaybackByLanguage: {},
          translations: {},
        }
        groupedQuestions.set(groupKey, serializedQuestion)
        serializedQuestions.push(serializedQuestion)
      }

      const version = getAttentionQuestionVersion(question, language)
      serializedQuestion.translations[language] = {
        prompt: version.prompt,
        options: version.options,
        correctOptionIndices: version.correctOptionIndices,
        explanation: version.explanation,
      }
      serializedQuestion.selectedForPlaybackByLanguage[language] = isAttentionQuestionSelectedForLanguage(question, language)
      if (language === 'en') {
        serializedQuestion.prompt = version.prompt
        serializedQuestion.options = version.options
        serializedQuestion.correctOptionIndices = version.correctOptionIndices
        serializedQuestion.explanation = version.explanation
      }
      serializedQuestion.selectedForPlayback = Object.values(serializedQuestion.selectedForPlaybackByLanguage).some(Boolean)
    }
  }
  for (const question of unassignedQuestions) {
    serializedQuestions.push({
      ...(question._id ? { _id: question._id } : {}),
      prompt: question.prompt || '',
      type: question.type || 'multiple-choice',
      options: Array.isArray(question.options) ? question.options : [],
      correctOptionIndices: Array.isArray(question.correctOptionIndices) ? question.correctOptionIndices : [],
      explanation: question.explanation || '',
      selectedForPlayback: question.selectedForPlayback === true,
      ...(question.selectedForPlaybackByLanguage ? {
        selectedForPlaybackByLanguage: { ...question.selectedForPlaybackByLanguage },
      } : {}),
      translations: { ...(question.translations || {}) },
    })
  }
  return serializedQuestions
}

export function removeAttentionQuestionLanguage(question, language) {
  const remainingLanguages = getAttentionQuestionLanguages(question)
    .filter((questionLanguage) => questionLanguage !== language)
  if (remainingLanguages.length === 0) return null

  const translations = { ...(question.translations || {}) }
  delete translations[language]
  const selectedForPlaybackByLanguage = {
    en: question.selectedForPlaybackByLanguage?.en ?? question.selectedForPlayback === true,
    fr: question.selectedForPlaybackByLanguage?.fr ?? question.selectedForPlayback === true,
    [language]: false,
  }
  return {
    ...question,
    ...(language === 'en'
      ? { prompt: '', options: ['', ''], correctOptionIndices: [], explanation: '' }
      : {}),
    _draftLanguages: (question._draftLanguages || [])
      .filter((draftLanguage) => draftLanguage !== language),
    selectedForPlayback: Object.values(selectedForPlaybackByLanguage).some(Boolean),
    selectedForPlaybackByLanguage,
    translations,
  }
}

export function isAttentionQuestionSelectedForLanguage(question, language) {
  if (!question || typeof question !== 'object') return false
  return question.selectedForPlaybackByLanguage
    ? question.selectedForPlaybackByLanguage[language] === true
    : question.selectedForPlayback === true
}

export function updateAttentionQuestionPlaybackSelection(question, language, selected) {
  const selectedForPlaybackByLanguage = {
    en: question.selectedForPlaybackByLanguage?.en ?? question.selectedForPlayback === true,
    fr: question.selectedForPlaybackByLanguage?.fr ?? question.selectedForPlayback === true,
    [language]: selected,
  }
  return {
    ...question,
    selectedForPlayback: Object.values(selectedForPlaybackByLanguage).some(Boolean),
    selectedForPlaybackByLanguage,
  }
}

export function getAttentionCheckValidationError(attentionCheck, videoLanguages) {
  const questionCount = Number(attentionCheck.questionsDuringVideo)
  const minimumInterval = Number(attentionCheck.minIntervalSeconds)
  const maximumInterval = Number(attentionCheck.maxIntervalSeconds)
  const questionLists = attentionCheck.questionsByLanguage || { en: [], fr: [] }
  if (!Number.isInteger(questionCount) || questionCount < 1 || questionCount > 100) {
    return 'Set the number of questions during the video to a whole number from 1 to 100.'
  }
  if (!Number.isInteger(minimumInterval) || minimumInterval < 10 || minimumInterval > 7200) {
    return 'Set the minimum attention-check interval to a whole number from 10 to 7200 seconds.'
  }
  if (!Number.isInteger(maximumInterval) || maximumInterval < 10 || maximumInterval > 7200) {
    return 'Set the maximum attention-check interval to a whole number from 10 to 7200 seconds.'
  }
  if (maximumInterval < minimumInterval) {
    return 'The maximum attention-check interval must be greater than or equal to the minimum interval.'
  }
  if (!['en', 'fr'].every((language) => Array.isArray(questionLists[language]))) {
    return 'English and French attention-check questions must be lists.'
  }

  for (const language of ['en', 'fr']) {
    const questions = questionLists[language]
    const selectedCount = questions.filter((question) => (
      isAttentionQuestionSelectedForLanguage(question, language)
    )).length
    if (selectedCount > questionCount) {
      const languageLabel = language === 'fr' ? 'French' : 'English'
      return `${languageLabel} playback selection has ${selectedCount} questions; the configured limit is ${questionCount}.`
    }
    if (attentionCheck.enabled && videoLanguages.includes(language) && selectedCount !== questionCount) {
      const languageLabel = language === 'fr' ? 'French' : 'English'
      return `Select exactly ${questionCount} ${languageLabel} playback questions; currently ${selectedCount} are selected.`
    }
  }

  for (const language of ['en', 'fr']) {
    for (const [questionIndex, question] of questionLists[language].entries()) {
      const localizedQuestion = {
        ...question,
        _draftLanguages: question._draftLanguages || [language],
        selectedForPlayback: question.selectedForPlayback === true,
        selectedForPlaybackByLanguage: {
          [language]: isAttentionQuestionSelectedForLanguage(question, language),
        },
        translations: {
          ...(question.translations || {}),
          [language]: getAttentionQuestionVersion(question, language),
        },
      }
      const questionError = getAttentionQuestionValidationError(
        localizedQuestion,
        [language],
        { [language]: questionIndex + 1, default: questionIndex + 1 },
      )
      if (questionError) return questionError
    }
  }
  return ''
}

function attentionQuestionVersionError(question, version, language) {
  const label = language === 'fr' ? 'French' : 'English'
  if (!version.prompt.trim()) return 'Enter the question text.'
  if (version.options.length < 2) return 'Add at least two answer options.'
  if (version.options.length > 10) return 'Remove answer options; the maximum is 10.'
  const emptyOptionIndex = version.options.findIndex((option) => typeof option !== 'string' || !option.trim())
  if (emptyOptionIndex >= 0) return `Complete answer option ${emptyOptionIndex + 1}.`

  const minimumCorrectAnswers = question.type === 'multiple-select' ? 2 : 1
  if (version.correctOptionIndices.length < minimumCorrectAnswers) {
    return question.type === 'multiple-select'
      ? 'Select at least two correct answers.'
      : 'Select a correct answer.'
  }
  if (question.type !== 'multiple-select' && version.correctOptionIndices.length !== 1) {
    return 'Select exactly one correct answer.'
  }
  if (new Set(version.correctOptionIndices).size !== version.correctOptionIndices.length) {
    return 'Remove duplicate correct answers.'
  }
  if (version.correctOptionIndices.some((index) => (
    !Number.isInteger(index) || index < 0 || index >= version.options.length
  ))) {
    return 'Select a valid correct answer option.'
  }

  const expectedBooleanOptions = language === 'fr' ? ['Vrai', 'Faux'] : ['True', 'False']
  if (
    question.type === 'true-false'
    && (version.options.length !== 2 || !version.options.every((option, index) => option === expectedBooleanOptions[index]))
  ) {
    return `Use ${expectedBooleanOptions.join(' and ')} for the ${label.toLowerCase()} true/false options.`
  }
  return ''
}

export function getAttentionQuestionValidationError(question, languages, questionNumbers = {}) {
  if (!question || typeof question !== 'object') {
    const number = questionNumbers.default ? ` ${questionNumbers.default}` : ''
    return `Question${number}: question data is invalid.`
  }
  if (typeof question.selectedForPlayback !== 'boolean') {
    return 'Playback selection is invalid for an attention question.'
  }
  const availableLanguages = getAttentionQuestionLanguages(question)
  const selectedLanguages = question.selectedForPlaybackByLanguage
    ? ['en', 'fr'].filter((language) => question.selectedForPlaybackByLanguage[language] === true)
    : question.selectedForPlayback ? languages : []
  const validationLanguages = [...new Set([...availableLanguages, ...selectedLanguages])]
  if (!validationLanguages.length) {
    const number = questionNumbers.default ? ` ${questionNumbers.default}` : ''
    return `Question${number}: add an English or French question version.`
  }

  for (const language of validationLanguages) {
    const languageLabel = language === 'fr' ? 'French' : 'English'
    const questionNumber = questionNumbers[language] || questionNumbers.default || ''
    const label = `Question ${questionNumber} (${languageLabel})`.trim()
    if (!availableLanguages.includes(language)) {
      return `${label}: add a ${languageLabel.toLowerCase()} question version before selecting it for playback.`
    }
    const error = attentionQuestionVersionError(
      question,
      getAttentionQuestionVersion(question, language),
      language,
    )
    if (error) return `${label}: ${error}`
  }
  return ''
}

export function isValidAttentionQuestionForLanguages(question, languages) {
  return languages.length > 0
    && !getAttentionQuestionValidationError(question, languages)
}

export function createAttentionQuestionTranslations(question, generatedLanguage) {
  const localized = {
    prompt: question.prompt,
    options: question.options,
    correctOptionIndices: question.correctOptionIndices,
    explanation: question.explanation || '',
  }
  return { [generatedLanguage]: localized }
}

export function updateAttentionQuestionVersion(question, language, field, value) {
  const version = getAttentionQuestionVersion(question, language)
  const updatedVersion = { ...version, [field]: value }
  const updatedTranslations = {
    ...(question?.translations || {}),
    [language]: updatedVersion,
  }
  return language === 'en'
    ? { ...question, ...updatedVersion, translations: updatedTranslations }
    : { ...question, translations: updatedTranslations }
}

export function getAttentionCheckCopy(language) {
  return language === 'fr'
    ? {
      loading: 'Chargement du contrôle d’attention…',
      remaining: (seconds) => `Temps restant : ${seconds} s`,
      expired: 'Le délai de réponse est terminé.',
      recording: 'Enregistrement…',
      submit: 'Envoyer la réponse',
      unavailable: 'Aucune question de vérification n’est disponible dans cette langue.',
      retry: 'Réessayer le contrôle d’attention',
      responseError: 'Votre réponse au contrôle d’attention n’a pas pu être enregistrée.',
      questionError: 'Le contrôle d’attention n’a pas pu être chargé.',
    }
    : {
      loading: 'Loading attention check…',
      remaining: (seconds) => `Time remaining: ${seconds}s`,
      expired: 'The response window has ended.',
      recording: 'Recording…',
      submit: 'Submit answer',
      unavailable: 'No attention-check questions are available in this language.',
      retry: 'Retry attention check',
      responseError: 'Your attention check response could not be recorded.',
      questionError: 'The attention check could not be loaded.',
    }
}
