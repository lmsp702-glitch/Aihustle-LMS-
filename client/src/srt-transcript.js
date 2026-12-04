const maxTranscriptBytes = 2 * 1024 * 1024
const maxTranscriptCues = 10000
const maxTranscriptDurationMs = 12 * 60 * 60 * 1000
const timestampPattern = /^(\d{2,}):([0-5]\d):([0-5]\d)[,.](\d{3})\s+-->\s+(\d{2,}):([0-5]\d):([0-5]\d)[,.](\d{3})$/

function timestampToMilliseconds(hours, minutes, seconds, milliseconds) {
  return Number(hours) * 3600000
    + Number(minutes) * 60000
    + Number(seconds) * 1000
    + Number(milliseconds)
}

export function parseSrtTranscript(source) {
  if (typeof source !== 'string' || !source.trim()) {
    throw new Error('The transcript file is empty.')
  }
  if (source.length > maxTranscriptBytes) {
    throw new Error('Choose an SRT transcript up to 2 MB.')
  }

  const blocks = source
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .trim()
    .split(/\n[ \t]*\n/)
  if (blocks.length > maxTranscriptCues) {
    throw new Error('The transcript contains too many cues.')
  }

  const cues = blocks.map((block, index) => {
    const lines = block.split('\n')
    const timestampLineIndex = /^\d+$/.test(lines[0].trim()) ? 1 : 0
    const match = timestampPattern.exec(lines[timestampLineIndex]?.trim() || '')
    if (!match) throw new Error(`Transcript cue ${index + 1} has an invalid timestamp.`)

    const startTimeMs = timestampToMilliseconds(...match.slice(1, 5))
    const endTimeMs = timestampToMilliseconds(...match.slice(5, 9))
    const text = lines.slice(timestampLineIndex + 1)
      .join('\n')
      .replace(/<[^>]*>/g, '')
      .trim()
    if (
      startTimeMs < 0
      || endTimeMs <= startTimeMs
      || endTimeMs > maxTranscriptDurationMs
      || !text
      || text.length > 5000
    ) {
      throw new Error(`Transcript cue ${index + 1} has invalid timing or text.`)
    }

    return { startTimeMs, endTimeMs, text }
  })

  return cues.sort((left, right) => left.startTimeMs - right.startTimeMs)
}

function webVttTimestampToMilliseconds(value) {
  const parts = value.split(':')
  if (parts.length !== 2 && parts.length !== 3) return null
  const [hours, minutes, seconds] = parts.length === 3 ? parts : ['0', ...parts]
  if (!/^\d+$/.test(hours) || !/^[0-5]\d$/.test(minutes) || !/^[0-5]\d\.\d{3}$/.test(seconds)) {
    return null
  }
  const [wholeSeconds, milliseconds] = seconds.split('.')
  return Number(hours) * 3600000 + Number(minutes) * 60000
    + Number(wholeSeconds) * 1000 + Number(milliseconds)
}

export function parseWebVttSubtitles(source) {
  if (typeof source !== 'string' || !source.trim()) {
    throw new Error('The subtitle file is empty.')
  }
  if (source.length > maxTranscriptBytes) {
    throw new Error('Choose a subtitle file up to 2 MB.')
  }
  const normalizedSource = source
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .trim()
  if (!/^WEBVTT(?:[ \t].*)?(?:\n|$)/.test(normalizedSource)) {
    throw new Error('The WebVTT subtitle file must start with WEBVTT.')
  }

  const blocks = normalizedSource.split(/\n[ \t]*\n/).slice(1)
  if (blocks.length > maxTranscriptCues) {
    throw new Error('The subtitle file contains too many cues.')
  }
  const cues = []
  for (const [index, block] of blocks.entries()) {
    const lines = block.split('\n')
    if (/^(NOTE|STYLE|REGION)(?:\s|$)/.test(lines[0].trim())) continue
    const timestampIndex = lines.findIndex((line) => line.includes('-->'))
    const timestamp = lines[timestampIndex]?.trim().split(/\s+-->\s+/)
    if (timestampIndex < 0 || timestamp?.length !== 2) {
      throw new Error(`Subtitle cue ${index + 1} has an invalid timestamp.`)
    }
    const startTimeMs = webVttTimestampToMilliseconds(timestamp[0])
    const endTimeMs = webVttTimestampToMilliseconds(timestamp[1].split(/\s+/)[0])
    const text = lines.slice(timestampIndex + 1).join('\n').replace(/<[^>]*>/g, '').trim()
    if (
      startTimeMs === null
      || endTimeMs === null
      || endTimeMs <= startTimeMs
      || endTimeMs > maxTranscriptDurationMs
      || !text
      || text.length > 5000
    ) {
      throw new Error(`Subtitle cue ${index + 1} has invalid timing or text.`)
    }
    cues.push({ startTimeMs, endTimeMs, text })
  }
  if (!cues.length) throw new Error('The subtitle file does not contain any cues.')
  return cues.sort((left, right) => left.startTimeMs - right.startTimeMs)
}

