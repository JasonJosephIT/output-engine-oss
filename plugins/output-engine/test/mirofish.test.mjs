import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { serve, deadUrl, project, run } from './_helpers.mjs';

const SCRIPT = 'idea-stress-test/scripts/mirofish.mjs';
const ok = (data) => ({ success: true, data });

const PEOPLE = [
  { agent_id: 0, entity_name: 'Maya Chen', entity_type: 'Person' },
  { agent_id: 1, entity_name: 'Dev Patel', entity_type: 'Commuter' },
  { agent_id: 2, entity_name: 'r/bikecommuting', entity_type: 'OnlineCommunity' },
];

// A fake MiroFish backend: every async task completes on its second poll.
// Like the real one, a finished parallel run stays `running` (waiting for interviews) with <platform>_completed set,
// while a single-platform run stays `running` at round 0 and only its env-status turns alive.
// Each platform database holds `posts` posts (`seeded` of them opening posts) and `comments` comments.
// `broken` makes a route answer 500, to simulate a crash mid-chain.
function fakeMiroFish({ broken = new Set(), cast = PEOPLE, posts = 7, comments = 30, seeded = 2, runError } = {}) {
  const polls = {};
  const second = (k) => (polls[k] = (polls[k] || 0) + 1) >= 2;
  let parallel = false;
  return serve(({ method, url, json }, res) => {
    const key = `${method} ${url.split('?')[0].replace(/\/(proj|task|sim|report)_\w+/g, '/:id')}`;
    if (broken.has(key)) { res.writeHead(500, { 'content-type': 'application/json' }); res.end('{"success":false,"error":"boom"}'); return; }
    switch (key) {
      case 'GET /health': return { status: 'ok' };
      case 'POST /api/graph/ontology/generate': return ok({ project_id: 'proj_1' });
      case 'POST /api/graph/build': return ok({ project_id: json.project_id, task_id: 'task_g' });
      case 'GET /api/graph/task/:id': return ok(second('g') ? { status: 'completed', progress: 100, result: { graph_id: 'graph_1' } } : { status: 'processing', progress: 40 });
      case 'POST /api/simulation/create': return ok({ simulation_id: 'sim_1', status: 'created' });
      case 'POST /api/simulation/prepare': return ok({ simulation_id: json.simulation_id, task_id: 'task_p', status: 'preparing' });
      case 'POST /api/simulation/prepare/status': return ok(second('p') ? { status: 'completed', progress: 100 } : { status: 'processing', progress: 10 });
      case 'POST /api/simulation/start': parallel = json.platform === 'parallel'; return ok({ runner_status: 'running' });
      case 'GET /api/simulation/:id/config': return ok({ simulation_id: 'sim_1', agent_configs: cast,
        event_config: { initial_posts: Array.from({ length: seeded }, (_, i) => ({ poster_agent_id: i, content: 'launch' })) } });
      case 'GET /api/simulation/:id/run-status': return ok(runError ? { runner_status: 'failed', error: runError } : parallel && second('r')
        ? { runner_status: 'running', current_round: 14, twitter_completed: true, reddit_completed: true, total_actions_count: 120 }
        : { runner_status: 'running', current_round: 0, twitter_completed: false, reddit_completed: false, total_actions_count: 0 });
      case 'POST /api/simulation/env-status': return ok({ simulation_id: json.simulation_id, env_alive: !parallel && second('e'), reddit_available: false, twitter_available: false });
      case 'GET /api/simulation/:id/posts': return ok({ platform: 'reddit', total: posts, count: 1, posts: [{ post_id: 1 }] });
      case 'GET /api/simulation/:id/comments': return ok({ count: comments, comments: Array.from({ length: comments }, (_, i) => ({ comment_id: i })) });
      case 'POST /api/simulation/stop': return ok({ simulation_id: json.simulation_id, runner_status: 'stopped' });
      case 'POST /api/report/generate': return ok({ simulation_id: 'sim_1', report_id: 'report_1', task_id: 'task_r', status: 'generating' });
      case 'POST /api/report/generate/status': return ok(second('rep') ? { status: 'completed', progress: 100, result: { report_id: 'report_1' } } : { status: 'processing' });
      case 'GET /api/report/:id': return ok({ report_id: 'report_1', status: 'completed', markdown_content: '# Forecast\nThe price claim gets challenged.' });
      case 'POST /api/simulation/interview': return ok({ agent_id: json.agent_id, prompt: json.prompt, result: { response: 'I would not share it.' } });
    }
  });
}

