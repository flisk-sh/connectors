// Characters a person or a model must not read as part of a sentence: C0 and DEL controls, C1 controls, zero-width characters,
// bidi overrides and isolates, line and paragraph separators and the byte order mark. Callers replace each with a space.
// Shared by the gateway's approval lines and the Thor storefront's product text.
export const UNSAFE_SUMMARY_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2028\u2029\u2060\u2066-\u2069\ufeff]/g;

// The same and every other character that shows nothing: soft hyphen, variation selectors and the Unicode tag characters, in which a
// whole sentence can be hidden. For the gateway's approval lines and for text that a stranger's page wrote. Not for checking files:
// ordinary emoji hold variation selectors.
export const HIDDEN_CHARS = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2028\u2029\u2060-\u206f\ufe00-\ufe0f\ufeff\ufff9-\ufffb\u{e0000}-\u{e007f}\u{e0100}-\u{e01ef}]/gu;
