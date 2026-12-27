#!/usr/bin/env node
/**
 * Add a list of books to the Hardcover library.
 *
 *   node add.mjs <books.json | ->
 *
 * Input: a JSON array (or { "books": [...] }) of objects:
 *   { "book_id": 427578, "date": "2026-03-01", "rating": 4.5 }
 * book_id is required. Optional per book: title (echoed back only), status
 * (want | reading | read | paused | dnf | ignored; default read), date
 * (YYYY-MM-DD), rating (0.5 to 5 in half steps), edition_id.
 *
 * Output: one JSON object on stdout: { ok, total, added, failed, skipped }.
 * Exit code: 0 all added, 1 some failed or skipped, 2 usage or input error.
 *
 * Requests go one at a time through @hardcover/sdk, which paces them from the
 * API's rate-limit headers. Writes are never retried after a network error; if
 * an item fails with "may_have_succeeded": true, check the library before
 * adding that book again.
 */
import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  ActionError,
  AuthenticationError,
  HardcoverClient,
  NetworkError,
  RateLimitError,
  ScopeError,
  TimeoutError,
  UserBookStatus,
} from "@hardcover/sdk";

const USAGE = "usage: node add.mjs <books.json | ->   (input format: README.md)";

const STATUS = {
  want: UserBookStatus.WantToRead,
  reading: UserBookStatus.CurrentlyReading,
  read: UserBookStatus.Read,
  paused: UserBookStatus.Paused,
  dnf: UserBookStatus.DidNotFinish,
  ignored: UserBookStatus.Ignored,
};

const FIELDS = new Set(["book_id", "title", "status", "date", "rating", "edition_id"]);

export class InputError extends Error {}
export class TokenError extends Error {}

/** Parse and validate the whole input before any API call is made. */
export function parseBooks(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new InputError(`input is not valid JSON: ${error.message}`);
  }
  const list = Array.isArray(data) ? data : data?.books;
  if (!Array.isArray(list)) {
    throw new InputError('input must be a JSON array of books, or an object with a "books" array');
  }
  if (list.length === 0) throw new InputError("the book list is empty");
  return list.map(normalizeBook);
}

function normalizeBook(raw, index) {
  const where = `books[${index}]`;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new InputError(`${where}: expected an object`);
  }
  const label = raw.book_id === undefined ? where : `${where} (book_id ${raw.book_id})`;

  for (const key of Object.keys(raw)) {
    if (!FIELDS.has(key)) throw new InputError(`${label}: unknown field "${key}"`);
  }

  const book = { book_id: raw.book_id, status: raw.status ?? "read" };
  if (!Number.isInteger(raw.book_id) || raw.book_id <= 0) {
    throw new InputError(`${where}: book_id must be a positive integer`);
  }
  if (raw.title !== undefined) {
    if (typeof raw.title !== "string") throw new InputError(`${label}: title must be a string`);
    book.title = raw.title;
  }
  if (typeof book.status !== "string" || !Object.hasOwn(STATUS, book.status)) {
    throw new InputError(`${label}: status must be one of ${Object.keys(STATUS).join(", ")}`);
  }
  if (raw.date !== undefined) {
    if (!isDate(raw.date)) throw new InputError(`${label}: date must be a real YYYY-MM-DD date`);
    book.date = raw.date;
  }
  if (raw.rating !== undefined) {
    const r = raw.rating;
    if (typeof r !== "number" || !(r >= 0.5 && r <= 5) || !Number.isInteger(r * 2)) {
      throw new InputError(`${label}: rating must be 0.5 to 5 in steps of 0.5`);
    }
    book.rating = r;
  }
  if (raw.edition_id !== undefined) {
    if (!Number.isInteger(raw.edition_id) || raw.edition_id <= 0) {
      throw new InputError(`${label}: edition_id must be a positive integer`);
    }
    book.edition_id = raw.edition_id;
  }
  return book;
}

function isDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/**
 * Token from HARDCOVER_TOKEN, else the HARDCOVER_TOKEN_FILE file. Never printed.
 */
