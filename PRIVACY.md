# Privacy

This file says what connectors keeps about a person. The part about the task mailbox is true only when `MAILBOX_ENABLED` is `1` on the live Worker. Today it is off, so none of it happens ([ADR 0147](docs/adr/0147-a-mailbox-for-one-task.md), Proposed).

## The task mailbox (only when it is switched on)

A signed-in person can ask for a mail address for one task, such as `<random letters>@mail.flisk.si`. It only receives mail.

**What is kept**, for each mail that arrives at that address:

- the sender, the subject, the time and the plain text, shortened to 8,000 characters;
- for a mail over 256 KiB, or one that cannot be read, only its size and the time.

**What is not kept:** attachments, pictures, the HTML of a mail, and links opened or followed. A link in a mail is kept as text and nobody opens it for you.

**Who sees it:** you, in the task. The AI of that task reads the sender, the subject and the text, marked as data from a stranger. It is told not to follow anything written there. It cannot send, reply to or forward a mail: no such call exists. No other person, task, guest or outside agent can read it.

**How long:** 7 days after the task ends, then it is deleted. A mailbox that nobody closes is deleted 30 days after it was made. You can delete it at once from the task. "Download and delete my data" on account.flisk.si includes the mailbox and its mails ([ADR 0136](docs/adr/0136-download-and-delete-my-data.md)).

**Limits:** 3 open mailboxes for a person, 10 new ones a day for a person.

**Note:** the sender of a mail is not a user of Flisk and did not agree to anything. Their address and words are kept for the time above. Copies in our provider's backups expire by themselves.
