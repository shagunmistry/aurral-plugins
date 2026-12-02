# Apple Music Import: load Library.xml from a link

## Intent
Aurral plugins can't take a browser upload (settings are text/password/number/boolean only; no custom pages or routes). The user hosts Aurral on Coolify and wants to avoid the one-time hassle of finding the container mount and SSH-copying `Library.xml`. Instead: paste a download link into a setting and let the plugin fetch the file itself.

## Goals
- New text setting **Library.xml link** (`xmlUrl`). The plugin downloads the file into its own data folder and imports from that copy.
- The existing **Library.xml path** setting and Library-folder default keep working exactly as today.
- Works with Dropbox and Nextcloud style direct links; no SSH or Coolify changes needed.

## Non-goals
- No upload UI, no extra web server or port.
- No special handling for iCloud or Google Drive links (clear error instead).
- Never deletes or modifies anything at the remote end.

## Anti-goals
- The link is a secret: never print it (or its query string) in logs or error messages. Log the host only.
- A bad or half-downloaded file must never replace a good copy.

## Approaches considered
- **A. Download link (chosen by the user).** Smallest change, no infrastructure.
- B. Paste XML into a setting: rejected, single-line field, files are tens of MB.
- C. Plugin-hosted upload page: rejected, plugins only run when called and can't host pages; would also need an exposed port.
- D. Mac-side push script: rejected, needs SSH setup, which is the hassle being avoided.

## Design (my calls, marked as such)
- **Source order:** `xmlPath` if set (explicit, unchanged) > `xmlUrl` > Library folder / data folder defaults (unchanged). *(my call: URL beats stale default files, path beats URL because it is the older explicit setting)*
- **Where it lands:** `<dataFolder>/downloaded-library.xml`, plus `source.json` remembering the link's hash and the ETag/Last-Modified. A separate filename avoids clashing with the existing `<dataFolder>/Library.xml` fallback.
- **When it downloads:** on Test and on each scheduled run, via `loadLibrary`. If the link is unchanged and a copy exists, send a conditional request (If-None-Match / If-Modified-Since); 304 reuses the copy. If the link changed, or the copy is missing, download. If the server gives no ETag/Last-Modified, only a changed link triggers a re-download. *(my call, so overwriting the same Dropbox file and re-exporting just works)*
- **Safety:** https only; follow redirects; Dropbox `dl=0` is rewritten to `dl=1`; stream to a temp file, cap at 500 MB, then rename into place; existing "isn't an Apple Music export" check still runs, and an HTML response (e.g. a login or share page) gets a clear "this link isn't a direct download" error. If a refresh fails and a previous copy exists for the *same* link, keep using it and log the failure; if the link changed, fail loudly. *(my call)*
- **Playlists:** `importList.fetch` goes through the same `loadLibrary`, so synced playlists use the downloaded copy.
- **Housekeeping:** README steps, manifest setting + help text, version 1.0.0 to 1.1.0.

## Left to the builder
Exact download helper structure, test approach (repo has `apple-music-import/test/Library.xml` and exported pure functions), and error wording.
