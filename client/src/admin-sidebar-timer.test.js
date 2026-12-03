import test from 'node:test'
import assert from 'node:assert/strict'

import {
  ADMIN_SIDEBAR_AUTO_CLOSE_MS,
  SIDEBAR_POINTER_MOVE_THROTTLE_MS,
  createSidebarAutoCloseController,
} from './admin-sidebar-timer.js'

function createFakeTimers() {
  let nextId = 1
  const scheduled = new Map()
  return {
    scheduled,
    schedule(fn, delay) {
      const id = nextId++
      scheduled.set(id, { fn, delay })
      return id
    },
    cancel(id) {
      scheduled.delete(id)
    },
    trigger(id) {
      const entry = scheduled.get(id)
      if (!entry) return
      scheduled.delete(id)
      entry.fn()
    },
  }
}

test('auto-closes sidebar after 6 seconds of inactivity', () => {
  const timers = createFakeTimers()
  let closed = 0
  const controller = createSidebarAutoCloseController({
    onTimeout: () => {
      closed += 1
    },
    schedule: timers.schedule,
    cancel: timers.cancel,
  })

  controller.reset()
  assert.equal(timers.scheduled.size, 1)
  const [[firstId, firstEntry]] = [...timers.scheduled.entries()]
  assert.equal(firstEntry.delay, ADMIN_SIDEBAR_AUTO_CLOSE_MS)
  assert.equal(ADMIN_SIDEBAR_AUTO_CLOSE_MS, 6000)

  timers.trigger(firstId)
  assert.equal(closed, 1)
  assert.equal(timers.scheduled.size, 0)
})

test('resets inactivity timeout when admin interacts with sidebar items', () => {
  const timers = createFakeTimers()
  let closed = 0
  const controller = createSidebarAutoCloseController({
    onTimeout: () => {
      closed += 1
    },
    schedule: timers.schedule,
    cancel: timers.cancel,
  })

  controller.reset()
  const [firstId] = [...timers.scheduled.keys()]

  const resetAccepted = controller.recordInteraction('click')
  assert.equal(resetAccepted, true)
  assert.equal(timers.scheduled.has(firstId), false)
  assert.equal(timers.scheduled.size, 1)
  assert.equal(closed, 0)

  const [secondId] = [...timers.scheduled.keys()]
  timers.trigger(secondId)
  assert.equal(closed, 1)
})

test('throttles rapid pointermove resets while still extending timer once window passes', () => {
  const timers = createFakeTimers()
  let clock = 1000
  const controller = createSidebarAutoCloseController({
    onTimeout: () => {},
    schedule: timers.schedule,
    cancel: timers.cancel,
    now: () => clock,
  })

  controller.reset()
  assert.equal(controller.recordInteraction('pointermove'), true)
  const [afterFirstMoveId] = [...timers.scheduled.keys()]

  clock += SIDEBAR_POINTER_MOVE_THROTTLE_MS - 50
  assert.equal(controller.recordInteraction('pointermove'), false)
  assert.equal(timers.scheduled.has(afterFirstMoveId), true)

  clock += 100
  assert.equal(controller.recordInteraction('pointermove'), true)
  assert.equal(timers.scheduled.has(afterFirstMoveId), false)
})

test('clear cancels pending timeout immediately (outside click / manual close)', () => {
  const timers = createFakeTimers()
  let closed = 0
  const controller = createSidebarAutoCloseController({
    onTimeout: () => {
      closed += 1
    },
    schedule: timers.schedule,
    cancel: timers.cancel,
  })

  controller.reset()
  assert.equal(timers.scheduled.size, 1)
  controller.clear()
  assert.equal(timers.scheduled.size, 0)
  assert.equal(closed, 0)
})
