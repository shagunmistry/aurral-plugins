// Smart Playlists for Aurral.
// Logs plays and downloads, then keeps a few auto-updating playlists in step
// with them every hour: On Repeat, Recently Played, Top 50, Recently Added,
// Forgotten Favorites, and one playlist from your own rule.

import { appendFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const DAY = 24 * 60 * 60 * 1000;

// ---------- logs ----------

async function append(dataFolder, file, entry) {
  await appendFile(join(dataFolder, file), JSON.stringify(entry) + "\n");
}

async function readLog(dataFolder, file) {
  let text = "";
  try {
    text = await readFile(join(dataFolder, file), "utf8");
  } catch {
    return [];
  }
  const out = [];
  for (const line of text.split("\n")) {
    if (!line) continue;
    try {
      out.push(JSON.parse(line));
    } catch {}
  }
  return out;
}

async function loadState(dataFolder) {
  try {
    return JSON.parse(await readFile(join(dataFolder, "state.json"), "utf8"));
  } catch {
    return { playlists: {} };
  }
}

async function saveState(dataFolder, state) {
  await writeFile(join(dataFolder, "state.json"), JSON.stringify(state));
}

// ---------- rules ----------

export function norm(s) {
  return String(s ?? "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const songKey = (e) => `${norm(e.artist)}|${norm(e.title)}`;

// Folds a list of play entries into one row per song.
export function tally(plays, since = 0) {
  const songs = new Map();
  for (const p of plays) {
    if (p.at < since) continue;
    const key = songKey(p);
    let s = songs.get(key);
    if (!s) {
      s = { ...p, plays: 0, first: p.at, last: p.at };
      songs.set(key, s);
    }
    s.plays++;
    if (p.at >= s.last) Object.assign(s, { ...p, plays: s.plays, first: s.first, last: p.at });
    if (p.at < s.first) s.first = p.at;
  }
  return [...songs.values()];
}

function newestFirst(entries) {
  const seen = new Set();
  const out = [];
  for (const e of [...entries].sort((a, b) => b.at - a.at)) {
    const key = songKey(e);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(e);
  }
  return out;
}

const byPlays = (a, b) => b.plays - a.plays || b.last - a.last;

// Parses "artist=Daft Punk, Justice; minPlays=2; days=90; sort=plays; limit=50".
export function parseRule(text) {
  const rule = { source: "plays", sort: "plays", limit: 50 };
  for (const part of String(text || "").split(";")) {
    const m = part.match(/^\s*([a-zA-Z]+)\s*(>=|<=|=|>|<)\s*(.+?)\s*$/);
    if (!m) continue;
    let [, key, op, value] = m;
    key = key.toLowerCase();
    if (key === "plays" && (op === ">=" || op === ">")) rule.minPlays = Number(value) + (op === ">" ? 1 : 0);
    else if (key === "plays" && (op === "<=" || op === "<")) rule.maxPlays = Number(value) - (op === "<" ? 1 : 0);
    else if (key === "minplays") rule.minPlays = Number(value);
    else if (key === "maxplays") rule.maxPlays = Number(value);
    else if (key === "days") rule.days = Number(value);
    else if (key === "notplayeddays") rule.notPlayedDays = Number(value);
    else if (key === "limit") rule.limit = Math.min(500, Math.max(1, Number(value) || 50));
    else if (key === "sort") rule.sort = value.toLowerCase();
    else if (key === "source") rule.source = value.toLowerCase() === "added" ? "added" : "plays";
    else if (key === "artist") rule.artists = value.split(",").map(norm).filter(Boolean);
    else if (key === "album") rule.albums = value.split(",").map(norm).filter(Boolean);
    else if (key === "title") rule.titles = value.split(",").map(norm).filter(Boolean);
  }
  return rule;
}

export function applyRule(rule, plays, downloads, now = Date.now()) {
  const since = rule.days ? now - rule.days * DAY : 0;
  let rows =
    rule.source === "added"
      ? newestFirst(downloads.filter((d) => d.at >= since))
      : tally(plays, since).map((s) => ({ ...s, last: s.last }));
  if (rule.source === "plays" && rule.notPlayedDays) {
    const lastEver = new Map(tally(plays).map((s) => [songKey(s), s.last]));
    rows = rows.filter((r) => lastEver.get(songKey(r)) < now - rule.notPlayedDays * DAY);
  }
  const has = (list, value) => !list || list.some((x) => norm(value).includes(x));
  rows = rows.filter(
    (r) =>
      has(rule.artists, r.artist) &&
      has(rule.albums, r.album) &&
      has(rule.titles, r.title) &&
      (rule.minPlays === undefined || (r.plays ?? 0) >= rule.minPlays) &&
      (rule.maxPlays === undefined || (r.plays ?? 0) <= rule.maxPlays),
  );
  if (rule.sort === "recent") rows.sort((a, b) => (b.last ?? b.at) - (a.last ?? a.at));
  else if (rule.sort === "oldest") rows.sort((a, b) => (a.last ?? a.at) - (b.last ?? b.at));
  else if (rule.sort === "random") rows.sort(() => Math.random() - 0.5);
  else if (rule.source === "plays") rows.sort(byPlays);
  return rows.slice(0, rule.limit);
}

export const PRESETS = {
  onRepeat: {
    name: "On Repeat",
    build: (plays, _d, now) => tally(plays, now - 30 * DAY).filter((s) => s.plays >= 2).sort(byPlays).slice(0, 25),
  },
  recentlyPlayed: {
    name: "Recently Played",
    build: (plays) => newestFirst(plays).slice(0, 50),
  },
  topAllTime: {
    name: "Top 50",
    build: (plays) => tally(plays).sort(byPlays).slice(0, 50),
  },
  recentlyAdded: {
    name: "Recently Added",
    build: (_p, downloads) => newestFirst(downloads).slice(0, 50),
  },
  forgotten: {
    name: "Forgotten Favorites",
    build: (plays, _d, now) =>
      tally(plays)
        .filter((s) => s.plays >= 5 && s.last < now - 60 * DAY)
        .sort(byPlays)
        .slice(0, 50),
  },
};

export function buildAll(settings, plays, downloads, now = Date.now()) {
  const user = String(settings.username || "").trim().toLowerCase();
  const mine = user ? plays.filter((p) => String(p.user || "").toLowerCase() === user) : plays;
  const lists = [];
  for (const [key, preset] of Object.entries(PRESETS)) {
    if (settings[key]) lists.push({ key, name: preset.name, songs: preset.build(mine, downloads, now) });
  }
  const customName = String(settings.customName || "").trim();
  if (customName && String(settings.customRule || "").trim()) {
    lists.push({ key: "custom", name: customName, songs: applyRule(parseRule(settings.customRule), mine, downloads, now) });
  }
  return lists;
}

// ---------- Aurral API ----------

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
  if (!response.ok) throw new Error(`Aurral answered ${response.status} for ${method} ${path}: ${json?.message || json?.error || ""}`);
  return json;
}

function toPlaylistTrack(s) {
  const track = { artistName: s.artist, trackName: s.title };
  if (s.album) track.albumName = s.album;
  if (s.durationMs) track.durationMs = s.durationMs;
  if (s.trackMbid) track.trackMbid = s.trackMbid;
  if (s.artistMbid) track.artistMbid = s.artistMbid;
  if (s.albumMbid) track.albumMbid = s.albumMbid;
  return track;
}

function hashTracks(tracks) {
  let h = 0;
  for (const c of JSON.stringify(tracks)) h = (h * 31 + c.codePointAt(0)) >>> 0;
  return h.toString(16);
}

// Aurral creates playlists in the background, so wait until it lists the new one.
async function waitForPlaylist(api, id) {
  for (let i = 0; i < 30; i++) {
    const status = await aurral(api, "/playlists/status");
    if ((status?.staticPlaylists || []).some((p) => p.id === id)) return;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`Aurral hasn't finished creating playlist ${id} yet. It will be filled on the next run.`);
}

export async function refresh({ settings = {}, api, dataFolder }) {
  const [plays, downloads, state] = await Promise.all([
    readLog(dataFolder, "plays.jsonl"),
    readLog(dataFolder, "downloads.jsonl"),
    loadState(dataFolder),
  ]);
  const lists = buildAll(settings, plays, downloads);
  if (!lists.length) return "No smart playlists are turned on.";
  const status = await aurral(api, "/playlists/status");
  const existing = new Set((status?.staticPlaylists || []).map((p) => p.id));
  const done = [];
  for (const list of lists) {
    if (!list.songs.length) {
      done.push(`${list.name}: nothing yet`);
      continue;
    }
    const tracks = list.songs.map(toPlaylistTrack);
    const hash = hashTracks(tracks);
    let saved = state.playlists[list.key];
    const pending = saved && !existing.has(saved.id) && saved.createdAt > Date.now() - 10 * 60 * 1000;
    if (pending) await waitForPlaylist(api, saved.id);
    else if (saved && !existing.has(saved.id)) saved = null;
    if (!saved) {
      const created = await aurral(api, "/playlists/static-playlists", { method: "POST", body: { name: list.name } });
      const id = created?.playlistId || created?.playlist?.id || created?.id;
      if (!id) throw new Error(`Aurral didn't return an id for the new playlist ${list.name}`);
      saved = { id, hash: null, name: list.name, createdAt: Date.now() };
      state.playlists[list.key] = saved;
      await saveState(dataFolder, state);
      await waitForPlaylist(api, id);
    }
    if (saved.hash !== hash) {
      await aurral(api, `/playlists/static-playlists/${saved.id}`, { method: "PUT", body: { tracks } });
      saved.hash = hash;
      done.push(`${list.name}: ${tracks.length} songs`);
    } else {
      done.push(`${list.name}: unchanged`);
    }
    saved.name = list.name;
    state.playlists[list.key] = saved;
    await saveState(dataFolder, state);
  }
  return done.join(". ") + ".";
}

// ---------- plugin ----------

export default {
  async test({ settings = {}, dataFolder }) {
    const plays = await readLog(dataFolder, "plays.jsonl");
    const downloads = await readLog(dataFolder, "downloads.jsonl");
    const lists = buildAll(settings, plays, downloads);
    const summary = lists.map((l) => `${l.name} (${l.songs.length})`).join(", ") || "none turned on";
    return { message: `Logged ${plays.length} plays and ${downloads.length} downloads. Playlists: ${summary}.` };
  },

  events: {
    async "track.played"({ dataFolder, user, track, playedAt }) {
      if (!track?.title || !track?.artist) return;
      await append(dataFolder, "plays.jsonl", {
        at: playedAt || Date.now(),
        user: user?.username || null,
        artist: track.artist,
        title: track.title,
        album: track.album || null,
        durationMs: track.durationMs || null,
        trackMbid: track.trackMbid || null,
        artistMbid: track.artistMbid || null,
        albumMbid: track.albumMbid || null,
      });
    },
    async "download.finished"({ dataFolder, track }) {
      if (!track?.title || !track?.artist) return;
      await append(dataFolder, "downloads.jsonl", {
        at: Date.now(),
        artist: track.artist,
        title: track.title,
        album: track.album || null,
        trackMbid: track.mbid || null,
      });
    },
  },

  async scheduled(input) {
    console.log(await refresh(input));
  },

  actions: {
    async refresh(input) {
      return { message: (await refresh(input)).slice(0, 480) };
    },
  },
};
