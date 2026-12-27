# Agent instructions: hardcover-add-books

A one-command tool that adds a list of books to a Hardcover library, using
`@hardcover/sdk` for rate-limit pacing.

## Layout

- `add.mjs` — the CLI (validation, token lookup, `addBooks`, JSON output). One file.
- `test.mjs` — `node --test` suite using `MockTransport`; no network, no token.
- `README.md` — input/output format, exit codes, rate-limit notes.

## Rules

- Keep it small: one dependency (`@hardcover/sdk`, pinned), plain `.mjs`, no build
  step. The API has no bulk library mutation; do not add one.
- Never commit, log or print tokens. They come from `HARDCOVER_TOKEN` or
  `HARDCOVER_TOKEN_FILE` at runtime; a local `.env` next to `add.mjs` is loaded
  on start and is ignored by git.
- Tests must never touch a real library. Use `MockTransport` from
  `@hardcover/sdk/testing`; real writes are only for the person who asked for them.
- Keep `README.md` and the JSON output shape in sync with `add.mjs`.

## Verify

```sh
npm test
node add.mjs --help
```
