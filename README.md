# Aurral plugins

Plugins for [Aurral](https://docs.aurral.org) that cover what I missed after leaving Apple Music.

| Plugin | What it does |
| --- | --- |
| [Apple Music Library Import](apple-music-import/) | Reads the `Library.xml` the Music app exports, requests your albums and songs, and imports your playlists as synced Aurral playlists. |
| [Smart Playlists](smart-playlists/) | Keeps On Repeat, Recently Played, Top 50, Recently Added, Forgotten Favorites and one custom-rule playlist up to date every hour. |
| [Song Station](song-station/) | Adds **Start station** to songs and **Start artist radio** to artists: a playlist of top songs from that artist and similar artists. |

## Install

In Aurral, open **Settings > Plugins**, paste `https://github.com/shagunmistry/aurral-plugins`, and pick the plugins you want. Each one starts turned off. Turn it on, then fill in its settings.

All three use Aurral's API (shown as **Admin access** before install), because they create playlists and request music. None of them need an outside account, and none have dependencies, so there's nothing to build.
