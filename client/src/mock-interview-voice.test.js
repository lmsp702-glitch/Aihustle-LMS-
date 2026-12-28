import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {
  buildSpokenQuestionPrompt,
  classifyVoiceGender,
  detectVoiceCommand,
  normalizeSpeechCommandText,
  selectSpeechSynthesisVoice,
} from './mock-interview-voice.js'

test('female interviewer uses a static, centered image with reference-matching cover fit', () => {
  const sessionSource = fs.readFileSync(new URL('./MockInterviewSession.jsx', import.meta.url), 'utf8')
  const sessionStyles = fs.readFileSync(new URL('./MockInterviewSession.css', import.meta.url), 'utf8')
  const imagePath = '../public/mock-interview/female-interviewer.png'

  assert.match(sessionSource, /src="\/mock-interview\/female-interviewer\.png"/)
  assert.equal((sessionSource.match(/className="mock-session__interviewer-image"/g) || []).length, 1)
  assert.match(sessionStyles, /\.mock-session__interviewer-image\s*\{[^}]*object-fit:\s*cover;/)
  assert.match(sessionStyles, /\.mock-session__interviewer-image\s*\{[^}]*object-position:\s*center;/)
  assert.ok(fs.existsSync(new URL(imagePath, import.meta.url)), `${imagePath} should exist`)
})

test('detectVoiceCommand recognizes English voice commands and keeps them out of saved answers', () => {
  assert.deepEqual(detectVoiceCommand('Repeat the question.'), {
    command: 'repeat',
    answerText: '',
  })
  assert.deepEqual(detectVoiceCommand('Skip the question'), {
    command: 'skip',
    answerText: '',
  })
  assert.deepEqual(detectVoiceCommand("I'm done."), {
    command: 'done',
    answerText: '',
  })
  assert.deepEqual(detectVoiceCommand('Can you explain the question?'), {
    command: 'explain',
    answerText: '',
  })
})

test('detectVoiceCommand strips trailing command while preserving spoken answer text', () => {
  assert.deepEqual(
    detectVoiceCommand("We use connection pooling and Redis caching. I'm done!"),
    {
      command: 'done',
      answerText: 'We use connection pooling and Redis caching.',
    },
  )

  assert.deepEqual(
    detectVoiceCommand("Actually I'm unsure, skip the question"),
    {
      command: 'skip',
      answerText: "Actually I'm unsure",
    },
  )
})

test('detectVoiceCommand supports French voice commands with accents and contractions', () => {
  assert.deepEqual(detectVoiceCommand('Répétez la question s’il vous plaît'), {
    command: 'repeat',
    answerText: '',
  })
  assert.deepEqual(detectVoiceCommand('Répète la question !'), {
    command: 'repeat',
    answerText: '',
  })
  assert.deepEqual(detectVoiceCommand('Passer la question.'), {
    command: 'skip',
    answerText: '',
  })
  assert.deepEqual(detectVoiceCommand('Pouvez-vous expliquer la question ?'), {
    command: 'explain',
    answerText: '',
  })
  assert.deepEqual(
    detectVoiceCommand("Nous indexons les champs fréquents sur MongoDB. J'ai terminé, merci."),
    {
      command: 'done',
      answerText: 'Nous indexons les champs fréquents sur MongoDB.',
    },
  )
})

test('detectVoiceCommand does not falsely trigger on normal interview sentences', () => {
  const sample = 'Once the migration is done, we validate row counts before switching traffic.'
  assert.deepEqual(detectVoiceCommand(sample), {
    command: null,
    answerText: sample,
  })
  assert.equal(normalizeSpeechCommandText("C’est terminé!"), "c'est termine")
})

