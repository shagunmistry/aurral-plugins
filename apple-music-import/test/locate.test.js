import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { locateLibraryFile } from "../index.js";

const XML = await readFile(new URL("./Library.xml", import.meta.url), "utf8");
const LINK = "https://files.example.com/Library.xml?token=secret";

async function folders(t) {
  const root = await mkdtemp(join(tmpdir(), "ami-locate-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const libraryFolder = join(root, "library");
  const dataFolder = join(root, "data");
  await mkdir(libraryFolder);
  await mkdir(dataFolder);
  return { libraryFolder, dataFolder };
}

const neverFetch = async () => {
  throw new Error("fetch should not be called");
};

const serveXml = async () => new Response(XML, { status: 200, headers: { "Content-Type": "application/xml" } });

test("xmlPath wins over xmlUrl", async (t) => {
  const { libraryFolder, dataFolder } = await folders(t);
  const file = join(libraryFolder, "mine.xml");
  await writeFile(file, XML);
  const result = await locateLibraryFile(
    { settings: { xmlPath: file, xmlUrl: LINK }, libraryFolder, dataFolder },
    { fetchImpl: neverFetch },
  );
  assert.equal(result.path, file);
  assert.ok(result.info.isFile());
});

test("xmlPath set and garbage xmlUrl does not throw", async (t) => {
  const { libraryFolder, dataFolder } = await folders(t);
  const file = join(libraryFolder, "mine.xml");
  await writeFile(file, XML);
  const result = await locateLibraryFile(
    { settings: { xmlPath: "mine.xml", xmlUrl: "not a url at all" }, libraryFolder, dataFolder },
    { fetchImpl: neverFetch },
  );
  assert.equal(result.path, file);
});

test("xmlUrl beats default Library.xml", async (t) => {
  const { libraryFolder, dataFolder } = await folders(t);
  await writeFile(join(libraryFolder, "Library.xml"), "stale");
  const result = await locateLibraryFile(
    { settings: { xmlUrl: LINK }, libraryFolder, dataFolder },
    { fetchImpl: serveXml },
  );
  assert.equal(result.path, join(dataFolder, "downloaded-library.xml"));
  assert.equal(await readFile(result.path, "utf8"), XML);
  assert.equal(result.info.size, Buffer.byteLength(XML));
});

test("xmlUrl download failure propagates without leaking the link", async (t) => {
  const { libraryFolder, dataFolder } = await folders(t);
  await writeFile(join(libraryFolder, "Library.xml"), XML);
  await writeFile(join(dataFolder, "downloaded-library.xml"), XML);
  await assert.rejects(
    locateLibraryFile({ settings: { xmlUrl: LINK }, libraryFolder, dataFolder }, { fetchImpl: neverFetch }),
    (error) => {
      assert.match(error.message, /files\.example\.com/);
      assert.ok(!error.message.includes("secret"));
      return true;
    },
  );
});

test("neither set uses the defaults", async (t) => {
  const { libraryFolder, dataFolder } = await folders(t);
  await writeFile(join(dataFolder, "Library.xml"), XML);
  const result = await locateLibraryFile({ settings: {}, libraryFolder, dataFolder }, { fetchImpl: neverFetch });
  assert.equal(result.path, join(dataFolder, "Library.xml"));
});

test("neither set and no file throws No Library.xml at", async (t) => {
  const { libraryFolder, dataFolder } = await folders(t);
  await assert.rejects(
    locateLibraryFile({ settings: {}, libraryFolder, dataFolder }, { fetchImpl: neverFetch }),
    (error) => {
      assert.match(error.message, /No Library\.xml at/);
      assert.ok(error.message.includes(join(libraryFolder, "Library.xml")));
      assert.ok(error.message.includes(join(dataFolder, "Library.xml")));
      assert.ok(!error.message.includes("downloaded-library.xml"), error.message);
      assert.match(error.message, /Library\.xml link/);
      return true;
    },
  );
});

test("blank xmlUrl (whitespace) is treated as unset", async (t) => {
  const { libraryFolder, dataFolder } = await folders(t);
  const file = join(libraryFolder, "Library.xml");
  await writeFile(file, XML);
  const result = await locateLibraryFile(
    { settings: { xmlPath: "   ", xmlUrl: "  \t " }, libraryFolder, dataFolder },
    { fetchImpl: neverFetch },
  );
  assert.equal(result.path, file);
});

test("neither set falls back to the downloaded copy", async (t) => {
  const { libraryFolder, dataFolder } = await folders(t);
  const downloaded = join(dataFolder, "downloaded-library.xml");
  await writeFile(downloaded, XML);
  const result = await locateLibraryFile({ settings: { xmlUrl: "  " }, libraryFolder, dataFolder }, { fetchImpl: neverFetch });
  assert.equal(result.path, downloaded);
});

test("neither set prefers the Library folder file over the downloaded copy", async (t) => {
  const { libraryFolder, dataFolder } = await folders(t);
  const file = join(libraryFolder, "Library.xml");
  await writeFile(file, XML);
  await writeFile(join(dataFolder, "downloaded-library.xml"), XML);
  const result = await locateLibraryFile({ settings: {}, libraryFolder, dataFolder }, { fetchImpl: neverFetch });
  assert.equal(result.path, file);
});
