import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureDownloadedLibrary } from "../index.js";

const XML = await readFile(new URL("./Library.xml", import.meta.url), "utf8");
const LINK = "https://files.example.com/Library.xml?token=secret";
const OTHER = "https://other.example.com/Library.xml?token=secret";

async function tempFolder(t) {
  const dir = await mkdtemp(join(tmpdir(), "ami-download-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

// Each entry is a function returning a Response, or an Error to throw.
function stubFetch(...replies) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url: String(url), headers: new Headers(init.headers) });
    const reply = replies.shift();
    if (!reply) throw new Error("unexpected fetch");
    if (reply instanceof Error) throw reply;
    return reply();
  };
  fn.calls = calls;
  return fn;
}

const ok = (body = XML, headers = {}) => () =>
  new Response(body, { status: 200, headers: { "Content-Type": "application/xml", ...headers } });
const validators = { ETag: '"v1"', "Last-Modified": "Tue, 01 Dec 2026 10:00:00 GMT" };

function noSecret(error) {
  assert.ok(error instanceof Error);
  assert.ok(!error.message.includes("secret"), `message leaks link: ${error.message}`);
  return true;
}

async function readSource(dir) {
  return JSON.parse(await readFile(join(dir, "source.json"), "utf8"));
}

test("downloads and records metadata", async (t) => {
  const dataFolder = await tempFolder(t);
  const fetchImpl = stubFetch(ok(XML, validators));
  const path = await ensureDownloadedLibrary({ url: LINK, dataFolder, fetchImpl });
  assert.equal(path, join(dataFolder, "downloaded-library.xml"));
  assert.equal(await readFile(path, "utf8"), XML);
  const source = await readSource(dataFolder);
  assert.match(source.urlHash, /^[0-9a-f]{64}$/);
  assert.equal(source.etag, '"v1"');
  assert.equal(source.lastModified, "Tue, 01 Dec 2026 10:00:00 GMT");
  assert.ok(!JSON.stringify(source).includes("secret"));
  assert.equal(fetchImpl.calls.length, 1);
});

test("sends conditional headers and reuses copy on 304", async (t) => {
  const dataFolder = await tempFolder(t);
  const fetchImpl = stubFetch(ok(XML, validators), () => new Response(null, { status: 304 }));
  const path = await ensureDownloadedLibrary({ url: LINK, dataFolder, fetchImpl });
  const before = await stat(path);
  assert.equal(await ensureDownloadedLibrary({ url: LINK, dataFolder, fetchImpl }), path);
  const { headers } = fetchImpl.calls[1];
  assert.equal(headers.get("If-None-Match"), '"v1"');
  assert.equal(headers.get("If-Modified-Since"), "Tue, 01 Dec 2026 10:00:00 GMT");
  assert.equal((await stat(path)).mtimeMs, before.mtimeMs);
  assert.equal(await readFile(path, "utf8"), XML);
});

test("no validators: unchanged link does not refetch", async (t) => {
  const dataFolder = await tempFolder(t);
  const fetchImpl = stubFetch(ok());
  await ensureDownloadedLibrary({ url: LINK, dataFolder, fetchImpl });
  assert.equal(fetchImpl.calls.length, 1);
  await ensureDownloadedLibrary({ url: LINK, dataFolder, fetchImpl });
  assert.equal(fetchImpl.calls.length, 1);
});

test("changed link redownloads", async (t) => {
  const dataFolder = await tempFolder(t);
  const replacement = XML.replace("<dict>", "<dict><!-- other -->");
  const fetchImpl = stubFetch(ok(XML, validators), ok(replacement));
  await ensureDownloadedLibrary({ url: LINK, dataFolder, fetchImpl });
  const first = await readSource(dataFolder);
  const path = await ensureDownloadedLibrary({ url: OTHER, dataFolder, fetchImpl });
  assert.equal(fetchImpl.calls.length, 2);
  const { headers } = fetchImpl.calls[1];
  assert.equal(headers.get("If-None-Match"), null);
  assert.equal(headers.get("If-Modified-Since"), null);
  assert.equal(await readFile(path, "utf8"), replacement);
  const second = await readSource(dataFolder);
  assert.notEqual(second.urlHash, first.urlHash);
});

