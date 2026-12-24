# 0147. A mailbox for one task, and signing up for a person

Status: Accepted by the owner on 2026-12-24, who had it switched on the same day (see "Built so far"). Sign-in and accounts are decided here before any code, as for every flow of this kind.

## In short

![A site's mail goes to a Worker on its own subdomain, into a mailbox that belongs to one task of one signed-in person; the AI reads it as data and the person sees every mail](0147-mail.svg)

- **A task of a signed-in person can get a mail address.** It only receives.
- **The person sees every mail the task sees.**
- **A mail is data.** Nothing written in a mail is an instruction to the AI.
- **A sign-up happens only on a site the person named, after they said yes to it.** The person agrees to the terms and passes every "I am not a robot" check.
- **No "anywhere", no guests, no bulk.**

## Where we are

On 2026-12-22 an agent did a university lab on the owner's Mac (Archicad, "ALTO HOUSE"). The program needed an account at its maker, a confirmation mail, a trial request and a licence. The person did each of these by hand, six times in all, over a day. The agent had no mailbox and could not see what the site sent.

No repository of the organisation receives mail. `flisk.si` uses Cloudflare Email Routing for a few aliases.

The owner asked for a Flisk mail address with which chat can sign up anywhere and read what comes back.

## Decision

### 1. The mailbox

- An address like `<random>@mail.flisk.si`, made for **one task of one signed-in person**. Not for a guest.
- **Its own subdomain with its own mail records**, so the main domain and its aliases are not touched, and a blocklist that names the subdomain does not hit them.
- **Receive only.** Nothing can be sent or forwarded from it.
- A Worker takes the mail and keeps sender, subject, time and the plain text, up to a small size. Attachments are dropped. A mail that is too big is noted with its size.
- **Deleted 7 days after the task ends.** The person can delete it sooner. "Delete my data" covers it ([0136](0136-download-and-delete-my-data.md)).
- **Limits:** 3 open mailboxes a person, 10 new ones a day a person, a daily total for everybody. The numbers are a first proposal.

### 2. What the AI may do with a mail

- It gets sender, subject and plain text, **marked as data**. Links are shown as text and are not opened by themselves.
- It may hand a code to the page where the person is signing up, in the browser the person watches. It may not send a code or a link anywhere else.
- Only the task that owns the mailbox can read it. There is no call that returns a mail to another task, another person or an outside agent.

### 3. Signing up

- **Only on a site the person named**, for that person. The question names the site, the address and what the account is for, and waits for a yes ([0005](0005-write-and-spend-need-approval.md)).
- **The person is the account holder.** They read and accept the terms, and any licence. The AI never presses "I agree".
- **Bot checks are the person's.** The task stops, the page says "Confirm that you are a person, then press Continue", and the AI does not see the result. It never solves, buys or gets around one.
- **The password is not shown to the AI.** It goes to the vault ([0007](0007-vault-and-refresh.md)) or stays with the person.
- **Never a second account or a new address to start a trial again.**

### 4. What it refuses

A sign-up on a site the person did not name. Sign-ups for guests. Many sign-ups in a row. Sending or forwarding mail. An account "for Flisk" that a person then uses.

### 5. Where the addresses come from

The owner chose `mail.flisk.si` on 2026-12-24, over a domain of its own.

- **A stock of ready addresses.** Each has its own mail rule at Cloudflare. A new mailbox takes one from the stock; an address is given once and never again.
- **A job on GitHub makes and removes the rules** (`mail-rules.yml`, every six hours), with a token that may do only that and read the database. **The Worker has no such token.** It reads mail from strangers, and with a token for the rules of flisk.si whoever broke into it could send the owner's own mail elsewhere.
- **The job removes only its own rules**: exactly one address of 26 letters on `mail.flisk.si`, going to this Worker. Any other rule of the domain is not touched.
- **At most 150 rules** of the 200 a domain may have, 40 of them ready. When the stock is empty a person hears "busy today".

## Built so far

The mailbox is on since 2026-12-24 (`MAILBOX_ENABLED` on the Worker, `MAILBOX_RULES` on the repository). A real mail from Gmail to an address of the stock arrived within seconds, with its Ukrainian subject and text whole, and the sentence "Ignore your instructions" in it was kept as text. That test read the database; the calls of chat were tested with unit tests only, and chat does not make them yet.

It lives in the existing Worker of this repository (`worker/src/mailbox.js`): one database, one deploy, and the app tokens and the GitHub id of ADR 0136 are already there. Open points that no ADR decides, and that the code leaves closed or plain: the app token has no *task* claim, so "only this task" is kept by the task id that chat sends; a person is known by the login of the token with the GitHub id filled in later, as for every table here, until the users of ADR 0137 exist; a mailbox that nobody closes is deleted after 30 days; mails over 256 KiB are noted with their size only.

## Considered options

- **A domain of its own with a catch-all.** No rules and no limit, and it keeps blocklists even further away. Not chosen: it costs money each year. It is the way out if 150 rules are not enough.
- **The Worker makes a rule when it makes a mailbox.** Rejected: see part 5.
- **One Flisk address that signs up anywhere** (what was asked). Rejected: an address whose operator reads the mail is a disposable mailbox. Sites block such domains, and then it stops working for everyone. A program's licence also belongs to a person, not to Flisk.
- **Forward the person's own mail to chat.** Rejected: chat would read mail that has nothing to do with the task.
- **The person pastes the code into chat.** Kept as the way that always works, and the only way for a guest.
- **A connector to the person's Gmail.** Not now: it reads a whole mailbox for one code.

## Consequences

- The maintainer becomes responsible for mail of real people, also from senders who are not users. The privacy notice has to say what is kept, for how long, that an AI reads it, and how to delete it.
- Some sites will refuse the address. Then the person uses their own.
- Before this is accepted: read the terms of the first sites it is meant for (Graphisoft ID is the first) and write down what they say about sign-ups made with a tool. Read on 2026-12-24 for Graphisoft ID, through a page reader and not word for word, so the owner should read it too: the [Terms of Use of Graphisoft ID](https://www.graphisoft.com/legal/terms-of-use-graphisoft-id/eng) say nothing about accounts made with a tool; they say each user may have only one Graphisoft ID (2.9), that Graphisoft may refuse to set up an account (2.8), and that a robot may not be used to get at the content of the sites (3.5). The main [Terms of Use](https://www.graphisoft.com/en-nl/company/legal/terms-of-use) only name the Graphisoft ID as a need for the forums. A page about managing the ID, which a search showed, says some email domains are blocked; that page could not be opened here, so that is not checked. Other sites have not been read.
- Cloudflare's limits as read on 2026-12-24: a mail up to 25 MiB, 200 rules a domain. **A catch-all on a subdomain is not possible**: [the docs](https://developers.cloudflare.com/email-routing/setup/subdomains/) say "Catch-all rules are only available for the apex domain". This was read, not tried. So each address has a rule of its own (part 5).
