// Runs scripts/comment.mjs and scripts/cleanup.mjs against a fake GitHub API and a local
// bare repository standing in for the previews branch remote.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const scripts = fileURLToPath(new URL('../scripts/', import.meta.url));
const REPO = 'acme/shop';
const HEAD = 'a'.repeat(40);

let root;
let server;
let api;
let state;

before(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      state.requests.push(`${req.method} ${req.url.split('?')[0]}`);
      const send = (status, data) => {
        res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
      };
      const url = req.url.split('?')[0];
      if (req.method === 'GET' && url === `/repos/${REPO}/pulls/7`) {
        return send(200, { head: { sha: state.headSha }, base: { ref: 'main' }, title: 'PAY-9 Refunds', html_url: 'https://x/pull/7' });
      }
      if (req.method === 'GET' && url === `/repos/${REPO}/issues/7/comments`) {
        return send(200, state.comments);
      }
      if (req.method === 'GET' && url.startsWith(`/repos/${REPO}/branches/`)) {
        return send(200, {});
      }
      if (req.method === 'POST' && url === `/repos/${REPO}/issues/7/comments`) {
        const id = state.comments.length + 1;
        const comment = { id, body: JSON.parse(body).body, user: { type: 'Bot' }, html_url: `https://x/c/${id}` };
        state.comments.push(comment);
        return send(201, comment);
      }
      const patched = /^\/repos\/[^/]+\/[^/]+\/issues\/comments\/(\d+)$/.exec(url);
      if (req.method === 'PATCH' && patched) {
        const comment = state.comments.find((c) => c.id === Number(patched[1]));
        if (!comment) return send(404, {});
        if (comment.user.login === 'other-app[bot]') return send(403, { message: 'Resource not accessible' });
        comment.body = JSON.parse(body).body;
        return send(200, comment);
      }
      send(404, { message: 'not found' });
    });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  api = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((done) => server.close(done)));

beforeEach(() => {
  if (root) rmSync(root, { recursive: true, force: true });
  root = mkdtempSync(join(tmpdir(), 'archtrail-action-'));
  state = { requests: [], comments: [], headSha: HEAD };
  mkdirSync(join(root, 'remotes', 'acme'), { recursive: true });
  execFileSync('git', ['init', '-q', '--bare', join(root, 'remotes', 'acme', 'shop.git')]);
});

function artifact({ meta = { pr: 7, skipped: false }, diagrams = [{ id: 'shop' }], images = {}, strict } = {}) {
  const dir = join(root, 'artifact');
  mkdirSync(join(dir, 'images'), { recursive: true });
  writeFileSync(join(dir, 'meta.json'), JSON.stringify(meta));
  writeFileSync(join(dir, 'diff.json'), JSON.stringify({ diagrams, ...(strict && { strict }) }));
  for (const [name, content] of Object.entries(images)) writeFileSync(join(dir, 'images', name), content);
  return dir;
}

/**
 * A stand-in for archtrail: `diff --format markdown` echoes its arguments as the Markdown
 * (and exits with FAKE_EXIT), `diff --format json` prints a re-checked diff, and
 * `notify` logs its arguments to notify.log.
 */
function fakeCli() {
  const file = join(root, 'fake-cli.mjs');
  writeFileSync(
    file,
    [
      "import { appendFileSync } from 'node:fs';",
      'const a = process.argv.slice(2);',
      "if (a[0] === 'notify') { appendFileSync(process.env.NOTIFY_LOG, a.join(' ') + '\\n'); process.exit(0); }",
      "if (a.includes('json')) { console.log('{\"checked\":true}'); process.exit(0); }",
      "console.log(['### archtrail diff', 'Comparing x with y.', 'ARGS ' + a.join(' ')].join('\\n\\n'));",
      'process.exit(Number(process.env.FAKE_EXIT || 0));',
    ].join('\n'),
  );
  return `node ${JSON.stringify(file)}`;
}

function run(script, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(scripts, script)], {
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        GITHUB_REPOSITORY: REPO,
        GITHUB_TOKEN: 'token',
        GITHUB_API_URL: api,
        GITHUB_SERVER_URL: pathToFileURL(join(root, 'remotes')).href,
        GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        ...env,
      },
    });
    let out = '';
    child.stdout.on('data', (c) => (out += c));
    child.stderr.on('data', (c) => (out += c));
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`exit ${code}: ${out}`))));
  });
}

const commentEnv = (dir) => ({
  ARTIFACT_DIR: dir,
  HEAD_SHA: HEAD,
  RUN_URL: 'https://x/run/1',
  ARCHTRAIL: fakeCli(),
  NOTIFY_LOG: join(root, 'notify.log'),
});

const notified = () => {
  try {
    return readFileSync(join(root, 'notify.log'), 'utf8').trim().split('\n').filter(Boolean);
  } catch {
    return [];
  }
};

function previews(...args) {
  return execFileSync('git', ['--git-dir', join(root, 'remotes', 'acme', 'shop.git'), ...args], {
    encoding: 'utf8',
  });
}