test("html response rejected", async (t) => {
  const dataFolder = await tempFolder(t);
  const fetchImpl = stubFetch(
    ok(),
    () => new Response("<p>sign in</p>", { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } }),
    ok("<!DOCTYPE html><html><body>preview</body></html>"),
  );
  const path = await ensureDownloadedLibrary({ url: LINK, dataFolder, fetchImpl });
  await assert.rejects(ensureDownloadedLibrary({ url: OTHER, dataFolder, fetchImpl }), (e) => {
    assert.match(e.message, /isn't a direct download/);
    return noSecret(e);
  });
  await assert.rejects(ensureDownloadedLibrary({ url: OTHER, dataFolder, fetchImpl }), (e) => {
    assert.match(e.message, /isn't a direct download/);
    return noSecret(e);
  });
  assert.equal(await readFile(path, "utf8"), XML);
  assert.deepEqual((await readdir(dataFolder)).sort(), ["downloaded-library.xml", "source.json"]);
});

test("size cap", async (t) => {
  const dataFolder = await tempFolder(t);
  // Without Content-Length (streamed) and with it (checked up front).
  const streamed = () =>
    new Response(new Blob([XML]).stream(), { status: 200, headers: { "Content-Type": "application/xml" } });
  const fetchImpl = stubFetch(streamed, ok(XML, { "Content-Length": String(Buffer.byteLength(XML)) }));
  for (let i = 0; i < 2; i++) {
    await assert.rejects(ensureDownloadedLibrary({ url: LINK, dataFolder, fetchImpl, maxBytes: 10 }), (e) => {
      assert.match(e.message, /too large/);
      return noSecret(e);
    });
    assert.deepEqual(await readdir(dataFolder), []);
  }
});

test("stream dies", async (t) => {
  const dataFolder = await tempFolder(t);
  const dying = () => {
    let sent = false;
    const body = new ReadableStream({
      pull(controller) {
        if (!sent) {
          sent = true;
          controller.enqueue(new TextEncoder().encode(XML.slice(0, 1000)));
        } else {
          controller.error(new Error(`socket closed for ${OTHER}`));
        }
      },
    });
    return new Response(body, { status: 200, headers: { "Content-Type": "application/xml" } });
  };
  const fetchImpl = stubFetch(ok(), dying);
  const path = await ensureDownloadedLibrary({ url: LINK, dataFolder, fetchImpl });
  await assert.rejects(ensureDownloadedLibrary({ url: OTHER, dataFolder, fetchImpl }), noSecret);
  assert.equal(await readFile(path, "utf8"), XML);
  assert.deepEqual((await readdir(dataFolder)).sort(), ["downloaded-library.xml", "source.json"]);
});

test("refresh failure keeps copy for same link", async (t) => {
  const dataFolder = await tempFolder(t);
  const failure = new TypeError("fetch failed", { cause: new Error(`connect ECONNREFUSED ${LINK}`) });
  const fetchImpl = stubFetch(ok(XML, validators), failure);
  const path = await ensureDownloadedLibrary({ url: LINK, dataFolder, fetchImpl });
  const lines = [];
  const original = console.log;
  console.log = (...args) => lines.push(args.join(" "));
  try {
    assert.equal(await ensureDownloadedLibrary({ url: LINK, dataFolder, fetchImpl }), path);
  } finally {
    console.log = original;
  }
  assert.equal(fetchImpl.calls.length, 2);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /files\.example\.com/);
  assert.ok(!lines[0].includes("secret"));
  assert.equal(await readFile(path, "utf8"), XML);
});

test("refresh failure with changed link throws", async (t) => {
  const dataFolder = await tempFolder(t);
  const failure = new TypeError("fetch failed", { cause: new Error(`connect ECONNREFUSED ${OTHER}`) });
  const fetchImpl = stubFetch(ok(XML, validators), failure);
  await ensureDownloadedLibrary({ url: LINK, dataFolder, fetchImpl });
  await assert.rejects(ensureDownloadedLibrary({ url: OTHER, dataFolder, fetchImpl }), (e) => {
    assert.match(e.message, /other\.example\.com/);
    return noSecret(e);
  });
});

test("http error with no copy throws", async (t) => {
  const dataFolder = await tempFolder(t);
  const fetchImpl = stubFetch(() => new Response("nope", { status: 403 }));
  await assert.rejects(ensureDownloadedLibrary({ url: LINK, dataFolder, fetchImpl }), (e) => {
    assert.match(e.message, /403/);
    return noSecret(e);
  });
  assert.deepEqual(await readdir(dataFolder), []);
});

test("secret hidden for invalid links", async (t) => {
  const dataFolder = await tempFolder(t);
  const fetchImpl = stubFetch();
  await assert.rejects(
    ensureDownloadedLibrary({ url: "http://files.example.com/x?token=secret", dataFolder, fetchImpl }),
    noSecret,
  );
  assert.equal(fetchImpl.calls.length, 0);
});

test("empty file rejected", async (t) => {
  const dataFolder = await tempFolder(t);
  const fetchImpl = stubFetch(ok(""));
  await assert.rejects(ensureDownloadedLibrary({ url: LINK, dataFolder, fetchImpl }), noSecret);
  assert.deepEqual(await readdir(dataFolder), []);
});

