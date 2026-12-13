# archtrail Action

Review architecture changes like code. On every pull request, [archtrail](https://github.com/archtrail/archtrail) compares the architecture diagrams (PlantUML, Mermaid, D2, draw.io, Structurizr DSL) with the base branch and posts **one comment**, updated in place on every push:

- what changed, per diagram: elements and relations added, removed or changed;
- before and after images of each changed diagram, with everything that did not change faded and the changes framed and tagged **NEW**, **CHANGED** or **REMOVED**.

<p align="center">
  <img src="https://raw.githubusercontent.com/archtrail/archtrail/main/docs/guide/images/visual-diff.png" alt="A diagram before and after a pull request: on the after image everything is faded except two new services, framed in red and tagged NEW." width="840">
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
      - uses: actions/checkout@v7 # the default branch: CODEOWNERS and config, nothing is run
        with:
          persist-credentials: false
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

In a public repository, GitHub blocks `pull_request_target` unless an Actions policy allows it: without one, cleanup ends in "Startup failure". Allow the event for this workflow only, in **Settings → Actions → Policies → New policy**: enforcement **Active**, target workflow path `.github/workflows/architecture-cleanup.yml`, rule **Restrict events** with `pull_request_target` allowed. Or with the GitHub CLI:

```sh
gh api -X POST repos/OWNER/REPO/actions/policies --input - <<'JSON'
{
  "name": "Allow pull_request_target for architecture cleanup",
  "enforcement": "active",
  "conditions": { "workflow_path": { "include": [".github/workflows/architecture-cleanup.yml"], "exclude": [] } },
  "rules": [{ "type": "restrict_action_events", "parameters": { "allowed_events": ["pull_request_target"] } }]
}
JSON
```

The policy is safe for this workflow because cleanup checks out nothing and runs no code from the pull request (see [Security](#security)). Private and internal repositories need no policy.

The diff job runs on every pull request and finishes in seconds when no diagram changed, so it can be a required status check.

Two optional workflows complete the setup: [`architecture-release.yml`](examples/architecture-release.yml) attaches the [audit report](#audit-report-on-every-release) to every release, and [`architecture-pages.yml`](examples/architecture-pages.yml) publishes the [site](#site-on-github-pages).

## Strict mode

Mark the code your diagrams describe in `archtrail.config.yml`:

```yaml
strict:
  - code: services/payments
    diagrams: payments/**
```

and set `strict: true` on `archtrail/action`. A pull request that changes `services/payments` without touching a diagram in `payments/` then fails the diff job, and the comment says which files need an architecture update. Label the pull request `no-architecture-change` (`strict-skip-label`) when the diagrams still hold; only people with write access can set labels.

## Audit report on every release

```yaml
name: Architecture report
on:
  release:
    types: [published]
permissions:
  contents: write # upload release assets
  pull-requests: read # approvals
jobs:
  report:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
      - uses: archtrail/action/report@v0
```

Attaches `architecture-report.md` and `architecture-report.json` to the release: every change to each diagram since the previous release, with its commit, author, pull request, approvers, tickets and linked decisions. Evidence for ISO 27001, SOC 2, DORA or NIS2 audits that each shipped version carries.

## Site on GitHub Pages

```yaml
name: Architecture site
on:
  push:
    branches: [main]
permissions:
  contents: read
  pages: write
  id-token: write
jobs:
  pages:
    runs-on: ubuntu-latest
    environment:
      name: github-pages
      url: ${{ steps.pages.outputs.page-url }}
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0 # each diagram's history
      - id: pages
        uses: archtrail/action/pages@v0
        # with:
        #   hub: acme/architecture-hub # update the organization's hub right away
        #   hub-token: ${{ secrets.ARCHTRAIL_HUB_DISPATCH_TOKEN }}
```

Set **Settings → Pages → Source** to **GitHub Actions** once. Rendered diagrams are cached between runs.

## Webhooks

Set `webhook-url` (and `webhook-secret`, from a repository secret) on `comment`, `cleanup` and `report` to send [archtrail webhook events](https://archtrail.github.io/archtrail/p/guides-webhooks.html) to n8n, Zapier, Power Automate or your own endpoint:

| Event                  | Sent by   | When                                          |
| ---------------------- | --------- | --------------------------------------------- |
| `architecture.changed` | `comment` | a pull request changes the model              |
| `architecture.merged`  | `cleanup` | that pull request is merged                   |
| `report.published`     | `report`  | the audit report is attached to a release     |

```yaml
- uses: archtrail/action/comment@v0
  with:
    webhook-url: ${{ vars.ARCHITECTURE_WEBHOOK_URL }}
    webhook-secret: ${{ secrets.ARCHITECTURE_WEBHOOK_SECRET }}
```

Only these privileged jobs send events, so a pull request from a fork never sees the secret. For `architecture.merged`, the comment job keeps the checked diff on the previews branch (`pr-<number>/diff.json`) until the pull request closes; to name owners, check out the default branch in the cleanup job as in the comment job.

### Slack, Teams, Jira and Linear

`notify` sends the same events to the [native connectors](https://archtrail.github.io/archtrail/p/guides-webhooks.html#slack-teams-jira-and-linear) (archtrail 0.6 or later): Slack and Teams get a message on every change, mentioning the owners of the changed diagrams; Jira and Linear get a comment on each issue the change names, once it is merged. Give each one its secret:

```yaml
- uses: archtrail/action/comment@v0
  with:
    notify: slack,jira
    slack-webhook-url: ${{ secrets.ARCHITECTURE_SLACK_WEBHOOK_URL }}

- uses: archtrail/action/cleanup@v0
  with:
    notify: slack,jira
    slack-webhook-url: ${{ secrets.ARCHITECTURE_SLACK_WEBHOOK_URL }}
    jira-email: ${{ vars.JIRA_EMAIL }}
    jira-token: ${{ secrets.JIRA_API_TOKEN }}
```

Mentions come from `connectors.slack.owners` and `connectors.teams.owners` in `archtrail.config.yml`, read from the default branch: check it out first, as in [the example](examples/architecture-comment.yml). Jira's site is `jira-url`, else the one of `tickets.url`.

## How it works

1. **`archtrail/action`** (on `pull_request`, read-only) compares the pull request's merge commit with the branch it merges into, using the archtrail Docker image (`ghcr.io/archtrail/archtrail`, with Java, PlantUML and a browser for Mermaid). It uploads the result as the `archtrail-diff` artifact: `diff.json`, the images and the pull request number.
2. **`archtrail/action/comment`** (on `workflow_run`, write access) downloads that artifact, checks it, publishes the images on the `archtrail-previews` branch under `pr-<number>/<commit>/` and writes or updates the comment. A pull request with no diagram changes gets no comment; if an earlier commit had changes, the comment says there are none any more.
3. **`archtrail/action/cleanup`** (on `pull_request_target`, closed) deletes `pr-<number>/` from the previews branch and notes in the comment that the images were removed.

## Inputs

### `archtrail/action`

| Input           | Default          | Description                                                                                                                      |
| --------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `version`       | `0`              | archtrail Docker image tag: `0.7.0`, `0.7` or `0`                                                                                |
| `cli`           |                  | Command that runs archtrail instead of the Docker image, e.g. `npx --yes @archtrail/cli@0.7.0`; rendering then uses `PLANTUML_JAR`, `PLANTUML_SERVER` or `KROKI_URL` |
| `source`        | from config      | Diagrams directory; default `source` in `archtrail.config.yml`, else `docs/architecture`                                         |
| `base`          | the PR base      | Commit to compare with, when the checkout is not the merge commit                                                                |
| `images`        | `true`           | Render marked before/after images                                                                                                 |
| `site`          | `false`          | Also build the whole site and attach it to the run as the `archtrail-site` artifact                                              |
| `artifact-name` | `archtrail-diff` | Artifact the comment step reads                                                                                                  |
| `strict`        | `false`          | Fail when code marked by the `strict` rules of the config changed without its diagrams ([strict mode](#strict-mode))              |
| `strict-skip-label` | `no-architecture-change` | A pull request with this label passes strict mode                                                                    |

Outputs: `changed` (`true` when a diagram changed), `diagrams` (how many) and `strict-failed`.

### `archtrail/action/comment`

| Input             | Default               | Description                                                              |
| ----------------- | --------------------- | ------------------------------------------------------------------------ |
| `version`         | `0`                   | archtrail version that renders the comment (npm); use the same as above  |
| `cli`             |                       | Command that runs archtrail instead of `npx @archtrail/cli`              |
| `artifact-name`   | `archtrail-diff`      | Artifact written by the diff step                                        |
| `previews-branch` | `archtrail-previews`  | Branch for the preview images                                            |
| `github-token`    | `${{ github.token }}` | Token that can comment and push the previews branch                      |
| `webhook-url`     |                       | Send `architecture.changed` here ([webhooks](#webhooks))                 |
| `webhook-secret`  |                       | Signs the webhook body; pass a secret                                    |
| `notify`          |                       | Also send events to `slack`, `teams`, `jira`, `linear` ([connectors](#slack-teams-jira-and-linear)) |
| `slack-webhook-url`, `teams-webhook-url`, `jira-url`, `jira-email`, `jira-token`, `linear-token` | | What each connector needs; pass secrets |

Outputs: `comment-url`, `changed`.

With the default branch checked out first (as in [the example](examples/architecture-comment.yml)), the comment also:

- names the **owners** of each changed diagram, from its `owner` in `architecture.yml` or else from `CODEOWNERS`, and the other diagrams that show a changed element, with their owners;
- links **tickets**: issue keys such as `PAY-123` in the commit messages and the pull request title, when `archtrail.config.yml` sets `tickets.url` (e.g. `https://acme.atlassian.net/browse/{key}`). No API calls, no tokens.

Both come from the default branch's files, never from the pull request, so a pull request cannot choose whom the comment mentions. Needs archtrail 0.4 or later.

### `archtrail/action/cleanup`

Inputs `previews-branch`, `github-token`, `webhook-url`, `webhook-secret`, `notify` and the connector inputs, `version` and `cli`, as above. The webhook and the connectors get `architecture.merged` for merged pull requests.

### `archtrail/action/report`

| Input          | Default               | Description                                                       |
| -------------- | --------------------- | ----------------------------------------------------------------- |
| `version`, `cli`, `source` |           | As for `archtrail/action`                                         |
| `tag`          | the release's tag     | Release to report on; the range starts at the previous tag        |
| `asset-name`   | `architecture-report` | Attached as `<name>.md` and `<name>.json`                         |
| `github-token` | `${{ github.token }}` | Reads pull requests and approvals, uploads the assets             |
| `webhook-url`, `webhook-secret` |      | Send `report.published`                                           |

Outputs: `markdown`, `json` (paths of the report files).

### `archtrail/action/pages`

Inputs `version`, `cli`, `source` as for `archtrail/action`, and `cache` (`true`: keep rendered diagrams with `actions/cache`). Output: `page-url`.

With `hub` (the hub repository, `owner/name`) and `hub-token` (a secret token allowed to dispatch to it), the step tells an [archtrail hub](https://archtrail.github.io/archtrail/p/guides-hub.html) to gather this repository as soon as the site is deployed, with a `repository_dispatch` of type `archtrail-published`. A hub set up with `archtrail init --hub` listens for it. If the hub cannot be told, the step only warns.

## Security

A workflow triggered by `pull_request` from a fork runs the fork's code with a read-only token: it cannot comment. The usual workaround, `pull_request_target` with a checkout of the pull request, hands write access to untrusted code. This Action splits the work instead, as [GitHub recommends](https://securitylab.github.com/resources/github-actions-preventing-pwn-requests/):

- the diff runs on `pull_request`, read-only, and only produces an artifact;
- the comment runs on `workflow_run` with write access, runs no code from the pull request, and treats the artifact as untrusted: the pull request number must belong to the commit that triggered the run, image names must match `<id>.before.svg` / `<id>.after.svg`, images must be SVG and are stripped of scripts, event handlers and external links, and `archtrail diff --from-json` rebuilds the diff field by field, refusing anything unexpected;
- owners and ticket links come from the default branch's checkout, and labels from the pull request cannot mention anyone;
- cleanup runs on `pull_request_target` and runs no code from the pull request; it checks out nothing, or only the default branch;
- webhooks are sent only from the comment, cleanup and report jobs, so the secret never reaches a fork's code.

Preview images live on their own branch, so they never touch your code branches. For private repositories, comment images are served through `github.com/<owner>/<repo>/raw/…`, which only people with access to the repository can open.

## License

Apache-2.0