function stressDir(url) {
  const root = project({ mirofish_url: url });
  const dir = path.join(root, 'stress-tests', '2026-09-25-bike-ad');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'seed.md'), '# Launch document\nThe ad runs on Instagram.');
  fs.writeFileSync(path.join(dir, 'requirement.txt'), 'Forecast how commuters discuss the ad over the first week.\n');
  return { root, dir };
}

const routes = (calls) => calls.map((c) => `${c.method} ${c.url}`);

test('run walks the whole chain and saves ids, report and sidecar', async () => {
  const s = await fakeMiroFish();
  const { root, dir } = stressDir(s.url);
  const r = await run(SCRIPT, ['run', '--dir', dir], { cwd: root });
  await s.close();
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.resumed, false);
  assert.equal(r.json.report_id, 'report_1');

  const onto = s.calls[0];
  assert.equal(onto.url, '/api/graph/ontology/generate');
  assert.match(onto.headers['content-type'], /^multipart\/form-data/);
  assert.match(onto.text, /name="files"; filename="seed.md"/);
  assert.match(onto.text, /name="simulation_requirement"\r\n\r\nForecast how commuters/);
  assert.deepEqual(s.calls.find((c) => c.url === '/api/simulation/create').json, { project_id: 'proj_1', enable_twitter: true, enable_reddit: false });
  assert.deepEqual(s.calls.find((c) => c.url === '/api/simulation/start').json, { simulation_id: 'sim_1', platform: 'twitter', max_rounds: 14 });
  assert.ok(s.calls.every((c) => c.headers['accept-language'] === 'en'));
  // run-status never moves for a single-platform run; env-status turning alive ends it.
  assert.equal(routes(s.calls).filter((c) => c === 'GET /api/simulation/sim_1/run-status').length, 2);
  assert.equal(routes(s.calls).filter((c) => c === 'POST /api/simulation/env-status').length, 2);
  assert.deepEqual(routes(s.calls).slice(-8), [
    'GET /api/simulation/sim_1/config', 'GET /api/simulation/sim_1/posts?platform=twitter&limit=1',
    'GET /api/simulation/sim_1/comments?platform=twitter&limit=1000', 'POST /api/simulation/stop',
    'POST /api/report/generate', 'POST /api/report/generate/status', 'POST /api/report/generate/status', 'GET /api/report/report_1',
  ]);
  assert.deepEqual([r.json.posts, r.json.comments, r.json.agent_posts], [7, 30, 5]);
  assert.deepEqual(s.calls.find((c) => c.url === '/api/simulation/stop').json, { simulation_id: 'sim_1' });
  assert.match(r.stderr, /cast \(3 agents\): #0 Maya Chen \(Person\), #1 Dev Patel \(Commuter\), #2 r\/bikecommuting \(OnlineCommunity\)/);
  assert.doesNotMatch(r.stderr, /warning/);

  const st = JSON.parse(fs.readFileSync(path.join(dir, 'mirofish-run.json')));
  assert.equal(st.project_id, 'proj_1');
  assert.equal(st.graph_id, 'graph_1');
  assert.equal(st.simulation_id, 'sim_1');
  assert.equal(st.report_id, 'report_1');
  assert.equal(st.lang, 'en');
  assert.equal(st.cast.length, 3);
  assert.equal(st.simulation_completed, true);
  assert.equal(st.simulation_stopped, true);
  assert.deepEqual(st.run_status, { runner_status: 'running', posts: 7, comments: 30, agent_posts: 5 });
  assert.equal(st.error, undefined);
  assert.equal(fs.readFileSync(path.join(dir, 'mirofish-report.md'), 'utf8'), '# Forecast\nThe price claim gets challenged.');
  const side = JSON.parse(fs.readFileSync(path.join(dir, 'mirofish-report.md.json')));
  assert.equal(side.tool, 'mirofish');
  assert.deepEqual(side.source_ids, { project_id: 'proj_1', graph_id: 'graph_1', simulation_id: 'sim_1', report_id: 'report_1' });
});

