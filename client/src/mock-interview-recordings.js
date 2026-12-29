const DATABASE_NAME = 'lms-mock-interview-recordings'
const DATABASE_VERSION = 1
const CHUNK_STORE = 'chunks'
const SEGMENT_STORE = 'segments'

function openRecordingDatabase() {
  if (!globalThis.indexedDB) {
    return Promise.reject(new Error('Persistent recording storage is not available in this browser.'))
  }

  return new Promise((resolve, reject) => {
    const request = globalThis.indexedDB.open(DATABASE_NAME, DATABASE_VERSION)
    request.onupgradeneeded = () => {
      const database = request.result
      if (!database.objectStoreNames.contains(CHUNK_STORE)) {
        database.createObjectStore(CHUNK_STORE, { keyPath: 'key' })
      }
      if (!database.objectStoreNames.contains(SEGMENT_STORE)) {
        database.createObjectStore(SEGMENT_STORE, { keyPath: 'key' })
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error || new Error('Could not open persistent recording storage.'))
  })
}

function runTransaction(database, stores, mode, action) {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(stores, mode)
    let result
    try {
      result = action(transaction)
    } catch (error) {
      transaction.abort()
      reject(error)
      return
    }
    transaction.oncomplete = () => resolve(result)
    transaction.onerror = () => reject(transaction.error || new Error('Could not persist interview recording data.'))
    transaction.onabort = () => reject(transaction.error || new Error('Interview recording persistence was interrupted.'))
  })
}

export async function beginRecordingSegment(sessionId, segmentIndex, mimeType) {
  const database = await openRecordingDatabase()
  try {
    await runTransaction(database, [SEGMENT_STORE], 'readwrite', (transaction) => {
      transaction.objectStore(SEGMENT_STORE).put({
        key: `${sessionId}:${segmentIndex}`,
        sessionId,
        segmentIndex,
        mimeType,
        createdAt: Date.now(),
      })
    })
  } finally {
    database.close()
  }
}

export async function saveRecordingDuration(sessionId, segmentIndex, durationMs) {
  const database = await openRecordingDatabase()
  try {
    await runTransaction(database, [SEGMENT_STORE], 'readwrite', (transaction) => {
      const store = transaction.objectStore(SEGMENT_STORE)
      const request = store.get(`${sessionId}:${segmentIndex}`)
      request.onsuccess = () => {
        if (!request.result) {
          transaction.abort()
          return
        }
        store.put({ ...request.result, durationMs })
      }
    })
  } finally {
    database.close()
  }
}

export async function saveRecordingChunk(sessionId, segmentIndex, chunkIndex, blob) {
  const database = await openRecordingDatabase()
  try {
    await runTransaction(database, [CHUNK_STORE], 'readwrite', (transaction) => {
      transaction.objectStore(CHUNK_STORE).put({
        key: `${sessionId}:${segmentIndex}:${chunkIndex}`,
        sessionId,
        segmentIndex,
        chunkIndex,
        blob,
      })
    })
  } finally {
    database.close()
  }
}

export async function saveRecordingUploadState(sessionId, segmentIndex, uploadId, uploadOffset) {
  const database = await openRecordingDatabase()
  try {
    await runTransaction(database, [SEGMENT_STORE], 'readwrite', (transaction) => {
      const store = transaction.objectStore(SEGMENT_STORE)
      const request = store.get(`${sessionId}:${segmentIndex}`)
      request.onsuccess = () => {
        if (request.result) {
          store.put({ ...request.result, uploadId, uploadOffset })
        }
      }
    })
  } finally {
    database.close()
  }
}

export async function getRecordingSegments(sessionId) {
  const database = await openRecordingDatabase()
  try {
    const records = await new Promise((resolve, reject) => {
      const request = database.transaction([SEGMENT_STORE, CHUNK_STORE], 'readonly')
      const segmentRequest = request.objectStore(SEGMENT_STORE).getAll()
      const chunkRequest = request.objectStore(CHUNK_STORE).getAll()
      request.oncomplete = () => resolve({
        segments: segmentRequest.result.filter((item) => item.sessionId === sessionId),
        chunks: chunkRequest.result.filter((item) => item.sessionId === sessionId),
      })
      request.onerror = () => reject(request.error || new Error('Could not read saved interview recording data.'))
    })

    return records.segments
      .sort((left, right) => left.segmentIndex - right.segmentIndex)
      .map((segment) => {
        const chunks = records.chunks
          .filter((chunk) => chunk.segmentIndex === segment.segmentIndex)
          .sort((left, right) => left.chunkIndex - right.chunkIndex)
          .map((chunk) => chunk.blob)
        const mimeType = segment.mimeType || chunks[0]?.type || ''
        return {
          ...segment,
          mimeType,
          blob: new Blob(chunks, { type: mimeType }),
        }
      })
  } finally {
    database.close()
  }
}

export async function getNextRecordingSegmentIndex(sessionId) {
  const segments = await getRecordingSegments(sessionId)
  return segments.reduce((next, segment) => Math.max(next, segment.segmentIndex + 1), 0)
}

export async function clearRecordingSegment(sessionId, segmentIndex) {
  const database = await openRecordingDatabase()
  try {
    const records = await new Promise((resolve, reject) => {
      const request = database.transaction([SEGMENT_STORE, CHUNK_STORE], 'readonly')
      const segmentRequest = request.objectStore(SEGMENT_STORE).getAll()
      const chunkRequest = request.objectStore(CHUNK_STORE).getAll()
      request.oncomplete = () => resolve({
        segments: segmentRequest.result.filter(
          (item) => item.sessionId === sessionId && item.segmentIndex === segmentIndex,
        ),
        chunks: chunkRequest.result.filter(
          (item) => item.sessionId === sessionId && item.segmentIndex === segmentIndex,
        ),
      })
      request.onerror = () => reject(request.error || new Error('Could not clear uploaded interview recording data.'))
    })
    await runTransaction(database, [SEGMENT_STORE, CHUNK_STORE], 'readwrite', (transaction) => {
      const segments = transaction.objectStore(SEGMENT_STORE)
      const chunks = transaction.objectStore(CHUNK_STORE)
      for (const item of records.segments) segments.delete(item.key)
      for (const item of records.chunks) chunks.delete(item.key)
    })
  } finally {
    database.close()
  }
}
