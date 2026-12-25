# Privacy

This file says what connectors keeps about a person. The task mailbox is on since 2026-12-24 ([ADR 0147](docs/adr/0147-a-mailbox-for-one-task.md)). No page of Flisk offers it yet: chat has to learn to use it first.

## The task mailbox

A signed-in person can ask for a mail address for one task, such as `<random letters>@mail.flisk.si`. It only receives mail.

**What is kept**, for each mail that arrives at that address:

- the sender, the subject, the time and the plain text, shortened to 8,000 characters;
- for a mail over 256 KiB, or one that cannot be read, only its size and the time.

**What is not kept:** attachments, pictures, the HTML of a mail, and links opened or followed. A link in a mail is kept as text and nobody opens it for you.

**Who sees it:** you, in the task. The AI of that task reads the sender, the subject and the text, marked as data from a stranger. It is told not to follow anything written there. It cannot send, reply to or forward a mail: no such call exists. No other person, task, guest or outside agent can read it.

**How long:** 7 days after the task ends, then it is deleted. A mailbox that nobody closes is deleted 30 days after it was made. You can delete it at once from the task. "Download and delete my data" on account.flisk.si includes the mailbox and its mails ([ADR 0136](docs/adr/0136-download-and-delete-my-data.md)).

**Limits:** 3 open mailboxes for a person, 10 new ones a day for a person.

**Note:** the sender of a mail is not a user of Flisk and did not agree to anything. Their address and words are kept for the time above. Copies in our provider's backups expire by themselves.

## Your code on GitHub

This part is built and switched off ([ADR 0160](docs/adr/0160-github-for-chosen-repositories.md), [ADR 0161](docs/adr/0161-a-person-saves-each-change.md)). It starts when you connect GitHub. Flisk can change only the repositories you choose there, and read only those private ones. A public repository can be read without choosing it, as by everybody on the internet.

**What is kept:**

- the key GitHub gives us for the repositories you chose, encrypted. It ends 30 days after you connected at the latest, or at once when you disconnect or sign out of Chat. We then delete it and end it at GitHub too. If an outside agent that you connected reads GitHub for you, signing out of Chat ends it for Chat only, and the agent goes on until you disconnect it;
- the new text of the files in a change, while it waits for your answer. It is deleted when you save it, when you say no, or within about 75 minutes when you do not answer;
- one line about each change: the repository, the branch, the title, the names of the files and the time.

**What is not kept:** the files that a task reads. They pass through and connectors stores no copy.

**Who sees it:** you, and the AI of the task you are in. An outside agent that you connected cannot read files or save changes this way. Nothing is written to GitHub before you say yes to that change.

**After you save:** the change is a commit and a pull request on GitHub under your name. Deleting your data at Flisk does not remove it there.