test('a crash mid-chain is resumed from mirofish-run.json without repeating steps', async () => {
  const broken = await fakeMiroFish({ broken: new Set(['POST /api/report/generate']) });
  const { root, dir } = stressDir(broken.url);
  const first = await run(SCRIPT, ['run', '--dir', dir, '--platform', 'parallel', '--max-rounds', '5', '--lang', 'zh'], { cwd: root });
  await broken.close();
  assert.equal(first.code, 1);
  assert.match(first.stderr, /warning: 5 rounds end before 10:00 simulated time; rounds before 08:00 are usually empty/);
  assert.match(first.stderr, /step report; state saved in .*mirofish-run\.json; run again with the same --dir to resume/);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'mirofish-run.json')));
  assert.equal(saved.simulation_stopped, true);
  // A parallel run (env-status never alive in the fake) finishes on <platform>_completed and counts both databases.
  assert.deepEqual(saved.run_status, { runner_status: 'running', posts: 14, comments: 60, agent_posts: 10 });
  assert.ok(routes(broken.calls).includes('GET /api/simulation/sim_1/posts?platform=reddit&limit=1'));
  assert.equal(saved.error.step, 'report');

  const healthy = await fakeMiroFish();
  fs.writeFileSync(path.join(root, 'engine.json'), JSON.stringify({ mirofish_url: healthy.url }));
  const second = await run(SCRIPT, ['run', '--dir', dir], { cwd: root });
  await healthy.close();
  assert.equal(second.code, 0, second.stderr);
  assert.equal(second.json.resumed, true);
  assert.equal(second.json.platform, 'parallel');
  assert.equal(second.json.max_rounds, 5);
  assert.equal(second.json.lang, 'zh');
  assert.ok(healthy.calls.every((c) => c.headers['accept-language'] === 'zh'));
  assert.deepEqual(routes(healthy.calls), [
    'POST /api/report/generate', 'POST /api/report/generate/status', 'POST /api/report/generate/status', 'GET /api/report/report_1',
  ]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'mirofish-run.json'))).error, undefined);
});

test('a run that completed but was not stopped resumes at the stop', async () => {
  const s = await fakeMiroFish();
  const { root, dir } = stressDir(s.url);
  fs.writeFileSync(path.join(dir, 'mirofish-run.json'), JSON.stringify({
    platform: 'twitter', max_rounds: 14, requirement: 'x', project_id: 'proj_1', graph_done: true, simulation_id: 'sim_1',
    prepared: true, cast: [], simulation_started: true, simulation_completed: true,
    run_status: { runner_status: 'running', rounds: 14, total_actions: 40 },
  }));
  const r = await run(SCRIPT, ['run', '--dir', dir], { cwd: root });
  await s.close();
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(routes(s.calls).slice(0, 2), ['POST /api/simulation/stop', 'POST /api/report/generate']);
});

test('zero agent actions: stop, no report, exit 1 with the likely cause', async () => {
  const s = await fakeMiroFish({ posts: 2, comments: 0 });
  const { root, dir } = stressDir(s.url);
  const r = await run(SCRIPT, ['run', '--dir', dir], { cwd: root });
  await s.close();
  assert.equal(r.code, 1);
  assert.match(r.stderr, /0 agent actions, so no report was generated.*--max-rounds 14.*names no people/);
  assert.ok(routes(s.calls).includes('POST /api/simulation/stop'));
  assert.ok(!routes(s.calls).some((c) => c.includes('/api/report')));
  const st = JSON.parse(fs.readFileSync(path.join(dir, 'mirofish-run.json')));
  assert.equal(st.simulation_stopped, true);
  assert.equal(st.error.step, 'report');
  assert.deepEqual(st.run_status, { runner_status: 'running', posts: 2, comments: 0, agent_posts: 0 });
});

test('a failed run exits 1 with its error and is started again next time', async () => {
  const s = await fakeMiroFish({ runError: 'LLM quota exceeded' });
  const { root, dir } = stressDir(s.url);
  const r = await run(SCRIPT, ['run', '--dir', dir], { cwd: root });
  await s.close();
  assert.equal(r.code, 1);
  assert.match(r.stderr, /simulation failed in MiroFish: LLM quota exceeded/);
  const st = JSON.parse(fs.readFileSync(path.join(dir, 'mirofish-run.json')));
  assert.equal(st.simulation_started, undefined);
  assert.ok(!routes(s.calls).includes('POST /api/simulation/stop'));
});

test('a cast of brands and platforms is flagged', async () => {
  const s = await fakeMiroFish({ cast: [
    { agent_id: 0, entity_name: 'TikTok', entity_type: 'MediaPlatform' },
    { agent_id: 1, entity_name: 'Stanley', entity_type: 'CompetitorBrand' },
    { agent_id: 2, entity_name: 'Jo Park', entity_type: 'Consumer' },
  ] });
  const { root, dir } = stressDir(s.url);
  const r = await run(SCRIPT, ['run', '--dir', dir], { cwd: root });
  await s.close();
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stderr, /warning: only 1 of 3 agents look like people; name the audience as people and groups in seed\.md/);
});