test("invalid source.json is treated as none", async (t) => {
  const dataFolder = await tempFolder(t);
  await writeFile(join(dataFolder, "source.json"), "{not json");
  await writeFile(join(dataFolder, "downloaded-library.xml"), "old");
  const fetchImpl = stubFetch(ok());
  const path = await ensureDownloadedLibrary({ url: LINK, dataFolder, fetchImpl });
  assert.equal(fetchImpl.calls.length, 1);
  assert.equal(await readFile(path, "utf8"), XML);
});

async function captureLog(fn) {
  const lines = [];
  const original = console.log;
  console.log = (...args) => lines.push(args.join(" "));
  try {
    return { result: await fn(), lines };
  } finally {
    console.log = original;
  }
}

test("refresh failure log names the reason without the link", async (t) => {
  const dataFolder = await tempFolder(t);
  const failure = new TypeError("fetch failed", { cause: Object.assign(new Error(`connect ${LINK}`), { code: "ECONNREFUSED" }) });
  const fetchImpl = stubFetch(ok(XML, validators), failure);
  await ensureDownloadedLibrary({ url: LINK, dataFolder, fetchImpl });
  const { lines } = await captureLog(() => ensureDownloadedLibrary({ url: LINK, dataFolder, fetchImpl }));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /: Couldn't download Library\.xml from files\.example\.com \(ECONNREFUSED\)/);
  assert.ok(!lines[0].includes("secret"));
});

test("concurrent first downloads share one fetch", async (t) => {
  const dataFolder = await tempFolder(t);
  const fetchImpl = stubFetch(ok(XML, validators));
  const [a, b] = await Promise.all([
    ensureDownloadedLibrary({ url: LINK, dataFolder, fetchImpl }),
    ensureDownloadedLibrary({ url: LINK, dataFolder, fetchImpl }),
  ]);
  assert.equal(a, b);
  assert.equal(fetchImpl.calls.length, 1);
  assert.equal(await readFile(a, "utf8"), XML);
  assert.deepEqual((await readdir(dataFolder)).sort(), ["downloaded-library.xml", "source.json"]);
});

test("concurrent failing refresh keeps the good copy for both callers", async (t) => {
  const dataFolder = await tempFolder(t);
  const truncated = XML.slice(0, 1000);
  const fetchImpl = stubFetch(ok(XML, validators), ok(truncated));
  const path = await ensureDownloadedLibrary({ url: LINK, dataFolder, fetchImpl });
  const { result, lines } = await captureLog(() =>
    Promise.all([
      ensureDownloadedLibrary({ url: LINK, dataFolder, fetchImpl }),
      ensureDownloadedLibrary({ url: LINK, dataFolder, fetchImpl }),
    ]),
  );
  assert.deepEqual(result, [path, path]);
  assert.equal(fetchImpl.calls.length, 2);
  assert.equal(lines.length, 1);
  assert.equal(await readFile(path, "utf8"), XML);
  assert.deepEqual((await readdir(dataFolder)).sort(), ["downloaded-library.xml", "source.json"]);
});

test("concurrent downloads of different links run one after the other", async (t) => {
  const dataFolder = await tempFolder(t);
  const replacement = XML.replace("<dict>", "<dict><!-- other -->");
  const fetchImpl = stubFetch(ok(XML), ok(replacement));
  const [a, b] = await Promise.all([
    ensureDownloadedLibrary({ url: LINK, dataFolder, fetchImpl }),
    ensureDownloadedLibrary({ url: OTHER, dataFolder, fetchImpl }),
  ]);
  assert.equal(a, b);
  assert.equal(fetchImpl.calls.length, 2);
  assert.equal(await readFile(b, "utf8"), replacement);
  assert.deepEqual((await readdir(dataFolder)).sort(), ["downloaded-library.xml", "source.json"]);
});

for (const [name, body] of [
  ["JSON body", JSON.stringify({ error: "not found", padding: "x".repeat(600) })],
  ["truncated XML", XML.slice(0, XML.lastIndexOf("</plist>"))],
  ["long HTML body", `<!DOCTYPE html><html><body>${"x".repeat(1000)}</body></html>`],
]) {
  test(`non-library response keeps the good copy: ${name}`, async (t) => {
    const dataFolder = await tempFolder(t);
    const fetchImpl = stubFetch(ok(XML, validators), ok(body, { ETag: '"v2"' }));
    const path = await ensureDownloadedLibrary({ url: LINK, dataFolder, fetchImpl });
    const sourceBefore = await readFile(join(dataFolder, "source.json"), "utf8");
    const { result, lines } = await captureLog(() => ensureDownloadedLibrary({ url: LINK, dataFolder, fetchImpl }));
    assert.equal(result, path);
    assert.equal(lines.length, 1);
    assert.ok(!lines[0].includes("secret"));
    assert.equal(await readFile(path, "utf8"), XML);
    assert.equal(await readFile(join(dataFolder, "source.json"), "utf8"), sourceBefore);
    assert.deepEqual((await readdir(dataFolder)).sort(), ["downloaded-library.xml", "source.json"]);
  });
}

