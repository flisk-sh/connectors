# 0146. Reading a page: connectors owns the format and the choice, the engine runs where the person is

Status: Proposed (2026-12-23). Nothing here is built. Each part becomes Accepted only when its measurement in part 8 passes.

It corrects the OCR row of [0111](0111-migrate-voice-and-studio.md). It does not change [0003](0003-small-gateway-surface.md): no new gateway operation is added.

## In short

**OCR** means reading the text, tables and formulas out of a photo or a scan, so that a program can work with them.

### Today

![Only a vision model reads a photo, three lists say which one, and studio, the Linux in the tab and fleet have no part in it](0146-before.svg)

### Proposed

![One reader in the page picks who reads, by rules kept as data; the result is one page format for every app](0146-after.svg)

- **connectors owns three things: the page format, the reader that chooses, and the rules.** It does not own the engine.
- **The reader runs in the page**, as a file of the `flisk-connectors` package. A Worker cannot choose between engines that run in a browser.
- **Reading on the device comes first for printed text.** The photo does not leave the device for that step.
- **Homework keeps going to a vision model** until a measurement shows that reading first is at least as good.
- **A step with no number is not built.** That holds for every reader in this document.

## Where we are

Read in the code on 2026-12-23.

| Place | What it does with a photo |
| --- | --- |
| connectors `ocr.read_text` | Text layer of a PDF only (`worker/src/adapters/ocr.js`). A scan comes back empty. No tables. 700 KB a file, 1 MB a call. The Worker has no AI binding |
| chat `src/see.js` | A vision model writes plain text: Llama 3.2 Vision, then LLaVA 1.5. Only on "read the text" or "describe this photo" |
| chat homework (merged, switched off) | Another order: three free OpenRouter vision models, then Gemma on Workers AI |
| inference `vision.ts` | A third order: Llama 3.2 Vision, then Gemma. One picture a call. chat does not call it |
| studio | Crop and rotate by hand. No OCR, no automatic straightening. It gives no picture back to chat |
| linux2wasm, fleet | No OCR tool in either |

0111 says "the AI binding stays on the connectors Worker" and gives `ocr` the kind `platform`. The code has kind `none` and no AI call. This document replaces that row.

## Decision

### 1. What "OCR lives in connectors" means

| connectors owns | Where |
| --- | --- |
| The page format (part 2) | `client/page.js` |
| The reader that picks who reads (parts 3 and 4) | `client/read-page.js` |
| The rules it follows (part 6) | `rules/read-page.json` |
| Reading the text layer of a PDF | the Worker, as today |

The engines are not in connectors. The gateway gets no `read_page` operation: an operation that answers "go and run this yourself" is not one of the three in 0003, and it would send the photo to a Worker before anybody chose to.

### 2. One page format

Every reader gives the same thing back, so no app writes its own parser.

- A page is a list of **blocks**: `text`, `table`, `formula`, `figure`.
- Every block says **who read it** (`pdf`, `device`, `model`, `computer`).
- **Where it is on the photo** and **how sure the reader is** are given when the reader really knows them, and left out otherwise. A vision model gives neither. An invented number is worse than none.
- A **table** is rows of cells only when the reader found the cells. Otherwise it is "a table, not read", with that piece of the photo.
- A **figure** is never turned into words. It stays a piece of the photo for a vision model.
- An **empty cell** is reported only where the reader checked the ink in it. A missed cell and an empty cell must not look the same: the empty one is what a person has to measure.

### 3. Who reads, for whom

| Reader | Guest | Signed in | Own computer connected |
| --- | --- | --- | --- |
| PDF text (Worker) | chat's own reader, as today | yes | yes |
| On the device | yes | yes | yes |
| A vision model | yes, within the daily limit | yes | yes |
| The person's computer (fleet) | no | no | **only when they press a button** |

- **On the device** is Tesseract, built for the browser, with Ukrainian and English. It reads printed text. It does not understand formulas, and tables only when they have drawn lines (part 8, G5).
- **It runs in a frame on `studio.flisk.si`**, not in the app's own page. chat's content policy allows no WebAssembly and no workers on the page that holds the session, and that stays so. chat already frames studio.
- **A vision model** is asked through one order of models, written once in the rules. The three lists of today become one.
- **fleet is never a step that happens by itself.** It starts a computer the person pays for, at a company they chose, and the photo goes there. It is a button that names the provider.
- **The Linux in the tab is not a reader.** It would run the same engine inside an emulator: slower, with less memory, and it fails where the page fails. It stays what it is, a place to run tools.

