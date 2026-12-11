# .github

Default community health files and reusable GitHub Actions workflows for [@pacocartones](https://github.com/pacocartones)' repositories. One change here reaches every repository that uses them.

- [Community health files](#community-health-files)
- [Reusable workflows](#reusable-workflows): [verify](#verify), [commit-policy](#commit-policy), [codeql](#codeql), [labels-sync](#labels-sync), [ai-footer-strip](#ai-footer-strip), [not-blocked](#not-blocked), [pr-description](#pr-description), [release-reason](#release-reason), [ai-trailer-alert](#ai-trailer-alert), [scorecard-analysis](#scorecard-analysis), [runner input](#runner-input)
- [Pinning by SHA](#pinning-by-sha)
- [Security rules](#security-rules)
- [Releases](#releases)
- [Developing this repository](#developing-this-repository)

## Community health files

GitHub uses these files in every repository owned by @pacocartones, private ones included, that has no file of the same kind of its own (in its root, `.github/` or `docs/`); this repository itself must stay public. A repository's own file always wins ([GitHub Docs](https://docs.github.com/en/communities/setting-up-your-project-for-healthy-contributions/creating-a-default-community-health-file)). They are the account's shared texts; sources and licences are in [`THIRD_PARTY.md`](THIRD_PARTY.md).

| File | Purpose |
|---|---|
| [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) | Contributor Covenant 3.0, unmodified except the contact. Repositories never keep their own copy. |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | Generic contribution guide. Links to [`AI_POLICY.md`](AI_POLICY.md), which is kept here for that link (it is not a community health file). |
| [`SECURITY.md`](SECURITY.md) | Report vulnerabilities privately through GitHub private vulnerability reporting. |
| [`SUPPORT.md`](SUPPORT.md) | Where to ask questions and report bugs. |
| [`.github/ISSUE_TEMPLATE/`](.github/ISSUE_TEMPLATE/) | One form per issue type (Bug, Feature, Docs, Data, Task), each setting `type:` and no labels, plus `config.yml` with the support and security links. |
| [`.github/pull_request_template.md`](.github/pull_request_template.md) | What changed and why, how it was tested, follow-ups noticed, and a checklist (checks run, changelog, factual sources, AI disclosure). |

Notes:

- Issue templates are all-or-nothing: if a repository has any valid template or `config.yml` in its own `.github/ISSUE_TEMPLATE/`, none of these defaults is used there.
- The forms set the account's issue type with `type:` and apply no labels. The label set is [`.github/labels.tsv`](.github/labels.tsv) (labels v2): if a form ever applies a label, it must exist here and in every repository that uses the form.
- Inherited files are not in clones: agents read them here.
- `SECURITY.md` relies on private vulnerability reporting, which is enabled per repository (Settings → Advanced Security).
- A license cannot be inherited; every repository needs its own `LICENSE`.

## Reusable workflows

Each workflow runs on `workflow_call` only, grants nothing at the top (`permissions: {}`), declares the narrowest permissions per job, pins every action by full commit SHA, checks out with `persist-credentials: false`, and needs no secrets. A called workflow can never get more permissions than the calling job grants, so each example below grants exactly what the workflow needs.

In the examples, replace `<sha>` with the full commit SHA of a release tag of this repository (see [Pinning by SHA](#pinning-by-sha)). A check's name is `<caller job> / <job name>`: the caller's job `name` (its id, when it has none), then the name of the job in the reusable workflow, for example `commit-policy / Commit policy`.

`verify`, `commit-policy`, `ai-footer-strip`, `not-blocked`, `pr-description`, `release-reason` and `ai-trailer-alert` also take a `runner` input, for private repositories only: see [Runner input](#runner-input).

### verify

[`.github/workflows/verify.yml`](.github/workflows/verify.yml), for a Node project with a `package-lock.json`: sets up Node from `.nvmrc`, runs `npm ci --ignore-scripts`, then `npm test` and `npm run check` when `package.json` defines them, then any extra commands.

Also takes [`runner`](#runner-input).

| Input | Default | Description |
|---|---|---|
| `working-directory` | `.` | Directory with `package.json` and `package-lock.json`. |
| `node-version-file` | `.nvmrc` | File that pins the Node version, relative to the repository root. |
| `extra-commands` | `''` | Shell commands run last in `working-directory` (bash, stops at the first error). |
| `shellcheck` | `false` | When `true`, runs `shellcheck -S warning` on every `*.sh` file tracked in the repository (`git ls-files '*.sh'`, from the root) before `npm ci`, and fails on any warning. Uses the `shellcheck` that GitHub-hosted Ubuntu runners ship; a self-hosted [`runner`](#runner-input) needs it on `PATH`, or the step fails. |

Permissions: `contents: read`.

```yaml
# .github/workflows/verify.yml in the calling repository
name: Verify
on:
  pull_request:
  push:
    branches: [main]
permissions: {}
jobs:
  verify:
    permissions:
      contents: read
    uses: pacocartones/.github/.github/workflows/verify.yml@<sha> # vX.Y.Z
    with:
      extra-commands: |
        npm run lint
        npm run build
```

### commit-policy

[`.github/workflows/commit-policy.yml`](.github/workflows/commit-policy.yml): for `pull_request` events, checks only the new commits of the pull request (base..head, merge commits left out):

1. A commit whose author or committer looks like the maintainer must use exactly the maintainer name and email, or exactly one of the `extra-identities` pairs. It looks like the maintainer when a name or email is the maintainer name or login, the maintainer email or the login's noreply address, a name or email of an `extra-identities` pair, or when it matches `maintainer-patterns`. By default that pattern catches the tool and agent identities `maintainer`, `agent:*` and `@hq.local` addresses, which must never author maintainer commits.
2. Such a commit carries no AI co-author trailer (`Co-authored-by: Claude …`, `Copilot`, `Codex`, …), no "Generated with/by …" footer (optionally `by:` with a colon, and the tool name optionally as a link or in `_`/`*` emphasis: `Generated with [Claude Code](…)`, `Generated with **Claude Code**`, `Generated by: Claude`; the tool name is a whole word, so `Generated by: cursory review` is not a footer) and no robot emoji 🤖: the footers [pr-description](#pr-description) rejects, plus the emoji. Other contributors keep their own identities and attribution choices.
3. A pull request from a branch of the repository itself uses a branch name matching `branch-pattern`. The default is the standards v2 rule: `<type>/<short-slug>` in lowercase `a-z`, `0-9` and hyphens, with dots only in a `vX.Y.Z` segment (`docs/pin-action-v1.8.0`), or `release/vX.Y.Z` for the pull request that prepares that release. The same default also accepts the shared tool branches, which exist only where a tool uses them: `bot/*` (our Apps), `codex-security/arp_<hex32>` and `changeset-release/main`. Any other tool prefix, `claude/*` included, is rejected: create the branch with its standard name before the first commit. Branches in forks are not checked; `dependabot/*` branches are exempt when Dependabot opened them.
4. A pull request opened by a maintainer has a title matching `title-pattern`. A maintainer is the author whose numeric account id (`.pull_request.user.id` in the event) equals `maintainer-id` or one of the space-separated `extra-ids`, so a renamed account still counts, or whose login equals `maintainer-login` or one of the space-separated `extra-logins` (compared case-insensitively); with no id to compare (`maintainer-id` and `extra-ids` empty), or an event without an id, only the logins decide. The default is a Conventional Commits header: a type of the default `branch-pattern` (`feat`, `fix`, `docs`, `data`, `test`, `ci`, `chore`, `refactor`), an optional `(scope)` in `a-z`, `0-9`, `.`, `_`, `/` and `-`, an optional `!`, then `: ` and a subject, for example `feat(commit-policy): check pull request titles`. With a squash merge the title becomes the commit. Pull requests by anyone else (outside contributors, Dependabot, Apps) are not checked. The title is read from the event file with `jq`, never pasted into the script. A title is edited without a new commit, so the caller runs on `edited` as well (see the example below); a rerun reads the old event, so a corrected title needs the run that the edit starts.
5. With `require-body: true`, a commit that looks like the maintainer's (rule 1), other than a merge commit, has a body (a blank line after the header, then at least one line of text) unless its header type is `docs` or `chore`. The body says why the change is made. Outside contributors' commits are not checked. Off by default.

Outside a pull request, or with no event file, it does nothing and passes.

| Input | Default | Description |
|---|---|---|
| `maintainer-name` | `Paco Cartones` | The maintainer's `git user.name`. |
| `maintainer-email` | `253313177+pacocartones@users.noreply.github.com` | The maintainer's `git user.email`. |
| `maintainer-login` | `pacocartones` | The maintainer's GitHub login. A pull request by this login (any case) or by `maintainer-id` is the maintainer's for rule 4. |
| `maintainer-id` | `253313177` | The maintainer's numeric GitHub account id. A pull request whose author has exactly this id is the maintainer's for rule 4, even after a rename. Empty leaves only `maintainer-login` (and `extra-ids`). |
| `extra-logins` | `LeonMAG` | Space-separated GitHub logins of more maintainers, compared case-insensitively, as in [pr-description](#pr-description). A pull request by one of them is a maintainer's for rule 4. The default is the second maintainer ([MAINTAINERS.md](MAINTAINERS.md)); empty leaves only `maintainer-login`. |
| `extra-ids` | `261010486` | Space-separated numeric GitHub account ids of more maintainers. A pull request whose author has exactly one of these ids is a maintainer's for rule 4, even after a rename. The default is the second maintainer's account id; empty leaves only `maintainer-id`. |
| `branch-pattern` | `^((feat\|fix\|docs\|data\|test\|ci\|chore\|refactor)/((([a-z0-9]+\|v[0-9]+\.[0-9]+\.[0-9]+)-)+([a-z0-9]+\|v[0-9]+\.[0-9]+\.[0-9]+)\|[a-z0-9]+\|v[0-9]+\.[0-9]+\.[0-9]+)\|release/v[0-9]+\.[0-9]+\.[0-9]+\|bot/[a-z0-9][a-z0-9/-]*\|codex-security/arp_[0-9a-f]{32}\|changeset-release/main)$` | Extended regex for branch names (standards v2 and the shared tool branches, see rule 3). |
| `maintainer-patterns` | `^(maintainer\|agent:.*)$\|@hq\.local$\|^leonmag$\|(^\|\+)leonmag@users\.noreply\.github\.com$` | Extended regex, matched case-insensitively against each author and committer name and email; a match also makes it a maintainer commit (rule 1). It catches tool or agent identities that must never author maintainer commits, and by default also the second maintainer's login and noreply address (with or without the account number). A value replaces the whole default. Empty matches nothing. |
| `extra-identities` | `Leon Marcos <261010486+LeonMAG@users.noreply.github.com>` | Newline-separated `Name <email>` pairs that are also valid maintainer identities (one line per address). Their names and emails also make it a maintainer commit. The default is the second maintainer's GitHub noreply identity; a value replaces it, so list that pair too if it should still count. Empty leaves only the maintainer pair. |
| `title-pattern` | `^(feat\|fix\|docs\|data\|test\|ci\|chore\|refactor)(\([a-z0-9._/-]+\))?!?: [^[:space:]].*$` | Extended regex that the title of a pull request opened by the maintainer (`maintainer-id` or `maintainer-login`) must match, as one string (rule 4). Empty turns the title check off. |
| `require-body` | `false` | `true` makes rule 5 apply: a maintainer commit other than `docs`, `chore` or a merge has a body. |
| `runner` | `'"ubuntu-latest"'` | See [Runner input](#runner-input). |

Permissions: `contents: read`.

```yaml
# .github/workflows/commit-policy.yml in the calling repository
name: Commit policy
on:
  pull_request:
    types: [opened, edited, synchronize, reopened] # edited: a corrected title is checked again
permissions: {}
jobs:
  commit-policy:
    permissions:
      contents: read
    uses: pacocartones/.github/.github/workflows/commit-policy.yml@<sha> # vX.Y.Z
    with:
      # Optional: every maintainer commit except docs:, chore: and merges has a body (rule 5).
      require-body: ${{ 'true' }}
```

With the defaults, the second maintainer of [MAINTAINERS.md](MAINTAINERS.md) counts as a maintainer for every rule: their commits by their GitHub noreply identity (rules 1, 2 and 5) and their pull requests (rule 4), so a caller passes none of it. A commit counts as a maintainer's (rules 1, 2 and 5) only through `extra-identities` or `maintainer-patterns`; `extra-logins` and `extra-ids` count for rule 4 only. Another address of the same person goes in the caller's own `extra-identities`, next to the default pair.

The `uses:` line lives in the pull request's own tree, so a pull request could point it elsewhere. Make the check required in branch protection and review changes to workflow files.

### codeql

[`.github/workflows/codeql.yml`](.github/workflows/codeql.yml): CodeQL code scanning for one language.

| Input | Default | Description |
|---|---|---|
| `language` | `javascript-typescript` | CodeQL language (`python`, `actions`, …). |
| `build-mode` | `none` | `none` or `autobuild`. |

Permissions: `security-events: write`, `actions: read`, `contents: read`.

```yaml
# .github/workflows/codeql.yml in the calling repository
name: CodeQL
on:
  pull_request:
  schedule:
    - cron: '0 4 * * 1'
  workflow_dispatch: {}
permissions: {}
jobs:
  codeql:
    permissions:
      security-events: write
      actions: read
      contents: read
    uses: pacocartones/.github/.github/workflows/codeql.yml@<sha> # vX.Y.Z
```

For several languages, add `strategy: { matrix: { language: [javascript-typescript, actions] } }` to the job and pass `with: { language: '${{ matrix.language }}' }`.

### labels-sync

[`.github/workflows/labels-sync.yml`](.github/workflows/labels-sync.yml): creates or updates the calling repository's labels from the shared labels file and, if it exists, from the repository's own extra labels file. Run it by hand from a `workflow_dispatch` workflow.

| Input | Default | Description |
|---|---|---|
| `labels-file` | `.github/labels.tsv` | The shared labels file (the account's standard set), in the calling repository. |
| `extra-labels-file` | `.github/labels.extra.tsv` | The repository's own extra labels; skipped if the file does not exist. |
| `prune` | `false` | Delete labels that are in neither file and that no issue or pull request carries. |

The extra file holds the labels a repository declares on purpose on top of the shared set, such as `area:*` labels or the labels its merge queue creates. Its labels are created or updated like the shared ones and are never pruned. A name declared in both files, or twice in one file (compared case-insensitively), is an error: the run reports it and stops before changing any label.

With `prune: true`, a label in neither file is deleted only when one GraphQL query for that label (`repository.label` with its `name`, `issues.totalCount` and `pullRequests.totalCount`, which count open and closed items; the label name is passed as a variable) succeeds without errors, returns the label by the same name and gives 0 for both counts. The counts are read from the label itself, not through the search API, whose index can lag behind a label just applied; `gh issue list --label` and `gh pr list --label` go through that search, so they are not used. If an issue or a pull request carries the label, it is kept and the run prints a warning naming it and whether an issue or a pull request carries it; if the query fails, returns errors, no label, another name or a count that is not a number, it is kept with a "use unknown" warning too. Declare it in the extra file to keep it on purpose. Prune reads at most 1000 labels: if `gh label list` returns 1000, the run prints a warning that pruning may be incomplete and skips prune. Prune does not run when a line has an invalid colour.

Permissions: `contents: read`, `issues: write`, `pull-requests: read`. The prune check reads each label's `pullRequests.totalCount`, which needs `pull-requests: read`: without it, in one run tested in a private repository, the query answered `label: null` with a `FORBIDDEN` error and every label was kept, so nothing was ever pruned (a public repository was not tested). The calling job has to grant all three, because a called workflow cannot have more permissions than its caller: GitHub refuses to start it.

File format (both files): one label per line, tab-separated `name`, `color` (six hex digits, no `#`) and `description` (may be empty). Blank lines and lines starting with `#` are ignored.

```tsv
# name	color	description (labels v2: see .github/labels.tsv)
needs info	fbca04	Waiting for more information from the author
good first issue	7057ff	Good for newcomers
```

```yaml
# .github/workflows/labels-sync.yml in the calling repository
name: Labels sync
on:
  workflow_dispatch:
    inputs:
      prune:
        description: Delete unused labels that are in neither labels file
        type: boolean
        default: false
permissions: {}
jobs:
  sync:
    permissions:
      contents: read
      issues: write
      pull-requests: read
    uses: pacocartones/.github/.github/workflows/labels-sync.yml@<sha> # vX.Y.Z
    with:
      prune: ${{ inputs.prune }}
```

### ai-footer-strip

[`.github/workflows/ai-footer-strip.yml`](.github/workflows/ai-footer-strip.yml): when a maintainer account (`maintainer-id`, by default @pacocartones, or one of `extra-ids`, by default the second maintainer of [MAINTAINERS.md](MAINTAINERS.md)) opens or edits an issue or a pull request (its description), or posts or edits a comment, review comment or review, removes a line that is entirely an AI footer (`Generated by|with` Claude Code, optionally `by:` with a colon, the tool name optionally as a link or in `_`/`*` emphasis of its own, with a robot emoji, `_`/`*` emphasis around the line or a final period) and the blank lines it leaves at the end. It covers Claude Code only; text by any other account is never edited.

- When footers are the last text of the body (one, or several with only blank lines between them), one `---` line just before the first of them (only blank lines between them) goes too if a blank line or the start of the body comes before it, while a `---` under a line of text (a heading underline), one with text between it and the footer, or one before a footer that has text after it stays; nothing else in the text changes.
- A maintainer account is matched by its numeric id, so a renamed account is still recognized.
- The job gets only ids, the event name, the repository and the URL: no body or title goes into an expression, `env:`, a command line argument, the log, a notice or the job summary, because the Actions log prints a step's environment and a public log keeps that text after it is edited.
- The script reads the text inside the step with `gh api` (a GET of the endpoint it would write to: the issue, the pull request, the comment, the review comment or the review itself) into a file under `$RUNNER_TEMP`, and takes the body byte for byte; without a footer it writes nothing.
- With a footer, right before writing it reads the item again and compares the two bodies byte for byte: if they differ it strips the new one and reads again, three times at most, then fails without writing; if the new body has no footer it writes nothing. This narrows the window and does not close it: the API has no conditional write, so an edit that lands between the last read and the write can still be overwritten.
- A read that answers 404 or 410 means the item no longer exists: the job ends green, writes nothing and logs the kind of object, never its text. Any other failed read (403 included), any failed write, and a tool that fails while looking for the footer fail the job with one `::error::` line; gh's own output is never shown.
- Inputs: `maintainer-id` and `extra-ids` (below) and [`runner`](#runner-input); no checkout; each edit leaves a notice and a job-summary line with the event, id and URL, and no comment.
- Its own edit does not trigger other workflows, so a check of the caller that read the description with the footer stays red until the next push or edit.

| Input | Default | Description |
|---|---|---|
| `maintainer-id` | `253313177` | The maintainer's numeric GitHub account id: text written by this account is edited, even after a rename of the login. Empty, or anything that is not a number, edits nothing of this account. |
| `extra-ids` | `261010486` | Space-separated numeric GitHub account ids of more maintainers (spaces only, no newlines): text written by one of these accounts is edited too. Words that are not numbers are ignored. The default is the second maintainer's account id; a value replaces it, and empty leaves only `maintainer-id`. |

Permissions: `issues: write`, `pull-requests: write`.

```yaml
# .github/workflows/ai-footer.yml in the calling repository
name: AI footer
on:
  pull_request:
    types: [opened, edited]
  issues:
    types: [opened, edited]
  issue_comment:
    types: [created, edited]
  pull_request_review_comment:
    types: [created, edited]
  pull_request_review:
    types: [submitted, edited]
permissions: {}
jobs:
  strip:
    permissions:
      issues: write
      pull-requests: write
    uses: pacocartones/.github/.github/workflows/ai-footer-strip.yml@<sha> # vX.Y.Z
```

### not-blocked

[`.github/workflows/not-blocked.yml`](.github/workflows/not-blocked.yml): fails while a pull request carries the `blocked` label, so where it is a required check a blocked pull request cannot be merged, by hand or by a queue. The label means the pull request waits on something outside it, described in a «Blocked» section of its description; removing the label reruns the check. No inputs but [`runner`](#runner-input), no checkout, no permissions: it reads only the event's label names. Its check name in the caller is `<job id> / Not blocked`.

Permissions: none.

```yaml
# .github/workflows/not-blocked.yml in the calling repository
name: Not blocked
on:
  pull_request:
    types: [opened, synchronize, reopened, labeled, unlabeled]
permissions: {}
jobs:
  not-blocked:
    permissions: {}
    uses: pacocartones/.github/.github/workflows/not-blocked.yml@<sha> # vX.Y.Z
```

### pr-description

[`.github/workflows/pr-description.yml`](.github/workflows/pr-description.yml): fails a maintainer's pull request while its description carries an AI footer: a "Generated with/by <tool>" line (the tool name as a whole word) or a `Co-authored-by:` trailer of an AI tool or agent, matched case-insensitively. Any other pull request passes at once with "not a maintainer pull request: not checked": outside contributors keep their own attribution choices, as in [commit-policy](#commit-policy).

The maintainer is the pull request's author whose numeric account id equals `maintainer-id` (default `253313177`), so a renamed account still counts, or whose login equals `maintainer-login` (default `pacocartones`) or one of the space-separated `extra-logins` (default `LeonMAG`, the second maintainer of [MAINTAINERS.md](MAINTAINERS.md); empty leaves only the maintainer), compared case-insensitively. A caller that sets `extra-logins` replaces the default.

No checkout: it reads the current description through the API, never from the event, because [ai-footer-strip](#ai-footer-strip) removes a footer by editing the description with `GITHUB_TOKEN`, which starts no new run, and a rerun reads the old event. It reads up to 4 times, 10 seconds apart, and passes at the first read without a footer. It fails when every read had one (editing the description reruns it) and when no read worked: it never passes unread. Inputs: `maintainer-login`, `maintainer-id`, `extra-logins` and [`runner`](#runner-input). Its check name in the caller is `<job id> / PR description`.

Permissions: `pull-requests: read`.

```yaml
# .github/workflows/pr-description.yml in the calling repository
name: PR description
on:
  pull_request:
    types: [opened, edited, synchronize, reopened]
permissions: {}
jobs:
  pr-description:
    permissions:
      pull-requests: read
    uses: pacocartones/.github/.github/workflows/pr-description.yml@<sha> # vX.Y.Z
```

`edited` checks a changed description again; `synchronize` gives each new head commit its own run, so a required check never waits for ever.

### release-reason

[`.github/workflows/release-reason.yml`](.github/workflows/release-reason.yml): on a release pull request, checks that it is in the milestone of the version it releases and says why. A pull request is a release pull request when the version in the caller's version file is higher at its head than at its merge base with the base branch; any other pull request passes with "not a release pull request". It does not depend on the branch name.

It fails, saying what is missing, unless:

- the pull request has a milestone whose title is `v<new version>` without any pre-release suffix (or `<tag-prefix>v<new version>`);
- its description has exactly one line `Release reason: (a)`, `(b)` or `(c)`: (a) a fix users rely on or a security fix, (b) a complete milestone, (c) 30 days without a release;
- under (a), the new version is a patch;
- under (b), nothing but this pull request is open in the milestone, and at least one other item in it is closed;
- under (c), the latest `vX.Y.Z` release tag (no pre-release, no moving major tag such as `v1`) is at least 30 days old.

A pre-release version (`X.Y.Z-rc.N`) needs only the milestone and the reason line, and does not count as the latest release for the last rule.

Inputs: `version-file` (required, for example `package.json`), `version-path` (a `jq` path, default `.version`), `tag-prefix` (default empty) and [`runner`](#runner-input). No checkout: it reads the version file at the two commits, the milestone and the tags through the API on every run, so a new run or an edit of the pull request picks up a milestone that changed. Its check name in the caller is `<job id> / Release reason`.

Permissions: `contents: read`, `issues: read` and `pull-requests: read`.

```yaml
# .github/workflows/release-reason.yml in the calling repository
name: Release reason
on:
  pull_request:
    types: [opened, edited, synchronize, reopened, milestoned, demilestoned]
permissions: {}
jobs:
  release-reason:
    permissions:
      contents: read
      issues: read
      pull-requests: read
    uses: pacocartones/.github/.github/workflows/release-reason.yml@<sha> # vX.Y.Z
    with:
      version-file: package.json
```

### ai-trailer-alert

[`.github/workflows/ai-trailer-alert.yml`](.github/workflows/ai-trailer-alert.yml), for pushes to the default branch: fails when the commit that landed (`github.sha`, the head of the push) has an AI co-author trailer, a "Generated with/by" footer or the robot emoji 🤖 in its message, so that the maintainers see it at once. It only gives notice: nothing is rewritten, reverted or blocked. A squash merge can add such a line on its own, because GitHub puts the co-authors of the squashed commits into the squash commit's message.

- The pattern is [commit-policy](#commit-policy)'s, the same footers plus the emoji, matched case-insensitively; outside contributors' attribution counts too, since the run only reports.
- No checkout: it reads the message with `gh api` into a file under `$RUNNER_TEMP`, up to 3 times, 5 seconds apart, and never prints it. When no read works the run fails: it never passes unread.
- Only the commit at the head of the push is read, not every commit of a push.
- Inputs: [`runner`](#runner-input) only. Its check name in the caller is `<job id> / AI trailer alert`.

Permissions: `contents: read`.

```yaml
# .github/workflows/ai-trailer-alert.yml in the calling repository
name: AI trailer alert
on:
  push:
    branches: [main]
permissions: {}
jobs:
  alert:
    permissions:
      contents: read
    uses: pacocartones/.github/.github/workflows/ai-trailer-alert.yml@<sha> # vX.Y.Z
```

### scorecard-analysis

[`.github/workflows/scorecard-analysis.yml`](.github/workflows/scorecard-analysis.yml): [OpenSSF Scorecard](https://github.com/ossf/scorecard-action) for a public repository, publishing the results to the Scorecard API (badge and public API) and uploading the SARIF to code scanning. Its job and steps are those of [`scorecard.yml`](.github/workflows/scorecard.yml), the copy of ossf/scorecard-action's example kept here (see [`THIRD_PARTY.md`](THIRD_PARTY.md)); the caller chooses the triggers and sets `concurrency`.

- It runs only on the repository's default branch (other refs skip the job), with `cache-mode: none`, and fails when the Scorecard API rejects the results (`fail_on_publish_error`).
- When publishing, the Scorecard API checks the workflow file named in the results' signing certificate (`job_workflow_ref`), at the commit it names, against its [workflow restrictions](https://github.com/ossf/scorecard-action#workflow-restrictions) ([`post_results.go`](https://github.com/ossf/scorecard-webapp/blob/9c2f66d5f6ff56ca4a4ac2fba6ec8dcc5379d31c/app/server/post_results.go) at `9c2f66d`). Called this way, that file is `scorecard-analysis.yml` at the pinned commit, not the caller, so this file keeps the restrictions (a test checks it). The caller only has to grant `id-token: write` to the job that calls it.
- The calling repository's default branch must have the same name as this repository's, `main`: the API compares the branch of the run with the default branch of the repository that holds the workflow file, and rejects the results when they differ ([ossf/scorecard-webapp#554](https://github.com/ossf/scorecard-webapp/issues/554)).
- Not for private repositories: they cannot publish, and they need other permissions.
- No `runner` input: Scorecard runs only on GitHub-hosted Ubuntu runners. Its check name in the caller is `<job id> / Scorecard analysis`.

| Input | Default | Description |
|---|---|---|
| `publish-results` | `true` | Publish the results to the Scorecard API. `false` keeps the upload to code scanning only. |

Permissions: `security-events: write`, `id-token: write`.

```yaml
# .github/workflows/scorecard.yml in the calling repository
name: OpenSSF Scorecard
on:
  branch_protection_rule:
  schedule:
    - cron: '15 14 * * 0'
  push:
    branches: [main]
concurrency:
  group: ${{ github.workflow }}-${{ github.ref }}
  cancel-in-progress: true
permissions: {}
jobs:
  scorecard:
    permissions:
      security-events: write
      id-token: write
    uses: pacocartones/.github/.github/workflows/scorecard-analysis.yml@<sha> # vX.Y.Z
```

Keep the group name different from any `concurrency` group set inside a called workflow; this one sets none.

### Runner input

`verify`, `commit-policy`, `ai-footer-strip`, `not-blocked`, `pr-description`, `release-reason` and `ai-trailer-alert` take one more input, `runner`, so a private repository of the account can run them on the maintainer's own runner when its GitHub-hosted minutes run out. It is a JSON value for `runs-on`, in one of two shapes:

- a JSON string: `"ubuntu-latest"` (the default, written `'"ubuntu-latest"'` in YAML);
- a JSON array of labels: `["self-hosted","windows"]`.

The job runs on `${{ github.event.repository.private && github.event_name != 'pull_request_target' && fromJSON(inputs.runner) || 'ubuntu-latest' }}`. Job ids and names do not change, so required checks keep their names. A private caller sets a repository variable `CI_RUNNER` (Settings → Secrets and variables → Actions → Variables) and passes:

```yaml
    with:
      runner: ${{ vars.CI_RUNNER || '"ubuntu-latest"' }}
```

Without the variable, or without the input, it keeps `ubuntu-latest`. In a `schedule` event the repository visibility may be missing from the event payload, and then the job falls back to `ubuntu-latest`.

- Public repositories ignore the input and always use GitHub-hosted runners. Never register a self-hosted runner on a public repository: a pull request from a fork could run code on it.
- Register a self-hosted runner on each private repository that uses it, never for the whole account or an organization, so no other repository can send jobs to it.
- Never call these workflows with a self-hosted runner from a `pull_request_target` workflow; `runs-on` forces `ubuntu-latest` for that event anyway.
- A value that is not valid JSON makes the run fail before any step, with GitHub's own error about evaluating `runs-on` (`fromJSON`). No step of the workflow can print another message.
- Requirements of a self-hosted runner for these workflows: `bash` first on `PATH` (on Windows, Git for Windows' `C:\Program Files\Git\bin` before `C:\Windows\System32`, whose `bash.exe` is WSL's and fails), plus `jq`, `perl` and `gh` on `PATH` (Git for Windows ships `perl` but not `jq`), and `shellcheck` on `PATH` for `verify` only when the caller sets `shellcheck: true`. Node comes from `actions/setup-node`. Every `run:` step of these workflows uses `bash`.

## Pinning by SHA

Pin each reusable workflow to the full 40-character commit SHA of a release tag, with the tag as a comment. A SHA cannot move, so a later change here (or a compromised tag or branch) never reaches a caller until the caller updates the pin on purpose.

```bash
git ls-remote --tags https://github.com/pacocartones/.github
```

The line that ends in `vX.Y.Z^{}` gives the commit of that tag. Write `uses: pacocartones/.github/.github/workflows/<file>.yml@<sha> # vX.Y.Z`.

Dependabot proposes newer tags when the caller's `.github/dependabot.yml` has a `github-actions` entry. Group them so that all the pins move in one pull request:

```yaml
    groups:
      shared-workflows:
        patterns:
          - "pacocartones/.github*"
```

Review that pull request like any other change: read the tag messages and the diff between the two tags. `@main` also works but runs whatever is on `main` at the time, so use it only where that is wanted.

Once a week, and by hand, [`callers-check.yml`](.github/workflows/callers-check.yml) runs [`scripts/check-callers.mjs`](scripts/check-callers.mjs), which clones the public repositories listed there anonymously and checks that each pin is a full commit SHA on `main` (the commit of a release tag, as above) where the file exists as a `workflow_call` workflow with every input passed, that their Markdown `blob`/`tree` links into this repository, and links to its root with a `#fragment` (a heading of `README.md` on `main`), resolve (heading included), and that each calls the workflows it must. It does not check that the `# vX.Y.Z` comment names the tag of that commit, does not check private repositories, changes nothing, opens no issue, only reports how far behind a pin is, and stops running once GitHub turns off a public repository's schedules after 60 days without activity. Indented lines (four spaces or a tab, so links inside nested lists too) and code are not read. To run it by hand, run `git fetch origin` first: it reads the checkout's `origin/main`. The list of repositories is fixed (`REPOS` in the script): the first caller from a new public repository adds that repository to `REPOS` in the same pull request.

## Security rules

[`tests/workflow-policy.test.mjs`](tests/workflow-policy.test.mjs) enforces these on every workflow in this repository, including the next one added:

1. every action is pinned by a full commit SHA with its version as a comment;
2. `permissions: {}` at the top, and explicit permissions on every job;
3. every `actions/checkout` sets `persist-credentials: false`;
4. no `pull_request_target` or `workflow_run` triggers;
5. text an outsider controls (titles, bodies, branch names) never appears in a `run:` script;
6. the reusable workflows are `workflow_call` only and read no secrets;
7. every `runs-on` that uses `inputs.runner` is exactly the guarded expression of [Runner input](#runner-input), so public repositories and `pull_request_target` runs always get `ubuntu-latest`;
8. no expression holds the body of an event, not even in `env:`, because the Actions log prints a step's environment; a body is read inside the step;
9. an e-mail address in the default of a reusable workflow's input is a GitHub noreply address (`@users.noreply.github.com`), never a personal one.

## Releases

Releases are annotated tags `vX.Y.Z` on `main`. A maintainer tags each merge that changes what a caller runs or copies: a reusable workflow, `labels.tsv`, `scorecard.yml` or `actionlint.yaml`. There are no GitHub releases and no CHANGELOG: the tag message lists the pull requests it contains. Tags never move and are never deleted.

- **Major** (`v2.0.0`): a caller has to change to keep working as before: an input is removed or renamed, a default or a check name changes, the caller must grant a new permission or trigger, a workflow is removed, or a new rule can fail a caller that passed before.
- **Minor** (`v1.1.0`): something new a caller can use without changing anything: a new workflow, or a new input that is off by default.
- **Patch** (`v1.0.1`): a fix that keeps the inputs, defaults, check names and permissions.

Merges that only change docs, tests or this repository's own workflows get no tag.

Maintainers and governance: [MAINTAINERS.md](MAINTAINERS.md), [GOVERNANCE.md](GOVERNANCE.md).

## Developing this repository

[`ci.yml`](.github/workflows/ci.yml) runs on every pull request and push to `main`: [actionlint](https://github.com/rhysd/actionlint) (with shellcheck) on every workflow, the tests through the local `verify.yml`, and CodeQL (`javascript-typescript`) through the local `codeql.yml`. [`commit-policy-caller.yml`](.github/workflows/commit-policy-caller.yml) runs the local `commit-policy.yml` on every pull request, and again when its title is edited, without the other jobs, with `require-body` on; its check is still `Commit policy / Commit policy`. [`ai-footer-caller.yml`](.github/workflows/ai-footer-caller.yml) runs the local `ai-footer-strip.yml` on this repository's issues, pull request descriptions, comments and reviews, [`not-blocked-caller.yml`](.github/workflows/not-blocked-caller.yml) the local `not-blocked.yml`, [`pr-description-caller.yml`](.github/workflows/pr-description-caller.yml) the local `pr-description.yml`, and [`ai-trailer-alert-caller.yml`](.github/workflows/ai-trailer-alert-caller.yml) the local `ai-trailer-alert.yml` on every push to `main`. None of these callers passes the second maintainer's login, id or identity: they are the reusables' defaults. [`scorecard-analysis-caller.yml`](.github/workflows/scorecard-analysis-caller.yml) runs the local `scorecard-analysis.yml` only by hand, to check on `main` that the Scorecard API accepts results published from a called workflow. [`callers-check.yml`](.github/workflows/callers-check.yml) runs the weekly check of the callers ([Pinning by SHA](#pinning-by-sha)), never on a pull request. [`scorecard.yml`](.github/workflows/scorecard.yml) runs OpenSSF Scorecard on pushes to `main`, weekly and on branch-protection changes. [`.github/actionlint.yaml`](.github/actionlint.yaml) lets actionlint accept the top-level `cache-mode` key in that file and in `scorecard-analysis.yml` only, until actionlint knows it.

```bash
npm test
```

[`tests/commit-policy.test.mjs`](tests/commit-policy.test.mjs) runs the script embedded in `commit-policy.yml` exactly as written there, against throwaway git repositories; [`tests/ai-footer-strip.test.mjs`](tests/ai-footer-strip.test.mjs), [`tests/release-reason.test.mjs`](tests/release-reason.test.mjs), [`tests/pr-description.test.mjs`](tests/pr-description.test.mjs) and [`tests/ai-trailer-alert.test.mjs`](tests/ai-trailer-alert.test.mjs) run the scripts of `ai-footer-strip.yml`, `release-reason.yml`, `pr-description.yml` and `ai-trailer-alert.yml` the same way, with a fake `gh`. The other files in [`tests/`](tests/) check the rest: labels-sync, not-blocked, scorecard-analysis against the Scorecard API's rules and against `scorecard.yml`, the runner input, the `shellcheck` input of `verify.yml` (its script run with a fake `shellcheck`), the workflow rules above, the community files and the callers check (against fake clones, no network). To lint locally:

```bash
go install github.com/rhysd/actionlint/cmd/actionlint@v1.7.12
```

```bash
actionlint
```
