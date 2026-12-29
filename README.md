# synology-media-converter (fork)

> [!NOTE]
> This project is not officially affiliated with Synology.

A fork of [1RandomDev/synology-media-converter](https://github.com/1RandomDev/synology-media-converter). Since DSM 7.2.2 a Synology NAS no longer creates previews for HEIC photos and HEVC videos by itself. Synology's own answer, Image Assistant, needs a Windows or macOS computer. This container does the same job on the NAS: it asks Synology Photos which files lack a preview, converts them and uploads the previews through the same API. Once a photo has a preview, Photos can also recognise faces and subjects in it.

Your originals are never changed. The container has no access to the photo folder and does not touch the Photos database.

**What is different from the original:** the shared space of Photos is supported, one bad file does not stop the queue or get marked as broken, vertical videos work with full hardware acceleration, there is a test mode, and the container runs with minimal rights. The full list is in [CHANGES.md](CHANGES.md).

**Tested on** one machine only: DS218+ (Intel J3355, 2 GB RAM), DSM 7.2.2 Update 11, Synology Photos 1.9.1, Container Manager 24.0.2, shared space. There it converts about 7 files a minute, mostly short clips from Live Photos. The personal space (`PHOTOS_SPACE: personal`) and other models are untested. The image is built for x86-64: ARM models would need the Intel driver packages removed from the `Dockerfile`.

There is no ready-made image. Container Manager builds it from this folder.

## Installation

1. **Create a separate DSM user** without administrator rights, for example `photos-converter`. Allow it only the Synology Photos application. For the shared space, give it access to the `photo` shared folder and, in the Photos shared space settings, the role that can view and download, on every folder. That was enough here, uploading previews needed no higher role.
2. Copy this folder to the NAS, for example to `docker/media-converter`, and create four empty folders in it: `config`, `state`, `work`, `logs`. Let only administrators open the folder: `config` will hold the password.
3. Copy `compose.example.yaml` to `compose.yaml` and set your time zone.
4. In Container Manager choose Project → Create, pick the folder and use the existing `compose.yaml`.
5. Open a terminal in the container (Container → Action → Open terminal → Create → Launch with command → `sh`) and run `setup`. It asks for the user and the password, saves them to `config/config.json` (readable by root only) and checks the sign-in.
6. Run `run-converter`. With the settings from the example it converts 6 files, uploads nothing and leaves the results in `work` for you to look at.
7. Stop the project, set `DRY_RUN: "false"`, start it again and check a few files in Photos. Then set `MAX_FILES: "0"` for the whole queue and delete the `dry-run-*` files.

If the terminal says `address blocked by DSM Auto Block`, too many sign-ins failed: remove 127.0.0.1 from the block list in Control Panel → Security.

## Settings

| Variable | Meaning | Default |
| -------- | ------- | ------- |
| `TZ` | Time zone for the schedule and the log | UTC |
| `CRON_INTERVAL` | When to look for new files | `0 3 * * *` |
| `RUN_ON_START`, `START_DELAY` | Also run this many seconds after the container starts | `true`, `120` |
| `MAX_FILES` | Stop after this many files, `0` for no limit | `0` |
| `DRY_RUN` | Convert, but upload nothing | `false` |
| `EXIT_ON_FAIL` | `true`: a file that fails is written to `state/failed.json` and skipped after `MAX_ATTEMPTS` runs. `false`: Photos marks it as broken for good | `false` |
| `RETRY_PAUSE_MIN` | After 10 failures in a row, or when DSM stops answering, the run waits this many minutes and goes on. After 24 pauses without a success it ends until the next scheduled run | `30` |
| `MAX_ATTEMPTS` | Tries per file | `3` |
| `USE_VAAPI` | Hardware video encoding. Tested at start, with a software fallback for every file | `false` |
| `PHOTOS_SPACE` | `shared` or `personal`, read by `setup` | `shared` |
| `DSM_URL` | Address of DSM, read by `setup` | `http://127.0.0.1:5000` |
| `MIN_FREE_GB` | Stop when the volume has less free space | `50` |

## Daily use

- **Log:** `logs/converter.log`, 5 MB per file, the last 5 are kept.
- **Check the saved account:** `setup check` in the container's terminal.
- **Update:** replace the files, change the image tag in `compose.yaml`, then save the project with "build and start".
- **Remove:** delete the project, its image, the folder and the DSM user. The previews stay in Photos.

## Licence

GPL-3.0, as the original. See [LICENSE.md](LICENSE.md).
