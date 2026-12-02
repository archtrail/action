// Writes the archtrail comment on a pull request from the artifact of the diff step.
//
// Runs in a `workflow_run` job with write access. The artifact was produced by the
// pull request's own workflow run, which a fork controls, so everything in it is
// untrusted: the pull request number is checked against the commit that triggered the
// run, images are validated and sanitized, and the diff is re-read field by field by
// `archtrail diff --from-json`. No code from the pull request runs here.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  env,
  findComment,
  github,
  IMAGE_FILE,
  MARKER,
  MAX_COMMENT,
  MAX_IMAGE_BYTES,
  sanitizeSvg,
  updateBranch,
} from './lib.mjs';

const repo = env('GITHUB_REPOSITORY');
const token = env('GITHUB_TOKEN');
const artifact = env('ARTIFACT_DIR');
const headSha = env('HEAD_SHA');
const runUrl = env('RUN_URL');
const archtrail = env('ARCHTRAIL');
const branch = process.env.PREVIEWS_BRANCH || 'archtrail-previews';
const server = process.env.GITHUB_SERVER_URL || 'https://github.com';
const client = github({ token });

function output(name, value) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

await main();

async function main() {
  // --- Which pull request: from the artifact, confirmed by GitHub. ---------------------
  const meta = JSON.parse(readFileSync(join(artifact, 'meta.json'), 'utf8'));
  const number = meta.pr;
  if (!Number.isInteger(number) || number <= 0) throw new Error('meta.json: "pr" is not a pull request number');
  const pull = await client.request('GET', `/repos/${repo}/pulls/${number}`);
  if (pull.head?.sha !== headSha) {
    console.log(
      `Pull request #${number} is now at ${pull.head?.sha}, not ${headSha}: a newer run will comment. Nothing to do.`,
    );
    return;
  }
  const baseRef = String(pull.base?.ref ?? 'the base branch');

  // --- What changed. -----------------------------------------------------------------
  const diffFile = join(artifact, 'diff.json');
  const hasDiff = existsSync(diffFile) && meta.skipped !== true;
  let changed = 0;
  if (hasDiff) {
    const diagrams = JSON.parse(readFileSync(diffFile, 'utf8')).diagrams;
    if (!Array.isArray(diagrams)) throw new Error('diff.json: "diagrams" is not a list');
    changed = diagrams.length;
  }
  output('changed', changed > 0);

  const existing = await findComment(client, repo, number);
  if (changed === 0 && !existing) {
    console.log('No architecture changes, and no earlier comment to update.');
    return;
  }

  // --- Images, published on the previews branch. --------------------------------------
  const imagesDir = join(artifact, 'images');
  const images = new Map();
  if (hasDiff && existsSync(imagesDir)) {
    for (const name of readdirSync(imagesDir)) {
      const path = join(imagesDir, name);
      if (!IMAGE_FILE.test(name) || !statSync(path).isFile()) {
        console.log(`::warning::Skipping unexpected file in the artifact: ${name}`);
        continue;
      }
      if (statSync(path).size > MAX_IMAGE_BYTES) {
        console.log(`::warning::Skipping ${name}: larger than ${MAX_IMAGE_BYTES} bytes`);
        continue;
      }
      const svg = sanitizeSvg(readFileSync(path, 'utf8'));
      if (svg === undefined) {
        console.log(`::warning::Skipping ${name}: not an SVG image`);
        continue;
      }
      images.set(name, svg);
    }
  }

  const folder = `pr-${number}/${headSha}`;
  let imagesUrl;
  if (images.size > 0) {
    updateBranch(
      { repo, branch, token, server, message: `Preview images for #${number} at ${headSha.slice(0, 7)}` },
      (dir) => {
        // Only the latest images of a pull request are kept.
        rmSync(join(dir, `pr-${number}`), { recursive: true, force: true });
        mkdirSync(join(dir, folder), { recursive: true });
        for (const [name, svg] of images) writeFileSync(join(dir, folder, name), svg);
        const readme = join(dir, 'README.md');
        if (!existsSync(readme)) {
          writeFileSync(
            readme,
            '# archtrail previews\n\nBefore and after images of the diagrams changed by open pull requests, shown in their archtrail comments. Written by the archtrail Action; each pull request\'s folder is removed when it is closed. Do not edit.\n',
          );
        }
      },
    );
    // `/raw/` works for private repositories too: GitHub sends readers with access on to the file.
    imagesUrl = `${server}/${repo}/raw/${branch}/${folder}`;
  }

  // --- The comment. --------------------------------------------------------------------
  let body;
  if (changed === 0) {
    body = `### Architecture changes\n\nNo architecture changes in this pull request any more.`;
  } else {
    const args = ['diff', '--from-json', diffFile, '--format', 'markdown'];
    if (imagesUrl) args.push('--images-url', imagesUrl);
    // Issue keys in the title (PAY-123) are linked when the config file sets tickets.url.
    if (typeof pull.title === 'string') args.push('--ticket-text', pull.title.slice(0, 500));
    const markdown = execFileSync('bash', ['-c', `${archtrail} "$@"`, 'archtrail', ...args], {
      encoding: 'utf8',
      env: { ...process.env, GITHUB_STEP_SUMMARY: '' },
    });
    // Replace the CLI's heading and range line with one about the pull request.
    const sections = markdown.trim().split('\n\n').slice(2);
    body = [
      '### Architecture changes',
      `Compared with \`${baseRef.replaceAll('`', "'")}\`. Unchanged parts of each diagram are faded; changes are framed and tagged **NEW**, **CHANGED** or **REMOVED**.`,
      ...sections,
    ].join('\n\n');
  }
  const footer = `<sub>[archtrail](https://github.com/archtrail/archtrail) · commit ${headSha.slice(0, 7)} · [workflow run](${runUrl})</sub>`;
  const room = MAX_COMMENT - MARKER.length - footer.length - 100;
  if (body.length > room) body = `${body.slice(0, room)}\n\n…the diff is too long for a comment; the workflow run has all of it.`;
  body = `${MARKER}\n${body}\n\n${footer}`;

  const comment = existing
    ? await client.request('PATCH', `/repos/${repo}/issues/comments/${existing.id}`, { body })
    : await client.request('POST', `/repos/${repo}/issues/${number}/comments`, { body });
  output('comment-url', comment.html_url);
  console.log(`${existing ? 'Updated' : 'Wrote'} ${comment.html_url}`);
}
