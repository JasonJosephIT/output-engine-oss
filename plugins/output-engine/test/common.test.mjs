import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadKeys } from '../lib/common.mjs';
import { keysFile } from './_helpers.mjs';

test('keys.env parser: export, spaces, quotes, comments', () => {
  delete process.env.OE_KEYS_FILE;
  const file = keysFile([
    '# a comment line',
    '  # indented comment KEY_X=nope',
    'A="abc" # note',
    "B='abc' # note",
    'C=abc # note',
    'export D = "a # b"',
    "E='x#y'",
    'F=a#b',
    ' export G= plain ',
    'H="abc" # say "hi"',
    'EMPTY=',
    'I="unterminated',
  ].join('\n'));
  const { keys } = loadKeys({ keys_file: file });
  assert.deepEqual(keys, {
    A: 'abc', B: 'abc', C: 'abc', D: 'a # b', E: 'x#y', F: 'a#b', G: 'plain', H: 'abc', I: '"unterminated',
  });
});
