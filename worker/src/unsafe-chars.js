// Characters a person or a model must not read as part of a sentence: C0 and DEL controls, C1 controls, zero-width characters,
// bidi overrides and isolates, line and paragraph separators and the byte order mark. Callers replace each with a space.
// Shared by the gateway's approval lines and the Thor storefront's product text.
export const UNSAFE_SUMMARY_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2028\u2029\u2060\u2066-\u2069\ufeff]/g;
