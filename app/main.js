// synology-media-converter, based on 1RandomDev/synology-media-converter @ e01e572 (GPL-3.0).
// Local changes are listed in CHANGES.md.
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const childProcess = require('child_process');
const axios = require('axios');
const { login, call, ApiError } = require('./api');
const { acquireInstanceLock } = require('./lock');
const log = require('./log');

const env = process.env;
const CONFIG = env.CONFIG_FILE || '/config/config.json';
const STATE = env.STATE_FILE || '/state/failed.json';
const WORK = env.WORK_DIR || '/work';
const MAX_FILES = Number(env.MAX_FILES || 0);        // 0 = no limit
const MAX_ATTEMPTS = Number(env.MAX_ATTEMPTS || 3);  // per file, across runs
const DRY_RUN = env.DRY_RUN === 'true';              // convert, keep the result, upload nothing
const MIN_FREE_GB = Number(env.MIN_FREE_GB || 50);
const RETRY_PAUSE_MIN = Number(env.RETRY_PAUSE_MIN || 30); // wait this long when the NAS looks too busy, then go on
const BAD_STREAK = 10;                               // failures in a row that point at the NAS, not at the files
const FREE_PAUSES = 6;                               // up to this pause such failures do not count against a file
const MAX_PAUSES = 24;                               // pauses without a single success, then wait for the next run
const SESSION_ERRORS = [105, 106, 107, 119];
const SIZES = { thumb_xl: 1280, thumb_m: 320, thumb_sm: 240 }; // short edge, XL first: the others derive from it

let stopping = false;
let current = null;
let wake = null;
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { stopping = true; if (current) current.kill('SIGTERM'); if (wake) wake(); });
const pause = ms => new Promise(z => { const t = setTimeout(z, ms); wake = () => { clearTimeout(t); z(); }; }).then(() => { wake = null; });

function exec(cmd, args, timeoutMs) {
    return new Promise((resolve, reject) => {
        const proc = childProcess.spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], timeout: timeoutMs, killSignal: 'SIGKILL' });
        current = proc;
        let out = '', err = '';
        proc.stdout.on('data', d => { if (out.length < 65536) out += d; });
        proc.stderr.on('data', d => { err = (err + d).slice(-4000); });
        proc.on('error', reject);
        proc.on('close', (code, signal) => {
            current = null;
            if (code === 0) resolve(out);
            else reject(new Error(`${cmd} ${signal || 'exit ' + code}: ${err.trim().slice(-800)}`));
        });
    });
}

async function derive(xl, base, results) {
    for (const t of ['thumb_m', 'thumb_sm']) {
        const p = `${base}-${t}.jpg`;
        await exec('magick', [xl, '-resize', `${SIZES[t]}x${SIZES[t]}^>`, '-quality', '85', p], 120000);
        results[t] = p;
    }
}

async function processImage(src, base) {
    const xl = `${base}-thumb_xl.jpg`;
    // [0]: primary image only. Orientation is baked in, EXIF/GPS dropped, colour profile kept.
    await exec('magick', [src + '[0]', '-auto-orient', '-resize', `${SIZES.thumb_xl}x${SIZES.thumb_xl}^>`, '+profile', '!icc,*', '-quality', '88', xl], 600000);
    const results = { thumb_xl: xl };
    await derive(xl, base, results);
    return results;
}

async function probe(src) {
    const j = JSON.parse(await exec('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries',
        'stream=width,height,codec_name,pix_fmt:stream_side_data=rotation:format=duration', '-of', 'json', src], 120000));
    const s = j.streams && j.streams[0];
    if (!s) throw new Error('no video stream');
    const rot = (s.side_data_list || []).map(d => d.rotation).find(r => r !== undefined) || 0;
    const rotation = ((Math.round(rot / 90) * 90) % 360 + 360) % 360; // ffprobe value, counter-clockwise
    const swap = rotation === 90 || rotation === 270;
    return { w: swap ? s.height : s.width, h: swap ? s.width : s.height, rotation, codec: s.codec_name, pix: s.pix_fmt, duration: Number(j.format && j.format.duration) || 0 };
}

