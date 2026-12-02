# Library.xml Link Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the Apple Music Import plugin fetch `Library.xml` from a pasted link, keeping the path option.

**Architecture:** All code stays in `apple-music-import/index.js` (plugins here are single-file, no build, no dependencies). Three new exported pieces: `normalizeLibraryUrl` (pure), `ensureDownloadedLibrary` (download + cache, `fetch` injectable for tests), and `locateLibraryFile` (source-order logic used by `loadLibrary`).

**Tech Stack:** Node 24 ESM, `node:test` + `node:assert`, `node:fs/promises`, `node:crypto`, global `fetch`. Run tests with `node --test apple-music-import/test/`.

**Spec:** `docs/superpowers/specs/2026-12-01-library-xml-link-design.md`

## Global Constraints

- Setting key `xmlUrl`, label "Library.xml link", type `text`, not required.
- Source order: `xmlPath` if set > `xmlUrl` > Library folder / data folder defaults (existing behaviour unchanged).
- Downloaded copy: `<dataFolder>/downloaded-library.xml`; metadata: `<dataFolder>/source.json` with `{ urlHash, etag, lastModified }`.
- https only; Dropbox hosts (`dropbox.com`, `www.dropbox.com`) get `dl=1`.
- Max download 500 MB (`500 * 1024 * 1024`); stream to a temp file, rename into place only when complete.
- The link (and its query string) never appears in logs or error messages; log/describe the host only.
- Failed refresh with unchanged link and existing copy: log and keep the copy. Changed link or no copy: throw.
- No dependencies, no build. Version `1.0.0` to `1.1.0`.
- No commits unless the user asks.

## Review Focus

- Link pasted with surrounding whitespace or newline: trimmed, works.
- Dropbox link with `dl=0`, with no `dl`, and with other query params: all end with `dl=1`, other params kept.
- Link redirects to an HTML login/share page: clear "isn't a direct download" error, no file replaced.
- Server returns 304 (or no validators): existing copy reused, no rewrite.
- Download exceeds 500 MB or stream dies halfway: temp file removed, old copy intact.
- Secret token in the query string never shows up in any thrown message.
- `xmlPath` set plus a garbage `xmlUrl`: path used, URL never touched.

---

### Task 1: URL normalisation

**Files:**
- Modify: `apple-music-import/index.js` (add after `resolveXmlPath`, around line 154)
- Test: `apple-music-import/test/url.test.js`

**Interfaces:**
- Produces: `export function normalizeLibraryUrl(link: string): URL` (throws `Error` with a message that contains no query string) and `export function describeUrl(url: URL): string` (returns `url.host`).

- [ ] **Step 1: Write failing tests** in `url.test.js` (`node:test`):
  - `trims whitespace`: `normalizeLibraryUrl("  https://example.com/a.xml?k=1\n").href === "https://example.com/a.xml?k=1"`
  - `rejects http`: throws matching `/https/`
  - `rejects garbage`: `"not a url"` throws
  - `dropbox dl`: `https://www.dropbox.com/s/abc/Library.xml?dl=0` -> `searchParams.get("dl") === "1"`; no `dl` param -> added; `?rlkey=x&dl=0` keeps `rlkey=x`
  - `error hides query`: `normalizeLibraryUrl("http://example.com/?token=secret")` throws and `error.message` does not include `secret`
  - `describeUrl`: returns `"example.com"` for `https://example.com/x?token=secret`
- [ ] **Step 2: Run** `node --test apple-music-import/test/url.test.js`. Expected: FAIL (not exported).
- [ ] **Step 3: Implement** both functions per the signatures; use `new URL`, check `protocol === "https:"`, and set `dl=1` via `searchParams.set` when `host` ends with `dropbox.com`.
- [ ] **Step 4: Run** the same command. Expected: all PASS.

### Task 2: Download and cache

**Files:**
- Modify: `apple-music-import/index.js` (imports: add `createHash` from `node:crypto`, `rename, rm, open` from `node:fs/promises`; add function below `describeUrl`)
- Test: `apple-music-import/test/download.test.js`

**Interfaces:**
- Consumes: `normalizeLibraryUrl`, `describeUrl` (Task 1).
- Produces: `export async function ensureDownloadedLibrary({ url, dataFolder, fetchImpl = fetch, maxBytes = 500 * 1024 * 1024 }: { url: string; dataFolder: string; fetchImpl?: typeof fetch; maxBytes?: number }): Promise<string>` returning the path `<dataFolder>/downloaded-library.xml`.

Tests use a temp dir (`mkdtemp`) and a stub `fetchImpl` returning `new Response(body, { status, headers })`; the XML body is the contents of `test/Library.xml`.

