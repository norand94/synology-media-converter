class ApiError extends Error {
    constructor(what, error) { super(`${what} failed, API error ${JSON.stringify(error)}`); this.code = error && error.code; }
}
async function post(url, body, headers = {}) {
    for (let n = 0; ; n++) {
        try {
            const r = await fetch(url + '/webapi/entry.cgi', { method: 'POST', headers, body: new URLSearchParams(body), redirect: 'error', signal: AbortSignal.timeout(180000) });
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            return await r.json();
        } catch (e) {
            if (n >= 4) throw Object.assign(new Error(`${body.method}: ${e.message}${e.cause ? ' (' + (e.cause.code || e.cause.message) + ')' : ''}`), { busy: true });
            await new Promise(z => setTimeout(z, 5000 * 2 ** n));
        }
    }
}
async function login(a, otp) {
    if (!['personal', 'shared'].includes(a.space)) throw new Error('config: space must be "personal" or "shared"');
    const j = await post(a.url, { api: 'SYNO.API.Auth', version: 7, method: 'login', format: 'sid', enable_syno_token: 'yes', enable_device_token: 'yes',
        device_name: 'SynologyMediaConverter', device_id: a.deviceId || '', account: a.username, passwd: a.password, otp_code: otp || '' });
    if (!j.success) throw new ApiError('login', j.error);
    const d = j.data;
    return { url: a.url, prefix: a.space === 'shared' ? 'SYNO.FotoTeam' : 'SYNO.Foto', did: d.device_id || a.deviceId, sid: d.sid,
        headers: () => ({ 'X-Syno-Token': d.synotoken, Cookie: `did=${d.device_id || a.deviceId || ''}; id=${d.sid}` }) };
}
async function call(s, api, version, method, params) {
    const j = await post(s.url, { api, version, method, ...params }, s.headers());
    if (!j.success) throw Object.assign(new ApiError(`${api} ${method}`, j.error), { busy: true });
    return j.data;
}
module.exports = { login, call, ApiError };
