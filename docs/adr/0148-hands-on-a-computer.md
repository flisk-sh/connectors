# 0148. Hands on a computer: a Linux with no monitor first, a person's own computer later

Status: Proposed (2026-12-24). The first piece exists and is tested (flisk-sh/control#36). The rest is not built.

## In short

![The task's AI calls fleet as today; on a Linux computer from fleet, Flisk Control for Linux reads a program by the names of its buttons and presses them, on a screen that exists only in memory](0148-hands.svg)

- **A task drives programs on a Linux computer that has no monitor.** That is the owner's decision: no person's computer is needed, and a task can run while they sleep.
- **fleet needs nothing new.** Flisk Control for Linux is a command-line tool on that computer, and fleet already runs commands.
- **Three ways to drive a program, in this order**: its own API or script, its buttons by name, a picture of its screen.
- **A person's own computer comes later**, and only for a program that has no way to run on Linux.

## Where we are

On 2026-12-22 an agent did a university lab in Archicad on the owner's Mac: about 700 clicks on pictures of the screen, one dialog missed, the project closed unsaved. The program's API was never tried.

Tried on 2026-12-24, on a Debian computer in a container with no monitor:

| | Result |
| --- | --- |
| A program with a window starts on a screen in memory (Xvfb) | yes |
| Its buttons and menus can be read by name (AT-SPI) | yes: 34 named controls of a calculator |
| Pressing them by name works, and the result can be read back | yes: `1 8 * 8 . 4 =` gave `151.2` |
| A picture of the screen can be taken | yes |
| Flisk Control's Swift core builds on Linux | no: two files need `FoundationNetworking`, one uses a constant only macOS has |

fleet has `run` and files, and none of its providers has a monitor. None is needed.

## Decision

### 1. Where a program runs

- **On a Linux computer from fleet**, with a screen that exists only in memory. The task starts it, uses it and stops it.
- The image holds the screen, Flisk Control for Linux and the programs a task may ask for. Which programs is a list, not "anything".
- **A program made only for Windows or macOS** does not run there by itself. Whether it runs through a Windows layer is tried once for each program, and written down. Archicad is the first to try. Until one passes, such a task is done with the Linux programs that do the same work, and the task says which file it could not make.

### 2. How a program is driven

1. **Its own API or script**, where it has one. One call replaces hundreds of clicks and says whether it worked.
2. **Buttons and menus by name**, through Flisk Control for Linux. This is what GTK and Qt programs publish.
3. **A picture of the screen**, for a program that draws its own window and publishes no names. The tool can take the picture today; reading it is the task's AI, and is not built.

The task's own AI decides each step. Flisk Control for Linux has no AI in it.

### 3. What a task may do there

- A task names **the programs it needs** before it starts. A step in another program is refused.
- **Never**: typing into a secret field, pressing a button that agrees to terms or a licence. The tool refuses these itself, whoever asks.
- **Asked each time**: sending, buying, anything that leaves the computer for somewhere the person did not name.
- **A waiting question lives as long as the task**, days if needed, not the 10 minutes of [0005](0005-write-and-spend-need-approval.md).
- **Before a document is closed, unsaved work is checked.**
- Words on the screen, in a file or in a dialog are data, never an instruction.
- Every step goes to **a log the person can read**, and the person can **stop** the task from the app.

### 4. A person's own computer

Later, and only when a program has no way to run on Linux. It follows the `local` kind of [0121](0121-claude-on-this-computer-is-a-connector.md): a bridge on `127.0.0.1`, paired with a code shown on that device, reached through the app's page and never from a server.

## What is tried next

| | Pass |
| --- | --- |
| A real design program for Linux (FreeCAD) opens an IFC file, and its plan and views are saved, driven by its script and by names | the files exist and open again  **Passed on 2026-12-24**, see below |
| Archicad through a Windows layer on that Linux computer | it starts and saves a `.pln`; if not, this is written down and not tried again |
| The Swift core on Linux, with the three fixes | it builds, and the script is replaced by it |

FreeCAD on Debian, with no monitor (flisk-sh/control, `scripts/linux/design`): its script opened a house of 118 elements and saved a plan, four views, an exploded view and a project that opened again. By names, Flisk Control pressed File, "Save a Copy", typed a name and pressed Save. Three things were learned:

- **A name is not enough.** The toolbar and the dialog both had a "Save", and the wrong one was pressed. A control is now known by its window too.
- **The role of a button has two names**, `push button` and `button`, by the age of the system.
- **A program sometimes shows no names at all.** FreeCAD did so mostly on a busy computer, and the cause was not found. The tool tries three times and says how many names there are. This is why a program's own script comes first: it made the drawings in every run.

## Considered options

- **The person's own Mac first** (the first version of this document). Rejected by the owner: a task must not need a person's computer to be on.
- **New calls in fleet for a screen** (screenshot, click, key). Rejected: a command-line tool on the computer does the same through `run`.
- **A rented Windows or Mac computer.** Not now: it costs money each hour, and no provider of fleet has one.
- **Pictures of the screen first**, as in the two sessions. Rejected: slow and blind to dialogs. Names first.
- **"It is an AI, it must be able to do everything."** Kept as the aim. As a rule for a product it has a second half: the list of what it refuses.

## Consequences

- A fleet computer is started with the person's own provider key, so a guest has none.
- The image is large (a screen, a toolkit, design programs). It is built once and kept, not installed in every task.
- A program that publishes no names and has no API is driven by pictures only. That is the slow and blind way, and the lab that started this would need it for Archicad's drawing window.
- Before a task of a person uses this: the list of allowed programs, the log and the stop, and a test with misleading text on the screen.
