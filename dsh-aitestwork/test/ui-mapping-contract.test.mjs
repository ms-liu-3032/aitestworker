import test from 'node:test'
import assert from 'node:assert/strict'
import { validateLocalMapping } from '../dist/local-design.js'

const base = {
  schemaVersion: 2,
  caseNo: 'TC-UPDATE-1',
  page: '/items/1',
  intent: 'UPDATE',
  preconditions: [{ by: 'text', value: '${beforeState}', expected: '${beforeState}', evidence: 'STATE' }],
  steps: [
    { type: 'fill', locator: { by: 'label', value: 'Name' }, data: '${newName}' },
    { type: 'click', locator: { by: 'role', value: 'button', name: 'Save' },
      waitForResponse: { path: '/api/items/1', method: 'PUT', status: 200 } },
  ],
  assertions: [{ by: 'text', value: '${newName}', expected: '${newName}', evidence: 'RESULT' }],
  mutationProof: { changeStepIndexes: [0], submitStepIndex: 1, assertionIndexes: [0] },
}

test('schema v2 mutation contract accepts state proof and rejects toast-only proof', () => {
  validateLocalMapping(base)
  assert.throws(() => validateLocalMapping({ ...base,
    assertions: [{ ...base.assertions[0], evidence: 'MESSAGE' }] }), /STATE 或 RESULT/)
  assert.throws(() => validateLocalMapping({ ...base,
    steps: [base.steps[0], { ...base.steps[1], waitForResponse: undefined }] }), /业务响应/)
})

test('schema v2 read mapping needs no mutation proof', () => {
  validateLocalMapping({ schemaVersion: 2, caseNo: 'TC-READ-1', page: '/items', intent: 'READ',
    steps: [{ type: 'click', locator: { by: 'text', value: 'Refresh' } }],
    assertions: [{ by: 'text', value: 'Items', evidence: 'STATE' }] })
})
