import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { HardcoverClient } from "@hardcover/sdk";
import { MockTransport } from "@hardcover/sdk/testing";
import { InputError, TokenError, addBooks, parseBooks, resolveToken } from "./add.mjs";

const NO_LIMIT_HEADERS = { ratelimit: '"free";r=59;t=60' };

function ok(userBookId, bookId) {
  return {
    status: 200,
    headers: NO_LIMIT_HEADERS,
    body: { data: { insert_user_book: { id: 1, error: null, userBook: { id: userBookId, bookId, statusId: 3 } } } },
  };
}

function rejected(message) {
  return {
    status: 200,
    headers: NO_LIMIT_HEADERS,
    body: { data: { insert_user_book: { id: null, error: message, userBook: null } } },
  };
}

test("parseBooks defaults status to read and keeps options", () => {
  const books = parseBooks(
    JSON.stringify([
      { book_id: 1 },
      { book_id: 2, status: "want", title: "Two", date: "2026-01-31", rating: 4.5, edition_id: 9 },
    ]),
  );
  assert.deepEqual(books, [
    { book_id: 1, status: "read" },
    { book_id: 2, status: "want", title: "Two", date: "2026-01-31", rating: 4.5, edition_id: 9 },
  ]);
  assert.equal(parseBooks('{"books":[{"book_id":3}]}').length, 1);
});

test("parseBooks rejects bad input before any request", () => {
  const cases = [
    ["not json", /not valid JSON/],
    ['{"books":{}}', /must be a JSON array/],
    ["[]", /empty/],
    ["[1]", /expected an object/],
    ['[{"book_id":"1"}]', /book_id must be a positive integer/],
    ['[{"book_id":1,"ratng":4}]', /unknown field "ratng"/],
    ['[{"book_id":1,"status":"finished"}]', /status must be one of/],
    ['[{"book_id":1,"date":"2026-02-30"}]', /real YYYY-MM-DD/],
    ['[{"book_id":1,"date":"2026-2-3"}]', /real YYYY-MM-DD/],
    ['[{"book_id":1,"rating":4.3}]', /rating must be 0.5 to 5/],
    ['[{"book_id":1,"rating":6}]', /rating must be 0.5 to 5/],
    ['[{"book_id":1,"edition_id":0}]', /edition_id must be a positive integer/],
  ];
  for (const [text, pattern] of cases) {
    assert.throws(() => parseBooks(text), (error) => error instanceof InputError && pattern.test(error.message), text);
  }
});

test("addBooks sends options as insert_user_book input and continues after a rejection", async () => {
  const transport = new MockTransport([ok(501, 101), rejected("Book not found"), ok(503, 103)]);
  const client = new HardcoverClient({ token: "test-token", transport });
  const books = parseBooks(
    JSON.stringify([
      { book_id: 101, title: "One" },
      { book_id: 102, status: "want" },
      { book_id: 103, date: "2026-03-01", rating: 4.5, edition_id: 77 },
    ]),
  );

  const result = await addBooks(client, books);

  assert.deepEqual(result, {
    ok: false,
    total: 3,
    added: [
      { book_id: 101, title: "One", user_book_id: 501 },
      { book_id: 103, user_book_id: 503 },
    ],
    failed: [{ book_id: 102, error: "rejected", message: "Book not found" }],
    skipped: [],
  });

  const bodies = transport.requests.map((request) => JSON.parse(request.body).variables.object);
  assert.deepEqual(bodies, [
    { book_id: 101, status_id: 3, imported: true },
    { book_id: 102, status_id: 1, imported: true },
    { book_id: 103, status_id: 3, user_date: "2026-03-01", rating: 4.5, edition_id: 77, imported: true },
  ]);
});

test("addBooks stops on an auth failure and skips the rest", async () => {
  const transport = new MockTransport([
    { status: 401, headers: NO_LIMIT_HEADERS, body: { errors: [{ message: "Unauthorized" }] } },
  ]);
  const client = new HardcoverClient({ token: "bad-token", transport });
  const books = parseBooks(JSON.stringify([{ book_id: 1 }, { book_id: 2 }, { book_id: 3 }]));

  const result = await addBooks(client, books);

  assert.equal(result.ok, false);
  assert.equal(transport.requests.length, 1);
  assert.deepEqual(result.added, []);
  assert.equal(result.failed.length, 1);
  assert.equal(result.failed[0].book_id, 1);
  assert.equal(result.failed[0].error, "auth");
  assert.deepEqual(result.skipped, [
    { book_id: 2, reason: `auth: ${result.failed[0].message}` },
    { book_id: 3, reason: `auth: ${result.failed[0].message}` },
  ]);
});

test("resolveToken reads env, token file, and reports missing files", async () => {
  assert.equal(await resolveToken({ HARDCOVER_TOKEN: "  abc  " }), "abc");
  assert.equal(await resolveToken({ HARDCOVER_TOKEN: "Bearer abc" }), "abc");

  const dir = mkdtempSync(join(tmpdir(), "hardcover-add-"));
  try {
    const file = join(dir, "key");
    writeFileSync(file, "  file-token\r\n");
    assert.equal(await resolveToken({ HARDCOVER_TOKEN_FILE: file }), "file-token");
    await assert.rejects(() => resolveToken({ HARDCOVER_TOKEN_FILE: join(dir, "missing") }), TokenError);
    await assert.rejects(() => resolveToken({}), TokenError);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