export async function resolveToken(env = process.env) {
  const token = env.HARDCOVER_TOKEN?.trim();
  if (token) return cleanToken(token);

  const file = env.HARDCOVER_TOKEN_FILE?.trim();
  if (!file) throw new TokenError("no token: set HARDCOVER_TOKEN, or HARDCOVER_TOKEN_FILE to a file holding it");

  let text;
  try {
    text = (await readFile(file, "utf8")).trim();
  } catch (error) {
    const why = error.code === "ENOENT" ? "no such file" : error.message;
    throw new TokenError(`cannot read token file ${file}: ${why}`);
  }
  if (!text) throw new TokenError(`token file is empty: ${file}`);
  return cleanToken(text);
}

/** Load KEY=value lines from a .env next to this script, if one exists. Real env vars win. */
function loadDotEnv() {
  const file = join(dirname(fileURLToPath(import.meta.url)), ".env");
  if (existsSync(file)) process.loadEnvFile(file);
}

function cleanToken(token) {
  return token.trim().replace(/^Bearer\s+/i, "");
}

/** Add the books one at a time, in order. Never throws for a single book's failure. */
export async function addBooks(client, books) {
  const added = [];
  const failed = [];
  const skipped = [];
  let stopped = null;

  for (const book of books) {
    if (stopped !== null) {
      skipped.push(withTitle(book, { reason: stopped }));
      continue;
    }
    try {
      const entry = await client.library.add(book.book_id, addOptions(book));
      added.push(withTitle(book, { user_book_id: entry.id }));
    } catch (error) {
      const failure = describeError(error);
      failed.push(withTitle(book, failure));
      if (isFatal(error)) stopped = `${failure.error}: ${failure.message}`;
    }
  }

  return { ok: failed.length === 0 && skipped.length === 0, total: books.length, added, failed, skipped };
}

function withTitle(book, fields) {
  return { book_id: book.book_id, ...(book.title !== undefined && { title: book.title }), ...fields };
}

function addOptions(book) {
  return {
    status: STATUS[book.status],
    ...(book.date !== undefined && { date: book.date }),
    ...(book.rating !== undefined && { rating: book.rating }),
    ...(book.edition_id !== undefined && { editionId: book.edition_id }),
    imported: true, // quiet import: do not post to followers' feeds
  };
}

/** Errors that would fail every remaining book too, so the run stops. */
function isFatal(error) {
  return error instanceof AuthenticationError || error instanceof ScopeError || error instanceof RateLimitError;
}

function describeError(error) {
  const message = error?.message ?? String(error);
  if (error instanceof ScopeError) return { error: "scope", message, missing_scopes: error.missingScopes };
  if (error instanceof AuthenticationError) return { error: "auth", message };
  if (error instanceof RateLimitError) {
    return {
      error: "rate_limit",
      message,
      window: error.window,
      retry_after_seconds: error.retryAfterSeconds,
    };
  }
  if (error instanceof ActionError) return { error: "rejected", message: error.messages.join("; ") };
  if (error instanceof TimeoutError) return { error: "timeout", message, may_have_succeeded: error.mayHaveSucceeded };
  if (error instanceof NetworkError) return { error: "network", message, may_have_succeeded: error.mayHaveSucceeded };
  return { error: error?.name ?? "Error", message };
}

async function main(argv) {
  loadDotEnv();
  const args = argv.slice(2);
  if (args.length === 1 && (args[0] === "-h" || args[0] === "--help")) {
    console.log(USAGE);
    return;
  }
  if (args.length !== 1) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }

  let books;
  try {
    books = parseBooks(readFileSync(args[0] === "-" ? 0 : args[0], "utf8"));
  } catch (error) {
    console.error(error instanceof InputError ? error.message : `cannot read ${args[0]}: ${error.message}`);
    process.exitCode = 2;
    return;
  }

  let token;
  try {
    token = await resolveToken();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
    return;
  }

  const result = await addBooks(new HardcoverClient({ token }), books);
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv).catch((error) => {
    console.error(error?.message ?? String(error));
    process.exitCode = 1;
  });
}
