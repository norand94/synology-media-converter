const net = require('net');
// Abstract Unix socket: the kernel releases it when the process dies. Idea from upstream PR #7.
// The container uses the host network, so the lock also covers a second container on this NAS.
exports.acquireInstanceLock = (name = '\0synology-media-converter') => new Promise((resolve, reject) => {
    const l = net.createServer();
    l.once('error', e => e.code === 'EADDRINUSE' ? resolve(null) : reject(e));
    l.listen(name, () => { l.unref(); resolve(l); });
});
