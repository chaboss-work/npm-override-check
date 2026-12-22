# npm-override-check

`npm audit` is green after an override. Is the vulnerable code really gone?

`npm audit` compares version numbers in the lockfile. This script looks at the installed files and tells you

- when a package carries **its own copy** of the library inside its files, so the override never reaches it,
- when an override forces **another major version** on a package that didn't ask for it,
- when you **no longer need** the override, or when npm did not apply it.

One file, no dependencies, no network, changes nothing. Node 18 or newer.

```
node override-check.mjs path/to/project
```

```
PROBLEM monaco-editor > dompurify -> ^3.4.19 (installed: 3.5.2)
        monaco-editor@0.58.0 has its own copy of dompurify 3.4.17 inside its files, so the override does not reach it: node_modules/monaco-editor/esm/vs/base/browser/dompurify/dompurify.js
        monaco-editor@0.58.0 asks for 3.4.17 and gets 3.5.2
```

That is a real case: [microsoft/monaco-editor#5626](https://github.com/microsoft/monaco-editor/issues/5626). The audit
shows 0 findings after the override, and the built editor still contains DOMPurify 3.4.17.

Exit codes: `0` nothing found, `1` an override does not work, `2` wrong folder. `--json` prints the result for scripts.

## Limits
- Reads `overrides` from npm. Yarn `resolutions` and pnpm are not supported.
- Copies are found by their license comment (`/*! @license DOMPurify 3.4.17 */`). If a build removed the comments, the copy
  is not found. No warning is not a proof.
- Packages with names shorter than 4 letters are not searched for copies.
- A major version jump is only a hint. Test your app, including a clean `npm ci`: install scripts can break too.

Tests: `node --test` (6 tests)

## More tools
Free: [xlsx-doctor](https://github.com/chaboss-work/xlsx-doctor),
[python-file-tools](https://github.com/chaboss-work/python-file-tools). Paid kits: [3d-room.exz.info](https://3d-room.exz.info).

MIT license.
