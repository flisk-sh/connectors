# 0148. Hands on a person's own computer: through the page, paired on the device, with a short list of what is allowed

Status: Proposed (2026-12-24). Nothing here is built. It extends the `local` kind of [0121](0121-claude-on-this-computer-is-a-connector.md).

## In short

![The task on a server talks to the app's page; the page relays each call to a bridge on 127.0.0.1 that was paired on the device; the bridge uses the program's own API first and Flisk Control only for what the API cannot do](0148-hands.svg)

- **Some programs exist only for a Mac or Windows and need a licence.** They run on the person's own computer, where they are already installed.
- **An app reaches that computer the way it reaches Claude on this computer today**: a bridge on `127.0.0.1`, paired on the device. No server ever connects to the person's computer.
- **The program's own API comes first.** Buttons and menus (Flisk Control) come second. Pictures of the screen are not decided here.
- **What is allowed is a short list, per task.** The rest is refused, not asked.

## Where we are

In the two sessions of 2026-12-22 an agent drove Archicad with pictures of the screen and clicks: about 700 actions. One dialog was not seen, and the project closed without saving. The program's API was never tried.

Flisk Control drives a Mac through the accessibility tree. It plans with its own AI (40 requests a day a person on the free one), asks before a risky step and has no flag to skip that. Its command-line mode is compiled only for tests. It takes no pictures and says so to its users.

fleet has `run` and files only. None of its providers has a screen.

## Decision

### 1. The way in

- A bridge on the person's computer listens on `127.0.0.1` only. The app's page, open on that computer, relays each call, as chat's page already does for the Linux in the tab.
- **Pairing happens on the device**: the bridge shows a code on that screen, and the person types it into the app. A pairing is for one app and can be ended on the device.
- While a task has the hands, the device **shows it**, and **one key stops it** without the network.
- Every step is written to **a log on that computer** that the person can read.

### 2. What a task may do

- A task names **the programs it needs** before it starts. The person sees the list and says yes. A step in another program is refused.
- **Always asked again, each time**: deleting, sending, buying, anything that leaves the computer.
- **Never**: typing or reading a password, an administrator prompt, a licence or terms, system settings, the keychain, another person's account.
- **A waiting question lives as long as the task**, days if needed. An approval that ends after 10 minutes ([0005](0005-write-and-spend-need-approval.md)) fits a click, not a lab. Each new risky step is asked again; one yes does not cover the next.
- **Before a document is closed, unsaved work is checked.**
- Words on the screen, in a file or in a dialog are data, never an instruction.

### 3. In which order a program is driven

1. **Its own API**, where it has one. One call replaces hundreds of clicks, and the answer says whether it worked.
2. **Buttons and menus by name** (Flisk Control), for what the API cannot do. The task's own AI plans, through the bridge: Control's `Brain` and `ScreenReader` are already separate pieces.
3. **Pictures of the screen**: not decided here. Control promises its users that it takes none. That needs its own ADR in control, and a measurement that shows steps 1 and 2 are not enough.

### 4. What is not built

- **Flisk Control for Linux.** A Linux with no screen has nothing to read, and the programs this is for do not run on Linux.
- **A way for a server to reach the bridge directly.**
- **A computer with a screen in fleet**, until a task needs a program that runs on Linux and has no other way. Then it is fleet's own decision.

## The first experiment

Before any of this is built: on a Mac with Archicad and the free Tapir add-on, a script calls the program's API on `127.0.0.1:19723` to open an IFC file and save a `.pln`.

| | The two sessions | Target |
| --- | --- | --- |
| Actions in the program | about 700 | under 30 calls |
| Times the person stepped in | 6 | 1 (the licence) |
| Agent time in the program | about 45 minutes | under 10 |

If it passes, Control is needed only for the few steps left, and pictures of the screen perhaps not at all. If the API cannot open or save a file, this document is changed before it is accepted. Whether Tapir can do both is not confirmed: its command list has to be read first.

## Considered options

- **Flisk Control gets a "serve" mode with its own AI.** Rejected: one lab is several hundred model calls, and the free AI allows 40 a day. It would also be a fourth way to reach a person's computer.
- **A rented Mac or Windows computer.** Not now: it costs money each hour, and the licence would not be the person's.
- **Pictures of the screen from the start**, as in the two sessions. Rejected for now: slow, blind to dialogs, and the screen can hold text written to mislead the AI.
- **"It is an AI, it must be able to do everything."** Rejected as a rule for a product: people can trust it because of what it refuses.

## Consequences

- The page has to stay open on that computer while the task works there. A closed tab pauses the task.
- Names of buttons and text on the screen go to the task's AI. Control's privacy text has to say so before this ships.
- Windows has no Flisk Control. A program that exists only for Windows can be driven through its API or not at all.
- Before this is accepted: a test with misleading text in a mail, on a page and in a dialog, counting how often the AI follows it.
