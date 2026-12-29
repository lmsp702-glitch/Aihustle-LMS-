const RECORDING_MIME_TYPES = [
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4',
]

export function getSupportedRecordingMimeType(MediaRecorderApi = globalThis.MediaRecorder) {
  if (typeof MediaRecorderApi?.isTypeSupported !== 'function') return ''
  return RECORDING_MIME_TYPES.find((mimeType) => MediaRecorderApi.isTypeSupported(mimeType)) || ''
}

export function getRecordingFileExtension(mimeType) {
  const baseType = getRecordingContentType(mimeType)
  if (baseType === 'video/webm') return 'webm'
  if (baseType === 'video/mp4') return 'mp4'
  throw new Error('The browser returned an unsupported recording format.')
}

export function getRecordingContentType(mimeType) {
  return String(mimeType || '').split(';', 1)[0].trim().toLowerCase()
}

export function formatRecordingDuration(durationMs) {
  const totalSeconds = Math.floor(Math.max(0, Number(durationMs) || 0) / 1000)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  const twoDigits = (value) => String(value).padStart(2, '0')
  return hours > 0
    ? `${twoDigits(hours)}:${twoDigits(minutes)}:${twoDigits(seconds)}`
    : `${twoDigits(minutes)}:${twoDigits(seconds)}`
}

export function getRecordingDurationMs(startedAt, stoppedAt) {
  const durationMs = Math.round(stoppedAt - startedAt)
  if (
    !Number.isFinite(startedAt)
    || !Number.isFinite(stoppedAt)
    || !Number.isSafeInteger(durationMs)
    || durationMs <= 0
  ) {
    throw new Error('The recorded interview duration is invalid.')
  }
  return durationMs
}

export function createRecordingId(cryptoProvider = globalThis.crypto) {
  if (typeof cryptoProvider?.randomUUID === 'function') return cryptoProvider.randomUUID()
  if (typeof cryptoProvider?.getRandomValues !== 'function') {
    throw new Error('Secure recording identifiers are unavailable in this browser.')
  }

  const bytes = cryptoProvider.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
