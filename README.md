# archtrail Action

Review architecture changes like code. On every pull request, [archtrail](https://github.com/archtrail/archtrail) compares the PlantUML and Mermaid diagrams with the base branch and posts **one comment**, updated in place on every push:

- what changed, per diagram: elements and relations added, removed or changed;
- before and after images of each changed diagram, with everything that did not change faded and the changes framed and tagged **NEW**, **CHANGED** or **REMOVED**.

<p align="center">
  <img src="https://raw.githubusercontent.com/archtrail/archtrail/main/docs/images/visual-diff.png" alt="A diagram before and after a pull request: on the after image everything is faded except two new services, framed in red and tagged NEW." width="840">
</p>

> Needs archtrail 0.4 or later. Early development: inputs may change before v1.0.

## Setup

Three small workflows, because a pull request from a fork must never get write access ([why](#security)). Copy them from [`examples/`](examples) into `.github/workflows/`:

**`architecture-diff.yml`**: computes the diff, read-only.

```yaml
name: Architecture diff
on:
  pull_request:
permissions:
  contents: read
jobs:
  diff:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
      - uses: archtrail/action@v0
```

**`architecture-comment.yml`**: posts the comment, never runs code from the pull request.

```yaml
name: Architecture comment
on:
  workflow_run:
    workflows: [Architecture diff]
    types: [completed]
permissions:
  actions: read
  contents: write # preview images on the archtrail-previews branch
  pull-requests: write
jobs:
  comment:
    runs-on: ubuntu-latest
    steps:
      - uses: archtrail/action/comment@v0
```

**`architecture-cleanup.yml`**: removes the preview images when the pull request closes.

```yaml
name: Architecture cleanup
on:
  pull_request_target:
    types: [closed]
permissions:
  contents: write
  pull-requests: write
jobs:
  cleanup:
    runs-on: ubuntu-latest
    steps:
      - uses: archtrail/action/cleanup@v0
```

The diff job runs on every pull request and finishes in seconds when no diagram changed, so it can be a required status check.

## How it works

1. **`archtrail/action`** (on `pull_request`, read-only) compares the pull request's merge commit with the branch it merges into, using the archtrail Docker image (`ghcr.io/archtrail/archtrail`, with Java, PlantUML and a browser for Mermaid). It uploads the result as the `archtrail-diff` artifact: `diff.json`, the images and the pull request number.
2. **`archtrail/action/comment`** (on `workflow_run`, write access) downloads that artifact, checks it, publishes the images on the `archtrail-previews` branch under `pr-<number>/<commit>/` and writes or updates the comment. A pull request with no diagram changes gets no comment; if an earlier commit had changes, the comment says there are none any more.
3. **`archtrail/action/cleanup`** (on `pull_request_target`, closed) deletes `pr-<number>/` from the previews branch and notes in the comment that the images were removed.

## Inputs

### `archtrail/action`

| Input           | Default          | Description                                                                                                                      |
| --------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `version`       | `0`              | archtrail Docker image tag: `0.4.0`, `0.4` or `0`                                                                                |
| `cli`           |                  | Command that runs archtrail instead of the Docker image, e.g. `npx --yes @archtrail/cli@0.4.0`; rendering then uses `PLANTUML_JAR`, `PLANTUML_SERVER` or `KROKI_URL` |
| `source`        | from config      | Diagrams directory; default `source` in `archtrail.config.yml`, else `docs/architecture`                                         |
| `base`          | the PR base      | Commit to compare with, when the checkout is not the merge commit                                                                |
| `images`        | `true`           | Render marked before/after images                                                                                                 |
| `site`          | `false`          | Also build the whole site and attach it to the run as the `archtrail-site` artifact                                              |
| `artifact-name` | `archtrail-diff` | Artifact the comment step reads                                                                                                  |

Outputs: `changed` (`true` when a diagram changed) and `diagrams` (how many).

### `archtrail/action/comment`

| Input             | Default               | Description                                                              |
| ----------------- | --------------------- | ------------------------------------------------------------------------ |
| `version`         | `0`                   | archtrail version that renders the comment (npm); use the same as above  |
| `cli`             |                       | Command that runs archtrail instead of `npx @archtrail/cli`              |
| `artifact-name`   | `archtrail-diff`      | Artifact written by the diff step                                        |
| `previews-branch` | `archtrail-previews`  | Branch for the preview images                                            |
| `github-token`    | `${{ github.token }}` | Token that can comment and push the previews branch                      |

Outputs: `comment-url`, `changed`.

With the default branch checked out first (as in [the example](examples/architecture-comment.yml)), the comment also:

- names the **owners** of each changed diagram, from its `owner` in `architecture.yml` or else from `CODEOWNERS`, and the other diagrams that show a changed element, with their owners;
- links **tickets**: issue keys such as `PAY-123` in the commit messages and the pull request title, when `archtrail.config.yml` sets `tickets.url` (e.g. `https://acme.atlassian.net/browse/{key}`). No API calls, no tokens.

Both come from the default branch's files, never from the pull request, so a pull request cannot choose whom the comment mentions. Needs archtrail 0.4 or later.

### `archtrail/action/cleanup`

Inputs `previews-branch` and `github-token`, as above.

## Security

A workflow triggered by `pull_request` from a fork runs the fork's code with a read-only token: it cannot comment. The usual workaround, `pull_request_target` with a checkout of the pull request, hands write access to untrusted code. This Action splits the work instead, as [GitHub recommends](https://securitylab.github.com/resources/github-actions-preventing-pwn-requests/):

- the diff runs on `pull_request`, read-only, and only produces an artifact;
- the comment runs on `workflow_run` with write access, runs no code from the pull request, and treats the artifact as untrusted: the pull request number must belong to the commit that triggered the run, image names must match `<id>.before.svg` / `<id>.after.svg`, images must be SVG and are stripped of scripts, event handlers and external links, and `archtrail diff --from-json` rebuilds the diff field by field, refusing anything unexpected;
- owners and ticket links come from the default branch's checkout, and labels from the pull request cannot mention anyone;
- cleanup runs on `pull_request_target` but checks out nothing.

Preview images live on their own branch, so they never touch your code branches. For private repositories, comment images are served through `github.com/<owner>/<repo>/raw/…`, which only people with access to the repository can open.

## License

Apache-2.0