- [ ] **Step 1: Write failing tests** in `download.test.js`:
  - `downloads and records metadata`: first call writes `downloaded-library.xml` equal to the body; `source.json` has `urlHash`, `etag` (from `ETag` header) and `lastModified`.
  - `sends conditional headers and reuses copy on 304`: second call with same URL sends `If-None-Match` and `If-Modified-Since`; stub returns 304; file mtime unchanged.
  - `no validators: unchanged link does not refetch`: stub counts calls; response without ETag/Last-Modified; second call makes 0 fetches.
  - `changed link redownloads`: different URL -> fetches again, file replaced, `urlHash` updated, no conditional headers sent.
  - `html response rejected`: `Content-Type: text/html` -> throws `/isn't a direct download/`; also body starting `<!DOCTYPE html` with an XML content type; existing copy untouched.
  - `size cap`: `maxBytes: 10` with a longer body -> throws `/too large/`; no `downloaded-library.xml` and no leftover temp file in the folder.
  - `stream dies`: body stream errors mid-way -> throws; temp file removed; previous copy intact.
  - `refresh failure keeps copy for same link`: first call ok, second stub throws network error -> resolves with the existing path (and logs via `console.log`).
  - `refresh failure with changed link throws`: no fallback to old copy.
  - `secret hidden`: every thrown message from the failure cases above, using `?token=secret` in the URL, does not include `secret`.
  - `empty file rejected`: 200 with empty body -> throws.
- [ ] **Step 2: Run** `node --test apple-music-import/test/download.test.js`. Expected: FAIL (not exported).
- [ ] **Step 3: Implement** `ensureDownloadedLibrary`. Approach: normalise; hash the normalised href with sha256; read `source.json` (missing/invalid = none); if hash matches and the copy exists, make a conditional request only when validators are stored, otherwise return the copy at once; stream `response.body` to `downloaded-library.xml.tmp` counting bytes against `maxBytes` (also check `Content-Length` up front); sniff the first 512 bytes for `<!doctype html` / `<html` and the content type for `text/html`; on success rename the temp file over the copy and write `source.json`; always `rm` the temp file on failure. Wrap network/HTTP failures in `Error` messages that use `describeUrl` only; apply the same-link fallback rule.
- [ ] **Step 4: Run** the same command. Expected: all PASS.

### Task 3: Source order, wiring, docs

**Files:**
- Modify: `apple-music-import/index.js` (`loadLibrary`, lines ~156-183)
- Modify: `apple-music-import/manifest.json` (new setting, version `1.1.0`, update `description`/`uses` to mention the link)
- Modify: `apple-music-import/README.md`
- Test: `apple-music-import/test/locate.test.js`

**Interfaces:**
- Consumes: `resolveXmlPath`, `ensureDownloadedLibrary`.
- Produces: `export async function locateLibraryFile(input: { settings, libraryFolder, dataFolder }, deps?: { fetchImpl?: typeof fetch }): Promise<{ path: string; info: Stats }>`; `loadLibrary` calls it in place of its current candidate loop (error text for "no file found" stays as is).

- [ ] **Step 1: Write failing tests** in `locate.test.js` (temp dirs, stub `fetchImpl`):
  - `xmlPath wins over xmlUrl`: both set, stub `fetchImpl` throws if called; result path is the xmlPath file.
  - `xmlPath set and garbage xmlUrl`: no throw.
  - `xmlUrl beats default Library.xml`: a stale `libraryFolder/Library.xml` exists, URL set -> returns `downloaded-library.xml`.
  - `neither set`: existing behaviour; a missing file throws `/No Library.xml at/`.
  - `blank xmlUrl (whitespace)` is treated as unset.
- [ ] **Step 2: Run** `node --test apple-music-import/test/locate.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement** `locateLibraryFile` (extract the current stat loop, add the URL branch between the path branch and defaults) and call it from `loadLibrary`; thread `deps` so tests can inject `fetchImpl`.
- [ ] **Step 4: Manifest and README.** Add setting `{ "key": "xmlUrl", "label": "Library.xml link", "type": "text", "required": false, "help": "Alternative to the path: a direct download link to your exported Library.xml (Dropbox or Nextcloud work well). The plugin downloads it itself. Delete the link afterwards if you like; it is kept secret in logs." }`, placed after `xmlPath`; set `"version": "1.1.0"`. README: add a "Using a link instead" section (export, upload to Dropbox/Nextcloud, paste link, press Test, Dropbox `dl=1` handled automatically, iCloud/Drive share pages unsupported, the link is a secret, re-exporting over the same file refreshes it, source order).
- [ ] **Step 5: Run the whole suite** `node --test apple-music-import/test/`. Expected: all PASS. Then run the plugin's `test()` against the sample file: `node -e "import('./apple-music-import/index.js').then(async m=>console.log(await m.default.test({settings:{xmlPath:'$PWD/apple-music-import/test/Library.xml'},libraryFolder:'/x',dataFolder:'/tmp'})))"`. Expected: a "Found N songs on N albums..." message.
