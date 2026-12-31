import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { SKILLS } from './_helpers.mjs';

// claude.ai refuses an upload whose skill descriptions hold anything tag-shaped (such as <slug>) or run past 1024 characters
test('every skill description is upload-safe: no XML-like tag, at most 1024 characters', () => {
  for (const name of fs.readdirSync(SKILLS)) {
    const file = path.join(SKILLS, name, 'SKILL.md');
    if (!fs.existsSync(file)) continue;
    const desc = fs.readFileSync(file, 'utf8').match(/^description:(.*)$/m)?.[1] ?? '';
    assert.doesNotMatch(desc, /<[^>]*>/, `${name}: description has a tag`);
    assert.ok(desc.trim().length <= 1024, `${name}: description is ${desc.trim().length} characters`);
  }
});
