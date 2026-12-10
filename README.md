# Choir Rehearsal

Learn your part from the score. Open a piece of choral music, pick your part, and the app plays it
with the score scrolling along: your line louder, the others softer, or yourself left out so you can sing it.

![The app playing Elgar's "They are at rest", with the tenor part chosen and highlighted](docs/screenshot.jpg)

- Plays any MusicXML score (`.mxl` or `.musicxml`): every part becomes a track.
- **My part:** mine louder, without me, mine only, or me on the left and the others on the right.
- A mixer with mute, solo and volume for each part.
- Tempo from 40% to 150%, a metronome that follows time signatures and tempo changes, and six sounds
  (piano, organ, choir "aah", voice "ooh", flute, clarinet).
- Click any bar to start from there.
- Works on phones. Each singer's part and settings stay in their own browser: no accounts, nothing stored on a server.
- A shared staff whose name lists several voices (for example "Sopran Alt") is split into separate lines by pitch.

It is plain JavaScript in the browser, with
[OpenSheetMusicDisplay](https://github.com/opensheetmusicdisplay/opensheetmusicdisplay) for the score and
[WebAudioFont](https://github.com/surikov/webaudiofont) for the sound. No build step and no npm install.

## Run it on your computer

You need [Node.js](https://nodejs.org) 18 or later.

```
git clone https://github.com/myksmith/choir-rehearsal.git
cd choir-rehearsal
node server.js
```

Then open http://localhost:8137. Two demo pieces are included (see [music/SOURCES.md](music/SOURCES.md)).

Without Node, any static web server works once the song list is written:

```
python3 songlist.py
python3 -m http.server 8137
```

(Opening `index.html` straight from disk doesn't work: browsers block loading the scores from files.)

## Add your own pieces

1. Put `.mxl` or `.musicxml` files in `music/`. The file name is the title.
2. Optional: set the order and display titles in `music/order.txt`, one file name per line, with a title after ` | `:
   ```
   Elgar - They are at rest.mxl
   Tomkins - O sing unto the Lord a new song.mxl | O sing unto the Lord (Tomkins)
   ```
   Pieces not listed come after, sorted by file name.
3. Reload the page. (`node server.js` reads the folder each time; with a static server, run `python3 songlist.py` again.)

Keep a piece's file name when you replace it: singers' chosen parts are remembered by file name.

Good sources of choral scores in MusicXML: [CPDL](https://www.cpdl.org) and [IMSLP](https://imslp.org).
Check each edition's licence before you share it.

### If a piece sounds wrong
- **No tempo in the file:** the app plays at crotchet = 90. Add `<sound tempo="60"/>` in bar 1 of the first part.
- **Odd slow-downs:** files converted from MIDI often carry hidden `<sound tempo>` changes with no printed marking. Remove them.

## Run it in Docker

```
docker compose up -d --build
```

The app is on port 8137 and serves the scores in `./music`, so you can add pieces without rebuilding.

## Put it on the web

The app is static files, so any web host works. Run `python3 songlist.py` first, then publish the folder.

**Cloudflare Pages:** connect the repository, set the build command to `python3 songlist.py` and the output
directory to `/`. Every push redeploys. To keep it to your choir, put it behind
[Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/policies/access/) with your singers' emails.

Only share scores you are allowed to share.

### Optional: anonymous usage log (Cloudflare only)
`functions/api/event.js` is a Pages Function that logs which pieces and parts get rehearsed to a
[D1](https://developers.cloudflare.com/d1/) database. Nothing else is needed to use the app without it: where
`api/event` doesn't exist, the app stops sending after the first try.

- **What:** `open` (piece opened), `part` (part chosen), `play` (mode, tempo, metronome, starting bar) and `listen`
  (seconds played), each with a random device ID made by the browser. No names, emails or IP addresses.
- **Set up:** create a D1 database, run `functions/schema.sql` in its console, and bind it to the Pages project as `DB`.
  The schema file also has some handy queries.
- **Opt-out:** "Don't count me" at the bottom of the song list deletes the device ID and stops sending.
  Tell your singers about the log.

## Known limits
- Repeats and voltas are not followed: it plays straight through as written.
- Only "partwise" MusicXML (what MuseScore, Sibelius, Finale and Dorico export).

## Plans
- Playlists: several per install, with archiving, so singers land on the current one.
- An admin page to upload pieces and build playlists, with the demo set installed on first start.
- Loop a passage, follow repeats, and an installable offline version for phones.

## Licence
The app is free software under the [GNU General Public License v3.0](LICENSE).
The libraries and sounds in `vendor/` keep their own licences: see [vendor/README.md](vendor/README.md).
The demo scores keep their editors' licences: see [music/SOURCES.md](music/SOURCES.md).

Made by [Michael Smith](https://michaeldavidsmith.com).
