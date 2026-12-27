// Interactive: stores the account for the converter. The password is neither shown nor logged.
const fs = require('fs'), readline = require('readline');
const { login, call } = require('./api');
const CONFIG = process.env.CONFIG_FILE || '/config/config.json';
function ask(q, hidden) {
    return new Promise(res => {
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
        if (hidden) rl._writeToOutput = s => rl.output.write(s.includes(q) ? q + '*'.repeat(rl.line.length) : s.replace(/[^\r\n]/g, '*'));
        rl.question(q, a => { rl.close(); res(a.trim()); });
    });
}
const CODES = { 400: 'wrong user name or password', 401: 'account disabled', 402: 'this account may not sign in here', 403: '2FA code needed', 404: 'wrong 2FA code', 407: 'address blocked by DSM Auto Block' };
function save(a) {
    fs.writeFileSync(CONFIG, JSON.stringify({ accounts: [a] }, null, 2), { mode: 0o600 });
    fs.chmodSync(CONFIG, 0o600);
}
// Run again after a permission change: "setup check" uses the saved account, nothing has to be typed.
async function check(a) {
    let s;
    try { s = await login(a); } catch (e) {
        if (e.code !== 403 || !process.stdin.isTTY) throw e;
        s = await login(a, await ask('2FA code: '));
    }
    if (s.did && s.did !== a.deviceId) { a.deviceId = s.did; save(a); }
    const l = await call(s, s.prefix + '.Upload.ConvertedFile', 3, 'list_convert_needed', { type: '["photo","video","live_video"]', preset: 'windows' });
    console.log(`OK. Signed in, the queue answers: ${l.list.length} entries on the first page.`);
}
(async () => {
    if (process.argv[2] === 'check') return check(JSON.parse(fs.readFileSync(CONFIG, 'utf8')).accounts[0]);
    const a = { url: process.env.DSM_URL || 'http://127.0.0.1:5000', space: process.env.PHOTOS_SPACE || 'shared' };
    a.username = await ask('DSM user [photos-converter]: ') || 'photos-converter';
    for (;;) {
        a.password = await ask('Password (shown as *): ', true);
        if (!a.password) console.log('Nothing was entered, try again.');
        else if (/[^\x20-\x7e]/.test(a.password)) console.log('Non-Latin letters: switch the keyboard to English and try again.');
        else break;
    }
    save(a);
    console.log('Saved, readable by root only. Checking...');
    await check(a);
})().catch(e => { console.error('Check failed: ' + (CODES[e.code] && /^login/.test(e.message) ? CODES[e.code] : e.message)); process.exit(1); });
