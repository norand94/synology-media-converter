const fs = require('fs');
const FILE = process.env.LOG_FILE || '/logs/converter.log', MAX = 5e6, KEEP = 5;
module.exports = msg => {
    const d = new Date(), z = n => String(n).padStart(2, '0');
    const line = `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}:${z(d.getSeconds())} ` + String(msg).replace(/[\x00-\x1f\x7f]+/g, ' ');
    console.log(line);
    try {
        if (fs.existsSync(FILE) && fs.statSync(FILE).size > MAX) {
            for (let i = KEEP - 1; i > 0; i--) if (fs.existsSync(`${FILE}.${i}`)) fs.renameSync(`${FILE}.${i}`, `${FILE}.${i + 1}`);
            fs.renameSync(FILE, `${FILE}.1`);
        }
        fs.appendFileSync(FILE, line + '\n');
    } catch (e) { console.error(`log file: ${e.message}`); }
};