function fit(i, short) {
    const k = Math.min(1, short / Math.min(i.w, i.h));
    const even = v => Math.max(2, Math.round(v * k / 2) * 2);
    return [even(i.w), even(i.h)];
}

async function processVideo(src, base, needThumb, needVideo) {
    const i = await probe(src);
    const results = {};
    if (needThumb) {
        const xl = `${base}-thumb_xl.jpg`;
        const [w, h] = fit(i, SIZES.thumb_xl);
        // Scale before "thumbnail": the filter buffers its whole window, at 4K that alone exceeds this NAS's RAM.
        const frame = f => exec('ffmpeg', ['-v', 'error', '-y', '-threads', '2', '-i', src, '-map', '0:v:0', '-filter:v', f, '-frames:v', '1', '-q:v', '3', xl], 1800000);
        try { await frame(`scale=${w}:${h},thumbnail=n=24`); } catch (e) { await frame(`scale=${w}:${h}`); }
        results.thumb_xl = xl;
        await derive(xl, base, results);
    }
    if (needVideo) {
        const out = `${base}-film_h264.mp4`;
        const [w, h] = fit(i, 720);
        const swap = i.rotation === 90 || i.rotation === 270;
        const dir = { 90: 'cclock', 180: 'reversal', 270: 'clock' }[i.rotation];
        // First audio track only: recent iPhones add a spatial "apac" track that ffmpeg cannot decode.
        const maps = ['-map', '0:v:0', '-map', '0:a:0?'];
        const tail = ['-c:a', 'aac', '-b:a', '128k', '-ac', '2', '-map_metadata', '-1', '-movflags', '+faststart', out];
        const vaapiEnc = ['-c:v', 'h264_vaapi', '-b:v', '3M', '-maxrate', '5M', '-bufsize', '10M'];
        const limit = Math.max(1800000, Math.ceil(i.duration * 30000)); // spawn() takes whole milliseconds only
        // Full hardware path: the turn is done by transpose_vaapi, so the source's rotation mark is overridden, or it would be copied to the result.
        const attempts = [];
        if (env.USE_VAAPI === 'true') {
            const dev = ['-init_hw_device', 'vaapi=va:/dev/dri/renderD128', '-filter_hw_device', 'va'];
            const size = swap ? `w=${h}:h=${w}` : `w=${w}:h=${h}`;
            attempts.push(['vaapi', [...dev, '-hwaccel', 'vaapi', '-hwaccel_device', 'va', '-hwaccel_output_format', 'vaapi', '-noautorotate', '-display_rotation:v:0', '0', '-i', src, ...maps,
                '-filter:v', `scale_vaapi=${size}:format=nv12` + (dir ? `,transpose_vaapi=dir=${dir}` : ''), ...vaapiEnc, ...tail]]);
            attempts.push(['vaapi-encode', [...dev, '-threads', '2', '-i', src, ...maps, '-filter:v', `scale=${w}:${h},format=nv12,hwupload`, ...vaapiEnc, ...tail]]);
        }
        attempts.push(['software', ['-threads', '2', '-i', src, ...maps, '-filter:v', `scale=${w}:${h},format=yuv420p`, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '24', ...tail]]);
        for (const [name, args] of attempts) {
            try {
                await exec('ffmpeg', ['-v', 'error', '-y', ...args], limit);
                const o = await probe(out);
                // Never upload a sideways or truncated film.
                if (o.w !== w || o.h !== h || o.rotation !== 0) throw new Error(`unexpected output ${o.w}x${o.h} rot ${o.rotation}, wanted ${w}x${h}`);
                if (i.duration > 2 && Math.abs(o.duration - i.duration) > Math.max(2, i.duration * 0.05)) throw new Error(`duration ${o.duration}s, source ${i.duration}s`);
                results.film_h264 = out;
                results.mode = name;
                break;
            } catch (e) {
                if (stopping || name === 'software') throw e;
                log(`  ${name} did not work, falling back: ${e.message.split('\n').pop().slice(0, 300)}`);
            }
        }
    }
    return results;
}

