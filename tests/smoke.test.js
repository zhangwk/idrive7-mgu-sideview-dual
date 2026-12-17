'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { findNode8Violations } = require('../tools/check-node8');

module.exports = async function run() {
    const root = path.join(__dirname, '..');
    assert.strictEqual(fs.existsSync(path.join(root, 'LICENSE')), true);
    assert.strictEqual(fs.existsSync(path.join(root, 'NOTICE.md')), true);
    const license = fs.readFileSync(path.join(root, 'LICENSE'), 'utf8');
    assert.ok(license.indexOf('MIT License') >= 0);
    const notice = fs.readFileSync(path.join(root, 'NOTICE.md'), 'utf8');
    assert.ok(notice.indexOf('b4bc5ec3a774ca8c696b4dd06feb6cf24d502859') >= 0);
    assert.ok(notice.indexOf('GPL-3.0-or-later') >= 0);
    assert.ok(notice.indexOf('MPL-2.0') >= 0);
    const thirdParty = fs.readFileSync(path.join(root, 'THIRD-PARTY-NOTICES.md'), 'utf8');
    assert.ok(thirdParty.indexOf('yuv_atlas.h') >= 0);
    assert.ok(thirdParty.indexOf('yuv_atlas.cpp') >= 0);
    const violations = findNode8Violations('const x = a' + '?' + '.b;');
    assert.strictEqual(violations.length, 1);
    assert.strictEqual(violations[0].rule, 'optional-chaining');
};
