'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DEPLOYMENT = path.join(ROOT, 'docs', 'deployment.md');
const ACCEPTANCE = path.join(ROOT, 'docs', 'vehicle-acceptance.md');
const PUBLISHING = path.join(ROOT, 'docs', 'PUBLISHING.md');
const README = path.join(ROOT, 'README.md');
const CHANGELOG = path.join(ROOT, 'CHANGELOG.md');
const SPEC = path.join(ROOT, 'docs', 'superpowers', 'specs', '2026-12-16-sideview-dual-design.md');
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const VERSION_TAG = 'v' + VERSION;

function read(file) {
    assert.strictEqual(fs.existsSync(file), true, 'missing ' + file);
    return fs.readFileSync(file, 'utf8');
}

function has(text, needle, label) {
    assert.ok(text.indexOf(needle) >= 0, label + ' missing: ' + needle);
}

function hasNot(text, needle, label) {
    assert.strictEqual(text.indexOf(needle), -1, label + ' must not contain: ' + needle);
}

module.exports = async function run() {
    const deployment = read(DEPLOYMENT);
    const acceptance = read(ACCEPTANCE);
    const publishing = read(PUBLISHING);
    const readme = read(README);
    const changelog = read(CHANGELOG);
    const spec = read(SPEC);

    [
        '/var/opt/sideview-dual-tool/current/',
        '/var/opt/sideview-dual-tool/current/bridge/main.js',
        '/dev/shm/sideview-dual/ctl.sock',
        '<dataDir>/control.sock',
        '/dev/shm/mgu-video-sideview-dual'
    ].forEach(function (value) {
        has(deployment, value, 'deployment fixed path');
    });

    [
        'sideview-dual-receiver.service',
        'sideview-dual-receiver.socket',
        'prepare-video-ring.sh',
        'ExecStartPre=+/bin/sh /var/opt/sideview-dual-tool/current/prepare-video-ring.sh',
        'ExecStart=/var/opt/sideview-dual-tool/current/sideview-dual-receiver',
        'Restart=on-failure',
        'RestartSec=5',
        'ListenStream=/dev/shm/sideview-dual/ctl.sock'
    ].forEach(function (value) {
        has(deployment, value, 'deployment receiver packaging');
    });

    has(deployment, '实际 OAP 安装工具', 'deployment OAP installer');
    has(deployment, '不得使用未经验证的安装路径或 CLI', 'deployment OAP installer constraint');
    has(deployment, '停用或卸载 Turn View', 'deployment Turn View disable');
    has(deployment, '检查 Turn View 进程不存在', 'deployment Turn View process check');
    has(deployment, '不得卸载 `mgu-render` 或 `cluster-render`', 'deployment render services protection');
    has(deployment, '日志与诊断', 'deployment diagnostics section');
    has(deployment, 'journalctl', 'deployment journalctl diagnostics');
    has(deployment, '回滚', 'deployment rollback section');
    has(deployment, 'systemctl disable --now sideview-dual-receiver.socket sideview-dual-receiver.service', 'deployment rollback command');
    has(deployment, '1997632', 'deployment ring size health check');
    has(deployment, '{"cmd":"status"}', 'deployment bridge status health check');

    const orderStart = deployment.indexOf('## 6. 启动顺序');
    const orderEnd = deployment.indexOf('## 7. 健康检查');
    assert.ok(orderStart >= 0, 'deployment startup order heading missing');
    assert.ok(orderEnd > orderStart, 'deployment health check heading missing');

    [
        'Releases',
        '不要选择 Branch/Tags',
        'make -C native/receiver receiver',
        'npm run package:release',
        'python3 tools/upload-release.py --check',
        'python3 tools/upload-release.py',
        'CHANGELOG.md',
        '版本 Release',
        '`catalog` 索引',
        'catalog.json',
        VERSION_TAG,
        'releases/download/' + VERSION_TAG + '/',
        'sideview-dual-tool@' + VERSION + '.tgz',
        'sideview_dual@' + VERSION + '.tgz',
        'sideview-dual-tool.png',
        '"sideview-dual-tool": "' + VERSION + '"',
        '公共仓库无需 token'
    ].forEach(function (value) {
        has(publishing, value, 'publishing guide');
    });
    hasNot(publishing, 'releases/download/catalog/', 'publishing guide old catalog package URL');
    hasNot(publishing, '只发布预构建的 catalog 资产', 'publishing guide old release layout');
    has(publishing, '旧版本 Release 保留', 'publishing guide version history');
    has(publishing, '每次版本更新新增独立的', 'publishing guide versioned release rule');

    has(changelog, '## [' + VERSION + '] - ', 'changelog current version heading');
    const changelogStart = changelog.indexOf('## [' + VERSION + '] - ');
    const changelogRest = changelog.slice(changelogStart);
    const nextVersion = changelogRest.indexOf('\n## ', 1);
    const changelogSection = nextVersion >= 0 ? changelogRest.slice(0, nextVersion) : changelogRest;
    assert.ok(changelogSection.replace(/^##[^\n]*\n/, '').trim().length > 0,
        'changelog current version section must not be empty');
    const startup = deployment.slice(orderStart, orderEnd);
    const receiverPos = startup.indexOf('receiver systemd');
    const bridgePos = startup.indexOf('bridge helper');
    const appPos = startup.indexOf('OAP 应用');
    assert.ok(receiverPos >= 0, 'startup order receiver missing');
    assert.ok(bridgePos > receiverPos, 'startup order bridge must follow receiver');
    assert.ok(appPos > bridgePos, 'startup order OAP app must follow bridge');

    [
        '1. 两块屏都关闭',
        '2. 只开仪表屏',
        '3. 只开车机屏',
        '4. 两块屏都开',
        '5. 双闪',
        '6. 关闭转向灯',
        '7. 原厂 360°、泊车辅助、倒车',
        '8. Waze 仪表显示 + HUD 占满 video buffer',
        '9. 杀死接收器、bridge 或断开显示 socket',
        '10. 休眠唤醒',
        '11. 停用 Turn View 后',
        '12. 车机屏悬浮层不拦截触摸、不抢焦点',
        '13. 仪表屏画面不遮挡速度、挡位、告警灯和导航引导'
    ].forEach(function (title) {
        has(acceptance, '## ' + title, 'vehicle acceptance item');
    });

    const orderedTitles = [
        '## 1. 两块屏都关闭',
        '## 2. 只开仪表屏',
        '## 3. 只开车机屏',
        '## 4. 两块屏都开',
        '## 5. 双闪',
        '## 6. 关闭转向灯',
        '## 7. 原厂 360°、泊车辅助、倒车',
        '## 8. Waze 仪表显示 + HUD 占满 video buffer',
        '## 9. 杀死接收器、bridge 或断开显示 socket',
        '## 10. 休眠唤醒',
        '## 11. 停用 Turn View 后',
        '## 12. 车机屏悬浮层不拦截触摸、不抢焦点',
        '## 13. 仪表屏画面不遮挡速度、挡位、告警灯和导航引导'
    ];
    let lastPosition = -1;
    orderedTitles.forEach(function (title) {
        const position = acceptance.indexOf(title);
        assert.ok(position > lastPosition, 'vehicle acceptance item out of order: ' + title);
        lastPosition = position;
    });

    assert.strictEqual((acceptance.match(/\| 操作步骤 \|/g) || []).length, 13);
    assert.strictEqual((acceptance.match(/\| 预期结果 \|/g) || []).length, 13);
    assert.strictEqual((acceptance.match(/\| 通过\/失败 \|/g) || []).length, 13);

    has(acceptance, '停车或有人协助', 'vehicle acceptance safety');
    has(acceptance, '不单独驾驶操作', 'vehicle acceptance safety');
    has(acceptance, '保留日志和状态，不继续驾驶测试', 'vehicle acceptance failure stop');

    [
        '无视频、无摄像头会话、无接收器进程',
        '左转显示左视，右转显示右视，车机屏无覆盖层',
        '位置、大小、圆角配置生效',
        '同一方向同时显示在两块屏',
        '两屏立即隐藏',
        '约 900 ms 后隐藏',
        '本应用隐藏并释放资源，原厂功能正常',
        '仪表屏侧视不显示且不抢占，车机屏正常',
        '无冻结帧、无黑屏，恢复后自动重新显示',
        '应用重新建立会话，配置保持',
        '无摄像头和仪表屏视频层冲突',
        '不拦截触摸，不抢焦点',
        '不遮挡速度、挡位、告警灯和导航引导'
    ].forEach(function (value) {
        has(acceptance, value, 'vehicle acceptance expected result');
    });

    has(acceptance, '`mgu-render` 接受 `matrix=1`', 'vehicle acceptance shm matrix');
    has(acceptance, '无花屏、无黑屏、无视频丢失', 'vehicle acceptance shm matrix result');

    [
        '本仓库为本人使用，不保证任何可用性',
        '给 AI Agent 的提示',
        '来源类型必须选择 **Releases**',
        '不要选择 Branch/Tags',
        '版本 Release',
        '`catalog` 索引',
        'CHANGELOG.md',
        VERSION_TAG,
        'releases/download/' + VERSION_TAG + '/',
        '<dataDir>/control.sock',
        '/dev/shm/sideview-dual/ctl.sock',
        '/var/opt/sideview-dual-tool/current/'
    ].forEach(function (value) {
        has(readme, value, 'README');
    });
    hasNot(readme, 'releases/download/catalog/', 'README old catalog package URL');

    [
        '<dataDir>/control.sock',
        '随后始终 detach',
        'turnview_conflict'
    ].forEach(function (value) {
        has(spec, value, 'design spec');
    });

    const documents = [
        ['deployment', deployment],
        ['publishing', publishing],
        ['vehicle acceptance', acceptance],
        ['README', readme],
        ['design spec', spec]
    ];
    [
        '/var/opt/sideview-dual/',
        '/run/sideview-dual/',
        'releases/download/catalog/',
        '0.1.3',
        'ExecStopPost='
    ].forEach(function (token) {
        documents.forEach(function (item) {
            hasNot(item[1], token, item[0] + ' legacy path or directive');
        });
    });

    const forbidden = [
        'T' + 'BD',
        'TO' + 'DO',
        'implement' + ' later',
        'fill in' + ' details',
        'Similar to' + ' Task'
    ];
    forbidden.forEach(function (token) {
        hasNot(deployment, token, 'deployment placeholder');
        hasNot(acceptance, token, 'vehicle acceptance placeholder');
    });
};