export function formatWebVttSubtitles(cues) {
  const formatTimestamp = (milliseconds) => {
    const total = Math.max(0, Math.floor(milliseconds))
    const hours = Math.floor(total / 3600000)
    const minutes = Math.floor((total % 3600000) / 60000)
    const seconds = Math.floor((total % 60000) / 1000)
    const fraction = total % 1000
    return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(fraction).padStart(3, '0')}`
  }
  return `WEBVTT\n\n${cues.map((cue) => (
    `${formatTimestamp(cue.startTimeMs)} --> ${formatTimestamp(cue.endTimeMs)}\n${cue.text}`
  )).join('\n\n')}\n`
}

export function alignTranscriptTextWithCues(transcriptText, cues) {
  if (typeof transcriptText !== 'string' || !transcriptText.trim() || !Array.isArray(cues) || !cues.length) {
    return []
  }
  const wordPattern = /[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu
  const transcriptWords = [...transcriptText.matchAll(wordPattern)]
  const cueWords = cues.map((cue) => [...String(cue.text || '').matchAll(wordPattern)])
  if (!transcriptWords.length || cueWords.some((words) => !words.length)) return []
  const normalizedTranscriptWords = transcriptWords.map(([word]) => word.normalize('NFC').toLocaleLowerCase())
  const normalizedCueWords = cueWords.flatMap((words) => (
    words.map(([word]) => word.normalize('NFC').toLocaleLowerCase())
  ))
  if (
    normalizedTranscriptWords.length !== normalizedCueWords.length
    || normalizedTranscriptWords.some((word, index) => word !== normalizedCueWords[index])
  ) {
    return []
  }

  let wordIndex = 0
  return cues.map((cue, cueIndex) => {
    const words = cueWords[cueIndex]
    const start = transcriptWords[wordIndex].index
    wordIndex += words.length
    const end = wordIndex < transcriptWords.length
      ? transcriptWords[wordIndex].index
      : transcriptText.length
    return {
      ...cue,
      text: transcriptText.slice(start, end).trim(),
    }
  })
}

export function parseManualTranscript(source) {
  if (typeof source !== 'string' || !source.trim()) {
    throw new Error('The transcript is empty.')
  }

  const normalizedSource = source
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .trim()
  if (new Blob([normalizedSource]).size > maxTranscriptBytes) {
    throw new Error('Choose a transcript up to 2 MB.')
  }

  const containsTimestampCue = /^\s*(?:\d+\s*\n)?\d+:[^\n]*(?:-->|->)/m.test(normalizedSource)
  if (containsTimestampCue) {
    return {
      format: 'srt',
      transcriptText: '',
      transcriptCues: parseSrtTranscript(normalizedSource),
    }
  }

  return {
    format: 'text',
    transcriptText: normalizedSource,
    transcriptCues: [],
  }
}

export function formatTranscriptTime(milliseconds) {
  const totalSeconds = Math.floor(milliseconds / 1000)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  const formattedMinutes = String(minutes).padStart(2, '0')
  const formattedSeconds = String(seconds).padStart(2, '0')
  return hours
    ? `${String(hours).padStart(2, '0')}:${formattedMinutes}:${formattedSeconds}`
    : `${formattedMinutes}:${formattedSeconds}`
}

export function findActiveTranscriptCueIndex(cues, currentTimeSeconds, transcriptStartOffsetSeconds = 0) {
  const offsetSeconds = Number.isFinite(transcriptStartOffsetSeconds) ? transcriptStartOffsetSeconds : 0
  const currentTimeMs = Math.floor((currentTimeSeconds - offsetSeconds) * 1000)
  let low = 0
  let high = cues.length
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (cues[middle].startTimeMs <= currentTimeMs) low = middle + 1
    else high = middle
  }
  for (let index = low - 1; index >= 0; index -= 1) {
    if (cues[index].endTimeMs > currentTimeMs) return index
  }
  return -1
}
