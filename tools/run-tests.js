'use strict';
const fs = require('fs');
const path = require('path');

function walk(dir) {
    const out = [];
    if (!fs.existsSync(dir)) return out;
    fs.readdirSync(dir).sort().forEach(function (name) {
        const full = path.join(dir, name);
        const stat = fs.statSync(full);
        if (stat.isDirectory()) {
            out.push.apply(out, walk(full));
        } else if (/\.test\.js$/.test(name)) {
            out.push(full);
        }
    });
    return out;
}

async function main() {
    const files = walk(path.join(__dirname, '..', 'tests'));
    let passed = 0;
    for (let i = 0; i < files.length; i += 1) {
        const file = files[i];
        const mod = require(file);
        const run = typeof mod === 'function' ? mod : mod && mod.run;
        if (typeof run !== 'function') {
            throw new Error(file + ' must export run()');
        }
        await run();
        passed += 1;
        console.log('PASS ' + path.relative(process.cwd(), file));
    }
    console.log('OK ' + passed + ' test file(s)');
}

main().catch(function (err) {
    console.error(err && err.stack ? err.stack : String(err));
    process.exit(1);
});
