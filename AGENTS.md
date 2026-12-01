# Working in this repository

This repository holds the default community files and the reusable workflows of @pacocartones' repositories. One change here reaches every repository that uses them.

- The community files here are the source: repositories inherit them, or keep a copy where they need one. Where each text comes from and its licence are in [THIRD_PARTY.md](THIRD_PARTY.md); a change to one of them updates its row there.
- A session working on a change never merges, not even its own pull request: open a draft and leave the merge to the maintainer. Maintainers are in [MAINTAINERS.md](MAINTAINERS.md).
- Every workflow: `permissions: {}` at the top and the narrowest permissions per job, actions pinned by full commit SHA with the version as a comment, `persist-credentials: false` on checkout, no `pull_request_target` or `workflow_run` trigger, no event body in an expression ([Security rules](README.md#security-rules)). `npm test` checks this.
