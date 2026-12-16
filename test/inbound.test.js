import assert from 'node:assert/strict';
import test from 'node:test';
import { goalFromPreStepMessages } from '../lib/inbound.js';

function user(content, source = { kind: 'user' }, role = 'user') {
  return { role, source, content };
}

test('goal extraction uses only genuine user text and keeps order', () => {
  assert.equal(goalFromPreStepMessages(undefined), null);
  assert.equal(goalFromPreStepMessages([]), null);
  assert.equal(
    goalFromPreStepMessages([
      user([{ type: 'text', text: 'Injected reminder' }], { kind: 'plugin', name: 'reminder' }),
      user([{ type: 'text', text: 'A tool notice' }], { kind: 'tool' }),
      user([{ type: 'text', text: 'Not a user turn' }], { kind: 'user' }, 'assistant'),
      user([{ type: 'text', text: '  first line  ' }, { type: 'file', name: 'spec.md' }]),
      user([{ type: 'text', text: 'second thought' }]),
      user([{ type: 'text', text: '   ' }]),
    ]),
    'first line\n\nsecond thought',
  );
});

test('attachment-only user messages still produce an explicit goal', () => {
  assert.equal(
    goalFromPreStepMessages([user([{ type: 'image' }])]),
    '[The user attached 1 item without text. Inspect the attachment and plan the requested work.]',
  );
  assert.equal(
    goalFromPreStepMessages([user([{ type: 'image' }, { type: 'file' }])]),
    '[The user attached 2 items without text. Inspect the attachments and plan the requested work.]',
  );
  assert.equal(goalFromPreStepMessages([user([{ type: 'text', text: '' }])]), null);
});
