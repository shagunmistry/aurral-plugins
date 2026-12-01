// Song Station for Aurral.
// "Start station" on a song or artist builds a radio-style playlist from that
// artist's top songs and the top songs of similar artists, using Aurral's own
// artist data, so it needs no outside account. Aurral then downloads any songs
// you don't have yet.

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export function norm(s) {
  return String(s ?? "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function primaryArtist(artist) {
  return String(artist ?? "")
    .split(/\s*(?:,|&|\bfeat\.?|\bft\.?|\bwith\b)\s{0,}/i)[0]
    .trim();
}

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

async function findArtist(api, name) {
  const wanted = primaryArtist(name) || name;
  const r = await aurral(api, `/search?scope=artist&limit=5&q=${encodeURIComponent(wanted)}`);
  const items = r?.items || [];
  return items.find((a) => norm(a.name) === norm(wanted)) || items.find((a) => norm(a.name) === norm(name)) || null;
}

async function topTracks(api, mbid, name) {
  try {
    const r = await aurral(api, `/artists/${mbid}/preview`);
    return (r?.tracks || []).map((t) => ({
      artist: name,
      title: t.title,
      album: t.album || null,
      durationMs: t.duration_ms || null,
      trackMbid: t.trackMbid || null,
      albumMbid: t.albumMbid || null,
      artistMbid: mbid,
    }));
  } catch (error) {
    console.log(`no top songs for ${name}: ${error.message}`);
    return [];
  }
}

async function similarArtists(api, mbid) {
  try {
    const r = await aurral(api, `/artists/${mbid}/similar`);
    return r?.artists || [];
  } catch (error) {
    console.log(`no similar artists for ${mbid}: ${error.message}`);
    return [];
  }
}

function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Takes songs from each artist in turn, more from closer matches, never the
// same artist twice in a row while others remain.
export function mixStation(seedSongs, pools, size) {
  const out = [];
  const seen = new Set();
  const add = (song) => {
    // Remixes and alternate mixes count as the same song; skip untitled tracks.
    if (/^\s*\[.*\]\s*$/.test(song.title)) return false;
    const key = `${norm(song.artist)}|${norm(String(song.title).replace(/\s*[([].*?[)\]]/g, ""))}`;
    if (seen.has(key) || out.length >= size) return false;
    seen.add(key);
    out.push(song);
    return true;
  };
  seedSongs.forEach(add);
  const queues = pools
    .filter((p) => p.songs.length)
    .map((p) => ({
      ...p,
      // Original versions before remixes and live takes.
      songs: shuffle(p.songs.slice(0, Math.max(2, Math.round(p.share)))).sort(
        (a, b) => /[([]|remix|live/i.test(a.title) - /[([]|remix|live/i.test(b.title),
      ),
    }));
  let last = out.length ? norm(out[out.length - 1].artist) : null;
  while (out.length < size && queues.some((q) => q.songs.length)) {
    let progressed = false;
    for (const q of shuffle(queues)) {
      if (out.length >= size) break;
      if (!q.songs.length) continue;
      if (norm(q.name) === last && queues.filter((x) => x.songs.length).length > 1) continue;
      const song = q.songs.shift();
      if (add(song)) {
        last = norm(song.artist);
        progressed = true;
      }
    }
    if (!progressed) break;
  }
  return out;
}

async function loadState(dataFolder) {
  try {
    return JSON.parse(await readFile(join(dataFolder, "state.json"), "utf8"));
  } catch {
    return { stations: {} };
  }
}

async function waitForPlaylist(api, id) {
  for (let i = 0; i < 30; i++) {
    const status = await aurral(api, "/playlists/status");
    if ((status?.staticPlaylists || []).some((p) => p.id === id)) return;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error("Aurral is still creating the playlist. Try again in a minute.");
}

async function savePlaylist(api, dataFolder, name, songs) {
  const state = await loadState(dataFolder);
  const status = await aurral(api, "/playlists/status");
  let id = state.stations[name];
  if (!id || !(status?.staticPlaylists || []).some((p) => p.id === id)) {
    const created = await aurral(api, "/playlists/static-playlists", { method: "POST", body: { name } });
    id = created?.playlistId || created?.playlist?.id || created?.id;
    if (!id) throw new Error("Aurral didn't return an id for the new playlist.");
    state.stations[name] = id;
    await writeFile(join(dataFolder, "state.json"), JSON.stringify(state));
    await waitForPlaylist(api, id);
  }
  const tracks = songs.map((s) => {
    const t = { artistName: s.artist, trackName: s.title };
    if (s.album) t.albumName = s.album;
    if (s.durationMs) t.durationMs = s.durationMs;
    if (s.trackMbid) t.trackMbid = s.trackMbid;
    if (s.artistMbid) t.artistMbid = s.artistMbid;
    if (s.albumMbid) t.albumMbid = s.albumMbid;
    return t;
  });
  await aurral(api, `/playlists/static-playlists/${id}`, { method: "PUT", body: { tracks } });
  return id;
}

// seeds: [{ artist, mbid?, title? }]
export async function buildStation({ api, settings = {}, dataFolder }, seeds, name) {
  const size = Math.min(100, Math.max(10, Number(settings.size) || 40));
  const seedShare = settings.moreFromSeed ? 0.3 : 0.1;
  const resolved = [];
  for (const seed of seeds.slice(0, 5)) {
    const mbid = seed.mbid || (await findArtist(api, seed.artist))?.id;
    if (!mbid) {
      console.log(`couldn't find ${seed.artist} on MusicBrainz`);
      continue;
    }
    resolved.push({ ...seed, mbid });
  }
  if (!resolved.length) throw new Error(`Couldn't find ${seeds.map((s) => s.artist).join(", ")} on MusicBrainz.`);

  // Similar artists across all seeds, closest first.
  const similar = new Map();
  for (const seed of resolved) {
    for (const a of await similarArtists(api, seed.mbid)) {
      if (resolved.some((s) => s.mbid === a.id)) continue;
      const prev = similar.get(a.id);
      similar.set(a.id, { id: a.id, name: a.name, match: Math.max(prev?.match || 0, a.match || 0) });
    }
  }
  const neighbours = [...similar.values()].sort((a, b) => b.match - a.match).slice(0, 15);
  if (!neighbours.length) console.log("no similar artists found, using the seed artists only");

  const [seedTops, neighbourTops] = await Promise.all([
    Promise.all(resolved.map((s) => topTracks(api, s.mbid, s.artist))),
    Promise.all(neighbours.map((a) => topTracks(api, a.id, a.name))),
  ]);

  // The seed song itself plays first, when there is one.
  const seedSongs = [];
  resolved.forEach((seed, i) => {
    if (!seed.title) return;
    const fromTop = seedTops[i].find((t) => norm(t.title) === norm(seed.title));
    seedSongs.push(fromTop || { artist: seed.artist, title: seed.title, album: seed.album || null, durationMs: seed.durationMs || null, trackMbid: seed.trackMbid || null, artistMbid: seed.mbid });
  });

  const totalMatch = neighbours.reduce((sum, a) => sum + (a.match || 1), 0) || 1;
  const pools = [
    ...resolved.map((s, i) => ({ name: s.artist, songs: seedTops[i], share: (size * seedShare) / resolved.length + 1 })),
    ...neighbours.map((a, i) => ({
      name: a.name,
      songs: neighbourTops[i],
      share: neighbours.length ? ((size * (1 - seedShare)) * (a.match || 1)) / totalMatch + 1 : 0,
    })),
  ];
  const songs = mixStation(seedSongs, pools, size);
  if (!songs.length) throw new Error("Aurral had no songs for this station.");
  await savePlaylist(api, dataFolder, name, songs);
  const artists = new Set(songs.map((s) => norm(s.artist))).size;
  return { message: `${name} is ready: ${songs.length} songs from ${artists} artists. Aurral will download any you don't have.` };
}

export default {
  async test({ api }) {
    const r = await aurral(api, "/playlists/status");
    return { message: `Connected to Aurral. You have ${(r?.staticPlaylists || []).length} playlists.` };
  },

  actions: {
    async songStation(input) {
      const tracks = (input.tracks || []).filter((t) => t.artist && t.title);
      if (!tracks.length) throw new Error("Pick a song with an artist and title.");
      const seeds = tracks.map((t) => ({
        artist: t.artist,
        title: t.title,
        album: t.album,
        durationMs: t.durationMs,
        trackMbid: t.mbid,
      }));
      const name = tracks.length === 1 ? `${tracks[0].title} Station` : `${tracks[0].title} Mix Station`;
      return buildStation(input, seeds, name);
    },

    async artistStation(input) {
      const artist = input.artist;
      if (!artist?.name) throw new Error("Pick an artist.");
      return buildStation(input, [{ artist: artist.name, mbid: artist.mbid || null }], `${artist.name} Radio`);
    },
  },
};
