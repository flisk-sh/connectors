// Written by GEL (flisk-sh/gel ADR 0037). It reads the page sources; what a route answers is for the tests beside it.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "bun:test";

const BAR = "https://flisk.si/assets/bar.js";
const FOOTER = "https://flisk.si/assets/footer.js";
// pages with the shared header, the ones that also take the shared footer, and pages that must stay without both
const WITH_BAR = ["../src/oauth.js"];
const WITH_FOOTER = ["../src/oauth.js"];
const BARE = [];

const read = (file) => readFileSync(join(import.meta.dirname, file), "utf8");
const count = (text, part) => text.split(part).length - 1;
const twice = (file) => read(file).split(/<!doctype html/i).some((page) => count(page, BAR) > 1 || count(page, FOOTER) > 1);

test("each page loads the shared Flisk header and footer, and none loads one twice", () => {
  expect(WITH_BAR.filter((file) => !read(file).includes(BAR))).toEqual([]);
  expect(WITH_FOOTER.filter((file) => !read(file).includes(FOOTER))).toEqual([]);
  expect(WITH_BAR.filter(twice)).toEqual([]);
});

test("a page that must stay without them does not load them", () => {
  expect(BARE.filter((file) => read(file).includes(BAR) || read(file).includes(FOOTER))).toEqual([]);
});
