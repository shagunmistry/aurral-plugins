// Apple Music Library Import for Aurral.
// Reads the Library.xml that the Music app exports, requests your albums and
// songs in Aurral, and imports your playlists as synced Aurral playlists.
// No dependencies: it parses the plist itself.

import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile, stat, rename, rm, open } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

const PLUGIN_ID = "apple-music-import";
const PLAYLIST_HOST = "apple-music-library.local";
const STATE_FILE = "state.json";
const MAX_TRIES = 3;

// ---------- plist parsing ----------

function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, code) => {
    const c = code.toLowerCase();
    if (c === "amp") return "&";
    if (c === "lt") return "<";
    if (c === "gt") return ">";
    if (c === "quot") return '"';
    if (c === "apos") return "'";
    if (c.startsWith("#x")) return String.fromCodePoint(parseInt(c.slice(2), 16));
    return String.fromCodePoint(parseInt(c.slice(1), 10));
  });
}

export function parsePlist(xml) {
  const tag = /<(\/?)([a-zA-Z]+)[^>]*?(\/?)>/g;
  const stack = [];
  let root;
  const push = (value) => {
    const top = stack[stack.length - 1];
    if (!top) {
      root = value;
    } else if (Array.isArray(top.value)) {
      top.value.push(value);
    } else if (top.key !== null) {
      top.value[top.key] = value;
      top.key = null;
    }
  };
  let m;
  while ((m = tag.exec(xml))) {
    const [, closing, name, selfClosing] = m;
    if (name === "plist") continue;
    if (closing) {
      if (name === "dict" || name === "array") push(stack.pop().value);
      continue;
    }
    if (selfClosing) {
      if (name === "true") push(true);
      else if (name === "false") push(false);
      else if (name === "dict") push({});
      else if (name === "array") push([]);
      else if (name === "string" || name === "data") push("");
      continue;
    }
    if (name === "dict") {
      stack.push({ value: {}, key: null });
      continue;
    }
    if (name === "array") {
      stack.push({ value: [] });
      continue;
    }
    const end = xml.indexOf(`</${name}>`, tag.lastIndex);
    if (end < 0) throw new Error(`Library.xml looks cut off near <${name}>. Export it again.`);
    const text = decodeEntities(xml.slice(tag.lastIndex, end));
    tag.lastIndex = end + name.length + 3;
    if (name === "key") {
      if (stack.length) stack[stack.length - 1].key = text;
    } else if (name === "integer" || name === "real") {
      push(Number(text));
    } else {
      push(text);
    }
  }
  return root;
}

// ---------- text matching ----------

export function norm(s) {
  return String(s ?? "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

// Apple adds " - Single", " - EP" and edition notes that MusicBrainz doesn't use.
export function cleanAlbum(title) {
  return String(title ?? "")
    .replace(/\s+-\s+(single|ep)\s*$/i, "")
    .replace(
      /\s*[([][^)\]]*(deluxe|remaster|edition|version|expanded|anniversary|bonus|explicit|clean|apple music|itunes)[^)\]]*[)\]]/gi,
      "",
    )
    .trim();
}

export function cleanTitle(title) {
  return String(title ?? "")
    .replace(/\s*[([](feat\.?|ft\.?|with)\s[^)\]]*[)\]]/gi, "")
    .replace(/\s*-\s*(\d{4}\s+)?remaster(ed)?(\s+\d{4})?\s*$/i, "")
    .trim();
}

export function primaryArtist(artist) {
  return String(artist ?? "")
    .split(/\s*(?:,|&|\bfeat\.?|\bft\.?|\bwith\b)\s{0,}/i)[0]
    .trim();
}

function artistMatches(candidate, wanted) {
  const c = norm(candidate);
  const w = norm(wanted);
  const p = norm(primaryArtist(wanted));
  if (!c) return false;
  return c === w || c === p || (p.length > 3 && (c.startsWith(p) || p.startsWith(c)));
}

