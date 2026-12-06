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
  return ['en', 'fr'].filter((language) => {
    const version = getCourseVideoLanguageVersion(lesson, language)
    return Boolean(version.videoUrl?.trim() && version.videoPublicId)
  })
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
