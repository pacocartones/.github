# AI Policy

*Own text, informed by the AI policies of the [Linux kernel](https://docs.kernel.org/process/coding-assistants.html), [Ansible](https://docs.ansible.com/projects/ansible/13/community/ai_policy.html), [OpenShadingLanguage](https://github.com/AcademySoftwareFoundation/OpenShadingLanguage/blob/main/docs/dev/AI_Policy.md) and LLVM (as collected in [melissawm/open-source-ai-contribution-policies](https://github.com/melissawm/open-source-ai-contribution-policies)). No text is copied from them.*

## How we work

Quality comes first, however a change is drafted. Changes go through pull requests and are checked against written standards: automated checks, tests and a review that follows the project's protocols. We use AI agents across this work, under the direction of the maintainer ([MAINTAINERS.md](MAINTAINERS.md)), who sets the rules and the quality bar, decides scope, policy and releases, and answers for everything that is merged. We do not mark individual pull requests as AI-assisted, and our own commits carry no AI trailer or footer.

## Contributions from outside

- AI assistance is allowed.
- Say so: add an `Assisted-by: <tool>/<model>` line to the commit message or to the pull request description.
- You are the author. Understand every line, run the checks, and be ready to explain the change in review.
- An AI tool never signs off (`Signed-off-by`) or appears as a co-author; only people do.
- Issues labelled `good first issue` are kept for people learning the project; please do not solve them with an agent.
- Maintainers may close a pull request that is undisclosed, unreviewed or not understood by its author.
