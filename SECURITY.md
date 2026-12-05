# Security Policy

*Adapted from the [OpenSSF Guide to coordinated vulnerability disclosure for open source projects](https://github.com/ossf/oss-vulnerability-guide) (`templates/security_policies/github_security_policy.md`, commit `40ecfe2`), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Modified: title and headings added; reports go through GitHub private vulnerability reporting instead of e-mail, with a request not to open a public issue; a supported-versions section, as [GitHub Docs](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/configure-vulnerability-reporting/add-security-policy) suggests, and a line for private repositories are added; the response-time sentence is reworded.*

## Supported Versions

Only the latest release (the highest `vX.Y.Z` tag), or the default branch until there is one, receives security fixes. A repository with other needs keeps its own copy of this file with a version table.

## Reporting a Vulnerability

To report a security issue, please use [GitHub private vulnerability reporting](https://docs.github.com/en/code-security/how-tos/report-and-fix-vulnerabilities/report-privately): open the repository's **Security** tab and choose **Report a vulnerability**. Include a description of the issue, the steps you took to create the issue, affected versions, and, if known, mitigations for the issue. Do not open a public issue. You should get a first answer within 3 working days (best effort). If the issue is confirmed as a vulnerability, we will open a Security Advisory. This project follows a 90 day disclosure timeline.

Private repositories have no reporting form: collaborators tell [a maintainer](https://github.com/pacocartones/.github/blob/main/MAINTAINERS.md) directly.
