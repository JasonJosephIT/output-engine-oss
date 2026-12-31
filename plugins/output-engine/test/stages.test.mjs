import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { stagesMarkdown } from '../scripts/export-stages.mjs';

test('the committed stages.md is what export-stages.mjs generates from processes.js', () => {
  const file = path.join(import.meta.dirname, '..', 'skills', 'engine-stage', 'references', 'stages.md');
  assert.equal(fs.readFileSync(file, 'utf8'), stagesMarkdown(),
    'stages.md is stale: run node plugins/output-engine/scripts/export-stages.mjs');
});