test('a timed-out step keeps its task id and resumes polling', async () => {
  const { root, dir } = stressDir('http://unused');
  fs.writeFileSync(path.join(dir, 'mirofish-run.json'), JSON.stringify({
    platform: 'twitter', max_rounds: 8, requirement: 'x', project_id: 'proj_1', graph_task_id: 'task_g',
  }));
  const s = await fakeMiroFish();
  fs.writeFileSync(path.join(root, 'engine.json'), JSON.stringify({ mirofish_url: s.url }));
  const r = await run(SCRIPT, ['run', '--dir', dir], { cwd: root });
  await s.close();
  assert.equal(r.code, 0, r.stderr);
  assert.ok(!routes(s.calls).some((c) => /ontology|graph\/build/.test(c)));
  assert.equal(routes(s.calls)[0], 'GET /api/graph/task/task_g');
});

test('a saved task id that 404s (backend restarted) is dropped and the task started again', async () => {
  const s = await fakeMiroFish();
  const { root, dir } = stressDir(s.url);
  fs.writeFileSync(path.join(dir, 'mirofish-run.json'), JSON.stringify({
    platform: 'twitter', max_rounds: 8, requirement: 'x', project_id: 'proj_1', graph_task_id: 'gone-1',
  }));
  const first = await run(SCRIPT, ['run', '--dir', dir], { cwd: root });
  assert.equal(first.code, 1);
  assert.match(first.stderr, /graph: MiroFish no longer knows this task .*HTTP 404/);
  assert.equal(first.stderr.match(/run again with the same --dir/gi).length, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'mirofish-run.json'))).graph_task_id, undefined);
  const again = await run(SCRIPT, ['run', '--dir', dir], { cwd: root });
  await s.close();
  assert.equal(again.code, 0, again.stderr);
  assert.ok(routes(s.calls).includes('POST /api/graph/build'));
});

test('--max-rounds must be a whole number from 1 to 40', async () => {
  const { root, dir } = stressDir('http://unused');
  for (const bad of ['0', '41', '2.5', 'ten']) {
    const r = await run(SCRIPT, ['run', '--dir', dir, '--max-rounds', bad], { cwd: root });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /--max-rounds must be a whole number from 1 to 40/);
  }
  const lang = await run(SCRIPT, ['run', '--dir', dir, '--lang', 'en\r\nX: 1'], { cwd: root });
  assert.equal(lang.code, 1);
  assert.match(lang.stderr, /--lang must be a locale code/);
});

test('unreachable MiroFish exits 2 and points at setup and the manual fallback', async () => {
  const { root, dir } = stressDir(await deadUrl());
  const r = await run(SCRIPT, ['run', '--dir', dir], { cwd: root });
  assert.equal(r.code, 2);
  assert.equal(r.stderr.trim().split('\n').length, 1);
  assert.match(r.stderr, /MiroFish is not reachable .*mirofish-setup\.md.*mirofish\.my/);
  const h = await run(SCRIPT, ['health'], { cwd: root });
  assert.equal(h.code, 2);
});

test('health, report and interview', async () => {
  const s = await fakeMiroFish();
  const { root, dir } = stressDir(s.url);
  fs.writeFileSync(path.join(dir, 'mirofish-run.json'), JSON.stringify({
    platform: 'reddit', requirement: 'x', project_id: 'proj_1', simulation_id: 'sim_1', report_id: 'report_1',
  }));
  const h = await run(SCRIPT, ['health'], { cwd: root });
  const rep = await run(SCRIPT, ['report', '--dir', dir], { cwd: root });
  const iv = await run(SCRIPT, ['interview', '--dir', dir, '--agent', '3', '--prompt', 'Would you share this?'], { cwd: root });
  await s.close();
  assert.deepEqual(h.json, { url: s.url, up: true, http: 200 });
  assert.equal(rep.code, 0, rep.stderr);
  assert.ok(fs.existsSync(path.join(dir, 'mirofish-report.md.json')));
  assert.equal(iv.code, 0, iv.stderr);
  assert.deepEqual(s.calls.at(-1).json, { simulation_id: 'sim_1', agent_id: 3, prompt: 'Would you share this?', platform: 'reddit' });
  const st = JSON.parse(fs.readFileSync(path.join(dir, 'mirofish-run.json')));
  assert.equal(st.interviews[0].result.response, 'I would not share it.');
});
