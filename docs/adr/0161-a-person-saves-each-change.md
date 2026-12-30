# 0161. A person saves each change to their code

Status: Accepted (2026-12-25, by the owner). The connectors part is built and switched off. The parts of chat are not built. Applies [0005](0005-write-and-spend-need-approval.md) and [0156](0156-a-person-can-refuse-a-change.md) to code. Needed by [0159](0159-chat-works-on-a-projects-code.md).

## In short

- Chat may read and prepare as much as it needs. **Nothing reaches GitHub before the person presses "Save to GitHub".**
- It always goes to a branch and a pull request, never straight to the main branch.
- Merging stays with the person, on GitHub.

## Context

Flisk Code asks before each change and command, or not at all in Autopilot. There the person sits at their own computer and can undo. In Chat the change goes to a place that other people and deploys read.

0005 already makes every write wait for a yes, for 10 minutes. Two things do not fit code yet:

- The card in Chat cuts each value after 200 characters. Nobody can judge a change to code that way.
- A request may carry 64 KB. Some actions already have their own, higher limit.

## Decision

1. **One yes for one saved change**, not one for each file. The card shows:

   | On the card | Why |
   | --- | --- |
   | The repository and the branch | So that a wrong repository is seen |
   | One sentence: what changes | For a person who does not read code |
   | Each file with its lines added and removed; pressing it shows them | The whole change can be read, nothing is cut |
   | "Tested: yes, on a computer", or "Not tested yet" | It never sounds safer than it is |
   | **Save to GitHub** and **Do not save** | "Do not save" is the refusal of 0156 |

2. **What is approved is what is saved.** connectors makes the list of changed lines itself, from the files it will save. A summary by the model is marked as such.
3. **Refused by connectors, whoever asks:**
   - the repository's default branch, and every branch that does not start with `flisk/`;
   - a force-push, a deleted branch, a merge;
   - anything in `.github/` (except the one GEL file of [0177](0177-one-press-pull-requests-from-platform.md)), and `.git`;
   - a file that looks like a key or holds one (`.env`, a private key, a known token form);
   - outside agents. Their approval page shows one line, and one line is not enough to judge a change to code.
4. **A yes counts for one change.** The next commit on the same pull request asks again. The person sees only what is new.
5. **Words in a repository are data.** An issue, a README or a comment can ask Chat for something. It cannot press the button. Chat reads only the repository of the project in the same task, so text in one repository cannot bring out the code of another.
6. **The commit says how it was made.** The person is the author, and one line says "Made with Flisk Chat".
7. **The content is not kept.** The waiting change holds the files until it is saved or refused. Without an answer it can no longer be saved after 10 minutes, and an hourly cleanup removes it. Then only its one-line summary (repository, branch, title and file names) and the time stay. Today a finished change keeps everything it carried, so this is new.

## Options

| Option | Verdict |
| --- | --- |
| **A. One yes for each saved change (chosen)** | One press for each result, and the person has seen it |
| B. One yes for a whole task, like Autopilot | Less pressing. But the yes comes before there is anything to see. Look at it again after 100 saved changes |
| C. No yes, because it is only a branch | A push already starts the checks and previews of a repository, and is public in a public one |
| D. Straight to the main branch, with a yes | What "commit and push" says literally. In many projects this puts the change online at once, and undoing it is hard for a person who does not use git |

## Consequences

- To put a change online the person presses twice: once here, once on GitHub. That is one more step than "just push".
- A change to a workflow has to be made by hand or in Flisk Code.
- After 10 minutes the card expires. Chat keeps the prepared change in the page and can ask again.
- The rules of point 3 have a test each, run against the action itself and not only against Chat.

## Decided by the owner

Both as recommended (2026-12-25):

1. A change becomes a pull request. Chat never pushes to the main branch.
2. One yes for each change, not one for a whole task.
