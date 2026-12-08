const englishLegacyFields = [
  'videoUrl',
  'videoPublicId',
  'videoFileName',
  'videoFormat',
  'videoBytes',
  'videoStored',
  'durationSeconds',
  'transcriptUrl',
  'transcriptPublicId',
  'transcriptFileName',
  'transcriptFormat',
  'transcriptBytes',
  'transcriptSource',
  'transcriptText',
  'transcriptCues',
  'transcriptStartOffsetSeconds',
  'transcriptStored',
  'subtitleUrl',
  'subtitlePublicId',
  'subtitleFileName',
  'subtitleFormat',
  'subtitleBytes',
  'subtitleCues',
  'subtitleStored',
]
const supportedVideoLanguages = ['en', 'fr']
const courseVideoLanguagePreferencePrefix = 'lms.course-video-language'

export function getCourseVideoLanguageVersion(lesson, language) {
  const version = lesson?.languageVersions?.[language]
  if (language === 'en') {
    return {
      ...Object.fromEntries(englishLegacyFields
        .filter((field) => Object.prototype.hasOwnProperty.call(lesson || {}, field))
        .map((field) => [field, lesson[field]])),
      ...(version && typeof version === 'object' ? version : {}),
    }
  }
  return version && typeof version === 'object' ? version : {}
}

export function getCourseVideoLanguages(lesson) {
  return supportedVideoLanguages.filter((language) => {
    const version = getCourseVideoLanguageVersion(lesson, language)
    return Boolean(version.videoUrl?.trim() && version.videoPublicId)
  })
}

export function getPlayableCourseVideoLanguages(lesson) {
  return supportedVideoLanguages.filter((language) => {
    const version = getCourseVideoLanguageVersion(lesson, language)
    return Boolean(version.videoUrl?.trim())
  })
}

export function getCourseVideoLanguagePreference(courseId, storage = globalThis.localStorage) {
  if (!courseId || !storage) return 'en'
  try {
    const preference = storage.getItem(`${courseVideoLanguagePreferencePrefix}:${courseId}`)
    return supportedVideoLanguages.includes(preference) ? preference : 'en'
  } catch (error) {
    console.warn('Course video language preference could not be read.', error)
    return 'en'
  }
}

export function saveCourseVideoLanguagePreference(courseId, language, storage = globalThis.localStorage) {
  if (!courseId || !storage || !supportedVideoLanguages.includes(language)) return false
  try {
    storage.setItem(`${courseVideoLanguagePreferencePrefix}:${courseId}`, language)
    return true
  } catch (error) {
    console.warn('Course video language preference could not be saved.', error)
    return false
  }
}

export function resolveCourseVideoLanguage(lesson, preferredLanguage) {
  const availableLanguages = getPlayableCourseVideoLanguages(lesson)
  if (availableLanguages.includes(preferredLanguage)) return preferredLanguage
  if (availableLanguages.includes('en')) return 'en'
  return availableLanguages[0] || null
}

export function resolveCourseTranscriptLanguage(lesson, preferredLanguage, videoLanguage) {
  const candidateLanguages = [...new Set([preferredLanguage, videoLanguage, 'en', 'fr'])]
  return candidateLanguages.find((language) => {
    if (!supportedVideoLanguages.includes(language)) return false
    const version = getCourseVideoLanguageVersion(lesson, language)
    return Boolean(
      version.transcriptText?.trim()
      || version.transcriptCues?.length
      || version.subtitleCues?.length,
    )
  }) || null
}

export function updateCourseVideoLanguageVersion(lesson, language, fields) {
  const versions = lesson?.languageVersions && typeof lesson.languageVersions === 'object'
    ? lesson.languageVersions
    : {}
  const version = getCourseVideoLanguageVersion(lesson, language)
  return {
    ...lesson,
    languageVersions: {
      ...versions,
      [language]: { ...version, ...fields },
    },
    ...(language === 'en' ? fields : {}),
  }
}
