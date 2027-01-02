# 0159. Chat works on a project's code

Status: Accepted (2026-12-25, by the owner). On for everybody since 2026-12-27, steps 1 to 3. `copy_repository` (step 4) and `get_checks` (step 5) are not built. It needs [0160](0160-github-for-chosen-repositories.md) (which repositories Flisk may touch) and [0161](0161-a-person-saves-each-change.md) (what waits for a yes).

## In short

![Proposed: the Chat page in Platform names the project's repository; Chat plans and edits; small changes need no computer, bigger ones are tested on a computer that holds no GitHub key; both are saved by one action in connectors, after a yes, as a pull request](0159-proposed.svg)

- **Yes, Chat in Platform can change code and push it to GitHub.** About half of it exists.
- A small change needs no computer: Chat reads files, shows the difference, and saves it after a yes.
- A bigger change is tested on a computer from fleet. That computer never holds a key that can write to GitHub.
- Both are saved in one way: a branch and a pull request, made by connectors.
- It is not a second Flisk Code. Work of hours still goes to [Flisk Code](https://github.com/flisk-sh/code), as [chat ADR 0023](https://github.com/flisk-sh/chat/blob/main/docs/adr/0023-chat-recommends-flisk-code-for-big-work.md) says.

## Context

The owner asked on 2026-12-25 for the Chat page of a project in Platform to commit and push to the project's repository, "like Flisk Code from this interface".

Read in the code of connectors, chat, platform and code on that day. Nothing was tried on the live sites.

| Part | Today |
| --- | --- |
| The Chat page in Platform | Shows Chat in a window and tells it the project's name, site and repository as text. It sends no key |
| Chat and GitHub | It can clone, push and open a pull request, on a computer from fleet, in **public** repositories (`src/github.js` in chat) |
| What that needs | "Connect GitHub" in Chat's settings, **and** a connected computer. The computer in the browser tab has no git and no internet |
| How long it may work | 8 steps on the free model, 20 on the person's own. Chat's own note says that a pull request needs more than 16 |
| The `github` connector here | Four reads and `git_credential`, which callers are refused. **No action writes to a repository** |
| Flisk Code | Works in a folder on the person's own computer. The hosted version (code ADR 0124) is a draft, and its launch is blocked |

**Why it looks as if Chat had no access.** Signing in to Chat does not connect GitHub: that is a second button in its settings, and the Chat page in Platform does not mention it. Without a connected computer there is no git at all. On the free model 8 steps end before the pull request does. And a private repository is out of reach in every case.

**Can we only reuse what Chat has?** For public repositories, a connected computer and the person's own AI: yes, and step 1 below does that. For everybody else no. There is also a second problem: the key that goes to the computer today can write to **every** public repository of the person, and lies there next to code from the internet.

## Decision

### 1. The project says which repository

Platform sends the repository as its own field, `repo`, in the `chat:context` message it already sends to Chat. It is `owner/name`, and it is left out when the project has no repository. Chat shows it above the box: "Working on `owner/name`". This is a choice on the screen, not a right. Whether Flisk may read or change the repository is decided by the person's choice at GitHub (0160). That is so for a public repository too.

### 2. Two ways to work, one way to save

| | Small change | Bigger change |
| --- | --- | --- |
| Example | A text, a price, a colour, a small bug | A new page with its tests |
| Where | In Chat itself. No computer | On a computer from fleet |
| Reads through | `list_files` and `read_file` of connectors | A copy of the repository that connectors gives, with no key in it |
| Tested by | The repository's own checks, on the pull request | The project's tests on the computer, then the same checks |
| Saved by | `save_change` of connectors | The same |

Chat starts with the first way. It asks for a computer only when something has to run, and says why.

### 3. The new actions in connectors

| Action | Access | What it does |
| --- | --- | --- |
| `list_files` | read | The files of a branch, without their content |
| `read_file` | read | One text file, and the commit it was read at |
| `copy_repository` (step 4) | read, internal | Puts one commit of the repository on a fleet computer, without a key |
| `save_change` | write | Makes one commit from a list of files on a `flisk/` branch, and opens the pull request or adds to it |
| `get_checks` (step 5) | read | Whether the checks of the pull request passed, and the end of the log of a failed one |

`save_change` names the commit it started from. If somebody changed the branch since, it saves nothing and says so. It never overwrites and never force-pushes.

### 4. The branch is the memory

The computer is thrown away after a task, and a request to Chat is short. So the work lives in the branch. The next message starts from it: "make the button bigger" is one more commit on the same pull request. A failed check is offered as the next step, and never starts by itself.

### 5. What Chat does not get here

No merge, no deploy, no work that goes on while the person is away. If the steps run out, Chat says what is done and offers to continue, or Flisk Code.

## Order of work

Each step is its own pull request and useful alone.

| | Step | Where | Done when |
| --- | --- | --- | --- |
| 1 | Say what is missing: "Connect GitHub" and "Connect a computer" on the Chat page when a project has a repository | chat | A new person gets from the page to both without help |
| 2 | GitHub for chosen repositories (0160) | connectors, and the owner at GitHub | A test account can read a chosen repository and not another one, private or public |
| 3 | The two reads and `save_change`, with the card of 0161 | connectors, then chat and platform. From here on, no GitHub key goes to the computer when Platform names a repository | 20 small changes in a test repository: at least 18 become a correct pull request on the free model, none touches the main branch |
| 4 | The bigger change on a computer without a key | connectors, chat | A search of the computer finds no GitHub key |
| 5 | Checks on the card | chat | A failed check is shown in Chat with its reason |

Step 1 makes what exists today usable, for a public repository and with the person's own AI. It adds no new right. Step 3 is the first version of what was asked.

**One use stays as it is.** Outside a project, a person can ask Chat to fork somebody else's public repository, fix an issue there and open a pull request. That needs the old key on the computer, and the new sign-in cannot do it, because the person cannot choose a repository that is not theirs. It stays until the owner decides about it, before the old key is removed.

## Options

| Option | Verdict |
| --- | --- |
| **A. Chat edits, connectors saves (chosen)** | Works on the free model and without a computer. One place writes to GitHub, so the rules are in one place |
| B. Only raise the limits of what Chat has | The quickest. But a computer stays necessary, private repositories stay out, and the wide key stays on it |
| C. Run Flisk Code on a computer from fleet, inside Platform | The closest to "like Flisk Code". It needs what code ADR 0124 still lacks: computers tied to one person, a login and limits. It can come later and save through the same action |
| D. Send everybody to Flisk Code | It exists. But it needs an install, and a phone cannot run it |

## Consequences

- Without a computer, nothing is tested before the pull request. A repository without checks gets an untested change, and the card says so.
- A free Worker request may make 50 calls to other services. `save_change` sends all files in one call to connectors, and is limited to 30 text files and 512 KB.
- Chat, Platform and connectors each change. Chat belongs to another project, so its part is agreed there first.
- Each file read is a request in the shared 100,000 a day. It is measured in step 3 before the feature is shown to everybody.
