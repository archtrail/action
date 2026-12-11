// Removes a closed pull request's preview images from the previews branch, and says so
// in its archtrail comment, whose images would otherwise show as broken. When the pull
// request was merged and events go somewhere (a webhook, Slack, Jira, ...), sends
// architecture.merged with the diff the comment step kept.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { destinations, env, findComments, github, updateBranch, updateFirst, withoutImages } from './lib.mjs';

const repo = env('GITHUB_REPOSITORY');
const token = env('GITHUB_TOKEN');
const number = Number(env('PR_NUMBER'));
const branch = process.env.PREVIEWS_BRANCH || 'archtrail-previews';
const server = process.env.GITHUB_SERVER_URL || 'https://github.com';
const sendTo = destinations(process.env.ARCHTRAIL_NOTIFY, process.env.ARCHTRAIL_WEBHOOK_URL);
const merged = process.env.MERGED === 'true';
if (!Number.isInteger(number) || number <= 0) throw new Error('PR_NUMBER is not a pull request number');

const client = github({ token });
const branchExists = await client
  .request('GET', `/repos/${repo}/branches/${encodeURIComponent(branch)}`)
  .then(() => true, () => false);

let keptDiff;
if (branchExists) {
  const pushed = updateBranch(
    { repo, branch, token, server, message: `Remove preview images of #${number}` },
    (dir) => {
      const kept = join(dir, `pr-${number}`, 'diff.json');
      if (existsSync(kept)) keptDiff = readFileSync(kept, 'utf8');
      rmSync(join(dir, `pr-${number}`), { recursive: true, force: true });
    },
  );
  console.log(pushed ? `Removed the preview images of #${number}.` : `#${number} had no preview images.`);
}

// The comment this token wrote is the one it may edit; another bot's is left alone.
for (const comment of await findComments(client, repo, number)) {
  const body = withoutImages(comment.body);
  if (body === comment.body) continue;
  const updated = await updateFirst(client, repo, [comment], body);
  if (updated) {
    console.log(`Updated ${comment.html_url}`);
    break;
  }
}

if (merged && sendTo.length > 0 && keptDiff !== undefined) {
  const file = join(mkdtempSync(join(tmpdir(), 'archtrail-')), 'diff.json');
  writeFileSync(file, keptDiff);
  const args = ['notify', 'architecture.merged', '--from-json', file, '--pull-request', String(number)];
  if (process.env.PR_TITLE) args.push('--pull-request-title', process.env.PR_TITLE);
  if (process.env.PR_URL) args.push('--pull-request-url', process.env.PR_URL);
  // Without --to, older archtrail versions still send the webhook.
  if (sendTo.join(',') !== 'webhook') args.push('--to', sendTo.join(','));
  // The diff is re-checked field by field by archtrail, as in the comment step.
  const result = spawnSync('bash', ['-c', `${env('ARCHTRAIL')} "$@"`, 'archtrail', ...args], {
    stdio: 'inherit',
  });
  if (result.status !== 0) {
    console.log('::warning::architecture.merged was not delivered everywhere.');
  }
}
