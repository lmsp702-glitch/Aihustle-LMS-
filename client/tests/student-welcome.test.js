import assert from 'node:assert/strict'
import test from 'node:test'
import {
  getStudentWelcomeGreeting,
  recordStudentDashboardVisit,
} from '../src/student-welcome.js'

function createStorage() {
  const values = new Map()
  return {
    getItem: (key) => values.get(key) || null,
    setItem: (key, value) => values.set(key, value),
  }
}

test('shows Welcome on the first dashboard visit and Welcome back thereafter', () => {
  const storage = createStorage()

  assert.equal(getStudentWelcomeGreeting('student-1', storage), 'Welcome')
  assert.equal(recordStudentDashboardVisit('student-1', storage), true)
  assert.equal(getStudentWelcomeGreeting('student-1', storage), 'Welcome back')
})

test('tracks the welcome greeting separately for each student', () => {
  const storage = createStorage()

  recordStudentDashboardVisit('student-1', storage)

  assert.equal(getStudentWelcomeGreeting('student-1', storage), 'Welcome back')
  assert.equal(getStudentWelcomeGreeting('student-2', storage), 'Welcome')
})
