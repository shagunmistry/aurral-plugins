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