export function pickAlbum(items, album) {
  const wantedTitle = norm(cleanAlbum(album.title));
  const wantsRemix = /remix|live/i.test(album.title);
  let best = null;
  for (const item of items || []) {
    if (item.type && item.type !== "album") continue;
    if (album.artist !== "Various Artists" && !artistMatches(item.artistName, album.artist)) continue;
    const title = norm(cleanAlbum(item.title));
    let score = 0;
    if (title === wantedTitle) score = 10;
    else if (title.startsWith(wantedTitle) || wantedTitle.startsWith(title)) score = 4;
    else continue;
    if ((item.secondaryTypes || []).length && !wantsRemix) score -= 2;
    score += (item.score || 0) / 100;
    if (!best || score > best.score) best = { item, score };
  }
  return best ? best.item : null;
}

// ---------- resolving the library path ----------

export function resolveXmlPath({ settings, libraryFolder, dataFolder }) {
  const configured = String(settings?.xmlPath || "").trim();
  if (configured) return [isAbsolute(configured) ? configured : join(libraryFolder, configured)];
  // The downloaded copy stays usable after the link is removed from settings.
  return [join(libraryFolder, "Library.xml"), join(dataFolder, "Library.xml"), join(dataFolder, DOWNLOAD_FILE)];
}

// ---------- library links ----------

const DROPBOX_HOSTS = new Set(["dropbox.com", "www.dropbox.com"]);

// Errors never echo the link: its query string may carry an access token.
export function normalizeLibraryUrl(link) {
  let url;
  try {
    url = new URL(String(link ?? "").trim());
  } catch {
    throw new Error("Library link is not a valid URL");
  }
  if (url.protocol !== "https:") throw new Error("Library link must use https");
  if (DROPBOX_HOSTS.has(url.hostname)) url.searchParams.set("dl", "1");
  return url;
}

// Safe for logs: the host only, never the path or query.
export function describeUrl(url) {
  return url.host;
}

const DOWNLOAD_FILE = "downloaded-library.xml";
const SOURCE_FILE = "source.json";
const SNIFF_BYTES = 512;

async function readSource(dataFolder) {
  try {
    const source = JSON.parse(await readFile(join(dataFolder, SOURCE_FILE), "utf8"));
    return source && typeof source === "object" ? source : null;
  } catch {
    return null;
  }
}

