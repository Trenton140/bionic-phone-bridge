import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mayChange } from './addons.mjs';

test('away with approvals off, a phone can only turn skills and connections off', () => {
  for (const [action, on] of [['skill', true], ['mcp', true], ['add-mcp'], ['remove-mcp'], ['remove-mcp', false], ['add-mcp', false]]) assert.equal(mayChange(action, on, true, false), false, action + ' ' + on);
  for (const action of ['skill', 'mcp']) assert.equal(mayChange(action, false, true, false), true, action);
});
test('at home with approvals off, skills and removing still work, new connections do not', () => {
  for (const [action, on] of [['skill', true], ['skill', false], ['mcp', false], ['remove-mcp']]) assert.equal(mayChange(action, on, false, false), true, action + ' ' + on);
  for (const [action, on] of [['mcp', true], ['add-mcp']]) assert.equal(mayChange(action, on, false, false), false, action);
});
test('with approvals on, everything is allowed', () => {
  for (const away of [true, false]) for (const [action, on] of [['skill', true], ['mcp', true], ['add-mcp'], ['remove-mcp']]) assert.equal(mayChange(action, on, away, true), true);
});
