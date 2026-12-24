// Every number and name of the task mailbox (ADR 0147) in one place. The numbers are the ADR's first proposal.

export const MAIL_WORKER = 'flisk-connectors';
export const MAIL_DOMAIN = 'mail.flisk.si';
export const MAX_OPEN_PER_PERSON = 3;
export const NEW_PER_DAY_PER_PERSON = 10;
export const NEW_PER_DAY_TOTAL = 100; // for everybody; the ADR does not give a number
export const KEEP_DAYS_AFTER_CLOSE = 7; // a mailbox is deleted this long after its task ends
export const OPEN_MAX_DAYS = 30; // a mailbox nobody closed is deleted this long after it was made (not in the ADR)
export const MAX_RAW_BYTES = 256 * 1024; // a bigger mail is noted with its size only (free plan CPU is small)
export const MAX_TEXT_CHARS = 8000;
export const MAX_SUBJECT_CHARS = 200;
export const MAX_SENDER_CHARS = 200;
export const MAX_LINK_CHARS = 300;
export const MAX_MAILS_PER_MAILBOX = 50;
export const ADDRESS_BYTES = 16; // 128 random bits
export const MIME_LIMITS = Object.freeze({ maxNestingDepth: 10, maxHeadersSize: 64 * 1024, maxPartCount: 50 });

export const DAY = 86400;
// Mail rules (scripts/mail-rules.mjs). Cloudflare allows 200 rules a domain; the rest is left for the addresses of flisk.si itself.
export const STOCK = 40; // free addresses kept ready
export const MAX_RULES = 150;

// The switch. Set on the live Worker, never in wrangler.toml. Anything but "1" is off.
export const mailboxOn = (env) => env?.MAILBOX_ENABLED === '1';