async function fileExists(path) {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

// Only a bare error code (e.g. ECONNREFUSED) is safe to surface; messages may hold the link.
function safeCode(error) {
  const code = error?.cause?.code ?? error?.code;
  return typeof code === "string" && /^[A-Z0-9_]+$/.test(code) ? ` (${code})` : "";
}

function notDirect(host) {
  return new Error(
    `The Library.xml link on ${host} isn't a direct download: it returned a web page. Use a link that downloads the file itself.`,
  );
}

// Streams the response into `tmp`, enforcing the size cap and rejecting anything
// that isn't a complete plist (web pages, JSON error bodies, cut-off downloads).
async function saveBody(response, tmp, host, maxBytes) {
  const tooLarge = () => new Error(`Library.xml from ${host} is too large (limit ${Math.round(maxBytes / 1024 / 1024)} MB).`);
  const fail = (error) => {
    response.body?.cancel().catch(() => {});
    throw error;
  };
  const length = Number(response.headers.get("content-length"));
  if (Number.isFinite(length) && length > maxBytes) fail(tooLarge());
  if (/text\/html/i.test(response.headers.get("content-type") || "")) fail(notDirect(host));
  if (!response.body) throw new Error(`Library.xml download from ${host} was empty.`);

  const file = await open(tmp, "w");
  let bytes = 0;
  let head = Buffer.alloc(0);
  let tail = Buffer.alloc(0);
  let sniffed = false;
  const sniff = () => {
    sniffed = true;
    if (/<!doctype html|<html[\s>]/i.test(head.toString("utf8"))) throw notDirect(host);
  };
  try {
    const reader = response.body.getReader();
    try {
      while (true) {
        let chunk;
        try {
          chunk = await reader.read();
        } catch (error) {
          throw new Error(`Library.xml download from ${host} was interrupted${safeCode(error)}.`);
        }
        if (chunk.done) break;
        const data = Buffer.from(chunk.value);
        bytes += data.length;
        if (bytes > maxBytes) throw tooLarge();
        if (!sniffed) {
          head = Buffer.concat([head, data]).subarray(0, SNIFF_BYTES);
          if (head.length >= SNIFF_BYTES) sniff();
        }
        tail = data.length >= SNIFF_BYTES ? data.subarray(-SNIFF_BYTES) : Buffer.concat([tail, data]).subarray(-SNIFF_BYTES);
        await file.write(data);
      }
    } finally {
      reader.cancel().catch(() => {});
    }
  } finally {
    await file.close();
  }
  if (!sniffed) sniff();
  if (bytes === 0) throw new Error(`Library.xml download from ${host} was empty.`);
  if (!head.toString("utf8").includes("<plist") || !/<\/plist>\s*$/.test(tail.toString("utf8"))) {
    throw new Error(`The file from ${host} isn't an Apple Music Library.xml export, or it was cut off.`);
  }
}

// One download per data folder at a time; concurrent callers for the same link share it.
const inFlight = new Map();

// Downloads Library.xml from a pasted link into the data folder and keeps it fresh.
// Returns the local path. A failed refresh of the same link falls back to the copy.
export async function ensureDownloadedLibrary(options) {
  const link = normalizeLibraryUrl(options.url);
  const { dataFolder } = options;
  while (inFlight.has(dataFolder)) {
    const running = inFlight.get(dataFolder);
    if (running.href === link.href) return running.promise;
    await running.promise.catch(() => {});
  }
  const promise = downloadLibrary({ ...options, link });
  inFlight.set(dataFolder, { href: link.href, promise });
  try {
    return await promise;
  } finally {
    if (inFlight.get(dataFolder)?.promise === promise) inFlight.delete(dataFolder);
  }
}

async function downloadLibrary({ link, dataFolder, fetchImpl = fetch, maxBytes = 500 * 1024 * 1024, headersTimeoutMs = 60_000 }) {
  const host = describeUrl(link);
  const urlHash = createHash("sha256").update(link.href).digest("hex");
  const path = join(dataFolder, DOWNLOAD_FILE);
  const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  const source = await readSource(dataFolder);
  const sameLink = source?.urlHash === urlHash && (await fileExists(path));
  if (sameLink && !source.etag && !source.lastModified) return path;

  const headers = {};
  if (sameLink && source.etag) headers["If-None-Match"] = source.etag;
  if (sameLink && source.lastModified) headers["If-Modified-Since"] = source.lastModified;

  try {
    let response;
    // Bounds the wait for response headers only; the body may take as long as it needs.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), headersTimeoutMs);
    try {
      response = await fetchImpl(link.href, { headers, redirect: "follow", signal: controller.signal });
    } catch (error) {
      if (controller.signal.aborted) throw new Error(`Couldn't download Library.xml from ${host}: timed out waiting for a response.`);
      throw new Error(`Couldn't download Library.xml from ${host}${safeCode(error)}.`);
    } finally {
      clearTimeout(timer);
    }
    const discard = () => response.body?.cancel().catch(() => {});
    if (response.url && !/^https:/i.test(response.url)) {
      discard();
      throw new Error(`The Library.xml link on ${host} redirected to an insecure address. Use a link that stays on https.`);
    }
    if (sameLink && response.status === 304) {
      discard();
      return path;
    }
    if (!response.ok) {
      discard();
      throw new Error(`Couldn't download Library.xml from ${host} (HTTP ${response.status}).`);
    }
    const etag = response.headers.get("etag") || null;
    // Some hosts ignore If-None-Match and resend the same file.
    if (sameLink && etag && etag === source.etag) {
      discard();
      return path;
    }
    try {
      await saveBody(response, tmp, host, maxBytes);
      await rename(tmp, path);
    } finally {
      await rm(tmp, { force: true });
    }
    const meta = {
      urlHash,
      etag,
      lastModified: response.headers.get("last-modified") || null,
    };
    await writeFile(join(dataFolder, SOURCE_FILE), JSON.stringify(meta, null, 2));
    return path;
  } catch (error) {
    if (!sameLink) throw error;
    // Every error thrown above names the host only, so its message is safe to log.
    console.log(`[${PLUGIN_ID}] Couldn't refresh Library.xml from ${host}; using the copy downloaded earlier: ${error.message}`);
    return path;
  }
}

// ---------- reading the library ----------

let cache = null;

// Source order: Library.xml path > Library.xml link > Library folder / data folder
// Library.xml > the copy downloaded from a link earlier.
export async function locateLibraryFile(input, { fetchImpl = fetch } = {}) {
  const { settings, dataFolder } = input;
  const configuredPath = String(settings?.xmlPath || "").trim();
  const link = String(settings?.xmlUrl || "").trim();
  if (!configuredPath && link) {
    const path = await ensureDownloadedLibrary({ url: link, dataFolder, fetchImpl });
    return { path, info: await stat(path) };
  }
  const candidates = resolveXmlPath(input);
  for (const candidate of candidates) {
    try {
      return { path: candidate, info: await stat(candidate) };
    } catch {}
  }
  // The downloaded copy is an internal fallback, not somewhere to put a file.
  const shown = configuredPath ? candidates : candidates.filter((candidate) => candidate !== join(dataFolder, DOWNLOAD_FILE));
  throw new Error(
    `No Library.xml at ${shown.join(" or ")}. In the Music app choose File > Library > Export Library, then put the file there, or paste a download link into Library.xml link.`,
  );
}

async function loadLibrary(input, deps) {
  const { path, info } = await locateLibraryFile(input, deps);
  const version = `${path}:${info.mtimeMs}:${info.size}`;
  if (cache && cache.version === version) return cache.library;
  const plist = parsePlist(await readFile(path, "utf8"));
  if (!plist || typeof plist.Tracks !== "object") {
    throw new Error(`${path} isn't an Apple Music or iTunes library export.`);
  }
  const library = buildLibrary(plist);
  library.path = path;
  library.version = version;
  cache = { version, library };
  return library;
}

function isMusic(t) {
  if (t.Podcast || t.Movie || t["TV Show"] || t["Music Video"] || t["Has Video"]) return false;
  if (t["Disliked"]) return false;
  const kind = String(t.Kind || "").toLowerCase();
  if (/audiobook|voice memo|pdf|podcast|video|book/.test(kind)) return false;
  return Boolean(t.Name && (t.Artist || t["Album Artist"]));
}

export function buildLibrary(plist) {
  const tracks = new Map();
  for (const t of Object.values(plist.Tracks || {})) {
    if (!isMusic(t)) continue;
    tracks.set(Number(t["Track ID"]), {
      id: Number(t["Track ID"]),
      title: t.Name,
      artist: t.Artist || t["Album Artist"],
      albumArtist: t.Compilation ? "Various Artists" : t["Album Artist"] || t.Artist,
      album: t.Album || null,
      durationMs: Number.isFinite(t["Total Time"]) ? t["Total Time"] : null,
      plays: Number(t["Play Count"] || 0),
      loved: Boolean(t.Loved || t.Favorited),
    });
  }
  const playlists = [];
  for (const p of plist.Playlists || []) {
    if (p.Master || p["Distinguished Kind"] !== undefined || p.Folder || p.Visible === false) continue;
    const items = (p["Playlist Items"] || []).map((i) => tracks.get(Number(i["Track ID"]))).filter(Boolean);
    if (!items.length) continue;
    playlists.push({
      id: p["Playlist Persistent ID"] || String(p["Playlist ID"]),
      name: p.Name || "Apple Music playlist",
      smart: Boolean(p["Smart Info"]),
      tracks: items,
    });
  }
  return { tracks: [...tracks.values()], playlists };
}

export function groupAlbums(tracks, { minPlays = 0, lovedOnly = false } = {}) {
  const albums = new Map();
  for (const t of tracks) {
    if (lovedOnly && !t.loved) continue;
    if (t.plays < minPlays && !t.loved) continue;
    const title = t.album ? cleanAlbum(t.album) : "";
    const key = title ? `${norm(t.albumArtist)}|${norm(title)}` : `song|${norm(t.artist)}|${norm(t.title)}`;
    let album = albums.get(key);
    if (!album) {
      album = { key, artist: t.albumArtist, title: t.album, songs: [] };
      albums.set(key, album);
    }
    album.songs.push(t);
  }
  return [...albums.values()];
}

// ---------- state ----------

async function loadState(dataFolder) {
  try {
    return JSON.parse(await readFile(join(dataFolder, STATE_FILE), "utf8"));
  } catch {
    return { albums: {}, playlists: {} };
  }
}

async function saveState(dataFolder, state) {
  await writeFile(join(dataFolder, STATE_FILE), JSON.stringify(state));
}

// ---------- Aurral API ----------

class StopRun extends Error {}

async function aurral(api, path, { method = "GET", body } = {}) {
  if (!api) throw new Error("Turn on API access for this plugin on its page.");
  const response = await fetch(`${api.url}${path}`, {
    method,
    headers: { "X-Api-Key": api.key, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try {
    json = await response.json();
  } catch {}
  if (response.status === 429 || response.status === 503 || response.status === 401) {
    throw new StopRun(`Aurral answered ${response.status} for ${path}: ${json?.error || json?.message || ""}`);
  }
  return { status: response.status, ok: response.ok, json };
}

async function requestSong(api, song, albumTitle) {
  const r = await aurral(api, "/library/downloads/track", {
    method: "POST",
    body: {
      artistName: primaryArtist(song.artist) || song.artist,
      trackName: cleanTitle(song.title),
      albumName: albumTitle ? cleanAlbum(albumTitle) : undefined,
    },
  });
  if (!r.ok) throw new Error(r.json?.error || r.json?.message || `HTTP ${r.status}`);
  return r.json?.alreadyOwned ? "have" : "requested";
}

async function processAlbum(api, album, settings) {
  const minSongs = Math.max(1, Number(settings.minSongs) || 3);
  const preview = Boolean(settings.previewOnly);
  let match = null;
  if (album.title) {
    const q = `${primaryArtist(album.artist)} ${cleanAlbum(album.title)}`;
    const r = await aurral(api, `/search?scope=album&limit=10&q=${encodeURIComponent(q)}`);
    if (!r.ok) throw new Error(r.json?.error || `search answered ${r.status}`);
    match = pickAlbum(r.json?.items, album);
  }
  if (match && (match.inLibrary || (match.status && match.status !== "missing"))) {
    return { status: "have", mbid: match.id };
  }
  if (match && album.songs.length >= minSongs) {
    if (preview) return { status: "preview", how: "album", mbid: match.id, title: match.title };
    const r = await aurral(api, "/library/albums/request", {
      method: "POST",
      body: {
        albumMbid: match.id,
        albumName: match.title,
        artistMbid: match.artistMbid,
        artistName: match.artistName,
      },
    });
    if (!r.ok) throw new Error(r.json?.error || r.json?.message || `album request answered ${r.status}`);
    return { status: "requested", how: "album", mbid: match.id };
  }
  if (preview) return { status: "preview", how: "songs", songs: album.songs.length, matched: Boolean(match) };
  let requested = 0;
  for (const song of album.songs) {
    if ((await requestSong(api, song, album.title)) === "requested") requested++;
  }
  return { status: requested ? "requested" : "have", how: "songs", songs: requested };
}

function playlistUrl(id) {
  return `https://${PLAYLIST_HOST}/playlist/${encodeURIComponent(id)}`;
}

async function importPlaylist(api, playlist) {
  const r = await aurral(api, "/playlists/import", {
    method: "POST",
    body: {
      provider: `plugin:${PLUGIN_ID}`,
      externalId: playlistUrl(playlist.id),
      name: playlist.name,
      syncEnabled: true,
    },
  });
  if (!r.ok) throw new Error(r.json?.message || r.json?.error || `import answered ${r.status}`);
  return r.json?.playlist?.id || r.json?.id || true;
}

export async function runImport(input, { budgetMs = 8 * 60 * 1000 } = {}) {
  const { settings = {}, api, dataFolder } = input;
  const deadline = Date.now() + budgetMs;
  const preview = Boolean(settings.previewOnly);
  if (!settings.requestAlbums && !settings.importPlaylists && !preview) {
    return { message: "Nothing to do. Turn on Request albums or Import playlists." };
  }
  const library = await loadLibrary(input);
  const state = preview ? { albums: {}, playlists: {} } : await loadState(dataFolder);
  const counts = { requested: 0, have: 0, failed: 0, preview: 0, playlists: 0, left: 0 };
  let stopped = null;
  let processed = 0;

  if (settings.requestAlbums || preview) {
    const albums = groupAlbums(library.tracks, {
      minPlays: Number(settings.minPlays) || 0,
      lovedOnly: Boolean(settings.lovedOnly),
    });
    for (const album of albums) {
      const prior = state.albums[album.key];
      if (prior && (prior.status !== "error" || prior.tries >= MAX_TRIES)) continue;
      if (stopped || Date.now() > deadline) {
        counts.left++;
        continue;
      }
      try {
        const result = await processAlbum(api, album, settings);
        state.albums[album.key] = result;
        counts[result.status]++;
        console.log(`${result.status}: ${album.artist} - ${album.title || album.songs[0].title} (${result.how || "match"})`);
      } catch (error) {
        if (error instanceof StopRun) {
          stopped = error.message;
          counts.left++;
          continue;
        }
        state.albums[album.key] = { status: "error", tries: (prior?.tries || 0) + 1, error: String(error.message) };
        counts.failed++;
        console.log(`failed: ${album.artist} - ${album.title}: ${error.message}`);
      }
      if (!preview && ++processed % 10 === 0) await saveState(dataFolder, state);
    }
  }

  if (settings.importPlaylists && !preview && !stopped) {
    for (const playlist of library.playlists) {
      if (state.playlists[playlist.id]) continue;
      if (Date.now() > deadline) break;
      try {
        state.playlists[playlist.id] = await importPlaylist(api, playlist);
        counts.playlists++;
        console.log(`imported playlist: ${playlist.name} (${playlist.tracks.length} songs)`);
      } catch (error) {
        if (error instanceof StopRun) break;
        console.log(`playlist failed: ${playlist.name}: ${error.message}`);
      }
    }
  }

  if (!preview) await saveState(dataFolder, state);
  if (stopped) console.log(`stopped early: ${stopped}`);
  const parts = preview
    ? [`Preview: ${counts.preview} to request`, `${counts.have} already in Aurral`]
    : [`Requested ${counts.requested}`, `${counts.have} already in Aurral`];
  if (counts.failed) parts.push(`${counts.failed} not found`);
  if (counts.playlists) parts.push(`${counts.playlists} playlists imported`);
  if (counts.left) parts.push(`${counts.left} left for the next run`);
  return { message: parts.join(", ") + ".", counts };
}

// ---------- plugin ----------

export default {
  async test(input) {
    const library = await loadLibrary(input);
    const albums = groupAlbums(library.tracks, {
      minPlays: Number(input.settings?.minPlays) || 0,
      lovedOnly: Boolean(input.settings?.lovedOnly),
    });
    const state = await loadState(input.dataFolder);
    const done = albums.filter((a) => state.albums[a.key] && state.albums[a.key].status !== "error").length;
    const playlistsDone = library.playlists.filter((p) => state.playlists[p.id]).length;
    return {
      message:
        `Found ${library.tracks.length} songs on ${albums.length} albums and ${library.playlists.length} playlists. ` +
        `Done: ${done} albums, ${playlistsDone} playlists. It runs every 15 minutes while Request albums or Import playlists is on.`,
    };
  },

  async scheduled(input) {
    const result = await runImport(input);
    console.log(result.message);
  },

  importList: {
    async fetch(input) {
      const url = new URL(input.url);
      if (url.hostname !== PLAYLIST_HOST) {
        throw new Error("This plugin imports playlists from your exported Library.xml, not from public Apple Music links.");
      }
      const id = decodeURIComponent(url.pathname.replace(/^\/playlist\//, ""));
      const library = await loadLibrary(input);
      const playlist = library.playlists.find((p) => p.id === id || norm(p.name) === norm(id));
      if (!playlist) throw new Error(`No playlist ${id} in Library.xml. Export the library again if you added it recently.`);
      return {
        name: playlist.name,
        artworkUrl: null,
        tracks: playlist.tracks.slice(0, 5000).map((t) => ({
          artist: t.artist,
          title: t.title,
          album: t.album ? cleanAlbum(t.album) : null,
          durationMs: t.durationMs,
        })),
      };
    },
  },
};