test('writes one comment, publishes sanitized images, and updates it in place', async () => {
  const dir = artifact({
    images: {
      'shop.after.svg': '<svg onload="x()"><rect/></svg>',
      'evil.html': '<script/>',
      'shop.before.svg': 'not an svg',
    },
  });
  await run('comment.mjs', commentEnv(dir));

  assert.equal(state.comments.length, 1);
  const body = state.comments[0].body;
  assert.ok(body.startsWith('<!-- archtrail:diff -->\n### Architecture changes\n\nCompared with `main`.'));
  assert.ok(!body.includes('Comparing x with y.'));
  assert.match(body, /ARGS diff --from-json .*diff\.json --format markdown --images-url file:.*\/acme\/shop\/raw\/archtrail-previews\/pr-7\/a{40} --ticket-text PAY-9 Refunds/);
  assert.ok(body.includes('[workflow run](https://x/run/1)'));
  assert.equal(previews('ls-tree', '-r', '--name-only', 'archtrail-previews').trim().split('\n').sort().join(','),
    `README.md,pr-7/${HEAD}/shop.after.svg`);
  assert.equal(previews('show', `archtrail-previews:pr-7/${HEAD}/shop.after.svg`), '<svg><rect/></svg>');

  // A second run updates the same comment.
  await run('comment.mjs', commentEnv(dir));
  assert.equal(state.comments.length, 1);
  assert.ok(state.requests.includes(`PATCH /repos/${REPO}/issues/comments/1`));

  // Cleanup removes the folder and the image tables.
  state.comments[0].body += '\n\n| Before | After |\n| --- | --- |\n| ![a](u) | ![b](u) |\n\n<sub>f</sub>';
  await run('cleanup.mjs', { PR_NUMBER: '7' });
  assert.equal(previews('ls-tree', '-r', '--name-only', 'archtrail-previews').trim(), 'README.md');
  assert.ok(state.comments[0].body.includes('_Preview images were removed'));
});

test('does nothing when the pull request has moved on', async () => {
  state.headSha = 'b'.repeat(40);
  const out = await run('comment.mjs', commentEnv(artifact()));
  assert.match(out, /a newer run will comment/);
  assert.equal(state.comments.length, 0);
});

test('does not comment on a pull request without changes', async () => {
  await run('comment.mjs', commentEnv(artifact({ meta: { pr: 7, skipped: true } })));
  assert.equal(state.comments.length, 0);
});

test('says so when an earlier comment is now out of date', async () => {
  state.comments.push({ id: 1, body: '<!-- archtrail:diff -->\nold', user: { type: 'Bot' }, html_url: 'https://x/c/1' });
  await run('comment.mjs', commentEnv(artifact({ diagrams: [] })));
  assert.match(state.comments[0].body, /No architecture changes in this pull request any more/);
});

test("writes its own comment when another bot's comment has the marker", async () => {
  state.comments.push({ id: 1, body: '<!-- archtrail:diff -->\nnot ours', user: { type: 'Bot', login: 'other-app[bot]' }, html_url: 'https://x/c/1' });
  await run('comment.mjs', commentEnv(artifact()));
  assert.equal(state.comments.length, 2);
  assert.match(state.comments[0].body, /not ours/);
  await run('comment.mjs', commentEnv(artifact()));
  assert.equal(state.comments.length, 2);
});

test('refuses an artifact with a forged pull request number', async () => {
  await assert.rejects(run('comment.mjs', commentEnv(artifact({ meta: { pr: '7; rm -rf /' } }))), /not a pull request number/);
});

test('comments when strict mode failed, even without diagram changes', async () => {
  const dir = artifact({ diagrams: [], strict: [{ files: ['services/pay/api.ts'], diagrams: [] }] });
  await run('comment.mjs', { ...commentEnv(dir), FAKE_EXIT: '1' });
  assert.equal(state.comments.length, 1);
  assert.match(state.comments[0].body, /ARGS diff --from-json/);
  assert.deepEqual(notified(), []);
});

test('sends architecture.changed, keeps the checked diff, and architecture.merged on merge', async () => {
  const env = { ...commentEnv(artifact()), ARCHTRAIL_WEBHOOK_URL: 'https://hooks.example/x' };
  await run('comment.mjs', env);
  assert.equal(previews('show', 'archtrail-previews:pr-7/diff.json').trim(), '{"checked":true}');
  assert.equal(notified().length, 1);
  assert.match(notified()[0], /^notify architecture.changed --from-json .*diff.json --pull-request 7 --pull-request-title PAY-9 Refunds --pull-request-url https:..x.pull.7$/);

  await run('cleanup.mjs', { PR_NUMBER: '7', MERGED: 'true', PR_TITLE: 'PAY-9 Refunds', ARCHTRAIL: env.ARCHTRAIL, NOTIFY_LOG: env.NOTIFY_LOG, ARCHTRAIL_WEBHOOK_URL: 'https://hooks.example/x' });
  assert.equal(notified().length, 2);
  assert.match(notified()[1], /^notify architecture.merged --from-json .*diff.json --pull-request 7 --pull-request-title PAY-9 Refunds$/);
  assert.equal(previews('ls-tree', '-r', '--name-only', 'archtrail-previews').trim(), 'README.md');
});

test('sends nothing for a pull request closed without merging', async () => {
  const env = { ...commentEnv(artifact()), ARCHTRAIL_WEBHOOK_URL: 'https://hooks.example/x' };
  await run('comment.mjs', env);
  await run('cleanup.mjs', { PR_NUMBER: '7', MERGED: 'false', ARCHTRAIL: env.ARCHTRAIL, NOTIFY_LOG: env.NOTIFY_LOG, ARCHTRAIL_WEBHOOK_URL: 'https://hooks.example/x' });
  assert.equal(notified().length, 1);
});
