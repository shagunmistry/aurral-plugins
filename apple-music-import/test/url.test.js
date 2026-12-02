import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeLibraryUrl, describeUrl } from "../index.js";

test("trims whitespace", () => {
  assert.equal(normalizeLibraryUrl("  https://example.com/a.xml?k=1\n").href, "https://example.com/a.xml?k=1");
});

test("rejects http", () => {
  assert.throws(() => normalizeLibraryUrl("http://example.com/a.xml"), /https/);
});

test("rejects garbage", () => {
  assert.throws(() => normalizeLibraryUrl("not a url"));
});

test("dropbox dl", () => {
  const replaced = normalizeLibraryUrl("https://www.dropbox.com/s/abc/Library.xml?dl=0");
  assert.equal(replaced.searchParams.get("dl"), "1");
  const added = normalizeLibraryUrl("https://www.dropbox.com/s/abc/Library.xml");
  assert.equal(added.searchParams.get("dl"), "1");
  const bare = normalizeLibraryUrl("https://dropbox.com/s/abc/Library.xml");
  assert.equal(bare.searchParams.get("dl"), "1");
  const kept = normalizeLibraryUrl("https://www.dropbox.com/scl/fi/abc/Library.xml?rlkey=x&dl=0");
  assert.equal(kept.searchParams.get("rlkey"), "x");
  assert.equal(kept.searchParams.get("dl"), "1");
});

test("non-dropbox hosts are left alone", () => {
  const url = normalizeLibraryUrl("https://notdropbox.com/a.xml?dl=0");
  assert.equal(url.searchParams.get("dl"), "0");
});

test("error hides query", () => {
  assert.throws(
    () => normalizeLibraryUrl("http://example.com/?token=secret"),
    (error) => error instanceof Error && !error.message.includes("secret"),
  );
  assert.throws(
    () => normalizeLibraryUrl("not a url ?token=secret"),
    (error) => error instanceof Error && !error.message.includes("secret"),
  );
});

test("describeUrl", () => {
  assert.equal(describeUrl(new URL("https://example.com/x?token=secret")), "example.com");
});
