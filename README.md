# photomaps

A map of your own photos and videos. Every photo or video that has a location shows up where it
was taken. It runs on your own computer: your photos are not uploaded anywhere, and your files are
only read, never changed. (Only if you turn on *Move videos and photos to their own folder* does it
move files, and Settings → Duplicates moves extra copies aside, only after you confirm.) The map
libraries are in `public/vendor/` and the hashing code in `lib/vendor/`, so nothing is loaded from a
CDN; only the map tiles come from the internet.

photomaps comes two ways, from the same code:

- **The Windows app**: one `.exe`, nothing to install. It fetches its own photo tools and says
  when a new version is out. Start here on Windows.
- **The server**, for a Mac, Linux or a NAS: `node server.js`, opened in your browser, also from
  a phone at home if you like. Your folders can be on a NAS.

What it does:

- **Import a disk**: copies the photos and videos of a disk, USB stick or memory card to your
  photo and video folders, sorted by year and month, then puts them on the map
- Or choose the folders that already hold your photos and videos
- Photo pins and mosaic clusters (click a cluster to zoom in, or to open it when the photos share one spot)
- Full-screen viewer with filmstrip, slideshow, playable videos, keyboard (← → space Esc) and swipe
- Timeline with a photo histogram: drag both ends, or press play to move through the years
- Trips found automatically (days away from that year's home), with the route drawn on the map,
  and trips you mark yourself with `#trip` in a folder name (for photos without GPS)
- Heatmap, On this day, Stats (countries, years, places), and search on place, folder, date or camera
- Favourites and captions: star a photo (button or F) and write a caption in the viewer
- Settings screen to choose your folders, and a loading screen that shows the progress. Once the
  places are known the map opens with dots where the new photos are, and loading goes on in the
  bottom-left corner
- A turning globe at the start that dives to where your photos are (click or press a key to skip it)
- Dark, street and satellite maps; works on a phone

## The Windows app (Windows 10 or 11)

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

### A new version

Settings → Updates → *Check for updates*. When there is a new photomaps, **Download it** opens the
release page. Close photomaps, and put the new .exe in place of the old one (same folder, so it
finds `photomaps-data\`). Favourites, captions and the map stay.

## The server (macOS, Linux, a NAS)

Download the app ([zip](https://github.com/spuzzelsnest/photomaps/archive/refs/heads/main.zip), or
`git clone https://github.com/spuzzelsnest/photomaps.git`), then run the installer for your system:

| System | Run |
| --- | --- |
| **Windows** 10 or 11 | Double-click `install.cmd` (or use the Windows app above) |
| **macOS** | In Terminal, in the app folder: `./install.sh` |
| **Linux** | In a terminal, in the app folder: `./install.sh` |

The installer asks before it changes anything, and then:

1. **Node.js** 22.13 or newer: uses the one you have, or installs it (winget on Windows, Homebrew
   on a Mac), or downloads the official build from nodejs.org into `runtime/` in the app folder,
   checked against its checksum. That last way needs no admin rights.
2. **exiftool and ffmpeg**: installs them with winget, Homebrew, apt, dnf, pacman or zypper.
3. **Settings**: makes `.env` (only this computer, port 8450).
4. **Start**: runs photomaps in the background and again every time you log in (a scheduled
   task on Windows, launchd on a Mac, a systemd user service on Linux), and opens it in your browser.

Add `--yes` (`-Yes` on Windows) to answer yes to everything. Run the installer again at any time;
it keeps what is already there.

Then open <http://localhost:8450/>. The first time, the app asks for your photo and video folders.
Pick them, press **Save and load photos**, and the loading screen stays up until everything is
on the map. The first load of a big library takes a while (on a network drive, think hours for
tens of thousands of files); later loads only read what is new or changed.

Press the ⚙ button to change folders or load again after adding photos.
`npm run import` does the same from the command line, with the folders from `.env`.

### Start, stop, restart

| | Windows | macOS | Linux |
| --- | --- | --- | --- |
| Run it in a window instead | `start.cmd` | `./start.sh` | `./start.sh` |
| Restart (after changing sharing or port) | `Stop-ScheduledTask 'Photo map'; Start-ScheduledTask 'Photo map'` (PowerShell) | `launchctl kickstart -k gui/$(id -u)/com.github.spuzzelsnest.photomap` | `systemctl --user restart photomap` |
| Log | run `start.cmd` to see it | `data/server.log` | `journalctl --user -u photomap` |
| Stop the automatic start | `install.cmd -Uninstall` | `./install.sh --uninstall` | `./install.sh --uninstall` |

Uninstalling the automatic start keeps your settings and `data/`; delete the app folder to remove
everything.

Notes per system:

- **macOS**: the first time the background server reads a folder in Pictures, on the Desktop, or on
  an external or network drive, macOS may ask to allow "node" access. If photos are not found,
  allow it in System Settings → Privacy & Security → Files and Folders (or Full Disk Access).
- **Linux**: the service runs while you are logged in. To keep it running after you log out:
  `sudo loginctl enable-linger $USER`. Fedora's `ffmpeg-free` cannot read every video; the full
  ffmpeg comes from RPM Fusion.
- **Windows and Linux**: pictures are made with ffmpeg. iPhone HEIC photos need a recent ffmpeg (7 or newer).
- **Network drives**: use the path the computer sees, e.g. `/Volumes/Photos` (Mac),
  `/mnt/nas/photos` (Linux) or `\\NAS\photos` (Windows). Folder names with a comma cannot be used.

### Settings (`.env`)

The settings screen writes them to `.env` (ignored by git). You can also edit it by hand; see
`.env.example`. A variable set in your shell wins over the file.

| Setting | What it does |
| --- | --- |
| `PHOTOS_DIR` | Folder(s) with your photos; folders inside them too. Several: separate with a comma. `~` is your home folder. |
| `VIDEOS_DIR` | Folder(s) with your videos, the same way. |
| `VIDEO_COPIES` | `1`: make a copy of each video that plays in every browser (slow the first time). `0`: don't. |
| `SORT_MEDIA` | `1`: move a video found in a photo folder to the same subfolder of the video folder (`pix/2026/Munchen/a.mov` → `vids/2026/Munchen/a.mov`), and a photo in a video folder to the photo folder. `0` (default): don't. |
| `TRIP_FOLDERS` | Disk(s) or folder(s) with folders marked `#trip`, such as the NAS your library was copied from by year and month (see *Trips from folder names*). |
| `HOST` | `127.0.0.1` (default): only this computer. `0.0.0.0`: everyone on your home network. |
| `PORT` | The server's port (default 8450). |
| `HTTPS_KEY_PASSPHRASE` | Only if you gave the certificate key a passphrase. |

Changing `HOST` or `PORT` needs a restart of the server.

To update the server: `git pull` in the app folder, then restart it. Settings → Updates says when
a new version is out.

### Sharing on your home network, and HTTPS

The app has no login. By default it only answers on this computer (`HOST=127.0.0.1`). To open it
on your phone, switch on **Share on my home network** in the settings (or `HOST=0.0.0.0`) and
restart. Only do that on a network you trust: anyone on it can see your photos, and star and
caption them. Settings and loading can only be changed from the computer that runs the app.

For HTTPS, make a self-signed certificate and restart:

```bash
npm run cert                                         # localhost only
CERT_HOSTS="mymac.local,192.168.1.10" npm run cert   # also for your network name or IP
```

The server uses HTTPS whenever `cert/` holds a certificate. Your browser warns about a
self-signed certificate until you trust it (on a Mac: open `cert/https.crt` in Keychain Access
and set it to Always Trust).

## How it works

### Import a disk

*＋ Import a disk* (top of the side panel, or Settings → From a disk) copies the photos and videos
from a disk, USB stick or memory card (on a Mac under `/Volumes`, on Linux under `/media` or `/mnt`)
to your photo and video folders, and then loads them onto the map. The disk is only read.

- **Sort by year and month** (on by default): each photo goes into a folder like `2024/2024-07`,
  by the same date rules as the map (below); a file with no date at all, not even a file date,
  goes to `No date`. Off: the folders are kept as they are on the disk, under the disk's name.
- By default it copies to your first photo and video folder; *Change…* picks other ones, which
  are then added to the map's folders. The choice is remembered (`PHOTO_DEST`, `VIDEO_DEST`, `BY_DATE`).
- Nothing is overwritten. A photo that is already there (same name and content) is skipped, so
  importing the same disk again only copies what is new. A different photo with the same name gets " (2)".
- A photo that is on the disk twice is copied once, and one that is already in your folders under
  another name is not copied again; the notes list them.

### Dates and folders

With *Sort by year and month*, each photo goes into a folder like `2024\2024-07`. The date is
the first one of these that looks real:

1. the date the camera took the photo
2. the date a photo app (Photos, Lightroom) saved with it
3. the creation date, or for a video its media date (shown in this computer's time)
4. the GPS time
5. a date in the file name (`IMG_20240714_101010.jpg`, `PXL_...`, WhatsApp's `IMG-20240714-WA0001.jpg`,
   `Screenshot 2024-07-14 at 10.10.10.png`)
6. a year, and maybe a month, in the name of a folder it is in on the disk (`1995`, `1995-07 zee`,
   `Kerst 1987`, `juli 1992 Spanje`)
7. the month, or year, that most (80%) of the other photos in the same folder have
8. the file's own date, which is only a guess

A date inside the file without a camera make or model that is later than the year in its folder
name looks like a scan date (a 1987 print scanned in 2026): then the folder's year wins.
A year without a month goes to a folder like `1987\1987-00`. Dates before 1900, in the future, or
that cameras use when their clock was never set (1 January 1970, 1980, 2000 ...) are ignored.
Without any date the photo goes to `No date`. The import notes say how many photos were sorted by
each rule.

### What happens when photos load

1. The folders are searched for photos and videos (`.jpg .heic .png .tif .webp .mov .mp4 .m4v .mpg ...`).
   Hidden folders, Synology `@eaDir` thumbnails, recycle bins and `_photomaps-duplicates` are skipped.
   With `SORT_MEDIA=1`, videos in a photo folder and photos in a video folder are moved to the
   same subfolder of the other folder (the first photo folder goes with the first video folder).
   A file is never overwritten: if the new place is taken it stays where it is. A video with a
   photo of the same name next to it (an iPhone Live Photo) stays with its photo. Across drives
   the file is copied, checked by its hash, and only then removed. Every move is listed in
   `data/moves.tsv`, and the database follows the file, so it is not read again.
2. exiftool reads the date, location and camera, only of files that are new or changed.
   The date is the first one of these that looks real: the date the camera took it, the date a
   photo app (Photos, Lightroom) saved with it, the creation date (for a video its media date,
   in this computer's time rather than UTC), the GPS time, then a date in the file name
   (`IMG_20240714_101010.jpg`, `PXL_...`, WhatsApp's `IMG-20240714-WA0001.jpg`, `Screenshot 2024-07-14 at ...`).
   Dates before 1900, in the future, or that cameras use when their clock was never set
   (1 January 1970, 1980, 2000 ...) are ignored. When these rules change, the next import reads
   the dates of the photos on the map once more ("Reading the dates again"); no pictures are made again.
3. Every file gets a content hash (BLAKE2b, 20 bytes), once; after that only new or changed
   files are hashed. On a big library the first time this reads every file, so it takes a while.
   With "Import a disk" each file is hashed while it is copied, so it is not read a second time.
4. Each new photo gets a web-sized copy and a thumbnail; videos get a poster frame, and with
   `VIDEO_COPIES=1` a playable MP4. The copies keep no metadata except orientation.
5. Places are named offline from the GeoNames city list (CC BY 4.0, about 3 MB), which is
   downloaded once from download.geonames.org. Homes and trips are worked out again.
6. Everything is saved to the database in one go. Stop halfway, and the map stays as it was.

The map always matches your folders: a photo that is deleted, or whose folder you take out of
the settings, leaves the map, and its web copy is deleted. If a folder is missing because its drive
is not connected (its parent folder is gone too), nothing is changed. A folder that was deleted
(its parent is still there) is left out, and its photos leave the map.
If a drive is disconnected during an import (a NAS that drops off the network, a disk that is
unplugged), the import stops as soon as a file cannot be read and its folder is gone, and the map
is not changed. The hashes and file information found so far are kept, so the next import goes on
from there. "Import a disk" stops the same way when the disk or the destination goes away.
If an import puts nothing on the map, the map says why (no location in the photos, or files that
could not be read).

The content hash keeps the map right when files move:

- **Moved or renamed**: a file at a new path with the same hash as one that is gone is the same
  photo. It keeps its place on the map, its favourite and its caption; only its folder changes.
- **Exact copies**: files with the same hash show once on the map. `npm run duplicates` prints
  them all (`--tsv` for other tools). Settings → Duplicates → *Check for duplicates* lists them with
  the copy that is kept: half of a Live Photo, then one in a named folder (`Barcelona`) before one in a date folder (`2026`, `2010-unknown-month`) or a folder for copies (`dubbels`, `_Outs`),
  and the original name before `(2)`, `copy` or a random name like `2AC1BD1E-....MP4`. Only after
  you confirm are the other copies moved to a `_photomaps-duplicates` folder inside the same photo
  or video folder. Each one is hashed again first, with the copy that is kept, and only moved
  when the two are still exactly the same. Moves go into `data/moves.tsv`. Nothing is deleted:
  look through that folder, then delete it yourself.
- Copies that are not exact (re-saved, resized) but have the same name, time and place also show once.

Already have BLAKE2b hashes of your files (for example from photoSort: `rel path<TAB>size<TAB>hash`)?
Load them before the first import, so those files are not read again:

```bash
npm run import-hashes -- hashes.tsv /Volumes/Photos
```

A hash from the list is only used for a file with exactly the same path and size.

Files named `.jpeg` or `.mpeg`? This gives them the usual `.jpg` and `.mpg` (the case is kept:
`IMG_1.JPEG` -> `IMG_1.JPG`). Without `--apply` it only lists them. A name that is already taken
is left alone, renames go into `data/moves.tsv`, and the database follows, so nothing is read again:

```bash
npm run short-extensions
npm run short-extensions -- --apply
```

### Trips from folder names

Photos without GPS never make a trip by themselves. To make one, put `#trip` in the name of the
folder that holds the trip's photos (at the start, the end, anywhere):

| Folder | Trip | Pin |
| --- | --- | --- |
| `Munchen #trip` or `#trip Munchen` | Munchen | München (the name is looked up) |
| `26-09_Barcelona - work trip #trip` | 26-09_Barcelona - work trip | Barcelona (a part of the name) |
| `Verlof Engeland #trip=Canterbury` | Verlof Engeland | Canterbury |
| `Rondreis #trip=48.137,11.575` | Rondreis | these coordinates |

Every photo and video in the folder, and in the folders inside it, belongs to the trip. Those without
GPS get a pin at the trip's place, shown with a dashed ring and "(trip folder)" next to the place;
those with GPS keep their own place. Nothing is written into the files: remove `#trip` from the name
and the next load takes the trip and its pins away again. Places are looked up offline in the GeoNames
city list (the whole name, then its parts, then its words; the biggest city of that name). When no
place is found the trip is still listed, without a pin, and the import notes say so.

The `#trip` folders count in the photo and video folders themselves, and on the disks in
**Settings → Trips from folder names** (`TRIP_FOLDERS`). The second is for a library that was copied
with *Sort by year and month*, where the folder names are gone: add the disk it came from (a NAS,
for instance), and the copies are found by name, size and modified date. Only the files inside
`#trip` folders on that disk are looked at. A disk you import with *Import a disk* is added by itself
when it has `#trip` folders. When such a disk cannot be reached, what was found there last time is used.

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

**Settings → Start over** (*Clean up and start over…*) empties photomaps: the map, trips,
favourites, captions, the list of files and their hashes, and the pictures made for the map. It
says how many photos and videos that is, and only goes ahead when you type `start over`. A copy of
the database goes to the `backup` folder in the data folder first (`data/backup/` for the server,
`photomaps-data\backup\` for the Windows app). Your photos and videos, and the folders in the
settings, are not touched. When photomaps is already empty there is nothing to start over.

**Undo**: Settings → Start over → *Restore…* puts the last backup with photos in it back: the map,
favourites and captions as they were. What is in photomaps at that moment is backed up first
(`photomap-before-restore-…`). Then the photos are loaded, to make the pictures for the map again.

### Your data

Everything the server makes is in `data/` (ignored by git); the Windows app keeps the same in
`photomaps-data\` next to the .exe, with its settings and photo tools:

- `photomap.db`: the database (SQLite): photos on the map, the files they came from with their
  content hashes, favourites and captions
- `media/photos/`: the web copies and thumbnails
- `cities15000.txt`: the city list for place names

Delete `data/` to start over (that also deletes your favourites and captions).

## For the developer

Needs Node.js 22.13 or newer (the app runs on the Node inside Electron 45).

```bash
npm start            # the server: node server.js (needs no npm install)
npm install          # for the app: Electron and the map libraries (copied to public/vendor/)
npm run app          # run the Windows app on this computer (on a Mac with Homebrew's exiftool and ffmpeg)
npm run serve        # the app's server in a browser at http://localhost:8460/, data in data/
npm run dist         # build dist/photomaps-<version>-portable.exe for Windows (works on a Mac)
```

Making a release: raise `version` in `package.json`, run `npm run dist`, and attach the
`...-portable.exe` to a GitHub release tagged `v<version>`. The app's update check looks at the
latest release of this repository.

How it is put together:

| File | What it does |
| --- | --- |
| `server.js` | the server for a Mac, Linux or a NAS: HTTPS from `cert/`, settings from `.env` |
| `install.sh`, `install.cmd` | install the server and start it at login (launchd, systemd, a scheduled task) |
| `tools/` | command-line helpers: `import`, `duplicates`, `import-hashes`, `short-extensions`, `vendor`, `serve` |
| `main.js` | Electron: picks the data folder, starts the server on a free local port, opens the window |
| `preload.js` | the only things the page may ask of Windows: the folder picker, opening a folder, the release page |
| `lib/server.js` | the app's local server: page, JSON API (`lib/api.js`) and photo copies |
| `lib/copier.js` | *Import a disk*: copies the disk to the photo and video folders, skipping duplicates |
| `lib/dates.js` | when a photo or video was taken: the rules for the date folders and the map |
| `lib/dedupe.js` | Settings → Duplicates: exact copies by their stored hashes; moves the extras aside after hashing them again |
| `lib/importer.js` | reads dates and places, makes the pictures, names places, finds trips |
| `lib/tripfolders.js` | trips from folders marked `#trip`: which files are in them (also on the disk they were copied from) and where they were |
| `lib/tools.js` | downloads and updates exiftool and ffmpeg on Windows |
| `lib/updates.js` | asks GitHub for the newest photomaps release |
| `public/` | the page: map (`js/photomap.js`), settings and loading (`js/library.js`), the globe (`js/globe.js`) |

The server and the Windows app share `lib/` and `public/`: where they differ, `lib/tools.js` (Windows
only) and the page check whether they run in the app. Until version 3.0.0 the server lived in
[spuzzelsnest/_www](https://github.com/spuzzelsnest/_www).

Credits: maps by Esri; place names from GeoNames (CC BY 4.0); world outline from Natural Earth via
world-atlas; Leaflet, d3-geo and topojson-client; exiftool by Phil Harvey; ffmpeg builds by gyan.dev.