async function download(s, unitId, dest) {
    const res = await fetch(`${s.url}/webapi/entry.cgi?` + new URLSearchParams({ api: s.prefix + '.Download', version: 1, method: 'download', unit_id: `[${unitId}]` }),
        { headers: s.headers(), signal: AbortSignal.timeout(6 * 3600000) });
    if (!res.ok) throw new Error(`download HTTP ${res.status}`);
    if ((res.headers.get('content-type') || '').includes('json')) {
        const j = await res.json();
        throw new ApiError('download', j.error);
    }
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(dest, { mode: 0o600 }));
    if (fs.statSync(dest).size === 0) throw new Error('downloaded file is empty');
}

async function upload(s, unitId, files) {
    const form = { api: s.prefix + '.Upload.ConvertedFile', version: 3, method: 'upload', unit_id: unitId };
    for (const [k, p] of Object.entries(files)) form[k] = fs.createReadStream(p);
    const res = await axios.postForm(`${s.url}/webapi/entry.cgi`, form, { headers: s.headers(), timeout: 3600000, maxRedirects: 0, maxBodyLength: Infinity });
    if (!res.data.success) throw new ApiError('upload', res.data.error);
}

function loadFailed() { try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return {}; } }
function saveFailed(f) { fs.writeFileSync(STATE + '.tmp', JSON.stringify(f, null, 1)); fs.renameSync(STATE + '.tmp', STATE); }

function cleanWork() {
    for (const f of fs.readdirSync(WORK)) if (/^unit-/.test(f)) fs.rmSync(path.join(WORK, f), { force: true });
}

