// Removes a closed pull request's preview images from the previews branch, and says so
// in its archtrail comment, whose images would otherwise show as broken.
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { env, findComment, github, updateBranch, withoutImages } from './lib.mjs';

const repo = env('GITHUB_REPOSITORY');
const token = env('GITHUB_TOKEN');
const number = Number(env('PR_NUMBER'));
const branch = process.env.PREVIEWS_BRANCH || 'archtrail-previews';
const server = process.env.GITHUB_SERVER_URL || 'https://github.com';
if (!Number.isInteger(number) || number <= 0) throw new Error('PR_NUMBER is not a pull request number');

const client = github({ token });
const branchExists = await client
  .request('GET', `/repos/${repo}/branches/${encodeURIComponent(branch)}`)
  .then(() => true, () => false);

if (branchExists) {
  const pushed = updateBranch(
    { repo, branch, token, server, message: `Remove preview images of #${number}` },
    (dir) => rmSync(join(dir, `pr-${number}`), { recursive: true, force: true }),
  );
  console.log(pushed ? `Removed the preview images of #${number}.` : `#${number} had no preview images.`);
}

const comment = await findComment(client, repo, number);
if (comment) {
  const body = withoutImages(comment.body);
  if (body !== comment.body) {
    await client.request('PATCH', `/repos/${repo}/issues/comments/${comment.id}`, { body });
    console.log(`Updated ${comment.html_url}`);
  }
}
