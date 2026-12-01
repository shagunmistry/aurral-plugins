# Smart Playlists

Auto-updating playlists, like the ones Apple Music builds for you. Turn on the ones you want:

| Playlist | Songs |
| --- | --- |
| On Repeat | Your 25 most played songs of the last 30 days (played at least twice) |
| Recently Played | The last 50 songs played |
| Top 50 | Most played since the plugin was turned on |
| Recently Added | The last 50 songs downloaded into your Library |
| Forgotten Favorites | Songs played 5 or more times but not in the last 60 days |

The plugin counts plays and downloads from the moment it's turned on, and refreshes the playlists every hour. Admins can also choose **Refresh smart playlists** from any playlist's menu. Set **Only count plays from this user** to make them personal on a shared server.

## Custom playlist

Give it a name and a rule made of `key=value` parts separated by `;`:

```
artist=Daft Punk, Justice; plays>=2; days=90; sort=plays; limit=50
```

| Key | Meaning |
| --- | --- |
| `artist`, `album`, `title` | Comma-separated; a song matches if its field contains any of them |
| `plays>=N`, `plays<=N` | Play count limits (within `days` when set) |
| `days=N` | Only plays (or downloads) from the last N days |
| `notPlayedDays=N` | Only songs not played in the last N days |
| `source=added` | Use downloads instead of plays |
| `sort` | `plays` (default), `recent`, `oldest` or `random` |
| `limit` | Up to 500, default 50 |
