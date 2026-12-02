# Apple Music Library Import

Moves your Apple Music library into Aurral.

1. On a Mac, open the Music app and choose **File > Library > Export Library**. Save it as `Library.xml`.
2. Copy `Library.xml` into your Aurral Library folder (or set **Library.xml path** to wherever you put it).
3. Turn the plugin on and press **Test**. It tells you how many songs, albums and playlists it found.
4. Optionally turn on **Preview only** first and check the plugin log to see what it would request.
5. Turn on **Request albums** and/or **Import playlists**.

Every 15 minutes it works through a batch, so a big library takes a few runs. It remembers what it already did, so re-exporting `Library.xml` later only picks up what's new.

- **Albums:** each album is matched on MusicBrainz through Aurral's search. Albums where you saved at least **Songs needed to request a whole album** songs (default 3) are requested whole. For the rest, only the songs you saved are requested. Apple's ` - Single`, ` - EP` and edition notes like `(Deluxe Edition)` are ignored when matching.
- **Playlists:** each playlist becomes a synced Aurral playlist. When Aurral syncs it, the plugin reads the latest `Library.xml`, so re-exporting updates them. Apple's built-in lists (Library, Music, Purchased and so on), folders and empty playlists are skipped.
- **Filters:** **Only songs played at least this many times** and **Only loved songs** narrow what gets requested. Podcasts, videos, audiobooks and disliked songs are always skipped.

Songs that only exist in Apple Music's catalogue still import, because the export lists them with their names.

## Using a link instead

If copying the file onto your Aurral server is awkward, give the plugin a link and it downloads the file itself.

1. Export `Library.xml` from the Music app as above.
2. Upload it to Dropbox or Nextcloud and create a share link.
3. Paste the link into **Library.xml link** and leave **Library.xml path** empty.
4. Press **Test**. It downloads the file and tells you what it found.

- **Dropbox:** paste the normal share link. The plugin turns it into a direct download for you.
- **Nextcloud:** add `/download` to the end of the share link, so it downloads the file instead of opening the share page.
- **Other hosts:** the link must download the file itself, over `https`. iCloud Drive and Google Drive share links open a web page instead, so they don't work.
- **Keep it private:** anyone with the link can download your library. The plugin only ever logs the link's host, never the full link.
- **Updating:** export again over the same file in Dropbox or Nextcloud. The plugin checks the link each time it reads the library and downloads the new copy when the host reports a change. If the host sends no change information (no ETag or Last-Modified), a re-export at the same link isn't picked up: paste the link again after changing it, or use a new link. If the host is unreachable, it keeps using the copy it already has.
- **Removing the link:** once **Test** has worked, you can clear **Library.xml link**. The plugin keeps using the copy it downloaded until you paste a new link or put a `Library.xml` where the plugin looks (your Library folder or the plugin's data folder), which takes priority.
- **Which file wins:** **Library.xml path** if set, then **Library.xml link**, then `Library.xml` in your Library folder or the plugin's data folder, then the copy downloaded from a link earlier.
