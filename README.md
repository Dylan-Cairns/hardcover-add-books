# hardcover-add-books

Add a list of books to a Hardcover library from one command. Books are added one
at a time, in order, through the official
[`@hardcover/sdk`](https://docs.hardcover.app/sdk/typescript/0.1/), which paces
every request from the API's rate-limit headers. Built for agents and scripts:
strict JSON input, one JSON result on stdout, meaningful exit codes.

## Requirements

- Node.js 22.12 or later (the SDK's minimum).
- A Hardcover API token with the `write:library` scope.

## Install

```sh
git clone https://github.com/Dylan-Cairns/hardcover-add-books.git
cd hardcover-add-books
npm ci
```

## Usage

```sh
node add.mjs books.json
```

Or read the list from stdin with `-`:

```sh
cat books.json | node add.mjs -
```

### Input

A JSON array of books (or `{ "books": [...] }`). Only `book_id` is required — the
Hardcover **book** id (not an edition id), e.g. `427578` for *Project Hail Mary*.

```json
[
  { "book_id": 427578, "title": "Project Hail Mary", "date": "2026-03-01", "rating": 5 },
  { "book_id": 35851, "status": "reading", "date": "2026-04-10" },
  { "book_id": 12345, "status": "want" }
]
```

| Field | Required | Notes |
| --- | --- | --- |
| `book_id` | yes | Positive integer, Hardcover book id. |
| `title` | no | Echoed back in the output only. |
| `status` | no | `read` (default), `want`, `reading`, `paused`, `dnf`, `ignored`. |
| `date` | no | `YYYY-MM-DD`, the day of the status change (finished date for `read`). Omit for today. |
| `rating` | no | 0.5 to 5 in steps of 0.5. |
| `edition_id` | no | Positive integer, an edition of that book. |

Unknown fields and invalid values reject the whole file before any API call.
Every book is added with `imported: true`, so imports do not post to followers'
feeds.

### Output

One JSON object on stdout:

```json
{
  "ok": false,
  "total": 3,
  "added": [{ "book_id": 427578, "title": "Project Hail Mary", "user_book_id": 9001 }],
  "failed": [{ "book_id": 12345, "error": "rejected", "message": "Book not found" }],
  "skipped": []
}
```

`failed[].error` is one of `rejected` (the API refused this book: a permanent
problem with the input), `auth`, `scope`, `rate_limit`, `timeout`, `network`, or
another error class name. `auth`, `scope` and `rate_limit` stop the run and put
the remaining books in `skipped` with the reason. A `timeout` or `network`
failure with `"may_have_succeeded": true` means the write may have landed: check
the library before adding that book again.

Exit codes: `0` everything added, `1` something failed or was skipped, `2` usage,
input or token problem (nothing was sent).

## Token

Create a token at <https://hardcover.app/account/api>; it needs the
`write:library` scope. Then either set `HARDCOVER_TOKEN` to the token itself, or
set `HARDCOVER_TOKEN_FILE` to the path of a file that holds it. A `.env` file
next to `add.mjs` is loaded if present (plain `KEY=value` lines, ignored by
git), so `HARDCOVER_TOKEN_FILE=/path/to/key` can live there instead of in your
shell. The token is never printed.

## Rate limits and retries

- One book per `insert_user_book` request, sequentially. Do not run several
  copies at once for the same account; the pacer only knows its own requests.
- The client waits for the burst allowance from the rate-limit headers before
  sending and waits out 429s. A daily cap appears as `rate_limit` with
  `"window": "daily"`; the rest of the run is skipped and can be resumed later
  with the unadded books.
- Reads are retried on network/5xx errors; writes are never retried after a
  network error or timeout, because the book may already be in the library.
- Output is printed only at the end. For a long list, run with a generous
  timeout or in the background. If a run is killed part-way there is no result
  JSON, so check the library before re-running.
- A book that is already in the library may come back as `rejected` with the
  API's message. Check the library for any failed book before retrying it.

## Tests

```sh
npm test
```

Tests use `@hardcover/sdk/testing`'s `MockTransport`; no network or token needed.

## Related

- [Add books in bulk](https://docs.hardcover.app/sdk/typescript/0.1/guides/add-books-in-bulk/) —
  the official SDK guide for bulk scanning and imports.
- [r0adkll/hardcover-cli](https://github.com/r0adkll/hardcover-cli) — agent-first
  Hardcover CLI with an MCP server.
- [KIRKR101/hardcover-cli](https://github.com/KIRKR101/hardcover-cli) — Go CLI
  for Hardcover.
- [ThorbenWoelk/hardcover.cli](https://github.com/ThorbenWoelk/hardcover.cli) —
  Rust CLI for Hardcover.

## License

[MIT](LICENSE)
