// Shared helpers for the comment and cleanup steps. No dependencies: Node 20+ only.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Marker that identifies the archtrail comment on a pull request. */
export const MARKER = '<!-- archtrail:diff -->';

/** Image file names the diff step writes: `<diagram id>.before.svg` or `.after.svg`. */
export const IMAGE_FILE = /^[\w.-]{1,200}\.(before|after)\.svg$/;

/** Largest image accepted from the diff artifact. */
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;

/** GitHub limits comment bodies to 65,536 characters. */
export const MAX_COMMENT = 60_000;

/**
 * Makes an SVG from an untrusted artifact safe to publish: it must be an SVG document,
 * and scripts, event handlers, external references and embedded HTML links are removed.
 * Images in a comment are shown with `<img>`, where scripts never run anyway; this keeps
 * the files harmless when opened directly from the previews branch too.
 *
 * @returns The cleaned SVG, or `undefined` when the file is not an SVG.
 */
export function sanitizeSvg(source) {
  const text = source
    .replace(/^﻿/, '')
    .replace(/<!DOCTYPE[^[>]*(\[[\s\S]*?\])?\s*>/gi, '')
    .replace(/<!ENTITY[\s\S]*?>/gi, '')
    .trimStart();
  if (!/^(<\?xml[^>]*\?>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(text)) return undefined;
  return text
    .replace(/<script[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<script[^>]*\/>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    // Embedded HTML and documents: they can hold scripts and links of their own.
    .replace(/<(foreignObject|iframe|embed|object)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<(foreignObject|iframe|embed|object)\b[^>]*\/?>/gi, '')
    // An animation can set a link after the fact: <animate attributeName="href" values="javascript:…">.
    .replace(/<(animate|set|animateTransform|animateMotion)\b[^>]*attributeName\s*=\s*("|')\s*(xlink:)?href\s*\2[^>]*?(\/>|>[\s\S]*?<\/\1\s*>)/gi, '')
    .replace(
      /\s(xlink:href|href)\s*=\s*("|')\s*(?!#|data:image\/(png|jpeg|gif|webp);)[^"']*\2/gi,
      '',
    )
    // The same, unquoted: href=https://…
    .replace(/\s(xlink:href|href)\s*=\s*(?!["'#])[^\s>]+/gi, '')
    .replace(/<!ENTITY[\s\S]*?>/gi, '');
}

/** A small client for the GitHub REST API. */
export function github({ token, api = process.env.GITHUB_API_URL || 'https://api.github.com' }) {
  const request = async (method, path, body) => {
    const response = await fetch(`${api}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body && { 'Content-Type': 'application/json' }),
      },
      ...(body && { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      const error = new Error(`GitHub API ${method} ${path} failed: ${response.status} ${await response.text()}`);
      error.status = response.status;
      throw error;
    }
    return response.status === 204 ? undefined : response.json();
  };
  return {
    request,
    /** Every page of a list endpoint. */
    async all(path) {
      const items = [];
      for (let page = 1; page <= 50; page++) {
        const sep = path.includes('?') ? '&' : '?';
        const batch = await request('GET', `${path}${sep}per_page=100&page=${page}`);
        items.push(...batch);
        if (batch.length < 100) break;
      }
      return items;
    },
  };
}

/** Comments on a pull request that may be archtrail's: written by a bot, with the marker. */
export async function findComments(client, repo, number) {
  const comments = await client.all(`/repos/${repo}/issues/${number}/comments`);
  return comments.filter(
    (comment) => comment.user?.type === 'Bot' && comment.body?.startsWith(MARKER),
  );
}

/**
 * Edits the first of `comments` that this token may edit, and returns the edited comment.
 * Another bot can write the marker too: its comment (403) is skipped, as is one that was
 * deleted meanwhile (404).
 */
export async function updateFirst(client, repo, comments, body) {
  for (const comment of comments) {
    try {
      return await client.request('PATCH', `/repos/${repo}/issues/comments/${comment.id}`, { body });
    } catch (error) {
      if (error.status === 403 || error.status === 404) continue;
      throw error;
    }
  }
  return undefined;
}

/**
 * Runs `change(dir)` in a fresh clone of `branch` (an orphan branch is created when it does
 * not exist yet), then commits and pushes. Retries when another run pushed first.
 *
 * @returns Whether anything was pushed.
 */
export function updateBranch({ repo, branch, token, message, server }, change) {
  const remote = `${server || 'https://github.com'}/${repo}.git`;
  const auth = `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`;
  for (let attempt = 1; attempt <= 5; attempt++) {
    const dir = mkdtempSync(join(tmpdir(), 'archtrail-previews-'));
    const git = (...args) =>
      execFileSync('git', ['-c', `http.extraheader=${auth}`, ...args], {
        cwd: dir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    try {
      git('init', '-q');
      git('config', 'user.name', 'github-actions[bot]');
      git('config', 'user.email', '41898282+github-actions[bot]@users.noreply.github.com');
      git('remote', 'add', 'origin', remote);
      const exists = git('ls-remote', '--heads', 'origin', branch).trim() !== '';
      if (exists) {
        git('fetch', '-q', '--depth', '1', 'origin', branch);
        git('checkout', '-q', '-b', branch, 'FETCH_HEAD');
      } else {
        git('checkout', '-q', '--orphan', branch);
      }
      change(dir);
      git('add', '-A');
      if (git('status', '--porcelain').trim() === '') return false;
      git('commit', '-q', '-m', message);
      try {
        git('push', '-q', 'origin', `HEAD:refs/heads/${branch}`);
        return true;
      } catch (error) {
        if (attempt === 5) throw error;
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  return false;
}

/** Reads a required environment variable. */
export function env(name) {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`${name} is not set`);
  return value;
}

/** The comment without its image tables, with a note where they were. */
export function withoutImages(body) {
  if (!body.startsWith(MARKER)) return body;
  const note = '_Preview images were removed when the pull request was closed._';
  const kept = body
    .split('\n\n')
    .filter((block) => !/^\| (Before|After)/.test(block));
  if (kept.length === body.split('\n\n').length) return body;
  const last = kept.pop();
  return [...kept, note, last].join('\n\n');
}

const CONNECTORS = ['webhook', 'slack', 'teams', 'jira', 'linear'];

/**
 * Where events go: the `notify` input (a list such as "slack, jira"), plus the webhook when
 * `webhook-url` is set, as before `notify` existed.
 *
 * @throws When the list names an unknown connector.
 */
export function destinations(notify = '', webhookUrl = '') {
  const names = notify
    .split(/[\s,]+/)
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean);
  for (const name of names) {
    if (!CONNECTORS.includes(name)) {
      throw new Error(`notify: unknown connector "${name}"; known: ${CONNECTORS.join(', ')}`);
    }
  }
  if (webhookUrl && !names.includes('webhook')) names.unshift('webhook');
  return [...new Set(names)];
}
