'use strict';
const fs = require('fs');
const path = require('path');

const RULES = [
    { name: 'optional-chaining', re: /\?\./ },
    { name: 'nullish-coalescing', re: /\?\?/ },
    { name: 'object-or-array-spread', re: /\.\.\./ },
    { name: 'optional-catch-binding', re: /catch\s*\{/ },
    { name: 'private-field', re: /#[A-Za-z_$][\w$]*/ }
];

function findNode8Violations(source) {
    const lines = source.split(/\r?\n/);
    const out = [];
    lines.forEach(function (line, index) {
        RULES.forEach(function (rule) {
            if (rule.re.test(line)) out.push({ line: index + 1, rule: rule.name, text: line });
        });
    });
    return out;
}

function walk(dir) {
    const out = [];
    if (!fs.existsSync(dir)) return out;
    fs.readdirSync(dir).sort().forEach(function (name) {
        const full = path.join(dir, name);
        const stat = fs.statSync(full);
        if (stat.isDirectory()) out.push.apply(out, walk(full));
        else if (/\.js$/.test(name)) out.push(full);
    });
    return out;
}

function main() {
    const root = path.join(__dirname, '..');
    const roots = [
        path.join(root, 'app', 'package', 'javascript'),
        path.join(root, 'bridge'),
        path.join(root, 'tools'),
        path.join(root, 'tests')
    ];
    let failed = false;
    roots.forEach(function (dir) {
        walk(dir).forEach(function (file) {
            const source = fs.readFileSync(file, 'utf8');
            findNode8Violations(source).forEach(function (v) {
                failed = true;
                console.error(path.relative(root, file) + ':' + v.line + ' ' + v.rule);
            });
        });
    });
    if (failed) process.exit(1);
    console.log('Node 8 syntax check passed');
}

if (require.main === module) main();
module.exports = { findNode8Violations };