async function runAccount(account, budget) {
    let s = await login(account);
    log(`logged in, space: ${account.space}${DRY_RUN ? ', DRY RUN: nothing is uploaded' : ''}${MAX_FILES ? `, limit ${MAX_FILES} files` : ''}`);
    const failed = loadFailed();
    const tried = new Set();
    let ok = 0, bad = 0, stale = 0;
    let streak = []; // failed since the last success: [id, its previous record]
    // Photos hands each session its own share of the queue, 20 entries per call, and the next call brings the next 20.
    // Seen on Photos 1.9.1: the type filter is ignored, so "tried" keeps the calls apart.
    const types = ['photo', 'live_video', 'video'];
    while (!stopping) {
        let progress = false, listed = 0;
        for (const type of types) {
            if (stopping || (MAX_FILES && budget.n >= MAX_FILES)) break;
            const list = (await call(s, s.prefix + '.Upload.ConvertedFile', 3, 'list_convert_needed', { type: JSON.stringify([type]), preset: 'windows' })).list;
            listed += list.length;
            for (const f of list) {
                if (stopping || (MAX_FILES && budget.n >= MAX_FILES)) break;
                const id = Number(f.unit_id);
                if (!Number.isInteger(id) || tried.has(id) || (failed[id] && failed[id].attempts >= MAX_ATTEMPTS)) continue;
                const free = fs.statfsSync(WORK);
                if (free.bavail * free.bsize < MIN_FREE_GB * 1e9) throw new Error(`less than ${MIN_FREE_GB} GB free, stopping`);
                tried.add(id); budget.n++; progress = true;
                const ext = (path.extname(f.filename).match(/^\.[a-z0-9]{1,5}$/i) || ['.bin'])[0].toLowerCase();
                // Name from the unit id, never from the file name: ImageMagick and ffmpeg give meaning to "x:" and "-x".
                const base = path.join(WORK, `unit-${id}`);
                const t0 = Date.now();
                try {
                    await download(s, id, base + ext);
                    let r;
                    if (f.type === 0) r = await processImage(base + ext, base);
                    else if (f.type === 1) r = await processVideo(base + ext, base, f.need_thumbnail, f.need_video);
                    else throw new Error(`unknown unit type ${f.type}`);
                    const mode = r.mode; delete r.mode;
                    if (!Object.keys(r).length) throw new Error('nothing to upload');
                    if (DRY_RUN) for (const p of Object.values(r)) fs.renameSync(p, path.join(WORK, 'dry-run-' + path.basename(p)));
                    else await upload(s, id, r);
                    if (failed[id]) { delete failed[id]; saveFailed(failed); }
                    ok++; streak = []; budget.pauses = 0;
                    log(`ok ${id} ${f.filename} ${Object.keys(r).join('+')}${mode ? ' ' + mode : ''} ${((Date.now() - t0) / 1000).toFixed(1)}s`);
                } catch (e) {
                    if (stopping) break;
                    if (e instanceof ApiError && SESSION_ERRORS.includes(e.code)) {
                        log(`session expired (${e.code}), logging in again`);
                        s = await login(account); tried.delete(id); budget.n--;
                        if (++budget.relogins > 20) throw new Error('too many session renewals');
                        break;
                    }
                    bad++; streak.push([id, failed[id]]);
                    const msg = String(e.message).slice(0, 500);
                    failed[id] = { file: f.filename, attempts: (failed[id] ? failed[id].attempts : 0) + 1, error: msg, at: new Date().toISOString() };
                    saveFailed(failed);
                    log(`FAILED ${id} ${f.filename}: ${msg}`);
                    // EXIT_ON_FAIL=true: never call set_broken. The file is skipped, the queue goes on.
                    if (env.EXIT_ON_FAIL !== 'true') await call(s, s.prefix + '.Upload.ConvertedFile', 3, 'set_broken', { id: `[${id}]`, type: '["photo","video"]' });
                    if (streak.length >= BAD_STREAK) {
                        if (budget.pauses < FREE_PAUSES) {
                            for (const [i, before] of streak) if (before) failed[i] = before; else delete failed[i];
                            saveFailed(failed);
                        }
                        throw Object.assign(new Error(`${BAD_STREAK} files failed in a row`), { busy: true });
                    }
                } finally {
                    cleanWork();
                }
            }
        }
        if (MAX_FILES && budget.n >= MAX_FILES) { log('test limit reached'); break; }
        if (!listed) { log('queue is empty'); break; }
        if (progress) { stale = 0; continue; }
        // A failed file stays in the session's share and Photos adds nothing new to it. A new session gets a new share.
        if (stopping) break;
        if (++stale > 3) { log(`queue still lists ${listed} entries, all of them already tried in this run or given up after ${MAX_ATTEMPTS} attempts, see failed.json`); break; }
        log('only failed files left in this share, signing in again for the next one');
        await call(s, 'SYNO.API.Auth', 7, 'logout', {}).catch(() => {});
        s = await login(account);
    }
    log(`${stopping ? 'stopped' : 'finished'}: ${ok} converted, ${bad} failed`);
}

(async () => {
    const lock = await acquireInstanceLock();
    if (!lock) { log('another run is still active, skipping this one'); return; }
    if (!fs.existsSync(CONFIG)) { log('no config yet: open a terminal in the container and run "setup"'); return; }
    fs.chmodSync(CONFIG, 0o600);
    const config = JSON.parse(fs.readFileSync(CONFIG, 'utf8'));
    cleanWork();
    const budget = { n: 0, relogins: 0, pauses: 0 };
    for (const a of config.accounts) for (;;) {
        try { await runAccount(a, budget); break; } catch (e) {
            if (!stopping && e instanceof ApiError && e.busy && SESSION_ERRORS.includes(e.code) && ++budget.relogins <= 20) { log(`session expired (${e.code}), logging in again`); continue; }
            // Only what may pass by itself is tried again. A refused sign-in is not: DSM blocks an address after a few.
            if (stopping || !e.busy || budget.pauses >= MAX_PAUSES) throw e;
            budget.pauses++; budget.relogins = 0;
            log(`${e.message}: the NAS is probably busy, next try in ${RETRY_PAUSE_MIN} min (pause ${budget.pauses} of ${MAX_PAUSES})`);
            await pause(RETRY_PAUSE_MIN * 60000);
            if (stopping) return;
        }
    }
})().catch(e => { log(`stopped with an error: ${e.message}`); process.exitCode = 1; });