### 4. When the next reader is asked

- **Failed** (the engine did not start, ran out of memory or time): the next reader gets the page.
- **In doubt**: the page goes on when two or more blocks are in doubt. Blocks are not sent one by one: a piece cut out of a page has lost its units and its task number, and every piece costs a call.
- "In doubt" is not the engine's own confidence alone, which is not reliable on phone photos. It is also: a word that mixes Latin and Cyrillic letters, a digit next to a look-alike letter (0 and О, 3 and З), a word that is not Ukrainian or English, an empty block.
- **When nobody could read a part, the page says which part.** Nothing is filled in.

### 5. What leaves the device

Two lines, shown per page:

- **Read on your phone.** The photo was not sent.
- **Sent to an AI.** The photo, or the text read from it, went to the model that reads or solves.

"The photo never leaves the device" is true for the reading step only. Whatever an AI needs to solve a task is sent to it. The apps must not promise more.

### 6. The rules are data

- `rules/read-page.json` holds, per kind of person: the readers in order, what counts as failed, the time limit, the daily limit, and who pays.
- It ships in the `flisk-connectors` package and is **imported, never copied**. An app pins a version.
- Each reader can be switched off there by itself.
- It holds the order for reading a page and nothing else. The other fallback orders (text models, speech, pictures, computers) stay with their owners and are listed in each repository's own register. chat's is its ADR 0013.

### 7. Who uses it first

- **Printed text first**: notes, a letter, an invoice, a receipt. This is "read the text" in chat today, and what the engine is good at.
- **Homework last.** It has formulas, drawings and tables. It stays on the vision path of chat's ADR 0007 until G7 passes.

### 8. What is measured before anything is accepted

The numbers are a first proposal. A part is built only after its line passes.

| | What | Pass | Stop |
| --- | --- | --- | --- |
| G0 | A set of real photos with the right text typed by hand: 40 printed Ukrainian pages from phones (20 of them crooked, in shadow or small print), 20 tables with lines, 10 handwritten. Kept private, never in a public repository | the set exists | |
| G1 | Today's vision path on that set and on chat's ten pages | a number exists | |
| G2 | The engine on printed pages: wrong characters | 5 in 100 or fewer | more than 10 in 100 |
| G3 | Automatic crop and straighten in studio: wrong characters on the crooked pages | a third fewer than without | no gain |
| G4 | The engine runs in the studio frame with chat's content policy unchanged, and no request carries the photo before the person was told | both true | |
| G5 | Tables with lines: cells found | 9 in 10 | fewer: tables go to the vision model as a piece of the photo |
| G6 | Three phones (two Android with 3 to 4 GB, one iPhone): first use ready, with about 11 MB to load; one page after that; ten pages one after another | 20 s, 8 s, no closed tab | the tab is closed, or 60 s a page |
| G7 | Homework: read first, then a text model, against the vision path, on the score of chat's ADR 0012 | not worse | worse: homework stays as it is |

## Considered options

- **A gateway operation `ocr.read_page` that picks the reader** (the first drawing). Rejected: the first reader runs in the browser, so the Worker cannot pick it and never sees its result. It would also add a Worker request for every page.
- **Give the connectors Worker an AI binding and read photos there**, as 0111 says. Rejected: the cap is 1 MB a call, the free plan allows 100,000 requests a day for everything, and it is the third copy of the same model list.
- **The Linux in the tab as the second reader.** Rejected in part 3.
- **fleet as an automatic step.** Rejected in part 3.
- **Reading first for everything, homework included.** Not now: chat's ADR 0007 rejected it for a reason that still holds (drawings, tables and formulas are lost), and nothing has been measured since.
- **A heavier engine in the page** (PaddleOCR, a small document model on WebGPU). Not now: Ukrainian is confirmed for none of them, and they are tens to hundreds of MB.

## Consequences

- Until G0 exists nothing here can be accepted. The ten pages in chat are typeset and have no handwriting.
- The first use loads about 11 MB (the engine, Ukrainian, English). The person is told the size before it loads. A phone may throw the files away after a week without a visit.
- The engine reads the photo as taken, not the copy chat makes smaller for a model. Both copies come from one decode.
- studio gets new work (the frame, and automatic straightening if G3 passes). It needs its own ADR in studio when G4 passes.
- inference's vision route and chat's two lists become one order. Which service runs it is not decided here; [0116](0116-inference-connector-consumers-and-fallback.md) is still Proposed.
- Licences: Tesseract, tesseract.js and its language files are Apache-2.0. They are served from our own address with a notice file, never from another company's file server.
