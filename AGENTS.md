# Working in this repository

This repository holds the default community files and the reusable workflows of @pacocartones' repositories. One change here reaches every repository that uses them.

- The community files here are the adopted texts of the account's shared standard (maintained privately). Change them there first, then copy them here unchanged; see [THIRD_PARTY.md](THIRD_PARTY.md).
- A session working on a change never merges, not even its own pull request: open a draft and leave the merge to the maintainer. Maintainers are in [MAINTAINERS.md](MAINTAINERS.md).
- Every workflow: `permissions: {}` at the top and the narrowest permissions per job, actions pinned by full commit SHA with the version as a comment, `persist-credentials: false` on checkout, no `pull_request_target` with a checkout of the pull request. `npm test` checks this.