test('selectSpeechSynthesisVoice chooses matching female/male English and French voices accurately', () => {
  const mixedVoices = [
    { name: 'Microsoft David - English (United States)', lang: 'en-US' },
    { name: 'Microsoft Zira - English (United States)', lang: 'en-US' },
    { name: 'Microsoft Paul - French (France)', lang: 'fr-FR' },
    { name: 'Microsoft Hortense - French (France)', lang: 'fr-FR' },
    { name: 'Google UK English Male', lang: 'en-GB' },
    { name: 'Google UK English Female', lang: 'en-GB' },
  ]

  const enFemale = selectSpeechSynthesisVoice(mixedVoices, 'en', 'female')
  assert.equal(enFemale.voice?.name, 'Microsoft Zira - English (United States)')
  assert.equal(enFemale.matchedGender, 'female')
  assert.equal(enFemale.fallbackReason, null)
  assert.equal(enFemale.usedAlternativeVoice, false)

  const enMale = selectSpeechSynthesisVoice(mixedVoices, 'en', 'male')
  assert.equal(enMale.voice?.name, 'Microsoft David - English (United States)')
  assert.equal(enMale.matchedGender, 'male')
  assert.equal(enMale.fallbackReason, null)

  const frFemale = selectSpeechSynthesisVoice(mixedVoices, 'fr', 'female')
  assert.equal(frFemale.voice?.name, 'Microsoft Hortense - French (France)')
  assert.equal(frFemale.matchedGender, 'female')
  assert.equal(frFemale.fallbackReason, null)

  const frMale = selectSpeechSynthesisVoice(mixedVoices, 'fr', 'male')
  assert.equal(frMale.voice?.name, 'Microsoft Paul - French (France)')
  assert.equal(frMale.matchedGender, 'male')
  assert.equal(frMale.fallbackReason, null)

  // Missing gender preference still selects a valid language voice without fallback warning.
  const noPreference = selectSpeechSynthesisVoice(mixedVoices, 'en', '')
  assert.equal(noPreference.voice?.lang, 'en-US')
  assert.equal(noPreference.fallbackReason, null)
  assert.equal(noPreference.usedAlternativeVoice, false)

  // When only male voice exists for a language and female is requested, flags explicit notice instead of silent fallback.
  const maleOnlyEnglish = [{ name: 'Microsoft David - English (United States)', lang: 'en-US' }]
  const unavailableFemale = selectSpeechSynthesisVoice(maleOnlyEnglish, 'en', 'female')
  assert.equal(unavailableFemale.fallbackReason, 'gender_unavailable')
  assert.equal(unavailableFemale.usedAlternativeVoice, true)
  assert.equal(unavailableFemale.matchedGender, 'male')

  // Unknown-gender system voice uses gender_unverified rather than opposite gender.
  const genericVoice = [{ name: 'System French Voice', lang: 'fr-FR' }]
  const unverified = selectSpeechSynthesisVoice(genericVoice, 'fr', 'female')
  assert.equal(unverified.fallbackReason, 'gender_unverified')
  assert.equal(unverified.usedAlternativeVoice, true)

  // Empty voices list indicates loading/missing rather than throwing.
  assert.equal(selectSpeechSynthesisVoice([], 'en', 'female').voice, null)
  assert.equal(classifyVoiceGender({ name: 'Google UK English Female' }), 'female')
  assert.equal(classifyVoiceGender({ name: 'Microsoft Paul Desktop' }), 'male')
  assert.equal(
    buildSpokenQuestionPrompt({ question: 'Describe REST.' }, 0, 2, 'Question 1 of 2'),
    'Question 1 of 2. Describe REST.',
  )
})

test('selectSpeechSynthesisVoice handles missing language voices and preserves consistent choice across turns', () => {
  const englishOnly = [{ name: 'Microsoft Zira - English (United States)', lang: 'en-US' }]
  const missingFrench = selectSpeechSynthesisVoice(englishOnly, 'fr', 'female')
  assert.equal(missingFrench.voice, null)
  assert.equal(missingFrench.fallbackReason, 'language_unavailable')
  assert.equal(missingFrench.usedAlternativeVoice, false)

  const multiVoice = [
    { name: 'Microsoft David - English (United States)', lang: 'en-US' },
    { name: 'Google US English', lang: 'en-US' },
    { name: 'Microsoft Julie - French (France)', lang: 'fr-FR' },
  ]
  const q1Voice = selectSpeechSynthesisVoice(multiVoice, 'en', 'female')
  const q2Voice = selectSpeechSynthesisVoice(multiVoice, 'en', 'female')
  const explainVoice = selectSpeechSynthesisVoice(multiVoice, 'en', 'female')
  assert.equal(q1Voice.voice?.name, 'Google US English')
  assert.equal(q2Voice.voice?.name, q1Voice.voice?.name)
  assert.equal(explainVoice.voice?.name, q1Voice.voice?.name)
})
