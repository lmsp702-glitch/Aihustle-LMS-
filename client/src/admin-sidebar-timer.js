export const ADMIN_SIDEBAR_AUTO_CLOSE_MS = 6000
export const SIDEBAR_POINTER_MOVE_THROTTLE_MS = 250

/**
 * Creates a lightweight inactivity timer controller for auto-closing the Admin sidebar.
 */
export function createSidebarAutoCloseController({
  timeoutMs = ADMIN_SIDEBAR_AUTO_CLOSE_MS,
  pointerMoveThrottleMs = SIDEBAR_POINTER_MOVE_THROTTLE_MS,
  onTimeout,
  schedule = (fn, delay) => window.setTimeout(fn, delay),
  cancel = (id) => window.clearTimeout(id),
  now = () => Date.now(),
} = {}) {
  let timerId = null
  let lastPointerMoveResetAt = 0

  function clear() {
    if (timerId !== null) {
      cancel(timerId)
      timerId = null
    }
  }

  function reset() {
    clear()
    timerId = schedule(() => {
      timerId = null
      onTimeout?.()
    }, timeoutMs)
  }

  function recordInteraction(eventType = 'interaction') {
    if (eventType === 'pointermove') {
      const timestamp = now()
      if (timerId !== null && timestamp - lastPointerMoveResetAt < pointerMoveThrottleMs) {
        return false
      }
      lastPointerMoveResetAt = timestamp
    }
    reset()
    return true
  }

  return {
    clear,
    reset,
    recordInteraction,
  }
}
