'use strict';
const fs = require('fs');
const path = require('path');

const CONFLICT_RE = /(iteriodev-turnview|turnview\.js|bimmerhub-cam34|(?:^|[\/\s])tcsf(?:[-_\/\s]|$))/i;

function findTurnViewConflicts(options) {
    const opts = options || {};
    const procRoot = opts.procRoot || process.env.SIDEDUAL_PROC_ROOT || '/proc';
    const selfPid = opts.selfPid || process.pid;
    let names = [];
    try {
        names = fs.readdirSync(procRoot);
    } catch (err) {
        return [];
    }
    const found = [];
    names.forEach(function (name) {
        if (!/^\d+$/.test(name)) return;
        const pid = Number(name);
        if (pid === selfPid) return;
        let raw;
        try {
            raw = fs.readFileSync(path.join(procRoot, name, 'cmdline'));
        } catch (err) {
            return;
        }
        const cmdline = raw.toString('utf8').replace(/\0/g, ' ').trim();
        if (!cmdline || /sideview-dual/i.test(cmdline)) return;
        if (CONFLICT_RE.test(cmdline)) found.push({ pid: pid, cmdline: cmdline });
    });
    return found;
}

module.exports = { findTurnViewConflicts };
