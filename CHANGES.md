# Changes from 1RandomDev/synology-media-converter

Based on commit `e01e572` (12 July 2026). Changed in December 2026.

**Queue**
- Shared space of Photos: `SYNO.FotoTeam` next to `SYNO.Foto`, chosen by `space` in the configuration. The original sees the personal space only.
- `EXIT_ON_FAIL=true` no longer stops the run at the first error. The file is written to `state/failed.json`, the queue goes on, and the file is skipped after three failed runs. It is never marked as broken in Photos.
- One run at a time on a machine (a lock on an abstract Unix socket, idea from upstream PR #7).
- An expired session is renewed.
- Photos hands every session its own share of the queue, 100 entries at a time and 20 per call. A file that failed stays in the share and blocks the next one, so the converter signs in again when only such files are left. Seen on Photos 1.9.1.
- Ten failures in a row, or a DSM that does not answer, mean a busy NAS rather than bad files: the run waits `RETRY_PAUSE_MIN` minutes, signs in again and goes on. During the first six pauses these failures do not count against the files. A refused sign-in is never repeated, DSM would block the address.
- `MAX_FILES` and `DRY_RUN` for a test.

**Conversion**
- Vertical videos are turned on the GPU. The rotation mark of the source is overridden, otherwise it is copied to the result and the film plays sideways.
- Size, rotation and duration of every film are checked before the upload. If the full hardware path fails, hardware encoding only is tried, then software.
- The time limit for ffmpeg is a whole number of milliseconds. With a fractional one Node refuses to start it, which hit every film longer than a minute.
- Video thumbnails: scale first, then pick a frame. The other order keeps dozens of 4K frames in memory.
- The first audio track is used. ffmpeg cannot decode the spatial audio track of recent iPhones.
- EXIF and GPS are left out of the previews, the colour profile is kept.

**Security**
- Alpine is pinned by digest, HEIC support comes from its own packages, axios is updated.
- Read-only container without Linux capabilities except `DAC_OVERRIDE` and `FOWNER`, no published ports.
- `setup` asks for the password in the container's terminal, so it never has to be written into a file by hand.
- Temporary files are named after the unit number, never after the photo.
- supercronic instead of crond, which needs more rights.

**Removed**
- The Container Manager preset and the workflow that publishes an image: both belong to the original's image. Use `compose.example.yaml`.
