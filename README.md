# photomaps

A Windows app that puts photos and videos on a map. Pick a disk, and photomaps copies its photos
and videos to the computer, sorted by year and month, and shows every one with a location where it
was taken. Everything stays on the computer: nothing is uploaded, and the disk is only read.

- **Import a disk**: choose the disk (DVD, USB stick, memory card or any folder), choose where the
  photos and where the videos should go, and press *Copy and show on the map*. Importing the same
  disk again only copies what is new; nothing is ever overwritten.
- A turning globe that dives to where the photos are, then the map opens as soon as the places are
  known. The rest (pictures, playable videos, place names, trips) keeps loading in the bottom-left corner.
- Photo pins and mosaic clusters, a full-screen viewer with slideshow and videos, a timeline,
  trips, a heatmap, *On this day*, stats, search, favourites and captions.
- **Updates**: the app gets exiftool and ffmpeg (the tools that read dates and places and make the
  pictures) by itself the first time, checks them against their makers' published checksums, and
  offers newer versions in Settings → Updates. It also says when a new photomaps is out.

## Using it (Windows 10 or 11)

1. Download `photomaps-<version>-portable.exe` and put it in a folder of its own, for example
   `Documents\photomaps`. There is nothing to install.
2. Double-click it. The first time, Windows may say *"Windows protected your PC"*, because the app
   is not signed: click **More info** → **Run anyway**.
3. The first import downloads the photo tools (about 120 MB, once), so be online.

photomaps keeps its own data in `photomaps-data\` next to the .exe: the map database, small copies
of the photos for the map, the tools, the settings and a log file (`photomaps.log`). Your photos
and videos stay where you copied them to (by default `Pictures\photomaps` and `Videos\photomaps`).
Moving the .exe? Move `photomaps-data\` with it. Deleting `photomaps-data\` starts the map over;
your photos and videos are not touched.

The map tiles come from the internet, so the map itself needs a connection; the photos do not.

### Dates and folders

With *Sort by year and month*, each photo goes into a folder like `2024\2024-07`. The date is
the first one of these that looks real:

1. the date the camera took the photo
2. the date a photo app (Photos, Lightroom) saved with it
3. the creation date, or for a video its media date (shown in this computer's time)
4. the GPS time
5. a date in the file name (`IMG_20240714_101010.jpg`, `PXL_...`, WhatsApp's `IMG-20240714-WA0001.jpg`,
   `Screenshot 2024-07-14 at 10.10.10.png`)
6. the file's own date, which is only a guess

Dates before 1990, in the future, or that cameras use when their clock was never set (1 January
1970, 1980, 2000 ...) are ignored. Without any date the photo goes to `No date`. The import notes
say how many photos were sorted by each rule.

### Duplicates

When copying a disk, a photo that is on the disk twice (also under another name) is copied once,
and a photo that is already in the destination under another name is not copied again. Two
different photos with the same name are both kept: the second one gets " (2)". The import notes
list the duplicates it found.

**Settings → Duplicates → Check for duplicates** looks through the photo and video folders for files
with exactly the same content and shows, for each, which copy is kept: one in a named folder
(`Normandie`) before one in a date folder, and the original name before `(2)`, `copy` or a random
name. Only after you confirm are the other copies moved to a `_photomaps-duplicates` folder inside
the same photo or video folder. Nothing is deleted: look through that folder, then delete it
yourself.

### A drive that goes away

If a photo folder is on a drive that is not connected when an import starts, nothing is changed.
If a drive is disconnected during an import (a NAS that drops off the network, a disk that is
unplugged), the import stops as soon as a file cannot be read and its folder is gone, and the map
is not changed. The hashes and file information found so far are kept, so the next import goes on
from there. *Import a disk* stops the same way when the disk or the destination goes away.

### Start over

**Settings → Start over** (*Clean up and start over…*) empties photomaps after you confirm: the map,
trips, favourites, captions, the list of files and their hashes, and the pictures made for the map.
A copy of the database goes to `photomaps-data\backup\` first. Your photos and videos, and the
folders in the settings, are not touched. *Import a disk* then opens, as on the first day.

### A new version

Settings → Updates → *Check for updates*. When there is a new photomaps, **Download it** opens the
release page. Close photomaps, and put the new .exe in place of the old one (same folder, so it
finds `photomaps-data\`). Favourites, captions and the map stay.

## For the developer

Needs Node.js 22.13 or newer (the app runs on the Node inside Electron 45).

```bash
npm install          # also copies the map libraries to public/vendor/
npm start            # run the app (on a Mac it uses Homebrew's exiftool and ffmpeg)
npm run serve        # or run it in a browser at http://localhost:8460/, data in data/
npm run dist         # build dist/photomaps-<version>-portable.exe for Windows (works on a Mac)
```

Making a release: raise `version` in `package.json`, run `npm run dist`, and attach the
`...-portable.exe` to a GitHub release tagged `v<version>`. The app's update check looks at the
latest release of this repository.

How it is put together:

| File | What it does |
| --- | --- |
| `main.js` | Electron: picks the data folder, starts the server on a free local port, opens the window |
| `preload.js` | the only things the page may ask of Windows: the folder picker, opening a folder, the release page |
| `lib/server.js` | the local server: page, JSON API (`lib/api.js`) and photo copies |
| `lib/copier.js` | *Import a disk*: copies the disk to the photo and video folders, skipping duplicates |
| `lib/dates.js` | when a photo or video was taken: the rules for the date folders and the map |
| `lib/dedupe.js` | Settings → Duplicates: finds exact copies and moves the extras aside |
| `lib/importer.js` | reads dates and places, makes the pictures, names places, finds trips |
| `lib/tools.js` | downloads and updates exiftool and ffmpeg on Windows |
| `lib/updates.js` | asks GitHub for the newest photomaps release |
| `public/` | the page: map (`js/photomap.js`), settings and loading (`js/library.js`), the globe (`js/globe.js`) |

The map code started from the photo map in [spuzzelsnest/_www](https://github.com/spuzzelsnest/_www).

Credits: maps by Esri; place names from GeoNames (CC BY 4.0); world outline from Natural Earth via
world-atlas; Leaflet, d3-geo and topojson-client; exiftool by Phil Harvey; ffmpeg builds by gyan.dev.
