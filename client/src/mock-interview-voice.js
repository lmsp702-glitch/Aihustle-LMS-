const COMMAND_PHRASES = [
  {
    command: 'explain',
    phrases: [
      'can you explain the question',
      'could you explain the question',
      'please explain the question',
      'explain the question',
      'clarify the question',
      'what does this question mean',
      'pouvez vous expliquer la question',
      'peux tu expliquer la question',
      'explique la question',
      'expliquez la question',
      'expliquer la question',
    ],
  },
  {
    command: 'repeat',
    phrases: [
      'can you repeat the question',
      'could you repeat the question',
      'please repeat the question',
      'repeat the question',
      'repeat question',
      'say that again',
      'pouvez vous repeter la question',
      'peux tu repeter la question',
      'repete la question',
      'repetez la question',
      'repeter la question',
      'redites la question',
    ],
  },
  {
    command: 'skip',
    phrases: [
      'skip the question',
      'skip this question',
      'skip question',
      'next question',
      'passer la question',
      'passer cette question',
      'passe la question',
      'passez la question',
      'question suivante',
      'ignorer la question',
    ],
  },
  {
    command: 'done',
    phrases: [
      "i'm done",
      'im done',
      'i am done',
      "that's my answer",
      'thats my answer',
      'that is my answer',
      "i'm finished",
      'im finished',
      'i am finished',
      "j'ai termine",
      'j ai termine',
      'jai termine',
      "j'ai fini",
      'j ai fini',
      'jai fini',
      "c'est termine",
      'c est termine',
      "c'est fini",
      'c est fini',
      'voila ma reponse',
    ],
  },
]

function normalizeToken(token) {
  return String(token || '')
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/-/g, ' ')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, '')
    .trim()
}

export function normalizeSpeechCommandText(text) {
  if (typeof text !== 'string') return ''
  return text
    .split(/\s+/)
    .flatMap((raw) => raw.replace(/-/g, ' ').split(/\s+/))
    .map(normalizeToken)
    .filter(Boolean)
    .join(' ')
}

const POLITE_SUFFIXES = [
  "s'il vous plait",
  's il vous plait',
  "s'il te plait",
  's il te plait',
  'thank you',
  'thanks',
  'please',
  'merci',
]

function stripTrailingWords(rawText, wordsToStrip) {
  if (wordsToStrip <= 0) return String(rawText || '').trim()
  const rawTokens = String(rawText || '').trim().split(/\s+/).filter(Boolean)
  let remainingToStrip = wordsToStrip

  while (rawTokens.length > 0 && remainingToStrip > 0) {
    const lastToken = rawTokens.pop()
    const subParts = lastToken
      .replace(/-/g, ' ')
      .split(/\s+/)
      .map(normalizeToken)
      .filter(Boolean)
    remainingToStrip -= subParts.length
  }

  return rawTokens.join(' ').replace(/[,;:\s]+$/, '').trim()
}

export function detectVoiceCommand(transcript) {
  if (typeof transcript !== 'string' || !transcript.trim()) {
    return { command: null, answerText: '' }
  }

  const normalized = normalizeSpeechCommandText(transcript)
  if (!normalized) {
    return { command: null, answerText: transcript.trim() }
  }

  let candidateWords = normalized.split(' ')
  let politeWordsCount = 0
  for (const suffix of POLITE_SUFFIXES) {
    const suffixWords = normalizeSpeechCommandText(suffix).split(' ')
    if (
      candidateWords.length > suffixWords.length
      && candidateWords.slice(candidateWords.length - suffixWords.length).join(' ') === suffixWords.join(' ')
    ) {
      candidateWords = candidateWords.slice(0, candidateWords.length - suffixWords.length)
      politeWordsCount = suffixWords.length
      break
    }
  }

  for (const group of COMMAND_PHRASES) {
    const sortedPhrases = [...group.phrases].sort((a, b) => b.length - a.length)
    for (const phrase of sortedPhrases) {
      const normalizedPhrase = normalizeSpeechCommandText(phrase)
      const phraseWords = normalizedPhrase.split(' ')
      if (candidateWords.length < phraseWords.length) continue

      const tail = candidateWords.slice(candidateWords.length - phraseWords.length).join(' ')
      if (tail === normalizedPhrase) {
        const answerText = stripTrailingWords(transcript, phraseWords.length + politeWordsCount)
        return {
          command: group.command,
          answerText,
        }
      }
    }
  }

  return {
    command: null,
    answerText: transcript.trim(),
  }
}

const FEMALE_VOICE_PATTERNS = [
  /\bfemale\b/,
  /\bfemme\b/,
  /\bwoman\b/,
  /\bgirl\b/,
  /\b(zira|hazel|susan|linda|catherine|heera|aria|jenny|michelle|ava|emma|sonia|libby|maisie|clara|natasha|neerja|emily|molly|ana|serena|samantha|victoria|karen|moira|tessa|fiona|kate|allison|zoe|hortense|julie|caroline|denise|celine|eloise|charline|ariane|vivienne|brigitte|sylvie|nathalie|lea|amelie|audrey|aurelie|marie|chloe|virginie)\b/,
  /\bgoogle us english\b/,
  /\bgoogle francais\b/,
]