test("non-library response with no copy throws a host-only error", async (t) => {
  const dataFolder = await tempFolder(t);
  const fetchImpl = stubFetch(ok('{"ok":true}'));
  await assert.rejects(ensureDownloadedLibrary({ url: LINK, dataFolder, fetchImpl }), (e) => {
    assert.match(e.message, /files\.example\.com isn't an Apple Music Library\.xml export/);
    return noSecret(e);
  });
  assert.deepEqual(await readdir(dataFolder), []);
});

test("redirect to http is rejected", async (t) => {
  const dataFolder = await tempFolder(t);
  const fetchImpl = stubFetch(() => {
    const response = ok()();
    Object.defineProperty(response, "url", { value: "http://files.example.com/Library.xml?token=secret" });
    return response;
  });
  await assert.rejects(ensureDownloadedLibrary({ url: LINK, dataFolder, fetchImpl }), (e) => {
    assert.match(e.message, /redirected to an insecure address/);
    return noSecret(e);
  });
  assert.deepEqual(await readdir(dataFolder), []);
});

test("200 with the stored ETag reuses the copy without rewriting", async (t) => {
  const dataFolder = await tempFolder(t);
  const replacement = XML.replace("<dict>", "<dict><!-- other -->");
  const fetchImpl = stubFetch(ok(XML, validators), ok(replacement, { ETag: '"v1"' }));
  const path = await ensureDownloadedLibrary({ url: LINK, dataFolder, fetchImpl });
  const before = await stat(path);
  assert.equal(await ensureDownloadedLibrary({ url: LINK, dataFolder, fetchImpl }), path);
  assert.equal(fetchImpl.calls.length, 2);
  assert.equal((await stat(path)).mtimeMs, before.mtimeMs);
  assert.equal(await readFile(path, "utf8"), XML);
});

test("slow response headers time out", async (t) => {
  const dataFolder = await tempFolder(t);
  const fetchImpl = (url, init) =>
    new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason)));
  await assert.rejects(ensureDownloadedLibrary({ url: LINK, dataFolder, fetchImpl, headersTimeoutMs: 20 }), (e) => {
    assert.match(e.message, /timed out/);
    assert.match(e.message, /files\.example\.com/);
    return noSecret(e);
  });
  assert.deepEqual(await readdir(dataFolder), []);
});

test("header timeout does not limit the body download", async (t) => {
  const dataFolder = await tempFolder(t);
  const slowBody = () => {
    const body = new ReadableStream({
      async pull(controller) {
        await new Promise((resolve) => setTimeout(resolve, 60));
        controller.enqueue(new TextEncoder().encode(XML));
        controller.close();
      },
    });
    return new Response(body, { status: 200, headers: { "Content-Type": "application/xml" } });
  };
  const path = await ensureDownloadedLibrary({ url: LINK, dataFolder, fetchImpl: stubFetch(slowBody), headersTimeoutMs: 20 });
  assert.equal(await readFile(path, "utf8"), XML);
});

test("early rejects cancel the response body", async (t) => {
  const dataFolder = await tempFolder(t);
  const tracked = (headers) => {
    const state = { cancelled: false };
    const body = new ReadableStream({
      pull(controller) {
        controller.enqueue(new TextEncoder().encode(XML));
        controller.close();
      },
      cancel() {
        state.cancelled = true;
      },
    });
    return { state, reply: () => new Response(body, { status: 200, headers }) };
  };
  const big = tracked({ "Content-Type": "application/xml", "Content-Length": "999999" });
  const html = tracked({ "Content-Type": "text/html" });
  const fetchImpl = stubFetch(big.reply, html.reply);
  await assert.rejects(ensureDownloadedLibrary({ url: LINK, dataFolder, fetchImpl, maxBytes: 10 }), /too large/);
  await assert.rejects(ensureDownloadedLibrary({ url: LINK, dataFolder, fetchImpl }), /isn't a direct download/);
  assert.ok(big.state.cancelled, "oversize body not cancelled");
  assert.ok(html.state.cancelled, "html body not cancelled");
  assert.deepEqual(await readdir(dataFolder), []);
});
