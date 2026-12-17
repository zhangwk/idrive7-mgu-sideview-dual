'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { findTurnViewConflicts } = require('../app/package/javascript/conflict');

module.exports = async function run() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sideview-proc-'));
    function proc(pid, cmd) {
        const dir = path.join(root, String(pid));
        fs.mkdirSync(dir);
        fs.writeFileSync(path.join(dir, 'cmdline'), cmd.split(' ').join('\0') + '\0');
    }
    proc(101, '/usr/bin/node /var/opt/TCSF/turnview.js');
    proc(102, '/usr/bin/bimmerhub-cam34 --run');
    proc(103, '/usr/bin/node /opt/sideview-dual/bridge/main.js');
    proc(104, '/usr/bin/node /opt/other/app.js');
    const found = findTurnViewConflicts({ procRoot: root, selfPid: 999 });
    assert.deepStrictEqual(found.map(function (x) { return x.pid; }).sort(), [101, 102]);
    assert.ok(found[0].cmdline.indexOf('turnview') >= 0 || found[1].cmdline.indexOf('bimmerhub-cam34') >= 0);
};