const MALE_VOICE_PATTERNS = [
  /\bmale\b/,
  /\bhomme\b/,
  /\bman\b/,
  /\bboy\b/,
  /\b(david|mark|george|richard|james|ryan|guy|andrew|brian|christopher|eric|jacob|davis|tony|jason|steffan|william|daniel|alex|fred|lee|oliver|paul|claude|henri|jerome|alain|remy|antoine|thomas|nicolas|jean|gilles|sebastien|matthieu|maurice|ravi|sean)\b/,
]

function normalizeVoiceMeta(voice) {
  const raw = `${voice?.name || ''} ${voice?.voiceURI || ''}`
  return raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[-_]+/g, ' ')
    .trim()
}

export function classifyVoiceGender(voice) {
  if (!voice || typeof voice !== 'object') return 'unknown'
  if (voice.gender === 'female' || voice.gender === 'male') return voice.gender

  const normalized = normalizeVoiceMeta(voice)
  if (!normalized) return 'unknown'

  const matchesFemale = FEMALE_VOICE_PATTERNS.some((pattern) => pattern.test(normalized))
  const matchesMale = MALE_VOICE_PATTERNS.some((pattern) => pattern.test(normalized))

  if (matchesFemale && !matchesMale) return 'female'
  if (matchesMale && !matchesFemale) return 'male'
  if (/\bfemale\b|\bfemme\b/.test(normalized)) return 'female'
  if (/\bmale\b|\bhomme\b/.test(normalized)) return 'male'
  return 'unknown'
}

function getLocaleRank(langTag, isFrench) {
  const normalized = String(langTag || '').toLowerCase().replace('_', '-')
  const preferredOrder = isFrench ? ['fr-fr', 'fr-ca', 'fr'] : ['en-us', 'en-gb', 'en']
  const idx = preferredOrder.indexOf(normalized)
  return idx >= 0 ? idx : preferredOrder.length
}

export function selectSpeechSynthesisVoice(voices, language, preferredGender = '') {
  const normalizedGender = preferredGender === 'female' || preferredGender === 'male'
    ? preferredGender
    : null

  if (!Array.isArray(voices) || voices.length === 0) {
    return {
      voice: null,
      matchedGender: null,
      fallbackReason: normalizedGender ? 'voices_loading' : null,
      usedAlternativeVoice: false,
    }
  }

  const isFrench = language === 'fr'
  const prefix = isFrench ? 'fr' : 'en'
  const languageVoices = voices
    .filter((voice) => {
      const normalizedLang = typeof voice?.lang === 'string'
        ? voice.lang.toLowerCase().replace('_', '-')
        : ''
      return normalizedLang === prefix || normalizedLang.startsWith(`${prefix}-`)
    })
    .sort((a, b) => {
      const rankDiff = getLocaleRank(a?.lang, isFrench) - getLocaleRank(b?.lang, isFrench)
      if (rankDiff !== 0) return rankDiff
      const aNatural = /natural|online|google/i.test(String(a?.name || '')) ? 0 : 1
      const bNatural = /natural|online|google/i.test(String(b?.name || '')) ? 0 : 1
      return aNatural - bNatural
    })

  if (languageVoices.length === 0) {
    return {
      voice: null,
      matchedGender: null,
      fallbackReason: 'language_unavailable',
      usedAlternativeVoice: false,
    }
  }

  if (!normalizedGender) {
    return {
      voice: languageVoices[0],
      matchedGender: classifyVoiceGender(languageVoices[0]),
      fallbackReason: null,
      usedAlternativeVoice: false,
    }
  }

  const exactMatch = languageVoices.find((voice) => classifyVoiceGender(voice) === normalizedGender)
  if (exactMatch) {
    return {
      voice: exactMatch,
      matchedGender: normalizedGender,
      fallbackReason: null,
      usedAlternativeVoice: false,
    }
  }

  const unknownMatch = languageVoices.find((voice) => classifyVoiceGender(voice) === 'unknown')
  if (unknownMatch) {
    return {
      voice: unknownMatch,
      matchedGender: 'unknown',
      fallbackReason: 'gender_unverified',
      usedAlternativeVoice: true,
    }
  }

  const oppositeFallback = languageVoices[0]
  return {
    voice: oppositeFallback,
    matchedGender: classifyVoiceGender(oppositeFallback),
    fallbackReason: 'gender_unavailable',
    usedAlternativeVoice: true,
  }
}

export function buildSpokenQuestionPrompt(questionItem, index, total, prefixLabel) {
  const questionText = typeof questionItem?.question === 'string' ? questionItem.question.trim() : ''
  if (!questionText) return ''
  return prefixLabel ? `${prefixLabel}. ${questionText}` : questionText
}
