# 0177. One press on Platform opens a pull request with the Analytics tag or GEL

Status: Accepted (2026-12-30, by the owner: "Yes, do it", and on a card "Yes, add the workflow right"). Adds to the table of [0132](0132-platform-acts-for-a-person.md). Changes the rights of [0160](0160-github-for-chosen-repositories.md) and rule 3 of [0161](0161-a-person-saves-each-change.md). Platform's side is its ADR 0028.

## In short

- On platform.flisk.si a person presses once, and a pull request with the Analytics tag or with GEL is on their repository. Merging stays with them.
- Platform names the repository (and the domain for the tag). Connectors writes the content itself.
- The GitHub App gets the right **Workflows: write**, used for one file with fixed words.

## Context

The owner saw people leave at steps they had to do by hand: copy a tag into a file, or add a workflow, commit and push. The App of 0160 could already open a pull request for the tag. GitHub refuses any change to `.github/workflows` without the Workflows right, so GEL needed it.

## Decision

| Route (service JWT of platform, `why: person`) | Action | Writes |
| --- | --- | --- |
| `POST /service/analytics-tag` `{repo, domain}` | `analytics_tag_add` | our `<script>` line before `</head>` in the first usual page that has one |
| `POST /service/gel` `{repo}` | `gel_add` | `.github/workflows/gel.yml`, the words in `worker/src/gel-workflow.js` |

- Both run as `list_files`, `read_file` and `save_change` of the person: the same connection, chosen repositories, `flisk/` branch and pull request.
- **The press is the yes** (0132 rule 1). Platform says what will be added before the press, and the person reads the lines in the pull request before they merge it.
- **`save_change` still refuses everything in `.github`**, with one exception: that path with exactly those words. It cannot be edited, deleted or extended, by any caller.
- The workflow has read rights only and names no secret.
- A second press on the same code shows the branch of the first one. The branch is named after the main commit, so after main moved a press opens a new pull request, and an old unmerged one may still be open.
- A person connects GitHub and chooses repositories as before (0160). A person who installed the App earlier accepts the new right at GitHub first; until then GEL says so, and the tag works.

## Options

| Option | Verdict |
| --- | --- |
| **A. Fixed content in Connectors, plus the Workflows right (chosen by the owner)** | One press, and a broken Platform can add only our two things |
| B. No Workflows right: GEL stays GitHub's filled-in "new file" page | Recommended by Claude: it saves only one press. The owner chose A |
| C. Platform sends the files to save | A broken Platform could change any code of chosen repositories |

## What can go wrong

| If this happens | The damage is |
| --- | --- |
| Someone takes over Platform's server | Pull requests with our tag (any domain) or our GEL file on chosen repositories of connected people. Nothing is merged. GEL's check runs on such a pull request with read rights |
| Someone takes over Connectors | With Workflows: they could write any workflow in chosen repositories, and a workflow can read the repository's secrets. This is the real cost of the right |
| `flisk-sh/gel` at `v1` is changed | Every repository with the file runs the new checks, with read rights |

## Consequences

- The App must have Workflows: write before flisk-sh/secrets declares it, or its rotation turns red.
- To take the right away: remove it from the App, from `targets.json` in secrets, and the exception in `saveArgs`.
