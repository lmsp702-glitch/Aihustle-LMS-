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

function hasAttentionQuestionVersionContent(version) {
  return Boolean(
    version.prompt.trim()
    || version.options.some((option) => option.trim())
    || version.correctOptionIndices.length
    || version.explanation.trim(),
  )
}

function isValidAttentionQuestionVersion(question, version, language) {
  if (!hasAttentionQuestionVersionContent(version)) return false
  const expectedBooleanOptions = language === 'fr' ? ['Vrai', 'Faux'] : ['True', 'False']
  return Boolean(
    version.prompt.trim()
    && version.options.length >= 2
    && version.options.length <= 10
    && version.options.every((option) => option.trim())
    && version.correctOptionIndices.length >= (question.type === 'multiple-select' ? 2 : 1)
    && (question.type === 'multiple-select' || version.correctOptionIndices.length === 1)
    && new Set(version.correctOptionIndices).size === version.correctOptionIndices.length
    && version.correctOptionIndices.every((index) => version.options[index]?.trim())
    && (question.type !== 'true-false'
      || (version.options.length === 2 && version.options.every((option, index) => option === expectedBooleanOptions[index])))
  )
}

export function isValidAttentionQuestionForLanguages(question, languages) {
  return typeof question.selectedForPlayback === 'boolean'
    && languages.length > 0
    && languages.every((language) => isValidAttentionQuestionVersion(
      question,
      getAttentionQuestionVersion(question, language),
      language,
    ))
}

export function createAttentionQuestionTranslations(question, generatedLanguage, enabledLanguages) {
  const localized = {
    prompt: question.prompt,
    options: question.options,
    correctOptionIndices: question.correctOptionIndices,
    explanation: question.explanation || '',
  }
  const languages = [...new Set([...enabledLanguages, generatedLanguage])]
  return Object.fromEntries(languages.map((language) => {
    if (language === generatedLanguage) return [language, localized]
    return [language, {
      prompt: '',
      options: question.type === 'true-false'
        ? language === 'fr' ? ['Vrai', 'Faux'] : ['True', 'False']
        : ['', ''],
      correctOptionIndices: [],
      explanation: '',
    }]
  }))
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
