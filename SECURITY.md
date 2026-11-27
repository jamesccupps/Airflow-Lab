# Security policy

Airflow Lab is a page that runs in your browser. It has no account, no server of its own and makes no network
requests: a layout lives in the browser's storage on your computer and in the files you save.

## Reporting a vulnerability

Please don't open a public issue. Use GitHub's private vulnerability reporting:
**Security → Report a vulnerability** on this repository. Only the maintainer sees it. Include what an attacker
could do, the steps to reproduce (a layout file that shows it is ideal), and the version (at the bottom of the
Guide, or the commit).

You should hear back within a week.

## What counts

- **A layout file that does more than describe a layout.** Opening a `.json` layout someone sent you should only
  ever draw a building. One that runs script, reads other pages' data or freezes the browser for good is in scope.
- **The page sending anything anywhere.** It should make no request beyond loading its own files.
- **The small local server (`serve.mjs`).** It listens on `127.0.0.1` only and serves only the files in its own
  folder. Reading a file outside that folder through it, or reaching it from another computer, is in scope.

## What doesn't

- **Wrong physics.** A number that looks off is a bug, and a welcome one: open an ordinary issue.
- **three.js itself** (the 3D drawing library in `lib/three`). Report that to
  [its own project](https://github.com/mrdoob/three.js).
- **A slow or hot computer** while a large layout runs. The simulation uses the processor and the graphics card
  as hard as the speed setting asks it to.
