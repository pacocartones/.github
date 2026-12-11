# Third-party notices

The community files in this repository were taken from the sources below and are kept here.

## Adopted files

Each file names its source in its first lines; `CODE_OF_CONDUCT.md` names it in its Attribution section. Sources were read on 2026-11-27 at the commit given; the texts are changed only as the Change column says.

| File | Source and revision | Licence | Change |
|---|---|---|---|
| `CODE_OF_CONDUCT.md` | [Contributor Covenant 3.0](https://www.contributor-covenant.org/version/3/0/code_of_conduct/), `EthicalSource/contributor_covenant` `content/version/3/0/code_of_conduct.md` @ `8d00b91` | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) | Site front matter dropped; the reporting placeholder replaced by the contact, and the enforcement placeholder note removed. Its Attribution section is kept as is. |
| `SECURITY.md` | [ossf/oss-vulnerability-guide](https://github.com/ossf/oss-vulnerability-guide) `templates/security_policies/github_security_policy.md` @ `40ecfe2` | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | Title and headings added; e-mail replaced by GitHub private vulnerability reporting, with a request not to open a public issue; supported-versions section and a line for private repositories added; the response-time sentence reworded. |
| `CONTRIBUTING.md` | [nayafia/contributing-template](https://github.com/nayafia/contributing-template) `CONTRIBUTING-template.md` @ `ab3044b`; checklist from [Open Source Guides](https://opensource.guide/starting-a-project/) | CC0 1.0; CC BY 4.0 | Main sections kept, their headings reworded and the sub-headings dropped; prompts and the other projects' quoted examples replaced by our text, including the claim rule, the first-response target and the fork branch rule. |
| `.github/ISSUE_TEMPLATE/bug.yml`, `.github/ISSUE_TEMPLATE/feature.yml`, `.github/ISSUE_TEMPLATE/docs.yml`, `.github/ISSUE_TEMPLATE/data.yml` | GitHub Docs issue-form examples, `github/docs` @ `df6faa2`; [vitejs/vite](https://github.com/vitejs/vite/tree/main/.github/ISSUE_TEMPLATE) `bug_report.yml`, `feature_request.yml`, `docs.yml` @ `e205e30` | CC BY 4.0; MIT (notice below) | `type:` set to the account type, no labels; names, descriptions and some fields reworded; Vite-specific fields, links and the reproduction fields removed; `data.yml` reuses the docs form's structure; this account's own links added (security policy, code of conduct, support). |
| `.github/ISSUE_TEMPLATE/task.yml`, `.github/ISSUE_TEMPLATE/config.yml` | GitHub Docs issue-form and `config.yml` examples, `github/docs` @ `df6faa2` | CC BY 4.0 | Minimal Task form; our contact links. |
| `GOVERNANCE.md`, `MAINTAINERS.md` | [cncf/project-template](https://github.com/cncf/project-template) `GOVERNANCE-maintainer.md`, `MAINTAINERS.md` @ `e66ba44` | Apache-2.0 (`LICENSES/Apache-2.0.txt`) | Trimmed and partly rewritten for two maintainers who decide together: council, voting, meetings, CNCF resources and affiliations removed; the decision, joining, emeritus, conduct, security, evolution and amendment sections of GOVERNANCE and the introduction and emeritus text of MAINTAINERS reworded; scope column added. |
| `.github/workflows/scorecard.yml` | [ossf/scorecard-action](https://github.com/ossf/scorecard-action) `examples/scorecard.yml` @ `df56f2d` (2026-11-24), as adopted in standards v2 | Apache-2.0 (`LICENSES/Apache-2.0.txt`) | `github/codeql-action/upload-sarif` pinned to the version of `codeql.yml` instead of v4.39.3, so that init, analyze and upload-sarif use one release; the header says so. `cache-mode: none` is kept: actionlint v1.7.12 does not know the key yet, so `.github/actionlint.yaml` accepts that one key in this file only, as the [scorecard-action README](https://github.com/ossf/scorecard-action#workflow-linters) advises. |
| `.github/workflows/scorecard-analysis.yml` | The same source and revision as `scorecard.yml`, through `scorecard.yml` | Apache-2.0 (`LICENSES/Apache-2.0.txt`) | Made reusable: the job and steps of `scorecard.yml` as they are (the pin change above included; `tests/scorecard-analysis.test.mjs` ties them), with `on: workflow_call` instead of the example's triggers, no `concurrency` (the caller sets it: in a called workflow `github.workflow` is the caller's name), a `publish-results` input for `publish_results`, and a header that says so. `cache-mode: none` is kept, accepted by `.github/actionlint.yaml` here too. |
| `AI_POLICY.md`, `SUPPORT.md` | Own text; the policies and page they link to informed them. No text copied: those policies state no licence. | — | — |

Not copied, only linked: `github/.github` (no licence), the projects' AI policies (no licence), and CC BY-SA guides other than the Contributor Covenant.

### vitejs/vite

```
MIT License

Copyright (c) 2019-present, VoidZero Inc. and Vite contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
