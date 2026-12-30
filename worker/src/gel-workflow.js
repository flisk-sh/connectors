// The one file in .github that Flisk writes (ADR 0177): a person's repository calls GEL's checks. It asks for read rights only, runs
// no code of the repository with a secret, and is written here, so that nobody can change a word of it on the way.
export const GEL_PATH = '.github/workflows/gel.yml';
export const GEL_WORKFLOW = `# GEL checks every pull request (https://gel.flisk.si/). Added from platform.flisk.si.
name: GEL
on:
  pull_request:
  push:
    branches: [main, master]
permissions:
  contents: read
jobs:
  gel:
    permissions: { contents: read, checks: read, pull-requests: read }
    uses: flisk-sh/gel/.github/workflows/gel.yml@v1
    with: { gel_ref: v1 }
`;
