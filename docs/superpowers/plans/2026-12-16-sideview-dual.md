# Side View Dual 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 iDrive 7 MGU 上交付一个独立的 Side View Dual 应用：监听转向灯，控制 ICAM2Proxy 侧视摄像头，一次解码后同时支持仪表屏和车机屏独立开关显示，并在原厂 360°/泊车/倒车、Turn View 冲突、显示服务故障和帧过期时安全隐藏与恢复。

**Architecture:** OAP 应用负责设置页、转向灯状态机、摄像头会话和原厂优先级；它启动一个独立的 Node 8 显示桥接 helper。原生 `sideview-dual-receiver` 通过 systemd socket activation 启动，订阅 AVB 流并写入 `/dev/shm/mgu-video-sideview-dual` 的 3-slot I420 ring；bridge 把同一路帧直接交给 `mgu-render` 并通过 atlas 转换交给 `cluster-render`。所有自有组件使用 `sideview-dual` 命名空间，OAP 应用通过 `/run/sideview-dual/control.sock` 以 JSON Lines 指挥 bridge。

**Tech Stack:** Node.js >= 8.7.0（无 npm 依赖，兼容 OAP Node 8）、C++14 原生 receiver、systemd socket activation、Linux shared memory、`mgu-render/1` 二进制协议、`cluster-render` JSON/Frame 协议、OAP SDK `OnlineApp`、`ICAM2Proxy`、`de.bmw.body.Light`。

**Spec:** `docs/superpowers/specs/2026-12-16-sideview-dual-design.md`

## Global Constraints

- 平台固定为 iDrive 7 MGU，原厂 360° 全景影像；不实现 iDrive 8 或其他车型。
- 工作名称 `Side View Dual`，内部命名空间 `sideview-dual`；OAP app id 为 `sideview_dual`。
- 自有 shm 路径固定为 `/dev/shm/mgu-video-sideview-dual`，`<name>` 为 `sideview-dual`，只含字母、数字、`-`、`_`、`.`，不以 `.` 开头且不超过 64 字符。
- shm 文件头固定 64 字节：magic `0x4656474d`，version `1`，width `1088`，height `408`，offset 16 为 `sequence`，offset 20 为当前 `slot`，offset 24 为 `nslot=3`，offset 28 为 `matrix=1`，offset 32 为 `range=0`，offset 36 为 `format=0`，offset 40–63 为 0。
- 单帧 I420 为 `1088 * 408 * 3 / 2 = 665856` 字节；文件总大小为 `64 + 3 * 665856 = 1997632` 字节。
- 转向灯映射固定：左转 `perspective=3`，右转 `perspective=4`，双闪或左右同时有效立即隐藏，900 ms 保持窗口，方向切换立即切换。
- 摄像头 attach 后约 10 秒预热；预热完成前不显示视频，设置页显示“摄像头预热中”；attach 后保持原有 `DR_STANDBY`，不主动 `changeState`。
- 原厂 360°、泊车辅助、倒车和其他高优先级客户端始终优先；占用时进入 `YIELD`，隐藏两屏、停止 receiver、释放摄像头。
- 两屏独立开关：两屏都关闭时释放摄像头并停止 receiver；只开仪表屏时不创建 `mgu-render` 视频层；只开车机屏时不向 `cluster-render` 发帧。
- 帧过期阈值为 500 ms；sequence 无更新时隐藏两屏，不显示冻结帧或黑帧，并上报 `frame_stale`。
- `mgu-render` 和 `cluster-render` 故障必须相互隔离；`cluster-render` 最多 2 个 video buffer，槽满不得抢占或驱逐。
- 所有后台进程退出时必须隐藏视频层、关闭控制 socket、停止 receiver、清理 shm、释放 ICAM2Proxy cookie。
- Node 代码必须兼容 `>=8.7.0`：禁止 `?.`、`??`、对象展开、class fields、可选 catch binding、`node:test`。
- C++ 代码必须兼容 C++14；receiver 目标 ABI 为 Ubuntu 18.04 amd64、GCC 7.5、glibc 2.27。
- 许可证：自有代码 MIT；`native/receiver/` 自有集成代码 GPL-3.0-or-later；`native/receiver/vendor/woc` 为 GPL-3.0-or-later；`native/receiver/vendor/cr-kit/kit/yuv_atlas.{h,cpp}` 和 `native/receiver/vendor/cr-kit/kit/frame_clock.h` 为 MPL-2.0；`native/receiver/vendor/cr-kit/src/log.{h,cpp}` 为 GPL-3.0-or-later；保留上游实际存在的 `COPYING`、`vendor/UPSTREAM`、`vendor/woc/LICENSE`、`vendor/cr/LICENSE` 和 `vendor/cr/LICENSES/MPL-2.0.txt`；上游归档未包含 `NOTICE`，不创建上游 `NOTICE`（commit `b4bc5ec3a774ca8c696b4dd06feb6cf24d502859`）；不复制 TCsF 的 `UNLICENSED` 代码。
- 不引入未验证的 `Vehicle2`、`cameraProxyState`、`streamInfo`；不提供手动强制左/右视角，不让两屏显示不同方向。
- 部署前必须停用或卸载 Turn View；检测到 Turn View 进程时拒绝 camera attach，状态 `FAULT`，错误码 `turnview_conflict`。
- 实车验收必须在停车或有人协助时进行，不单独驾驶操作。
- 当前阶段只提交文档；用户批准执行方式后才开始写实现代码，不配置 GitHub remote，不推送。

---

## 文件结构与职责

```text
.
├── .github/workflows/ci.yml                 # Node 8/20 与 host C++ 测试
├── .gitignore                               # 构建产物、日志、临时文件
├── LICENSE                                  # 项目 MIT
├── NOTICE.md                                # 许可证与上游来源总表
├── THIRD-PARTY-NOTICES.md                   # 第三方组件与禁止复制说明
├── README.md                                # 架构、目录、测试与使用边界
├── package.json                             # 根测试脚本，Node >= 8.7.0
├── tools/
│   ├── run-tests.js                         # Node 8 兼容测试运行器
│   ├── check-node8.js                       # 禁止新语法扫描器
│   └── build-receiver.sh                    # host/target receiver 构建入口
├── app/package/
│   ├── package.json                         # OAP app id sideview_dual
│   ├── manifest.json                        # 最小 OAP 代理与 Light/ICAM2Proxy
│   ├── permissions.json                     # 标准 OAP SDK 权限模板
│   ├── rhmiData/
│   │   ├── application.json                 # OAP 应用与入口声明
│   │   ├── uiDescriptions/ID7/
│   │   │   ├── application.xml              # MAIN 状态与按钮布局
│   │   │   └── uiDescription.json           # 组件、行与静态 StringId
│   │   └── variantGroups/Common/texts/
│   │       ├── en_US.json                   # 英文静态文本
│   │       └── zh_CN.json                   # 中文静态文本
│   └── javascript/
│       ├── app.js                           # OnlineApp 启动、registerActive、shutdown
│       ├── runtime.js                       # 组装各模块与生命周期
│       ├── paths.js                         # 路径与环境变量覆盖
│       ├── indicators.js                    # 转向灯解码与 900 ms 状态机
│       ├── priority.js                      # 原厂摄像头优先级分类
│       ├── conflict.js                      # Turn View 进程冲突检测
│       ├── camera-session.js                # attach/预热/ACTIVE/让权/cookie 恢复
│       ├── cookie-store.js                  # ICAM cookie 原子持久化
│       ├── config.js                        # 配置默认值、校验、几何 clamp
│       ├── config-store.js                  # settings.json 原子读写
│       ├── controller.js                    # DISABLED/PREWARM/ACTIVE/YIELD/FAULT
│       ├── control-client.js                # 连接 bridge 控制 socket
│       ├── bridge-supervisor.js             # 启动/重启 bridge helper
│       ├── ui.js                            # 设置页与状态文本
│       ├── hmi-text.js                      # 非 ASCII 文本 StringBundle 封装
│       ├── platform/oap.js                  # OnlineApp/signals 适配
│       ├── camera-adapter.js                # ICAM2Proxy 方法调用与状态订阅
│       └── indicator-adapter.js             # de.bmw.body.Light 订阅
├── bridge/
│   ├── main.js                              # bridge 进程入口与信号清理
│   ├── control-server.js                    # JSON Lines 控制 socket
│   ├── display-coordinator.js               # 双屏显示协调、故障隔离、帧过期
│   ├── receiver-client.js                   # receiver 文本协议 H/S/R
│   ├── ring-reader.js                       # shm header 校验与 sequence 竞争读取
│   ├── i420.js                              # I420 → cluster atlas
│   ├── mgu-client.js                        # mgu-render/1 最小客户端
│   └── cluster-client.js                    # cluster-render 最小客户端
├── native/receiver/
│   ├── Makefile                             # host ring 测试与 target 构建
│   ├── component.json                       # receiver systemd 组件清单
│   ├── include/sideview/ring.h              # ring 常量、header、读写接口
│   ├── src/ring.cpp                         # ring reset/validate/write/read
│   ├── src/main.cpp                         # socket activation、shm 打开、session 循环
│   ├── src/session.cpp                      # AVB 解码、R/H/S 协议、ring 发布
│   ├── tests/ring_test.cpp                  # ring 头、写入、读取、竞争测试
│   ├── packaging/
│   │   ├── prepare-video-ring.sh            # root 原子创建 0664 shm
│   │   ├── sideview-dual-receiver.service   # receiver 服务
│   │   └── sideview-dual-receiver.socket    # receiver socket
│   ├── vendor/woc/                          # 上游 GPL receiver 源码
│   └── vendor/cr-kit/                       # 上游 atlas 依赖与许可证
├── tests/                                   # Node 单元/协议模拟测试
└── docs/
    ├── deployment.md                        # 安装、验证、回滚
    └── vehicle-acceptance.md                # 13 项实车验收清单
```

每个文件只承担一个明确职责；协议实现集中在 `bridge/` 与 `native/receiver/`，状态决策集中在 `controller.js`，UI 不直接调用摄像头或显示协议。

---

### Task 1: 仓库骨架、许可证、Node 8 测试运行器与 CI

**Files:**
- Create: `.gitignore`
- Create: `LICENSE`
- Create: `NOTICE.md`
- Create: `THIRD-PARTY-NOTICES.md`
- Create: `package.json`
- Create: `tools/run-tests.js`
- Create: `tools/check-node8.js`
- Create: `.github/workflows/ci.yml`
- Create: `README.md`
- Test: `tests/smoke.test.js`

**Interfaces:**
- Consumes: 无。
- Produces: `npm test` 运行 `tests/**/*.test.js` 中导出的 `run()`；`npm run check:node8` 扫描 Node 代码并拒绝不兼容语法；`tests/smoke.test.js` 导出 `async function run()`。

- [ ] **Step 1: 写失败的仓库契约测试**

```javascript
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
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test`
Expected: FAIL，提示 `Cannot find module '../tools/check-node8'` 或缺少 `package.json`。

- [ ] **Step 3: 写最小仓库骨架与测试工具**

`package.json`：

```json
{
  "name": "sideview-dual",
  "version": "0.1.0",
  "private": true,
  "license": "MIT",
  "engines": {
    "node": ">=8.7.0"
  },
  "scripts": {
    "test": "node tools/run-tests.js",
    "check:node8": "node tools/check-node8.js"
  }
}
```

`tools/run-tests.js`：

```javascript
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
```

`tools/check-node8.js`：

```javascript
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
```

`LICENSE`：

```text
MIT License

Copyright (c) 2026 Side View Dual contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

`NOTICE.md` 写入以下内容：

```markdown
# NOTICE

- 本项目自有代码：MIT License，见 `LICENSE`。
- `native/receiver/` 自有集成代码：GPL-3.0-or-later。
- `native/receiver/vendor/woc`：GPL-3.0-or-later。
- `native/receiver/vendor/cr-kit/kit/yuv_atlas.h`、`native/receiver/vendor/cr-kit/kit/yuv_atlas.cpp` 和 `native/receiver/vendor/cr-kit/kit/frame_clock.h`：MPL-2.0。
- `native/receiver/vendor/cr-kit/src/log.h`、`native/receiver/vendor/cr-kit/src/log.cpp`：GPL-3.0-or-later。
- 上游来源为 bimmerhub-cam34 0.2.1，commit `b4bc5ec3a774ca8c696b4dd06feb6cf24d502859`；仓库内保留上游 `COPYING`、`vendor/UPSTREAM`、`native/receiver/vendor/woc/LICENSE`、`native/receiver/vendor/cr-kit/LICENSE` 和 `native/receiver/vendor/cr-kit/LICENSES/MPL-2.0.txt`。上游归档未包含 `NOTICE`，不创建上游 `NOTICE`；项目根目录 `NOTICE.md` 仅声明本项目及第三方来源。
- `native/receiver/vendor/cr-kit` 是上游 `vendor/cr` 的精选依赖子集，不是完整上游目录；文件映射见 `THIRD-PARTY-NOTICES.md`。
- 参考 M850i-amn/idrive7-apps 的 Side View 思路，commit `0dfa583151e0c59ba8d2a8d9272a1d8685b66d2a`；未复制 TCsF 的 `UNLICENSED` 代码。
- `mgu-render` 和 `cluster-render` 是运行环境中的公共服务，本仓库不包含其服务端二进制。
```

`THIRD-PARTY-NOTICES.md` 写入：

```markdown
# Third-Party Notices

## GPL-3.0-or-later

- `native/receiver/` 自有集成代码：GPL-3.0-or-later；修改文件保留 SPDX 头并注明修改说明。
- `native/receiver/vendor/woc`：AVB 解码与帧生产实现，来源为 bimmerhub-cam34 0.2.1，commit `b4bc5ec3a774ca8c696b4dd06feb6cf24d502859`；保留上游 `COPYING`、`vendor/UPSTREAM` 和 `native/receiver/vendor/woc/LICENSE`。上游归档未包含 `NOTICE`，不创建上游 `NOTICE`。
- `native/receiver/vendor/cr-kit/src/log.h`、`native/receiver/vendor/cr-kit/src/log.cpp`：GPL-3.0-or-later，来源映射为上游 `vendor/cr/src/log.h` 与 `vendor/cr/src/log.cpp`。

## MPL-2.0

- `native/receiver/vendor/cr-kit/kit/yuv_atlas.h`、`native/receiver/vendor/cr-kit/kit/yuv_atlas.cpp` 与 `native/receiver/vendor/cr-kit/kit/frame_clock.h`：MPL-2.0，来源映射为上游 `vendor/cr/kit/` 下同名文件；仓库内保留 `native/receiver/vendor/cr-kit/LICENSE` 和 `native/receiver/vendor/cr-kit/LICENSES/MPL-2.0.txt`。
- `cluster-render` 客户端协议参考文件为 MPL-2.0；本项目自行实现最小 Node 8 客户端，不复制该参考文件代码。

## 上游来源映射

- 上游根目录：`/tmp/tcsf_turnview/src/bimmerhub-cam34-0.2.1-source/`（仅作为导入时核对来源，不写入仓库）。
- 上游 commit：`b4bc5ec3a774ca8c696b4dd06feb6cf24d502859`。
- `native/receiver/vendor/cr-kit` 是上游 `vendor/cr` 的精选依赖子集，仅包含 `kit/yuv_atlas.h`、`kit/yuv_atlas.cpp`、`kit/frame_clock.h`、`src/log.h`、`src/log.cpp`、`LICENSE` 和 `LICENSES/MPL-2.0.txt`；来源 commit 记录在 `vendor/UPSTREAM`，许可证文件分别来自上游 `vendor/cr/LICENSE` 与 `vendor/cr/LICENSES/MPL-2.0.txt`。

## 禁止复制

- TCsF 的 `indicators.js`、`sideview-camera.js`、`icam-warm.js`、`parking.js`、`mgu_render_client.js` 等文件为 UNLICENSED，仅用于核对协议事实，不复制其代码。
```

`.gitignore`：

```text
node_modules/
build/
out/
*.log
.DS_Store
app/package/data/
coverage/
```

`.github/workflows/ci.yml`：

```yaml
name: ci
on: [push, pull_request]
jobs:
  test:
    runs-on: ubuntu-latest
    strategy:
      matrix:
        node-version: [8.17.0, 20.x]
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: ${{ matrix.node-version }}
      - run: npm test
      - run: npm run check:node8
  receiver-host:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: make -C native/receiver test
```

`README.md`：

```markdown
# Side View Dual

Side View Dual 是面向 iDrive 7 MGU（原厂 360° 全景影像）的双屏侧视摄像头应用，根据转向灯自动切换左/右视角，并允许仪表屏和车机屏独立开关显示。

## 平台

- iDrive 7 MGU，原厂 360° 全景影像。
- Node.js >=8.7.0，用于 OAP 应用和 bridge helper。
- C++14 原生 receiver，目标 ABI 为 Ubuntu 18.04 amd64、GCC 7.5、glibc 2.27。

## 组件

- `app/package/`：OAP 应用，负责设置页、状态显示、转向灯状态机、摄像头会话和原厂优先级。
- `native/receiver/`：AVB 接收器，只解码一次并写入 `/dev/shm/mgu-video-sideview-dual` 的 3-slot I420 ring。
- `bridge/`：显示桥接 helper，通过 `mgu-render` 和 `cluster-render` 分别驱动车机屏与仪表屏。

## 测试

在仓库根目录执行：

    npm test
    npm run check:node8
    make -C native/receiver test

## 安全与部署边界

- 不卸载 `mgu-render` 或 `cluster-render`；它们是与原厂显示共用的公共服务。
- 部署前必须停用或卸载 Turn View，并确认 Turn View 进程不存在。
- 原厂 360°、泊车辅助和倒车始终拥有更高优先级；占用时本应用隐藏并释放资源。
- 实车验收必须在停车或有人协助时进行，不单独驾驶操作。

部署、健康检查、日志诊断和回滚步骤见 `docs/deployment.md`；13 项实车验收见 `docs/vehicle-acceptance.md`。
```

- [ ] **Step 4: 运行测试确认通过**

Run: `npm test && npm run check:node8`
Expected: PASS；`tools/check-node8.js` 输出 `Node 8 syntax check passed`。

- [ ] **Step 5: 提交**

```bash
git add .gitignore LICENSE NOTICE.md THIRD-PARTY-NOTICES.md package.json tools/run-tests.js tools/check-node8.js .github/workflows/ci.yml README.md tests/smoke.test.js
git commit -m "chore: bootstrap repository and Node 8 test harness"
```

---

### Task 2: 转向灯解码与 900 ms 方向锁存状态机

**Files:**
- Create: `app/package/javascript/indicators.js`
- Test: `tests/indicators.test.js`

**Interfaces:**
- Consumes: 无。
- Produces:
  - `decodeIndicators(status1, status2) -> 'off' | 'left' | 'right' | 'hazard'`
  - `createIndicatorStateMachine(options) -> { update(status1, status2, nowMs), tick(nowMs), snapshot() }`
  - `update`/`tick` 返回 `{ visible: boolean, perspective: 3|4|null, reason: 'active'|'direction_changed'|'hold'|'timeout'|'hazard'|'off', lastPerspective: 3|4 }`。

- [ ] **Step 1: 写失败的转向灯测试**

```javascript
'use strict';
const assert = require('assert');
const { decodeIndicators, createIndicatorStateMachine } = require('../app/package/javascript/indicators');

module.exports = async function run() {
    assert.strictEqual(decodeIndicators({ controlIndicateDirection: 1 }, null), 'left');
    assert.strictEqual(decodeIndicators({ controlIndicateDirection: 'CONTROL_INDICATE_DIRECTION_RIGHT' }, null), 'right');
    assert.strictEqual(decodeIndicators(null, { activeFunctionIndicateDirection: 22 }), 'left');
    assert.strictEqual(decodeIndicators({ controlIndicateDirection: 1 }, { activeFunctionIndicateDirection: 8 }), 'hazard');
    assert.strictEqual(decodeIndicators({ controlIndicateDirection: 8 }, null), 'hazard');

    const sm = createIndicatorStateMachine({ holdMs: 900 });
    let out = sm.update({ controlIndicateDirection: 1 }, null, 1000);
    assert.deepStrictEqual(out, { visible: true, perspective: 3, reason: 'active', lastPerspective: 3 });
    out = sm.tick(1500);
    assert.strictEqual(out.visible, true);
    assert.strictEqual(out.perspective, 3);
    out = sm.tick(1900);
    assert.strictEqual(out.visible, false);
    assert.strictEqual(out.reason, 'timeout');

    const continuous = createIndicatorStateMachine({ holdMs: 900 });
    continuous.update({ controlIndicateDirection: 1 }, null, 1000);
    continuous.tick(1700);
    continuous.update({ controlIndicateDirection: 1 }, null, 1750);
    assert.strictEqual(continuous.tick(2600).visible, true);
    assert.strictEqual(continuous.tick(2650).visible, false);

    const switched = createIndicatorStateMachine({ holdMs: 900 });
    switched.update({ controlIndicateDirection: 1 }, null, 1000);
    out = switched.update({ controlIndicateDirection: 2 }, null, 1100);
    assert.strictEqual(out.perspective, 4);
    assert.strictEqual(out.reason, 'direction_changed');

    out = switched.update({ controlIndicateDirection: 8 }, null, 1200);
    assert.strictEqual(out.visible, false);
    assert.strictEqual(out.reason, 'hazard');
    assert.strictEqual(out.lastPerspective, 4);
};
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node -e "require('./tests/indicators.test.js').run().catch(function(e){console.error(e.message);process.exit(1)})"`
Expected: FAIL，提示 `Cannot find module '../app/package/javascript/indicators'`。

- [ ] **Step 3: 写最小实现**

```javascript
'use strict';

const CONTROL = { 0: 'off', 1: 'left', 2: 'right', 3: 'left', 4: 'right', 8: 'hazard' };
const ACTIVE = {
    0: 'off',
    7: 'left', 8: 'right', 9: 'left', 10: 'right',
    18: 'left', 19: 'right', 20: 'left', 21: 'right', 22: 'left', 23: 'right'
};

function unwrap(value) {
    return value && typeof value === 'object' ? (value.name || value.value) : value;
}

function decodeOne(value, table) {
    const v = unwrap(value);
    if (typeof v === 'number') return table[v] || 'unknown';
    if (typeof v === 'string') {
        const upper = v.toUpperCase();
        const num = Number(upper);
        if (upper !== '' && !isNaN(num)) return table[num] || 'unknown';
        if (upper === 'OFF' || /(^|_)OFF$/.test(upper)) return 'off';
        if (upper.indexOf('HAZARD') >= 0 || upper.indexOf('WARNING') >= 0) return 'hazard';
        if (upper.indexOf('LEFT') >= 0) return 'left';
        if (upper.indexOf('RIGHT') >= 0) return 'right';
    }
    return 'unknown';
}

function decodeIndicators(status1, status2) {
    const states = [];
    [status1, status2].forEach(function (status) {
        if (!status) return;
        states.push(decodeOne(status.controlIndicateDirection, CONTROL));
        states.push(decodeOne(status.activeFunctionIndicateDirection, ACTIVE));
    });
    if (states.indexOf('hazard') >= 0) return 'hazard';
    const left = states.indexOf('left') >= 0;
    const right = states.indexOf('right') >= 0;
    if (left && right) return 'hazard';
    if (left) return 'left';
    if (right) return 'right';
    return 'off';
}

function createIndicatorStateMachine(options) {
    const holdMs = options && options.holdMs ? options.holdMs : 900;
    let direction = null;
    let lastSeen = 0;
    let lastPerspective = 3;

    function apply(nextDirection, nowMs) {
        if (nextDirection === 'hazard') {
            direction = null;
            return { visible: false, perspective: null, reason: 'hazard', lastPerspective: lastPerspective };
        }
        if (nextDirection === 'left' || nextDirection === 'right') {
            const perspective = nextDirection === 'left' ? 3 : 4;
            const changed = direction !== null && direction !== nextDirection;
            direction = nextDirection;
            lastSeen = nowMs;
            lastPerspective = perspective;
            return {
                visible: true,
                perspective: perspective,
                reason: changed ? 'direction_changed' : 'active',
                lastPerspective: lastPerspective
            };
        }
        if (direction !== null && nowMs - lastSeen < holdMs) {
            return {
                visible: true,
                perspective: lastPerspective,
                reason: 'hold',
                lastPerspective: lastPerspective
            };
        }
        direction = null;
        return { visible: false, perspective: null, reason: 'timeout', lastPerspective: lastPerspective };
    }

    return {
        update: function (status1, status2, nowMs) {
            return apply(decodeIndicators(status1, status2), nowMs);
        },
        tick: function (nowMs) {
            return apply('off', nowMs);
        },
        snapshot: function () {
            return {
                direction: direction,
                lastPerspective: lastPerspective,
                lastSeen: lastSeen,
                visible: direction !== null
            };
        }
    };
}

module.exports = { decodeIndicators, createIndicatorStateMachine };
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node -e "require('./tests/indicators.test.js').run().then(function(){console.log('PASS indicators')}).catch(function(e){console.error(e.stack);process.exit(1)})"`
Expected: PASS，输出 `PASS indicators`。

- [ ] **Step 5: 提交**

```bash
git add app/package/javascript/indicators.js tests/indicators.test.js
git commit -m "feat: add indicator decoder and 900ms hold state machine"
```

---

### Task 3: 原厂优先级分类与 Turn View 进程冲突检测

**Files:**
- Create: `app/package/javascript/priority.js`
- Create: `app/package/javascript/conflict.js`
- Test: `tests/priority.test.js`
- Test: `tests/conflict.test.js`

**Interfaces:**
- Consumes: 无。
- Produces:
  - `classifyCameraState(state, expected) -> { yield: boolean, reason: string }`
  - `classifyPriority(input) -> { yield: boolean, reason: string }`，`input` 为 `{ cameraState, expected, parkingActive, reverseActive, conflict }`。
  - `findTurnViewConflicts(options) -> Array<{ pid: number, cmdline: string }>`，`options` 支持 `{ procRoot, selfPid }`。

- [ ] **Step 1: 写失败的优先级与冲突测试**

```javascript
'use strict';
const assert = require('assert');
const { classifyCameraState, classifyPriority } = require('../app/package/javascript/priority');

module.exports = async function run() {
    assert.deepStrictEqual(
        classifyCameraState({ application: 'TOPREARVIEW', mode: 'MODE_MOSAIK', perspective: 1 }, null),
        { yield: true, reason: 'factory_camera' }
    );
    assert.deepStrictEqual(
        classifyCameraState({ application: 'DR_STANDBY', mode: 'MODE_MOSAIK', perspective: 7 }, null),
        { yield: false, reason: 'idle_standby' }
    );
    assert.deepStrictEqual(
        classifyCameraState({ application: 'DR_ACTIVE', mode: 'MODE_MOSAIK', perspective: 3 }, { active: true, perspective: 3 }),
        { yield: false, reason: 'self_active' }
    );
    assert.strictEqual(
        classifyCameraState({ application: 'DR_ACTIVE', mode: 'MODE_MOSAIK', perspective: 1 }, { active: true, perspective: 3 }).yield,
        true
    );
    assert.strictEqual(classifyPriority({ parkingActive: true }).yield, true);
    assert.strictEqual(classifyPriority({ reverseActive: true }).yield, true);
    assert.strictEqual(classifyPriority({ conflict: true }).reason, 'turnview_conflict');
};
```

```javascript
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
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node -e "require('./tests/priority.test.js').run().catch(function(e){console.error(e.message);process.exit(1)})"`
Expected: FAIL，提示 `Cannot find module '../app/package/javascript/priority'`。

- [ ] **Step 3: 写最小实现**

`app/package/javascript/priority.js`：

```javascript
'use strict';

const FACTORY_NAME = /^(TOPREARVIEW|SIDEVIEW|RFK|OFFROAD|REMOTE360)$/i;
const FACTORY_NUMBER = [1, 2, 3, 20, 60];

function unwrap(value) {
    return value && typeof value === 'object' ? (value.name || value.value) : value;
}

function normalizeMode(value) {
    const v = unwrap(value);
    if (v === 50 || v === '50') return 'MODE_MOSAIK';
    return typeof v === 'string' ? v.toUpperCase() : v;
}

function classifyCameraState(state, expected) {
    if (!state) return { yield: false, reason: 'no_state' };
    const v = state.v || state;
    const rawApp = unwrap(v.application);
    const appText = typeof rawApp === 'string' ? rawApp.toUpperCase() : '';
    const appNumber = typeof rawApp === 'number' ? rawApp : Number(rawApp);
    const mode = normalizeMode(v.mode);
    const perspective = Number(unwrap(v.perspective));

    if (FACTORY_NAME.test(appText)) return { yield: true, reason: 'factory_camera' };
    if (typeof rawApp === 'number' && FACTORY_NUMBER.indexOf(rawApp) >= 0) {
        return { yield: true, reason: 'factory_camera' };
    }
    if (appText === 'DR_ACTIVE' || rawApp === 51 || rawApp === '51') {
        const ours = expected && expected.active && mode === 'MODE_MOSAIK' && perspective === expected.perspective;
        return ours ? { yield: false, reason: 'self_active' } : { yield: true, reason: 'other_active' };
    }
    if (appText === 'DR_STANDBY' || rawApp === 50 || rawApp === '50') {
        const idle = mode === 'MODE_MOSAIK' && perspective === 7;
        const selfStandby = expected && expected.active && mode === 'MODE_MOSAIK' && perspective === expected.perspective;
        return idle || selfStandby ? { yield: false, reason: 'idle_standby' } : { yield: true, reason: 'other_standby' };
    }
    if (appText === 'OFF' || rawApp === 0 || rawApp === '0') return { yield: false, reason: 'off' };
    if (!isNaN(appNumber) && FACTORY_NUMBER.indexOf(appNumber) >= 0) {
        return { yield: true, reason: 'factory_camera' };
    }
    return { yield: true, reason: 'unknown_camera_state' };
}

function classifyPriority(input) {
    const data = input || {};
    if (data.conflict) return { yield: true, reason: 'turnview_conflict' };
    if (data.parkingActive) return { yield: true, reason: 'parking_active' };
    if (data.reverseActive) return { yield: true, reason: 'reverse_active' };
    return classifyCameraState(data.cameraState, data.expected);
}

module.exports = { classifyCameraState, classifyPriority };
```

`app/package/javascript/conflict.js`：

```javascript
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
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node -e "Promise.all([require('./tests/priority.test.js').run(),require('./tests/conflict.test.js').run()]).then(function(){console.log('PASS priority/conflict')}).catch(function(e){console.error(e.stack);process.exit(1)})"`
Expected: PASS，输出 `PASS priority/conflict`。

- [ ] **Step 5: 提交**

```bash
git add app/package/javascript/priority.js app/package/javascript/conflict.js tests/priority.test.js tests/conflict.test.js
git commit -m "feat: classify factory camera priority and detect Turn View"
```

---

### Task 4: 配置校验、几何 clamp 与原子持久化

**Files:**
- Create: `app/package/javascript/config.js`
- Create: `app/package/javascript/config-store.js`
- Test: `tests/config.test.js`

**Interfaces:**
- Consumes: 无。
- Produces:
  - `DEFAULT_CONFIG`：固定默认配置。
  - `ConfigError`：`code === 'invalid_config'`。
  - `validateConfig(input) -> config`：校验完整或部分配置，返回标准化后的新对象。
  - `updateConfig(current, patch) -> config`：深合并 `mgu` / `cluster` 并重新 clamp。
  - `clampGeometry(geometry, screen) -> {x, y, w, h, radius}`：`screen` 默认 `{width:1920, height:720}`。
  - `createConfigStore(options) -> {file, load(), save(config)}`：`options.dataDir` 优先于 `SIDEDUAL_DATA_DIR`，`save` 使用临时文件 + `fsync` + `rename` 原子替换。

- [ ] **Step 1: 写失败的配置测试**

```javascript
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
    DEFAULT_CONFIG,
    ConfigError,
    validateConfig,
    updateConfig,
    clampGeometry
} = require('../app/package/javascript/config');
const { createConfigStore } = require('../app/package/javascript/config-store');

module.exports = async function run() {
    assert.deepStrictEqual(DEFAULT_CONFIG.mgu, { enabled: true, x: 640, y: 432, w: 640, h: 240, radius: 16 });
    assert.deepStrictEqual(DEFAULT_CONFIG.cluster, { enabled: true, x: 544, y: 36, w: 544, h: 204 });
    assert.strictEqual(DEFAULT_CONFIG.prewarmAttach, true);

    const clamped = updateConfig(DEFAULT_CONFIG, {
        mgu: { w: 100, x: -100, y: 9999, radius: 99 }
    });
    assert.deepStrictEqual(clamped.mgu, { enabled: true, x: 0, y: 600, w: 320, h: 120, radius: 32 });

    const partial = updateConfig(clamped, {
        mgu: { w: 800, y: 9999 },
        cluster: { enabled: false }
    });
    assert.strictEqual(partial.mgu.w, 800);
    assert.strictEqual(partial.mgu.h, 300);
    assert.strictEqual(partial.mgu.y, 420);
    assert.strictEqual(partial.mgu.radius, 32);
    assert.strictEqual(partial.cluster.enabled, false);

    const wide = validateConfig({ mgu: { w: 4000, radius: -5 } });
    assert.strictEqual(wide.mgu.w, 1920);
    assert.strictEqual(wide.mgu.h, 720);
    assert.strictEqual(wide.mgu.y, 0);
    assert.strictEqual(wide.mgu.radius, 0);
    assert.deepStrictEqual(
        clampGeometry({ x: 1900, y: -20, w: 544, h: 204, radius: 12 }),
        { x: 1376, y: 0, w: 544, h: 204, radius: 12 }
    );

    assert.throws(function () {
        validateConfig({ mgu: { enabled: 'yes' } });
    }, function (err) {
        return err instanceof ConfigError && err.code === 'invalid_config';
    });
    assert.throws(function () {
        validateConfig({ mgu: { w: 'wide' } });
    }, function (err) {
        return err.code === 'invalid_config';
    });

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sideview-config-'));
    const store = createConfigStore({ dataDir: dir });
    store.save(partial);
    assert.deepStrictEqual(store.load(), partial);
    assert.deepStrictEqual(fs.readdirSync(dir), ['settings.json']);
    fs.writeFileSync(store.file, '{broken', 'utf8');
    assert.deepStrictEqual(store.load(), DEFAULT_CONFIG);
};
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node -e "require('./tests/config.test.js').run().catch(function(e){console.error(e.message);process.exit(1)})"`
Expected: FAIL，提示 `Cannot find module '../app/package/javascript/config'`。

- [ ] **Step 3: 写最小实现**

`app/package/javascript/config.js`：

```javascript
'use strict';

const SCREEN = { width: 1920, height: 720 };
const ASPECT_W = 1088;
const ASPECT_H = 408;
const MIN_W = 320;
const MAX_W = 1920;
const MIN_RADIUS = 0;
const MAX_RADIUS = 32;

const DEFAULT_CONFIG = {
    mgu: { enabled: true, x: 640, y: 432, w: 640, h: 240, radius: 16 },
    cluster: { enabled: true, x: 544, y: 36, w: 544, h: 204 },
    prewarmAttach: true
};

function ConfigError(message) {
    Error.call(this, message);
    this.name = 'ConfigError';
    this.code = 'invalid_config';
    this.message = message;
}
ConfigError.prototype = Object.create(Error.prototype);
ConfigError.prototype.constructor = ConfigError;

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertKeys(value, allowed, name) {
    if (!isObject(value)) throw new ConfigError(name + ' must be an object');
    Object.keys(value).forEach(function (key) {
        if (allowed.indexOf(key) < 0) throw new ConfigError('unknown key ' + name + '.' + key);
    });
}

function asInteger(value, name) {
    const n = typeof value === 'number' ? value : Number(value);
    if (typeof value === 'boolean' || value === '' || !isFinite(n)) {
        throw new ConfigError(name + ' must be a finite integer');
    }
    if (Math.floor(n) !== n) throw new ConfigError(name + ' must be an integer');
    return n;
}

function asBoolean(value, name) {
    if (typeof value !== 'boolean') throw new ConfigError(name + ' must be boolean');
    return value;
}

function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
}

function clampGeometry(geometry, screen) {
    const bounds = screen || SCREEN;
    const width = clamp(asInteger(geometry.w, 'geometry.w'), MIN_W, MAX_W);
    const height = Math.round(width * ASPECT_H / ASPECT_W);
    const x = clamp(asInteger(geometry.x, 'geometry.x'), 0, bounds.width - width);
    const y = clamp(asInteger(geometry.y, 'geometry.y'), 0, bounds.height - height);
    const radius = clamp(asInteger(geometry.radius, 'geometry.radius'), MIN_RADIUS, MAX_RADIUS);
    return { x: x, y: y, w: width, h: height, radius: radius };
}

function normalizeMgu(input, base) {
    assertKeys(input, ['enabled', 'x', 'y', 'w', 'h', 'radius'], 'mgu');
    const merged = Object.assign({}, base, input);
    const geometry = clampGeometry(merged, SCREEN);
    return {
        enabled: asBoolean(merged.enabled, 'mgu.enabled'),
        x: geometry.x,
        y: geometry.y,
        w: geometry.w,
        h: geometry.h,
        radius: geometry.radius
    };
}

function normalizeCluster(input, base) {
    assertKeys(input, ['enabled', 'x', 'y', 'w', 'h'], 'cluster');
    const merged = Object.assign({}, base, input);
    return {
        enabled: asBoolean(merged.enabled, 'cluster.enabled'),
        x: asInteger(base.x, 'cluster.x'),
        y: asInteger(base.y, 'cluster.y'),
        w: asInteger(base.w, 'cluster.w'),
        h: asInteger(base.h, 'cluster.h')
    };
}

function normalizeConfig(input, base) {
    const source = input === undefined ? {} : input;
    assertKeys(source, ['mgu', 'cluster', 'prewarmAttach'], 'config');
    const fallback = base || DEFAULT_CONFIG;
    return {
        mgu: normalizeMgu(source.mgu || {}, fallback.mgu),
        cluster: normalizeCluster(source.cluster || {}, fallback.cluster),
        prewarmAttach: asBoolean(
            source.prewarmAttach === undefined ? fallback.prewarmAttach : source.prewarmAttach,
            'prewarmAttach'
        )
    };
}

function validateConfig(input) {
    return normalizeConfig(input, DEFAULT_CONFIG);
}

function updateConfig(current, patch) {
    return normalizeConfig(patch || {}, current || DEFAULT_CONFIG);
}

module.exports = {
    DEFAULT_CONFIG: clone(DEFAULT_CONFIG),
    ConfigError: ConfigError,
    validateConfig: validateConfig,
    updateConfig: updateConfig,
    clampGeometry: clampGeometry
};
```

`app/package/javascript/config-store.js`：

```javascript
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DEFAULT_CONFIG, validateConfig } = require('./config');

function mkdirp(dir) {
    if (fs.existsSync(dir)) return;
    const parent = path.dirname(dir);
    if (parent && parent !== dir) mkdirp(parent);
    try {
        fs.mkdirSync(dir, 0o755);
    } catch (err) {
        if (err.code !== 'EEXIST') throw err;
    }
}

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

function createConfigStore(options) {
    const opts = options || {};
    const dataDir = opts.dataDir || process.env.SIDEDUAL_DATA_DIR || path.join(os.homedir(), '.sideview-dual');
    const file = opts.file || path.join(dataDir, 'settings.json');

    function load() {
        try {
            const raw = fs.readFileSync(file, 'utf8');
            return validateConfig(JSON.parse(raw));
        } catch (err) {
            return clone(DEFAULT_CONFIG);
        }
    }

    function save(config) {
        const normalized = validateConfig(config);
        mkdirp(path.dirname(file));
        const tmp = file + '.tmp-' + process.pid + '-' + Date.now();
        const fd = fs.openSync(tmp, 'wx', 0o600);
        try {
            fs.writeFileSync(fd, JSON.stringify(normalized, null, 2) + '\n', 'utf8');
            fs.fsyncSync(fd);
        } finally {
            fs.closeSync(fd);
        }
        fs.renameSync(tmp, file);
        return normalized;
    }

    return { file: file, load: load, save: save };
}

module.exports = { createConfigStore: createConfigStore };
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node -e "require('./tests/config.test.js').run().then(function(){console.log('PASS config')}).catch(function(e){console.error(e.stack);process.exit(1)})"`
Expected: PASS，输出 `PASS config`。

- [ ] **Step 5: 提交**

```bash
git add app/package/javascript/config.js app/package/javascript/config-store.js tests/config.test.js
git commit -m "feat: validate and persist display configuration"
```

---

### Task 5: ICAM2Proxy 摄像头会话、预热、让权与 cookie 恢复

**Files:**
- Create: `app/package/javascript/cookie-store.js`
- Create: `app/package/javascript/camera-adapter.js`
- Create: `app/package/javascript/camera-session.js`
- Create: `app/package/javascript/indicator-adapter.js`
- Test: `tests/camera.test.js`

**Interfaces:**
- Consumes: `ICAM2Proxy` 的 `clientAttach`、`changeState`、`clientDetach`；`de.bmw.body.Light` 的两个 indicator 属性。
- Produces:
  - `createCookieStore(options) -> {file, load(), save(cookie), clear()}`；cookie 必须是 `uint32`。
  - `createCameraAdapter(proxy, options) -> {attach(), changeState(cookie, desiredState), detach(cookie)}`；超时错误 `code === 'camera_timeout'`。
  - `createCameraSession(options) -> {prewarm(), activate(perspective), standby(perspective), yield(), release(), isWarm(at), snapshot(), cleanupUncertain()}`。
  - `createIndicatorAdapter(proxy, onChange, options) -> {start(), stop(), snapshot()}`。

- [ ] **Step 1: 写失败的摄像头会话测试**

```javascript
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createCookieStore } = require('../app/package/javascript/cookie-store');
const { createCameraAdapter, CameraError } = require('../app/package/javascript/camera-adapter');
const { createCameraSession } = require('../app/package/javascript/camera-session');
const { createIndicatorAdapter } = require('../app/package/javascript/indicator-adapter');

async function expectReject(promise, code) {
    let error = null;
    try {
        await promise;
    } catch (err) {
        error = err;
    }
    assert.ok(error, 'expected rejection ' + code);
    assert.strictEqual(error.code, code);
    return error;
}

function fakeAdapter() {
    const calls = [];
    return {
        calls: calls,
        attachCalls: 0,
        attach: function () {
            calls.push(['attach']);
            this.attachCalls += 1;
            return Promise.resolve(7);
        },
        changeState: function (cookie, desired) {
            calls.push(['changeState', cookie, desired]);
            return Promise.resolve();
        },
        detach: function (cookie) {
            calls.push(['detach', cookie]);
            return Promise.resolve();
        }
    };
}

module.exports = async function run() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sideview-cookie-'));
    const store = createCookieStore({ dataDir: dir });
    store.save(42);
    assert.strictEqual(store.load(), 42);
    assert.throws(function () { store.save(-1); }, function (e) { return e.code === 'invalid_cookie'; });
    assert.throws(function () { store.save(1.5); }, function (e) { return e.code === 'invalid_cookie'; });
    fs.writeFileSync(store.file, '{bad', 'utf8');
    assert.strictEqual(store.load(), null);
    assert.deepStrictEqual(fs.readdirSync(dir).filter(function (n) { return n.indexOf('.tmp-') >= 0; }), []);

    const adapter = fakeAdapter();
    let now = 1000;
    const session = createCameraSession({ adapter: adapter, cookieStore: store, warmupMs: 10000, now: function () { return now; } });
    await session.prewarm();
    assert.strictEqual(adapter.calls[0][0], 'attach');
    assert.strictEqual(store.load(), 7);
    assert.strictEqual(session.snapshot().state, 'PREWARM');
    assert.strictEqual(session.isWarm(), false);
    await expectReject(session.activate(3), 'not_warm');
    now = 11000;
    assert.strictEqual(session.isWarm(), true);
    await session.activate(3);
    assert.strictEqual(session.snapshot().state, 'ACTIVE');
    assert.deepStrictEqual(adapter.calls[1], ['changeState', 7, {
        application: 'DR_ACTIVE', mode: 'MODE_MOSAIK', perspective: 3
    }]);
    await session.yield();
    assert.deepStrictEqual(adapter.calls[2], ['changeState', 7, {
        application: 'DR_STANDBY', mode: 'MODE_MOSAIK', perspective: 3
    }]);
    assert.deepStrictEqual(adapter.calls[3], ['detach', 7]);
    assert.strictEqual(session.snapshot().state, 'DETACHED');
    assert.strictEqual(store.load(), null);

    const prewarmOnly = fakeAdapter();
    const session2 = createCameraSession({ adapter: prewarmOnly, cookieStore: store, warmupMs: 10, now: function () { return 5000; } });
    await session2.prewarm();
    await session2.yield();
    assert.strictEqual(prewarmOnly.calls.some(function (c) { return c[0] === 'changeState'; }), false);
    assert.strictEqual(prewarmOnly.calls[1][0], 'detach');

    store.save(55);
    const staleAdapter = fakeAdapter();
    staleAdapter.detach = function (cookie) {
        staleAdapter.calls.push(['detach', cookie]);
        return Promise.reject(new CameraError('camera_timeout', 'detach timed out'));
    };
    const session3 = createCameraSession({ adapter: staleAdapter, cookieStore: store, now: function () { return 2000; } });
    await expectReject(session3.prewarm(), 'camera_timeout');
    assert.strictEqual(staleAdapter.attachCalls, 0);
    assert.strictEqual(session3.snapshot().state, 'UNCERTAIN');

    store.clear();
    const timeoutAdapter = fakeAdapter();
    timeoutAdapter.changeState = function (cookie, desired) {
        timeoutAdapter.calls.push(['changeState', cookie, desired]);
        return Promise.reject(new CameraError('camera_timeout', 'changeState timed out'));
    };
    const session4 = createCameraSession({ adapter: timeoutAdapter, cookieStore: store, warmupMs: 0, now: function () { return 3000; } });
    await session4.prewarm();
    await expectReject(session4.activate(4), 'camera_timeout');
    assert.strictEqual(session4.snapshot().state, 'DETACHED');
    assert.strictEqual(timeoutAdapter.calls[2][0], 'detach');

    const blockedAdapter = fakeAdapter();
    blockedAdapter.changeState = function () {
        return Promise.reject(new CameraError('camera_timeout', 'changeState timed out'));
    };
    blockedAdapter.detach = function () {
        return Promise.reject(new CameraError('camera_timeout', 'detach timed out'));
    };
    const session5 = createCameraSession({ adapter: blockedAdapter, cookieStore: store, warmupMs: 0, now: function () { return 4000; } });
    await session5.prewarm();
    await expectReject(session5.activate(3), 'camera_timeout');
    assert.strictEqual(session5.snapshot().state, 'UNCERTAIN');
    const attachCount = blockedAdapter.attachCalls;
    await expectReject(session5.prewarm(), 'camera_uncertain');
    assert.strictEqual(blockedAdapter.attachCalls, attachCount);

    const proxy = {
        clientAttach: function (arg) {
            assert.deepStrictEqual(arg, { type: 'CLIENT_INDIRECT' });
            return Promise.resolve({ cookie: 0xffffffff });
        },
        changeState: function (arg) {
            assert.strictEqual(arg.cookie, 0xffffffff);
            assert.deepStrictEqual(arg.desiredState, { application: 'DR_STANDBY' });
            return Promise.resolve();
        },
        clientDetach: function () { return Promise.resolve(); }
    };
    const direct = createCameraAdapter(proxy);
    assert.strictEqual(await direct.attach(), 0xffffffff);
    await direct.changeState(0xffffffff, { application: 'DR_STANDBY' });
    await direct.detach(0xffffffff);

    const subscriptions = [];
    const unsubscribed = [];
    const lightProxy = {
        StatusFunctionsIndicators: {
            subscribe: function (cb) { subscriptions.push(cb); return function () { unsubscribed.push(1); }; }
        },
        StatusFunctionsIndicators2: {
            subscribe: function (cb) { subscriptions.push(cb); return function () { unsubscribed.push(2); }; }
        }
    };
    const seen = [];
    const indicators = createIndicatorAdapter(lightProxy, function (s1, s2) {
        seen.push([s1, s2]);
    });
    indicators.start();
    subscriptions[0]({ controlIndicateDirection: 1 });
    subscriptions[1]({ activeFunctionIndicateDirection: 8 });
    assert.strictEqual(seen[seen.length - 1][0].controlIndicateDirection, 1);
    assert.strictEqual(seen[seen.length - 1][1].activeFunctionIndicateDirection, 8);
    indicators.stop();
    assert.strictEqual(unsubscribed.length, 2);
};
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node -e "require('./tests/camera.test.js').run().catch(function(e){console.error(e.message);process.exit(1)})"`
Expected: FAIL，提示 `Cannot find module '../app/package/javascript/cookie-store'`。

- [ ] **Step 3: 写最小实现**

`app/package/javascript/cookie-store.js`：

```javascript
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

function CookieError(message) {
    Error.call(this, message);
    this.name = 'CookieError';
    this.code = 'invalid_cookie';
    this.message = message;
}
CookieError.prototype = Object.create(Error.prototype);
CookieError.prototype.constructor = CookieError;

function validateCookie(cookie) {
    if (typeof cookie !== 'number' || !isFinite(cookie) || Math.floor(cookie) !== cookie ||
        cookie < 0 || cookie > 0xffffffff) {
        throw new CookieError('cookie must be a uint32');
    }
    return cookie;
}

function mkdirp(dir) {
    if (fs.existsSync(dir)) return;
    const parent = path.dirname(dir);
    if (parent && parent !== dir) mkdirp(parent);
    try {
        fs.mkdirSync(dir, 0o700);
    } catch (err) {
        if (err.code !== 'EEXIST') throw err;
    }
}

function createCookieStore(options) {
    const opts = options || {};
    const dataDir = opts.dataDir || process.env.SIDEDUAL_DATA_DIR || path.join(os.homedir(), '.sideview-dual');
    const file = opts.file || path.join(dataDir, 'camera-cookie.json');

    function load() {
        try {
            const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
            return validateCookie(parsed.cookie);
        } catch (err) {
            return null;
        }
    }

    function save(cookie) {
        const value = validateCookie(cookie);
        mkdirp(path.dirname(file));
        const tmp = file + '.tmp-' + process.pid + '-' + Date.now();
        const fd = fs.openSync(tmp, 'wx', 0o600);
        try {
            fs.writeFileSync(fd, JSON.stringify({ cookie: value }) + '\n', 'utf8');
            fs.fsyncSync(fd);
        } finally {
            fs.closeSync(fd);
        }
        fs.renameSync(tmp, file);
        return value;
    }

    function clear() {
        try {
            fs.unlinkSync(file);
        } catch (err) {
            if (err.code !== 'ENOENT') throw err;
        }
    }

    return { file: file, load: load, save: save, clear: clear };
}

module.exports = { CookieError: CookieError, validateCookie: validateCookie, createCookieStore: createCookieStore };
```

`app/package/javascript/camera-adapter.js`：

```javascript
'use strict';

function CameraError(code, message) {
    Error.call(this, message);
    this.name = 'CameraError';
    this.code = code;
    this.message = message;
}
CameraError.prototype = Object.create(Error.prototype);
CameraError.prototype.constructor = CameraError;

function isPromise(value) {
    return value && typeof value.then === 'function';
}

function createCameraAdapter(proxy, options) {
    const opts = options || {};
    const defaultTimeout = opts.timeoutMs || 4000;
    const schedule = opts.setTimeout || setTimeout;
    const cancel = opts.clearTimeout || clearTimeout;

    function invoke(method, arg, timeoutMs) {
        return new Promise(function (resolve, reject) {
            if (!proxy || typeof proxy[method] !== 'function') {
                reject(new CameraError('camera_unavailable', 'ICAM2Proxy.' + method + ' unavailable'));
                return;
            }
            let settled = false;
            let timer = null;
            function finish(err, value) {
                if (settled) return;
                settled = true;
                if (timer !== null) cancel(timer);
                if (err) {
                    reject(err instanceof CameraError ? err :
                        new CameraError('camera_call_failed', err.message || String(err)));
                } else {
                    resolve(value);
                }
            }
            timer = schedule(function () {
                finish(new CameraError('camera_timeout', method + ' timed out'));
            }, timeoutMs || defaultTimeout);
            try {
                const result = proxy[method].length >= 2 ?
                    proxy[method](arg, function (err, value) {
                        if (err) finish(err);
                        else finish(null, value);
                    }) :
                    proxy[method](arg);
                if (isPromise(result)) {
                    result.then(function (value) { finish(null, value); }, function (err) { finish(err); });
                } else if (result !== undefined) {
                    finish(null, result);
                }
            } catch (err) {
                finish(err);
            }
        });
    }

    function cookieOf(result) {
        const cookie = result && typeof result === 'object' ? result.cookie : result;
        if (typeof cookie !== 'number' || !isFinite(cookie) || Math.floor(cookie) !== cookie ||
            cookie < 0 || cookie > 0xffffffff) {
            throw new CameraError('invalid_cookie', 'ICAM2Proxy returned an invalid cookie');
        }
        return cookie;
    }

    return {
        attach: function (timeoutMs) {
            return invoke('clientAttach', { type: 'CLIENT_INDIRECT' }, timeoutMs).then(cookieOf);
        },
        changeState: function (cookie, desiredState, timeoutMs) {
            return invoke('changeState', { cookie: cookie, desiredState: desiredState }, timeoutMs);
        },
        detach: function (cookie, timeoutMs) {
            return invoke('clientDetach', { cookie: cookie }, timeoutMs);
        }
    };
}

module.exports = { CameraError: CameraError, createCameraAdapter: createCameraAdapter };
```

`app/package/javascript/camera-session.js`：

```javascript
'use strict';
const { CameraError } = require('./camera-adapter');

function createCameraSession(options) {
    const opts = options || {};
    const adapter = opts.adapter;
    const cookieStore = opts.cookieStore || null;
    const warmupMs = opts.warmupMs === undefined ? 10000 : opts.warmupMs;
    const now = opts.now || Date.now;
    const onState = opts.onState || function () {};
    let cookie = null;
    let state = 'DETACHED';
    let warmupUntil = 0;
    let lastPerspective = 3;
    let activePerspective = null;
    let reason = 'initial';

    function snapshot() {
        return {
            state: state,
            cookie: cookie,
            warmupUntil: warmupUntil,
            lastPerspective: lastPerspective,
            activePerspective: activePerspective,
            reason: reason
        };
    }

    function setState(next, nextReason) {
        state = next;
        reason = nextReason;
        onState(snapshot());
    }

    function saveCookie(value) {
        cookie = value;
        if (cookieStore) cookieStore.save(value);
    }

    function clearCookie() {
        cookie = null;
        if (cookieStore) cookieStore.clear();
    }

    async function recoverStale() {
        if (cookie !== null) return;
        const stored = cookieStore ? cookieStore.load() : null;
        if (stored === null || stored === undefined) return;
        cookie = stored;
        try {
            await adapter.detach(stored);
            clearCookie();
        } catch (err) {
            setState('UNCERTAIN', 'stale_cookie_detach_failed');
            throw err;
        }
    }

    async function attach() {
        if (state === 'UNCERTAIN') {
            throw new CameraError('camera_uncertain', 'camera state is uncertain; cleanup required');
        }
        if (cookie !== null) return cookie;
        try {
            const value = await adapter.attach();
            saveCookie(value);
            warmupUntil = now() + warmupMs;
            activePerspective = null;
            setState('PREWARM', 'attached');
            return value;
        } catch (err) {
            setState('UNCERTAIN', err.code || 'attach_failed');
            throw err;
        }
    }

    async function prewarm() {
        await recoverStale();
        return attach();
    }

    async function cleanupUncertain() {
        if (cookie === null) return false;
        try {
            await adapter.detach(cookie);
            clearCookie();
            setState('DETACHED', 'recovered');
            return true;
        } catch (err) {
            setState('UNCERTAIN', 'cleanup_failed');
            return false;
        }
    }

    async function activate(perspective) {
        if (perspective !== 3 && perspective !== 4) {
            throw new CameraError('invalid_perspective', 'perspective must be 3 or 4');
        }
        if (state === 'UNCERTAIN') {
            throw new CameraError('camera_uncertain', 'camera state is uncertain; cleanup required');
        }
        if (cookie === null || now() < warmupUntil) {
            throw new CameraError('not_warm', 'camera is not warm yet');
        }
        try {
            await adapter.changeState(cookie, {
                application: 'DR_ACTIVE',
                mode: 'MODE_MOSAIK',
                perspective: perspective
            });
            activePerspective = perspective;
            lastPerspective = perspective;
            setState('ACTIVE', 'active');
        } catch (err) {
            setState('UNCERTAIN', err.code || 'change_state_failed');
            await cleanupUncertain();
            throw err;
        }
    }

    async function standby(perspective) {
        if (state !== 'ACTIVE' || cookie === null) {
            activePerspective = null;
            return;
        }
        const selected = perspective === 3 || perspective === 4 ? perspective : lastPerspective;
        try {
            await adapter.changeState(cookie, {
                application: 'DR_STANDBY',
                mode: 'MODE_MOSAIK',
                perspective: selected
            });
            activePerspective = null;
            lastPerspective = selected;
            setState('PREWARM', 'standby');
        } catch (err) {
            setState('UNCERTAIN', err.code || 'standby_failed');
            await cleanupUncertain();
            throw err;
        }
    }

    async function yieldSession() {
        if (state === 'ACTIVE') {
            try {
                await standby(lastPerspective);
            } catch (err) {
                // standby() already attempted cleanup; detach below only when a cookie remains.
            }
        }
        if (cookie !== null) {
            try {
                await adapter.detach(cookie);
                clearCookie();
                setState('DETACHED', 'yielded');
            } catch (err) {
                setState('UNCERTAIN', 'yield_detach_failed');
                throw err;
            }
        } else if (state !== 'UNCERTAIN') {
            setState('DETACHED', 'yielded');
        }
    }

    function isWarm(at) {
        return cookie !== null && state !== 'UNCERTAIN' && (at === undefined ? now() : at) >= warmupUntil;
    }

    return {
        prewarm: prewarm,
        activate: activate,
        standby: standby,
        yield: yieldSession,
        release: yieldSession,
        isWarm: isWarm,
        snapshot: snapshot,
        cleanupUncertain: cleanupUncertain
    };
}

module.exports = { createCameraSession: createCameraSession };
```

`app/package/javascript/indicator-adapter.js`：

```javascript
'use strict';

function unwrapStatus(value) {
    if (Array.isArray(value)) return value[0] || null;
    if (value && value.status && typeof value.status === 'object') return value.status;
    if (value && value.value && typeof value.value === 'object') return value.value;
    return value || null;
}

function createIndicatorAdapter(proxy, onChange, options) {
    const opts = options || {};
    let status1 = null;
    let status2 = null;
    let started = false;
    const unsubscribers = [];

    function emit() {
        if (typeof onChange === 'function') onChange(status1, status2);
    }

    function setStatus(index, value) {
        if (index === 1) status1 = unwrapStatus(value);
        else status2 = unwrapStatus(value);
        emit();
    }

    function bind(name, index) {
        const property = proxy && proxy[name];
        if (!property) return;
        if (typeof property.subscribe === 'function') {
            const off = property.subscribe(function (value) { setStatus(index, value); });
            if (typeof off === 'function') unsubscribers.push(off);
        } else if (typeof property.on === 'function') {
            const handler = function (value) { setStatus(index, value); };
            property.on('change', handler);
            unsubscribers.push(function () {
                if (typeof property.off === 'function') property.off('change', handler);
            });
        }
        if (typeof property.getValue === 'function') {
            Promise.resolve().then(function () { return property.getValue(); }).then(function (value) {
                if (value !== undefined) setStatus(index, value);
            }).catch(function () {});
        }
    }

    return {
        start: function () {
            if (started) return;
            started = true;
            bind('StatusFunctionsIndicators', 1);
            bind('StatusFunctionsIndicators2', 2);
        },
        stop: function () {
            while (unsubscribers.length) {
                const off = unsubscribers.pop();
                try { off(); } catch (err) { /* ignore platform unsubscribe errors */ }
            }
            started = false;
        },
        snapshot: function () {
            return { status1: status1, status2: status2 };
        }
    };
}

module.exports = { createIndicatorAdapter: createIndicatorAdapter, unwrapStatus: unwrapStatus };
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node -e "require('./tests/camera.test.js').run().then(function(){console.log('PASS camera')}).catch(function(e){console.error(e.stack);process.exit(1)})"`
Expected: PASS，输出 `PASS camera`。

- [ ] **Step 5: 提交**

```bash
git add app/package/javascript/cookie-store.js app/package/javascript/camera-adapter.js app/package/javascript/camera-session.js app/package/javascript/indicator-adapter.js tests/camera.test.js
git commit -m "feat: manage ICAM2Proxy session with warmup and recovery"
```

---

### Task 6: 控制器高层状态机、屏幕开关与退避恢复

**Files:**
- Create: `app/package/javascript/controller.js`
- Test: `tests/controller.test.js`

**Interfaces:**
- Consumes:
  - `createIndicatorStateMachine({ holdMs }) -> { update(status1, status2, nowMs), tick(nowMs), snapshot() }`（Task 2）。
  - `classifyPriority({ cameraState, expected, parkingActive, reverseActive, conflict }) -> { yield, reason }`（Task 3）。
  - `camera`：Task 5 的 camera session 对象，方法为 `prewarm()`, `activate(perspective)`, `standby(perspective)`, `release()`, `isWarm(nowMs)`, `snapshot()`。
  - `display`：`{ configure(config), show(perspective), hide() }`，返回 Promise；生产实现由 Task 13 的 control client 提供。
- Produces:
  - `createController(options) -> controller`，`options` 为 `{ camera, display, config, indicator?, now?, onState? }`。
  - 方法：
    - `setConfig(config) -> Promise<snapshot>`：更新双屏配置并立即协调状态。
    - `setContext(context) -> Promise<snapshot>`：接收原厂占用输入并调用 `classifyPriority`。
    - `updateIndicators(status1, status2, nowMs) -> Promise<snapshot>`。
    - `tick(nowMs) -> Promise<snapshot>`。
    - `stop() -> Promise<snapshot>`。
    - `flush() -> Promise<snapshot>`。
  - `snapshot() -> { state, reason, error, perspective, config, priority, indicator, retryAt, retryAttempts, camera }`；`state` 仅允许 `DISABLED|PREWARM|ACTIVE|YIELD|FAULT`。
  - 退避：摄像头失败 `1s, 2s, 4s, 8s, 10s`；显示/receiver 失败 `1s, 2s, 4s, 10s`（封顶 10 秒）。

- [ ] **Step 1: 写失败的状态机测试**

```javascript
'use strict';
const assert = require('assert');
const { createIndicatorStateMachine } = require('../app/package/javascript/indicators');
const { createController } = require('../app/package/javascript/controller');

function createFakeCamera(options) {
    const opts = options || {};
    let state = 'DETACHED';
    let failPrewarm = opts.failPrewarm || 0;
    const calls = [];
    return {
        calls: calls,
        setFailPrewarm: function (count) { failPrewarm = count; },
        prewarm: async function () {
            calls.push(['prewarm', state]);
            if (failPrewarm > 0) {
                failPrewarm -= 1;
                const err = new Error('camera unavailable');
                err.code = 'camera_unavailable';
                throw err;
            }
            state = 'PREWARM';
            return 7;
        },
        activate: async function (perspective) {
            calls.push(['activate', perspective]);
            state = 'ACTIVE';
        },
        standby: async function (perspective) {
            calls.push(['standby', perspective]);
            state = 'PREWARM';
        },
        release: async function () {
            calls.push(['release', state]);
            state = 'DETACHED';
        },
        isWarm: function () { return true; },
        snapshot: function () { return { state: state }; }
    };
}

function createFakeDisplay(options) {
    const opts = options || {};
    let failShow = opts.failShow || 0;
    const calls = [];
    return {
        calls: calls,
        setFailShow: function (count) { failShow = count; },
        configure: async function (config) {
            calls.push(['configure', JSON.parse(JSON.stringify(config))]);
            return { ok: true };
        },
        show: async function (perspective) {
            calls.push(['show', perspective]);
            if (failShow > 0) {
                failShow -= 1;
                const err = new Error('mgu unavailable');
                err.code = 'mgu_unavailable';
                throw err;
            }
            return { ok: true };
        },
        hide: async function () {
            calls.push(['hide']);
            return { ok: true };
        }
    };
}

function makeController(camera, display, initialNow, options) {
    const opts = options || {};
    let clock = initialNow || 1000;
    const controller = createController({
        camera: camera,
        display: display,
        indicator: createIndicatorStateMachine({ holdMs: opts.holdMs || 900 }),
        now: function () { return clock; },
        config: {
            mgu: { enabled: true, x: 640, y: 432, w: 640, h: 240, radius: 16 },
            cluster: { enabled: true, x: 544, y: 36, w: 544, h: 204 },
            prewarmAttach: opts.prewarmAttach !== false
        }
    });
    return {
        controller: controller,
        setNow: function (value) { clock = value; }
    };
}

module.exports = async function run() {
    const camera = createFakeCamera();
    const display = createFakeDisplay();
    const harness = makeController(camera, display, 1000);
    const c = harness.controller;

    let snap = await c.updateIndicators({ controlIndicateDirection: 1 }, null, 1000);
    assert.strictEqual(snap.state, 'ACTIVE');
    assert.strictEqual(snap.perspective, 3);
    assert.deepStrictEqual(display.calls.filter(function (x) { return x[0] === 'show'; }), [['show', 3]]);

    snap = await c.updateIndicators({ controlIndicateDirection: 2 }, null, 1100);
    assert.strictEqual(snap.perspective, 4);
    assert.strictEqual(display.calls[display.calls.length - 1][0], 'show');
    assert.strictEqual(display.calls[display.calls.length - 1][1], 4);

    snap = await c.updateIndicators({ controlIndicateDirection: 8 }, null, 1200);
    assert.strictEqual(snap.state, 'PREWARM');
    assert.strictEqual(snap.perspective, null);
    assert.ok(camera.calls.some(function (x) { return x[0] === 'standby' && x[1] === 4; }));
    assert.strictEqual(display.calls[display.calls.length - 1][0], 'hide');

    snap = await c.setContext({ parkingActive: true });
    assert.strictEqual(snap.state, 'YIELD');
    assert.strictEqual(snap.reason, 'parking_active');
    assert.ok(camera.calls.some(function (x) { return x[0] === 'release'; }));

    snap = await c.updateIndicators({ controlIndicateDirection: 1 }, null, 1300);
    assert.strictEqual(snap.state, 'YIELD');

    snap = await c.setContext({ parkingActive: false });
    assert.strictEqual(snap.state, 'ACTIVE');
    assert.strictEqual(snap.perspective, 3);

    snap = await c.setContext({ conflict: true });
    assert.strictEqual(snap.state, 'FAULT');
    assert.strictEqual(snap.error, 'turnview_conflict');

    snap = await c.setConfig({
        mgu: { enabled: false, x: 640, y: 432, w: 640, h: 240, radius: 16 },
        cluster: { enabled: false, x: 544, y: 36, w: 544, h: 204 },
        prewarmAttach: true
    });
    assert.strictEqual(snap.state, 'DISABLED');
    const lastConfigure = display.calls.filter(function (x) { return x[0] === 'configure'; }).pop();
    assert.strictEqual(lastConfigure[1].mgu.enabled, false);
    assert.strictEqual(lastConfigure[1].cluster.enabled, false);

    const camera2 = createFakeCamera({ failPrewarm: 1 });
    const display2 = createFakeDisplay();
    const harness2 = makeController(camera2, display2, 1000, { holdMs: 60000 });
    snap = await harness2.controller.updateIndicators({ controlIndicateDirection: 1 }, null, 1000);
    assert.strictEqual(snap.state, 'FAULT');
    assert.strictEqual(snap.error, 'camera_unavailable');
    assert.strictEqual(snap.retryAt, 2000);
    const prewarmBefore = camera2.calls.filter(function (x) { return x[0] === 'prewarm'; }).length;
    snap = await harness2.controller.tick(1999);
    assert.strictEqual(snap.state, 'FAULT');
    assert.strictEqual(camera2.calls.filter(function (x) { return x[0] === 'prewarm'; }).length, prewarmBefore);
    snap = await harness2.controller.tick(2000);
    assert.strictEqual(snap.state, 'ACTIVE');

    const camera3 = createFakeCamera();
    const display3 = createFakeDisplay({ failShow: 4 });
    const harness3 = makeController(camera3, display3, 1000, { holdMs: 60000 });
    snap = await harness3.controller.updateIndicators({ controlIndicateDirection: 1 }, null, 1000);
    assert.strictEqual(snap.state, 'FAULT');
    assert.strictEqual(snap.retryAt, 2000);
    snap = await harness3.controller.tick(2000);
    assert.strictEqual(snap.retryAt, 4000);
    snap = await harness3.controller.tick(4000);
    assert.strictEqual(snap.retryAt, 8000);
    snap = await harness3.controller.tick(8000);
    assert.strictEqual(snap.retryAt, 18000);
    snap = await harness3.controller.tick(18000);
    assert.strictEqual(snap.state, 'ACTIVE');

    const camera4 = createFakeCamera();
    const display4 = createFakeDisplay();
    const harness4 = makeController(camera4, display4, 1000, { prewarmAttach: true });
    snap = await harness4.controller.tick(1000);
    assert.strictEqual(snap.state, 'PREWARM');
    assert.strictEqual(snap.perspective, null);
    assert.ok(camera4.calls.some(function (x) { return x[0] === 'prewarm'; }));
    assert.ok(display4.calls.some(function (x) { return x[0] === 'hide'; }));
    assert.strictEqual(display4.calls.some(function (x) { return x[0] === 'show'; }), false);

    const camera5 = createFakeCamera();
    const display5 = createFakeDisplay();
    const harness5 = makeController(camera5, display5, 1000, { prewarmAttach: false });
    snap = await harness5.controller.tick(1000);
    assert.strictEqual(snap.state, 'PREWARM');
    assert.strictEqual(snap.perspective, null);
    assert.strictEqual(camera5.calls.some(function (x) { return x[0] === 'prewarm'; }), false);
    assert.strictEqual(camera5.snapshot().state, 'DETACHED');
    assert.ok(display5.calls.some(function (x) { return x[0] === 'hide'; }));
    snap = await harness5.controller.updateIndicators({ controlIndicateDirection: 1 }, null, 1100);
    assert.strictEqual(snap.state, 'ACTIVE');
    snap = await harness5.controller.updateIndicators({ controlIndicateDirection: 8 }, null, 1200);
    assert.strictEqual(snap.state, 'PREWARM');
    assert.strictEqual(camera5.snapshot().state, 'DETACHED');

    await harness3.controller.stop();
    assert.strictEqual(harness3.controller.snapshot().state, 'DISABLED');
};
```

- [ ] **Step 2: 运行测试确认失败**

Run: `node -e "require('./tests/controller.test.js').run().catch(function(e){console.error(e.message);process.exit(1)})"`
Expected: FAIL，提示 `Cannot find module '../app/package/javascript/controller'`。

- [ ] **Step 3: 写最小实现**

`app/package/javascript/controller.js`：

```javascript
'use strict';
const { createIndicatorStateMachine } = require('./indicators');
const { classifyPriority } = require('./priority');

const MAX_BACKOFF_MS = 10000;

function cameraBackoff(attempt) {
    return Math.min(MAX_BACKOFF_MS, 1000 * Math.pow(2, Math.max(0, attempt - 1)));
}

function displayBackoff(attempt) {
    if (attempt <= 1) return 1000;
    if (attempt === 2) return 2000;
    if (attempt === 3) return 4000;
    return MAX_BACKOFF_MS;
}

function cloneConfig(config) {
    return {
        mgu: Object.assign({}, config.mgu),
        cluster: Object.assign({}, config.cluster),
        prewarmAttach: config.prewarmAttach !== false
    };
}

function createController(options) {
    const opts = options || {};
    if (!opts.camera || !opts.display) throw new Error('camera and display are required');
    const camera = opts.camera;
    const display = opts.display;
    const now = opts.now || Date.now;
    const onState = opts.onState || function () {};
    const indicator = opts.indicator || createIndicatorStateMachine({ holdMs: 900 });

    let config = cloneConfig(opts.config || {
        mgu: { enabled: true, x: 640, y: 432, w: 640, h: 240, radius: 16 },
        cluster: { enabled: true, x: 544, y: 36, w: 544, h: 204 },
        prewarmAttach: true
    });
    let priority = { yield: false, reason: 'none' };
    let indicatorOutput = {
        visible: false,
        perspective: null,
        reason: 'off',
        lastPerspective: 3
    };
    let state = 'DISABLED';
    let reason = 'initial';
    let error = null;
    let perspective = null;
    let cameraFailure = null;
    let displayFailure = null;
    let lastConfigureKey = null;
    let stopped = false;
    let queue = Promise.resolve();

    function screensEnabled() {
        return !!(config.mgu.enabled || config.cluster.enabled);
    }

    function displayConfig() {
        return { mgu: Object.assign({}, config.mgu), cluster: Object.assign({}, config.cluster) };
    }

    function snapshot() {
        return {
            state: state,
            reason: reason,
            error: error,
            perspective: perspective,
            config: cloneConfig(config),
            priority: { yield: priority.yield, reason: priority.reason },
            indicator: {
                visible: indicatorOutput.visible,
                perspective: indicatorOutput.perspective,
                reason: indicatorOutput.reason,
                lastPerspective: indicatorOutput.lastPerspective
            },
            retryAt: cameraFailure ? cameraFailure.nextAt : (displayFailure ? displayFailure.nextAt : null),
            retryAttempts: cameraFailure ? cameraFailure.attempts : (displayFailure ? displayFailure.attempts : 0),
            camera: camera.snapshot ? camera.snapshot() : null
        };
    }

    function setState(next, nextReason, nextError, nextPerspective) {
        state = next;
        reason = nextReason;
        error = nextError || null;
        perspective = nextPerspective === undefined ? null : nextPerspective;
        onState(snapshot());
    }

    async function configureDisplay() {
        const payload = displayConfig();
        const key = JSON.stringify(payload);
        if (key === lastConfigureKey) return;
        await display.configure(payload);
        lastConfigureKey = key;
    }

    async function safeHide() {
        await display.hide();
    }

    function recordCameraFailure(err, at) {
        const attempts = cameraFailure ? cameraFailure.attempts + 1 : 1;
        const code = err && err.code ? err.code : 'camera_failed';
        cameraFailure = { attempts: attempts, code: code, nextAt: at + cameraBackoff(attempts) };
        setState('FAULT', 'camera_retry_wait', code, null);
    }

    function recordDisplayFailure(err, at) {
        const attempts = displayFailure ? displayFailure.attempts + 1 : 1;
        const code = err && err.code ? err.code : 'display_failed';
        displayFailure = { attempts: attempts, code: code, nextAt: at + displayBackoff(attempts) };
        setState('FAULT', 'display_retry_wait', code, null);
    }

    async function releaseForFault() {
        try { await safeHide(); } catch (err) { /* display is already failed */ }
        try { await camera.release(); } catch (err) { /* camera recovery is retried by caller */ }
    }

    async function reconcile(at) {
        if (stopped) return;
        if (!screensEnabled()) {
            cameraFailure = null;
            displayFailure = null;
            await configureDisplay();
            await safeHide();
            await camera.release();
            setState('DISABLED', 'screens_disabled', null, null);
            return;
        }

        await configureDisplay();

        if (priority.yield) {
            await safeHide();
            await camera.release();
            if (priority.reason === 'turnview_conflict') {
                setState('FAULT', 'turnview_conflict', 'turnview_conflict', null);
            } else {
                setState('YIELD', priority.reason, null, null);
            }
            return;
        }

        if (cameraFailure && at < cameraFailure.nextAt) {
            await safeHide();
            setState('FAULT', 'camera_retry_wait', cameraFailure.code, null);
            return;
        }
        if (displayFailure && at < displayFailure.nextAt) {
            await safeHide();
            setState('FAULT', 'display_retry_wait', displayFailure.code, null);
            return;
        }

        const wanted = indicatorOutput.visible ? indicatorOutput.perspective : null;
        if (wanted !== 3 && wanted !== 4) {
            await safeHide();
            let cameraSnap = camera.snapshot ? camera.snapshot() : null;
            if (cameraSnap && cameraSnap.state === 'ACTIVE') {
                try {
                    await camera.standby(indicatorOutput.lastPerspective || 3);
                    cameraSnap = camera.snapshot ? camera.snapshot() : null;
                } catch (err) {
                    await safeHide();
                    recordCameraFailure(err, at);
                    return;
                }
            }
            if (config.prewarmAttach) {
                try {
                    await camera.prewarm();
                    cameraFailure = null;
                } catch (err) {
                    await safeHide();
                    recordCameraFailure(err, at);
                    return;
                }
            } else {
                const hasSession = !cameraSnap || cameraSnap.state !== 'DETACHED';
                if (hasSession) {
                    try {
                        await camera.release();
                        cameraFailure = null;
                    } catch (err) {
                        await safeHide();
                        recordCameraFailure(err, at);
                        return;
                    }
                }
            }
            setState('PREWARM', 'no_indicator', null, null);
            return;
        }

        try {
            await camera.prewarm();
            cameraFailure = null;
        } catch (err) {
            await safeHide();
            recordCameraFailure(err, at);
            return;
        }

        if (!camera.isWarm(at)) {
            await safeHide();
            setState('PREWARM', 'warming', null, null);
            return;
        }

        try {
            await camera.activate(wanted);
            await display.show(wanted);
            displayFailure = null;
            setState('ACTIVE', 'showing', null, wanted);
        } catch (err) {
            await releaseForFault();
            recordDisplayFailure(err, at);
        }
    }

    function enqueue(task) {
        const run = queue.then(task, task);
        queue = run.catch(function (err) {
            setState('FAULT', 'internal_error', err && err.code ? err.code : 'internal_error', null);
            return snapshot();
        });
        return run;
    }

    return {
        setConfig: function (nextConfig) {
            config = cloneConfig(nextConfig);
            return enqueue(function () {
                return reconcile(now()).then(snapshot);
            });
        },
        setContext: function (context) {
            const previousYield = priority.yield;
            priority = classifyPriority(context || {});
            if (previousYield && !priority.yield) {
                cameraFailure = null;
                displayFailure = null;
            }
            return enqueue(function () {
                return reconcile(now()).then(snapshot);
            });
        },
        updateIndicators: function (status1, status2, at) {
            const when = at === undefined ? now() : at;
            indicatorOutput = indicator.update(status1, status2, when);
            return enqueue(function () {
                return reconcile(when).then(snapshot);
            });
        },
        tick: function (at) {
            const when = at === undefined ? now() : at;
            indicatorOutput = indicator.tick(when);
            return enqueue(function () {
                return reconcile(when).then(snapshot);
            });
        },
        stop: function () {
            stopped = true;
            return enqueue(async function () {
                try { await safeHide(); } catch (err) { /* best effort */ }
                try { await camera.release(); } catch (err) { /* best effort */ }
                setState('DISABLED', 'stopped', null, null);
                return snapshot();
            });
        },
        flush: function () {
            return queue.then(snapshot);
        },
        snapshot: snapshot
    };
}

module.exports = { createController: createController, cameraBackoff: cameraBackoff, displayBackoff: displayBackoff };
```

- [ ] **Step 4: 运行测试确认通过**

Run: `node -e "require('./tests/controller.test.js').run().then(function(){console.log('PASS controller')}).catch(function(e){console.error(e.stack);process.exit(1)})"`
Expected: PASS，输出 `PASS controller`。

- [ ] **Step 5: 提交**

```bash
git add app/package/javascript/controller.js tests/controller.test.js
git commit -m "feat: coordinate camera and displays in controller state machine"
```

---

### Task 7: 共享内存 ring 格式、atlas 到 planar 转换与 vendor 导入

**Files:**
- Create: `native/receiver/include/sideview/ring.h`
- Create: `native/receiver/src/ring.cpp`
- Create: `native/receiver/tests/ring_test.cpp`
- Create: `native/receiver/Makefile`
- Create: `native/receiver/vendor/woc/`
- Create: `native/receiver/vendor/cr-kit/`
- Create: `native/receiver/vendor/UPSTREAM`
- Create: `native/receiver/vendor/woc/LICENSE`
- Create: `native/receiver/vendor/cr-kit/LICENSE`
- Create: `native/receiver/vendor/cr-kit/LICENSES/MPL-2.0.txt`

**Interfaces:**
- Consumes: 无。
- Produces（命名空间 `sideview::ring`）：
  - 常量：`MAGIC=0x4656474d`、`VERSION=1`、`WIDTH=1088`、`HEIGHT=408`、`SLOTS=3`、`MATRIX=1`、`RANGE=0`、`FORMAT=0`、`HEADER_SIZE=64`、`FRAME_BYTES=665856`、`TOTAL_BYTES=1997632`。
  - `void reset(uint8_t* base)`
  - `bool validate(const uint8_t* base, size_t size, std::string* error)`
  - `void atlas_to_i420(const uint8_t* atlas, uint8_t* planar)`
  - `bool write_i420(uint8_t* base, const uint8_t* frame, size_t size, uint64_t* sequence, std::string* error)`
  - `bool write_atlas_frame(uint8_t* base, const uint8_t* atlas, size_t size, uint64_t* sequence, std::string* error)`
  - `bool read_slot(const uint8_t* base, size_t size, uint32_t slot, uint8_t* out, size_t out_size, std::string* error)`
  - `bool read_latest(const uint8_t* base, size_t size, uint8_t* out, size_t out_size, uint64_t* sequence, std::string* error)`

**协议待实车验证点：** 已批准 spec 固定 offset 28 `matrix=1`（BT.709），而上游 `cid_ring.h::reset()` 实际把 `matrix` 留为 `0`。本任务按已批准 spec 写入并校验 `matrix=1`；Task 14 实车验收必须确认 `mgu-render` 接受该值，若实车要求 `0`，先修改 spec 再改代码，不得静默变更。

- [ ] **Step 1: 写失败的 ring 测试**

```cpp
// SPDX-License-Identifier: GPL-3.0-or-later
#include "sideview/ring.h"
#include <atomic>
#include <cassert>
#include <cstring>
#include <iostream>
#include <string>
#include <thread>
#include <vector>

static uint32_t u32(const uint8_t* p) {
    uint32_t v = 0;
    std::memcpy(&v, p, sizeof(v));
    return v;
}

static void test_header() {
    std::vector<uint8_t> base(sideview::ring::TOTAL_BYTES, 0xaa);
    sideview::ring::reset(base.data());
    std::string err;
    assert(sideview::ring::validate(base.data(), base.size(), &err));
    assert(std::memcmp(base.data(), "MGVF", 4) == 0);
    assert(u32(base.data() + 4) == 1);
    assert(u32(base.data() + 8) == 1088);
    assert(u32(base.data() + 12) == 408);
    assert(u32(base.data() + 24) == 3);
    assert(u32(base.data() + 28) == 1);
    assert(u32(base.data() + 32) == 0);
    assert(u32(base.data() + 36) == 0);
    for (size_t i = 40; i < 64; ++i) assert(base[i] == 0);
    base[0] = 0;
    assert(!sideview::ring::validate(base.data(), base.size(), &err));
    assert(err == "bad_magic");
}

static std::vector<uint8_t> make_i420(uint8_t y, uint8_t u, uint8_t v) {
    std::vector<uint8_t> frame(sideview::ring::FRAME_BYTES);
    std::memset(frame.data(), y, 1088u * 408u);
    std::memset(frame.data() + 1088u * 408u, u, 544u * 204u);
    std::memset(frame.data() + 1088u * 408u + 544u * 204u, v, 544u * 204u);
    return frame;
}

static void test_write_read() {
    std::vector<uint8_t> base(sideview::ring::TOTAL_BYTES, 0);
    sideview::ring::reset(base.data());
    const std::vector<uint8_t> a = make_i420(11, 22, 33);
    const std::vector<uint8_t> b = make_i420(44, 55, 66);
    uint64_t seq = 0;
    std::string err;
    assert(sideview::ring::write_i420(base.data(), a.data(), a.size(), &seq, &err));
    assert(seq == 1);
    std::vector<uint8_t> out(sideview::ring::FRAME_BYTES);
    assert(sideview::ring::read_latest(base.data(), base.size(), out.data(), out.size(), &seq, &err));
    assert(seq == 1 && out == a);
    assert(sideview::ring::write_i420(base.data(), b.data(), b.size(), &seq, &err));
    assert(seq == 2 && u32(base.data() + 20) == 2);
    assert(sideview::ring::read_slot(base.data(), base.size(), 1, out.data(), out.size(), &err));
    assert(out == a);
    assert(sideview::ring::read_slot(base.data(), base.size(), 2, out.data(), out.size(), &err));
    assert(out == b);
    assert(sideview::ring::read_latest(base.data(), base.size(), out.data(), out.size(), &seq, &err));
    assert(seq == 2 && out == b);
    assert(!sideview::ring::write_i420(base.data(), a.data(), a.size() - 1, &seq, &err));
    assert(err == "bad_frame_size");
}

static void test_atlas_conversion() {
    const std::vector<uint8_t> planar = make_i420(17, 23, 29);
    std::vector<uint8_t> atlas(sideview::ring::FRAME_BYTES);
    std::memcpy(atlas.data(), planar.data(), 1088u * 408u);
    for (size_t row = 0; row < 204; ++row) {
        uint8_t* dst = atlas.data() + 1088u * 408u + row * 1088u;
        std::memset(dst, 23, 544);
        std::memset(dst + 544, 29, 544);
    }
    std::vector<uint8_t> converted(sideview::ring::FRAME_BYTES);
    sideview::ring::atlas_to_i420(atlas.data(), converted.data());
    assert(converted == planar);

    std::vector<uint8_t> base(sideview::ring::TOTAL_BYTES, 0);
    sideview::ring::reset(base.data());
    uint64_t seq = 0;
    std::string err;
    assert(sideview::ring::write_atlas_frame(base.data(), atlas.data(), atlas.size(), &seq, &err));
    std::vector<uint8_t> out(sideview::ring::FRAME_BYTES);
    assert(sideview::ring::read_latest(base.data(), base.size(), out.data(), out.size(), &seq, &err));
    assert(out == planar);
}

static void test_sequence_race() {
    std::vector<uint8_t> base(sideview::ring::TOTAL_BYTES, 0);
    sideview::ring::reset(base.data());
    const std::vector<uint8_t> a = make_i420(1, 2, 3);
    const std::vector<uint8_t> b = make_i420(200, 201, 202);
    std::atomic<bool> done(false);
    std::thread writer([&]() {
        uint64_t seq = 0;
        std::string err;
        for (int i = 0; i < 200; ++i) {
            sideview::ring::write_i420(base.data(), (i % 2) ? b.data() : a.data(), a.size(), &seq, &err);
        }
        done.store(true);
    });
    std::vector<uint8_t> out(sideview::ring::FRAME_BYTES);
    std::string err;
    uint64_t seq = 0;
    while (!done.load()) {
        if (!sideview::ring::read_latest(base.data(), base.size(), out.data(), out.size(), &seq, &err)) {
            assert(err == "empty_ring" || err == "sequence_changed");
            continue;
        }
        assert(out == a || out == b);
    }
    writer.join();
}

int main() {
    test_header();
    test_write_read();
    test_atlas_conversion();
    test_sequence_race();
    std::cout << "PASS ring\n";
    return 0;
}
```

`native/receiver/Makefile`（本任务只需 host ring 测试目标；Task 8 再追加 receiver 目标）：

```make
CXX ?= c++
CXXFLAGS ?= -std=c++14 -O2 -g -Wall -Wextra -Werror
CPPFLAGS += -Iinclude

.PHONY: test clean
test: tests/ring_test
	./tests/ring_test

tests/ring_test: tests/ring_test.cpp src/ring.cpp include/sideview/ring.h
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) tests/ring_test.cpp src/ring.cpp -pthread -o $@

clean:
	rm -f tests/ring_test
```

- [ ] **Step 2: 运行测试确认失败**

Run: `make -C native/receiver test`
Expected: FAIL，编译器报找不到 `sideview/ring.h`（`ring.cpp`、`ring_test.cpp` 均包含该头文件）。

- [ ] **Step 3: 导入 vendor 并写最小 ring 实现**

按以下精确清单从上游归档导入，**不复制 `cid_main.cpp`**。上游来源目录在实施机器上必须对应 commit `b4bc5ec3a774ca8c696b4dd06feb6cf24d502859`：

```bash
UP=/tmp/tcsf_turnview/src/bimmerhub-cam34-0.2.1-source/vendor
mkdir -p native/receiver/vendor/woc native/receiver/vendor/cr-kit/kit native/receiver/vendor/cr-kit/src native/receiver/vendor/cr-kit/LICENSES
cp "$UP/woc/src/video_producer.cpp" "$UP/woc/src/freeze_watch.cpp" "$UP/woc/src/h264_source.cpp" \
   "$UP/woc/src/udp_source.cpp" "$UP/woc/src/avb_source.cpp" "$UP/woc/src/framing_probe.cpp" \
   "$UP/woc/src/rtp_h264.cpp" "$UP/woc/src/sps_info.cpp" "$UP/woc/src/decoder_msdk.cpp" \
   "$UP/woc/src/nal_reader.cpp" "$UP/woc/src/stream_health.cpp" native/receiver/vendor/woc/
cp "$UP/woc/src/video_producer.h" "$UP/woc/src/avb_source.h" "$UP/woc/src/backlog.h" \
   "$UP/woc/src/decoder_msdk.h" "$UP/woc/src/frame_clock.h" "$UP/woc/src/frame_timing.h" \
   "$UP/woc/src/framing_probe.h" "$UP/woc/src/freeze_watch.h" "$UP/woc/src/gap_settler.h" \
   "$UP/woc/src/h264_source.h" "$UP/woc/src/keyframe_wait.h" "$UP/woc/src/packet_queue.h" \
   "$UP/woc/src/picture_pace.h" "$UP/woc/src/rtp_h264.h" "$UP/woc/src/sps_info.h" \
   "$UP/woc/src/stream_health.h" "$UP/woc/src/udp_source.h" "$UP/woc/src/bit_reader.h" \
   "$UP/woc/src/source_crop.h" "$UP/woc/src/nal_reader.h" native/receiver/vendor/woc/
cp "$UP/woc/LICENSE" native/receiver/vendor/woc/LICENSE
cp "$UP/cr/kit/yuv_atlas.h" "$UP/cr/kit/yuv_atlas.cpp" "$UP/cr/kit/frame_clock.h" native/receiver/vendor/cr-kit/kit/
cp "$UP/cr/src/log.h" "$UP/cr/src/log.cpp" native/receiver/vendor/cr-kit/src/
cp "$UP/cr/LICENSE" native/receiver/vendor/cr-kit/LICENSE
cp "$UP/cr/LICENSES/MPL-2.0.txt" native/receiver/vendor/cr-kit/LICENSES/MPL-2.0.txt
cp "$UP/UPSTREAM" native/receiver/vendor/UPSTREAM
test ! -e native/receiver/vendor/woc/cid_main.cpp
```

`native/receiver/vendor/UPSTREAM` 内容必须记录：`bimmerhub-cam34 0.2.1`、commit `b4bc5ec3a774ca8c696b4dd06feb6cf24d502859`、导入清单，以及“未导入 `cid_main.cpp`；`vendor/cr` 只导入 `kit/yuv_atlas.*`、`kit/frame_clock.h`、`src/log.*` 及其许可证”。不得创建上游 `NOTICE`。

`native/receiver/include/sideview/ring.h`：

```cpp
// SPDX-License-Identifier: GPL-3.0-or-later
#ifndef SIDEVIEW_RING_H
#define SIDEVIEW_RING_H
#include <cstddef>
#include <cstdint>
#include <string>

namespace sideview {
namespace ring {
const uint32_t MAGIC = 0x4656474du;
const uint32_t VERSION = 1u;
const uint32_t WIDTH = 1088u;
const uint32_t HEIGHT = 408u;
const uint32_t SLOTS = 3u;
const uint32_t MATRIX = 1u;
const uint32_t RANGE = 0u;
const uint32_t FORMAT = 0u;
const size_t HEADER_SIZE = 64u;
const size_t Y_BYTES = WIDTH * HEIGHT;
const size_t UV_BYTES = (WIDTH / 2u) * (HEIGHT / 2u);
const size_t FRAME_BYTES = Y_BYTES + 2u * UV_BYTES;
const size_t TOTAL_BYTES = HEADER_SIZE + SLOTS * FRAME_BYTES;

void reset(uint8_t* base);
bool validate(const uint8_t* base, size_t size, std::string* error);
void atlas_to_i420(const uint8_t* atlas, uint8_t* planar);
bool write_i420(uint8_t* base, const uint8_t* frame, size_t size, uint64_t* sequence, std::string* error);
bool write_atlas_frame(uint8_t* base, const uint8_t* atlas, size_t size, uint64_t* sequence, std::string* error);
bool read_slot(const uint8_t* base, size_t size, uint32_t slot, uint8_t* out, size_t out_size, std::string* error);
bool read_latest(const uint8_t* base, size_t size, uint8_t* out, size_t out_size, uint64_t* sequence, std::string* error);
}
}
#endif
```

`native/receiver/src/ring.cpp`：

```cpp
// SPDX-License-Identifier: GPL-3.0-or-later
#include "sideview/ring.h"
#include <cstring>

namespace sideview {
namespace ring {
namespace {
void put_u32(uint8_t* p, uint32_t v) { std::memcpy(p, &v, sizeof(v)); }
uint32_t get_u32(const uint8_t* p) { uint32_t v = 0; std::memcpy(&v, p, sizeof(v)); return v; }
uint32_t load_seq(const uint8_t* base) { return __atomic_load_n(reinterpret_cast<const uint32_t*>(base + 16), __ATOMIC_ACQUIRE); }
uint32_t load_slot(const uint8_t* base) { return __atomic_load_n(reinterpret_cast<const uint32_t*>(base + 20), __ATOMIC_ACQUIRE); }
void store_seq(uint8_t* base, uint32_t v) { __atomic_store_n(reinterpret_cast<uint32_t*>(base + 16), v, __ATOMIC_RELEASE); }
void store_slot(uint8_t* base, uint32_t v) { __atomic_store_n(reinterpret_cast<uint32_t*>(base + 20), v, __ATOMIC_RELEASE); }
void fail(std::string* error, const char* text) { if (error) *error = text; }
}

void reset(uint8_t* base) {
    std::memset(base, 0, HEADER_SIZE);
    put_u32(base + 0, MAGIC);
    put_u32(base + 4, VERSION);
    put_u32(base + 8, WIDTH);
    put_u32(base + 12, HEIGHT);
    put_u32(base + 16, 0);
    put_u32(base + 20, 0);
    put_u32(base + 24, SLOTS);
    put_u32(base + 28, MATRIX);
    put_u32(base + 32, RANGE);
    put_u32(base + 36, FORMAT);
}

bool validate(const uint8_t* base, size_t size, std::string* error) {
    if (!base || size != TOTAL_BYTES) { fail(error, "bad_size"); return false; }
    if (get_u32(base) != MAGIC) { fail(error, "bad_magic"); return false; }
    if (get_u32(base + 4) != VERSION) { fail(error, "bad_version"); return false; }
    if (get_u32(base + 8) != WIDTH || get_u32(base + 12) != HEIGHT) { fail(error, "bad_dimensions"); return false; }
    if (get_u32(base + 24) != SLOTS) { fail(error, "bad_slots"); return false; }
    if (get_u32(base + 28) != MATRIX || get_u32(base + 32) != RANGE || get_u32(base + 36) != FORMAT) {
        fail(error, "bad_format");
        return false;
    }
    for (size_t i = 40; i < HEADER_SIZE; ++i) {
        if (base[i] != 0) { fail(error, "bad_reserved"); return false; }
    }
    if (load_slot(base) >= SLOTS) { fail(error, "bad_current_slot"); return false; }
    return true;
}

void atlas_to_i420(const uint8_t* atlas, uint8_t* planar) {
    std::memcpy(planar, atlas, Y_BYTES);
    const uint8_t* chroma = atlas + Y_BYTES;
    uint8_t* u = planar + Y_BYTES;
    uint8_t* v = u + UV_BYTES;
    for (uint32_t row = 0; row < HEIGHT / 2u; ++row) {
        const uint8_t* src = chroma + static_cast<size_t>(row) * WIDTH;
        std::memcpy(u + static_cast<size_t>(row) * (WIDTH / 2u), src, WIDTH / 2u);
        std::memcpy(v + static_cast<size_t>(row) * (WIDTH / 2u), src + WIDTH / 2u, WIDTH / 2u);
    }
}

bool write_i420(uint8_t* base, const uint8_t* frame, size_t size, uint64_t* sequence, std::string* error) {
    if (!base || !frame || size != FRAME_BYTES) { fail(error, "bad_frame_size"); return false; }
    if (!validate(base, TOTAL_BYTES, error)) return false;
    const uint32_t previous = load_seq(base);
    const uint32_t nextSlot = (load_slot(base) + 1u) % SLOTS;
    std::memcpy(base + HEADER_SIZE + static_cast<size_t>(nextSlot) * FRAME_BYTES, frame, FRAME_BYTES);
    store_slot(base, nextSlot);
    __atomic_thread_fence(__ATOMIC_RELEASE);
    store_seq(base, previous + 1u);
    if (sequence) *sequence = static_cast<uint64_t>(previous + 1u);
    return true;
}

bool write_atlas_frame(uint8_t* base, const uint8_t* atlas, size_t size, uint64_t* sequence, std::string* error) {
    if (!atlas || size != FRAME_BYTES) { fail(error, "bad_frame_size"); return false; }
    std::string scratch(FRAME_BYTES, 0);
    atlas_to_i420(atlas, reinterpret_cast<uint8_t*>(&scratch[0]));
    return write_i420(base, reinterpret_cast<const uint8_t*>(scratch.data()), scratch.size(), sequence, error);
}

bool read_slot(const uint8_t* base, size_t size, uint32_t slot, uint8_t* out, size_t out_size, std::string* error) {
    if (!base || !out || out_size != FRAME_BYTES) { fail(error, "bad_output_size"); return false; }
    if (!validate(base, size, error)) return false;
    if (slot >= SLOTS) { fail(error, "bad_slot"); return false; }
    std::memcpy(out, base + HEADER_SIZE + static_cast<size_t>(slot) * FRAME_BYTES, FRAME_BYTES);
    return true;
}

bool read_latest(const uint8_t* base, size_t size, uint8_t* out, size_t out_size, uint64_t* sequence, std::string* error) {
    if (!base || !out || out_size != FRAME_BYTES) { fail(error, "bad_output_size"); return false; }
    if (!validate(base, size, error)) return false;
    for (int attempt = 0; attempt < 4; ++attempt) {
        const uint32_t before = load_seq(base);
        if (before == 0) { fail(error, "empty_ring"); return false; }
        const uint32_t slot = load_slot(base);
        std::memcpy(out, base + HEADER_SIZE + static_cast<size_t>(slot) * FRAME_BYTES, FRAME_BYTES);
        __atomic_thread_fence(__ATOMIC_ACQUIRE);
        const uint32_t after = load_seq(base);
        const uint32_t slotAfter = load_slot(base);
        if (before == after && slot == slotAfter) {
            if (sequence) *sequence = static_cast<uint64_t>(after);
            return true;
        }
    }
    fail(error, "sequence_changed");
    return false;
}
}
}
```

- [ ] **Step 4: 运行测试确认通过**

Run: `make -C native/receiver test`
Expected: PASS，输出 `PASS ring`。

- [ ] **Step 5: 提交**

```bash
git add native/receiver/include/sideview/ring.h native/receiver/src/ring.cpp native/receiver/tests/ring_test.cpp native/receiver/vendor
git commit -m "feat: add receiver ring format and import licensed AVB vendor sources"
```

---

### Task 8: receiver 主循环、socket 会话、shm 安全打开与 systemd 单元

**Files:**
- Create: `native/receiver/src/session.h`
- Create: `native/receiver/src/session.cpp`
- Create: `native/receiver/src/main.cpp`
- Create: `native/receiver/tests/session_test.cpp`
- Modify: `native/receiver/Makefile`
- Create: `native/receiver/packaging/prepare-video-ring.sh`
- Create: `native/receiver/packaging/units/sideview-dual-receiver.service`
- Create: `native/receiver/packaging/units/sideview-dual-receiver.socket`

**Interfaces:**
- Consumes:
  - `sideview::ring::{reset, write_atlas_frame, FRAME_BYTES, TOTAL_BYTES}`（Task 7）。
  - `woc::VideoProducer`（Task 7 导入）：`capture_ready()`、`ready_fd()`、`take(frame, id, same)`、`retry_sources(now_ms)`、`set_pictures(bool)`。
  - systemd socket activation：`LISTEN_FDS=1`，监听 socket 固定为 fd 3。
- Produces（命名空间 `sideview::receiver`）：
  - `struct SessionConfig { int64_t heartbeat_timeout_ms; int64_t poll_ms; int max_iterations; }`（`max_iterations == 0` 表示无限循环，仅供生产使用）。
  - `struct FrameSource` 抽象接口：`capture_ready()`、`ready_fd()`、`take(frame, id, same)`、`retry_sources(now_ms)`。
  - `struct SessionHooks { int64_t (*now_ms)(); }`；`now_ms == nullptr` 时使用 `CLOCK_MONOTONIC`。
  - `enum SessionResult { kSessionEnded, kSessionDisconnected, kSessionHeartbeatTimeout, kSessionError }`。
  - `SessionResult run_session(int client_fd, uint8_t* ring, FrameSource& source, const SessionConfig&, const SessionHooks&, std::string* error)`。
  - `bool open_shm(const char* path, size_t total_bytes, uint8_t** base_out, std::string* error)`。
  - `void close_shm(uint8_t* base, size_t total_bytes)`。
  - 协议：bridge 发 `H`（心跳）/`S`（结束）；receiver 在 `capture_ready()` 后发一次 `R`；1800 ms 无 `H` 超时退出；忽略 `P` 及未知字节，不实现上游交接逻辑。
  - 错误字符串：`poll_failed`、`heartbeat_timeout`、`bad_frame_size`、`shm_open_failed`、`shm_not_regular`、`shm_owner`、`shm_links`、`shm_truncate`、`shm_mmap`。
  - 帧写入规则：`take()` 返回 `same == false` 且尺寸为 `FRAME_BYTES` 时保存为当前 atlas 并写入；`same == true` 且已有当前 atlas 时重写同一 atlas 以推进 sequence；没有任何有效 atlas 时不得写入。

- [ ] **Step 1: 写失败的 session 与 shm 测试**

`native/receiver/tests/session_test.cpp`：

```cpp
// SPDX-License-Identifier: GPL-3.0-or-later
#include "sideview/ring.h"
#include "session.h"
#include <cassert>
#include <cstdlib>
#include <cstring>
#include <fcntl.h>
#include <iostream>
#include <string>
#include <sys/socket.h>
#include <sys/stat.h>
#include <thread>
#include <unistd.h>
#include <vector>

namespace {

int64_t g_fake_now = 0;
int64_t g_fake_step = 0;

int64_t fake_now() {
    g_fake_now += g_fake_step;
    return g_fake_now;
}

uint32_t load_u32(const uint8_t* p) {
    return __atomic_load_n(reinterpret_cast<const uint32_t*>(p), __ATOMIC_ACQUIRE);
}

std::string drain(int fd) {
    std::string out;
    char buf[64];
    for (;;) {
        ssize_t n = recv(fd, buf, sizeof(buf), MSG_DONTWAIT);
        if (n <= 0) break;
        out.append(buf, static_cast<size_t>(n));
    }
    return out;
}

class FakeSource : public sideview::receiver::FrameSource {
public:
    FakeSource(bool ready_now, bool fresh_first, bool never_fresh)
        : capture_after_(ready_now ? 0 : 2),
          fresh_first_(fresh_first),
          never_fresh_(never_fresh),
          capture_calls_(0),
          take_calls_(0),
          retry_calls_(0) {
        if (pipe(pipe_) != 0) {
            pipe_[0] = -1;
            pipe_[1] = -1;
        } else {
            write_ready();
        }
    }
    ~FakeSource() override {
        if (pipe_[0] >= 0) close(pipe_[0]);
        if (pipe_[1] >= 0) close(pipe_[1]);
    }
    bool capture_ready() const override {
        ++capture_calls_;
        return capture_calls_ > capture_after_;
    }
    int ready_fd() const override { return pipe_[0]; }
    bool take(std::vector<uint8_t>* frame, uint64_t* id, bool* same) override {
        ++take_calls_;
        if (!never_fresh_ && fresh_first_ && take_calls_ == 1) {
            frame->assign(sideview::ring::FRAME_BYTES, 0x33);
            *same = false;
        } else {
            *same = true;
        }
        *id = static_cast<uint64_t>(take_calls_);
        write_ready();
        return true;
    }
    void retry_sources(int64_t) override { ++retry_calls_; }
    int take_calls() const { return take_calls_; }
private:
    void write_ready() {
        if (pipe_[1] >= 0) {
            char b = 1;
            ssize_t n = write(pipe_[1], &b, 1);
            (void)n;
        }
    }
    int capture_after_;
    bool fresh_first_;
    bool never_fresh_;
    mutable int capture_calls_;
    int take_calls_;
    int retry_calls_;
    int pipe_[2];
};

sideview::receiver::SessionConfig test_config(int64_t timeout_ms, int max_iterations) {
    sideview::receiver::SessionConfig cfg;
    cfg.heartbeat_timeout_ms = timeout_ms;
    cfg.poll_ms = 0;
    cfg.max_iterations = max_iterations;
    return cfg;
}

void test_ready_once() {
    int sv[2];
    assert(socketpair(AF_UNIX, SOCK_STREAM, 0, sv) == 0);
    std::vector<uint8_t> ring(sideview::ring::TOTAL_BYTES, 0);
    sideview::ring::reset(ring.data());
    FakeSource source(true, true, false);
    g_fake_now = 0;
    g_fake_step = 1;
    std::string err;
    sideview::receiver::SessionHooks hooks;
    hooks.now_ms = fake_now;
    sideview::receiver::SessionResult result = sideview::receiver::run_session(
        sv[1], ring.data(), source, test_config(100000, 6), hooks, &err);
    assert(result == sideview::receiver::kSessionEnded);
    assert(drain(sv[0]) == "R");
    close(sv[0]);
    close(sv[1]);
}

void test_stop_command() {
    int sv[2];
    assert(socketpair(AF_UNIX, SOCK_STREAM, 0, sv) == 0);
    std::vector<uint8_t> ring(sideview::ring::TOTAL_BYTES, 0);
    sideview::ring::reset(ring.data());
    FakeSource source(false, false, false);
    const char s = 'S';
    assert(send(sv[0], &s, 1, 0) == 1);
    g_fake_now = 0;
    g_fake_step = 1;
    std::string err;
    sideview::receiver::SessionHooks hooks;
    hooks.now_ms = fake_now;
    sideview::receiver::SessionResult result = sideview::receiver::run_session(
        sv[1], ring.data(), source, test_config(100000, 100), hooks, &err);
    assert(result == sideview::receiver::kSessionEnded);
    close(sv[0]);
    close(sv[1]);
}

void test_heartbeat_timeout() {
    int sv[2];
    assert(socketpair(AF_UNIX, SOCK_STREAM, 0, sv) == 0);
    std::vector<uint8_t> ring(sideview::ring::TOTAL_BYTES, 0);
    sideview::ring::reset(ring.data());
    FakeSource source(true, true, false);
    g_fake_now = 0;
    g_fake_step = 500;
    std::string err;
    sideview::receiver::SessionHooks hooks;
    hooks.now_ms = fake_now;
    sideview::receiver::SessionResult result = sideview::receiver::run_session(
        sv[1], ring.data(), source, test_config(1800, 0), hooks, &err);
    assert(result == sideview::receiver::kSessionHeartbeatTimeout);
    assert(err == "heartbeat_timeout");
    close(sv[0]);
    close(sv[1]);
}

void test_same_frame_rewrites_sequence() {
    int sv[2];
    assert(socketpair(AF_UNIX, SOCK_STREAM, 0, sv) == 0);
    std::vector<uint8_t> ring(sideview::ring::TOTAL_BYTES, 0);
    sideview::ring::reset(ring.data());
    FakeSource source(true, true, false);
    g_fake_now = 0;
    g_fake_step = 1;
    std::string err;
    sideview::receiver::SessionHooks hooks;
    hooks.now_ms = fake_now;
    sideview::receiver::SessionResult result = sideview::receiver::run_session(
        sv[1], ring.data(), source, test_config(100000, 5), hooks, &err);
    assert(result == sideview::receiver::kSessionEnded);
    assert(load_u32(ring.data() + 16) == 5u);
    close(sv[0]);
    close(sv[1]);
}

void test_same_without_previous_frame_does_not_write() {
    int sv[2];
    assert(socketpair(AF_UNIX, SOCK_STREAM, 0, sv) == 0);
    std::vector<uint8_t> ring(sideview::ring::TOTAL_BYTES, 0);
    sideview::ring::reset(ring.data());
    FakeSource source(true, false, true);
    g_fake_now = 0;
    g_fake_step = 1;
    std::string err;
    sideview::receiver::SessionHooks hooks;
    hooks.now_ms = fake_now;
    sideview::receiver::SessionResult result = sideview::receiver::run_session(
        sv[1], ring.data(), source, test_config(100000, 4), hooks, &err);
    assert(result == sideview::receiver::kSessionEnded);
    assert(load_u32(ring.data() + 16) == 0u);
    close(sv[0]);
    close(sv[1]);
}

void test_p_does_not_pause_publishing() {
    int sv[2];
    assert(socketpair(AF_UNIX, SOCK_STREAM, 0, sv) == 0);
    std::vector<uint8_t> ring(sideview::ring::TOTAL_BYTES, 0);
    sideview::ring::reset(ring.data());
    FakeSource source(true, true, false);
    sideview::receiver::SessionConfig cfg;
    cfg.heartbeat_timeout_ms = 3000;
    cfg.poll_ms = 1;
    cfg.max_iterations = 0;
    sideview::receiver::SessionHooks hooks;
    hooks.now_ms = nullptr;
    sideview::receiver::SessionResult result = sideview::receiver::kSessionError;
    std::string err;
    std::thread worker([&]() {
        result = sideview::receiver::run_session(sv[1], ring.data(), source, cfg, hooks, &err);
    });
    const char h = 'H';
    assert(send(sv[0], &h, 1, 0) == 1);
    char r = 0;
    assert(recv(sv[0], &r, 1, MSG_WAITALL) == 1);
    assert(r == 'R');
    for (int i = 0; i < 200 && load_u32(ring.data() + 16) == 0u; ++i) usleep(1000);
    assert(load_u32(ring.data() + 16) > 0u);
    const char p = 'P';
    assert(send(sv[0], &p, 1, 0) == 1);
    uint32_t before = load_u32(ring.data() + 16);
    usleep(20000);
    uint32_t after = load_u32(ring.data() + 16);
    assert(after > before);
    const char s = 'S';
    assert(send(sv[0], &s, 1, 0) == 1);
    worker.join();
    assert(result == sideview::receiver::kSessionEnded);
    close(sv[0]);
    close(sv[1]);
}

void test_open_shm_rejects_missing_and_symlink() {
    uint8_t* base = nullptr;
    std::string err;
    assert(!sideview::receiver::open_shm("/tmp/sideview-dual-missing-ring",
                                         sideview::ring::TOTAL_BYTES, &base, &err));
    assert(err == "shm_open_failed");
    char dir[] = "/tmp/sideview-dual-shm-XXXXXX";
    assert(mkdtemp(dir) != nullptr);
    std::string real = std::string(dir) + "/real";
    std::string link = std::string(dir) + "/link";
    int fd = open(real.c_str(), O_CREAT | O_RDWR, 0600);
    assert(fd >= 0);
    close(fd);
    assert(symlink(real.c_str(), link.c_str()) == 0);
    err.clear();
    assert(!sideview::receiver::open_shm(link.c_str(), sideview::ring::TOTAL_BYTES, &base, &err));
    assert(err == "shm_open_failed");
    unlink(link.c_str());
    unlink(real.c_str());
    rmdir(dir);
}

}  // namespace

int main() {
    test_ready_once();
    test_stop_command();
    test_heartbeat_timeout();
    test_same_frame_rewrites_sequence();
    test_same_without_previous_frame_does_not_write();
    test_p_does_not_pause_publishing();
    test_open_shm_rejects_missing_and_symlink();
    std::cout << "PASS session\n";
    return 0;
}
```

- [ ] **Step 2: 运行测试确认失败**

Run: `make -C native/receiver test`
Expected: FAIL，编译器报找不到 `session.h`。

- [ ] **Step 3: 实现 session、shm 打开、receiver 主循环与 systemd 单元**

`native/receiver/src/session.h`：

```cpp
// SPDX-License-Identifier: GPL-3.0-or-later
#ifndef SIDEVIEW_RECEIVER_SESSION_H
#define SIDEVIEW_RECEIVER_SESSION_H

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace sideview {
namespace receiver {

struct SessionConfig {
    int64_t heartbeat_timeout_ms;
    int64_t poll_ms;
    int max_iterations;
};

struct FrameSource {
    virtual ~FrameSource() {}
    virtual bool capture_ready() const = 0;
    virtual int ready_fd() const = 0;
    virtual bool take(std::vector<uint8_t>* frame, uint64_t* id, bool* same) = 0;
    virtual void retry_sources(int64_t now_ms) = 0;
};

struct SessionHooks {
    int64_t (*now_ms)();
};

enum SessionResult {
    kSessionEnded = 0,
    kSessionDisconnected = 1,
    kSessionHeartbeatTimeout = 2,
    kSessionError = 3
};

SessionResult run_session(int client_fd, uint8_t* ring, FrameSource& source,
                          const SessionConfig& config, const SessionHooks& hooks,
                          std::string* error);
bool open_shm(const char* path, size_t total_bytes, uint8_t** base_out, std::string* error);
void close_shm(uint8_t* base, size_t total_bytes);

}
}

#endif
```

`native/receiver/src/session.cpp`：

```cpp
// SPDX-License-Identifier: GPL-3.0-or-later
#include "session.h"
#include "sideview/ring.h"
#include <cerrno>
#include <cstring>
#include <fcntl.h>
#include <poll.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

namespace sideview {
namespace receiver {
namespace {

void fail(std::string* error, const char* text) {
    if (error) *error = text;
}

int64_t default_now_ms() {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return static_cast<int64_t>(ts.tv_sec) * 1000 + ts.tv_nsec / 1000000;
}

int64_t current_ms(const SessionHooks& hooks) {
    return hooks.now_ms ? hooks.now_ms() : default_now_ms();
}

}  // namespace

bool open_shm(const char* path, size_t total_bytes, uint8_t** base_out, std::string* error) {
    if (!path || !base_out) {
        fail(error, "shm_open_failed");
        return false;
    }
    int fd = open(path, O_RDWR | O_NOFOLLOW | O_CLOEXEC);
    if (fd < 0) {
        fail(error, "shm_open_failed");
        return false;
    }
    struct stat st;
    if (fstat(fd, &st) < 0 || !S_ISREG(st.st_mode)) {
        close(fd);
        fail(error, "shm_not_regular");
        return false;
    }
    if (st.st_uid != 0) {
        close(fd);
        fail(error, "shm_owner");
        return false;
    }
    if (st.st_nlink != 1) {
        close(fd);
        fail(error, "shm_links");
        return false;
    }
    if (ftruncate(fd, static_cast<off_t>(total_bytes)) < 0) {
        close(fd);
        fail(error, "shm_truncate");
        return false;
    }
    void* map = mmap(nullptr, total_bytes, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    close(fd);
    if (map == MAP_FAILED) {
        fail(error, "shm_mmap");
        return false;
    }
    *base_out = static_cast<uint8_t*>(map);
    return true;
}

void close_shm(uint8_t* base, size_t total_bytes) {
    if (base) munmap(base, total_bytes);
}

SessionResult run_session(int client_fd, uint8_t* ring, FrameSource& source,
                          const SessionConfig& config, const SessionHooks& hooks,
                          std::string* error) {
    int64_t last_heartbeat = current_ms(hooks);
    bool ready_sent = false;
    bool have_current = false;
    std::vector<uint8_t> current;
    std::vector<uint8_t> frame;
    int iterations = 0;

    while (config.max_iterations == 0 || iterations < config.max_iterations) {
        ++iterations;
        struct pollfd fds[2];
        fds[0].fd = client_fd;
        fds[0].events = POLLIN;
        fds[0].revents = 0;
        fds[1].fd = source.ready_fd();
        fds[1].events = POLLIN;
        fds[1].revents = 0;
        int nfds = fds[1].fd >= 0 ? 2 : 1;
        int pr = poll(fds, static_cast<nfds_t>(nfds), static_cast<int>(config.poll_ms));
        if (pr < 0 && errno != EINTR) {
            fail(error, "poll_failed");
            return kSessionError;
        }

        if (fds[0].revents & (POLLERR | POLLHUP | POLLNVAL)) return kSessionDisconnected;
        if (fds[0].revents & POLLIN) {
            char buf[32];
            ssize_t n = recv(client_fd, buf, sizeof(buf), 0);
            if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
                n = 0;
            } else if (n <= 0) {
                return kSessionDisconnected;
            }
            for (ssize_t i = 0; i < n; ++i) {
                if (buf[i] == 'H') {
                    last_heartbeat = current_ms(hooks);
                } else if (buf[i] == 'S') {
                    return kSessionEnded;
                }
            }
        }

        source.retry_sources(current_ms(hooks));

        if (!ready_sent && source.capture_ready()) {
            const char r = 'R';
            if (send(client_fd, &r, 1, MSG_NOSIGNAL) != 1) return kSessionDisconnected;
            ready_sent = true;
        }

        if (fds[1].fd >= 0 && (fds[1].revents & POLLIN)) {
            uint64_t id = 0;
            bool same = false;
            frame.clear();
            if (source.take(&frame, &id, &same)) {
                if (!same) {
                    if (frame.size() != sideview::ring::FRAME_BYTES) {
                        fail(error, "bad_frame_size");
                        return kSessionError;
                    }
                    current.swap(frame);
                    have_current = true;
                }
                if (have_current) {
                    std::string write_error;
                    if (!sideview::ring::write_atlas_frame(
                            ring, current.data(), current.size(), nullptr, &write_error)) {
                        fail(error, write_error.c_str());
                        return kSessionError;
                    }
                }
            }
        }

        if (current_ms(hooks) - last_heartbeat >= config.heartbeat_timeout_ms) {
            fail(error, "heartbeat_timeout");
            return kSessionHeartbeatTimeout;
        }
    }
    return kSessionEnded;
}

}
}
```

`native/receiver/src/main.cpp`：

```cpp
// SPDX-License-Identifier: GPL-3.0-or-later
#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif
#include "session.h"
#include "sideview/ring.h"
#include "video_producer.h"
#include <csignal>
#include <cstdlib>
#include <cstring>
#include <poll.h>
#include <string>
#include <sys/socket.h>
#include <unistd.h>
#include <vector>

namespace {

volatile sig_atomic_t g_running = 1;

void on_stop(int) { g_running = 0; }

class ProducerSource : public sideview::receiver::FrameSource {
public:
    explicit ProducerSource(woc::VideoProducer* video) : video_(video) {}
    bool capture_ready() const override { return video_->capture_ready(); }
    int ready_fd() const override { return video_->ready_fd(); }
    bool take(std::vector<uint8_t>* frame, uint64_t* id, bool* same) override {
        return video_->take(frame, id, same);
    }
    void retry_sources(int64_t now_ms) override { video_->retry_sources(now_ms); }
private:
    woc::VideoProducer* video_;
};

}  // namespace

int main() {
    const char* listen_fds = std::getenv("LISTEN_FDS");
    if (!listen_fds || std::strcmp(listen_fds, "1") != 0) return 2;
    std::signal(SIGTERM, on_stop);
    std::signal(SIGINT, on_stop);
    const char* ring_path = "/dev/shm/mgu-video-sideview-dual";
    uint8_t* ring = nullptr;
    std::string error;
    if (!sideview::receiver::open_shm(ring_path, sideview::ring::TOTAL_BYTES, &ring, &error)) {
        return 3;
    }
    sideview::ring::reset(ring);
    woc::VideoConfig cfg;
    cfg.avb_stream = "media_transport.avb_streaming.1";
    cfg.drm_device = "/dev/dri/renderD128";
    cfg.tex_width = sideview::ring::WIDTH;
    cfg.tex_height = sideview::ring::HEIGHT;
    cfg.tex_level_bits = 0;
    cfg.picture_fps = 15;
    woc::VideoProducer producer(cfg);
    producer.set_pictures(true);
    int exit_code = 0;
    if (producer.ready_fd() < 0) {
        exit_code = 4;
    } else {
        ProducerSource source(&producer);
        sideview::receiver::SessionConfig config;
        config.heartbeat_timeout_ms = 1800;
        config.poll_ms = 60;
        config.max_iterations = 0;
        sideview::receiver::SessionHooks hooks;
        hooks.now_ms = nullptr;
        while (g_running) {
            struct pollfd p;
            p.fd = 3;
            p.events = POLLIN;
            p.revents = 0;
            int ready = poll(&p, 1, 150);
            if (ready <= 0) continue;
            if (!(p.revents & POLLIN)) continue;
            int client = accept4(3, nullptr, nullptr, SOCK_CLOEXEC | SOCK_NONBLOCK);
            if (client < 0) continue;
            std::string session_error;
            sideview::receiver::SessionResult result = sideview::receiver::run_session(
                client, ring, source, config, hooks, &session_error);
            close(client);
            if (result == sideview::receiver::kSessionError) {
                exit_code = 5;
                break;
            }
        }
    }
    unlink(ring_path);
    sideview::receiver::close_shm(ring, sideview::ring::TOTAL_BYTES);
    return exit_code;
}
```

`native/receiver/Makefile` 更新为：

```make
CXX ?= c++
CXXFLAGS ?= -std=c++14 -O2 -g -Wall -Wextra -Werror
CPPFLAGS += -Iinclude -Isrc
RECEIVER_INC = -Iinclude -Isrc -Ivendor/woc/src -Ivendor/cr-kit/kit -Ivendor/cr-kit/src
RECEIVER_LIBS ?= -lmfx -lva -lva-drm -lpthread
VENDOR_WOC_SRC = vendor/woc/src/video_producer.cpp vendor/woc/src/freeze_watch.cpp \
    vendor/woc/src/h264_source.cpp vendor/woc/src/udp_source.cpp vendor/woc/src/avb_source.cpp \
    vendor/woc/src/framing_probe.cpp vendor/woc/src/rtp_h264.cpp vendor/woc/src/sps_info.cpp \
    vendor/woc/src/decoder_msdk.cpp vendor/woc/src/nal_reader.cpp vendor/woc/src/stream_health.cpp
VENDOR_CR_SRC = vendor/cr-kit/kit/yuv_atlas.cpp vendor/cr-kit/src/log.cpp
RECEIVER_SRC = src/main.cpp src/session.cpp src/ring.cpp $(VENDOR_WOC_SRC) $(VENDOR_CR_SRC)

.PHONY: test clean receiver
test: tests/ring_test tests/session_test
	./tests/ring_test
	./tests/session_test

tests/ring_test: tests/ring_test.cpp src/ring.cpp include/sideview/ring.h
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) tests/ring_test.cpp src/ring.cpp -pthread -o $@

tests/session_test: tests/session_test.cpp src/session.cpp src/ring.cpp src/session.h include/sideview/ring.h
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) tests/session_test.cpp src/session.cpp src/ring.cpp -pthread -o $@

receiver: build/sideview-dual-receiver
build/sideview-dual-receiver: $(RECEIVER_SRC)
	mkdir -p build
	$(CXX) $(RECEIVER_INC) $(CXXFLAGS) $(RECEIVER_SRC) $(RECEIVER_LIBS) -o $@

clean:
	rm -f tests/ring_test tests/session_test
	rm -rf build
```

`native/receiver/packaging/prepare-video-ring.sh`：

```sh
#!/bin/sh
# 以 root 在私有临时目录创建 ring 文件，再原子链接到 /dev/shm 且不覆盖已有条目。
set -eu
umask 077

root=/dev/shm
name=mgu-video-sideview-dual
stage=$(mktemp -d "$root/.sideview-dual.XXXXXX")
cleanup() {
    rm -f "$stage/$name"
    rmdir "$stage" 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

: > "$stage/$name"
chown root:hmi_5000 "$stage/$name"
chmod 0664 "$stage/$name"
ln "$stage/$name" "$root/"
```

`native/receiver/packaging/units/sideview-dual-receiver.service`：

```ini
[Unit]
Description=Side View Dual AVB camera receiver
After=media-bus.service
Conflicts=bimmerhub-cam34.service bimmerhub-cam34.socket

[Service]
Type=simple
User=hmi_5000
Group=hmi_5000
SupplementaryGroups=mgu_ufipc tm_oap_app video
ExecStartPre=+/bin/sh /var/opt/sideview-dual/current/prepare-video-ring.sh
ExecStart=/var/opt/sideview-dual/current/sideview-dual-receiver
ExecStopPost=+/bin/rm -f /dev/shm/mgu-video-sideview-dual
Nice=5
CPUQuota=100%
MemoryLimit=192M
TasksMax=32
LimitCORE=1
Restart=no

[Install]
WantedBy=multi-user.target
```

`native/receiver/packaging/units/sideview-dual-receiver.socket`：

```ini
[Unit]
Description=Side View Dual receiver control socket

[Socket]
ListenStream=/run/sideview-dual/ctl.sock
SocketMode=0660
SocketGroup=tm_oap_app
DirectoryMode=0755
RemoveOnStop=yes

[Install]
WantedBy=sockets.target
```

- [ ] **Step 4: 运行测试确认通过**

Run: `make -C native/receiver test`
Expected: PASS，依次输出 `PASS ring` 和 `PASS session`。

- [ ] **Step 5: 提交**

```bash
git add native/receiver/src/session.h native/receiver/src/session.cpp native/receiver/src/main.cpp \
        native/receiver/tests/session_test.cpp native/receiver/Makefile native/receiver/packaging
git commit -m "feat: add socket-activated receiver session and packaging units"
```

---

### Task 9: ring reader 与 I420 → atlas 转换

**Files:**
- Create: `bridge/i420.js`
- Create: `bridge/ring-reader.js`
- Create: `tests/i420.test.js`
- Create: `tests/ring-reader.test.js`

**Interfaces:**
- Consumes: Task 8 receiver 写入的 `/dev/shm/mgu-video-sideview-dual` 3-slot ring。
- Produces:
  - `bridge/i420.js`：
    - 常量 `WIDTH=1088`、`HEIGHT=408`、`Y_BYTES=443904`、`UV_ROW_BYTES=544`、`UV_ROWS=204`、`UV_BYTES=110976`、`FRAME_BYTES=665856`、`ATLAS_BYTES=665856`。
    - `planarToAtlas(planarBuffer) -> Buffer`：前 `Y_BYTES` 原样复制；其余按 `UV_ROWS` 行，每行先 `U` 的 `544` 字节，再 `V` 的 `544` 字节。
    - `atlasToPlanar(atlasBuffer) -> Buffer`：上述变换的逆变换，供测试与校验使用。
    - 输入长度不等于 `FRAME_BYTES` 时抛出 `RangeError`，消息为 `invalid planar buffer size` / `invalid atlas buffer size`。
  - `bridge/ring-reader.js`：
    - 常量 `HEADER_SIZE=64`、`WIDTH=1088`、`HEIGHT=408`、`SLOTS=3`、`MATRIX=1`、`RANGE=0`、`FORMAT=0`、`FRAME_BYTES=665856`、`TOTAL_BYTES=1997632`、`DEFAULT_STALE_MS=500`、`RING_PATH='/dev/shm/mgu-video-sideview-dual'`。
    - `createRingReader(options) -> reader`，`options` 支持 `{ path, staleMs=500, now=Date.now, fs=require('fs') }`（`fs` 注入仅用于测试 sequence 竞争）。
    - `reader.read(nowMs) -> { ok, reason, sequence, ageMs, frame }`：
      - 成功：`{ ok: true, reason: null, sequence, ageMs, frame }`，`frame` 为 planar I420 `Buffer`。
      - 失败 `reason` 仅允许：`missing`、`open_failed`、`io_error`、`bad_size`、`bad_magic`、`bad_version`、`bad_dimensions`、`bad_slots`、`bad_matrix`、`bad_range`、`bad_format`、`bad_reserved`、`empty`、`bad_slot`、`stale`、`sequence_changed`。
      - 读取前后 `sequence`/`slot` 不一致时最多重试 4 次；仍不一致返回 `sequence_changed`。
      - `sequence` 未更新超过 `staleMs` 返回 `ok: false, reason: 'stale'`，`frame: null`，不得返回冻结帧。
    - `reader.close()`：关闭文件描述符并把 sequence 跟踪重置为未初始化。

- [ ] **Step 1: 写失败的 I420 与 ring reader 测试**

`tests/i420.test.js`：

```javascript
'use strict';
const assert = require('assert');
const i420 = require('../bridge/i420');

async function run() {
    const planar = Buffer.alloc(i420.FRAME_BYTES);
    for (let i = 0; i < i420.Y_BYTES; i += 1) planar[i] = i & 0xff;
    planar.fill(0x55, i420.Y_BYTES, i420.Y_BYTES + i420.UV_BYTES);
    planar.fill(0xaa, i420.Y_BYTES + i420.UV_BYTES);

    const atlas = i420.planarToAtlas(planar);
    assert.strictEqual(atlas.length, i420.FRAME_BYTES);
    assert(atlas.slice(0, i420.Y_BYTES).equals(planar.slice(0, i420.Y_BYTES)));

    const firstRow = i420.Y_BYTES;
    const row = i420.UV_ROW_BYTES;
    assert.strictEqual(atlas[firstRow], 0x55);
    assert.strictEqual(atlas[firstRow + row - 1], 0x55);
    assert.strictEqual(atlas[firstRow + row], 0xaa);
    assert.strictEqual(atlas[firstRow + row * 2 - 1], 0xaa);

    let lastRow = i420.Y_BYTES + (i420.UV_ROWS - 1) * row * 2;
    for (let i = 0; i < row; i += 1) {
        assert.strictEqual(atlas[lastRow + i], 0x55);
        assert.strictEqual(atlas[lastRow + row + i], 0xaa);
    }

    const back = i420.atlasToPlanar(atlas);
    assert(back.equals(planar));

    assert.throws(function () { i420.planarToAtlas(Buffer.alloc(10)); }, /invalid planar buffer size/);
    assert.throws(function () { i420.atlasToPlanar(Buffer.alloc(10)); }, /invalid atlas buffer size/);
}

module.exports = { run };
```

`tests/ring-reader.test.js`：

```javascript
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const i420 = require('../bridge/i420');
const ringReader = require('../bridge/ring-reader');

function writeHeader(fileBuffer) {
    fileBuffer.write('MGVF', 0, 'latin1');
    fileBuffer.writeUInt32LE(1, 4);
    fileBuffer.writeUInt32LE(ringReader.WIDTH, 8);
    fileBuffer.writeUInt32LE(ringReader.HEIGHT, 12);
    fileBuffer.writeUInt32LE(0, 16);
    fileBuffer.writeUInt32LE(0, 20);
    fileBuffer.writeUInt32LE(ringReader.SLOTS, 24);
    fileBuffer.writeUInt32LE(ringReader.MATRIX, 28);
    fileBuffer.writeUInt32LE(ringReader.RANGE, 32);
    fileBuffer.writeUInt32LE(ringReader.FORMAT, 36);
}

function writeFrame(fileBuffer, slot, sequence, fill) {
    const start = ringReader.HEADER_SIZE + slot * ringReader.FRAME_BYTES;
    fileBuffer.fill(fill, start, start + ringReader.FRAME_BYTES);
    fileBuffer.writeUInt32LE(slot, 20);
    fileBuffer.writeUInt32LE(sequence, 16);
}

function createTempRing(modifier) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sideview-ring-'));
    const file = path.join(dir, 'mgu-video-sideview-dual');
    const data = Buffer.alloc(ringReader.TOTAL_BYTES);
    writeHeader(data);
    if (modifier) modifier(data);
    fs.writeFileSync(file, data);
    return { dir: dir, file: file, data: data };
}

function testValidReadAndStale(temp) {
    const ring = createTempRing(function (buf) {
        writeFrame(buf, 0, 1, 0x11);
    });
    const reader = ringReader.createRingReader({ path: ring.file, staleMs: 500 });
    const first = reader.read(1000);
    assert.strictEqual(first.ok, true);
    assert.strictEqual(first.sequence, 1);
    assert.strictEqual(first.ageMs, 0);
    assert.strictEqual(first.frame.length, i420.FRAME_BYTES);
    assert.strictEqual(first.frame[0], 0x11);

    const same = reader.read(1200);
    assert.strictEqual(same.ok, true);
    assert.strictEqual(same.ageMs, 200);

    const stale = reader.read(1600);
    assert.strictEqual(stale.ok, false);
    assert.strictEqual(stale.reason, 'stale');
    assert.strictEqual(stale.ageMs, 600);
    assert.strictEqual(stale.frame, null);

    const next = Buffer.alloc(ringReader.TOTAL_BYTES);
    ring.data.copy(next);
    writeFrame(next, 1, 2, 0x22);
    fs.writeFileSync(ring.file, next);
    const fresh = reader.read(1700);
    assert.strictEqual(fresh.ok, true);
    assert.strictEqual(fresh.sequence, 2);
    assert.strictEqual(fresh.frame[0], 0x22);
    reader.close();
    fs.unlinkSync(ring.file);
    fs.rmdirSync(ring.dir);
}

function testBadHeaders() {
    const cases = [
        ['bad_magic', function (b) { b[0] = 0; }],
        ['bad_version', function (b) { b.writeUInt32LE(2, 4); }],
        ['bad_dimensions', function (b) { b.writeUInt32LE(640, 8); }],
        ['bad_dimensions', function (b) { b.writeUInt32LE(480, 12); }],
        ['bad_slots', function (b) { b.writeUInt32LE(2, 24); }],
        ['bad_matrix', function (b) { b.writeUInt32LE(0, 28); }],
        ['bad_range', function (b) { b.writeUInt32LE(1, 32); }],
        ['bad_format', function (b) { b.writeUInt32LE(1, 36); }],
        ['bad_reserved', function (b) { b[40] = 1; }],
        ['empty', function (b) { b.writeUInt32LE(0, 16); }],
        ['bad_slot', function (b) { b.writeUInt32LE(1, 16); b.writeUInt32LE(3, 20); }]
    ];
    cases.forEach(function (entry) {
        const ring = createTempRing(function (buf) {
            writeFrame(buf, 0, 1, 0x44);
            entry[1](buf);
        });
        const reader = ringReader.createRingReader({ path: ring.file });
        const result = reader.read(1000);
        assert.strictEqual(result.ok, false, entry[0]);
        assert.strictEqual(result.reason, entry[0]);
        reader.close();
        fs.unlinkSync(ring.file);
        fs.rmdirSync(ring.dir);
    });

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sideview-ring-'));
    const shortFile = path.join(dir, 'short');
    fs.writeFileSync(shortFile, Buffer.alloc(10));
    const shortReader = ringReader.createRingReader({ path: shortFile });
    assert.strictEqual(shortReader.read(1000).reason, 'bad_size');
    shortReader.close();
    fs.unlinkSync(shortFile);
    fs.rmdirSync(dir);
}

function testMissingFile() {
    const reader = ringReader.createRingReader({ path: '/tmp/sideview-ring-does-not-exist' });
    assert.strictEqual(reader.read(1000).reason, 'missing');
    reader.close();
}

function createRaceFs(store, bumpReads) {
    let frameReads = 0;
    return {
        openSync: function () { return 42; },
        closeSync: function () {},
        readSync: function (fd, target, offset, length, position) {
            if (position === 0 && length === ringReader.HEADER_SIZE) {
                store.copy(target, offset, 0, ringReader.HEADER_SIZE);
                return ringReader.HEADER_SIZE;
            }
            if (position === 16 && length === 8) {
                store.copy(target, offset, 16, 24);
                return 8;
            }
            if (length === ringReader.FRAME_BYTES) {
                frameReads += 1;
                store.copy(target, offset, position, position + length);
                if (frameReads <= bumpReads) {
                    const seq = store.readUInt32LE(16) + 1;
                    const slot = (store.readUInt32LE(20) + 1) % ringReader.SLOTS;
                    writeFrame(store, slot, seq, 0x31 + slot);
                }
                return ringReader.FRAME_BYTES;
            }
            throw new Error('unexpected read at ' + position + ' length ' + length);
        }
    };
}

function testSequenceRace() {
    const store = Buffer.alloc(ringReader.TOTAL_BYTES);
    writeHeader(store);
    writeFrame(store, 0, 1, 0x31);
    const reader = ringReader.createRingReader({
        path: '/virtual/ring',
        fs: createRaceFs(store, 1)
    });
    const result = reader.read(1000);
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.sequence, 2);
    assert.strictEqual(result.frame[0], 0x32);
    reader.close();

    const store2 = Buffer.alloc(ringReader.TOTAL_BYTES);
    writeHeader(store2);
    writeFrame(store2, 0, 1, 0x31);
    const reader2 = ringReader.createRingReader({
        path: '/virtual/ring',
        fs: createRaceFs(store2, 100)
    });
    const failed = reader2.read(1000);
    assert.strictEqual(failed.ok, false);
    assert.strictEqual(failed.reason, 'sequence_changed');
    reader2.close();
}

async function run() {
    testValidReadAndStale();
    testBadHeaders();
    testMissingFile();
    testSequenceRace();
}

module.exports = { run };
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test`
Expected: FAIL，`Cannot find module '../bridge/i420'`。

- [ ] **Step 3: 实现 I420 转换与 ring reader**

`bridge/i420.js`：

```javascript
'use strict';

var WIDTH = 1088;
var HEIGHT = 408;
var Y_BYTES = WIDTH * HEIGHT;
var UV_ROW_BYTES = WIDTH / 2;
var UV_ROWS = HEIGHT / 2;
var UV_BYTES = UV_ROW_BYTES * UV_ROWS;
var FRAME_BYTES = Y_BYTES + 2 * UV_BYTES;

function planarToAtlas(planar) {
    if (!Buffer.isBuffer(planar) || planar.length !== FRAME_BYTES) {
        throw new RangeError('invalid planar buffer size');
    }
    var atlas = Buffer.alloc(FRAME_BYTES);
    planar.copy(atlas, 0, 0, Y_BYTES);
    var uBase = Y_BYTES;
    var vBase = Y_BYTES + UV_BYTES;
    var atlasBase = Y_BYTES;
    var rowStride = UV_ROW_BYTES * 2;
    for (var row = 0; row < UV_ROWS; row += 1) {
        var uStart = uBase + row * UV_ROW_BYTES;
        var vStart = vBase + row * UV_ROW_BYTES;
        var out = atlasBase + row * rowStride;
        planar.copy(atlas, out, uStart, uStart + UV_ROW_BYTES);
        planar.copy(atlas, out + UV_ROW_BYTES, vStart, vStart + UV_ROW_BYTES);
    }
    return atlas;
}

function atlasToPlanar(atlas) {
    if (!Buffer.isBuffer(atlas) || atlas.length !== FRAME_BYTES) {
        throw new RangeError('invalid atlas buffer size');
    }
    var planar = Buffer.alloc(FRAME_BYTES);
    atlas.copy(planar, 0, 0, Y_BYTES);
    var uBase = Y_BYTES;
    var vBase = Y_BYTES + UV_BYTES;
    var atlasBase = Y_BYTES;
    var rowStride = UV_ROW_BYTES * 2;
    for (var row = 0; row < UV_ROWS; row += 1) {
        var src = atlasBase + row * rowStride;
        var uStart = uBase + row * UV_ROW_BYTES;
        var vStart = vBase + row * UV_ROW_BYTES;
        atlas.copy(planar, uStart, src, src + UV_ROW_BYTES);
        atlas.copy(planar, vStart, src + UV_ROW_BYTES, src + rowStride);
    }
    return planar;
}

module.exports = {
    WIDTH: WIDTH,
    HEIGHT: HEIGHT,
    Y_BYTES: Y_BYTES,
    UV_ROW_BYTES: UV_ROW_BYTES,
    UV_ROWS: UV_ROWS,
    UV_BYTES: UV_BYTES,
    FRAME_BYTES: FRAME_BYTES,
    ATLAS_BYTES: FRAME_BYTES,
    planarToAtlas: planarToAtlas,
    atlasToPlanar: atlasToPlanar
};
```

`bridge/ring-reader.js`：

```javascript
'use strict';
var fs = require('fs');

var HEADER_SIZE = 64;
var WIDTH = 1088;
var HEIGHT = 408;
var SLOTS = 3;
var MATRIX = 1;
var RANGE = 0;
var FORMAT = 0;
var Y_BYTES = WIDTH * HEIGHT;
var UV_BYTES = (WIDTH / 2) * (HEIGHT / 2);
var FRAME_BYTES = Y_BYTES + 2 * UV_BYTES;
var TOTAL_BYTES = HEADER_SIZE + SLOTS * FRAME_BYTES;
var DEFAULT_STALE_MS = 500;
var RING_PATH = '/dev/shm/mgu-video-sideview-dual';
var MAX_ATTEMPTS = 4;

function validateHeader(header) {
    if (header[0] !== 0x4d || header[1] !== 0x47 || header[2] !== 0x56 || header[3] !== 0x46) {
        return 'bad_magic';
    }
    if (header.readUInt32LE(4) !== 1) return 'bad_version';
    if (header.readUInt32LE(8) !== WIDTH || header.readUInt32LE(12) !== HEIGHT) return 'bad_dimensions';
    if (header.readUInt32LE(24) !== SLOTS) return 'bad_slots';
    if (header.readUInt32LE(28) !== MATRIX) return 'bad_matrix';
    if (header.readUInt32LE(32) !== RANGE) return 'bad_range';
    if (header.readUInt32LE(36) !== FORMAT) return 'bad_format';
    for (var i = 40; i < HEADER_SIZE; i += 1) {
        if (header[i] !== 0) return 'bad_reserved';
    }
    return null;
}

function createRingReader(options) {
    options = options || {};
    var filePath = options.path || RING_PATH;
    var staleMs = options.staleMs === undefined ? DEFAULT_STALE_MS : options.staleMs;
    var now = options.now || Date.now;
    var fsModule = options.fs || fs;
    var fd = null;
    var lastSequence = null;
    var lastChangeMs = null;

    function failure(reason, sequence, ageMs) {
        return {
            ok: false,
            reason: reason,
            sequence: sequence === undefined ? null : sequence,
            ageMs: ageMs === undefined ? null : ageMs,
            frame: null
        };
    }

    function closeFd() {
        if (fd !== null) {
            try { fsModule.closeSync(fd); } catch (err) { /* ignore */ }
            fd = null;
        }
    }

    function ensureOpen() {
        if (fd !== null) return null;
        try {
            fd = fsModule.openSync(filePath, 'r');
        } catch (err) {
            fd = null;
            return (err && err.code === 'ENOENT') ? 'missing' : 'open_failed';
        }
        return null;
    }

    function readOnce(at) {
        var openError = ensureOpen();
        if (openError) return { done: true, result: failure(openError) };

        var header = Buffer.alloc(HEADER_SIZE);
        var n;
        try {
            n = fsModule.readSync(fd, header, 0, HEADER_SIZE, 0);
        } catch (err) {
            closeFd();
            return { done: true, result: failure(err && err.code === 'ENOENT' ? 'missing' : 'io_error') };
        }
        if (n !== HEADER_SIZE) return { done: true, result: failure('bad_size') };

        var headerError = validateHeader(header);
        if (headerError) return { done: true, result: failure(headerError) };

        var sequence = header.readUInt32LE(16);
        var slot = header.readUInt32LE(20);
        if (sequence === 0) return { done: true, result: failure('empty', 0, null) };
        if (slot >= SLOTS) return { done: true, result: failure('bad_slot', sequence, null) };

        if (lastSequence !== sequence) {
            lastSequence = sequence;
            lastChangeMs = at;
        }
        var ageMs = at - lastChangeMs;
        if (ageMs > staleMs) {
            return { done: true, result: failure('stale', sequence, ageMs) };
        }

        var frame = Buffer.alloc(FRAME_BYTES);
        var framePosition = HEADER_SIZE + slot * FRAME_BYTES;
        try {
            n = fsModule.readSync(fd, frame, 0, FRAME_BYTES, framePosition);
        } catch (err) {
            closeFd();
            return { done: true, result: failure(err && err.code === 'ENOENT' ? 'missing' : 'io_error') };
        }
        if (n !== FRAME_BYTES) return { done: true, result: failure('bad_size', sequence, ageMs) };

        var tail = Buffer.alloc(8);
        try {
            n = fsModule.readSync(fd, tail, 0, 8, 16);
        } catch (err) {
            closeFd();
            return { done: true, result: failure(err && err.code === 'ENOENT' ? 'missing' : 'io_error') };
        }
        if (n !== 8) return { done: true, result: failure('bad_size', sequence, ageMs) };

        if (tail.readUInt32LE(0) !== sequence || tail.readUInt32LE(4) !== slot) {
            return { done: false };
        }

        return {
            done: true,
            result: { ok: true, reason: null, sequence: sequence, ageMs: ageMs, frame: frame }
        };
    }

    function read(nowMs) {
        var at = typeof nowMs === 'number' ? nowMs : now();
        for (var attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
            var outcome = readOnce(at);
            if (outcome.done) return outcome.result;
        }
        return failure('sequence_changed', lastSequence, lastChangeMs === null ? null : at - lastChangeMs);
    }

    function close() {
        closeFd();
        lastSequence = null;
        lastChangeMs = null;
    }

    return { read: read, close: close };
}

module.exports = {
    HEADER_SIZE: HEADER_SIZE,
    WIDTH: WIDTH,
    HEIGHT: HEIGHT,
    SLOTS: SLOTS,
    MATRIX: MATRIX,
    RANGE: RANGE,
    FORMAT: FORMAT,
    FRAME_BYTES: FRAME_BYTES,
    TOTAL_BYTES: TOTAL_BYTES,
    DEFAULT_STALE_MS: DEFAULT_STALE_MS,
    RING_PATH: RING_PATH,
    validateHeader: validateHeader,
    createRingReader: createRingReader
};
```

- [ ] **Step 4: 运行测试确认通过**

Run: `npm test`
Expected: PASS，包含 `i420` 与 `ring-reader` 两组测试。

- [ ] **Step 5: 提交**

```bash
git add bridge/i420.js bridge/ring-reader.js tests/i420.test.js tests/ring-reader.test.js
git commit -m "feat: read shared-memory video ring and convert I420 to atlas"
```

---

### Task 10: `mgu-render/1` 最小 Node 8 客户端

**Files:**
- Create: `bridge/mgu-client.js`
- Create: `tests/mgu-client.test.js`

**Interfaces:**
- Consumes: `mgu-render` Unix socket（顺序 `/run/mgu-render/render.sock`、`/run/mgu-renderd/renderd.sock`，环境变量 `MGU_RENDER_SOCKET` 存在时只使用该路径）。
- Produces:
  - `bridge/mgu-client.js` 导出 `createMguClient(options) -> EventEmitter client`，以及 `TYPES`、`OP_VIDEO`、`MODES`、`buildMessage(type, payload)`、`videoOpWords(id, geometry)`。
  - `options`：`{ appId='sideview_dual', videoId=1, videoPath='/dev/shm/mgu-video-sideview-dual', socketPaths, retryMs=3000, grabIntervalMs=500, mode='layer', setInterval, clearInterval, setTimeout, clearTimeout, createConnection }`。
  - 方法：
    - `connect()`：开始连接，失败时按 `retryMs` 重连。
    - `configure(geometry)`：保存 `{ x, y, w, h, radius }`；已就绪时发送 `PLACE`、`VIDEO`、`FRAME`。
    - `show(geometry?)`：置 `visible=true` 并发送 `PLACE`、`VIDEO`、`FRAME`、`SHOW(1)`；未就绪时记住意图，`READY` 后补发。
    - `hide()`：置 `visible=false`，已就绪时发送 `SHOW(0)`。
    - `close()`：停止定时器；已就绪时发送 `SHOW(0)`、`DROP_VIDEO(1)` 并关闭 socket。
    - `snapshot()`：`{ connected, ready, native, visible, videoSent, geometry, screen, info, error }`。
  - 事件：`ready({ screen, info })`、`unavailable({ code: 'mgu_unavailable', reason })`、`closed()`、`state({ mode, onScreen, front })`。
  - 协议 framing：`u32 type LE` + `u32 paddedLen LE`（包含 padding）+ payload + 零 padding 到 4 字节；`HELLO` 载荷为 `appId + '\0' + 'proto=mgu-render/1'`；`VIDEO` 载荷为 `u32 id` + UTF-8 路径原始字节（不写 NUL）；`PLACE` 为 28 字节 `int32 x,y,w,h; float32 scale,ox,oy`；`FRAME` 为 7 个 u32 `[19, floatBits(x), floatBits(y), floatBits(w), floatBits(h), floatBits(radius), id]`。
  - 握手规则：必须先收到至少 52 字节的 `X_READY`（`0x4d520101`）才接受 `READY=101`；只有 `READY` 时立即销毁连接、不得进入 ready，并上报 `unavailable`（`reason: 'missing_x_ready'`）。
  - 保活规则：收到 `X_READY` 后立即发送一次 `X_GRAB(0)`，随后每 500 ms 发送一次 `X_GRAB(0)`；绝不发送 `X_GRAB(1)`，不抓输入。
  - 重连规则：连接建立后先发 `HELLO`；每次收到 `READY` 后按顺序重发 `X_MODE`、`PLACE`、`VIDEO`、`FRAME`、`SHOW(1)`（当 `visible` 为真）。
  - 不复制 TCsF 的 `mgu_render_client.js`；本客户端仅实现 Side View Dual 所需的最小子集。

- [ ] **Step 1: 写失败的 mgu-render 协议模拟测试**

`tests/mgu-client.test.js`：

```javascript
'use strict';
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const mguClient = require('../bridge/mgu-client');

function waitFor(predicate, timeoutMs) {
    const started = Date.now();
    return new Promise(function (resolve, reject) {
        (function check() {
            let ok = false;
            try { ok = predicate(); } catch (err) { reject(err); return; }
            if (ok) { resolve(); return; }
            if (Date.now() - started > timeoutMs) { reject(new Error('waitFor timeout')); return; }
            setTimeout(check, 5);
        })();
    });
}

function createScheduler() {
    let nextId = 1;
    const timers = {};
    return {
        setInterval: function (fn, ms) { const id = nextId++; timers[id] = { fn: fn, ms: ms, repeat: true }; return id; },
        clearInterval: function (id) { delete timers[id]; },
        setTimeout: function (fn, ms) { const id = nextId++; timers[id] = { fn: fn, ms: ms, repeat: false }; return id; },
        clearTimeout: function (id) { delete timers[id]; },
        repeats: function () {
            return Object.keys(timers).map(function (k) { return timers[k]; }).filter(function (t) { return t.repeat; });
        },
        timeouts: function () {
            return Object.keys(timers).map(function (k) { return timers[k]; }).filter(function (t) { return !t.repeat; });
        }
    };
}

function buildMessage(type, payload) {
    const len = payload ? payload.length : 0;
    const pad = (4 - (len & 3)) & 3;
    const out = Buffer.alloc(8 + len + pad);
    out.writeUInt32LE(type >>> 0, 0);
    out.writeUInt32LE(len + pad, 4);
    if (len) payload.copy(out, 8);
    return out;
}

function buildXReady() {
    const p = Buffer.alloc(52);
    p.writeUInt32LE(1, 0);
    p.writeUInt32LE(3, 4);
    p.writeUInt32LE(16 | 256, 8);
    p.writeInt32LE(0, 12);
    p.writeInt32LE(0, 16);
    p.writeInt32LE(1920, 20);
    p.writeInt32LE(720, 24);
    p.writeInt32LE(0, 28);
    p.writeInt32LE(0, 32);
    p.writeInt32LE(1920, 36);
    p.writeInt32LE(720, 40);
    p.writeUInt32LE(64, 44);
    p.writeUInt32LE(60, 48);
    return p;
}

function buildReady() {
    const p = Buffer.alloc(12);
    p.writeUInt32LE(1, 0);
    p.writeUInt32LE(1920, 4);
    p.writeUInt32LE(720, 8);
    return p;
}

function startServer(socketPath) {
    const state = { sockets: [], messages: [], closed: [] };
    const server = net.createServer(function (socket) {
        const index = state.sockets.length;
        state.sockets.push(socket);
        state.closed.push(false);
        let buf = Buffer.alloc(0);
        socket.on('data', function (chunk) {
            buf = Buffer.concat([buf, chunk]);
            while (buf.length >= 8) {
                const type = buf.readUInt32LE(0);
                const len = buf.readUInt32LE(4);
                if (buf.length < 8 + len) break;
                state.messages.push({ socket: index, type: type, len: len, payload: buf.slice(8, 8 + len) });
                buf = buf.slice(8 + len);
            }
        });
        socket.on('close', function () { state.closed[index] = true; });
        socket.on('error', function () {});
    });
    return new Promise(function (resolve) {
        server.listen(socketPath, function () { resolve({ server: server, state: state }); });
    });
}

function messagesOf(state, socketIndex, type) {
    return state.messages.filter(function (m) {
        return m.socket === socketIndex && m.type === type;
    });
}

function createClient(socketPath, scheduler, extra) {
    const opts = Object.assign({
        appId: 'sideview_dual',
        videoId: 1,
        videoPath: '/dev/shm/mgu-video-sideview-dual',
        socketPaths: [socketPath],
        retryMs: 100000,
        grabIntervalMs: 500,
        setInterval: scheduler.setInterval,
        clearInterval: scheduler.clearInterval,
        setTimeout: scheduler.setTimeout,
        clearTimeout: scheduler.clearTimeout
    }, extra || {});
    return mguClient.createMguClient(opts);
}

async function testHandshakeFramingAndKeepalive(tmpDir) {
    const sock = path.join(tmpDir, 'render.sock');
    const server = await startServer(sock);
    const scheduler = createScheduler();
    const client = createClient(sock, scheduler);
    const unavailable = [];
    client.on('unavailable', function (e) { unavailable.push(e); });
    client.configure({ x: 640, y: 432, w: 640, h: 240, radius: 16 });
    client.show();
    client.connect();

    await waitFor(function () { return server.state.sockets.length === 1; }, 1000);
    const s = server.state.sockets[0];
    await waitFor(function () { return server.state.messages.length >= 1; }, 1000);

    const hello = server.state.messages[0];
    assert.strictEqual(hello.type, mguClient.TYPES.HELLO);
    const helloPayload = Buffer.concat([
        Buffer.from('sideview_dual'), Buffer.from([0]), Buffer.from('proto=mgu-render/1')
    ]);
    assert.strictEqual(hello.len, (helloPayload.length + 3) & ~3);
    assert(hello.payload.slice(0, helloPayload.length).equals(helloPayload));
    assert(hello.payload.slice(helloPayload.length).equals(Buffer.alloc(hello.len - helloPayload.length)));

    s.write(buildMessage(mguClient.TYPES.X_READY, buildXReady()));
    await waitFor(function () { return messagesOf(server.state, 0, mguClient.TYPES.X_GRAB).length === 1; }, 1000);
    assert.strictEqual(messagesOf(server.state, 0, mguClient.TYPES.X_GRAB)[0].payload.readUInt32LE(0), 0);
    assert.strictEqual(client.snapshot().ready, false);

    s.write(buildMessage(mguClient.TYPES.READY, buildReady()));
    await waitFor(function () { return client.snapshot().ready === true; }, 1000);
    await waitFor(function () {
        return messagesOf(server.state, 0, mguClient.TYPES.SHOW).length === 1;
    }, 1000);

    const modes = messagesOf(server.state, 0, mguClient.TYPES.X_MODE);
    assert.strictEqual(modes.length, 1);
    assert.strictEqual(modes[0].payload.readUInt32LE(0), 1);

    const places = messagesOf(server.state, 0, mguClient.TYPES.PLACE);
    assert.strictEqual(places.length, 1);
    assert.strictEqual(places[0].payload.length, 28);
    assert.strictEqual(places[0].payload.readInt32LE(0), 640);
    assert.strictEqual(places[0].payload.readInt32LE(4), 432);
    assert.strictEqual(places[0].payload.readInt32LE(8), 640);
    assert.strictEqual(places[0].payload.readInt32LE(12), 240);
    assert.strictEqual(places[0].payload.readFloatLE(16), 1);
    assert.strictEqual(places[0].payload.readFloatLE(20), 0);
    assert.strictEqual(places[0].payload.readFloatLE(24), 0);

    const videos = messagesOf(server.state, 0, mguClient.TYPES.VIDEO);
    assert.strictEqual(videos.length, 1);
    assert.strictEqual(videos[0].payload.readUInt32LE(0), 1);
    assert.strictEqual(videos[0].payload.slice(4, videos[0].len).toString('utf8'),
        '/dev/shm/mgu-video-sideview-dual');

    const frames = messagesOf(server.state, 0, mguClient.TYPES.FRAME);
    assert.strictEqual(frames.length, 1);
    assert.strictEqual(frames[0].payload.length, 28);
    assert.strictEqual(frames[0].payload.readUInt32LE(0), 19);
    assert.strictEqual(frames[0].payload.readFloatLE(4), 640);
    assert.strictEqual(frames[0].payload.readFloatLE(8), 432);
    assert.strictEqual(frames[0].payload.readFloatLE(12), 640);
    assert.strictEqual(frames[0].payload.readFloatLE(16), 240);
    assert.strictEqual(frames[0].payload.readFloatLE(20), 16);
    assert.strictEqual(frames[0].payload.readUInt32LE(24), 1);

    const shows = messagesOf(server.state, 0, mguClient.TYPES.SHOW);
    assert.strictEqual(shows[0].payload.readUInt32LE(0), 1);

    const order = server.state.messages
        .filter(function (m) { return m.type !== mguClient.TYPES.HELLO && m.type !== mguClient.TYPES.X_GRAB; })
        .map(function (m) { return m.type; });
    assert.deepStrictEqual(order, [
        mguClient.TYPES.X_MODE, mguClient.TYPES.PLACE, mguClient.TYPES.VIDEO,
        mguClient.TYPES.FRAME, mguClient.TYPES.SHOW
    ]);

    const grabTimer = scheduler.repeats()[0];
    assert(grabTimer);
    assert.strictEqual(grabTimer.ms, 500);
    grabTimer.fn();
    await waitFor(function () { return messagesOf(server.state, 0, mguClient.TYPES.X_GRAB).length === 2; }, 1000);
    assert.strictEqual(messagesOf(server.state, 0, mguClient.TYPES.X_GRAB)[1].payload.readUInt32LE(0), 0);

    client.hide();
    await waitFor(function () { return messagesOf(server.state, 0, mguClient.TYPES.SHOW).length === 2; }, 1000);
    assert.strictEqual(messagesOf(server.state, 0, mguClient.TYPES.SHOW)[1].payload.readUInt32LE(0), 0);

    client.close();
    await waitFor(function () { return server.state.closed[0] === true; }, 1000);
    const allShows = messagesOf(server.state, 0, mguClient.TYPES.SHOW);
    assert.strictEqual(allShows[allShows.length - 1].payload.readUInt32LE(0), 0);
    const drops = messagesOf(server.state, 0, mguClient.TYPES.DROP_VIDEO);
    assert.strictEqual(drops.length, 1);
    assert.strictEqual(drops[0].payload.readUInt32LE(0), 1);
    assert.strictEqual(unavailable.length, 0);
    server.server.close();
}

async function testRejectsReadyWithoutXReady(tmpDir) {
    const sock = path.join(tmpDir, 'render-no-native.sock');
    const server = await startServer(sock);
    const scheduler = createScheduler();
    const client = createClient(sock, scheduler);
    const unavailable = [];
    client.on('unavailable', function (e) { unavailable.push(e); });
    client.connect();
    await waitFor(function () { return server.state.sockets.length === 1; }, 1000);
    server.state.sockets[0].write(buildMessage(mguClient.TYPES.READY, buildReady()));
    await waitFor(function () { return unavailable.length >= 1; }, 1000);
    assert.strictEqual(unavailable[0].code, 'mgu_unavailable');
    assert.strictEqual(unavailable[0].reason, 'missing_x_ready');
    assert.strictEqual(client.snapshot().ready, false);
    await waitFor(function () { return server.state.closed[0] === true; }, 1000);
    client.close();
    server.server.close();
}

async function testReconnectResendsAllState(tmpDir) {
    const sock = path.join(tmpDir, 'render-reconnect.sock');
    const server = await startServer(sock);
    const scheduler = createScheduler();
    const client = createClient(sock, scheduler);
    client.configure({ x: 100, y: 200, w: 640, h: 240, radius: 8 });
    client.show();
    client.connect();
    await waitFor(function () { return server.state.sockets.length === 1; }, 1000);
    server.state.sockets[0].write(buildMessage(mguClient.TYPES.X_READY, buildXReady()));
    server.state.sockets[0].write(buildMessage(mguClient.TYPES.READY, buildReady()));
    await waitFor(function () { return client.snapshot().ready === true; }, 1000);
    await waitFor(function () {
        return messagesOf(server.state, 0, mguClient.TYPES.SHOW).length === 1;
    }, 1000);

    server.state.sockets[0].destroy();
    await waitFor(function () { return scheduler.timeouts().length === 1; }, 1000);
    scheduler.timeouts()[0].fn();
    await waitFor(function () { return server.state.sockets.length === 2; }, 1000);
    server.state.sockets[1].write(buildMessage(mguClient.TYPES.X_READY, buildXReady()));
    server.state.sockets[1].write(buildMessage(mguClient.TYPES.READY, buildReady()));
    await waitFor(function () { return client.snapshot().ready === true; }, 1000);
    await waitFor(function () {
        return messagesOf(server.state, 1, mguClient.TYPES.X_MODE).length === 1 &&
            messagesOf(server.state, 1, mguClient.TYPES.PLACE).length === 1 &&
            messagesOf(server.state, 1, mguClient.TYPES.VIDEO).length === 1 &&
            messagesOf(server.state, 1, mguClient.TYPES.FRAME).length === 1 &&
            messagesOf(server.state, 1, mguClient.TYPES.SHOW).length === 1;
    }, 1000);
    const resent = server.state.messages
        .filter(function (m) { return m.socket === 1 && m.type !== mguClient.TYPES.HELLO && m.type !== mguClient.TYPES.X_GRAB; })
        .map(function (m) { return m.type; });
    assert.deepStrictEqual(resent, [
        mguClient.TYPES.X_MODE, mguClient.TYPES.PLACE, mguClient.TYPES.VIDEO,
        mguClient.TYPES.FRAME, mguClient.TYPES.SHOW
    ]);
    client.close();
    server.server.close();
}

async function run() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sideview-mgu-'));
    try {
        await testHandshakeFramingAndKeepalive(tmpDir);
        await testRejectsReadyWithoutXReady(tmpDir);
        await testReconnectResendsAllState(tmpDir);
    } finally {
        fs.readdirSync(tmpDir).forEach(function (name) {
            try { fs.unlinkSync(path.join(tmpDir, name)); } catch (err) { /* ignore */ }
        });
        try { fs.rmdirSync(tmpDir); } catch (err) { /* ignore */ }
    }
}

module.exports = { run };
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test`
Expected: FAIL，`Cannot find module '../bridge/mgu-client'`。

- [ ] **Step 3: 实现 mgu-render 最小客户端**

`bridge/mgu-client.js`：

```javascript
'use strict';
var net = require('net');
var EventEmitter = require('events').EventEmitter;

var TYPES = {
    HELLO: 1,
    PLACE: 2,
    SHOW: 3,
    FRAME: 7,
    VIDEO: 13,
    DROP_VIDEO: 14,
    X_MODE: 0x4d520001,
    X_GRAB: 0x4d520002,
    X_READY: 0x4d520101,
    X_STATE: 0x4d520102,
    READY: 101
};
var OP_VIDEO = 19;
var MODES = { layer: 1, embed: 2 };
var MODE_NAMES = [null, 'layer', 'embed'];
var CAP_VIDEO = 16;
var CAP_VIDEO_NV12 = 256;
var DEFAULT_VIDEO_PATH = '/dev/shm/mgu-video-sideview-dual';
var DEFAULT_RETRY_MS = 3000;
var DEFAULT_GRAB_INTERVAL_MS = 500;
var MAX_MESSAGE_BYTES = 1 << 20;

function defaultSocketPaths() {
    if (process.env.MGU_RENDER_SOCKET) return [process.env.MGU_RENDER_SOCKET];
    return ['/run/mgu-render/render.sock', '/run/mgu-renderd/renderd.sock'];
}

function buildMessage(type, payload) {
    var len = payload ? payload.length : 0;
    var pad = (4 - (len & 3)) & 3;
    var out = Buffer.alloc(8 + len + pad);
    out.writeUInt32LE(type >>> 0, 0);
    out.writeUInt32LE((len + pad) >>> 0, 4);
    if (len) payload.copy(out, 8);
    return out;
}

function u32Buffer(values) {
    var out = Buffer.alloc(values.length * 4);
    for (var i = 0; i < values.length; i += 1) out.writeUInt32LE(values[i] >>> 0, i * 4);
    return out;
}

function helloPayload(appId) {
    return Buffer.concat([
        Buffer.from(appId, 'utf8'),
        Buffer.from([0]),
        Buffer.from('proto=mgu-render/1', 'utf8')
    ]);
}

function placePayload(geometry) {
    var out = Buffer.alloc(28);
    out.writeInt32LE(geometry.x | 0, 0);
    out.writeInt32LE(geometry.y | 0, 4);
    out.writeInt32LE(geometry.w | 0, 8);
    out.writeInt32LE(geometry.h | 0, 12);
    out.writeFloatLE(1, 16);
    out.writeFloatLE(0, 20);
    out.writeFloatLE(0, 24);
    return out;
}

function videoPayload(id, videoPath) {
    var idBuf = Buffer.alloc(4);
    idBuf.writeUInt32LE(id >>> 0, 0);
    return Buffer.concat([idBuf, Buffer.from(videoPath, 'utf8')]);
}

function videoOpWords(id, geometry) {
    var out = Buffer.alloc(28);
    out.writeUInt32LE(OP_VIDEO, 0);
    out.writeFloatLE(geometry.x, 4);
    out.writeFloatLE(geometry.y, 8);
    out.writeFloatLE(geometry.w, 12);
    out.writeFloatLE(geometry.h, 16);
    out.writeFloatLE(geometry.radius || 0, 20);
    out.writeUInt32LE(id >>> 0, 24);
    return out;
}

function normalizeGeometry(geometry) {
    return {
        x: Number(geometry.x) || 0,
        y: Number(geometry.y) || 0,
        w: Number(geometry.w) || 0,
        h: Number(geometry.h) || 0,
        radius: Number(geometry.radius) || 0
    };
}

function createMguClient(options) {
    options = options || {};
    var client = new EventEmitter();
    var appId = options.appId || 'sideview_dual';
    var videoId = options.videoId === undefined ? 1 : options.videoId;
    var videoPath = options.videoPath || DEFAULT_VIDEO_PATH;
    var socketPaths = options.socketPaths || defaultSocketPaths();
    var retryMs = options.retryMs === undefined ? DEFAULT_RETRY_MS : options.retryMs;
    var grabIntervalMs = options.grabIntervalMs === undefined ? DEFAULT_GRAB_INTERVAL_MS : options.grabIntervalMs;
    var mode = options.mode || 'layer';
    var createConnection = options.createConnection || net.createConnection;
    var setIntervalFn = options.setInterval || setInterval;
    var clearIntervalFn = options.clearInterval || clearInterval;
    var setTimeoutFn = options.setTimeout || setTimeout;
    var clearTimeoutFn = options.clearTimeout || clearTimeout;

    var socket = null;
    var connected = false;
    var native = false;
    var ready = false;
    var visible = false;
    var videoSent = false;
    var geometry = null;
    var screen = { w: 1920, h: 720 };
    var info = null;
    var inbuf = Buffer.alloc(0);
    var grabTimer = null;
    var retryTimer = null;
    var closed = false;
    var lastError = null;

    function stopGrabTimer() {
        if (grabTimer !== null) {
            clearIntervalFn(grabTimer);
            grabTimer = null;
        }
    }

    function startGrabTimer() {
        stopGrabTimer();
        grabTimer = setIntervalFn(function () {
            if (ready && native) write(buildMessage(TYPES.X_GRAB, u32Buffer([0])));
        }, grabIntervalMs);
    }

    function write(buffer) {
        if (!socket || !connected) return false;
        socket.write(buffer);
        return true;
    }

    function sendMode() {
        var value = MODES[mode];
        if (value) write(buildMessage(TYPES.X_MODE, u32Buffer([value])));
    }

    function sendVideo() {
        write(buildMessage(TYPES.VIDEO, videoPayload(videoId, videoPath)));
        videoSent = true;
    }

    function sendGeometry() {
        if (!geometry) return;
        write(buildMessage(TYPES.PLACE, placePayload(geometry)));
        if (!videoSent) sendVideo();
        write(buildMessage(TYPES.FRAME, videoOpWords(videoId, geometry)));
    }

    function sendVisible() {
        write(buildMessage(TYPES.SHOW, u32Buffer([visible ? 1 : 0])));
    }

    function scheduleReconnect() {
        if (closed || retryTimer !== null) return;
        retryTimer = setTimeoutFn(function () {
            retryTimer = null;
            if (!closed) openPath(0);
        }, retryMs);
    }

    function failConnection(reason) {
        lastError = reason;
        client.emit('unavailable', { code: 'mgu_unavailable', reason: reason });
    }

    function onMessage(type, payload) {
        if (type === TYPES.X_READY) {
            if (payload.length < 52) return;
            native = true;
            var modesBits = payload.readUInt32LE(4);
            var caps = payload.readUInt32LE(8);
            info = {
                version: payload.readUInt32LE(0),
                modes: modesBits,
                appArea: {
                    x: payload.readInt32LE(28), y: payload.readInt32LE(32),
                    w: payload.readInt32LE(36), h: payload.readInt32LE(40)
                },
                embedBox: {
                    x: payload.readInt32LE(12), y: payload.readInt32LE(16),
                    w: payload.readInt32LE(20), h: payload.readInt32LE(24)
                },
                video: !!(caps & CAP_VIDEO),
                videoNv12: !!(caps & CAP_VIDEO_NV12)
            };
            write(buildMessage(TYPES.X_GRAB, u32Buffer([0])));
            startGrabTimer();
        } else if (type === TYPES.READY) {
            if (!native) {
                failConnection('missing_x_ready');
                if (socket) socket.destroy();
                return;
            }
            ready = true;
            lastError = null;
            if (payload.length >= 12) {
                screen = { w: payload.readUInt32LE(4), h: payload.readUInt32LE(8) };
            }
            sendMode();
            if (geometry) {
                write(buildMessage(TYPES.PLACE, placePayload(geometry)));
                sendVideo();
                write(buildMessage(TYPES.FRAME, videoOpWords(videoId, geometry)));
            }
            if (visible) sendVisible();
            client.emit('ready', { screen: screen, info: info });
        } else if (type === TYPES.X_STATE) {
            if (payload.length >= 12) {
                client.emit('state', {
                    mode: MODE_NAMES[payload.readUInt32LE(0)] || null,
                    onScreen: !!payload.readUInt32LE(4),
                    front: !!payload.readUInt32LE(8)
                });
            }
        }
    }

    function onData(chunk) {
        inbuf = inbuf.length ? Buffer.concat([inbuf, chunk]) : chunk;
        while (inbuf.length >= 8) {
            var type = inbuf.readUInt32LE(0);
            var len = inbuf.readUInt32LE(4);
            if (len > MAX_MESSAGE_BYTES || (len & 3) !== 0) {
                failConnection('bad_framing');
                if (socket) socket.destroy();
                return;
            }
            if (inbuf.length < 8 + len) break;
            var payload = inbuf.slice(8, 8 + len);
            inbuf = inbuf.slice(8 + len);
            onMessage(type, payload);
        }
    }

    function openPath(index) {
        if (closed) return;
        if (!socketPaths.length) {
            scheduleReconnect();
            return;
        }
        var s = createConnection(socketPaths[index]);
        var switched = false;
        socket = s;
        connected = false;
        native = false;
        ready = false;
        videoSent = false;
        inbuf = Buffer.alloc(0);

        s.on('connect', function () {
            connected = true;
            lastError = null;
            if (typeof s.setNoDelay === 'function') s.setNoDelay(true);
            write(buildMessage(TYPES.HELLO, helloPayload(appId)));
        });
        s.on('data', onData);
        s.on('error', function (err) {
            lastError = (err && err.code) ? err.code : 'socket_error';
            if (!connected && index + 1 < socketPaths.length) {
                switched = true;
                return;
            }
            failConnection(lastError);
        });
        s.on('close', function () {
            var wasReady = ready;
            stopGrabTimer();
            if (socket === s) socket = null;
            connected = false;
            native = false;
            ready = false;
            videoSent = false;
            inbuf = Buffer.alloc(0);
            if (wasReady) client.emit('closed');
            if (closed) return;
            if (switched) {
                openPath(index + 1);
                return;
            }
            if (wasReady) failConnection('disconnected');
            scheduleReconnect();
        });
    }

    client.connect = function () {
        if (closed || socket) return client;
        openPath(0);
        return client;
    };

    client.configure = function (nextGeometry) {
        geometry = normalizeGeometry(nextGeometry);
        if (ready && native) sendGeometry();
        return client;
    };

    client.show = function (nextGeometry) {
        if (nextGeometry) geometry = normalizeGeometry(nextGeometry);
        visible = true;
        if (ready && native) {
            sendGeometry();
            sendVisible();
        }
        return client;
    };

    client.hide = function () {
        visible = false;
        if (ready && native) sendVisible();
        return client;
    };

    client.close = function () {
        if (closed) return;
        closed = true;
        stopGrabTimer();
        if (retryTimer !== null) {
            clearTimeoutFn(retryTimer);
            retryTimer = null;
        }
        if (socket) {
            if (ready && native && connected) {
                write(buildMessage(TYPES.SHOW, u32Buffer([0])));
                write(buildMessage(TYPES.DROP_VIDEO, u32Buffer([videoId])));
                socket.end();
            } else {
                socket.destroy();
            }
        }
    };

    client.snapshot = function () {
        return {
            connected: connected,
            ready: ready,
            native: native,
            visible: visible,
            videoSent: videoSent,
            geometry: geometry ? Object.assign({}, geometry) : null,
            screen: { w: screen.w, h: screen.h },
            info: info,
            error: lastError
        };
    };

    return client;
}

module.exports = {
    TYPES: TYPES,
    OP_VIDEO: OP_VIDEO,
    MODES: MODES,
    buildMessage: buildMessage,
    videoOpWords: videoOpWords,
    createMguClient: createMguClient
};
```

- [ ] **Step 4: 运行测试确认通过**

Run: `npm test`
Expected: PASS，包含 `mgu-client` 测试。

- [ ] **Step 5: 提交**

```bash
git add bridge/mgu-client.js tests/mgu-client.test.js
git commit -m "feat: add minimal mgu-render/1 client with native handshake and reconnect"
```

---
### Task 11: `cluster-render` Node 8 客户端

**Files:**
- Create: `bridge/cluster-client.js`
- Create: `tests/cluster-client.test.js`

**Interfaces:**
- Consumes: `cluster-render` Unix socket `/dev/shm/cluster-render/render.sock`，协议 framing 为 `u32 length LE`（包含 type 字节）+ `u8 type` + body；type 为 `J=0x4a`、`F=0x46`、`M=0x4d`。
- Produces:
  - `bridge/cluster-client.js` 导出 `TYPES`、`DEFAULT_SOCKET`、`MAX_MESSAGE_BYTES`、`FRAME_BYTES`、`buildMessage(type, body)`、`buildFrameMessage(ref, frameId, atlas)`、`createClusterClient(options) -> EventEmitter client`。
  - `options`：`{ app='sideview-dual', proto=1, socketPath=DEFAULT_SOCKET, geometry={x:544,y:36,w:544,h:204}, frameWidth=1088, frameHeight=408, fps=8, stallMs=500, backoffMs=[250,500,1000,2000], createConnection, setTimeout, clearTimeout }`。
  - 方法：
    - `connect()`：开始连接；失败后按 `backoffMs` 退避重连。
    - `configure(geometry)`：保存 `{ x, y, w, h }`；已 ready 时重建 layer 并先隐藏，等待新帧。
    - `show(geometry?)`：置 `visible=true`；已 ready 时发送 layer 和 `visible:0`，必须收到新的 `sendFrame` 后才显示，禁止显示旧帧。
    - `hide()`：置 `visible=false` 并发送 `{"op":"set","ref":1,"visible":0}`。
    - `sendFrame(atlas, frameId?)`：仅在 ready 且 `visible=true` 时发送整帧 `F`，随后在首次显示时发送 `{"op":"set","ref":1,"visible":1}`；返回布尔值。
    - `close()`：发送 `visible:0`、`{"op":"drop","ref":1}`，关闭 socket，停止重连。
    - `snapshot()`：`{ connected, ready, visible, layerVisible, waitingFreshFrame, geometry, backend, targets, reconnects, error }`。
  - 事件：`ready({ backend, targets, proto })`、`unavailable({ code, reason, op?, ref?, line? })`、`refused({ op, ref, reason, line })`、`frame_sent({ frameId })`、`closed()`、`layer({ ref, state, reason })`。
  - Hello JSON 固定为 `{"op":"hello","app":"sideview-dual","proto":1}`。
  - Layer JSON 固定字段：
    ```json
    {"op":"layer","ref":1,"target":"map","kind":"video","class":"overlay","z":0,"x":544,"y":36,"w":544,"h":204,"vw":1088,"vh":408,"fps":8,"stall_ms":500,"exclusive":0,"contend":0,"guide_hold":0}
    ```
    必须使用字段名 `class`（不是 `klass`），必须显式发送 `guide_hold:0`，不得抢占或驱逐其他 video buffer。
  - `F` 帧 body：`u32 ref` + `u32 frameId 低 32 位` + `u32 frameId 高 32 位` + `u16 rect count=0` + `665856` 字节 atlas；空 rect 时 body 为 `665870` 字节，`length` 字段为 `665871`（包含 1 字节 type），外层消息总长为 `665875` 字节。
  - `ev:'error'` 中 `reason` 包含 `too many video buffers on the display` 时映射为 `unavailable.code === 'cluster_no_slot'`，否则为 `cluster_unavailable`；`refused` 事件保留 `op`、`ref`、`reason`、`line`。
  - 断线时清空待发送帧与输入缓存；重连后重建 layer 并先隐藏，等待调用方送入新帧；不得重发断线前的旧帧。
  - 不复制 TCsF 的 `cluster_render_client.js`；本客户端仅实现 Side View Dual 所需的固定 `map` video 层最小子集。

- [ ] **Step 1: 写失败的 cluster-render 协议模拟测试**

`tests/cluster-client.test.js`：

```javascript
'use strict';
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const clusterClient = require('../bridge/cluster-client');

function waitFor(predicate, timeoutMs) {
    const started = Date.now();
    return new Promise(function (resolve, reject) {
        (function check() {
            let ok = false;
            try { ok = predicate(); } catch (err) { reject(err); return; }
            if (ok) { resolve(); return; }
            if (Date.now() - started > timeoutMs) { reject(new Error('waitFor timeout')); return; }
            setTimeout(check, 5);
        })();
    });
}

function encodeJson(obj) {
    return clusterClient.buildMessage(
        clusterClient.TYPES.JSON,
        Buffer.from(JSON.stringify(obj), 'utf8')
    );
}

function startServer(socketPath) {
    const state = { sockets: [], messages: [], closed: [] };
    const server = net.createServer(function (socket) {
        const index = state.sockets.length;
        state.sockets.push(socket);
        state.closed.push(false);
        let buf = Buffer.alloc(0);
        socket.on('data', function (chunk) {
            buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
            while (buf.length >= 5) {
                const len = buf.readUInt32LE(0);
                if (len < 1) break;
                if (buf.length < 4 + len) break;
                const type = buf[4];
                const body = buf.slice(5, 4 + len);
                let json = null;
                if (type === clusterClient.TYPES.JSON) {
                    json = JSON.parse(body.toString('utf8'));
                }
                state.messages.push({
                    socket: index,
                    type: type,
                    len: len,
                    body: body,
                    json: json
                });
                buf = buf.slice(4 + len);
            }
        });
        socket.on('close', function () { state.closed[index] = true; });
        socket.on('error', function () {});
    });
    return new Promise(function (resolve) {
        server.listen(socketPath, function () { resolve({ server: server, state: state }); });
    });
}

function messagesOf(state, socketIndex, predicate) {
    return state.messages.filter(function (message) {
        return message.socket === socketIndex && predicate(message);
    });
}

function jsonOf(state, socketIndex, op) {
    return messagesOf(state, socketIndex, function (message) {
        return message.type === clusterClient.TYPES.JSON && message.json && message.json.op === op;
    }).map(function (message) { return message.json; });
}

function removeDir(dir) {
    fs.readdirSync(dir).forEach(function (name) {
        const full = path.join(dir, name);
        const stat = fs.lstatSync(full);
        if (stat.isDirectory()) removeDir(full);
        else fs.unlinkSync(full);
    });
    fs.rmdirSync(dir);
}

function createClient(socketPath, extra) {
    return clusterClient.createClusterClient(Object.assign({
        app: 'sideview-dual',
        socketPath: socketPath,
        backoffMs: [20],
        geometry: { x: 544, y: 36, w: 544, h: 204 }
    }, extra || {}));
}

async function testHandshakeLayerAndFrame(tmpDir) {
    const sock = path.join(tmpDir, 'cluster.sock');
    const server = await startServer(sock);
    const client = createClient(sock, { backoffMs: [100000] });
    const unavailable = [];
    const sent = [];
    client.on('unavailable', function (event) { unavailable.push(event); });
    client.on('frame_sent', function (event) { sent.push(event); });

    client.configure({ x: 544, y: 36, w: 544, h: 204 });
    client.show();
    client.connect();

    await waitFor(function () { return server.state.sockets.length === 1; }, 1000);
    const s = server.state.sockets[0];
    await waitFor(function () { return server.state.messages.length >= 1; }, 1000);

    const helloMessage = server.state.messages[0];
    assert.strictEqual(helloMessage.type, clusterClient.TYPES.JSON);
    assert.strictEqual(helloMessage.len, helloMessage.body.length + 1);
    assert.strictEqual(
        helloMessage.body.toString('utf8'),
        '{"op":"hello","app":"sideview-dual","proto":1}'
    );

    s.write(encodeJson({
        ev: 'hello',
        proto: 1,
        backend: 'id7',
        targets: 'map:1088x480,panel:1920x720,hud:800x480',
        repeat: 0
    }));
    await waitFor(function () { return client.snapshot().ready === true; }, 1000);

    await waitFor(function () { return jsonOf(server.state, 0, 'layer').length === 1; }, 1000);
    const layer = jsonOf(server.state, 0, 'layer')[0];
    assert.deepStrictEqual(layer, {
        op: 'layer',
        ref: 1,
        target: 'map',
        kind: 'video',
        'class': 'overlay',
        z: 0,
        x: 544,
        y: 36,
        w: 544,
        h: 204,
        vw: 1088,
        vh: 408,
        fps: 8,
        stall_ms: 500,
        exclusive: 0,
        contend: 0,
        guide_hold: 0
    });
    assert.strictEqual(Object.prototype.hasOwnProperty.call(layer, 'klass'), false);
    assert.deepStrictEqual(jsonOf(server.state, 0, 'set'), [
        { op: 'set', ref: 1, visible: 0 }
    ]);
    assert.strictEqual(client.snapshot().waitingFreshFrame, true);
    assert.strictEqual(messagesOf(server.state, 0, function (m) {
        return m.type === clusterClient.TYPES.FRAME;
    }).length, 0);

    const atlas = Buffer.alloc(clusterClient.FRAME_BYTES);
    for (let i = 0; i < atlas.length; i += 1) atlas[i] = i & 0xff;
    assert.strictEqual(client.sendFrame(atlas, 0x100000005), true);

    await waitFor(function () {
        return messagesOf(server.state, 0, function (m) {
            return m.type === clusterClient.TYPES.FRAME;
        }).length === 1;
    }, 1000);

    const frameMessage = messagesOf(server.state, 0, function (m) {
        return m.type === clusterClient.TYPES.FRAME;
    })[0];
    assert.strictEqual(frameMessage.len, 665871);
    assert.strictEqual(4 + frameMessage.len, 665875);
    assert.strictEqual(frameMessage.body.readUInt32LE(0), 1);
    assert.strictEqual(frameMessage.body.readUInt32LE(4), 5);
    assert.strictEqual(frameMessage.body.readUInt32LE(8), 1);
    assert.strictEqual(frameMessage.body.readUInt16LE(12), 0);
    assert(frameMessage.body.slice(14).equals(atlas));
    assert.strictEqual(sent.length, 1);
    assert.deepStrictEqual(sent[0], { frameId: 0x100000005 });

    await waitFor(function () { return jsonOf(server.state, 0, 'set').length === 2; }, 1000);
    assert.deepStrictEqual(jsonOf(server.state, 0, 'set')[1], {
        op: 'set',
        ref: 1,
        visible: 1
    });
    assert.strictEqual(client.snapshot().layerVisible, true);
    assert.strictEqual(client.snapshot().waitingFreshFrame, false);
    assert.strictEqual(unavailable.length, 0);

    client.hide();
    await waitFor(function () { return jsonOf(server.state, 0, 'set').length === 3; }, 1000);
    assert.deepStrictEqual(jsonOf(server.state, 0, 'set')[2], {
        op: 'set',
        ref: 1,
        visible: 0
    });
    assert.strictEqual(client.snapshot().visible, false);
    assert.strictEqual(client.snapshot().layerVisible, false);

    client.close();
    server.server.close();
}

async function testReconnectWaitsForFreshFrame(tmpDir) {
    const sock = path.join(tmpDir, 'reconnect.sock');
    const server = await startServer(sock);
    const client = createClient(sock, { backoffMs: [20] });
    client.configure({ x: 544, y: 36, w: 544, h: 204 });
    client.show();
    client.connect();

    await waitFor(function () { return server.state.sockets.length === 1; }, 1000);
    server.state.sockets[0].write(encodeJson({
        ev: 'hello', proto: 1, backend: 'id7', targets: 'map:1088x480', repeat: 0
    }));
    await waitFor(function () { return client.snapshot().ready === true; }, 1000);

    const firstAtlas = Buffer.alloc(clusterClient.FRAME_BYTES, 0x11);
    assert.strictEqual(client.sendFrame(firstAtlas, 1), true);
    await waitFor(function () {
        return messagesOf(server.state, 0, function (m) {
            return m.type === clusterClient.TYPES.FRAME;
        }).length === 1;
    }, 1000);

    server.state.sockets[0].destroy();
    await waitFor(function () { return server.state.sockets.length === 2; }, 1500);
    await waitFor(function () { return client.snapshot().ready === false; }, 1000);

    server.state.sockets[1].write(encodeJson({
        ev: 'hello', proto: 1, backend: 'id7', targets: 'map:1088x480', repeat: 0
    }));
    await waitFor(function () { return client.snapshot().ready === true; }, 1000);

    assert.strictEqual(messagesOf(server.state, 1, function (m) {
        return m.type === clusterClient.TYPES.FRAME;
    }).length, 0);
    assert.strictEqual(client.snapshot().waitingFreshFrame, true);
    assert.strictEqual(client.snapshot().layerVisible, false);

    client.show({ x: 560, y: 40, w: 520, h: 195 });
    await waitFor(function () { return jsonOf(server.state, 1, 'layer').length === 2; }, 1000);
    const latestLayer = jsonOf(server.state, 1, 'layer')[1];
    assert.strictEqual(latestLayer.x, 560);
    assert.strictEqual(latestLayer.y, 40);
    assert.strictEqual(latestLayer.w, 520);
    assert.strictEqual(latestLayer.h, 195);
    assert.deepStrictEqual(jsonOf(server.state, 1, 'set'), [
        { op: 'set', ref: 1, visible: 0 },
        { op: 'set', ref: 1, visible: 0 }
    ]);
    assert.strictEqual(messagesOf(server.state, 1, function (m) {
        return m.type === clusterClient.TYPES.FRAME;
    }).length, 0);

    const secondAtlas = Buffer.alloc(clusterClient.FRAME_BYTES, 0x22);
    assert.strictEqual(client.sendFrame(secondAtlas, 2), true);
    await waitFor(function () {
        return messagesOf(server.state, 1, function (m) {
            return m.type === clusterClient.TYPES.FRAME;
        }).length === 1;
    }, 1000);
    const frame = messagesOf(server.state, 1, function (m) {
        return m.type === clusterClient.TYPES.FRAME;
    })[0];
    assert(frame.body.slice(14).equals(secondAtlas));
    assert.deepStrictEqual(jsonOf(server.state, 1, 'set')[2], {
        op: 'set', ref: 1, visible: 1
    });

    client.close();
    server.server.close();
}

async function testErrorMappingAndCleanup(tmpDir) {
    const sock = path.join(tmpDir, 'error.sock');
    const server = await startServer(sock);
    const client = createClient(sock, { backoffMs: [100000] });
    const unavailable = [];
    const refused = [];
    client.on('unavailable', function (event) { unavailable.push(event); });
    client.on('refused', function (event) { refused.push(event); });
    client.show();
    client.connect();

    await waitFor(function () { return server.state.sockets.length === 1; }, 1000);
    server.state.sockets[0].write(encodeJson({
        ev: 'hello', proto: 1, backend: 'id7', targets: 'map:1088x480', repeat: 0
    }));
    await waitFor(function () { return client.snapshot().ready === true; }, 1000);

    server.state.sockets[0].write(encodeJson({
        ev: 'error',
        op: 'layer',
        ref: 1,
        reason: 'too many video buffers on the display',
        line: 7
    }));
    await waitFor(function () { return unavailable.length === 1; }, 1000);
    assert.deepStrictEqual(unavailable[0], {
        code: 'cluster_no_slot',
        op: 'layer',
        ref: 1,
        reason: 'too many video buffers on the display',
        line: 7
    });
    assert.deepStrictEqual(refused[0], {
        op: 'layer',
        ref: 1,
        reason: 'too many video buffers on the display',
        line: 7
    });
    assert.strictEqual(client.snapshot().ready, true);

    assert.throws(function () {
        client.sendFrame(Buffer.alloc(10), 3);
    }, /invalid atlas buffer size/);

    client.close();
    await waitFor(function () { return server.state.closed[0] === true; }, 1000);
    server.server.close();
}

async function run() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sideview-cluster-'));
    try {
        await testHandshakeLayerAndFrame(tmpDir);
        await testReconnectWaitsForFreshFrame(tmpDir);
        await testErrorMappingAndCleanup(tmpDir);
        assert.strictEqual(clusterClient.MAX_MESSAGE_BYTES, 5529664);
        assert.strictEqual(clusterClient.FRAME_BYTES, 665856);
        assert.throws(function () {
            clusterClient.buildMessage(clusterClient.TYPES.JSON, Buffer.alloc(clusterClient.MAX_MESSAGE_BYTES));
        }, /message too large/);
    } finally {
        removeDir(tmpDir);
    }
}

module.exports = { run };
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test`
Expected: FAIL，提示 `Cannot find module '../bridge/cluster-client'`。

- [ ] **Step 3: 写最小 cluster-render 客户端**

`bridge/cluster-client.js`：

```javascript
'use strict';
const net = require('net');
const EventEmitter = require('events').EventEmitter;

const TYPES = {
    JSON: 0x4a,
    FRAME: 0x46,
    MESH: 0x4d
};

const DEFAULT_SOCKET = '/dev/shm/cluster-render/render.sock';
const MAX_MESSAGE_BYTES = 5529664;
const FRAME_BYTES = 665856;
const FRAME_WIDTH = 1088;
const FRAME_HEIGHT = 408;
const DEFAULT_BACKOFF_MS = [250, 500, 1000, 2000];

function buildMessage(type, body) {
    const payload = body || Buffer.alloc(0);
    const length = payload.length + 1;
    if (type !== TYPES.JSON && type !== TYPES.FRAME && type !== TYPES.MESH) {
        throw new RangeError('invalid message type');
    }
    if (length > MAX_MESSAGE_BYTES) {
        throw new RangeError('message too large');
    }
    const out = Buffer.alloc(4 + length);
    out.writeUInt32LE(length, 0);
    out[4] = type;
    payload.copy(out, 5);
    return out;
}

function buildFrameMessage(ref, frameId, atlas) {
    if (!Buffer.isBuffer(atlas) || atlas.length !== FRAME_BYTES) {
        throw new RangeError('invalid atlas buffer size');
    }
    if (typeof frameId !== 'number' || !isFinite(frameId) || frameId < 0) {
        throw new RangeError('invalid frame id');
    }
    const body = Buffer.alloc(14 + atlas.length);
    body.writeUInt32LE(ref >>> 0, 0);
    body.writeUInt32LE(frameId % 0x100000000, 4);
    body.writeUInt32LE(Math.floor(frameId / 0x100000000) >>> 0, 8);
    body.writeUInt16LE(0, 12);
    atlas.copy(body, 14);
    return buildMessage(TYPES.FRAME, body);
}

function normalizeGeometry(geometry) {
    const g = geometry || {};
    return {
        x: Number(g.x) || 0,
        y: Number(g.y) || 0,
        w: Number(g.w) || 0,
        h: Number(g.h) || 0
    };
}

function layerMessage(geometry, frameWidth, frameHeight, fps, stallMs) {
    return {
        op: 'layer',
        ref: 1,
        target: 'map',
        kind: 'video',
        'class': 'overlay',
        z: 0,
        x: geometry.x,
        y: geometry.y,
        w: geometry.w,
        h: geometry.h,
        vw: frameWidth,
        vh: frameHeight,
        fps: fps,
        stall_ms: stallMs,
        exclusive: 0,
        contend: 0,
        guide_hold: 0
    };
}

function setMessage(visible) {
    return { op: 'set', ref: 1, visible: visible ? 1 : 0 };
}

function dropMessage() {
    return { op: 'drop', ref: 1 };
}

function createClusterClient(options) {
    options = options || {};
    const client = new EventEmitter();
    const app = options.app || 'sideview-dual';
    const proto = options.proto === undefined ? 1 : options.proto;
    const socketPath = options.socketPath || DEFAULT_SOCKET;
    const frameWidth = options.frameWidth || FRAME_WIDTH;
    const frameHeight = options.frameHeight || FRAME_HEIGHT;
    const fps = options.fps === undefined ? 8 : options.fps;
    const stallMs = options.stallMs === undefined ? 500 : options.stallMs;
    const backoffMs = Array.isArray(options.backoffMs) ?
        options.backoffMs.slice() : DEFAULT_BACKOFF_MS.slice();
    const createConnection = options.createConnection || function (path) {
        return net.createConnection(path);
    };
    const setTimeoutFn = options.setTimeout || setTimeout;
    const clearTimeoutFn = options.clearTimeout || clearTimeout;

    let geometry = normalizeGeometry(options.geometry || { x: 544, y: 36, w: 544, h: 204 });
    let socket = null;
    let connected = false;
    let ready = false;
    let visible = false;
    let layerVisible = false;
    let waitingFreshFrame = true;
    let backend = '';
    let targets = '';
    let reconnects = 0;
    let backoffIndex = 0;
    let inbuf = Buffer.alloc(0);
    let retryTimer = null;
    let pendingFrame = null;
    let lastError = null;
    let closed = false;
    let nextFrameId = 0;

    function writeBuffer(buffer) {
        if (!socket || !connected) return false;
        socket.write(buffer);
        return true;
    }

    function sendJson(object) {
        if (!socket || !connected) return false;
        return writeBuffer(buildMessage(
            TYPES.JSON,
            Buffer.from(JSON.stringify(object), 'utf8')
        ));
    }

    function sendLayer() {
        if (!ready) return false;
        pendingFrame = null;
        layerVisible = false;
        waitingFreshFrame = true;
        const sentLayer = sendJson(layerMessage(
            geometry, frameWidth, frameHeight, fps, stallMs
        ));
        const sentHidden = sendJson(setMessage(false));
        return sentLayer && sentHidden;
    }

    function normalizeFrameId(value) {
        if (typeof value === 'number' && isFinite(value) && value >= 0) {
            return Math.floor(value);
        }
        nextFrameId += 1;
        return nextFrameId;
    }

    function reportUnavailable(code, reason, extra) {
        lastError = reason;
        client.emit('unavailable', Object.assign({
            code: code,
            reason: reason
        }, extra || {}));
    }

    function handleEvent(event) {
        if (!event || typeof event !== 'object') return;
        if (event.ev === 'hello') {
            ready = true;
            backoffIndex = 0;
            backend = typeof event.backend === 'string' ? event.backend : '';
            targets = typeof event.targets === 'string' ? event.targets : '';
            pendingFrame = null;
            layerVisible = false;
            waitingFreshFrame = true;
            sendLayer();
            client.emit('ready', {
                backend: backend,
                targets: targets,
                proto: event.proto === undefined ? proto : event.proto
            });
            return;
        }
        if (event.ev === 'layer') {
            client.emit('layer', {
                ref: event.ref,
                state: event.state,
                reason: event.reason || null
            });
            return;
        }
        if (event.ev === 'status') {
            client.emit('status', event.text || '');
            return;
        }
        if (event.ev === 'error') {
            const refused = {
                op: event.op === undefined ? null : event.op,
                ref: event.ref === undefined ? null : event.ref,
                reason: event.reason || 'cluster_error',
                line: event.line === undefined ? null : event.line
            };
            lastError = refused.reason;
            client.emit('refused', refused);
            const code = refused.reason.indexOf('too many video buffers on the display') >= 0 ?
                'cluster_no_slot' : 'cluster_unavailable';
            client.emit('unavailable', Object.assign({ code: code }, refused));
        }
    }

    function onData(chunk) {
        inbuf = inbuf.length ? Buffer.concat([inbuf, chunk]) : chunk;
        while (inbuf.length >= 5) {
            const length = inbuf.readUInt32LE(0);
            if (length < 1 || length > MAX_MESSAGE_BYTES) {
                reportUnavailable('cluster_unavailable', 'bad_framing');
                if (socket) socket.destroy();
                return;
            }
            if (inbuf.length < 4 + length) break;
            const type = inbuf[4];
            const body = inbuf.slice(5, 4 + length);
            inbuf = inbuf.slice(4 + length);
            if (type !== TYPES.JSON) continue;
            let event;
            try {
                event = JSON.parse(body.toString('utf8'));
            } catch (err) {
                reportUnavailable('cluster_unavailable', 'bad_json');
                if (socket) socket.destroy();
                return;
            }
            handleEvent(event);
        }
    }

    function scheduleReconnect() {
        if (closed || retryTimer !== null) return;
        const index = Math.min(backoffIndex, backoffMs.length - 1);
        const delay = backoffMs[index];
        backoffIndex += 1;
        retryTimer = setTimeoutFn(function () {
            retryTimer = null;
            if (closed) return;
            reconnects += 1;
            openSocket();
        }, delay);
    }

    function openSocket() {
        if (closed || socket) return;
        let s;
        try {
            s = createConnection(socketPath);
        } catch (err) {
            reportUnavailable('cluster_unavailable',
                (err && err.code) ? err.code : 'connect_failed');
            scheduleReconnect();
            return;
        }
        let reported = false;
        socket = s;
        connected = false;
        ready = false;
        layerVisible = false;
        waitingFreshFrame = true;
        pendingFrame = null;
        inbuf = Buffer.alloc(0);

        s.on('connect', function () {
            if (socket !== s) return;
            connected = true;
            lastError = null;
            if (typeof s.setNoDelay === 'function') s.setNoDelay(true);
            sendJson({ op: 'hello', app: app, proto: proto });
        });
        s.on('data', function (chunk) {
            if (socket === s) onData(chunk);
        });
        s.on('error', function (err) {
            if (socket !== s) return;
            const reason = (err && err.code) ? err.code : 'socket_error';
            lastError = reason;
            if (!reported && !closed) {
                reported = true;
                client.emit('unavailable', {
                    code: 'cluster_unavailable',
                    reason: reason
                });
            }
        });
        s.on('close', function () {
            if (socket !== s) return;
            const wasReady = ready;
            socket = null;
            connected = false;
            ready = false;
            layerVisible = false;
            waitingFreshFrame = true;
            pendingFrame = null;
            inbuf = Buffer.alloc(0);
            if (wasReady) {
                client.emit('closed');
                if (!closed && !reported) {
                    reported = true;
                    client.emit('unavailable', {
                        code: 'cluster_unavailable',
                        reason: 'disconnected'
                    });
                }
            }
            if (!closed) scheduleReconnect();
        });
    }

    client.connect = function () {
        if (closed || socket) return client;
        openSocket();
        return client;
    };

    client.configure = function (nextGeometry) {
        geometry = normalizeGeometry(nextGeometry);
        if (ready) sendLayer();
        return client;
    };

    client.show = function (nextGeometry) {
        if (nextGeometry) geometry = normalizeGeometry(nextGeometry);
        visible = true;
        pendingFrame = null;
        waitingFreshFrame = true;
        if (ready) sendLayer();
        return client;
    };

    client.hide = function () {
        visible = false;
        pendingFrame = null;
        waitingFreshFrame = true;
        layerVisible = false;
        if (ready) sendJson(setMessage(false));
        return client;
    };

    client.sendFrame = function (atlas, frameId) {
        if (!Buffer.isBuffer(atlas) || atlas.length !== FRAME_BYTES) {
            throw new RangeError('invalid atlas buffer size');
        }
        if (!ready || !visible || !socket || !connected) return false;
        const id = normalizeFrameId(frameId);
        const message = buildFrameMessage(1, id, atlas);
        pendingFrame = null;
        writeBuffer(message);
        if (!layerVisible) {
            sendJson(setMessage(true));
            layerVisible = true;
        }
        waitingFreshFrame = false;
        client.emit('frame_sent', { frameId: id });
        return true;
    };

    client.close = function () {
        if (closed) return;
        closed = true;
        if (retryTimer !== null) {
            clearTimeoutFn(retryTimer);
            retryTimer = null;
        }
        pendingFrame = null;
        if (socket) {
            if (connected && ready) {
                sendJson(setMessage(false));
                sendJson(dropMessage());
                socket.end();
            } else {
                socket.destroy();
            }
        } else {
            ready = false;
            client.emit('closed');
        }
    };

    client.snapshot = function () {
        return {
            connected: connected,
            ready: ready,
            visible: visible,
            layerVisible: layerVisible,
            waitingFreshFrame: waitingFreshFrame,
            geometry: Object.assign({}, geometry),
            backend: backend,
            targets: targets,
            reconnects: reconnects,
            error: lastError
        };
    };

    return client;
}

module.exports = {
    TYPES: TYPES,
    DEFAULT_SOCKET: DEFAULT_SOCKET,
    MAX_MESSAGE_BYTES: MAX_MESSAGE_BYTES,
    FRAME_BYTES: FRAME_BYTES,
    buildMessage: buildMessage,
    buildFrameMessage: buildFrameMessage,
    createClusterClient: createClusterClient
};
```

- [ ] **Step 4: 运行测试确认通过**

Run: `npm test`
Expected: PASS，包含 `cluster-client` 测试。

- [ ] **Step 5: 提交**

```bash
git add bridge/cluster-client.js tests/cluster-client.test.js
git commit -m "feat: add cluster-render Node 8 video client"
```

---
### Task 12: bridge 控制 socket、双屏协调器、receiver 客户端与主进程

**Files:**
- Create: `bridge/receiver-client.js`
- Create: `bridge/display-coordinator.js`
- Create: `bridge/control-server.js`
- Create: `bridge/main.js`
- Create: `tests/receiver-client.test.js`
- Create: `tests/display-coordinator.test.js`
- Create: `tests/control-server.test.js`

**Interfaces:**
- Consumes:
  - Task 4 的 `DEFAULT_CONFIG`、`validateConfig`、`updateConfig`、`ConfigError`。
  - Task 9 的 `createRingReader({ path, staleMs, now, fs })` 与 `planarToAtlas(buffer)`。
  - Task 10 的 `createMguClient(options)`；固定 `videoId=1`、`videoPath=/dev/shm/mgu-video-sideview-dual`。
  - Task 11 的 `createClusterClient(options)`。
- Produces:
  - `bridge/receiver-client.js`：
    - 常量 `DEFAULT_SOCKET='/run/sideview-dual/ctl.sock'`、`DEFAULT_HEARTBEAT_MS=500`、`DEFAULT_BACKOFF_MS=[1000,2000,4000,10000]`。
    - `createReceiverClient(options) -> EventEmitter client`，`options` 为 `{ socketPath, heartbeatMs, backoffMs, createConnection, setInterval, clearInterval, setTimeout, clearTimeout }`。
    - 方法：`start()`、`stop()`、`snapshot()`；`start()` 可重复调用且幂等，`stop()` 后可再次 `start()`。
    - 连接后立即发送 `H\n`，随后每 `heartbeatMs` 发送一次 `H\n`；收到 `R\n` 后 `snapshot().ready=true` 并触发 `ready({ receiver: snapshot() })`；断线后按 `1s, 2s, 4s, 10s` 封顶退避重连并触发 `unavailable({ code: 'receiver_unavailable', reason })`；`stop()` 发送 `S\n`、停止心跳和重连。
  - `bridge/display-coordinator.js`：
    - `createDisplayCoordinator(options) -> EventEmitter coordinator`，`options` 为 `{ config, mgu, cluster, receiver, ringReader, i420, now, pollMs? }`；缺省时使用真实模块创建客户端。
    - 方法：
      - `start()`：连接已启用的显示端并启动 receiver；两块屏都关闭时不启动 receiver。
      - `configure(patch)`：调用 `updateConfig(config, patch)`，非法配置抛出 `ConfigError`（`code='invalid_config'`）；立即应用开关与几何；两屏全关时调用 `receiver.stop()`，重新启用时调用 `receiver.start()`。
      - `show(perspective)`：仅接受 `3` 或 `4`，否则抛出 `code='invalid_perspective'`；无启用屏幕或 receiver 未就绪时抛出 `code='not_ready'`；相同 `perspective` 且已显示时幂等；每次新显示或切换方向先隐藏两屏，记录当前 ring `sequence` 作为基线，只有收到不同 sequence 的有效帧后才显示，禁止显示旧方向帧。
      - `hide()`：立即隐藏两屏并清除当前方向，幂等。
      - `tick(nowMs?)`：读取 ring；有效新帧时：`mgu` 仅当 `mgu.enabled` 时 `configure` + `show`，`cluster` 仅当 `cluster.enabled` 且 ready 时 `sendFrame(planarToAtlas(frame), sequence)`；`stale` 或坏帧时隐藏两屏、上报 `frame_stale`，恢复后上报 `video_restored`。
      - `stop()`：隐藏两屏、停止 receiver、关闭 ring reader 与显示端客户端。
      - `status()`：`{ config, visible, perspective, awaitingFreshFrame, receiver, mgu, cluster, frame }`。
    - 事件：`event`，payload 至少包含 `{ event, code, reason }`，允许附带其他诊断字段；至少转发 `mgu_unavailable`、`cluster_unavailable`、`cluster_no_slot`、`frame_stale`、`video_restored`。
    - 故障隔离：`mgu` 失败不影响 `cluster` 发帧；`cluster` 失败或槽满不影响 `mgu` 显示；任一显示端重连后都以当前 ring `sequence` 为基线等待新帧，不发送旧帧。
  - `bridge/control-server.js`：
    - 常量 `DEFAULT_SOCKET='/run/sideview-dual/control.sock'`、`MAX_LINE_BYTES=65536`。
    - `createControlServer(options) -> { socketPath, listen(), close(), broadcastEvent(event, payload), snapshot() }`，`options` 为 `{ socketPath, coordinator, createServer, fs }`。
    - 协议：UTF-8 JSON Lines；请求命令：
      - `{"cmd":"configure","config":{"mgu":{"enabled":true,"x":640,"y":432,"w":640,"h":240,"radius":16},"cluster":{"enabled":true,"x":544,"y":36,"w":544,"h":204},"prewarmAttach":true}}`
      - `{"cmd":"show","perspective":3|4}`
      - `{"cmd":"hide"}`
      - `{"cmd":"status"}`
    - 响应：成功时返回 JSON 对象，字段为 `ok:true` 和 `status`（`coordinator.status()` 的完整结果）；失败时返回 `ok:false`、`error`（`invalid_command`、`invalid_config`、`invalid_perspective`、`not_ready` 或 `internal_error`）和 `message`（具体错误文本）。
    - 异步事件广播：事件 JSON 至少包含 `event` 和 `code`，并合并触发事件的 payload（例如 `{"event":"mgu_unavailable","code":"mgu_unavailable","reason":"socket_error"}`），发送给所有已连接客户端。
    - `close()` 关闭所有连接、停止监听并删除本进程创建的 socket 文件。
  - `bridge/main.js`：
    - 导出 `resolvePaths(env)`、`createBridge(options)`；直接执行时启动 bridge。
    - 默认路径：control `/run/sideview-dual/control.sock`、receiver `/run/sideview-dual/ctl.sock`、ring `/dev/shm/mgu-video-sideview-dual`、cluster `/dev/shm/cluster-render/render.sock`、data `/var/opt/sideview-dual/data`；环境变量 `SIDEDUAL_CONTROL_SOCKET`、`SIDEDUAL_RECEIVER_SOCKET`、`SIDEDUAL_RING_PATH`、`SIDEDUAL_CLUSTER_SOCKET`、`SIDEDUAL_DATA_DIR`、`SIDEDUAL_POLL_MS` 可覆盖。
    - 主循环每 100 ms 调用 `coordinator.tick()`；`SIGTERM`、`SIGINT`、`uncaughtException`、`unhandledRejection` 时隐藏视频层、关闭 control socket、停止 receiver client、关闭显示端 socket，并在权限允许时尽力清理 ring 文件。

- [ ] **Step 1: 写失败的 receiver 客户端测试**

`tests/receiver-client.test.js`：

```javascript
'use strict';
const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const receiverClient = require('../bridge/receiver-client');

function waitFor(predicate, timeoutMs) {
    const started = Date.now();
    return new Promise(function (resolve, reject) {
        (function check() {
            let ok = false;
            try { ok = predicate(); } catch (err) { reject(err); return; }
            if (ok) { resolve(); return; }
            if (Date.now() - started > timeoutMs) { reject(new Error('waitFor timeout')); return; }
            setTimeout(check, 5);
        })();
    });
}

function removeDir(dir) {
    fs.readdirSync(dir).forEach(function (name) {
        const full = path.join(dir, name);
        const stat = fs.lstatSync(full);
        if (stat.isDirectory()) removeDir(full);
        else fs.unlinkSync(full);
    });
    fs.rmdirSync(dir);
}

function startServer(socketPath) {
    const state = { sockets: [], lines: [], closed: [] };
    const server = net.createServer(function (socket) {
        const index = state.sockets.length;
        state.sockets.push(socket);
        state.closed.push(false);
        let buf = '';
        socket.on('data', function (chunk) {
            buf += chunk.toString('utf8');
            let pos;
            while ((pos = buf.indexOf('\n')) >= 0) {
                const line = buf.slice(0, pos);
                buf = buf.slice(pos + 1);
                state.lines.push({ socket: index, line: line });
            }
        });
        socket.on('close', function () { state.closed[index] = true; });
        socket.on('error', function () {});
    });
    return new Promise(function (resolve) {
        server.listen(socketPath, function () { resolve({ server: server, state: state }); });
    });
}

function linesOf(state, socketIndex, line) {
    return state.lines.filter(function (entry) {
        return entry.socket === socketIndex && entry.line === line;
    });
}

module.exports = async function run() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sideview-receiver-'));
    const sock = path.join(tmpDir, 'ctl.sock');
    const server = await startServer(sock);
    try {
        const client = receiverClient.createReceiverClient({
            socketPath: sock,
            heartbeatMs: 20,
            backoffMs: [20]
        });
        const unavailable = [];
        client.on('unavailable', function (event) { unavailable.push(event); });
        client.start();
        client.start();

        await waitFor(function () { return server.state.sockets.length === 1; }, 1000);
        await waitFor(function () { return linesOf(server.state, 0, 'H').length >= 1; }, 1000);
        server.state.sockets[0].write('R\n');
        await waitFor(function () { return client.snapshot().ready === true; }, 1000);
        assert.strictEqual(client.snapshot().connected, true);
        assert.strictEqual(client.snapshot().reconnects, 0);

        await waitFor(function () { return linesOf(server.state, 0, 'H').length >= 3; }, 1000);

        server.state.sockets[0].destroy();
        await waitFor(function () { return server.state.sockets.length === 2; }, 1500);
        await waitFor(function () { return linesOf(server.state, 1, 'H').length >= 1; }, 1000);
        assert.strictEqual(client.snapshot().ready, false);
        assert.ok(unavailable.length >= 1);
        assert.strictEqual(unavailable[unavailable.length - 1].code, 'receiver_unavailable');

        server.state.sockets[1].write('R\n');
        await waitFor(function () { return client.snapshot().ready === true; }, 1000);
        assert.strictEqual(client.snapshot().reconnects, 1);

        client.stop();
        await waitFor(function () { return linesOf(server.state, 1, 'S').length === 1; }, 1000);
        assert.strictEqual(client.snapshot().ready, false);
        assert.strictEqual(client.snapshot().active, false);

        client.start();
        await waitFor(function () { return server.state.sockets.length === 3; }, 1000);
        assert.strictEqual(client.snapshot().active, true);
        client.stop();
    } finally {
        await new Promise(function (resolve) { server.server.close(resolve); });
        removeDir(tmpDir);
    }
};
```

- [ ] **Step 2: 写失败的双屏协调器测试**

`tests/display-coordinator.test.js`：

```javascript
'use strict';
const assert = require('assert');
const EventEmitter = require('events').EventEmitter;
const { DEFAULT_CONFIG } = require('../app/package/javascript/config');
const { createDisplayCoordinator } = require('../bridge/display-coordinator');

function createFakeMgu() {
    const client = new EventEmitter();
    client.calls = [];
    client.ready = true;
    client.visible = false;
    client.connect = function () { client.calls.push(['connect']); return client; };
    client.configure = function (geometry) {
        client.calls.push(['configure', Object.assign({}, geometry)]);
        return client;
    };
    client.show = function (geometry) {
        client.calls.push(['show', geometry ? Object.assign({}, geometry) : null]);
        client.visible = true;
        return client;
    };
    client.hide = function () {
        client.calls.push(['hide']);
        client.visible = false;
        return client;
    };
    client.close = function () { client.calls.push(['close']); client.ready = false; };
    client.snapshot = function () { return { ready: client.ready, visible: client.visible }; };
    return client;
}

function createFakeCluster() {
    const client = new EventEmitter();
    client.calls = [];
    client.frames = [];
    client.ready = true;
    client.visible = false;
    client.connect = function () { client.calls.push(['connect']); return client; };
    client.configure = function (geometry) {
        client.calls.push(['configure', Object.assign({}, geometry)]);
        return client;
    };
    client.show = function (geometry) {
        client.calls.push(['show', geometry ? Object.assign({}, geometry) : null]);
        client.visible = true;
        return client;
    };
    client.hide = function () {
        client.calls.push(['hide']);
        client.visible = false;
        return client;
    };
    client.sendFrame = function (atlas, frameId) {
        client.frames.push({ atlas: atlas, frameId: frameId });
        return client.ready && client.visible;
    };
    client.close = function () { client.calls.push(['close']); client.ready = false; };
    client.snapshot = function () { return { ready: client.ready, visible: client.visible }; };
    return client;
}

function createFakeReceiver() {
    const client = new EventEmitter();
    client.calls = [];
    client.ready = true;
    client.start = function () {
        client.calls.push('start');
        client.ready = true;
        client.emit('ready', { receiver: client.snapshot() });
        return client;
    };
    client.stop = function () {
        client.calls.push('stop');
        client.ready = false;
        return client;
    };
    client.snapshot = function () { return { ready: client.ready, connected: client.ready }; };
    return client;
}

function createFakeReader() {
    return {
        current: { ok: false, reason: 'missing', sequence: 0, ageMs: 0, frame: null },
        closed: false,
        read: function () { return this.current; },
        close: function () { this.closed = true; }
    };
}

function countCalls(client, name) {
    return client.calls.filter(function (call) { return call[0] === name; }).length;
}

function makeCoordinator(extra) {
    const mgu = createFakeMgu();
    const cluster = createFakeCluster();
    const receiver = createFakeReceiver();
    const reader = createFakeReader();
    const coordinator = createDisplayCoordinator(Object.assign({
        config: DEFAULT_CONFIG,
        mgu: mgu,
        cluster: cluster,
        receiver: receiver,
        ringReader: reader,
        i420: {
            planarToAtlas: function (buffer) {
                return Buffer.concat([Buffer.from('atlas:'), buffer]);
            }
        },
        now: function () { return 1000; }
    }, extra || {}));
    return {
        coordinator: coordinator,
        mgu: mgu,
        cluster: cluster,
        receiver: receiver,
        reader: reader
    };
}

async function testFreshFrameGatingAndDirectionSwitch() {
    const h = makeCoordinator();
    const c = h.coordinator;
    c.start();
    assert.strictEqual(h.receiver.calls.indexOf('start') >= 0, true);

    h.reader.current = {
        ok: true, reason: null, sequence: 10, ageMs: 5, frame: Buffer.from('old')
    };
    c.show(3);
    assert.strictEqual(c.status().visible, true);
    assert.strictEqual(c.status().perspective, 3);
    assert.strictEqual(c.status().awaitingFreshFrame, true);
    assert.strictEqual(countCalls(h.mgu, 'hide') >= 1, true);
    assert.strictEqual(countCalls(h.cluster, 'hide') >= 1, true);
    assert.strictEqual(h.cluster.frames.length, 0);

    c.tick(1000);
    assert.strictEqual(countCalls(h.mgu, 'show'), 0);
    assert.strictEqual(h.cluster.frames.length, 0);

    h.reader.current = {
        ok: true, reason: null, sequence: 11, ageMs: 5, frame: Buffer.from('left')
    };
    c.tick(1100);
    assert.strictEqual(countCalls(h.mgu, 'show'), 1);
    assert.strictEqual(h.cluster.frames.length, 1);
    assert.strictEqual(h.cluster.frames[0].frameId, 11);
    assert(h.cluster.frames[0].atlas.equals(Buffer.from('atlas:left')));
    assert.strictEqual(c.status().awaitingFreshFrame, false);

    c.show(3);
    assert.strictEqual(countCalls(h.mgu, 'show'), 1);
    assert.strictEqual(h.cluster.frames.length, 1);

    c.show(4);
    assert.strictEqual(c.status().awaitingFreshFrame, true);
    c.tick(1200);
    assert.strictEqual(h.cluster.frames.length, 1);
    assert.strictEqual(countCalls(h.mgu, 'show'), 1);

    h.reader.current = {
        ok: true, reason: null, sequence: 12, ageMs: 5, frame: Buffer.from('right')
    };
    c.tick(1300);
    assert.strictEqual(countCalls(h.mgu, 'show'), 2);
    assert.strictEqual(h.cluster.frames.length, 2);
    assert.strictEqual(h.cluster.frames[1].frameId, 12);

    c.hide();
    const mguHides = countCalls(h.mgu, 'hide');
    const clusterHides = countCalls(h.cluster, 'hide');
    c.hide();
    assert.strictEqual(countCalls(h.mgu, 'hide'), mguHides);
    assert.strictEqual(countCalls(h.cluster, 'hide'), clusterHides);
    c.tick(1400);
    assert.strictEqual(h.cluster.frames.length, 2);
}

async function testFaultIsolationAndClusterReconnect() {
    const h = makeCoordinator();
    const c = h.coordinator;
    const events = [];
    c.on('event', function (event) { events.push(event); });
    c.start();
    h.reader.current = {
        ok: true, reason: null, sequence: 19, ageMs: 5, frame: Buffer.from('pre')
    };
    c.show(3);
    h.reader.current = {
        ok: true, reason: null, sequence: 20, ageMs: 5, frame: Buffer.from('a')
    };
    c.tick(1000);
    assert.strictEqual(h.cluster.frames.length, 1);
    assert.strictEqual(countCalls(h.mgu, 'show'), 1);

    const clusterHidesBeforeMguFault = countCalls(h.cluster, 'hide');
    h.mgu.ready = false;
    h.mgu.emit('unavailable', { code: 'mgu_unavailable', reason: 'socket_error' });
    assert.strictEqual(events[events.length - 1].event, 'mgu_unavailable');
    assert.strictEqual(countCalls(h.cluster, 'hide'), clusterHidesBeforeMguFault);

    h.reader.current = {
        ok: true, reason: null, sequence: 21, ageMs: 5, frame: Buffer.from('b')
    };
    c.tick(1100);
    assert.strictEqual(h.cluster.frames.length, 2);
    assert.strictEqual(countCalls(h.mgu, 'show'), 1);

    h.mgu.ready = true;
    h.mgu.emit('ready', { screen: { w: 1920, h: 720 } });
    assert.strictEqual(c.status().awaitingFreshFrame, true);
    c.tick(1150);
    assert.strictEqual(countCalls(h.mgu, 'show'), 1);
    assert.strictEqual(h.cluster.frames.length, 2);

    h.reader.current = {
        ok: true, reason: null, sequence: 22, ageMs: 5, frame: Buffer.from('c')
    };
    c.tick(1200);
    assert.strictEqual(countCalls(h.mgu, 'show'), 2);
    assert.strictEqual(h.cluster.frames.length, 3);

    const mguHidesBeforeClusterFault = countCalls(h.mgu, 'hide');
    h.cluster.ready = false;
    h.cluster.emit('unavailable', {
        code: 'cluster_no_slot',
        reason: 'too many video buffers on the display',
        op: 'layer',
        ref: 1,
        line: 2
    });
    assert.strictEqual(events[events.length - 1].event, 'cluster_no_slot');
    assert.strictEqual(countCalls(h.mgu, 'hide'), mguHidesBeforeClusterFault);

    h.reader.current = {
        ok: true, reason: null, sequence: 23, ageMs: 5, frame: Buffer.from('d')
    };
    c.tick(1250);
    assert.strictEqual(h.cluster.frames.length, 3);

    h.cluster.ready = true;
    h.cluster.emit('ready', { backend: 'id7', targets: 'map:1088x480' });
    assert.strictEqual(c.status().awaitingFreshFrame, true);
    c.tick(1300);
    assert.strictEqual(h.cluster.frames.length, 3);

    h.reader.current = {
        ok: true, reason: null, sequence: 24, ageMs: 5, frame: Buffer.from('e')
    };
    c.tick(1350);
    assert.strictEqual(h.cluster.frames.length, 4);
    assert.strictEqual(h.cluster.frames[3].frameId, 24);
    assert.strictEqual(countCalls(h.mgu, 'show'), 2);
}

async function testStaleRecoveryAndScreenSwitches() {
    const h = makeCoordinator();
    const c = h.coordinator;
    const events = [];
    c.on('event', function (event) { events.push(event); });
    c.start();
    h.reader.current = {
        ok: true, reason: null, sequence: 30, ageMs: 5, frame: Buffer.from('x')
    };
    c.show(3);
    c.tick(1000);

    h.reader.current = {
        ok: false, reason: 'stale', sequence: 30, ageMs: 600, frame: null
    };
    c.tick(1600);
    c.tick(1700);
    assert.strictEqual(events.filter(function (e) { return e.event === 'frame_stale'; }).length, 1);
    assert.strictEqual(c.status().visible, true);
    assert.strictEqual(c.status().awaitingFreshFrame, true);
    assert.strictEqual(countCalls(h.mgu, 'hide') >= 2, true);

    h.reader.current = {
        ok: true, reason: null, sequence: 31, ageMs: 5, frame: Buffer.from('y')
    };
    c.tick(1800);
    assert.strictEqual(events.filter(function (e) { return e.event === 'video_restored'; }).length, 1);
    assert.strictEqual(h.cluster.frames[h.cluster.frames.length - 1].frameId, 31);

    c.configure({ mgu: { enabled: false }, cluster: { enabled: false } });
    assert.strictEqual(h.receiver.calls[h.receiver.calls.length - 1], 'stop');
    assert.strictEqual(c.status().config.mgu.enabled, false);
    assert.strictEqual(c.status().config.cluster.enabled, false);
    assert.throws(function () { c.show(3); }, function (err) { return err.code === 'not_ready'; });
    assert.throws(function () { c.show(2); }, function (err) { return err.code === 'invalid_perspective'; });
    assert.throws(function () {
        c.configure({ mgu: { enabled: 'yes' } });
    }, function (err) { return err.code === 'invalid_config'; });

    c.configure({ mgu: { enabled: true } });
    assert.strictEqual(h.receiver.calls[h.receiver.calls.length - 1], 'start');
    assert.strictEqual(c.status().config.mgu.enabled, true);
    assert.strictEqual(c.status().config.cluster.enabled, false);

    c.stop();
    assert.strictEqual(h.reader.closed, true);
    assert.strictEqual(countCalls(h.mgu, 'close'), 1);
    assert.strictEqual(countCalls(h.cluster, 'close'), 1);
}

module.exports = async function run() {
    await testFreshFrameGatingAndDirectionSwitch();
    await testFaultIsolationAndClusterReconnect();
    await testStaleRecoveryAndScreenSwitches();
};
```

- [ ] **Step 3: 写失败的 bridge 控制 socket 测试**

`tests/control-server.test.js`：

```javascript
'use strict';
const assert = require('assert');
const EventEmitter = require('events').EventEmitter;
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const controlServer = require('../bridge/control-server');

function waitFor(predicate, timeoutMs) {
    const started = Date.now();
    return new Promise(function (resolve, reject) {
        (function check() {
            let ok = false;
            try { ok = predicate(); } catch (err) { reject(err); return; }
            if (ok) { resolve(); return; }
            if (Date.now() - started > timeoutMs) { reject(new Error('waitFor timeout')); return; }
            setTimeout(check, 5);
        })();
    });
}

function removeDir(dir) {
    fs.readdirSync(dir).forEach(function (name) {
        const full = path.join(dir, name);
        const stat = fs.lstatSync(full);
        if (stat.isDirectory()) removeDir(full);
        else fs.unlinkSync(full);
    });
    fs.rmdirSync(dir);
}

function errorWith(code, message) {
    const err = new Error(message);
    err.code = code;
    return err;
}

function createFakeCoordinator() {
    const coordinator = new EventEmitter();
    coordinator.calls = [];
    coordinator.configure = function (config) {
        coordinator.calls.push(['configure', config]);
        if (config && config.mgu && config.mgu.enabled === 'bad') {
            throw errorWith('invalid_config', 'mgu.enabled must be boolean');
        }
        if (config && config.fail === 'internal') {
            throw new Error('boom');
        }
        return { visible: false, perspective: null };
    };
    coordinator.show = function (perspective) {
        coordinator.calls.push(['show', perspective]);
        if (perspective === 2) throw errorWith('invalid_perspective', 'perspective must be 3 or 4');
        if (perspective === 9) throw errorWith('not_ready', 'receiver not ready');
        if (perspective === 8) throw new Error('unexpected');
        return { visible: true, perspective: perspective };
    };
    coordinator.hide = function () {
        coordinator.calls.push(['hide']);
        return { visible: false, perspective: null };
    };
    coordinator.status = function () {
        coordinator.calls.push(['status']);
        return { visible: true, perspective: 3, frame: { ok: true, sequence: 12 } };
    };
    return coordinator;
}

function connectClient(socketPath) {
    return new Promise(function (resolve, reject) {
        const socket = net.createConnection(socketPath);
        const state = { lines: [], buf: '' };
        socket.on('connect', function () {
            resolve({
                socket: socket,
                state: state,
                send: function (obj) {
                    socket.write(typeof obj === 'string' ? obj : JSON.stringify(obj) + '\n');
                },
                nextLine: function () {
                    return waitFor(function () { return state.lines.length > 0; }, 1000).then(function () {
                        return state.lines.shift();
                    });
                }
            });
        });
        socket.on('data', function (chunk) {
            state.buf += chunk.toString('utf8');
            let pos;
            while ((pos = state.buf.indexOf('\n')) >= 0) {
                state.lines.push(JSON.parse(state.buf.slice(0, pos)));
                state.buf = state.buf.slice(pos + 1);
            }
        });
        socket.on('error', reject);
    });
}

module.exports = async function run() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sideview-control-'));
    const sock = path.join(tmpDir, 'control.sock');
    const coordinator = createFakeCoordinator();
    const server = controlServer.createControlServer({
        socketPath: sock,
        coordinator: coordinator
    });
    await server.listen();
    const first = await connectClient(sock);
    const second = await connectClient(sock);
    try {
        first.send({ cmd: 'status' });
        let response = await first.nextLine();
        assert.strictEqual(response.ok, true);
        assert.strictEqual(response.status.perspective, 3);

        first.send({ cmd: 'configure', config: { mgu: { enabled: false } } });
        response = await first.nextLine();
        assert.strictEqual(response.ok, true);
        assert.deepStrictEqual(coordinator.calls[coordinator.calls.length - 1], [
            'configure', { mgu: { enabled: false } }
        ]);

        first.send({ cmd: 'show', perspective: 3 });
        response = await first.nextLine();
        assert.strictEqual(response.ok, true);
        assert.strictEqual(response.status.perspective, 3);

        first.send({ cmd: 'hide' });
        response = await first.nextLine();
        assert.strictEqual(response.ok, true);
        assert.strictEqual(response.status.visible, false);

        first.send('not json\n');
        response = await first.nextLine();
        assert.strictEqual(response.ok, false);
        assert.strictEqual(response.error, 'invalid_command');

        first.send({ cmd: 'unknown' });
        response = await first.nextLine();
        assert.strictEqual(response.ok, false);
        assert.strictEqual(response.error, 'invalid_command');

        first.send({ cmd: 'configure', config: { mgu: { enabled: 'bad' } } });
        response = await first.nextLine();
        assert.strictEqual(response.ok, false);
        assert.strictEqual(response.error, 'invalid_config');

        first.send({ cmd: 'show', perspective: 2 });
        response = await first.nextLine();
        assert.strictEqual(response.ok, false);
        assert.strictEqual(response.error, 'invalid_perspective');

        first.send({ cmd: 'show', perspective: 9 });
        response = await first.nextLine();
        assert.strictEqual(response.ok, false);
        assert.strictEqual(response.error, 'not_ready');

        first.send({ cmd: 'show', perspective: 8 });
        response = await first.nextLine();
        assert.strictEqual(response.ok, false);
        assert.strictEqual(response.error, 'internal_error');

        server.broadcastEvent('mgu_unavailable', {
            code: 'mgu_unavailable',
            reason: 'socket_error'
        });
        const event1 = await first.nextLine();
        const event2 = await second.nextLine();
        assert.deepStrictEqual(event1, {
            code: 'mgu_unavailable',
            reason: 'socket_error',
            event: 'mgu_unavailable'
        });
        assert.deepStrictEqual(event2, event1);
    } finally {
        first.socket.destroy();
        second.socket.destroy();
        await server.close();
        assert.strictEqual(fs.existsSync(sock), false);
        removeDir(tmpDir);
    }
};
```

- [ ] **Step 4: 实现 receiver 客户端、双屏协调器、控制 socket 与主进程**

`bridge/receiver-client.js`：

```javascript
'use strict';
const net = require('net');
const EventEmitter = require('events').EventEmitter;

const DEFAULT_SOCKET = '/run/sideview-dual/ctl.sock';
const DEFAULT_HEARTBEAT_MS = 500;
const DEFAULT_BACKOFF_MS = [1000, 2000, 4000, 10000];

function createReceiverClient(options) {
    options = options || {};
    const client = new EventEmitter();
    const socketPath = options.socketPath || DEFAULT_SOCKET;
    const heartbeatMs = options.heartbeatMs === undefined ? DEFAULT_HEARTBEAT_MS : options.heartbeatMs;
    const backoffMs = Array.isArray(options.backoffMs) ?
        options.backoffMs.slice() : DEFAULT_BACKOFF_MS.slice();
    const createConnection = options.createConnection || function (path) {
        return net.createConnection(path);
    };
    const setIntervalFn = options.setInterval || setInterval;
    const clearIntervalFn = options.clearInterval || clearInterval;
    const setTimeoutFn = options.setTimeout || setTimeout;
    const clearTimeoutFn = options.clearTimeout || clearTimeout;

    let active = false;
    let socket = null;
    let connected = false;
    let ready = false;
    let heartbeatTimer = null;
    let retryTimer = null;
    let backoffIndex = 0;
    let reconnects = 0;
    let inbuf = Buffer.alloc(0);
    let lastError = null;

    function stopHeartbeat() {
        if (heartbeatTimer !== null) {
            clearIntervalFn(heartbeatTimer);
            heartbeatTimer = null;
        }
    }

    function startHeartbeat() {
        stopHeartbeat();
        heartbeatTimer = setIntervalFn(function () {
            if (socket && connected) socket.write('H\n');
        }, heartbeatMs);
    }

    function scheduleReconnect() {
        if (!active || retryTimer !== null) return;
        const index = Math.min(backoffIndex, backoffMs.length - 1);
        const delay = backoffMs[index];
        backoffIndex += 1;
        retryTimer = setTimeoutFn(function () {
            retryTimer = null;
            if (!active) return;
            reconnects += 1;
            openSocket();
        }, delay);
    }

    function handleLine(line) {
        const text = line.replace(/\r$/, '');
        if (text === 'R' && !ready) {
            ready = true;
            backoffIndex = 0;
            client.emit('ready', { receiver: client.snapshot() });
        }
    }

    function onData(chunk) {
        inbuf = inbuf.length ? Buffer.concat([inbuf, chunk]) : chunk;
        while (true) {
            const pos = inbuf.indexOf(10);
            if (pos < 0) break;
            const line = inbuf.slice(0, pos).toString('utf8');
            inbuf = inbuf.slice(pos + 1);
            handleLine(line);
        }
    }

    function openSocket() {
        if (!active || socket) return;
        let s;
        try {
            s = createConnection(socketPath);
        } catch (err) {
            lastError = (err && err.code) ? err.code : 'connect_failed';
            client.emit('unavailable', {
                code: 'receiver_unavailable',
                reason: lastError
            });
            scheduleReconnect();
            return;
        }
        let reported = false;
        socket = s;
        connected = false;
        ready = false;
        inbuf = Buffer.alloc(0);

        s.on('connect', function () {
            if (socket !== s) return;
            connected = true;
            lastError = null;
            if (typeof s.setNoDelay === 'function') s.setNoDelay(true);
            s.write('H\n');
            startHeartbeat();
        });
        s.on('data', function (chunk) {
            if (socket === s) onData(chunk);
        });
        s.on('error', function (err) {
            if (socket !== s) return;
            lastError = (err && err.code) ? err.code : 'socket_error';
            if (!reported && active) {
                reported = true;
                client.emit('unavailable', {
                    code: 'receiver_unavailable',
                    reason: lastError
                });
            }
        });
        s.on('close', function () {
            if (socket !== s) return;
            const wasReady = ready;
            stopHeartbeat();
            socket = null;
            connected = false;
            ready = false;
            inbuf = Buffer.alloc(0);
            if (active && !reported) {
                reported = true;
                client.emit('unavailable', {
                    code: 'receiver_unavailable',
                    reason: wasReady ? 'disconnected' : (lastError || 'disconnected')
                });
            }
            if (active) scheduleReconnect();
        });
    }

    client.start = function () {
        if (active) return client;
        active = true;
        backoffIndex = 0;
        if (retryTimer !== null) {
            clearTimeoutFn(retryTimer);
            retryTimer = null;
        }
        openSocket();
        return client;
    };

    client.stop = function () {
        active = false;
        stopHeartbeat();
        if (retryTimer !== null) {
            clearTimeoutFn(retryTimer);
            retryTimer = null;
        }
        if (socket) {
            const s = socket;
            socket = null;
            connected = false;
            ready = false;
            inbuf = Buffer.alloc(0);
            if (s.writable) {
                s.write('S\n');
                s.end();
            } else {
                s.destroy();
            }
        }
        return client;
    };

    client.snapshot = function () {
        return {
            active: active,
            connected: connected,
            ready: ready,
            reconnects: reconnects,
            error: lastError
        };
    };

    return client;
}

module.exports = {
    DEFAULT_SOCKET: DEFAULT_SOCKET,
    DEFAULT_HEARTBEAT_MS: DEFAULT_HEARTBEAT_MS,
    DEFAULT_BACKOFF_MS: DEFAULT_BACKOFF_MS,
    createReceiverClient: createReceiverClient
};
```

`bridge/display-coordinator.js`：

```javascript
'use strict';
const EventEmitter = require('events').EventEmitter;
const configModule = require('../app/package/javascript/config');
const mguModule = require('./mgu-client');
const clusterModule = require('./cluster-client');
const receiverModule = require('./receiver-client');
const ringReaderModule = require('./ring-reader');
const i420Module = require('./i420');

const DEFAULT_RING_PATH = '/dev/shm/mgu-video-sideview-dual';

function bridgeError(code, message) {
    const err = new Error(message);
    err.code = code;
    return err;
}

function cloneConfig(config) {
    return {
        mgu: Object.assign({}, config.mgu),
        cluster: Object.assign({}, config.cluster),
        prewarmAttach: config.prewarmAttach
    };
}

function createDisplayCoordinator(options) {
    options = options || {};
    const coordinator = new EventEmitter();
    const now = options.now || Date.now;
    const ringPath = options.ringPath || DEFAULT_RING_PATH;
    const i420 = options.i420 || i420Module;
    const mgu = options.mgu || mguModule.createMguClient(Object.assign({
        videoId: 1,
        videoPath: ringPath
    }, options.mguOptions || {}));
    const cluster = options.cluster || clusterModule.createClusterClient(Object.assign({
        socketPath: '/dev/shm/cluster-render/render.sock'
    }, options.clusterOptions || {}));
    const receiver = options.receiver || receiverModule.createReceiverClient(
        options.receiverOptions || {}
    );
    const ringReader = options.ringReader || ringReaderModule.createRingReader(
        Object.assign({ path: ringPath }, options.readerOptions || {})
    );

    let config = configModule.validateConfig(options.config || configModule.DEFAULT_CONFIG);
    let started = false;
    let stopped = false;
    let visible = false;
    let perspective = null;
    let awaitingFreshFrame = false;
    let baselineSequence = null;
    let lastGoodSequence = null;
    let mguShown = false;
    let clusterFrameSent = false;
    let mguNeedsFreshFrame = false;
    let mguBaselineSequence = null;
    let clusterNeedsFreshFrame = false;
    let clusterBaselineSequence = null;
    let staleReported = false;
    let frameStatus = {
        ok: false,
        reason: 'missing',
        sequence: 0,
        ageMs: 0
    };

    function emitEvent(name, payload) {
        const source = payload || {};
        const event = Object.assign({}, source, {
            event: name,
            code: source.code || name
        });
        coordinator.emit('event', event);
    }

    function safeCall(target, method, arg) {
        if (!target || typeof target[method] !== 'function') return undefined;
        try {
            return target[method](arg);
        } catch (err) {
            return undefined;
        }
    }

    function hideDisplays() {
        safeCall(mgu, 'hide');
        safeCall(cluster, 'hide');
        mguShown = false;
        clusterFrameSent = false;
    }

    function currentSequence() {
        try {
            const result = ringReader.read(now());
            return result && result.ok ? result.sequence : null;
        } catch (err) {
            return null;
        }
    }

    function receiverReady() {
        if (!receiver || typeof receiver.snapshot !== 'function') return true;
        const snap = receiver.snapshot();
        return !!(snap && snap.ready);
    }

    function mguReady() {
        if (!mgu || typeof mgu.snapshot !== 'function') return true;
        const snap = mgu.snapshot();
        return !!(snap && snap.ready);
    }

    function clusterReady() {
        if (!cluster || typeof cluster.snapshot !== 'function') return true;
        const snap = cluster.snapshot();
        return !!(snap && snap.ready);
    }

    function freshEnough(needsFresh, baseline, frame) {
        return !needsFresh || baseline === null || frame.sequence !== baseline;
    }

    function showMguIfReady(frame) {
        if (!config.mgu.enabled || mguShown || !mguReady()) return false;
        if (!freshEnough(mguNeedsFreshFrame, mguBaselineSequence, frame)) return false;
        safeCall(mgu, 'configure', config.mgu);
        safeCall(mgu, 'show', config.mgu);
        mguShown = true;
        mguNeedsFreshFrame = false;
        mguBaselineSequence = null;
        return true;
    }

    function sendClusterIfReady(frame) {
        if (!config.cluster.enabled || !clusterReady()) return false;
        if (!freshEnough(clusterNeedsFreshFrame, clusterBaselineSequence, frame)) return false;
        const atlas = i420.planarToAtlas(frame.frame);
        if (!cluster.sendFrame(atlas, frame.sequence)) return false;
        clusterFrameSent = true;
        clusterNeedsFreshFrame = false;
        clusterBaselineSequence = null;
        return true;
    }

    function markMguFreshWait() {
        mguShown = false;
        mguNeedsFreshFrame = true;
        mguBaselineSequence = currentSequence();
    }

    function markClusterFreshWait() {
        clusterFrameSent = false;
        clusterNeedsFreshFrame = true;
        clusterBaselineSequence = currentSequence();
    }

    function attachEvents() {
        if (mgu && typeof mgu.on === 'function') {
            mgu.on('unavailable', function (event) {
                markMguFreshWait();
                safeCall(mgu, 'hide');
                emitEvent('mgu_unavailable', event || {});
            });
            mgu.on('ready', function () {
                mguShown = false;
                if (!config.mgu.enabled || !visible) return;
                markMguFreshWait();
                safeCall(mgu, 'hide');
                safeCall(mgu, 'configure', config.mgu);
            });
        }
        if (cluster && typeof cluster.on === 'function') {
            cluster.on('unavailable', function (event) {
                markClusterFreshWait();
                safeCall(cluster, 'hide');
                const code = event && event.code === 'cluster_no_slot' ?
                    'cluster_no_slot' : 'cluster_unavailable';
                emitEvent(code, event || {});
            });
            cluster.on('ready', function () {
                clusterFrameSent = false;
                if (!config.cluster.enabled) return;
                markClusterFreshWait();
                safeCall(cluster, 'configure', config.cluster);
                if (visible) safeCall(cluster, 'show', config.cluster);
            });
        }
        if (receiver && typeof receiver.on === 'function') {
            receiver.on('unavailable', function (event) {
                if (visible) {
                    hideDisplays();
                    awaitingFreshFrame = true;
                    baselineSequence = currentSequence();
                }
                emitEvent('receiver_unavailable', event || {});
            });
            receiver.on('ready', function () {
                if (visible) {
                    awaitingFreshFrame = true;
                    baselineSequence = currentSequence();
                }
            });
        }
    }

    function applyConfig(previous) {
        const enabled = !!(config.mgu.enabled || config.cluster.enabled);
        if (started && config.mgu.enabled && !previous.mgu.enabled) {
            safeCall(mgu, 'connect');
        }
        if (started && config.cluster.enabled && !previous.cluster.enabled) {
            safeCall(cluster, 'connect');
        }
        if (config.mgu.enabled) {
            if (started) safeCall(mgu, 'configure', config.mgu);
        } else {
            safeCall(mgu, 'hide');
        }
        if (config.cluster.enabled) {
            if (started) safeCall(cluster, 'configure', config.cluster);
        } else {
            safeCall(cluster, 'hide');
        }

        if (!enabled) {
            visible = false;
            perspective = null;
            awaitingFreshFrame = false;
            baselineSequence = null;
            mguShown = false;
            clusterFrameSent = false;
            mguNeedsFreshFrame = false;
            mguBaselineSequence = null;
            clusterNeedsFreshFrame = false;
            clusterBaselineSequence = null;
            staleReported = false;
            safeCall(mgu, 'hide');
            safeCall(cluster, 'hide');
            safeCall(receiver, 'stop');
            return;
        }

        safeCall(receiver, 'start');
        if (visible) {
            hideDisplays();
            awaitingFreshFrame = true;
            baselineSequence = currentSequence();
        }
    }

    attachEvents();

    coordinator.start = function () {
        if (started || stopped) return coordinator.status();
        started = true;
        if (config.mgu.enabled) safeCall(mgu, 'connect');
        if (config.cluster.enabled) safeCall(cluster, 'connect');
        if (config.mgu.enabled || config.cluster.enabled) {
            safeCall(receiver, 'start');
        } else {
            safeCall(receiver, 'stop');
        }
        return coordinator.status();
    };

    coordinator.configure = function (patch) {
        const previous = cloneConfig(config);
        const next = configModule.updateConfig(config, patch || {});
        config = configModule.validateConfig(next);
        applyConfig(previous);
        return coordinator.status();
    };

    coordinator.show = function (nextPerspective) {
        if (nextPerspective !== 3 && nextPerspective !== 4) {
            throw bridgeError('invalid_perspective', 'perspective must be 3 or 4');
        }
        if (!config.mgu.enabled && !config.cluster.enabled) {
            throw bridgeError('not_ready', 'no enabled display');
        }
        if (!receiverReady()) {
            throw bridgeError('not_ready', 'receiver not ready');
        }
        if (visible && perspective === nextPerspective) {
            return coordinator.status();
        }

        visible = true;
        perspective = nextPerspective;
        awaitingFreshFrame = true;
        mguShown = false;
        clusterFrameSent = false;
        mguNeedsFreshFrame = false;
        mguBaselineSequence = null;
        clusterNeedsFreshFrame = false;
        clusterBaselineSequence = null;
        staleReported = false;

        if (config.mgu.enabled) {
            safeCall(mgu, 'hide');
            safeCall(mgu, 'configure', config.mgu);
        }
        if (config.cluster.enabled) {
            safeCall(cluster, 'hide');
            safeCall(cluster, 'show', config.cluster);
        }
        baselineSequence = currentSequence();
        return coordinator.status();
    };

    coordinator.hide = function () {
        if (!visible && perspective === null) return coordinator.status();
        visible = false;
        perspective = null;
        awaitingFreshFrame = false;
        baselineSequence = null;
        staleReported = false;
        hideDisplays();
        return coordinator.status();
    };

    coordinator.tick = function (nowMs) {
        const at = nowMs === undefined ? now() : nowMs;
        let frame;
        try {
            frame = ringReader.read(at);
        } catch (err) {
            frame = {
                ok: false,
                reason: 'io_error',
                sequence: 0,
                ageMs: 0,
                frame: null
            };
        }
        frameStatus = {
            ok: !!(frame && frame.ok),
            reason: frame && frame.reason ? frame.reason : null,
            sequence: frame && frame.sequence ? frame.sequence : 0,
            ageMs: frame && frame.ageMs ? frame.ageMs : 0
        };

        if (!frameStatus.ok) {
            const bad = frameStatus.reason === 'stale' ||
                frameStatus.reason === 'io_error' ||
                (frameStatus.reason && frameStatus.reason.indexOf('bad_') === 0);
            if (visible && bad) {
                hideDisplays();
                awaitingFreshFrame = true;
                baselineSequence = null;
                if (!staleReported) {
                    staleReported = true;
                    emitEvent('frame_stale', {
                        reason: frameStatus.reason,
                        sequence: frameStatus.sequence,
                        ageMs: frameStatus.ageMs
                    });
                }
            }
            return coordinator.status();
        }

        if (staleReported) {
            staleReported = false;
            emitEvent('video_restored', {
                sequence: frame.sequence,
                ageMs: frame.ageMs
            });
        }

        if (!visible) {
            lastGoodSequence = frame.sequence;
            return coordinator.status();
        }

        if (awaitingFreshFrame) {
            if (baselineSequence !== null && frame.sequence === baselineSequence) {
                return coordinator.status();
            }
            lastGoodSequence = frame.sequence;
            showMguIfReady(frame);
            sendClusterIfReady(frame);
            const pendingMgu = config.mgu.enabled && mguReady() && !mguShown &&
                freshEnough(mguNeedsFreshFrame, mguBaselineSequence, frame);
            const pendingCluster = config.cluster.enabled && clusterReady() && !clusterFrameSent &&
                freshEnough(clusterNeedsFreshFrame, clusterBaselineSequence, frame);
            awaitingFreshFrame = !!(pendingMgu || pendingCluster);
            return coordinator.status();
        }

        if (lastGoodSequence !== null && frame.sequence === lastGoodSequence) {
            return coordinator.status();
        }
        lastGoodSequence = frame.sequence;

        showMguIfReady(frame);
        sendClusterIfReady(frame);
        return coordinator.status();
    };

    coordinator.stop = function () {
        if (stopped) return coordinator.status();
        stopped = true;
        visible = false;
        perspective = null;
        awaitingFreshFrame = false;
        hideDisplays();
        safeCall(receiver, 'stop');
        if (ringReader && typeof ringReader.close === 'function') ringReader.close();
        safeCall(mgu, 'close');
        safeCall(cluster, 'close');
        return coordinator.status();
    };

    coordinator.status = function () {
        return {
            config: cloneConfig(config),
            visible: visible,
            perspective: perspective,
            awaitingFreshFrame: awaitingFreshFrame ||
                (config.mgu.enabled && mguReady() && mguNeedsFreshFrame) ||
                (config.cluster.enabled && clusterReady() && clusterNeedsFreshFrame),
            receiver: receiver && typeof receiver.snapshot === 'function' ?
                receiver.snapshot() : null,
            mgu: mgu && typeof mgu.snapshot === 'function' ? mgu.snapshot() : null,
            cluster: cluster && typeof cluster.snapshot === 'function' ?
                cluster.snapshot() : null,
            frame: Object.assign({}, frameStatus)
        };
    };

    return coordinator;
}

module.exports = {
    createDisplayCoordinator: createDisplayCoordinator
};
```

`bridge/control-server.js`：

```javascript
'use strict';
const net = require('net');
const fsDefault = require('fs');

const DEFAULT_SOCKET = '/run/sideview-dual/control.sock';
const MAX_LINE_BYTES = 65536;

function mapError(err) {
    const code = err && err.code;
    if (code === 'invalid_config' ||
        code === 'invalid_perspective' ||
        code === 'not_ready' ||
        code === 'invalid_command') {
        return code;
    }
    return 'internal_error';
}

function createControlServer(options) {
    options = options || {};
    if (!options.coordinator) throw new Error('coordinator is required');
    const coordinator = options.coordinator;
    const socketPath = options.socketPath || DEFAULT_SOCKET;
    const createServer = options.createServer || net.createServer;
    const fs = options.fs || fsDefault;
    const clients = [];
    let server = null;
    let listening = false;

    function writeLine(socket, object) {
        if (!socket || socket.destroyed || !socket.writable) return;
        socket.write(JSON.stringify(object) + '\n');
    }

    function respondError(socket, code, message) {
        writeLine(socket, {
            ok: false,
            error: code,
            message: message || code
        });
    }

    function handleRequest(socket, request) {
        if (!request || typeof request !== 'object' || typeof request.cmd !== 'string') {
            respondError(socket, 'invalid_command', 'cmd is required');
            return Promise.resolve();
        }
        let result;
        try {
            if (request.cmd === 'configure') {
                result = coordinator.configure(request.config);
            } else if (request.cmd === 'show') {
                result = coordinator.show(request.perspective);
            } else if (request.cmd === 'hide') {
                result = coordinator.hide();
            } else if (request.cmd === 'status') {
                result = coordinator.status();
            } else {
                respondError(socket, 'invalid_command', 'unknown command');
                return Promise.resolve();
            }
        } catch (err) {
            respondError(socket, mapError(err), err && err.message);
            return Promise.resolve();
        }
        return Promise.resolve(result).then(function (status) {
            writeLine(socket, { ok: true, status: status });
        }, function (err) {
            respondError(socket, mapError(err), err && err.message);
        });
    }

    function onConnection(socket) {
        clients.push(socket);
        let buf = Buffer.alloc(0);
        socket.on('data', function (chunk) {
            buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
            while (true) {
                const pos = buf.indexOf(10);
                if (pos < 0) break;
                const lineBuf = buf.slice(0, pos);
                buf = buf.slice(pos + 1);
                if (lineBuf.length > MAX_LINE_BYTES) {
                    respondError(socket, 'invalid_command', 'line too long');
                    continue;
                }
                const line = lineBuf.toString('utf8').replace(/\r$/, '');
                if (!line) continue;
                let request;
                try {
                    request = JSON.parse(line);
                } catch (err) {
                    respondError(socket, 'invalid_command', 'invalid json');
                    continue;
                }
                handleRequest(socket, request);
            }
            if (buf.length > MAX_LINE_BYTES) {
                respondError(socket, 'invalid_command', 'line too long');
                buf = Buffer.alloc(0);
            }
        });
        socket.on('error', function () {});
        socket.on('close', function () {
            const index = clients.indexOf(socket);
            if (index >= 0) clients.splice(index, 1);
        });
    }

    const api = {
        socketPath: socketPath,
        listen: function () {
            if (listening) return Promise.resolve();
            try {
                if (fs.existsSync(socketPath)) fs.unlinkSync(socketPath);
            } catch (err) {
                /* the bind below reports a real failure */
            }
            return new Promise(function (resolve, reject) {
                server = createServer(onConnection);
                server.on('error', function (err) {
                    if (!listening) reject(err);
                });
                server.listen(socketPath, function () {
                    listening = true;
                    resolve();
                });
            });
        },
        close: function () {
            return new Promise(function (resolve) {
                clients.slice().forEach(function (socket) { socket.destroy(); });
                clients.length = 0;
                function finish() {
                    listening = false;
                    try {
                        if (fs.existsSync(socketPath)) fs.unlinkSync(socketPath);
                    } catch (err) {
                        /* best effort cleanup */
                    }
                    resolve();
                }
                if (!server || !listening) {
                    finish();
                    return;
                }
                server.close(function () { finish(); });
            });
        },
        broadcastEvent: function (eventName, payload) {
            const source = payload || {};
            const body = Object.assign({}, source, {
                event: eventName,
                code: source.code || eventName
            });
            const line = JSON.stringify(body) + '\n';
            clients.slice().forEach(function (socket) {
                if (!socket.destroyed && socket.writable) socket.write(line);
            });
        },
        snapshot: function () {
            return {
                listening: listening,
                socketPath: socketPath,
                clients: clients.length
            };
        }
    };

    return api;
}

module.exports = {
    DEFAULT_SOCKET: DEFAULT_SOCKET,
    MAX_LINE_BYTES: MAX_LINE_BYTES,
    createControlServer: createControlServer
};
```

`bridge/main.js`：

```javascript
'use strict';
const fs = require('fs');
const { DEFAULT_CONFIG } = require('../app/package/javascript/config');
const { createConfigStore } = require('../app/package/javascript/config-store');
const { createMguClient } = require('./mgu-client');
const { createClusterClient } = require('./cluster-client');
const { createReceiverClient } = require('./receiver-client');
const { createRingReader } = require('./ring-reader');
const { createDisplayCoordinator } = require('./display-coordinator');
const { createControlServer } = require('./control-server');

const DEFAULT_CONTROL_SOCKET = '/run/sideview-dual/control.sock';
const DEFAULT_RECEIVER_SOCKET = '/run/sideview-dual/ctl.sock';
const DEFAULT_RING_PATH = '/dev/shm/mgu-video-sideview-dual';
const DEFAULT_CLUSTER_SOCKET = '/dev/shm/cluster-render/render.sock';
const DEFAULT_DATA_DIR = '/var/opt/sideview-dual/data';
const DEFAULT_POLL_MS = 100;

function resolvePaths(env) {
    const source = env || process.env;
    return {
        controlSocket: source.SIDEDUAL_CONTROL_SOCKET || DEFAULT_CONTROL_SOCKET,
        receiverSocket: source.SIDEDUAL_RECEIVER_SOCKET || DEFAULT_RECEIVER_SOCKET,
        ringPath: source.SIDEDUAL_RING_PATH || DEFAULT_RING_PATH,
        clusterSocket: source.SIDEDUAL_CLUSTER_SOCKET || DEFAULT_CLUSTER_SOCKET,
        dataDir: source.SIDEDUAL_DATA_DIR || DEFAULT_DATA_DIR,
        pollMs: Number(source.SIDEDUAL_POLL_MS) || DEFAULT_POLL_MS,
        mguSocket: source.MGU_RENDER_SOCKET || null
    };
}

function createBridge(options) {
    options = options || {};
    const paths = Object.assign({}, resolvePaths(options.env), options.paths || {});
    const configStore = options.configStore || createConfigStore({ dataDir: paths.dataDir });
    let initialConfig;
    try {
        initialConfig = configStore.load();
    } catch (err) {
        initialConfig = DEFAULT_CONFIG;
    }

    const mguOptions = {
        videoId: 1,
        videoPath: paths.ringPath
    };
    if (paths.mguSocket) mguOptions.socketPaths = [paths.mguSocket];
    const mgu = options.mgu || createMguClient(mguOptions);
    const cluster = options.cluster || createClusterClient({ socketPath: paths.clusterSocket });
    const receiver = options.receiver || createReceiverClient({ socketPath: paths.receiverSocket });
    const reader = options.ringReader || createRingReader({ path: paths.ringPath });
    const coordinator = options.coordinator || createDisplayCoordinator({
        config: initialConfig,
        mgu: mgu,
        cluster: cluster,
        receiver: receiver,
        ringReader: reader,
        ringPath: paths.ringPath
    });
    const control = options.controlServer || createControlServer({
        socketPath: paths.controlSocket,
        coordinator: coordinator
    });

    coordinator.on('event', function (event) {
        control.broadcastEvent(event.event, event);
    });

    let timer = null;
    let started = false;
    let stopping = null;

    const bridge = {
        paths: paths,
        configStore: configStore,
        coordinator: coordinator,
        controlServer: control,
        start: async function () {
            if (started) return bridge;
            await control.listen();
            coordinator.start();
            timer = setInterval(function () {
                try {
                    coordinator.tick(Date.now());
                } catch (err) {
                    control.broadcastEvent('internal_error', {
                        code: 'internal_error',
                        reason: err && err.message ? err.message : 'internal_error'
                    });
                }
            }, paths.pollMs);
            started = true;
            return bridge;
        },
        stop: function () {
            if (stopping) return stopping;
            stopping = (async function () {
                if (timer !== null) {
                    clearInterval(timer);
                    timer = null;
                }
                await control.close();
                coordinator.stop();
                if (options.unlinkRing !== false) {
                    try {
                        fs.unlinkSync(paths.ringPath);
                    } catch (err) {
                        /* receiver owns shm; bridge only removes it when permitted */
                    }
                }
                started = false;
            })();
            return stopping;
        },
        status: function () {
            return coordinator.status();
        }
    };

    return bridge;
}

async function runMain() {
    let bridge = null;
    let shuttingDown = false;

    async function shutdown(code, reason) {
        if (shuttingDown) return;
        shuttingDown = true;
        if (reason) {
            console.error('sideview-dual bridge:', reason && reason.stack ? reason.stack : reason);
        }
        try {
            if (bridge) await bridge.stop();
        } catch (err) {
            console.error('sideview-dual bridge cleanup:', err && err.stack ? err.stack : err);
        }
        process.exit(code);
    }

    process.on('SIGTERM', function () { shutdown(0, null); });
    process.on('SIGINT', function () { shutdown(0, null); });
    process.on('uncaughtException', function (err) { shutdown(1, err); });
    process.on('unhandledRejection', function (err) { shutdown(1, err); });

    try {
        bridge = createBridge({});
        await bridge.start();
    } catch (err) {
        await shutdown(1, err);
    }
}

if (require.main === module) {
    runMain();
}

module.exports = {
    DEFAULT_CONTROL_SOCKET: DEFAULT_CONTROL_SOCKET,
    DEFAULT_RECEIVER_SOCKET: DEFAULT_RECEIVER_SOCKET,
    DEFAULT_RING_PATH: DEFAULT_RING_PATH,
    DEFAULT_CLUSTER_SOCKET: DEFAULT_CLUSTER_SOCKET,
    resolvePaths: resolvePaths,
    createBridge: createBridge
};
```

- [ ] **Step 5: 运行测试确认通过**

Run: `npm test`
Expected: PASS，包含 `receiver-client`、`display-coordinator`、`control-server` 测试。

- [ ] **Step 6: 提交**

```bash
git add bridge/receiver-client.js bridge/display-coordinator.js bridge/control-server.js bridge/main.js tests/receiver-client.test.js tests/display-coordinator.test.js tests/control-server.test.js
git commit -m "feat: add bridge control socket and dual-display coordinator"
```

---

### Task 13: OAP 应用 UI、运行时与平台适配

**Files:**
- Create: `app/package/package.json`
- Create: `app/package/manifest.json`
- Create: `app/package/permissions.json`
- Create: `app/package/rhmiData/application.json`
- Create: `app/package/rhmiData/uiDescriptions/ID7/application.xml`
- Create: `app/package/rhmiData/uiDescriptions/ID7/uiDescription.json`
- Create: `app/package/rhmiData/variantGroups/Common/texts/en_US.json`
- Create: `app/package/rhmiData/variantGroups/Common/texts/zh_CN.json`
- Create: `app/package/javascript/paths.js`
- Create: `app/package/javascript/config.js`
- Create: `app/package/javascript/config-store.js`
- Create: `app/package/javascript/cookie-store.js`
- Create: `app/package/javascript/indicators.js`
- Create: `app/package/javascript/indicator-adapter.js`
- Create: `app/package/javascript/conflict.js`
- Create: `app/package/javascript/camera-adapter.js`
- Create: `app/package/javascript/camera-session.js`
- Create: `app/package/javascript/priority.js`
- Create: `app/package/javascript/controller.js`
- Create: `app/package/javascript/control-client.js`
- Create: `app/package/javascript/bridge-supervisor.js`
- Create: `app/package/javascript/hmi-text.js`
- Create: `app/package/javascript/ui.js`
- Create: `app/package/javascript/platform/oap.js`
- Create: `app/package/javascript/runtime.js`
- Create: `app/package/javascript/app.js`
- Test: `tests/oap-package.test.js`
- Test: `tests/control-client.test.js`
- Test: `tests/bridge-supervisor.test.js`
- Test: `tests/hmi-text.test.js`
- Test: `tests/ui.test.js`
- Test: `tests/platform-oap.test.js`
- Test: `tests/runtime.test.js`
- Test: `tests/app.test.js`

**Interfaces:**
- Consumes:
  - Task 2 的 `decodeIndicators`、`createIndicatorStateMachine`；Task 3 的 `classifyPriority`、`findTurnViewConflicts`；Task 4 的 `DEFAULT_CONFIG`、`validateConfig`、`updateConfig`、`ConfigError`。
  - Task 5 的 `createCameraSession`、`createCookieStore`、`createCameraAdapter`、`createIndicatorAdapter`；Task 6 的 `createController`。
  - Task 7–12 的共享内存 ring、receiver、mgu-render、cluster-render 与 bridge 协议；运行时只通过 `/run/sideview-dual/control.sock` 和 `SIDEDUAL_BRIDGE_SCRIPT` 调用 bridge。
- Produces:
  - 固定 OAP 包：app name `sideview_dual`；application UUID `79443fa3-f8e5-4715-b0ab-ff33e72f8ca3`；entry point UUID `da939832-d6f2-42d4-82b2-1330f9dce687`；stringBundle UUID `c97c5baa-ecae-4863-957e-4727a0d09f31`；resourceBundle UUID `4d8912af-65d8-43d9-a9e4-4d00d09ba751`；entry name `SIDEDUAL_ENTRY`；默认语言 `en_US`。
  - `createControlClient(options) -> EventEmitter client`，提供 `start()`、`close()`、`status()`、`show(perspective)`、`hide()`、`configure(config)`、`snapshot()`；使用 UTF-8 JSON Lines，断线后重连并上报 `unavailable`。
  - `createBridgeSupervisor(options) -> { start(), stop(), snapshot() }`；通过 `process.execPath` 启动 `bridge/main.js`，失败按 `1000, 2000, 4000, 10000` ms 退避重启。
  - `createHmiText(options) -> { set(component, row, cell, text) }`；ASCII 文本直接写入，非 ASCII 文本写入 `StringBundle` 的 256 个动态 SID 槽。
  - `createUi(options) -> { bind(), unbind(), handleAction(action), render(snapshot, bridgeStatus), snapshot() }`；`bind()` 绑定 `BTN_MGU`、`BTN_CLUSTER`、`BTN_WIDTH_MINUS/PLUS`、`BTN_X_MINUS/PLUS`、`BTN_Y_MINUS/PLUS`、`BTN_RADIUS_MINUS/PLUS`、`BTN_SAVE`、`BTN_RESET`；`render()` 更新 `MAIN_STATUS` 与 `BTN_MGU`、`BTN_CLUSTER` 文本；`MAIN_TITLE` 在 `uiDescription.json` 中静态引用 `SID_SIDEDUAL_MAIN_TITLE`，不在运行时绑定；不直接调用摄像头或显示协议。
  - `createOapPlatform(options) -> { init(), cameraProxy, lightProxy, getCameraState(), shutdown(), snapshot() }`；封装 `OnlineApp`、`someip`、`ICAM2Proxy` 与 `de.bmw.body.Light`，不引入 `Vehicle2`、`cameraProxyState`、`streamInfo`。
  - `createRuntime(options) -> { start(), stop(), tick(), attachUi(), saveConfig(), applyConfig(), snapshot() }`；按顺序执行冲突检测、平台初始化、bridge 启动、控制通道连接、转向灯订阅、UI 绑定与 100 ms 主循环。
  - `app.js`：`APPLICATION_FILE`、`START_REASONS=['ENTRY_POINT','BOOKMARK','LUM']`、`WAIT_ATTEMPTS=150`、`WAIT_MS=100`、`loadEntryUuids(file)`、`startApp(options)`、`main()`。

- [ ] **Step 1: 写 8 个失败的测试**

`tests/oap-package.test.js`：

```javascript
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PACKAGE = path.join(ROOT, 'app', 'package');

function readJson(relative) {
    return JSON.parse(fs.readFileSync(path.join(PACKAGE, relative), 'utf8'));
}

function readText(relative) {
    return fs.readFileSync(path.join(PACKAGE, relative), 'utf8');
}

function staticSids() {
    return [
        'SID_SIDEDUAL_TITLE',
        'SID_SIDEDUAL_MAIN_TITLE',
        'SID_SIDEDUAL_STATUS',
        'SID_SIDEDUAL_BTN_MGU',
        'SID_SIDEDUAL_BTN_CLUSTER',
        'SID_SIDEDUAL_BTN_WIDTH_MINUS',
        'SID_SIDEDUAL_BTN_WIDTH_PLUS',
        'SID_SIDEDUAL_BTN_X_MINUS',
        'SID_SIDEDUAL_BTN_X_PLUS',
        'SID_SIDEDUAL_BTN_Y_MINUS',
        'SID_SIDEDUAL_BTN_Y_PLUS',
        'SID_SIDEDUAL_BTN_RADIUS_MINUS',
        'SID_SIDEDUAL_BTN_RADIUS_PLUS',
        'SID_SIDEDUAL_BTN_SAVE',
        'SID_SIDEDUAL_BTN_RESET'
    ];
}

function stateSids() {
    return [
        'SID_SIDEDUAL_STATE_TURNVIEW_CONFLICT',
        'SID_SIDEDUAL_STATE_MGU_UNAVAILABLE',
        'SID_SIDEDUAL_STATE_CLUSTER_UNAVAILABLE',
        'SID_SIDEDUAL_STATE_CLUSTER_NO_SLOT',
        'SID_SIDEDUAL_STATE_FRAME_STALE',
        'SID_SIDEDUAL_STATE_WARMING',
        'SID_SIDEDUAL_STATE_HAZARD',
        'SID_SIDEDUAL_STATE_LEFT',
        'SID_SIDEDUAL_STATE_RIGHT',
        'SID_SIDEDUAL_STATE_OFF'
    ];
}

module.exports = async function run() {
    const required = [
        'package.json',
        'manifest.json',
        'permissions.json',
        'rhmiData/application.json',
        'rhmiData/uiDescriptions/ID7/application.xml',
        'rhmiData/uiDescriptions/ID7/uiDescription.json',
        'rhmiData/variantGroups/Common/texts/en_US.json',
        'rhmiData/variantGroups/Common/texts/zh_CN.json',
        'javascript/app.js'
    ];
    required.forEach(function (file) {
        assert.strictEqual(fs.existsSync(path.join(PACKAGE, file)), true, 'missing ' + file);
    });

    const pkg = readJson('package.json');
    assert.strictEqual(pkg.name, 'sideview_dual');
    assert.strictEqual(pkg.main, 'javascript/app.js');
    assert.strictEqual(pkg.license, 'MIT');
    assert.strictEqual(pkg.engines.node, '>=8.7.0');

    const manifest = readJson('manifest.json');
    const manifestText = JSON.stringify(manifest);
    assert.strictEqual(manifestText.indexOf('Vehicle2'), -1);
    assert.strictEqual(manifestText.indexOf('cameraProxyState'), -1);
    assert.strictEqual(manifestText.indexOf('streamInfo'), -1);
    const icam = manifest.proxies['de.bmw.infotainment.video.cameraproxy.ICAM2Proxy'];
    assert.ok(icam);
    assert.strictEqual(icam.instances, '1');
    assert.strictEqual(icam.attributes.currentState, 'rs');
    assert.strictEqual(icam.methods.indexOf('clientAttach') >= 0, true);
    assert.strictEqual(icam.methods.indexOf('changeState') >= 0, true);
    assert.strictEqual(icam.methods.indexOf('clientDetach') >= 0, true);
    const light = manifest.proxies['de.bmw.body.Light'];
    assert.ok(light);
    assert.strictEqual(light.instances, '1');
    assert.strictEqual(light.attributes.StatusFunctionsIndicators, 's');
    assert.strictEqual(light.attributes.StatusFunctionsIndicators2, 's');

    const application = readJson('rhmiData/application.json');
    assert.strictEqual(application.application.uuid, '79443fa3-f8e5-4715-b0ab-ff33e72f8ca3');
    assert.strictEqual(application.application.name, 'sideview_dual');
    assert.strictEqual(application.application.defaultLanguage, 'en_US');
    assert.strictEqual(application.application.stringBundleUuid, 'c97c5baa-ecae-4863-957e-4727a0d09f31');
    assert.strictEqual(application.application.resourceBundleUuid, '4d8912af-65d8-43d9-a9e4-4d00d09ba751');
    assert.strictEqual(application.application.entryPoints.length, 1);
    const entry = application.application.entryPoints[0];
    assert.strictEqual(entry.name, 'SIDEDUAL_ENTRY');
    assert.strictEqual(entry.uuid, 'da939832-d6f2-42d4-82b2-1330f9dce687');
    assert.strictEqual(entry.textId, 'SID_SIDEDUAL_TITLE');

    const permissions = readJson('permissions.json');
    assert.strictEqual(permissions.masterAccessTable.length, 15);
    assert.strictEqual(permissions.masterRegistrationTable.length, 1);
    ['mediatorAccessTable', 'ownerAccessTable', 'mediatorRegistrationTable',
        'ownerRegistrationTable', 'domainRoleTable'].forEach(function (key) {
        assert.deepStrictEqual(permissions[key], []);
    });

    const xml = readText('rhmiData/uiDescriptions/ID7/application.xml');
    assert.ok(xml.indexOf('id="1"') >= 0);
    assert.ok(xml.indexOf('name="MAIN"') >= 0);
    [2, 5, 6, 7, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22].forEach(function (id) {
        assert.ok(xml.indexOf('id="' + id + '"') >= 0, 'missing xml component ' + id);
    });

    const ui = readJson('rhmiData/uiDescriptions/ID7/uiDescription.json');
    const main = ui.containers['1'];
    assert.strictEqual(main.name, 'MAIN');
    const components = main.components;
    const expectedNames = {
        '2': 'MAIN_STATUS',
        '7': 'MAIN_TITLE',
        '5': 'BTN_MGU',
        '6': 'BTN_CLUSTER',
        '13': 'BTN_WIDTH_MINUS',
        '14': 'BTN_WIDTH_PLUS',
        '15': 'BTN_X_MINUS',
        '16': 'BTN_X_PLUS',
        '17': 'BTN_Y_MINUS',
        '18': 'BTN_Y_PLUS',
        '19': 'BTN_RADIUS_MINUS',
        '20': 'BTN_RADIUS_PLUS',
        '21': 'BTN_SAVE',
        '22': 'BTN_RESET'
    };
    Object.keys(expectedNames).forEach(function (id) {
        assert.ok(components[id], 'missing component ' + id);
        assert.strictEqual(components[id].name, expectedNames[id]);
    });

    const staticIds = staticSids();
    const stateIds = stateSids();
    ['en_US.json', 'zh_CN.json'].forEach(function (name) {
        const strings = readJson('rhmiData/variantGroups/Common/texts/' + name);
        staticIds.concat(stateIds).forEach(function (sid) {
            assert.strictEqual(typeof strings[sid], 'string', name + ' missing ' + sid);
            assert.ok(strings[sid].length > 0, name + ' empty ' + sid);
        });
        const dynamic = Object.keys(strings).filter(function (key) {
            return /^SID_CN_DYNAMIC_\d{4}$/.test(key);
        });
        assert.strictEqual(dynamic.length, 256, name + ' must have 256 dynamic slots');
        assert.strictEqual(strings.SID_CN_DYNAMIC_0000, '');
        assert.strictEqual(strings.SID_CN_DYNAMIC_0255, '');
        assert.strictEqual(Object.prototype.hasOwnProperty.call(strings, 'SID_CN_DYNAMIC_0256'), false);
    });
};
```

`tests/control-client.test.js`：

```javascript
'use strict';
const assert = require('assert');
const EventEmitter = require('events').EventEmitter;
const control = require('../app/package/javascript/control-client');

function createFakeSocket() {
    const socket = new EventEmitter();
    socket.writes = [];
    socket.destroyed = false;
    socket.write = function (data) {
        socket.writes.push(String(data));
        return true;
    };
    socket.destroy = function () {
        if (socket.destroyed) return;
        socket.destroyed = true;
        socket.emit('close');
    };
    return socket;
}

function createScheduler() {
    let nextId = 1;
    const timers = {};
    return {
        setTimeout: function (fn, ms) {
            const id = nextId++;
            timers[id] = { fn: fn, ms: ms, active: true };
            return id;
        },
        clearTimeout: function (id) {
            if (timers[id]) timers[id].active = false;
        },
        run: function (id) {
            const timer = timers[id];
            if (!timer || !timer.active) throw new Error('timer is not active: ' + id);
            timer.active = false;
            timer.fn();
        },
        active: function () {
            return Object.keys(timers).filter(function (id) {
                return timers[id].active;
            }).map(function (id) {
                return { id: Number(id), ms: timers[id].ms, fn: timers[id].fn };
            });
        }
    };
}

async function expectReject(promise, code) {
    let error = null;
    try {
        await promise;
    } catch (err) {
        error = err;
    }
    assert.ok(error, 'expected rejection ' + code);
    assert.strictEqual(error.code, code);
    return error;
}

module.exports = async function run() {
    const sockets = [];
    const scheduler = createScheduler();
    const client = control.createControlClient({
        socketPath: '/tmp/sideview-test.sock',
        createConnection: function () {
            const socket = createFakeSocket();
            sockets.push(socket);
            return socket;
        },
        setTimeout: scheduler.setTimeout,
        clearTimeout: scheduler.clearTimeout,
        requestTimeoutMs: 5000,
        reconnectMs: 500
    });

    const events = [];
    client.on('ready', function (info) { events.push(['ready', info]); });
    client.on('unavailable', function (info) { events.push(['unavailable', info]); });
    client.on('event', function (message) { events.push(['event', message]); });

    await expectReject(client.status(), 'control_unavailable');
    assert.strictEqual(sockets.length, 0);

    client.start();
    assert.strictEqual(sockets.length, 1);
    sockets[0].emit('connect');
    assert.strictEqual(events[0][0], 'ready');
    assert.strictEqual(events[0][1].socketPath, '/tmp/sideview-test.sock');

    const first = client.status();
    const second = client.show(3);
    assert.strictEqual(sockets[0].writes.length, 1);
    assert.deepStrictEqual(JSON.parse(sockets[0].writes[0]), { cmd: 'status' });

    sockets[0].emit('data', Buffer.from('{"ok":true,"sta'));
    sockets[0].emit('data', Buffer.from('tus":{"visible":false}}\n'));
    assert.deepStrictEqual(await first, { visible: false });
    assert.strictEqual(sockets[0].writes.length, 2);
    assert.deepStrictEqual(JSON.parse(sockets[0].writes[1]), { cmd: 'show', perspective: 3 });

    sockets[0].emit('data', Buffer.from(
        '{"ok":true,"status":{"visible":true}}\n' +
        '{"event":"frame_stale","code":"frame_stale"}\n'
    ));
    assert.deepStrictEqual(await second, { visible: true });
    assert.strictEqual(events[events.length - 1][0], 'event');
    assert.strictEqual(events[events.length - 1][1].code, 'frame_stale');

    const failed = client.hide();
    sockets[0].emit('data', Buffer.from(
        '{"ok":false,"error":"not_ready","message":"bridge not ready"}\n'
    ));
    const failedError = await expectReject(failed, 'not_ready');
    assert.strictEqual(failedError.message, 'bridge not ready');

    const inFlight = client.status();
    const queued = client.show(4);
    const unavailableBefore = events.filter(function (item) {
        return item[0] === 'unavailable';
    }).length;
    const socketError = new Error('connection reset');
    socketError.code = 'ECONNRESET';
    sockets[0].emit('error', socketError);
    sockets[0].emit('close');
    const firstDown = await expectReject(inFlight, 'control_unavailable');
    const secondDown = await expectReject(queued, 'control_unavailable');
    assert.strictEqual(firstDown.message, 'ECONNRESET');
    assert.strictEqual(secondDown.message, 'ECONNRESET');
    const unavailableAfter = events.filter(function (item) {
        return item[0] === 'unavailable';
    }).length;
    assert.strictEqual(unavailableAfter, unavailableBefore + 1);
    assert.strictEqual(client.snapshot().connected, false);
    assert.strictEqual(client.snapshot().reconnects, 1);
    assert.strictEqual(client.snapshot().queued, 0);

    const reconnectTimers = scheduler.active().filter(function (timer) {
        return timer.ms === 500;
    });
    assert.strictEqual(reconnectTimers.length, 1);
    scheduler.run(reconnectTimers[0].id);
    assert.strictEqual(sockets.length, 2);
    sockets[1].emit('connect');
    assert.strictEqual(client.snapshot().connected, true);
    assert.strictEqual(client.snapshot().reconnects, 1);
    assert.strictEqual(events[events.length - 1][0], 'ready');

    const timedOut = client.status();
    const requestTimers = scheduler.active().filter(function (timer) {
        return timer.ms === 5000;
    });
    assert.strictEqual(requestTimers.length, 1);
    scheduler.run(requestTimers[0].id);
    await expectReject(timedOut, 'control_timeout');
    assert.strictEqual(sockets[1].destroyed, true);
    assert.strictEqual(client.snapshot().connected, false);

    const reconnectAfterTimeout = scheduler.active().filter(function (timer) {
        return timer.ms === 500;
    });
    assert.strictEqual(reconnectAfterTimeout.length, 1);
    scheduler.run(reconnectAfterTimeout[0].id);
    assert.strictEqual(sockets.length, 3);
    sockets[2].emit('connect');

    const queuedBeforeClose = client.status();
    const queuedBehind = client.hide();
    client.close();
    await expectReject(queuedBeforeClose, 'control_client_closed');
    await expectReject(queuedBehind, 'control_client_closed');
    await expectReject(client.status(), 'control_client_closed');
    assert.strictEqual(sockets[2].destroyed, true);
    assert.strictEqual(client.snapshot().closed, true);
};
```

`tests/bridge-supervisor.test.js`：

```javascript
'use strict';
const assert = require('assert');
const EventEmitter = require('events').EventEmitter;
const supervisorModule = require('../app/package/javascript/bridge-supervisor');

function createScheduler() {
    let nextId = 1;
    const timers = {};
    return {
        setTimeout: function (fn, ms) {
            const id = nextId++;
            timers[id] = { fn: fn, ms: ms, active: true };
            return id;
        },
        clearTimeout: function (id) {
            if (timers[id]) timers[id].active = false;
        },
        run: function (id) {
            const timer = timers[id];
            if (!timer || !timer.active) throw new Error('timer is not active: ' + id);
            timer.active = false;
            timer.fn();
        },
        active: function () {
            return Object.keys(timers).filter(function (id) {
                return timers[id].active;
            }).map(function (id) {
                return { id: Number(id), ms: timers[id].ms };
            });
        }
    };
}

function createChild(pid) {
    const child = new EventEmitter();
    child.pid = pid;
    child.kills = [];
    child.kill = function (signal) {
        child.kills.push(signal);
        return true;
    };
    return child;
}

module.exports = async function run() {
    const scheduler = createScheduler();
    const children = [];
    const spawns = [];
    let nextPid = 100;
    const supervisor = supervisorModule.createBridgeSupervisor({
        bridgeScript: '/opt/sideview-dual/bridge/main.js',
        paths: {
            controlSocket: '/run/sideview-dual/control.sock',
            receiverSocket: '/run/sideview-dual/ctl.sock',
            ringPath: '/dev/shm/mgu-video-sideview-dual',
            clusterSocket: '/dev/shm/cluster-render/render.sock',
            dataDir: '/var/opt/sideview-dual/data',
            pollMs: 75,
            mguSocket: '/run/mgu-render/render.sock'
        },
        env: { EXISTING: 'keep' },
        spawn: function (command, args, options) {
            nextPid += 1;
            const child = createChild(nextPid);
            children.push(child);
            spawns.push({ command: command, args: args, options: options });
            return child;
        },
        setTimeout: scheduler.setTimeout,
        clearTimeout: scheduler.clearTimeout
    });

    supervisor.start();
    supervisor.start();
    assert.strictEqual(spawns.length, 1);
    assert.strictEqual(spawns[0].command, process.execPath);
    assert.deepStrictEqual(spawns[0].args, ['/opt/sideview-dual/bridge/main.js']);
    assert.strictEqual(spawns[0].options.stdio, 'ignore');
    const env = spawns[0].options.env;
    assert.strictEqual(env.EXISTING, 'keep');
    assert.strictEqual(env.SIDEDUAL_CONTROL_SOCKET, '/run/sideview-dual/control.sock');
    assert.strictEqual(env.SIDEDUAL_RECEIVER_SOCKET, '/run/sideview-dual/ctl.sock');
    assert.strictEqual(env.SIDEDUAL_RING_PATH, '/dev/shm/mgu-video-sideview-dual');
    assert.strictEqual(env.SIDEDUAL_CLUSTER_SOCKET, '/dev/shm/cluster-render/render.sock');
    assert.strictEqual(env.SIDEDUAL_DATA_DIR, '/var/opt/sideview-dual/data');
    assert.strictEqual(env.SIDEDUAL_POLL_MS, '75');
    assert.strictEqual(env.MGU_RENDER_SOCKET, '/run/mgu-render/render.sock');

    let snap = supervisor.snapshot();
    assert.strictEqual(snap.started, true);
    assert.strictEqual(snap.running, true);
    assert.strictEqual(snap.pid, 101);
    assert.strictEqual(snap.spawnCount, 1);
    assert.strictEqual(snap.failures, 0);
    assert.strictEqual(snap.lastError, null);
    assert.strictEqual(snap.restartScheduled, false);

    const expectedDelays = [1000, 2000, 4000, 10000, 10000];
    for (let i = 0; i < expectedDelays.length; i += 1) {
        children[i].emit('exit', 1, null);
        snap = supervisor.snapshot();
        assert.strictEqual(snap.running, false);
        assert.strictEqual(snap.failures, i + 1);
        assert.strictEqual(snap.lastError, 'exit 1');
        assert.strictEqual(snap.restartScheduled, true);
        const timers = scheduler.active();
        assert.strictEqual(timers.length, 1);
        assert.strictEqual(timers[0].ms, expectedDelays[i]);
        scheduler.run(timers[0].id);
        assert.strictEqual(spawns.length, i + 2);
    }

    assert.strictEqual(supervisor.snapshot().spawnCount, 6);
    children[5].emit('error', new Error('spawn failed later'));
    snap = supervisor.snapshot();
    assert.strictEqual(snap.running, false);
    assert.strictEqual(snap.failures, 6);
    assert.strictEqual(snap.lastError, 'spawn failed later');
    assert.strictEqual(scheduler.active().length, 1);
    assert.strictEqual(scheduler.active()[0].ms, 10000);

    supervisor.stop();
    assert.strictEqual(supervisor.snapshot().started, false);
    assert.strictEqual(supervisor.snapshot().restartScheduled, false);
    assert.strictEqual(scheduler.active().length, 0);

    supervisor.start();
    assert.strictEqual(supervisor.snapshot().started, true);
    assert.strictEqual(supervisor.snapshot().failures, 0);
    assert.strictEqual(supervisor.snapshot().spawnCount, 7);
    const activeChild = children[6];
    supervisor.stop();
    assert.deepStrictEqual(activeChild.kills, ['SIGTERM']);
    assert.strictEqual(supervisor.snapshot().running, false);
};
```

`tests/hmi-text.test.js`：

```javascript
'use strict';
const assert = require('assert');
const hmiTextModule = require('../app/package/javascript/hmi-text');

async function expectReject(promise, code) {
    let error = null;
    try {
        await promise;
    } catch (err) {
        error = err;
    }
    assert.ok(error, 'expected rejection ' + code);
    assert.strictEqual(error.code, code);
    return error;
}

function createComponent() {
    const calls = [];
    const strings = [];
    const bundle = {
        setStrings: function (values) {
            strings.push(values);
            return Promise.resolve();
        }
    };
    return {
        calls: calls,
        strings: strings,
        setValue: function (row, cell, value, kind) {
            calls.push({ row: row, cell: cell, value: value, kind: kind });
            return Promise.resolve();
        },
        getStringBundle: function () { return bundle; }
    };
}

module.exports = async function run() {
    assert.strictEqual(hmiTextModule.SLOT_COUNT, 256);
    assert.strictEqual(hmiTextModule.slotId(0), 'SID_CN_DYNAMIC_0000');
    assert.strictEqual(hmiTextModule.slotId(255), 'SID_CN_DYNAMIC_0255');

    const text = hmiTextModule.createHmiText();
    const componentA = createComponent();
    const componentB = createComponent();

    await text.set(componentA, 2, 3, 'Left Side View');
    assert.deepStrictEqual(componentA.calls[0], {
        row: 2,
        cell: 3,
        value: 'Left Side View',
        kind: 'Text'
    });
    assert.strictEqual(componentA.strings.length, 0);

    await text.set(componentA, 2, 3, '左转向：左侧视图');
    assert.strictEqual(componentA.strings.length, 1);
    assert.deepStrictEqual(componentA.strings[0], {
        SID_CN_DYNAMIC_0000: '左转向：左侧视图'
    });
    assert.deepStrictEqual(componentA.calls[1], {
        row: 2,
        cell: 3,
        value: 'SID_CN_DYNAMIC_0000',
        kind: 'StringId'
    });

    await text.set(componentA, 2, 3, '右转向：右侧视图');
    assert.strictEqual(componentA.strings.length, 2);
    assert.deepStrictEqual(componentA.strings[1], {
        SID_CN_DYNAMIC_0000: '右转向：右侧视图'
    });
    assert.strictEqual(componentA.calls[2].value, 'SID_CN_DYNAMIC_0000');

    await text.set(componentA, 4, 0, '车机屏不可用');
    assert.strictEqual(componentA.calls[3].value, 'SID_CN_DYNAMIC_0001');

    await text.set(componentB, 0, 0, '仪表屏不可用');
    assert.strictEqual(componentB.calls[0].value, 'SID_CN_DYNAMIC_0002');
    assert.deepStrictEqual(componentB.strings[0], {
        SID_CN_DYNAMIC_0002: '仪表屏不可用'
    });

    const limited = hmiTextModule.createHmiText({ maxSlots: 2 });
    const limitedComponent = createComponent();
    await limited.set(limitedComponent, 0, 0, '第一');
    await limited.set(limitedComponent, 0, 1, '第二');
    await expectReject(limited.set(limitedComponent, 0, 2, '第三'), 'text_slots_exhausted');
    assert.strictEqual(limitedComponent.calls.length, 2);
};
```

`tests/ui.test.js`：

```javascript
'use strict';
const assert = require('assert');
const configModule = require('../app/package/javascript/config');
const uiModule = require('../app/package/javascript/ui');

function createHarness(options) {
    const opts = options || {};
    const components = {};
    const texts = [];
    const componentNames = [
        'MAIN_STATUS',
        'BTN_MGU',
        'BTN_CLUSTER',
        'BTN_WIDTH_MINUS',
        'BTN_WIDTH_PLUS',
        'BTN_X_MINUS',
        'BTN_X_PLUS',
        'BTN_Y_MINUS',
        'BTN_Y_PLUS',
        'BTN_RADIUS_MINUS',
        'BTN_RADIUS_PLUS',
        'BTN_SAVE',
        'BTN_RESET'
    ];
    componentNames.forEach(function (name) {
        const handlers = {};
        const component = {
            name: name,
            handlers: handlers,
            on: function (event, handler) {
                handlers[event] = handler;
            },
            off: function (event, handler) {
                if (handlers[event] === handler) delete handlers[event];
            },
            setValue: function (row, cell, value, kind) {
                texts.push({ name: name, row: row, cell: cell, value: value, kind: kind });
                return Promise.resolve();
            }
        };
        components[name] = component;
    });
    const hmiText = {
        set: function (component, row, cell, text) {
            return component.setValue(row, cell, text, 'Text');
        }
    };
    const ui = uiModule.createUi({
        components: components,
        hmiText: hmiText,
        locale: opts.locale || 'en_US',
        initialConfig: opts.initialConfig || configModule.DEFAULT_CONFIG,
        saveConfig: opts.saveConfig,
        onConfigChange: opts.onConfigChange
    });
    return { components: components, texts: texts, ui: ui };
}

function writeFor(texts, name) {
    return texts.filter(function (item) { return item.name === name; });
}

module.exports = async function run() {
    const renderHarness = createHarness({ locale: 'en_US' });
    const rendered = await renderHarness.ui.render({
        state: 'ACTIVE',
        perspective: 3,
        config: configModule.DEFAULT_CONFIG,
        indicator: { reason: 'active', perspective: 3 }
    }, { visible: true, frame: { ok: true } });
    assert.strictEqual(rendered.statusKey, 'left');
    assert.strictEqual(writeFor(renderHarness.texts, 'MAIN_STATUS')[0].value, 'Left side view');
    assert.strictEqual(writeFor(renderHarness.texts, 'BTN_MGU')[0].value, 'MGU: on');
    assert.strictEqual(writeFor(renderHarness.texts, 'BTN_CLUSTER')[0].value, 'Cluster: on');

    const baseConfig = { mgu: { enabled: true }, cluster: { enabled: true } };
    assert.strictEqual(uiModule.deriveStatus({
        error: 'turnview_conflict',
        state: 'PREWARM',
        perspective: 3,
        config: baseConfig,
        indicator: { reason: 'hazard' }
    }, {
        lastEvent: { code: 'mgu_unavailable' },
        mgu: { ready: false },
        cluster: { ready: false, error: 'too many video buffers' },
        visible: true,
        frame: { ok: false },
        awaitingFreshFrame: true
    }), 'turnview_conflict');

    assert.strictEqual(uiModule.deriveStatus({
        error: 'mgu_unavailable',
        state: 'PREWARM',
        perspective: 3,
        config: baseConfig,
        indicator: { reason: 'hazard' }
    }, {
        lastEvent: { code: 'cluster_no_slot' },
        mgu: { ready: false },
        cluster: { ready: false, error: 'too many video buffers' },
        visible: true,
        frame: { ok: false },
        awaitingFreshFrame: true
    }), 'mgu_unavailable');

    assert.strictEqual(uiModule.deriveStatus({
        state: 'PREWARM',
        perspective: 3,
        config: baseConfig,
        indicator: { reason: 'hazard' }
    }, {
        lastEvent: { code: 'cluster_no_slot' },
        cluster: { ready: false, error: 'too many video buffers' },
        visible: true,
        frame: { ok: false },
        awaitingFreshFrame: true
    }), 'cluster_no_slot');

    assert.strictEqual(uiModule.deriveStatus({
        error: 'cluster_unavailable',
        state: 'PREWARM',
        perspective: 3,
        config: baseConfig,
        indicator: { reason: 'hazard' }
    }, {
        lastEvent: { code: 'cluster_unavailable' },
        cluster: { ready: false },
        visible: true,
        frame: { ok: false },
        awaitingFreshFrame: true
    }), 'cluster_unavailable');

    assert.strictEqual(uiModule.deriveStatus({
        error: 'frame_stale',
        state: 'PREWARM',
        perspective: 3,
        config: baseConfig,
        indicator: { reason: 'hazard' }
    }, {
        visible: true,
        frame: { ok: false },
        awaitingFreshFrame: true
    }), 'frame_stale');

    assert.strictEqual(uiModule.deriveStatus({
        state: 'PREWARM',
        perspective: 3,
        config: baseConfig,
        indicator: { reason: 'hazard' }
    }, {
        visible: false,
        frame: { ok: true },
        awaitingFreshFrame: true
    }), 'warming');

    assert.strictEqual(uiModule.deriveStatus({
        state: 'ACTIVE',
        perspective: 3,
        config: baseConfig,
        indicator: { reason: 'hazard' }
    }, {
        visible: true,
        frame: { ok: true }
    }), 'hazard');

    assert.strictEqual(uiModule.deriveStatus({
        state: 'ACTIVE',
        perspective: 3,
        config: baseConfig,
        indicator: { reason: 'active' }
    }, {
        visible: true,
        frame: { ok: true }
    }), 'left');

    assert.strictEqual(uiModule.deriveStatus({
        state: 'ACTIVE',
        perspective: 4,
        config: baseConfig,
        indicator: { reason: 'active' }
    }, {
        visible: true,
        frame: { ok: true }
    }), 'right');

    assert.strictEqual(uiModule.deriveStatus({
        state: 'DISABLED',
        perspective: null,
        config: baseConfig,
        indicator: { reason: 'off' }
    }, {}), 'off');

    assert.strictEqual(uiModule.deriveStatus({
        state: 'ACTIVE',
        perspective: 4,
        config: baseConfig,
        indicator: { reason: 'active' }
    }, {
        cluster: { ready: false, error: 'too many video buffers' }
    }), 'cluster_no_slot');

    const actions = createHarness({ locale: 'en_US' });
    await actions.ui.handleAction({ name: 'BTN_WIDTH_PLUS' });
    assert.strictEqual(actions.ui.snapshot().config.mgu.w, 680);
    assert.strictEqual(actions.ui.snapshot().config.mgu.h, 255);
    await actions.ui.handleAction('BTN_WIDTH_MINUS');
    assert.strictEqual(actions.ui.snapshot().config.mgu.w, 640);
    await actions.ui.handleAction('BTN_X_PLUS');
    assert.strictEqual(actions.ui.snapshot().config.mgu.x, 680);
    await actions.ui.handleAction('BTN_X_MINUS');
    assert.strictEqual(actions.ui.snapshot().config.mgu.x, 640);
    await actions.ui.handleAction('BTN_Y_PLUS');
    assert.strictEqual(actions.ui.snapshot().config.mgu.y, 472);
    await actions.ui.handleAction('BTN_Y_MINUS');
    assert.strictEqual(actions.ui.snapshot().config.mgu.y, 432);
    await actions.ui.handleAction('BTN_RADIUS_PLUS');
    assert.strictEqual(actions.ui.snapshot().config.mgu.radius, 20);
    await actions.ui.handleAction('BTN_RADIUS_MINUS');
    assert.strictEqual(actions.ui.snapshot().config.mgu.radius, 16);
    await actions.ui.handleAction('BTN_MGU');
    assert.strictEqual(actions.ui.snapshot().config.mgu.enabled, false);
    await actions.ui.handleAction('BTN_CLUSTER');
    assert.strictEqual(actions.ui.snapshot().config.cluster.enabled, false);
    await actions.ui.handleAction('BTN_RESET');
    assert.deepStrictEqual(actions.ui.snapshot().config, configModule.DEFAULT_CONFIG);

    const order = [];
    const ordered = createHarness({
        onConfigChange: function (next) {
            order.push('change:' + next.mgu.w);
        },
        saveConfig: function (next) {
            order.push('save:' + next.mgu.w);
            return Promise.resolve();
        }
    });
    await ordered.ui.handleAction('BTN_WIDTH_PLUS');
    assert.deepStrictEqual(order, ['change:680', 'save:680']);

    const failing = createHarness({
        saveConfig: function () {
            return Promise.reject(new Error('disk full'));
        }
    });
    await failing.ui.handleAction('BTN_WIDTH_PLUS');
    assert.strictEqual(failing.ui.snapshot().lastError, 'disk full');

    const bound = createHarness({ locale: 'en_US' });
    assert.strictEqual(bound.ui.bind(), bound.ui);
    assert.strictEqual(bound.ui.snapshot().bound, uiModule.BUTTON_NAMES.length);
    await bound.components.BTN_MGU.handlers.action();
    assert.strictEqual(bound.ui.snapshot().config.mgu.enabled, false);
    assert.strictEqual(bound.ui.snapshot().bound, uiModule.BUTTON_NAMES.length);
    bound.ui.unbind();
    assert.strictEqual(bound.ui.snapshot().bound, 0);
    assert.strictEqual(bound.components.BTN_MGU.handlers.action, undefined);

    const chinese = createHarness({ locale: 'zh_CN' });
    await chinese.ui.render({
        state: 'ACTIVE',
        perspective: 3,
        config: configModule.DEFAULT_CONFIG,
        indicator: { reason: 'active' }
    }, { visible: true, frame: { ok: true } });
    assert.strictEqual(writeFor(chinese.texts, 'MAIN_STATUS')[0].value, '左转向：左侧视图');
    assert.strictEqual(writeFor(chinese.texts, 'BTN_MGU')[0].value, '车机屏：开');
};
```

`tests/platform-oap.test.js`：

```javascript
'use strict';
const assert = require('assert');
const path = require('path');
const platformModule = require('../app/package/javascript/platform/oap');

const CAMERA_FILE = 'de_bmw_infotainment_video_cameraproxy_ICAM2Proxy.json';
const LIGHT_FILE = 'de_bmw_body_Light.json';

function createFakeFs(files) {
    return {
        existsSync: function (file) {
            return Object.prototype.hasOwnProperty.call(files, file);
        },
        readFileSync: function (file) {
            if (!Object.prototype.hasOwnProperty.call(files, file)) {
                throw new Error('missing file ' + file);
            }
            return files[file];
        }
    };
}

function createProxy(kind, state) {
    const calls = {
        init: 0,
        shutdown: 0,
        subscribe: [],
        getValue: [],
        clientAttach: [],
        changeState: [],
        clientDetach: []
    };
    const proxy = {
        kind: kind,
        calls: calls,
        init: function () {
            calls.init += 1;
            return Promise.resolve();
        },
        shutdown: function () {
            calls.shutdown += 1;
            if (state.failShutdown) return Promise.reject(new Error(kind + ' shutdown failed'));
            return Promise.resolve();
        },
        subscribe: function (args) {
            calls.subscribe.push(args);
            if (kind === 'camera' && args.name === 'currentState' && args.onReceive) {
                state.cameraReceive = args.onReceive;
            }
            return Promise.resolve();
        },
        getValue: function (name, timeout) {
            calls.getValue.push([name, timeout]);
            if (kind === 'camera' && name === 'currentState') {
                return Promise.resolve(state.cameraValue);
            }
            if (kind === 'light' && name === 'StatusFunctionsIndicators') {
                return Promise.resolve(11);
            }
            return Promise.resolve(22);
        },
        clientAttach: function (args) {
            calls.clientAttach.push(args);
            if (state.failNamed && args && typeof args.type === 'string') {
                return Promise.reject(new Error('named attach unsupported'));
            }
            return Promise.resolve(state.cookie);
        },
        changeState: function (args) {
            calls.changeState.push(args);
            if (state.failNamed && args && args.desiredState &&
                typeof args.desiredState.application === 'string') {
                return Promise.reject(new Error('named state unsupported'));
            }
            return Promise.resolve();
        },
        clientDetach: function (args) {
            calls.clientDetach.push(args);
            return Promise.resolve();
        }
    };
    return proxy;
}

function createPlatform(options) {
    const opts = options || {};
    const state = {
        cookie: opts.cookie === undefined ? 7 : opts.cookie,
        cameraValue: opts.cameraValue || {
            application: 'DR_STANDBY',
            mode: 'MODE_MOSAIK',
            perspective: 7
        },
        failNamed: !!opts.failNamed,
        failShutdown: !!opts.failShutdown
    };
    const builds = [];
    const camera = createProxy('camera', state);
    const light = createProxy('light', state);
    const warnings = [];
    const someip = {
        buildProxy: function (cfg, instance) {
            builds.push([cfg, instance]);
            if (cfg && cfg.interface === 'camera') return Promise.resolve(camera);
            if (cfg && cfg.interface === 'light') return Promise.resolve(light);
            throw new Error('unknown interface');
        }
    };
    const logger = {
        info: function () {},
        warn: function (message) { warnings.push(message); },
        error: function () {}
    };
    const platform = platformModule.createOapPlatform({
        someip: someip,
        logger: logger,
        fs: createFakeFs(opts.files || {}),
        configDirs: opts.configDirs || ['/first', '/second'],
        nativeTick: function (fn) { return Promise.resolve().then(fn); }
    });
    return {
        platform: platform,
        camera: camera,
        light: light,
        builds: builds,
        warnings: warnings,
        state: state
    };
}

module.exports = async function run() {
    assert.strictEqual(platformModule.ICAM_INTERFACE,
        'de.bmw.infotainment.video.cameraproxy.ICAM2Proxy');
    assert.strictEqual(platformModule.LIGHT_INTERFACE, 'de.bmw.body.Light');
    assert.deepStrictEqual(platformModule.WIRE_VALUES, {
        CLIENT_INDIRECT: 1,
        DR_ACTIVE: 51,
        DR_STANDBY: 50,
        MODE_MOSAIK: 50,
        OFF: 0
    });

    const firstDir = '/first';
    const secondDir = '/second';
    const files = {};
    files[path.join(secondDir, CAMERA_FILE)] = JSON.stringify({
        interface: 'camera',
        from: 'second'
    });
    files[path.join(firstDir, LIGHT_FILE)] = JSON.stringify({
        interface: 'light',
        from: 'first'
    });

    const harness = createPlatform({
        files: files,
        configDirs: [firstDir, secondDir],
        cameraValue: {
            currentState: {
                application: 'DR_STANDBY',
                mode: 'MODE_MOSAIK',
                perspective: 7
            }
        }
    });
    await harness.platform.init();
    await harness.platform.init();
    assert.strictEqual(harness.builds.length, 2);
    assert.deepStrictEqual(harness.builds[0], [{
        interface: 'camera',
        from: 'second'
    }, '1']);
    assert.deepStrictEqual(harness.builds[1], [{
        interface: 'light',
        from: 'first'
    }, '1']);
    assert.strictEqual(harness.camera.calls.init, 1);
    assert.strictEqual(harness.light.calls.init, 1);
    assert.strictEqual(harness.platform.snapshot().ready, true);
    assert.strictEqual(harness.platform.snapshot().camera, true);
    assert.strictEqual(harness.platform.snapshot().light, true);

    assert.strictEqual(harness.camera.calls.subscribe.length, 1);
    assert.strictEqual(harness.camera.calls.subscribe[0].name, 'currentState');
    assert.deepStrictEqual(harness.camera.calls.getValue[0], ['currentState', 3000]);
    assert.deepStrictEqual(harness.platform.getCameraState(), {
        application: 'DR_STANDBY',
        mode: 'MODE_MOSAIK',
        perspective: 7
    });
    harness.state.cameraReceive([{
        application: 'DR_ACTIVE',
        mode: 'MODE_MOSAIK',
        perspective: 3
    }]);
    assert.deepStrictEqual(harness.platform.getCameraState(), {
        application: 'DR_ACTIVE',
        mode: 'MODE_MOSAIK',
        perspective: 3
    });

    const attachResult = await harness.platform.cameraProxy.clientAttach({
        type: 'CLIENT_INDIRECT'
    });
    assert.strictEqual(attachResult, 7);
    assert.deepStrictEqual(harness.camera.calls.clientAttach[0], {
        type: 'CLIENT_INDIRECT'
    });

    harness.state.failNamed = true;
    const fallbackAttach = await harness.platform.cameraProxy.clientAttach({
        type: 'CLIENT_INDIRECT'
    });
    assert.strictEqual(fallbackAttach, 7);
    assert.deepStrictEqual(harness.camera.calls.clientAttach[1], {
        type: 'CLIENT_INDIRECT'
    });
    assert.deepStrictEqual(harness.camera.calls.clientAttach[2], { type: 1 });

    await harness.platform.cameraProxy.changeState({
        cookie: 7,
        desiredState: {
            application: 'DR_ACTIVE',
            mode: 'MODE_MOSAIK',
            perspective: 3
        }
    });
    assert.deepStrictEqual(harness.camera.calls.changeState[0], {
        cookie: 7,
        desiredState: {
            application: 'DR_ACTIVE',
            mode: 'MODE_MOSAIK',
            perspective: 3
        }
    });
    assert.deepStrictEqual(harness.camera.calls.changeState[1], {
        cookie: 7,
        desiredState: {
            application: 51,
            mode: 50,
            perspective: 3
        }
    });

    await harness.platform.cameraProxy.changeState({
        cookie: 7,
        desiredState: {
            application: 'DR_STANDBY',
            mode: 'MODE_MOSAIK'
        }
    });
    assert.deepStrictEqual(harness.camera.calls.changeState[3], {
        cookie: 7,
        desiredState: {
            application: 50,
            mode: 50,
            perspective: undefined
        }
    });

    await harness.platform.cameraProxy.clientDetach({ cookie: 7 });
    assert.deepStrictEqual(harness.camera.calls.clientDetach[0], { cookie: 7 });

    const lightListenerValues = [];
    const off = harness.platform.lightProxy.StatusFunctionsIndicators.subscribe(function (value) {
        lightListenerValues.push(value);
    });
    assert.strictEqual(harness.light.calls.subscribe.length, 1);
    assert.strictEqual(harness.light.calls.subscribe[0].name, 'StatusFunctionsIndicators');
    harness.light.calls.subscribe[0].onReceive(1);
    assert.deepStrictEqual(lightListenerValues, [1]);
    off();
    harness.light.calls.subscribe[0].onReceive(2);
    assert.deepStrictEqual(lightListenerValues, [1]);
    assert.strictEqual(await harness.platform.lightProxy.StatusFunctionsIndicators.getValue(), 11);
    assert.deepStrictEqual(harness.light.calls.getValue[0], ['StatusFunctionsIndicators', 3000]);

    harness.state.failShutdown = true;
    const shutdownResult = await harness.platform.shutdown();
    assert.strictEqual(shutdownResult, undefined);
    assert.strictEqual(harness.light.calls.shutdown, 1);
    assert.strictEqual(harness.camera.calls.shutdown, 1);
    assert.ok(harness.warnings.some(function (message) {
        return message.indexOf('camera shutdown failed') >= 0;
    }));
    assert.strictEqual(harness.platform.snapshot().ready, false);
    assert.strictEqual(harness.platform.snapshot().camera, false);
    assert.strictEqual(harness.platform.snapshot().light, false);
    assert.strictEqual(harness.platform.getCameraState(), null);

    const missing = createPlatform({ files: {}, configDirs: ['/none'] });
    let missingError = null;
    try {
        await missing.platform.init();
    } catch (err) {
        missingError = err;
    }
    assert.ok(missingError);
    assert.strictEqual(missingError.code, 'someip_config_missing');
};
```

`tests/runtime.test.js`：

```javascript
'use strict';

const assert = require('assert');
const EventEmitter = require('events').EventEmitter;
const runtimeModule = require('../app/package/javascript/runtime');
const configModule = require('../app/package/javascript/config');

function createScheduler() {
    let nextId = 1;
    const timers = {};
    return {
        setInterval: function (fn, ms) {
            const id = nextId;
            nextId += 1;
            timers[id] = { fn: fn, ms: ms, active: true };
            return id;
        },
        clearInterval: function (id) {
            if (timers[id]) timers[id].active = false;
        },
        active: function () {
            return Object.keys(timers).filter(function (id) {
                return timers[id].active;
            }).map(function (id) {
                return { id: Number(id), ms: timers[id].ms, fn: timers[id].fn };
            });
        }
    };
}

function createHarness(options) {
    const opts = options || {};
    const order = [];
    const contexts = [];
    const renders = [];
    const saved = [];
    const controllerConfigs = [];
    const scheduler = createScheduler();
    const control = new EventEmitter();
    let connected = opts.connected !== false;
    let statusResponse = opts.statusResponse || {
        visible: true,
        frame: { ok: true },
        mgu: { ready: true },
        cluster: { ready: true }
    };
    let conflicts = opts.conflicts || [];
    let cameraState = opts.cameraState || {
        application: 'DR_ACTIVE',
        mode: 'MODE_MOSAIK',
        perspective: 3
    };
    let controllerSnapshot = opts.controllerSnapshot || {
        state: 'DISABLED',
        reason: 'initial',
        perspective: null,
        error: null,
        config: configModule.DEFAULT_CONFIG,
        indicator: { reason: 'off' }
    };

    const platform = {
        init: function () {
            order.push('platform.init');
            return Promise.resolve();
        },
        getCameraState: function () {
            return cameraState;
        },
        shutdown: function () {
            order.push('platform.shutdown');
            return Promise.resolve();
        }
    };

    const indicatorAdapter = {
        start: function () {
            order.push('indicator.start');
        },
        stop: function () {
            order.push('indicator.stop');
        }
    };

    control.start = function () {
        order.push('control.start');
        return control;
    };
    control.close = function () {
        order.push('control.close');
        return control;
    };
    control.status = function () {
        order.push('control.status');
        return Promise.resolve(statusResponse);
    };
    control.snapshot = function () {
        return { connected: connected, active: true };
    };

    const bridge = {
        start: function () {
            order.push('bridge.start');
            return Promise.resolve();
        },
        stop: function () {
            order.push('bridge.stop');
            return Promise.resolve();
        },
        snapshot: function () {
            return { started: true, running: true };
        }
    };

    const controller = {
        tick: function (at) {
            order.push('controller.tick');
            if (opts.tickState) controllerSnapshot = opts.tickState;
            return Promise.resolve();
        },
        setContext: function (context) {
            order.push('controller.setContext');
            contexts.push(context);
            return Promise.resolve();
        },
        setConfig: function (config) {
            order.push('controller.setConfig');
            controllerConfigs.push(config);
            return Promise.resolve(controllerSnapshot);
        },
        stop: function () {
            order.push('controller.stop');
            return Promise.resolve();
        },
        snapshot: function () {
            return controllerSnapshot;
        }
    };

    const ui = {
        bind: function () {
            order.push('ui.bind');
            return ui;
        },
        unbind: function () {
            order.push('ui.unbind');
        },
        render: function (snapshot, bridgeStatus) {
            order.push('ui.render');
            renders.push({ snapshot: snapshot, bridgeStatus: bridgeStatus });
            return Promise.resolve();
        }
    };

    const configStore = {
        load: function () {
            return configModule.DEFAULT_CONFIG;
        },
        save: function (config) {
            saved.push(config);
            return Promise.resolve(config);
        }
    };

    const runtime = runtimeModule.createRuntime({
        paths: {
            dataDir: '/tmp/sideview-dual-runtime-test',
            pollMs: 75,
            controlSocket: '/tmp/sideview-dual-test.sock'
        },
        pollMs: 75,
        config: opts.config || configModule.DEFAULT_CONFIG,
        configStore: configStore,
        platform: platform,
        camera: {
            snapshot: function () { return { state: 'ACTIVE' }; }
        },
        indicatorAdapter: indicatorAdapter,
        controlClient: control,
        bridgeSupervisor: bridge,
        controller: controller,
        findConflicts: function () {
            order.push('findConflicts');
            return conflicts;
        },
        ui: ui,
        now: function () { return 12345; },
        setInterval: function (fn, ms) {
            order.push('setInterval');
            return scheduler.setInterval(fn, ms);
        },
        clearInterval: function (id) {
            order.push('clearInterval');
            scheduler.clearInterval(id);
        }
    });

    return {
        runtime: runtime,
        order: order,
        contexts: contexts,
        renders: renders,
        saved: saved,
        controllerConfigs: controllerConfigs,
        scheduler: scheduler,
        control: control,
        setConnected: function (value) { connected = value; },
        setStatusResponse: function (value) { statusResponse = value; },
        setConflicts: function (value) { conflicts = value; },
        setCameraState: function (value) { cameraState = value; },
        setControllerSnapshot: function (value) { controllerSnapshot = value; }
    };
}

function assertRejects(promise) {
    return promise.then(function () {
        throw new Error('expected rejection');
    }, function (err) {
        return err;
    });
}

module.exports = async function run() {
    const startHarness = createHarness();
    const started = await startHarness.runtime.start();
    assert.strictEqual(started, startHarness.runtime);
    assert.deepStrictEqual(startHarness.order, [
        'findConflicts',
        'platform.init',
        'bridge.start',
        'control.start',
        'indicator.start',
        'ui.bind',
        'controller.setContext',
        'setInterval'
    ]);
    assert.strictEqual(startHarness.scheduler.active().length, 1);
    assert.strictEqual(startHarness.scheduler.active()[0].ms, 75);
    assert.deepStrictEqual(startHarness.contexts[0], {
        cameraState: {
            application: 'DR_ACTIVE',
            mode: 'MODE_MOSAIK',
            perspective: 3
        },
        expected: { active: false, perspective: null },
        parkingActive: false,
        reverseActive: false,
        conflict: false
    });

    startHarness.order.length = 0;
    startHarness.setConflicts([{ pid: 42, name: 'turnview' }]);
    startHarness.setControllerSnapshot({
        state: 'ACTIVE',
        reason: 'showing',
        perspective: 3,
        error: null,
        config: configModule.DEFAULT_CONFIG,
        indicator: { reason: 'active' }
    });
    await startHarness.runtime.tick();
    assert.deepStrictEqual(startHarness.order, [
        'controller.tick',
        'findConflicts',
        'controller.setContext',
        'control.status',
        'ui.render'
    ]);
    assert.deepStrictEqual(startHarness.contexts[1], {
        cameraState: {
            application: 'DR_ACTIVE',
            mode: 'MODE_MOSAIK',
            perspective: 3
        },
        expected: { active: true, perspective: 3 },
        parkingActive: false,
        reverseActive: false,
        conflict: true
    });
    assert.strictEqual(startHarness.renders.length, 1);
    assert.strictEqual(startHarness.renders[0].bridgeStatus.visible, true);
    assert.strictEqual(startHarness.renders[0].snapshot.state, 'ACTIVE');

    startHarness.setConnected(false);
    startHarness.order.length = 0;
    await startHarness.runtime.tick();
    assert.deepStrictEqual(startHarness.order, [
        'controller.tick',
        'findConflicts',
        'controller.setContext',
        'ui.render'
    ]);
    assert.strictEqual(startHarness.runtime.snapshot().control.connected, false);

    const recoveryHarness = createHarness();
    await recoveryHarness.runtime.start();
    recoveryHarness.order.length = 0;
    recoveryHarness.control.emit('event', { event: 'video_restored', code: 'video_restored' });
    await recoveryHarness.runtime.tick();
    assert.strictEqual(recoveryHarness.runtime.snapshot().lastEvent, null);

    recoveryHarness.control.emit('event', { event: 'mgu_unavailable', code: 'mgu_unavailable' });
    recoveryHarness.setStatusResponse({ mgu: { ready: false } });
    await recoveryHarness.runtime.tick();
    assert.strictEqual(recoveryHarness.runtime.snapshot().lastEvent.code, 'mgu_unavailable');
    recoveryHarness.setStatusResponse({ mgu: { ready: true } });
    await recoveryHarness.runtime.tick();
    assert.strictEqual(recoveryHarness.runtime.snapshot().lastEvent, null);

    recoveryHarness.control.emit('event', { event: 'cluster_unavailable', code: 'cluster_unavailable' });
    recoveryHarness.setStatusResponse({ cluster: { connected: false } });
    await recoveryHarness.runtime.tick();
    assert.strictEqual(recoveryHarness.runtime.snapshot().lastEvent.code, 'cluster_unavailable');
    recoveryHarness.setStatusResponse({ cluster: { connected: true } });
    await recoveryHarness.runtime.tick();
    assert.strictEqual(recoveryHarness.runtime.snapshot().lastEvent, null);

    recoveryHarness.control.emit('event', { event: 'cluster_no_slot', code: 'cluster_no_slot' });
    recoveryHarness.setStatusResponse({
        cluster: { ready: true, error: 'too many video buffers' }
    });
    await recoveryHarness.runtime.tick();
    assert.strictEqual(recoveryHarness.runtime.snapshot().lastEvent.code, 'cluster_no_slot');
    recoveryHarness.setStatusResponse({ cluster: { ready: true, error: '' } });
    await recoveryHarness.runtime.tick();
    assert.strictEqual(recoveryHarness.runtime.snapshot().lastEvent, null);

    recoveryHarness.control.emit('event', { event: 'frame_stale', code: 'frame_stale' });
    recoveryHarness.setStatusResponse({ frame: { ok: false } });
    await recoveryHarness.runtime.tick();
    assert.strictEqual(recoveryHarness.runtime.snapshot().lastEvent.code, 'frame_stale');
    recoveryHarness.setStatusResponse({ frame: { ok: true } });
    await recoveryHarness.runtime.tick();
    assert.strictEqual(recoveryHarness.runtime.snapshot().lastEvent, null);

    const stopHarness = createHarness();
    await stopHarness.runtime.start();
    stopHarness.order.length = 0;
    const stopped = await stopHarness.runtime.stop();
    assert.deepStrictEqual(stopHarness.order, [
        'indicator.stop',
        'controller.stop',
        'bridge.stop',
        'control.close',
        'platform.shutdown',
        'clearInterval',
        'ui.unbind'
    ]);
    assert.strictEqual(stopHarness.scheduler.active().length, 0);
    assert.strictEqual(stopped.started, false);
    assert.strictEqual(stopped.stopped, true);

    const configHarness = createHarness();
    const savedConfig = await configHarness.runtime.saveConfig({
        mgu: { enabled: false },
        cluster: { enabled: true }
    });
    assert.strictEqual(savedConfig.mgu.enabled, false);
    assert.strictEqual(savedConfig.mgu.w, 640);
    assert.strictEqual(configHarness.saved.length, 1);
    assert.deepStrictEqual(configHarness.saved[0], savedConfig);
    assert.strictEqual(configHarness.runtime.getConfig().mgu.enabled, true);

    const applied = await configHarness.runtime.applyConfig({
        mgu: { enabled: false, w: 700 },
        cluster: { enabled: false }
    });
    assert.strictEqual(applied.state, 'DISABLED');
    assert.strictEqual(configHarness.runtime.getConfig().mgu.enabled, false);
    assert.strictEqual(configHarness.controllerConfigs.length, 1);
    assert.strictEqual(configHarness.controllerConfigs[0].mgu.w, 700);

    const invalid = await assertRejects(configHarness.runtime.applyConfig({
        mgu: { enabled: 'yes' }
    }));
    assert.strictEqual(invalid.code, 'invalid_config');
    assert.strictEqual(configHarness.controllerConfigs.length, 1);
};
```

`tests/app.test.js`：

```javascript
'use strict';

const assert = require('assert');
const EventEmitter = require('events').EventEmitter;
const fs = require('fs');
const os = require('os');
const path = require('path');
const appModule = require('../app/package/javascript/app');

function createHarness(options) {
    const opts = options || {};
    const order = [];
    const waitCalls = [];
    const exitCodes = [];
    const saved = [];
    const applied = [];
    const app = new EventEmitter();
    const rhmi = new EventEmitter();
    const mainState = {
        updateResources: function () {
            order.push('main.updateResources');
            return Promise.resolve();
        }
    };
    const buttons = {};
    const ui = {
        name: 'ui',
        bind: function () { order.push('ui.bind'); return ui; },
        unbind: function () { order.push('ui.unbind'); },
        render: function () { return Promise.resolve(); }
    };
    const runtime = {
        attachUi: function (nextUi) {
            order.push('runtime.attachUi');
            runtime.ui = nextUi;
            return runtime;
        },
        start: function () {
            order.push('runtime.start');
            if (opts.failRuntimeStart) return Promise.reject(new Error('runtime start failed'));
            return Promise.resolve();
        },
        stop: function () {
            order.push('runtime.stop');
            return Promise.resolve();
        },
        saveConfig: function (config) {
            order.push('runtime.saveConfig');
            saved.push(config);
            return Promise.resolve(config);
        },
        applyConfig: function (config) {
            order.push('runtime.applyConfig');
            applied.push(config);
            return Promise.resolve(config);
        }
    };

    let uiOptions = null;
    let hmiText = null;
    let runtimeOptions = null;

    rhmi.getByName = function (name) {
        if (name === 'MAIN') return mainState;
        return buttons[name] || null;
    };
    rhmi.mapEntryState = function (uuid, state) {
        order.push('rhmi.mapEntryState:' + uuid);
        assert.strictEqual(state, mainState);
        return Promise.resolve();
    };
    rhmi.openEntryState = function (uuid) {
        order.push('rhmi.openEntryState:' + uuid);
        return Promise.resolve();
    };

    const lastEntry = opts.lastEntry || appModule.loadEntryUuids()[0];
    app.startReason = opts.startReason || '';
    app.rhmiApplication = opts.deliverHmi ? null : rhmi;
    app.start = function () {
        order.push('app.start');
        return Promise.resolve();
    };
    app.registerActive = function () {
        order.push('app.registerActive');
        return Promise.resolve();
    };
    app.initialized = function () {
        order.push('app.initialized');
        return Promise.resolve();
    };
    app.registerHmiVisible = function () {
        order.push('app.registerHmiVisible');
        return Promise.resolve();
    };
    app.unregisterHmiVisible = function () {
        order.push('app.unregisterHmiVisible');
        return Promise.resolve();
    };
    app.getLastExecutedEntryPointUuid = function () {
        return lastEntry;
    };

    function createRuntime(nextOptions) {
        order.push('createRuntime');
        runtimeOptions = nextOptions;
        return runtime;
    }

    function createUi(nextOptions) {
        order.push('createUi');
        uiOptions = nextOptions;
        return ui;
    }

    function createHmiText() {
        order.push('createHmiText');
        hmiText = { name: 'hmiText' };
        return hmiText;
    }

    function wait(ms) {
        waitCalls.push(ms);
        if (opts.deliverHmi) app.rhmiApplication = rhmi;
        return Promise.resolve();
    }

    function exit(code) {
        exitCodes.push(code);
        if (opts.onExit) opts.onExit(code);
    }

    const startOptions = {
        OnlineApp: function FakeOnlineApp() {},
        app: app,
        wait: wait,
        exit: exit,
        createRuntime: createRuntime,
        createUi: createUi,
        createHmiText: createHmiText,
        env: { EXISTING: '1' },
        paths: { dataDir: '/tmp/sideview-dual-app-test' },
        configDirs: ['/tmp/config'],
        locale: 'en_US',
        runtimeOptions: { pollMs: 75 }
    };

    return {
        app: app,
        rhmi: rhmi,
        mainState: mainState,
        buttons: buttons,
        ui: ui,
        runtime: runtime,
        startOptions: startOptions,
        order: order,
        waitCalls: waitCalls,
        exitCodes: exitCodes,
        saved: saved,
        applied: applied,
        getUiOptions: function () { return uiOptions; },
        getHmiText: function () { return hmiText; },
        getRuntimeOptions: function () { return runtimeOptions; }
    };
}

function assertRejects(promise) {
    return promise.then(function () {
        throw new Error('expected rejection');
    }, function (err) {
        return err;
    });
}

function flush() {
    return Promise.resolve().then(function () {
        return Promise.resolve();
    });
}

module.exports = async function run() {
    const entryUuid = appModule.loadEntryUuids()[0];
    assert.strictEqual(entryUuid, 'da939832-d6f2-42d4-82b2-1330f9dce687');
    assert.strictEqual(appModule.WAIT_ATTEMPTS, 150);
    assert.strictEqual(appModule.WAIT_MS, 100);
    assert.deepStrictEqual(appModule.START_REASONS, ['ENTRY_POINT', 'BOOKMARK', 'LUM']);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sideview-app-'));
    const tempApplication = path.join(tmpDir, 'application.json');
    fs.writeFileSync(tempApplication, JSON.stringify({
        application: { entryPoints: [{ uuid: 'one' }, {}, { uuid: 'two' }] }
    }));
    assert.deepStrictEqual(appModule.loadEntryUuids(tempApplication), ['one', 'two']);
    fs.writeFileSync(tempApplication, '{not-json');
    assert.deepStrictEqual(appModule.loadEntryUuids(tempApplication), []);
    fs.unlinkSync(tempApplication);
    fs.rmdirSync(tmpDir);

    const harness = createHarness({ deliverHmi: true, startReason: 'ENTRY_POINT' });
    const result = await appModule.startApp(harness.startOptions);
    assert.strictEqual(result.app, harness.app);
    assert.strictEqual(result.runtime, harness.runtime);
    assert.strictEqual(result.ui, harness.ui);
    assert.strictEqual(harness.waitCalls.length, 1);
    assert.strictEqual(harness.waitCalls[0], 100);
    assert.strictEqual(harness.getRuntimeOptions().pollMs, 75);
    assert.strictEqual(harness.getRuntimeOptions().env.EXISTING, '1');
    assert.deepStrictEqual(harness.getRuntimeOptions().configDirs, ['/tmp/config']);
    assert.strictEqual(harness.getUiOptions().locale, 'en_US');
    assert.strictEqual(harness.getUiOptions().hmiText, harness.getHmiText());
    assert.strictEqual(harness.getUiOptions().components('BTN_MGU'), null);
    assert.strictEqual(harness.runtime.ui, harness.ui);
    assert.deepStrictEqual(harness.order, [
        'app.start',
        'app.registerActive',
        'createRuntime',
        'createHmiText',
        'createUi',
        'runtime.attachUi',
        'rhmi.mapEntryState:' + entryUuid,
        'runtime.start',
        'app.initialized',
        'main.updateResources',
        'rhmi.openEntryState:' + entryUuid
    ]);

    harness.rhmi.emit('applicationStackChanged', { ROOT_APP: {} });
    harness.rhmi.emit('applicationStackChanged', {});
    await flush();
    assert.strictEqual(harness.order.filter(function (item) {
        return item === 'app.registerHmiVisible';
    }).length, 1);
    assert.strictEqual(harness.order.filter(function (item) {
        return item === 'app.unregisterHmiVisible';
    }).length, 1);

    harness.app.emit('entryPointExecute', entryUuid);
    await flush();
    assert.strictEqual(harness.order.filter(function (item) {
        return item === 'rhmi.openEntryState:' + entryUuid;
    }).length, 2);

    const saveResult = await harness.getUiOptions().saveConfig({ mgu: { enabled: false } });
    assert.strictEqual(saveResult.mgu.enabled, false);
    assert.strictEqual(harness.saved.length, 1);
    await harness.getUiOptions().onConfigChange({ cluster: { enabled: false } });
    assert.strictEqual(harness.applied.length, 1);
    assert.strictEqual(harness.applied[0].cluster.enabled, false);

    harness.order.length = 0;
    const shutdownResult = await result.shutdown(0);
    assert.strictEqual(shutdownResult, undefined);
    assert.deepStrictEqual(harness.order, ['ui.unbind', 'runtime.stop']);
    assert.deepStrictEqual(harness.exitCodes, [0]);

    const eventHarness = createHarness({ deliverHmi: false, startReason: 'BOOKMARK' });
    let exited = null;
    eventHarness.startOptions.exit = function (code) {
        exited = code;
    };
    const eventResult = await appModule.startApp(eventHarness.startOptions);
    assert.strictEqual(eventHarness.waitCalls.length, 0);
    assert.strictEqual(eventResult.app, eventHarness.app);
    eventHarness.app.emit('shutdown');
    await flush();
    await flush();
    assert.strictEqual(exited, 0);

    const failing = createHarness({ deliverHmi: false, failRuntimeStart: true });
    const failure = await assertRejects(appModule.startApp(failing.startOptions));
    assert.strictEqual(failure.message, 'runtime start failed');
    assert.strictEqual(failing.exitCodes.length, 0);
    assert.deepStrictEqual(failing.order.slice(-2), ['ui.unbind', 'runtime.stop']);

    const missing = await assertRejects(appModule.startApp({ sdk: {}, app: {} }));
    assert.strictEqual(missing.message, 'OnlineApp is required');
};
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test`
Expected: FAIL，提示缺少 `app/package/package.json`、`app/package/manifest.json`、`app/package/javascript/runtime.js` 等文件，或 `Cannot find module`。

- [ ] **Step 3: 写资源文件、实现与平台适配**

`app/package/package.json`：

```json
{
  "name": "sideview_dual",
  "version": "0.1.0",
  "description": "Side View Dual: 原厂 360° 车型的左右侧视双屏显示应用",
  "main": "javascript/app.js",
  "private": false,
  "author": "sideview-dual",
  "license": "MIT",
  "engines": {
    "node": ">=8.7.0"
  },
  "oapAppSettings": {
    "maxDiskUsage": 20971520,
    "cpuLimit": 60,
    "memoryThresholdKB": 196608,
    "priority": "PRIO_LOW",
    "visibility": "FOREGROUND",
    "latencyClass": "FOREGROUND",
    "loggingId": "SIDEDUAL",
    "userLoginRequired": false,
    "backgroundPriority": 200,
    "someipManifest": "manifest.json"
  },
  "mguAppStartType": "autostart"
}
```

`app/package/manifest.json`：

```json
{
  "proxies": {
    "de.bmw.infotainment.hmi.entrypoint.EntryPoint": "*",
    "de.bmw.infotainment.hmi.entrypoint.EntryPointManager": "*",
    "de.bmw.infotainment.hmi.remote.RemoteHmi": "*",
    "de.bmw.infotainment.hmi.remote.RemoteHmiApplication": "*",
    "de.bmw.infotainment.hmi.resourcemanagement.ResourceBundle": "*",
    "de.bmw.infotainment.hmi.resourcemanagement.ResourceManager": "*",
    "de.bmw.infotainment.hmi.resourcemanagement.StringBundle": "*",
    "de.bmw.infotainment.hmi.usecasemanagement.UseCaseInstance": "*",
    "de.bmw.infotainment.hmi.usecasemanagement.UseCaseProvider": "*",
    "de.bmw.infotainment.hmi.usecasemanagement.UseCaseRegistry": {
      "attributes": {
        "useCaseIds": "r"
      },
      "broadcasts": [
        "registryUpdate"
      ],
      "instances": "*",
      "methods": [
        "getProvider"
      ]
    },
    "de.bmw.infotainment.lifecycle.lifecycle.Lifecycle": {
      "attributes": {
        "powerStateDetailed": "rs"
      },
      "instances": "Front"
    },
    "de.bmw.infotainment.personalization.SessionManager": "*",
    "de.bmw.infotainment.personalization.UserAccount": {
      "attributes": {
        "firstName": "rs",
        "gcid": "rs",
        "id": "r",
        "name": "rs",
        "type": "r"
      },
      "broadcasts": [
        "requestUpdateConnectedDriveCredentials"
      ],
      "instances": "*"
    },
    "de.bmw.infotainment.telematic.oap.AppBookmarks": {
      "instances": [
        "${userId}"
      ],
      "methods": [
        "registerBookmark"
      ]
    },
    "de.bmw.infotainment.telematic.oap.PrivateEntryPoint": {
      "instances": [
        "${userId}"
      ],
      "methods": [
        "registerEntryPoint",
        "unregisterEntryPoint",
        "setSelected",
        "setAvailability"
      ]
    },
    "de.bmw.infotainment.telematic.oap.WakeUpOnDemand": {
      "instances": [
        "${userId}"
      ],
      "methods": [
        "registerParticipant",
        "unregisterParticipant"
      ]
    },
    "de.bmw.infotainment.telematic.oap.WodControl": {
      "instances": "${userId}",
      "methods": [
        "offerService",
        "stopOfferingService"
      ]
    },
    "de.bmw.infotainment.telematic.oapcontroller.OAPController": "*",
    "de.bmw.infotainment.video.cameraproxy.ICAM2Proxy": {
      "instances": "1",
      "attributes": {
        "currentState": "rs"
      },
      "methods": [
        "clientAttach",
        "changeState",
        "clientDetach"
      ]
    },
    "de.bmw.body.Light": {
      "instances": "1",
      "attributes": {
        "StatusFunctionsIndicators": "s",
        "StatusFunctionsIndicators2": "s"
      }
    }
  },
  "services": {
    "de.bmw.infotainment.telematic.oap.AppStatus": {
      "instances": [
        "${userId}"
      ]
    },
    "de.bmw.infotainment.telematic.oap.TriggersControl": {
      "instances": [
        "${userId}"
      ]
    }
  }
}
```

`app/package/permissions.json`：

```json
{
  "masterAccessTable": [
    {
      "_typeName": "joynr.infrastructure.DacTypes.MasterAccessControlEntry",
      "uid": "${APPNAME}",
      "domain": "com.bmwgroup.cegateway.devicelink",
      "interfaceName": "com/bmwgroup/cegateway/devicelink/DeviceLink",
      "defaultRequiredTrustLevel": "HIGH",
      "possibleRequiredTrustLevels": [],
      "defaultRequiredControlEntryChangeTrustLevel": "HIGH",
      "possibleRequiredControlEntryChangeTrustLevels": [],
      "operation": "*",
      "defaultConsumerPermission": "YES",
      "possibleConsumerPermissions": []
    },
    {
      "_typeName": "joynr.infrastructure.DacTypes.MasterAccessControlEntry",
      "uid": "${APPNAME}",
      "domain": "com.bmwgroup.appgateway.entrypoint",
      "interfaceName": "com/bmwgroup/appgateway/hmi/EntryPointManager",
      "defaultRequiredTrustLevel": "HIGH",
      "possibleRequiredTrustLevels": [],
      "defaultRequiredControlEntryChangeTrustLevel": "HIGH",
      "possibleRequiredControlEntryChangeTrustLevels": [],
      "operation": "*",
      "defaultConsumerPermission": "YES",
      "possibleConsumerPermissions": []
    },
    {
      "_typeName": "joynr.infrastructure.DacTypes.MasterAccessControlEntry",
      "uid": "${APPNAME}",
      "domain": "com.bmwgroup.appgateway.entrypoint.*",
      "interfaceName": "com/bmwgroup/appgateway/hmi/EntryPoint",
      "defaultRequiredTrustLevel": "HIGH",
      "possibleRequiredTrustLevels": [],
      "defaultRequiredControlEntryChangeTrustLevel": "HIGH",
      "possibleRequiredControlEntryChangeTrustLevels": [],
      "operation": "*",
      "defaultConsumerPermission": "YES",
      "possibleConsumerPermissions": []
    },
    {
      "_typeName": "joynr.infrastructure.DacTypes.MasterAccessControlEntry",
      "uid": "${APPNAME}",
      "domain": "com.bmwgroup.appgateway.rhmi",
      "interfaceName": "com/bmwgroup/appgateway/hmi/RemoteHmiManager",
      "defaultRequiredTrustLevel": "HIGH",
      "possibleRequiredTrustLevels": [],
      "defaultRequiredControlEntryChangeTrustLevel": "HIGH",
      "possibleRequiredControlEntryChangeTrustLevels": [],
      "operation": "*",
      "defaultConsumerPermission": "YES",
      "possibleConsumerPermissions": []
    },
    {
      "_typeName": "joynr.infrastructure.DacTypes.MasterAccessControlEntry",
      "uid": "${APPNAME}",
      "domain": "com.bmwgroup.appgateway.rhmi.*",
      "interfaceName": "com/bmwgroup/appgateway/hmi/RemoteHmiApplication",
      "defaultRequiredTrustLevel": "HIGH",
      "possibleRequiredTrustLevels": [],
      "defaultRequiredControlEntryChangeTrustLevel": "HIGH",
      "possibleRequiredControlEntryChangeTrustLevels": [],
      "operation": "*",
      "defaultConsumerPermission": "YES",
      "possibleConsumerPermissions": []
    },
    {
      "_typeName": "joynr.infrastructure.DacTypes.MasterAccessControlEntry",
      "uid": "${APPNAME}",
      "domain": "com.bmwgroup.appgateway.resourcemanager",
      "interfaceName": "com/bmwgroup/appgateway/hmi/ResourceManager",
      "defaultRequiredTrustLevel": "HIGH",
      "possibleRequiredTrustLevels": [],
      "defaultRequiredControlEntryChangeTrustLevel": "HIGH",
      "possibleRequiredControlEntryChangeTrustLevels": [],
      "operation": "*",
      "defaultConsumerPermission": "YES",
      "possibleConsumerPermissions": []
    },
    {
      "_typeName": "joynr.infrastructure.DacTypes.MasterAccessControlEntry",
      "uid": "${APPNAME}",
      "domain": "com.bmwgroup.appgateway.resourcemanager.*",
      "interfaceName": "com/bmwgroup/appgateway/hmi/ResourceBundle",
      "defaultRequiredTrustLevel": "HIGH",
      "possibleRequiredTrustLevels": [],
      "defaultRequiredControlEntryChangeTrustLevel": "HIGH",
      "possibleRequiredControlEntryChangeTrustLevels": [],
      "operation": "*",
      "defaultConsumerPermission": "YES",
      "possibleConsumerPermissions": []
    },
    {
      "_typeName": "joynr.infrastructure.DacTypes.MasterAccessControlEntry",
      "uid": "${APPNAME}",
      "domain": "com.bmwgroup.appgateway.resourcemanager.*",
      "interfaceName": "com/bmwgroup/appgateway/hmi/StringBundle",
      "defaultRequiredTrustLevel": "HIGH",
      "possibleRequiredTrustLevels": [],
      "defaultRequiredControlEntryChangeTrustLevel": "HIGH",
      "possibleRequiredControlEntryChangeTrustLevels": [],
      "operation": "*",
      "defaultConsumerPermission": "YES",
      "possibleConsumerPermissions": []
    },
    {
      "_typeName": "joynr.infrastructure.DacTypes.MasterAccessControlEntry",
      "uid": "${APPNAME}",
      "domain": "com.bmwgroup.appgateway.usecasecontext",
      "interfaceName": "com/bmwgroup/appgateway/hmi/UseCaseContext",
      "defaultRequiredTrustLevel": "HIGH",
      "possibleRequiredTrustLevels": [],
      "defaultRequiredControlEntryChangeTrustLevel": "HIGH",
      "possibleRequiredControlEntryChangeTrustLevels": [],
      "operation": "*",
      "defaultConsumerPermission": "YES",
      "possibleConsumerPermissions": []
    },
    {
      "_typeName": "joynr.infrastructure.DacTypes.MasterAccessControlEntry",
      "uid": "${APPNAME}",
      "domain": "com.bmwgroup.appgateway.usecaseinstance.*",
      "interfaceName": "com/bmwgroup/appgateway/hmi/UseCaseInstance",
      "defaultRequiredTrustLevel": "HIGH",
      "possibleRequiredTrustLevels": [],
      "defaultRequiredControlEntryChangeTrustLevel": "HIGH",
      "possibleRequiredControlEntryChangeTrustLevels": [],
      "operation": "*",
      "defaultConsumerPermission": "YES",
      "possibleConsumerPermissions": []
    },
    {
      "_typeName": "joynr.infrastructure.DacTypes.MasterAccessControlEntry",
      "uid": "${APPNAME}",
      "domain": "com.bmwgroup.appgateway.usecasemanager.*",
      "interfaceName": "com/bmwgroup/appgateway/hmi/UseCaseManager",
      "defaultRequiredTrustLevel": "HIGH",
      "possibleRequiredTrustLevels": [],
      "defaultRequiredControlEntryChangeTrustLevel": "HIGH",
      "possibleRequiredControlEntryChangeTrustLevels": [],
      "operation": "*",
      "defaultConsumerPermission": "YES",
      "possibleConsumerPermissions": []
    },
    {
      "_typeName": "joynr.infrastructure.DacTypes.MasterAccessControlEntry",
      "uid": "${APPNAME}",
      "domain": "com.bmwgroup.appgateway.usecaseregistry",
      "interfaceName": "com/bmwgroup/appgateway/hmi/UseCaseRegistry",
      "defaultRequiredTrustLevel": "HIGH",
      "possibleRequiredTrustLevels": [],
      "defaultRequiredControlEntryChangeTrustLevel": "HIGH",
      "possibleRequiredControlEntryChangeTrustLevels": [],
      "operation": "*",
      "defaultConsumerPermission": "YES",
      "possibleConsumerPermissions": []
    },
    {
      "_typeName": "joynr.infrastructure.DacTypes.MasterAccessControlEntry",
      "uid": "${APPNAME}",
      "domain": "de.bmw.infotainment.telematic.oap.appStatus_${APPNAME}",
      "interfaceName": "de/bmw/infotainment/telematic/oap/appstatus/AppStatus",
      "defaultRequiredTrustLevel": "HIGH",
      "possibleRequiredTrustLevels": [],
      "defaultRequiredControlEntryChangeTrustLevel": "HIGH",
      "possibleRequiredControlEntryChangeTrustLevels": [],
      "operation": "*",
      "defaultConsumerPermission": "YES",
      "possibleConsumerPermissions": []
    },
    {
      "_typeName": "joynr.infrastructure.DacTypes.MasterAccessControlEntry",
      "uid": "${APPNAME}",
      "domain": "com.bmwgroup.appgateway.provisioning",
      "interfaceName": "com/bmwgroup/appgateway/telematics/Provisioning",
      "defaultRequiredTrustLevel": "HIGH",
      "possibleRequiredTrustLevels": [],
      "defaultRequiredControlEntryChangeTrustLevel": "HIGH",
      "possibleRequiredControlEntryChangeTrustLevels": [],
      "operation": "*",
      "defaultConsumerPermission": "YES",
      "possibleConsumerPermissions": []
    },
    {
      "_typeName": "joynr.infrastructure.DacTypes.MasterAccessControlEntry",
      "uid": "${APPNAME}",
      "domain": "de.bmw.infotainment.telematic.oap.oapcontroller",
      "interfaceName": "de/bmw/infotainment/telematic/oapcontroller/OAPController",
      "defaultRequiredTrustLevel": "HIGH",
      "possibleRequiredTrustLevels": [],
      "defaultRequiredControlEntryChangeTrustLevel": "HIGH",
      "possibleRequiredControlEntryChangeTrustLevels": [],
      "operation": "*",
      "defaultConsumerPermission": "YES",
      "possibleConsumerPermissions": []
    }
  ],
  "mediatorAccessTable": [],
  "ownerAccessTable": [],
  "masterRegistrationTable": [
    {
      "_typeName": "joynr.infrastructure.DacTypes.MasterRegistrationControlEntry",
      "uid": "${APPNAME}",
      "domain": "de.bmw.infotainment.telematic.oap.heartbeat_${APPNAME}",
      "interfaceName": "de/bmw/infotainment/telematic/oap/heartbeat/HeartbeatMonitor",
      "defaultRequiredTrustLevel": "HIGH",
      "possibleRequiredTrustLevels": [],
      "defaultRequiredControlEntryChangeTrustLevel": "HIGH",
      "possibleRequiredControlEntryChangeTrustLevels": [],
      "defaultProviderPermission": "YES",
      "possibleProviderPermissions": []
    }
  ],
  "mediatorRegistrationTable": [],
  "ownerRegistrationTable": [],
  "domainRoleTable": []
}
```

`app/package/rhmiData/application.json`：

```json
{
  "schemaVersion": "1.3.0",
  "application": {
    "uuid": "79443fa3-f8e5-4715-b0ab-ff33e72f8ca3",
    "type": "OnlineApp",
    "name": "sideview_dual",
    "vendor": "sideview-dual",
    "version": "0.1.0",
    "defaultLanguage": "en_US",
    "stringBundleUuid": "c97c5baa-ecae-4863-957e-4727a0d09f31",
    "resourceBundleUuid": "4d8912af-65d8-43d9-a9e4-4d00d09ba751",
    "entryPoints": [
      {
        "name": "SIDEDUAL_ENTRY",
        "uuid": "da939832-d6f2-42d4-82b2-1330f9dce687",
        "textId": "SID_SIDEDUAL_TITLE",
        "insertionStateId": 20974,
        "insertionFocusId": 2,
        "insertionMode": "INSERT_BELOW",
        "insertionOrder": 0,
        "insertionPriority": 0,
        "previewType": "NONE",
        "bookmarkable": true,
        "private": false,
        "appearance": "DEFAULT",
        "isGroupHeader": false,
        "insertionGroup": 0
      }
    ],
    "uiDescriptions": [
      {
        "applicationFilePath": "./uiDescriptions/ID7/application.xml",
        "uiDescriptionFilePath": "./uiDescriptions/ID7/uiDescription.json",
        "hmi": [
          "ID7"
        ]
      }
    ],
    "variantGroups": [
      {
        "stringsPath": "./variantGroups/Common/texts",
        "hmi": [
          "ID7"
        ],
        "brands": [
          "BMW"
        ]
      }
    ]
  }
}
```

`app/package/rhmiData/uiDescriptions/ID7/application.xml`：

```xml
<?xml version='1.0' encoding='utf-8'?>
<application>
    <container id="1" type="state" name="MAIN" widget="LT_State_Laptimer">
        <layoutGroup id="8" name="List">
            <property id="3" value="1" />
            <component id="2" type="label" widget="LT_Label_1Row">
                <property id="2" value="1" />
                <property id="3" value="0" />
            </component>
        </layoutGroup>
        <layoutGroup id="9" name="Bar">
            <property id="3" value="1" />
            <component id="5" type="button" widget="LT_Button_1Row_Laptimer">
                <property id="2" value="1" />
                <property id="3" value="3" />
            </component>
            <component id="6" type="button" widget="LT_Button_1Row_Laptimer">
                <property id="2" value="1" />
                <property id="3" value="3" />
            </component>
            <component id="13" type="button" widget="LT_Button_1Row_Laptimer">
                <property id="2" value="1" />
                <property id="3" value="3" />
            </component>
            <component id="14" type="button" widget="LT_Button_1Row_Laptimer">
                <property id="2" value="1" />
                <property id="3" value="3" />
            </component>
            <component id="15" type="button" widget="LT_Button_1Row_Laptimer">
                <property id="2" value="1" />
                <property id="3" value="3" />
            </component>
            <component id="16" type="button" widget="LT_Button_1Row_Laptimer">
                <property id="2" value="1" />
                <property id="3" value="3" />
            </component>
            <component id="17" type="button" widget="LT_Button_1Row_Laptimer">
                <property id="2" value="1" />
                <property id="3" value="3" />
            </component>
            <component id="18" type="button" widget="LT_Button_1Row_Laptimer">
                <property id="2" value="1" />
                <property id="3" value="3" />
            </component>
            <component id="19" type="button" widget="LT_Button_1Row_Laptimer">
                <property id="2" value="1" />
                <property id="3" value="3" />
            </component>
            <component id="20" type="button" widget="LT_Button_1Row_Laptimer">
                <property id="2" value="1" />
                <property id="3" value="3" />
            </component>
            <component id="21" type="button" widget="LT_Button_1Row_Laptimer">
                <property id="2" value="1" />
                <property id="3" value="3" />
            </component>
            <component id="22" type="button" widget="LT_Button_1Row_Laptimer">
                <property id="2" value="1" />
                <property id="3" value="3" />
            </component>
        </layoutGroup>
        <layoutGroup id="10" name="Titlebar">
            <component id="7" type="title" />
        </layoutGroup>
    </container>
</application>
```

`app/package/rhmiData/uiDescriptions/ID7/uiDescription.json`：

```json
{
  "schemaVersion": "1.3.0",
  "containers": {
    "1": {
      "type": "state",
      "name": "MAIN",
      "components": {
        "2": {
          "type": "label",
          "name": "MAIN_STATUS",
          "properties": {
            "Visible": {
              "value": 1,
              "type": "UInt"
            },
            "Focusable": {
              "value": 0,
              "type": "UInt"
            }
          },
          "rows": [
            {
              "Text": {
                "value": "SID_SIDEDUAL_STATUS",
                "type": "StringId"
              }
            }
          ]
        },
        "5": {
          "type": "button",
          "name": "BTN_MGU",
          "properties": {
            "Focusable": {
              "value": 3,
              "type": "UInt"
            },
            "Visible": {
              "value": 1,
              "type": "UInt"
            }
          },
          "rows": [
            {
              "Text": {
                "value": "SID_SIDEDUAL_BTN_MGU",
                "type": "StringId"
              }
            }
          ]
        },
        "6": {
          "type": "button",
          "name": "BTN_CLUSTER",
          "properties": {
            "Focusable": {
              "value": 3,
              "type": "UInt"
            },
            "Visible": {
              "value": 1,
              "type": "UInt"
            }
          },
          "rows": [
            {
              "Text": {
                "value": "SID_SIDEDUAL_BTN_CLUSTER",
                "type": "StringId"
              }
            }
          ]
        },
        "7": {
          "type": "title",
          "name": "MAIN_TITLE",
          "rows": [
            {
              "Text": {
                "value": "SID_SIDEDUAL_MAIN_TITLE",
                "type": "StringId"
              }
            }
          ]
        },
        "13": {
          "type": "button",
          "name": "BTN_WIDTH_MINUS",
          "properties": {
            "Focusable": {
              "value": 3,
              "type": "UInt"
            },
            "Visible": {
              "value": 1,
              "type": "UInt"
            }
          },
          "rows": [
            {
              "Text": {
                "value": "SID_SIDEDUAL_BTN_WIDTH_MINUS",
                "type": "StringId"
              }
            }
          ]
        },
        "14": {
          "type": "button",
          "name": "BTN_WIDTH_PLUS",
          "properties": {
            "Focusable": {
              "value": 3,
              "type": "UInt"
            },
            "Visible": {
              "value": 1,
              "type": "UInt"
            }
          },
          "rows": [
            {
              "Text": {
                "value": "SID_SIDEDUAL_BTN_WIDTH_PLUS",
                "type": "StringId"
              }
            }
          ]
        },
        "15": {
          "type": "button",
          "name": "BTN_X_MINUS",
          "properties": {
            "Focusable": {
              "value": 3,
              "type": "UInt"
            },
            "Visible": {
              "value": 1,
              "type": "UInt"
            }
          },
          "rows": [
            {
              "Text": {
                "value": "SID_SIDEDUAL_BTN_X_MINUS",
                "type": "StringId"
              }
            }
          ]
        },
        "16": {
          "type": "button",
          "name": "BTN_X_PLUS",
          "properties": {
            "Focusable": {
              "value": 3,
              "type": "UInt"
            },
            "Visible": {
              "value": 1,
              "type": "UInt"
            }
          },
          "rows": [
            {
              "Text": {
                "value": "SID_SIDEDUAL_BTN_X_PLUS",
                "type": "StringId"
              }
            }
          ]
        },
        "17": {
          "type": "button",
          "name": "BTN_Y_MINUS",
          "properties": {
            "Focusable": {
              "value": 3,
              "type": "UInt"
            },
            "Visible": {
              "value": 1,
              "type": "UInt"
            }
          },
          "rows": [
            {
              "Text": {
                "value": "SID_SIDEDUAL_BTN_Y_MINUS",
                "type": "StringId"
              }
            }
          ]
        },
        "18": {
          "type": "button",
          "name": "BTN_Y_PLUS",
          "properties": {
            "Focusable": {
              "value": 3,
              "type": "UInt"
            },
            "Visible": {
              "value": 1,
              "type": "UInt"
            }
          },
          "rows": [
            {
              "Text": {
                "value": "SID_SIDEDUAL_BTN_Y_PLUS",
                "type": "StringId"
              }
            }
          ]
        },
        "19": {
          "type": "button",
          "name": "BTN_RADIUS_MINUS",
          "properties": {
            "Focusable": {
              "value": 3,
              "type": "UInt"
            },
            "Visible": {
              "value": 1,
              "type": "UInt"
            }
          },
          "rows": [
            {
              "Text": {
                "value": "SID_SIDEDUAL_BTN_RADIUS_MINUS",
                "type": "StringId"
              }
            }
          ]
        },
        "20": {
          "type": "button",
          "name": "BTN_RADIUS_PLUS",
          "properties": {
            "Focusable": {
              "value": 3,
              "type": "UInt"
            },
            "Visible": {
              "value": 1,
              "type": "UInt"
            }
          },
          "rows": [
            {
              "Text": {
                "value": "SID_SIDEDUAL_BTN_RADIUS_PLUS",
                "type": "StringId"
              }
            }
          ]
        },
        "21": {
          "type": "button",
          "name": "BTN_SAVE",
          "properties": {
            "Focusable": {
              "value": 3,
              "type": "UInt"
            },
            "Visible": {
              "value": 1,
              "type": "UInt"
            }
          },
          "rows": [
            {
              "Text": {
                "value": "SID_SIDEDUAL_BTN_SAVE",
                "type": "StringId"
              }
            }
          ]
        },
        "22": {
          "type": "button",
          "name": "BTN_RESET",
          "properties": {
            "Focusable": {
              "value": 3,
              "type": "UInt"
            },
            "Visible": {
              "value": 1,
              "type": "UInt"
            }
          },
          "rows": [
            {
              "Text": {
                "value": "SID_SIDEDUAL_BTN_RESET",
                "type": "StringId"
              }
            }
          ]
        }
      }
    }
  }
}
```

`app/package/rhmiData/variantGroups/Common/texts/en_US.json`：

```json
{
  "SID_SIDEDUAL_TITLE": "Side View Dual",
  "SID_SIDEDUAL_MAIN_TITLE": "Side View Dual",
  "SID_SIDEDUAL_STATUS": "Side View off",
  "SID_SIDEDUAL_BTN_MGU": "MGU screen",
  "SID_SIDEDUAL_BTN_CLUSTER": "Cluster",
  "SID_SIDEDUAL_BTN_WIDTH_MINUS": "Width -",
  "SID_SIDEDUAL_BTN_WIDTH_PLUS": "Width +",
  "SID_SIDEDUAL_BTN_X_MINUS": "X -",
  "SID_SIDEDUAL_BTN_X_PLUS": "X +",
  "SID_SIDEDUAL_BTN_Y_MINUS": "Y -",
  "SID_SIDEDUAL_BTN_Y_PLUS": "Y +",
  "SID_SIDEDUAL_BTN_RADIUS_MINUS": "Radius -",
  "SID_SIDEDUAL_BTN_RADIUS_PLUS": "Radius +",
  "SID_SIDEDUAL_BTN_SAVE": "Save",
  "SID_SIDEDUAL_BTN_RESET": "Reset",
  "SID_SIDEDUAL_STATE_TURNVIEW_CONFLICT": "Turn View conflict: disable Turn View",
  "SID_SIDEDUAL_STATE_MGU_UNAVAILABLE": "MGU display unavailable",
  "SID_SIDEDUAL_STATE_CLUSTER_UNAVAILABLE": "Cluster display unavailable",
  "SID_SIDEDUAL_STATE_CLUSTER_NO_SLOT": "No cluster video slot available",
  "SID_SIDEDUAL_STATE_FRAME_STALE": "Video frame is stale",
  "SID_SIDEDUAL_STATE_WARMING": "Camera warming up",
  "SID_SIDEDUAL_STATE_HAZARD": "Hazard lights: hidden",
  "SID_SIDEDUAL_STATE_LEFT": "Left side view",
  "SID_SIDEDUAL_STATE_RIGHT": "Right side view",
  "SID_SIDEDUAL_STATE_OFF": "Side View off",
  "SID_CN_DYNAMIC_0000": "",
  "SID_CN_DYNAMIC_0001": "",
  "SID_CN_DYNAMIC_0002": "",
  "SID_CN_DYNAMIC_0003": "",
  "SID_CN_DYNAMIC_0004": "",
  "SID_CN_DYNAMIC_0005": "",
  "SID_CN_DYNAMIC_0006": "",
  "SID_CN_DYNAMIC_0007": "",
  "SID_CN_DYNAMIC_0008": "",
  "SID_CN_DYNAMIC_0009": "",
  "SID_CN_DYNAMIC_0010": "",
  "SID_CN_DYNAMIC_0011": "",
  "SID_CN_DYNAMIC_0012": "",
  "SID_CN_DYNAMIC_0013": "",
  "SID_CN_DYNAMIC_0014": "",
  "SID_CN_DYNAMIC_0015": "",
  "SID_CN_DYNAMIC_0016": "",
  "SID_CN_DYNAMIC_0017": "",
  "SID_CN_DYNAMIC_0018": "",
  "SID_CN_DYNAMIC_0019": "",
  "SID_CN_DYNAMIC_0020": "",
  "SID_CN_DYNAMIC_0021": "",
  "SID_CN_DYNAMIC_0022": "",
  "SID_CN_DYNAMIC_0023": "",
  "SID_CN_DYNAMIC_0024": "",
  "SID_CN_DYNAMIC_0025": "",
  "SID_CN_DYNAMIC_0026": "",
  "SID_CN_DYNAMIC_0027": "",
  "SID_CN_DYNAMIC_0028": "",
  "SID_CN_DYNAMIC_0029": "",
  "SID_CN_DYNAMIC_0030": "",
  "SID_CN_DYNAMIC_0031": "",
  "SID_CN_DYNAMIC_0032": "",
  "SID_CN_DYNAMIC_0033": "",
  "SID_CN_DYNAMIC_0034": "",
  "SID_CN_DYNAMIC_0035": "",
  "SID_CN_DYNAMIC_0036": "",
  "SID_CN_DYNAMIC_0037": "",
  "SID_CN_DYNAMIC_0038": "",
  "SID_CN_DYNAMIC_0039": "",
  "SID_CN_DYNAMIC_0040": "",
  "SID_CN_DYNAMIC_0041": "",
  "SID_CN_DYNAMIC_0042": "",
  "SID_CN_DYNAMIC_0043": "",
  "SID_CN_DYNAMIC_0044": "",
  "SID_CN_DYNAMIC_0045": "",
  "SID_CN_DYNAMIC_0046": "",
  "SID_CN_DYNAMIC_0047": "",
  "SID_CN_DYNAMIC_0048": "",
  "SID_CN_DYNAMIC_0049": "",
  "SID_CN_DYNAMIC_0050": "",
  "SID_CN_DYNAMIC_0051": "",
  "SID_CN_DYNAMIC_0052": "",
  "SID_CN_DYNAMIC_0053": "",
  "SID_CN_DYNAMIC_0054": "",
  "SID_CN_DYNAMIC_0055": "",
  "SID_CN_DYNAMIC_0056": "",
  "SID_CN_DYNAMIC_0057": "",
  "SID_CN_DYNAMIC_0058": "",
  "SID_CN_DYNAMIC_0059": "",
  "SID_CN_DYNAMIC_0060": "",
  "SID_CN_DYNAMIC_0061": "",
  "SID_CN_DYNAMIC_0062": "",
  "SID_CN_DYNAMIC_0063": "",
  "SID_CN_DYNAMIC_0064": "",
  "SID_CN_DYNAMIC_0065": "",
  "SID_CN_DYNAMIC_0066": "",
  "SID_CN_DYNAMIC_0067": "",
  "SID_CN_DYNAMIC_0068": "",
  "SID_CN_DYNAMIC_0069": "",
  "SID_CN_DYNAMIC_0070": "",
  "SID_CN_DYNAMIC_0071": "",
  "SID_CN_DYNAMIC_0072": "",
  "SID_CN_DYNAMIC_0073": "",
  "SID_CN_DYNAMIC_0074": "",
  "SID_CN_DYNAMIC_0075": "",
  "SID_CN_DYNAMIC_0076": "",
  "SID_CN_DYNAMIC_0077": "",
  "SID_CN_DYNAMIC_0078": "",
  "SID_CN_DYNAMIC_0079": "",
  "SID_CN_DYNAMIC_0080": "",
  "SID_CN_DYNAMIC_0081": "",
  "SID_CN_DYNAMIC_0082": "",
  "SID_CN_DYNAMIC_0083": "",
  "SID_CN_DYNAMIC_0084": "",
  "SID_CN_DYNAMIC_0085": "",
  "SID_CN_DYNAMIC_0086": "",
  "SID_CN_DYNAMIC_0087": "",
  "SID_CN_DYNAMIC_0088": "",
  "SID_CN_DYNAMIC_0089": "",
  "SID_CN_DYNAMIC_0090": "",
  "SID_CN_DYNAMIC_0091": "",
  "SID_CN_DYNAMIC_0092": "",
  "SID_CN_DYNAMIC_0093": "",
  "SID_CN_DYNAMIC_0094": "",
  "SID_CN_DYNAMIC_0095": "",
  "SID_CN_DYNAMIC_0096": "",
  "SID_CN_DYNAMIC_0097": "",
  "SID_CN_DYNAMIC_0098": "",
  "SID_CN_DYNAMIC_0099": "",
  "SID_CN_DYNAMIC_0100": "",
  "SID_CN_DYNAMIC_0101": "",
  "SID_CN_DYNAMIC_0102": "",
  "SID_CN_DYNAMIC_0103": "",
  "SID_CN_DYNAMIC_0104": "",
  "SID_CN_DYNAMIC_0105": "",
  "SID_CN_DYNAMIC_0106": "",
  "SID_CN_DYNAMIC_0107": "",
  "SID_CN_DYNAMIC_0108": "",
  "SID_CN_DYNAMIC_0109": "",
  "SID_CN_DYNAMIC_0110": "",
  "SID_CN_DYNAMIC_0111": "",
  "SID_CN_DYNAMIC_0112": "",
  "SID_CN_DYNAMIC_0113": "",
  "SID_CN_DYNAMIC_0114": "",
  "SID_CN_DYNAMIC_0115": "",
  "SID_CN_DYNAMIC_0116": "",
  "SID_CN_DYNAMIC_0117": "",
  "SID_CN_DYNAMIC_0118": "",
  "SID_CN_DYNAMIC_0119": "",
  "SID_CN_DYNAMIC_0120": "",
  "SID_CN_DYNAMIC_0121": "",
  "SID_CN_DYNAMIC_0122": "",
  "SID_CN_DYNAMIC_0123": "",
  "SID_CN_DYNAMIC_0124": "",
  "SID_CN_DYNAMIC_0125": "",
  "SID_CN_DYNAMIC_0126": "",
  "SID_CN_DYNAMIC_0127": "",
  "SID_CN_DYNAMIC_0128": "",
  "SID_CN_DYNAMIC_0129": "",
  "SID_CN_DYNAMIC_0130": "",
  "SID_CN_DYNAMIC_0131": "",
  "SID_CN_DYNAMIC_0132": "",
  "SID_CN_DYNAMIC_0133": "",
  "SID_CN_DYNAMIC_0134": "",
  "SID_CN_DYNAMIC_0135": "",
  "SID_CN_DYNAMIC_0136": "",
  "SID_CN_DYNAMIC_0137": "",
  "SID_CN_DYNAMIC_0138": "",
  "SID_CN_DYNAMIC_0139": "",
  "SID_CN_DYNAMIC_0140": "",
  "SID_CN_DYNAMIC_0141": "",
  "SID_CN_DYNAMIC_0142": "",
  "SID_CN_DYNAMIC_0143": "",
  "SID_CN_DYNAMIC_0144": "",
  "SID_CN_DYNAMIC_0145": "",
  "SID_CN_DYNAMIC_0146": "",
  "SID_CN_DYNAMIC_0147": "",
  "SID_CN_DYNAMIC_0148": "",
  "SID_CN_DYNAMIC_0149": "",
  "SID_CN_DYNAMIC_0150": "",
  "SID_CN_DYNAMIC_0151": "",
  "SID_CN_DYNAMIC_0152": "",
  "SID_CN_DYNAMIC_0153": "",
  "SID_CN_DYNAMIC_0154": "",
  "SID_CN_DYNAMIC_0155": "",
  "SID_CN_DYNAMIC_0156": "",
  "SID_CN_DYNAMIC_0157": "",
  "SID_CN_DYNAMIC_0158": "",
  "SID_CN_DYNAMIC_0159": "",
  "SID_CN_DYNAMIC_0160": "",
  "SID_CN_DYNAMIC_0161": "",
  "SID_CN_DYNAMIC_0162": "",
  "SID_CN_DYNAMIC_0163": "",
  "SID_CN_DYNAMIC_0164": "",
  "SID_CN_DYNAMIC_0165": "",
  "SID_CN_DYNAMIC_0166": "",
  "SID_CN_DYNAMIC_0167": "",
  "SID_CN_DYNAMIC_0168": "",
  "SID_CN_DYNAMIC_0169": "",
  "SID_CN_DYNAMIC_0170": "",
  "SID_CN_DYNAMIC_0171": "",
  "SID_CN_DYNAMIC_0172": "",
  "SID_CN_DYNAMIC_0173": "",
  "SID_CN_DYNAMIC_0174": "",
  "SID_CN_DYNAMIC_0175": "",
  "SID_CN_DYNAMIC_0176": "",
  "SID_CN_DYNAMIC_0177": "",
  "SID_CN_DYNAMIC_0178": "",
  "SID_CN_DYNAMIC_0179": "",
  "SID_CN_DYNAMIC_0180": "",
  "SID_CN_DYNAMIC_0181": "",
  "SID_CN_DYNAMIC_0182": "",
  "SID_CN_DYNAMIC_0183": "",
  "SID_CN_DYNAMIC_0184": "",
  "SID_CN_DYNAMIC_0185": "",
  "SID_CN_DYNAMIC_0186": "",
  "SID_CN_DYNAMIC_0187": "",
  "SID_CN_DYNAMIC_0188": "",
  "SID_CN_DYNAMIC_0189": "",
  "SID_CN_DYNAMIC_0190": "",
  "SID_CN_DYNAMIC_0191": "",
  "SID_CN_DYNAMIC_0192": "",
  "SID_CN_DYNAMIC_0193": "",
  "SID_CN_DYNAMIC_0194": "",
  "SID_CN_DYNAMIC_0195": "",
  "SID_CN_DYNAMIC_0196": "",
  "SID_CN_DYNAMIC_0197": "",
  "SID_CN_DYNAMIC_0198": "",
  "SID_CN_DYNAMIC_0199": "",
  "SID_CN_DYNAMIC_0200": "",
  "SID_CN_DYNAMIC_0201": "",
  "SID_CN_DYNAMIC_0202": "",
  "SID_CN_DYNAMIC_0203": "",
  "SID_CN_DYNAMIC_0204": "",
  "SID_CN_DYNAMIC_0205": "",
  "SID_CN_DYNAMIC_0206": "",
  "SID_CN_DYNAMIC_0207": "",
  "SID_CN_DYNAMIC_0208": "",
  "SID_CN_DYNAMIC_0209": "",
  "SID_CN_DYNAMIC_0210": "",
  "SID_CN_DYNAMIC_0211": "",
  "SID_CN_DYNAMIC_0212": "",
  "SID_CN_DYNAMIC_0213": "",
  "SID_CN_DYNAMIC_0214": "",
  "SID_CN_DYNAMIC_0215": "",
  "SID_CN_DYNAMIC_0216": "",
  "SID_CN_DYNAMIC_0217": "",
  "SID_CN_DYNAMIC_0218": "",
  "SID_CN_DYNAMIC_0219": "",
  "SID_CN_DYNAMIC_0220": "",
  "SID_CN_DYNAMIC_0221": "",
  "SID_CN_DYNAMIC_0222": "",
  "SID_CN_DYNAMIC_0223": "",
  "SID_CN_DYNAMIC_0224": "",
  "SID_CN_DYNAMIC_0225": "",
  "SID_CN_DYNAMIC_0226": "",
  "SID_CN_DYNAMIC_0227": "",
  "SID_CN_DYNAMIC_0228": "",
  "SID_CN_DYNAMIC_0229": "",
  "SID_CN_DYNAMIC_0230": "",
  "SID_CN_DYNAMIC_0231": "",
  "SID_CN_DYNAMIC_0232": "",
  "SID_CN_DYNAMIC_0233": "",
  "SID_CN_DYNAMIC_0234": "",
  "SID_CN_DYNAMIC_0235": "",
  "SID_CN_DYNAMIC_0236": "",
  "SID_CN_DYNAMIC_0237": "",
  "SID_CN_DYNAMIC_0238": "",
  "SID_CN_DYNAMIC_0239": "",
  "SID_CN_DYNAMIC_0240": "",
  "SID_CN_DYNAMIC_0241": "",
  "SID_CN_DYNAMIC_0242": "",
  "SID_CN_DYNAMIC_0243": "",
  "SID_CN_DYNAMIC_0244": "",
  "SID_CN_DYNAMIC_0245": "",
  "SID_CN_DYNAMIC_0246": "",
  "SID_CN_DYNAMIC_0247": "",
  "SID_CN_DYNAMIC_0248": "",
  "SID_CN_DYNAMIC_0249": "",
  "SID_CN_DYNAMIC_0250": "",
  "SID_CN_DYNAMIC_0251": "",
  "SID_CN_DYNAMIC_0252": "",
  "SID_CN_DYNAMIC_0253": "",
  "SID_CN_DYNAMIC_0254": "",
  "SID_CN_DYNAMIC_0255": ""
}
```

`app/package/rhmiData/variantGroups/Common/texts/zh_CN.json`：

```json
{
  "SID_SIDEDUAL_TITLE": "双屏侧视",
  "SID_SIDEDUAL_MAIN_TITLE": "双屏侧视",
  "SID_SIDEDUAL_STATUS": "侧视已关闭",
  "SID_SIDEDUAL_BTN_MGU": "车机屏",
  "SID_SIDEDUAL_BTN_CLUSTER": "仪表屏",
  "SID_SIDEDUAL_BTN_WIDTH_MINUS": "宽度 -",
  "SID_SIDEDUAL_BTN_WIDTH_PLUS": "宽度 +",
  "SID_SIDEDUAL_BTN_X_MINUS": "X -",
  "SID_SIDEDUAL_BTN_X_PLUS": "X +",
  "SID_SIDEDUAL_BTN_Y_MINUS": "Y -",
  "SID_SIDEDUAL_BTN_Y_PLUS": "Y +",
  "SID_SIDEDUAL_BTN_RADIUS_MINUS": "圆角 -",
  "SID_SIDEDUAL_BTN_RADIUS_PLUS": "圆角 +",
  "SID_SIDEDUAL_BTN_SAVE": "保存",
  "SID_SIDEDUAL_BTN_RESET": "重置",
  "SID_SIDEDUAL_STATE_TURNVIEW_CONFLICT": "Turn View 冲突，请停用 Turn View",
  "SID_SIDEDUAL_STATE_MGU_UNAVAILABLE": "车机屏不可用",
  "SID_SIDEDUAL_STATE_CLUSTER_UNAVAILABLE": "仪表屏不可用",
  "SID_SIDEDUAL_STATE_CLUSTER_NO_SLOT": "仪表屏无可用视频槽位",
  "SID_SIDEDUAL_STATE_FRAME_STALE": "视频帧已过期",
  "SID_SIDEDUAL_STATE_WARMING": "摄像头预热中",
  "SID_SIDEDUAL_STATE_HAZARD": "双闪：已隐藏",
  "SID_SIDEDUAL_STATE_LEFT": "左转向：左侧视图",
  "SID_SIDEDUAL_STATE_RIGHT": "右转向：右侧视图",
  "SID_SIDEDUAL_STATE_OFF": "侧视已关闭",
  "SID_CN_DYNAMIC_0000": "",
  "SID_CN_DYNAMIC_0001": "",
  "SID_CN_DYNAMIC_0002": "",
  "SID_CN_DYNAMIC_0003": "",
  "SID_CN_DYNAMIC_0004": "",
  "SID_CN_DYNAMIC_0005": "",
  "SID_CN_DYNAMIC_0006": "",
  "SID_CN_DYNAMIC_0007": "",
  "SID_CN_DYNAMIC_0008": "",
  "SID_CN_DYNAMIC_0009": "",
  "SID_CN_DYNAMIC_0010": "",
  "SID_CN_DYNAMIC_0011": "",
  "SID_CN_DYNAMIC_0012": "",
  "SID_CN_DYNAMIC_0013": "",
  "SID_CN_DYNAMIC_0014": "",
  "SID_CN_DYNAMIC_0015": "",
  "SID_CN_DYNAMIC_0016": "",
  "SID_CN_DYNAMIC_0017": "",
  "SID_CN_DYNAMIC_0018": "",
  "SID_CN_DYNAMIC_0019": "",
  "SID_CN_DYNAMIC_0020": "",
  "SID_CN_DYNAMIC_0021": "",
  "SID_CN_DYNAMIC_0022": "",
  "SID_CN_DYNAMIC_0023": "",
  "SID_CN_DYNAMIC_0024": "",
  "SID_CN_DYNAMIC_0025": "",
  "SID_CN_DYNAMIC_0026": "",
  "SID_CN_DYNAMIC_0027": "",
  "SID_CN_DYNAMIC_0028": "",
  "SID_CN_DYNAMIC_0029": "",
  "SID_CN_DYNAMIC_0030": "",
  "SID_CN_DYNAMIC_0031": "",
  "SID_CN_DYNAMIC_0032": "",
  "SID_CN_DYNAMIC_0033": "",
  "SID_CN_DYNAMIC_0034": "",
  "SID_CN_DYNAMIC_0035": "",
  "SID_CN_DYNAMIC_0036": "",
  "SID_CN_DYNAMIC_0037": "",
  "SID_CN_DYNAMIC_0038": "",
  "SID_CN_DYNAMIC_0039": "",
  "SID_CN_DYNAMIC_0040": "",
  "SID_CN_DYNAMIC_0041": "",
  "SID_CN_DYNAMIC_0042": "",
  "SID_CN_DYNAMIC_0043": "",
  "SID_CN_DYNAMIC_0044": "",
  "SID_CN_DYNAMIC_0045": "",
  "SID_CN_DYNAMIC_0046": "",
  "SID_CN_DYNAMIC_0047": "",
  "SID_CN_DYNAMIC_0048": "",
  "SID_CN_DYNAMIC_0049": "",
  "SID_CN_DYNAMIC_0050": "",
  "SID_CN_DYNAMIC_0051": "",
  "SID_CN_DYNAMIC_0052": "",
  "SID_CN_DYNAMIC_0053": "",
  "SID_CN_DYNAMIC_0054": "",
  "SID_CN_DYNAMIC_0055": "",
  "SID_CN_DYNAMIC_0056": "",
  "SID_CN_DYNAMIC_0057": "",
  "SID_CN_DYNAMIC_0058": "",
  "SID_CN_DYNAMIC_0059": "",
  "SID_CN_DYNAMIC_0060": "",
  "SID_CN_DYNAMIC_0061": "",
  "SID_CN_DYNAMIC_0062": "",
  "SID_CN_DYNAMIC_0063": "",
  "SID_CN_DYNAMIC_0064": "",
  "SID_CN_DYNAMIC_0065": "",
  "SID_CN_DYNAMIC_0066": "",
  "SID_CN_DYNAMIC_0067": "",
  "SID_CN_DYNAMIC_0068": "",
  "SID_CN_DYNAMIC_0069": "",
  "SID_CN_DYNAMIC_0070": "",
  "SID_CN_DYNAMIC_0071": "",
  "SID_CN_DYNAMIC_0072": "",
  "SID_CN_DYNAMIC_0073": "",
  "SID_CN_DYNAMIC_0074": "",
  "SID_CN_DYNAMIC_0075": "",
  "SID_CN_DYNAMIC_0076": "",
  "SID_CN_DYNAMIC_0077": "",
  "SID_CN_DYNAMIC_0078": "",
  "SID_CN_DYNAMIC_0079": "",
  "SID_CN_DYNAMIC_0080": "",
  "SID_CN_DYNAMIC_0081": "",
  "SID_CN_DYNAMIC_0082": "",
  "SID_CN_DYNAMIC_0083": "",
  "SID_CN_DYNAMIC_0084": "",
  "SID_CN_DYNAMIC_0085": "",
  "SID_CN_DYNAMIC_0086": "",
  "SID_CN_DYNAMIC_0087": "",
  "SID_CN_DYNAMIC_0088": "",
  "SID_CN_DYNAMIC_0089": "",
  "SID_CN_DYNAMIC_0090": "",
  "SID_CN_DYNAMIC_0091": "",
  "SID_CN_DYNAMIC_0092": "",
  "SID_CN_DYNAMIC_0093": "",
  "SID_CN_DYNAMIC_0094": "",
  "SID_CN_DYNAMIC_0095": "",
  "SID_CN_DYNAMIC_0096": "",
  "SID_CN_DYNAMIC_0097": "",
  "SID_CN_DYNAMIC_0098": "",
  "SID_CN_DYNAMIC_0099": "",
  "SID_CN_DYNAMIC_0100": "",
  "SID_CN_DYNAMIC_0101": "",
  "SID_CN_DYNAMIC_0102": "",
  "SID_CN_DYNAMIC_0103": "",
  "SID_CN_DYNAMIC_0104": "",
  "SID_CN_DYNAMIC_0105": "",
  "SID_CN_DYNAMIC_0106": "",
  "SID_CN_DYNAMIC_0107": "",
  "SID_CN_DYNAMIC_0108": "",
  "SID_CN_DYNAMIC_0109": "",
  "SID_CN_DYNAMIC_0110": "",
  "SID_CN_DYNAMIC_0111": "",
  "SID_CN_DYNAMIC_0112": "",
  "SID_CN_DYNAMIC_0113": "",
  "SID_CN_DYNAMIC_0114": "",
  "SID_CN_DYNAMIC_0115": "",
  "SID_CN_DYNAMIC_0116": "",
  "SID_CN_DYNAMIC_0117": "",
  "SID_CN_DYNAMIC_0118": "",
  "SID_CN_DYNAMIC_0119": "",
  "SID_CN_DYNAMIC_0120": "",
  "SID_CN_DYNAMIC_0121": "",
  "SID_CN_DYNAMIC_0122": "",
  "SID_CN_DYNAMIC_0123": "",
  "SID_CN_DYNAMIC_0124": "",
  "SID_CN_DYNAMIC_0125": "",
  "SID_CN_DYNAMIC_0126": "",
  "SID_CN_DYNAMIC_0127": "",
  "SID_CN_DYNAMIC_0128": "",
  "SID_CN_DYNAMIC_0129": "",
  "SID_CN_DYNAMIC_0130": "",
  "SID_CN_DYNAMIC_0131": "",
  "SID_CN_DYNAMIC_0132": "",
  "SID_CN_DYNAMIC_0133": "",
  "SID_CN_DYNAMIC_0134": "",
  "SID_CN_DYNAMIC_0135": "",
  "SID_CN_DYNAMIC_0136": "",
  "SID_CN_DYNAMIC_0137": "",
  "SID_CN_DYNAMIC_0138": "",
  "SID_CN_DYNAMIC_0139": "",
  "SID_CN_DYNAMIC_0140": "",
  "SID_CN_DYNAMIC_0141": "",
  "SID_CN_DYNAMIC_0142": "",
  "SID_CN_DYNAMIC_0143": "",
  "SID_CN_DYNAMIC_0144": "",
  "SID_CN_DYNAMIC_0145": "",
  "SID_CN_DYNAMIC_0146": "",
  "SID_CN_DYNAMIC_0147": "",
  "SID_CN_DYNAMIC_0148": "",
  "SID_CN_DYNAMIC_0149": "",
  "SID_CN_DYNAMIC_0150": "",
  "SID_CN_DYNAMIC_0151": "",
  "SID_CN_DYNAMIC_0152": "",
  "SID_CN_DYNAMIC_0153": "",
  "SID_CN_DYNAMIC_0154": "",
  "SID_CN_DYNAMIC_0155": "",
  "SID_CN_DYNAMIC_0156": "",
  "SID_CN_DYNAMIC_0157": "",
  "SID_CN_DYNAMIC_0158": "",
  "SID_CN_DYNAMIC_0159": "",
  "SID_CN_DYNAMIC_0160": "",
  "SID_CN_DYNAMIC_0161": "",
  "SID_CN_DYNAMIC_0162": "",
  "SID_CN_DYNAMIC_0163": "",
  "SID_CN_DYNAMIC_0164": "",
  "SID_CN_DYNAMIC_0165": "",
  "SID_CN_DYNAMIC_0166": "",
  "SID_CN_DYNAMIC_0167": "",
  "SID_CN_DYNAMIC_0168": "",
  "SID_CN_DYNAMIC_0169": "",
  "SID_CN_DYNAMIC_0170": "",
  "SID_CN_DYNAMIC_0171": "",
  "SID_CN_DYNAMIC_0172": "",
  "SID_CN_DYNAMIC_0173": "",
  "SID_CN_DYNAMIC_0174": "",
  "SID_CN_DYNAMIC_0175": "",
  "SID_CN_DYNAMIC_0176": "",
  "SID_CN_DYNAMIC_0177": "",
  "SID_CN_DYNAMIC_0178": "",
  "SID_CN_DYNAMIC_0179": "",
  "SID_CN_DYNAMIC_0180": "",
  "SID_CN_DYNAMIC_0181": "",
  "SID_CN_DYNAMIC_0182": "",
  "SID_CN_DYNAMIC_0183": "",
  "SID_CN_DYNAMIC_0184": "",
  "SID_CN_DYNAMIC_0185": "",
  "SID_CN_DYNAMIC_0186": "",
  "SID_CN_DYNAMIC_0187": "",
  "SID_CN_DYNAMIC_0188": "",
  "SID_CN_DYNAMIC_0189": "",
  "SID_CN_DYNAMIC_0190": "",
  "SID_CN_DYNAMIC_0191": "",
  "SID_CN_DYNAMIC_0192": "",
  "SID_CN_DYNAMIC_0193": "",
  "SID_CN_DYNAMIC_0194": "",
  "SID_CN_DYNAMIC_0195": "",
  "SID_CN_DYNAMIC_0196": "",
  "SID_CN_DYNAMIC_0197": "",
  "SID_CN_DYNAMIC_0198": "",
  "SID_CN_DYNAMIC_0199": "",
  "SID_CN_DYNAMIC_0200": "",
  "SID_CN_DYNAMIC_0201": "",
  "SID_CN_DYNAMIC_0202": "",
  "SID_CN_DYNAMIC_0203": "",
  "SID_CN_DYNAMIC_0204": "",
  "SID_CN_DYNAMIC_0205": "",
  "SID_CN_DYNAMIC_0206": "",
  "SID_CN_DYNAMIC_0207": "",
  "SID_CN_DYNAMIC_0208": "",
  "SID_CN_DYNAMIC_0209": "",
  "SID_CN_DYNAMIC_0210": "",
  "SID_CN_DYNAMIC_0211": "",
  "SID_CN_DYNAMIC_0212": "",
  "SID_CN_DYNAMIC_0213": "",
  "SID_CN_DYNAMIC_0214": "",
  "SID_CN_DYNAMIC_0215": "",
  "SID_CN_DYNAMIC_0216": "",
  "SID_CN_DYNAMIC_0217": "",
  "SID_CN_DYNAMIC_0218": "",
  "SID_CN_DYNAMIC_0219": "",
  "SID_CN_DYNAMIC_0220": "",
  "SID_CN_DYNAMIC_0221": "",
  "SID_CN_DYNAMIC_0222": "",
  "SID_CN_DYNAMIC_0223": "",
  "SID_CN_DYNAMIC_0224": "",
  "SID_CN_DYNAMIC_0225": "",
  "SID_CN_DYNAMIC_0226": "",
  "SID_CN_DYNAMIC_0227": "",
  "SID_CN_DYNAMIC_0228": "",
  "SID_CN_DYNAMIC_0229": "",
  "SID_CN_DYNAMIC_0230": "",
  "SID_CN_DYNAMIC_0231": "",
  "SID_CN_DYNAMIC_0232": "",
  "SID_CN_DYNAMIC_0233": "",
  "SID_CN_DYNAMIC_0234": "",
  "SID_CN_DYNAMIC_0235": "",
  "SID_CN_DYNAMIC_0236": "",
  "SID_CN_DYNAMIC_0237": "",
  "SID_CN_DYNAMIC_0238": "",
  "SID_CN_DYNAMIC_0239": "",
  "SID_CN_DYNAMIC_0240": "",
  "SID_CN_DYNAMIC_0241": "",
  "SID_CN_DYNAMIC_0242": "",
  "SID_CN_DYNAMIC_0243": "",
  "SID_CN_DYNAMIC_0244": "",
  "SID_CN_DYNAMIC_0245": "",
  "SID_CN_DYNAMIC_0246": "",
  "SID_CN_DYNAMIC_0247": "",
  "SID_CN_DYNAMIC_0248": "",
  "SID_CN_DYNAMIC_0249": "",
  "SID_CN_DYNAMIC_0250": "",
  "SID_CN_DYNAMIC_0251": "",
  "SID_CN_DYNAMIC_0252": "",
  "SID_CN_DYNAMIC_0253": "",
  "SID_CN_DYNAMIC_0254": "",
  "SID_CN_DYNAMIC_0255": ""
}
```

`app/package/javascript/paths.js`：

```javascript
'use strict';

const DEFAULT_CONTROL_SOCKET = '/run/sideview-dual/control.sock';
const DEFAULT_RECEIVER_SOCKET = '/run/sideview-dual/ctl.sock';
const DEFAULT_RING_PATH = '/dev/shm/mgu-video-sideview-dual';
const DEFAULT_CLUSTER_SOCKET = '/dev/shm/cluster-render/render.sock';
const DEFAULT_BRIDGE_SCRIPT = '/var/opt/sideview-dual/current/bridge/main.js';
const DEFAULT_DATA_DIR = '/var/opt/sideview-dual/data';
const DEFAULT_POLL_MS = 100;

function resolvePollMs(value) {
    if (value === undefined || value === null || value === '') return DEFAULT_POLL_MS;
    const parsed = Number(value);
    if (!isFinite(parsed) || parsed <= 0) return DEFAULT_POLL_MS;
    return Math.floor(parsed);
}

function resolvePaths(env) {
    const source = env || process.env;
    return {
        controlSocket: source.SIDEDUAL_CONTROL_SOCKET || DEFAULT_CONTROL_SOCKET,
        receiverSocket: source.SIDEDUAL_RECEIVER_SOCKET || DEFAULT_RECEIVER_SOCKET,
        ringPath: source.SIDEDUAL_RING_PATH || DEFAULT_RING_PATH,
        clusterSocket: source.SIDEDUAL_CLUSTER_SOCKET || DEFAULT_CLUSTER_SOCKET,
        dataDir: source.SIDEDUAL_DATA_DIR || DEFAULT_DATA_DIR,
        pollMs: resolvePollMs(source.SIDEDUAL_POLL_MS),
        mguSocket: source.MGU_RENDER_SOCKET || null,
        bridgeScript: source.SIDEDUAL_BRIDGE_SCRIPT || DEFAULT_BRIDGE_SCRIPT
    };
}

module.exports = {
    DEFAULT_CONTROL_SOCKET: DEFAULT_CONTROL_SOCKET,
    DEFAULT_RECEIVER_SOCKET: DEFAULT_RECEIVER_SOCKET,
    DEFAULT_RING_PATH: DEFAULT_RING_PATH,
    DEFAULT_CLUSTER_SOCKET: DEFAULT_CLUSTER_SOCKET,
    DEFAULT_BRIDGE_SCRIPT: DEFAULT_BRIDGE_SCRIPT,
    DEFAULT_DATA_DIR: DEFAULT_DATA_DIR,
    DEFAULT_POLL_MS: DEFAULT_POLL_MS,
    resolvePaths: resolvePaths
};
```

`app/package/javascript/config.js`：

```javascript
'use strict';

const SCREEN = { width: 1920, height: 720 };
const ASPECT_W = 1088;
const ASPECT_H = 408;
const MIN_W = 320;
const MAX_W = 1920;
const MIN_RADIUS = 0;
const MAX_RADIUS = 32;

const DEFAULT_CONFIG = {
    mgu: { enabled: true, x: 640, y: 432, w: 640, h: 240, radius: 16 },
    cluster: { enabled: true, x: 544, y: 36, w: 544, h: 204 },
    prewarmAttach: true
};

function ConfigError(message) {
    Error.call(this, message);
    this.name = 'ConfigError';
    this.code = 'invalid_config';
    this.message = message;
}
ConfigError.prototype = Object.create(Error.prototype);
ConfigError.prototype.constructor = ConfigError;

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

function isObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertKeys(value, allowed, name) {
    if (!isObject(value)) throw new ConfigError(name + ' must be an object');
    Object.keys(value).forEach(function (key) {
        if (allowed.indexOf(key) < 0) throw new ConfigError('unknown key ' + name + '.' + key);
    });
}

function asInteger(value, name) {
    const n = typeof value === 'number' ? value : Number(value);
    if (typeof value === 'boolean' || value === '' || !isFinite(n)) {
        throw new ConfigError(name + ' must be a finite integer');
    }
    if (Math.floor(n) !== n) throw new ConfigError(name + ' must be an integer');
    return n;
}

function asBoolean(value, name) {
    if (typeof value !== 'boolean') throw new ConfigError(name + ' must be boolean');
    return value;
}

function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
}

function clampGeometry(geometry, screen) {
    const bounds = screen || SCREEN;
    const width = clamp(asInteger(geometry.w, 'geometry.w'), MIN_W, MAX_W);
    const height = Math.round(width * ASPECT_H / ASPECT_W);
    const x = clamp(asInteger(geometry.x, 'geometry.x'), 0, bounds.width - width);
    const y = clamp(asInteger(geometry.y, 'geometry.y'), 0, bounds.height - height);
    const radius = clamp(asInteger(geometry.radius, 'geometry.radius'), MIN_RADIUS, MAX_RADIUS);
    return { x: x, y: y, w: width, h: height, radius: radius };
}

function normalizeMgu(input, base) {
    assertKeys(input, ['enabled', 'x', 'y', 'w', 'h', 'radius'], 'mgu');
    const merged = Object.assign({}, base, input);
    const geometry = clampGeometry(merged, SCREEN);
    return {
        enabled: asBoolean(merged.enabled, 'mgu.enabled'),
        x: geometry.x,
        y: geometry.y,
        w: geometry.w,
        h: geometry.h,
        radius: geometry.radius
    };
}

function normalizeCluster(input, base) {
    assertKeys(input, ['enabled', 'x', 'y', 'w', 'h'], 'cluster');
    const merged = Object.assign({}, base, input);
    return {
        enabled: asBoolean(merged.enabled, 'cluster.enabled'),
        x: asInteger(base.x, 'cluster.x'),
        y: asInteger(base.y, 'cluster.y'),
        w: asInteger(base.w, 'cluster.w'),
        h: asInteger(base.h, 'cluster.h')
    };
}

function normalizeConfig(input, base) {
    const source = input === undefined ? {} : input;
    assertKeys(source, ['mgu', 'cluster', 'prewarmAttach'], 'config');
    const fallback = base || DEFAULT_CONFIG;
    return {
        mgu: normalizeMgu(source.mgu || {}, fallback.mgu),
        cluster: normalizeCluster(source.cluster || {}, fallback.cluster),
        prewarmAttach: asBoolean(
            source.prewarmAttach === undefined ? fallback.prewarmAttach : source.prewarmAttach,
            'prewarmAttach'
        )
    };
}

function validateConfig(input) {
    return normalizeConfig(input, DEFAULT_CONFIG);
}

function updateConfig(current, patch) {
    return normalizeConfig(patch || {}, current || DEFAULT_CONFIG);
}

module.exports = {
    DEFAULT_CONFIG: clone(DEFAULT_CONFIG),
    ConfigError: ConfigError,
    validateConfig: validateConfig,
    updateConfig: updateConfig,
    clampGeometry: clampGeometry
};
```

`app/package/javascript/config-store.js`：

```javascript
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DEFAULT_CONFIG, validateConfig } = require('./config');

function mkdirp(dir) {
    if (fs.existsSync(dir)) return;
    const parent = path.dirname(dir);
    if (parent && parent !== dir) mkdirp(parent);
    try {
        fs.mkdirSync(dir, 0o755);
    } catch (err) {
        if (err.code !== 'EEXIST') throw err;
    }
}

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

function createConfigStore(options) {
    const opts = options || {};
    const dataDir = opts.dataDir || process.env.SIDEDUAL_DATA_DIR || path.join(os.homedir(), '.sideview-dual');
    const file = opts.file || path.join(dataDir, 'settings.json');

    function load() {
        try {
            const raw = fs.readFileSync(file, 'utf8');
            return validateConfig(JSON.parse(raw));
        } catch (err) {
            return clone(DEFAULT_CONFIG);
        }
    }

    function save(config) {
        const normalized = validateConfig(config);
        mkdirp(path.dirname(file));
        const tmp = file + '.tmp-' + process.pid + '-' + Date.now();
        const fd = fs.openSync(tmp, 'wx', 0o600);
        try {
            fs.writeFileSync(fd, JSON.stringify(normalized, null, 2) + '\n', 'utf8');
            fs.fsyncSync(fd);
        } finally {
            fs.closeSync(fd);
        }
        fs.renameSync(tmp, file);
        return normalized;
    }

    return { file: file, load: load, save: save };
}

module.exports = { createConfigStore: createConfigStore };
```

`app/package/javascript/cookie-store.js`：

```javascript
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

function CookieError(message) {
    Error.call(this, message);
    this.name = 'CookieError';
    this.code = 'invalid_cookie';
    this.message = message;
}
CookieError.prototype = Object.create(Error.prototype);
CookieError.prototype.constructor = CookieError;

function validateCookie(cookie) {
    if (typeof cookie !== 'number' || !isFinite(cookie) || Math.floor(cookie) !== cookie ||
        cookie < 0 || cookie > 0xffffffff) {
        throw new CookieError('cookie must be a uint32');
    }
    return cookie;
}

function mkdirp(dir) {
    if (fs.existsSync(dir)) return;
    const parent = path.dirname(dir);
    if (parent && parent !== dir) mkdirp(parent);
    try {
        fs.mkdirSync(dir, 0o700);
    } catch (err) {
        if (err.code !== 'EEXIST') throw err;
    }
}

function createCookieStore(options) {
    const opts = options || {};
    const dataDir = opts.dataDir || process.env.SIDEDUAL_DATA_DIR || path.join(os.homedir(), '.sideview-dual');
    const file = opts.file || path.join(dataDir, 'camera-cookie.json');

    function load() {
        try {
            const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
            return validateCookie(parsed.cookie);
        } catch (err) {
            return null;
        }
    }

    function save(cookie) {
        const value = validateCookie(cookie);
        mkdirp(path.dirname(file));
        const tmp = file + '.tmp-' + process.pid + '-' + Date.now();
        const fd = fs.openSync(tmp, 'wx', 0o600);
        try {
            fs.writeFileSync(fd, JSON.stringify({ cookie: value }) + '\n', 'utf8');
            fs.fsyncSync(fd);
        } finally {
            fs.closeSync(fd);
        }
        fs.renameSync(tmp, file);
        return value;
    }

    function clear() {
        try {
            fs.unlinkSync(file);
        } catch (err) {
            if (err.code !== 'ENOENT') throw err;
        }
    }

    return { file: file, load: load, save: save, clear: clear };
}

module.exports = { CookieError: CookieError, validateCookie: validateCookie, createCookieStore: createCookieStore };
```

`app/package/javascript/indicators.js`：

```javascript
'use strict';

const CONTROL = { 0: 'off', 1: 'left', 2: 'right', 3: 'left', 4: 'right', 8: 'hazard' };
const ACTIVE = {
    0: 'off',
    7: 'left', 8: 'right', 9: 'left', 10: 'right',
    18: 'left', 19: 'right', 20: 'left', 21: 'right', 22: 'left', 23: 'right'
};

function unwrap(value) {
    return value && typeof value === 'object' ? (value.name || value.value) : value;
}

function decodeOne(value, table) {
    const v = unwrap(value);
    if (typeof v === 'number') return table[v] || 'unknown';
    if (typeof v === 'string') {
        const upper = v.toUpperCase();
        const num = Number(upper);
        if (upper !== '' && !isNaN(num)) return table[num] || 'unknown';
        if (upper === 'OFF' || /(^|_)OFF$/.test(upper)) return 'off';
        if (upper.indexOf('HAZARD') >= 0 || upper.indexOf('WARNING') >= 0) return 'hazard';
        if (upper.indexOf('LEFT') >= 0) return 'left';
        if (upper.indexOf('RIGHT') >= 0) return 'right';
    }
    return 'unknown';
}

function decodeIndicators(status1, status2) {
    const states = [];
    [status1, status2].forEach(function (status) {
        if (!status) return;
        states.push(decodeOne(status.controlIndicateDirection, CONTROL));
        states.push(decodeOne(status.activeFunctionIndicateDirection, ACTIVE));
    });
    if (states.indexOf('hazard') >= 0) return 'hazard';
    const left = states.indexOf('left') >= 0;
    const right = states.indexOf('right') >= 0;
    if (left && right) return 'hazard';
    if (left) return 'left';
    if (right) return 'right';
    return 'off';
}

function createIndicatorStateMachine(options) {
    const holdMs = options && options.holdMs ? options.holdMs : 900;
    let direction = null;
    let lastSeen = 0;
    let lastPerspective = 3;

    function apply(nextDirection, nowMs) {
        if (nextDirection === 'hazard') {
            direction = null;
            return { visible: false, perspective: null, reason: 'hazard', lastPerspective: lastPerspective };
        }
        if (nextDirection === 'left' || nextDirection === 'right') {
            const perspective = nextDirection === 'left' ? 3 : 4;
            const changed = direction !== null && direction !== nextDirection;
            direction = nextDirection;
            lastSeen = nowMs;
            lastPerspective = perspective;
            return {
                visible: true,
                perspective: perspective,
                reason: changed ? 'direction_changed' : 'active',
                lastPerspective: lastPerspective
            };
        }
        if (direction !== null && nowMs - lastSeen < holdMs) {
            return {
                visible: true,
                perspective: lastPerspective,
                reason: 'hold',
                lastPerspective: lastPerspective
            };
        }
        direction = null;
        return { visible: false, perspective: null, reason: 'timeout', lastPerspective: lastPerspective };
    }

    return {
        update: function (status1, status2, nowMs) {
            return apply(decodeIndicators(status1, status2), nowMs);
        },
        tick: function (nowMs) {
            return apply('off', nowMs);
        },
        snapshot: function () {
            return {
                direction: direction,
                lastPerspective: lastPerspective,
                lastSeen: lastSeen,
                visible: direction !== null
            };
        }
    };
}

module.exports = { decodeIndicators, createIndicatorStateMachine };
```

`app/package/javascript/indicator-adapter.js`：

```javascript
'use strict';

function unwrapStatus(value) {
    if (Array.isArray(value)) return value[0] || null;
    if (value && value.status && typeof value.status === 'object') return value.status;
    if (value && value.value && typeof value.value === 'object') return value.value;
    return value || null;
}

function createIndicatorAdapter(proxy, onChange, options) {
    const opts = options || {};
    let status1 = null;
    let status2 = null;
    let started = false;
    const unsubscribers = [];

    function emit() {
        if (typeof onChange === 'function') onChange(status1, status2);
    }

    function setStatus(index, value) {
        if (index === 1) status1 = unwrapStatus(value);
        else status2 = unwrapStatus(value);
        emit();
    }

    function bind(name, index) {
        const property = proxy && proxy[name];
        if (!property) return;
        if (typeof property.subscribe === 'function') {
            const off = property.subscribe(function (value) { setStatus(index, value); });
            if (typeof off === 'function') unsubscribers.push(off);
        } else if (typeof property.on === 'function') {
            const handler = function (value) { setStatus(index, value); };
            property.on('change', handler);
            unsubscribers.push(function () {
                if (typeof property.off === 'function') property.off('change', handler);
            });
        }
        if (typeof property.getValue === 'function') {
            Promise.resolve().then(function () { return property.getValue(); }).then(function (value) {
                if (value !== undefined) setStatus(index, value);
            }).catch(function () {});
        }
    }

    return {
        start: function () {
            if (started) return;
            started = true;
            bind('StatusFunctionsIndicators', 1);
            bind('StatusFunctionsIndicators2', 2);
        },
        stop: function () {
            while (unsubscribers.length) {
                const off = unsubscribers.pop();
                try { off(); } catch (err) { /* ignore platform unsubscribe errors */ }
            }
            started = false;
        },
        snapshot: function () {
            return { status1: status1, status2: status2 };
        }
    };
}

module.exports = { createIndicatorAdapter: createIndicatorAdapter, unwrapStatus: unwrapStatus };
```

`app/package/javascript/conflict.js`：

```javascript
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
```

`app/package/javascript/camera-adapter.js`：

```javascript
'use strict';

function CameraError(code, message) {
    Error.call(this, message);
    this.name = 'CameraError';
    this.code = code;
    this.message = message;
}
CameraError.prototype = Object.create(Error.prototype);
CameraError.prototype.constructor = CameraError;

function isPromise(value) {
    return value && typeof value.then === 'function';
}

function createCameraAdapter(proxy, options) {
    const opts = options || {};
    const defaultTimeout = opts.timeoutMs || 4000;
    const schedule = opts.setTimeout || setTimeout;
    const cancel = opts.clearTimeout || clearTimeout;

    function invoke(method, arg, timeoutMs) {
        return new Promise(function (resolve, reject) {
            if (!proxy || typeof proxy[method] !== 'function') {
                reject(new CameraError('camera_unavailable', 'ICAM2Proxy.' + method + ' unavailable'));
                return;
            }
            let settled = false;
            let timer = null;
            function finish(err, value) {
                if (settled) return;
                settled = true;
                if (timer !== null) cancel(timer);
                if (err) {
                    reject(err instanceof CameraError ? err :
                        new CameraError('camera_call_failed', err.message || String(err)));
                } else {
                    resolve(value);
                }
            }
            timer = schedule(function () {
                finish(new CameraError('camera_timeout', method + ' timed out'));
            }, timeoutMs || defaultTimeout);
            try {
                const result = proxy[method].length >= 2 ?
                    proxy[method](arg, function (err, value) {
                        if (err) finish(err);
                        else finish(null, value);
                    }) :
                    proxy[method](arg);
                if (isPromise(result)) {
                    result.then(function (value) { finish(null, value); }, function (err) { finish(err); });
                } else if (result !== undefined) {
                    finish(null, result);
                }
            } catch (err) {
                finish(err);
            }
        });
    }

    function cookieOf(result) {
        const cookie = result && typeof result === 'object' ? result.cookie : result;
        if (typeof cookie !== 'number' || !isFinite(cookie) || Math.floor(cookie) !== cookie ||
            cookie < 0 || cookie > 0xffffffff) {
            throw new CameraError('invalid_cookie', 'ICAM2Proxy returned an invalid cookie');
        }
        return cookie;
    }

    return {
        attach: function (timeoutMs) {
            return invoke('clientAttach', { type: 'CLIENT_INDIRECT' }, timeoutMs).then(cookieOf);
        },
        changeState: function (cookie, desiredState, timeoutMs) {
            return invoke('changeState', { cookie: cookie, desiredState: desiredState }, timeoutMs);
        },
        detach: function (cookie, timeoutMs) {
            return invoke('clientDetach', { cookie: cookie }, timeoutMs);
        }
    };
}

module.exports = { CameraError: CameraError, createCameraAdapter: createCameraAdapter };
```

`app/package/javascript/camera-session.js`：

```javascript
'use strict';
const { CameraError } = require('./camera-adapter');

function createCameraSession(options) {
    const opts = options || {};
    const adapter = opts.adapter;
    const cookieStore = opts.cookieStore || null;
    const warmupMs = opts.warmupMs === undefined ? 10000 : opts.warmupMs;
    const now = opts.now || Date.now;
    const onState = opts.onState || function () {};
    let cookie = null;
    let state = 'DETACHED';
    let warmupUntil = 0;
    let lastPerspective = 3;
    let activePerspective = null;
    let reason = 'initial';

    function snapshot() {
        return {
            state: state,
            cookie: cookie,
            warmupUntil: warmupUntil,
            lastPerspective: lastPerspective,
            activePerspective: activePerspective,
            reason: reason
        };
    }

    function setState(next, nextReason) {
        state = next;
        reason = nextReason;
        onState(snapshot());
    }

    function saveCookie(value) {
        cookie = value;
        if (cookieStore) cookieStore.save(value);
    }

    function clearCookie() {
        cookie = null;
        if (cookieStore) cookieStore.clear();
    }

    async function recoverStale() {
        if (cookie !== null) return;
        const stored = cookieStore ? cookieStore.load() : null;
        if (stored === null || stored === undefined) return;
        cookie = stored;
        try {
            await adapter.detach(stored);
            clearCookie();
        } catch (err) {
            setState('UNCERTAIN', 'stale_cookie_detach_failed');
            throw err;
        }
    }

    async function attach() {
        if (state === 'UNCERTAIN') {
            throw new CameraError('camera_uncertain', 'camera state is uncertain; cleanup required');
        }
        if (cookie !== null) return cookie;
        try {
            const value = await adapter.attach();
            saveCookie(value);
            warmupUntil = now() + warmupMs;
            activePerspective = null;
            setState('PREWARM', 'attached');
            return value;
        } catch (err) {
            setState('UNCERTAIN', err.code || 'attach_failed');
            throw err;
        }
    }

    async function prewarm() {
        await recoverStale();
        return attach();
    }

    async function cleanupUncertain() {
        if (cookie === null) return false;
        try {
            await adapter.detach(cookie);
            clearCookie();
            setState('DETACHED', 'recovered');
            return true;
        } catch (err) {
            setState('UNCERTAIN', 'cleanup_failed');
            return false;
        }
    }

    async function activate(perspective) {
        if (perspective !== 3 && perspective !== 4) {
            throw new CameraError('invalid_perspective', 'perspective must be 3 or 4');
        }
        if (state === 'UNCERTAIN') {
            throw new CameraError('camera_uncertain', 'camera state is uncertain; cleanup required');
        }
        if (cookie === null || now() < warmupUntil) {
            throw new CameraError('not_warm', 'camera is not warm yet');
        }
        try {
            await adapter.changeState(cookie, {
                application: 'DR_ACTIVE',
                mode: 'MODE_MOSAIK',
                perspective: perspective
            });
            activePerspective = perspective;
            lastPerspective = perspective;
            setState('ACTIVE', 'active');
        } catch (err) {
            setState('UNCERTAIN', err.code || 'change_state_failed');
            await cleanupUncertain();
            throw err;
        }
    }

    async function standby(perspective) {
        if (state !== 'ACTIVE' || cookie === null) {
            activePerspective = null;
            return;
        }
        const selected = perspective === 3 || perspective === 4 ? perspective : lastPerspective;
        try {
            await adapter.changeState(cookie, {
                application: 'DR_STANDBY',
                mode: 'MODE_MOSAIK',
                perspective: selected
            });
            activePerspective = null;
            lastPerspective = selected;
            setState('PREWARM', 'standby');
        } catch (err) {
            setState('UNCERTAIN', err.code || 'standby_failed');
            await cleanupUncertain();
            throw err;
        }
    }

    async function yieldSession() {
        if (state === 'ACTIVE') {
            try {
                await standby(lastPerspective);
            } catch (err) {
                // standby() already attempted cleanup; detach below only when a cookie remains.
            }
        }
        if (cookie !== null) {
            try {
                await adapter.detach(cookie);
                clearCookie();
                setState('DETACHED', 'yielded');
            } catch (err) {
                setState('UNCERTAIN', 'yield_detach_failed');
                throw err;
            }
        } else if (state !== 'UNCERTAIN') {
            setState('DETACHED', 'yielded');
        }
    }

    function isWarm(at) {
        return cookie !== null && state !== 'UNCERTAIN' && (at === undefined ? now() : at) >= warmupUntil;
    }

    return {
        prewarm: prewarm,
        activate: activate,
        standby: standby,
        yield: yieldSession,
        release: yieldSession,
        isWarm: isWarm,
        snapshot: snapshot,
        cleanupUncertain: cleanupUncertain
    };
}

module.exports = { createCameraSession: createCameraSession };
```

`app/package/javascript/priority.js`：

```javascript
'use strict';

const FACTORY_NAME = /^(TOPREARVIEW|SIDEVIEW|RFK|OFFROAD|REMOTE360)$/i;
const FACTORY_NUMBER = [1, 2, 3, 20, 60];

function unwrap(value) {
    return value && typeof value === 'object' ? (value.name || value.value) : value;
}

function normalizeMode(value) {
    const v = unwrap(value);
    if (v === 50 || v === '50') return 'MODE_MOSAIK';
    return typeof v === 'string' ? v.toUpperCase() : v;
}

function classifyCameraState(state, expected) {
    if (!state) return { yield: false, reason: 'no_state' };
    const v = state.v || state;
    const rawApp = unwrap(v.application);
    const appText = typeof rawApp === 'string' ? rawApp.toUpperCase() : '';
    const appNumber = typeof rawApp === 'number' ? rawApp : Number(rawApp);
    const mode = normalizeMode(v.mode);
    const perspective = Number(unwrap(v.perspective));

    if (FACTORY_NAME.test(appText)) return { yield: true, reason: 'factory_camera' };
    if (typeof rawApp === 'number' && FACTORY_NUMBER.indexOf(rawApp) >= 0) {
        return { yield: true, reason: 'factory_camera' };
    }
    if (appText === 'DR_ACTIVE' || rawApp === 51 || rawApp === '51') {
        const ours = expected && expected.active && mode === 'MODE_MOSAIK' && perspective === expected.perspective;
        return ours ? { yield: false, reason: 'self_active' } : { yield: true, reason: 'other_active' };
    }
    if (appText === 'DR_STANDBY' || rawApp === 50 || rawApp === '50') {
        const idle = mode === 'MODE_MOSAIK' && perspective === 7;
        const selfStandby = expected && expected.active && mode === 'MODE_MOSAIK' && perspective === expected.perspective;
        return idle || selfStandby ? { yield: false, reason: 'idle_standby' } : { yield: true, reason: 'other_standby' };
    }
    if (appText === 'OFF' || rawApp === 0 || rawApp === '0') return { yield: false, reason: 'off' };
    if (!isNaN(appNumber) && FACTORY_NUMBER.indexOf(appNumber) >= 0) {
        return { yield: true, reason: 'factory_camera' };
    }
    return { yield: true, reason: 'unknown_camera_state' };
}

function classifyPriority(input) {
    const data = input || {};
    if (data.conflict) return { yield: true, reason: 'turnview_conflict' };
    if (data.parkingActive) return { yield: true, reason: 'parking_active' };
    if (data.reverseActive) return { yield: true, reason: 'reverse_active' };
    return classifyCameraState(data.cameraState, data.expected);
}

module.exports = { classifyCameraState, classifyPriority };
```

`app/package/javascript/controller.js`：

```javascript
'use strict';
const { createIndicatorStateMachine } = require('./indicators');
const { classifyPriority } = require('./priority');

const MAX_BACKOFF_MS = 10000;

function cameraBackoff(attempt) {
    return Math.min(MAX_BACKOFF_MS, 1000 * Math.pow(2, Math.max(0, attempt - 1)));
}

function displayBackoff(attempt) {
    if (attempt <= 1) return 1000;
    if (attempt === 2) return 2000;
    if (attempt === 3) return 4000;
    return MAX_BACKOFF_MS;
}

function cloneConfig(config) {
    return {
        mgu: Object.assign({}, config.mgu),
        cluster: Object.assign({}, config.cluster),
        prewarmAttach: config.prewarmAttach !== false
    };
}

function createController(options) {
    const opts = options || {};
    if (!opts.camera || !opts.display) throw new Error('camera and display are required');
    const camera = opts.camera;
    const display = opts.display;
    const now = opts.now || Date.now;
    const onState = opts.onState || function () {};
    const indicator = opts.indicator || createIndicatorStateMachine({ holdMs: 900 });

    let config = cloneConfig(opts.config || {
        mgu: { enabled: true, x: 640, y: 432, w: 640, h: 240, radius: 16 },
        cluster: { enabled: true, x: 544, y: 36, w: 544, h: 204 },
        prewarmAttach: true
    });
    let priority = { yield: false, reason: 'none' };
    let indicatorOutput = {
        visible: false,
        perspective: null,
        reason: 'off',
        lastPerspective: 3
    };
    let state = 'DISABLED';
    let reason = 'initial';
    let error = null;
    let perspective = null;
    let cameraFailure = null;
    let displayFailure = null;
    let lastConfigureKey = null;
    let stopped = false;
    let queue = Promise.resolve();

    function screensEnabled() {
        return !!(config.mgu.enabled || config.cluster.enabled);
    }

    function displayConfig() {
        return { mgu: Object.assign({}, config.mgu), cluster: Object.assign({}, config.cluster) };
    }

    function snapshot() {
        return {
            state: state,
            reason: reason,
            error: error,
            perspective: perspective,
            config: cloneConfig(config),
            priority: { yield: priority.yield, reason: priority.reason },
            indicator: {
                visible: indicatorOutput.visible,
                perspective: indicatorOutput.perspective,
                reason: indicatorOutput.reason,
                lastPerspective: indicatorOutput.lastPerspective
            },
            retryAt: cameraFailure ? cameraFailure.nextAt : (displayFailure ? displayFailure.nextAt : null),
            retryAttempts: cameraFailure ? cameraFailure.attempts : (displayFailure ? displayFailure.attempts : 0),
            camera: camera.snapshot ? camera.snapshot() : null
        };
    }

    function setState(next, nextReason, nextError, nextPerspective) {
        state = next;
        reason = nextReason;
        error = nextError || null;
        perspective = nextPerspective === undefined ? null : nextPerspective;
        onState(snapshot());
    }

    async function configureDisplay() {
        const payload = displayConfig();
        const key = JSON.stringify(payload);
        if (key === lastConfigureKey) return;
        await display.configure(payload);
        lastConfigureKey = key;
    }

    async function safeHide() {
        await display.hide();
    }

    function recordCameraFailure(err, at) {
        const attempts = cameraFailure ? cameraFailure.attempts + 1 : 1;
        const code = err && err.code ? err.code : 'camera_failed';
        cameraFailure = { attempts: attempts, code: code, nextAt: at + cameraBackoff(attempts) };
        setState('FAULT', 'camera_retry_wait', code, null);
    }

    function recordDisplayFailure(err, at) {
        const attempts = displayFailure ? displayFailure.attempts + 1 : 1;
        const code = err && err.code ? err.code : 'display_failed';
        displayFailure = { attempts: attempts, code: code, nextAt: at + displayBackoff(attempts) };
        setState('FAULT', 'display_retry_wait', code, null);
    }

    async function releaseForFault() {
        try { await safeHide(); } catch (err) { /* display is already failed */ }
        try { await camera.release(); } catch (err) { /* camera recovery is retried by caller */ }
    }

    async function reconcile(at) {
        if (stopped) return;
        if (!screensEnabled()) {
            cameraFailure = null;
            displayFailure = null;
            await configureDisplay();
            await safeHide();
            await camera.release();
            setState('DISABLED', 'screens_disabled', null, null);
            return;
        }

        await configureDisplay();

        if (priority.yield) {
            await safeHide();
            await camera.release();
            if (priority.reason === 'turnview_conflict') {
                setState('FAULT', 'turnview_conflict', 'turnview_conflict', null);
            } else {
                setState('YIELD', priority.reason, null, null);
            }
            return;
        }

        if (cameraFailure && at < cameraFailure.nextAt) {
            await safeHide();
            setState('FAULT', 'camera_retry_wait', cameraFailure.code, null);
            return;
        }
        if (displayFailure && at < displayFailure.nextAt) {
            await safeHide();
            setState('FAULT', 'display_retry_wait', displayFailure.code, null);
            return;
        }

        const wanted = indicatorOutput.visible ? indicatorOutput.perspective : null;
        if (wanted !== 3 && wanted !== 4) {
            await safeHide();
            let cameraSnap = camera.snapshot ? camera.snapshot() : null;
            if (cameraSnap && cameraSnap.state === 'ACTIVE') {
                try {
                    await camera.standby(indicatorOutput.lastPerspective || 3);
                    cameraSnap = camera.snapshot ? camera.snapshot() : null;
                } catch (err) {
                    await safeHide();
                    recordCameraFailure(err, at);
                    return;
                }
            }
            if (config.prewarmAttach) {
                try {
                    await camera.prewarm();
                    cameraFailure = null;
                } catch (err) {
                    await safeHide();
                    recordCameraFailure(err, at);
                    return;
                }
            } else {
                const hasSession = !cameraSnap || cameraSnap.state !== 'DETACHED';
                if (hasSession) {
                    try {
                        await camera.release();
                        cameraFailure = null;
                    } catch (err) {
                        await safeHide();
                        recordCameraFailure(err, at);
                        return;
                    }
                }
            }
            setState('PREWARM', 'no_indicator', null, null);
            return;
        }

        try {
            await camera.prewarm();
            cameraFailure = null;
        } catch (err) {
            await safeHide();
            recordCameraFailure(err, at);
            return;
        }

        if (!camera.isWarm(at)) {
            await safeHide();
            setState('PREWARM', 'warming', null, null);
            return;
        }

        try {
            await camera.activate(wanted);
            await display.show(wanted);
            displayFailure = null;
            setState('ACTIVE', 'showing', null, wanted);
        } catch (err) {
            await releaseForFault();
            recordDisplayFailure(err, at);
        }
    }

    function enqueue(task) {
        const run = queue.then(task, task);
        queue = run.catch(function (err) {
            setState('FAULT', 'internal_error', err && err.code ? err.code : 'internal_error', null);
            return snapshot();
        });
        return run;
    }

    return {
        setConfig: function (nextConfig) {
            config = cloneConfig(nextConfig);
            return enqueue(function () {
                return reconcile(now()).then(snapshot);
            });
        },
        setContext: function (context) {
            const previousYield = priority.yield;
            priority = classifyPriority(context || {});
            if (previousYield && !priority.yield) {
                cameraFailure = null;
                displayFailure = null;
            }
            return enqueue(function () {
                return reconcile(now()).then(snapshot);
            });
        },
        updateIndicators: function (status1, status2, at) {
            const when = at === undefined ? now() : at;
            indicatorOutput = indicator.update(status1, status2, when);
            return enqueue(function () {
                return reconcile(when).then(snapshot);
            });
        },
        tick: function (at) {
            const when = at === undefined ? now() : at;
            indicatorOutput = indicator.tick(when);
            return enqueue(function () {
                return reconcile(when).then(snapshot);
            });
        },
        stop: function () {
            stopped = true;
            return enqueue(async function () {
                try { await safeHide(); } catch (err) { /* best effort */ }
                try { await camera.release(); } catch (err) { /* best effort */ }
                setState('DISABLED', 'stopped', null, null);
                return snapshot();
            });
        },
        flush: function () {
            return queue.then(snapshot);
        },
        snapshot: snapshot
    };
}

module.exports = { createController: createController, cameraBackoff: cameraBackoff, displayBackoff: displayBackoff };
```

`app/package/javascript/control-client.js`：

```javascript
'use strict';

const EventEmitter = require('events').EventEmitter;
const net = require('net');
const paths = require('./paths');

const DEFAULT_SOCKET = paths.DEFAULT_CONTROL_SOCKET;
const DEFAULT_REQUEST_TIMEOUT_MS = 5000;
const DEFAULT_RECONNECT_MS = 500;
const MAX_LINE_BYTES = 65536;

function controlError(code, message) {
    const err = new Error(message || code);
    err.code = code;
    return err;
}

function createControlClient(options) {
    const opts = options || {};
    const socketPath = opts.socketPath || paths.resolvePaths(opts.env).controlSocket || DEFAULT_SOCKET;
    const createConnection = opts.createConnection || function (path) {
        return net.createConnection(path);
    };
    const schedule = opts.setTimeout || setTimeout;
    const cancel = opts.clearTimeout || clearTimeout;
    const requestTimeoutMs = opts.requestTimeoutMs || DEFAULT_REQUEST_TIMEOUT_MS;
    const reconnectMs = opts.reconnectMs || DEFAULT_RECONNECT_MS;
    const client = new EventEmitter();

    let active = false;
    let closed = false;
    let socket = null;
    let connected = false;
    let connecting = false;
    let inbuf = Buffer.alloc(0);
    let inFlight = null;
    let queue = [];
    let reconnectTimer = null;
    let connectTimer = null;
    let reconnects = 0;
    let lastError = null;
    let reported = false;

    function clearReconnectTimer() {
        if (reconnectTimer !== null) {
            cancel(reconnectTimer);
            reconnectTimer = null;
        }
    }

    function clearConnectTimer() {
        if (connectTimer !== null) {
            cancel(connectTimer);
            connectTimer = null;
        }
    }

    function rejectPending(code, message) {
        if (inFlight) {
            const current = inFlight;
            inFlight = null;
            if (current.timer !== null) {
                cancel(current.timer);
                current.timer = null;
            }
            current.reject(controlError(code, message));
        }
        while (queue.length) {
            queue.shift().reject(controlError(code, message));
        }
    }

    function emitUnavailable(reason) {
        if (reported) return;
        reported = true;
        client.emit('unavailable', {
            code: 'control_unavailable',
            reason: reason || lastError || 'disconnected'
        });
    }

    function scheduleReconnect() {
        if (!active || closed || reconnectTimer !== null) return;
        reconnects += 1;
        reconnectTimer = schedule(function () {
            reconnectTimer = null;
            openSocket();
        }, reconnectMs);
    }

    function handleDown(current, reason) {
        if (socket !== current) return;
        socket = null;
        connected = false;
        connecting = false;
        clearConnectTimer();
        inbuf = Buffer.alloc(0);
        lastError = reason || lastError || 'disconnected';
        rejectPending('control_unavailable', lastError);
        emitUnavailable(lastError);
        if (active && !closed) scheduleReconnect();
    }

    function sendNext() {
        if (!connected || !socket || inFlight || queue.length === 0) return;
        const request = queue.shift();
        inFlight = request;
        request.timer = schedule(function () {
            if (inFlight !== request) return;
            request.timer = null;
            lastError = 'request_timeout';
            const current = socket;
            rejectPending('control_timeout', 'control request timed out');
            if (current) {
                try { current.destroy(); } catch (err) { /* ignore socket cleanup error */ }
                handleDown(current, 'request_timeout');
            }
        }, requestTimeoutMs);
        try {
            socket.write(request.line + '\n');
        } catch (err) {
            lastError = err && err.message ? err.message : 'write_failed';
            const current = socket;
            rejectPending('control_unavailable', lastError);
            if (current) {
                try { current.destroy(); } catch (cleanupErr) { /* ignore socket cleanup error */ }
                handleDown(current, lastError);
            }
        }
    }

    function onResponse(line) {
        let message;
        try {
            message = JSON.parse(line);
        } catch (err) {
            lastError = 'invalid_response';
            return;
        }
        if (!message || typeof message !== 'object') return;
        if (message.event && !Object.prototype.hasOwnProperty.call(message, 'ok')) {
            client.emit('event', message);
            return;
        }
        if (!inFlight) return;
        const request = inFlight;
        inFlight = null;
        if (request.timer !== null) {
            cancel(request.timer);
            request.timer = null;
        }
        if (message.ok) {
            request.resolve(message.status);
        } else {
            const code = message.error || 'control_error';
            request.reject(controlError(code, message.message || code));
        }
        sendNext();
    }

    function onData(chunk) {
        const piece = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
        inbuf = inbuf.length ? Buffer.concat([inbuf, piece]) : piece;
        while (true) {
            const pos = inbuf.indexOf(10);
            if (pos < 0) break;
            const lineBuf = inbuf.slice(0, pos);
            inbuf = inbuf.slice(pos + 1);
            if (lineBuf.length > MAX_LINE_BYTES) {
                const current = socket;
                if (current) {
                    try { current.destroy(); } catch (err) { /* ignore socket cleanup error */ }
                    handleDown(current, 'line_too_long');
                }
                return;
            }
            const line = lineBuf.toString('utf8').replace(/\r$/, '');
            if (line) onResponse(line);
        }
        if (inbuf.length > MAX_LINE_BYTES) {
            const current = socket;
            if (current) {
                try { current.destroy(); } catch (err) { /* ignore socket cleanup error */ }
                handleDown(current, 'line_too_long');
            }
        }
    }

    function openSocket() {
        if (!active || closed || socket) return;
        let next;
        connecting = true;
        reported = false;
        try {
            next = createConnection(socketPath);
        } catch (err) {
            connecting = false;
            lastError = err && err.message ? err.message : 'connect_failed';
            emitUnavailable(lastError);
            scheduleReconnect();
            return;
        }
        socket = next;
        connectTimer = schedule(function () {
            connectTimer = null;
            if (socket !== next || connected) return;
            lastError = 'connect_timeout';
            try { next.destroy(); } catch (err) { /* ignore socket cleanup error */ }
            handleDown(next, lastError);
        }, requestTimeoutMs);
        next.on('connect', function () {
            if (socket !== next) return;
            clearConnectTimer();
            connected = true;
            connecting = false;
            reported = false;
            lastError = null;
            client.emit('ready', { socketPath: socketPath });
            sendNext();
        });
        next.on('data', function (chunk) {
            if (socket === next) onData(chunk);
        });
        next.on('error', function (err) {
            if (socket !== next) return;
            lastError = err && err.code ? err.code : (err && err.message ? err.message : 'socket_error');
            emitUnavailable(lastError);
            handleDown(next, lastError);
        });
        next.on('close', function () {
            if (socket !== next) return;
            handleDown(next, lastError || 'disconnected');
        });
    }

    function request(cmd, payload) {
        return new Promise(function (resolve, reject) {
            if (closed) {
                reject(controlError('control_client_closed', 'control client is closed'));
                return;
            }
            if (!active) {
                reject(controlError('control_unavailable', 'control client is not started'));
                return;
            }
            const body = Object.assign({ cmd: cmd }, payload || {});
            queue.push({
                line: JSON.stringify(body),
                resolve: resolve,
                reject: reject,
                timer: null
            });
            sendNext();
        });
    }

    client.configure = function (config) {
        return request('configure', { config: config });
    };
    client.show = function (perspective) {
        return request('show', { perspective: perspective });
    };
    client.hide = function () {
        return request('hide', {});
    };
    client.status = function () {
        return request('status', {});
    };
    client.start = function () {
        if (closed || active) return client;
        active = true;
        reconnects = 0;
        reported = false;
        openSocket();
        return client;
    };
    client.close = function () {
        if (closed) return client;
        closed = true;
        active = false;
        clearReconnectTimer();
        clearConnectTimer();
        rejectPending('control_client_closed', 'control client is closed');
        const current = socket;
        socket = null;
        connected = false;
        connecting = false;
        inbuf = Buffer.alloc(0);
        if (current) {
            try { current.destroy(); } catch (err) { /* ignore socket cleanup error */ }
        }
        return client;
    };
    client.snapshot = function () {
        return {
            socketPath: socketPath,
            active: active,
            closed: closed,
            connected: connected,
            connecting: connecting,
            inFlight: !!inFlight,
            queued: queue.length,
            reconnects: reconnects,
            lastError: lastError
        };
    };

    return client;
}

module.exports = {
    DEFAULT_SOCKET: DEFAULT_SOCKET,
    DEFAULT_REQUEST_TIMEOUT_MS: DEFAULT_REQUEST_TIMEOUT_MS,
    DEFAULT_RECONNECT_MS: DEFAULT_RECONNECT_MS,
    controlError: controlError,
    createControlClient: createControlClient
};
```

`app/package/javascript/bridge-supervisor.js`：

```javascript
'use strict';

const childProcess = require('child_process');
const pathsModule = require('./paths');

const DEFAULT_BACKOFF_MS = [1000, 2000, 4000, 10000];

function copyEnv(env) {
    const result = {};
    Object.keys(env || {}).forEach(function (key) {
        result[key] = env[key];
    });
    return result;
}

function createBridgeSupervisor(options) {
    const opts = options || {};
    const spawnFn = opts.spawn || childProcess.spawn;
    const paths = opts.paths || pathsModule.resolvePaths(opts.env);
    const script = opts.bridgeScript || paths.bridgeScript || pathsModule.DEFAULT_BRIDGE_SCRIPT;
    const backoff = opts.backoffMs && opts.backoffMs.length ? opts.backoffMs : DEFAULT_BACKOFF_MS;
    const schedule = opts.setTimeout || setTimeout;
    const cancel = opts.clearTimeout || clearTimeout;

    let started = false;
    let child = null;
    let timer = null;
    let failures = 0;
    let lastError = null;
    let spawnCount = 0;

    function buildEnv() {
        const env = copyEnv(opts.env || process.env);
        if (paths.controlSocket) env.SIDEDUAL_CONTROL_SOCKET = paths.controlSocket;
        if (paths.receiverSocket) env.SIDEDUAL_RECEIVER_SOCKET = paths.receiverSocket;
        if (paths.ringPath) env.SIDEDUAL_RING_PATH = paths.ringPath;
        if (paths.clusterSocket) env.SIDEDUAL_CLUSTER_SOCKET = paths.clusterSocket;
        if (paths.dataDir) env.SIDEDUAL_DATA_DIR = paths.dataDir;
        if (paths.pollMs !== undefined && paths.pollMs !== null) env.SIDEDUAL_POLL_MS = String(paths.pollMs);
        if (paths.mguSocket) env.MGU_RENDER_SOCKET = paths.mguSocket;
        return env;
    }

    function scheduleRestart() {
        if (!started || timer !== null) return;
        const index = Math.min(failures > 0 ? failures - 1 : 0, backoff.length - 1);
        const delay = backoff[index];
        timer = schedule(function () {
            timer = null;
            if (started) spawnChild();
        }, delay);
    }

    function handleDown(current, reason) {
        if (child !== current) return;
        child = null;
        failures += 1;
        if (reason) lastError = reason;
        if (started) scheduleRestart();
    }

    function spawnChild() {
        if (!started || child !== null) return;
        let next;
        try {
            next = spawnFn(process.execPath, [script], {
                env: buildEnv(),
                stdio: 'ignore'
            });
            spawnCount += 1;
        } catch (err) {
            failures += 1;
            lastError = err && err.message ? err.message : String(err);
            scheduleRestart();
            return;
        }
        child = next;
        if (next && typeof next.on === 'function') {
            next.on('error', function (err) {
                handleDown(next, err && err.message ? err.message : String(err));
            });
            next.on('exit', function (code, signal) {
                const reason = signal ? 'signal ' + signal : 'exit ' + code;
                handleDown(next, reason);
            });
        }
    }

    const supervisor = {
        start: function () {
            if (started) return supervisor;
            started = true;
            failures = 0;
            lastError = null;
            spawnChild();
            return supervisor;
        },
        stop: function () {
            started = false;
            if (timer !== null) {
                cancel(timer);
                timer = null;
            }
            const current = child;
            child = null;
            if (current && typeof current.kill === 'function') {
                try {
                    current.kill('SIGTERM');
                } catch (err) {
                    lastError = err && err.message ? err.message : String(err);
                }
            }
            return supervisor;
        },
        snapshot: function () {
            return {
                started: started,
                running: !!child,
                pid: child && child.pid ? child.pid : null,
                spawnCount: spawnCount,
                failures: failures,
                lastError: lastError,
                restartScheduled: timer !== null
            };
        }
    };

    return supervisor;
}

module.exports = {
    DEFAULT_BACKOFF_MS: DEFAULT_BACKOFF_MS,
    createBridgeSupervisor: createBridgeSupervisor
};
```

`app/package/javascript/hmi-text.js`：

```javascript
'use strict';

const SLOT_COUNT = 256;

function slotId(index) {
    return 'SID_CN_DYNAMIC_' + ('0000' + index).slice(-4);
}

function isAscii(text) {
    return /^[\x20-\x7e]*$/.test(text);
}

function createHmiText(options) {
    const opts = options || {};
    const maxSlots = opts.maxSlots === undefined ? SLOT_COUNT : opts.maxSlots;
    const componentSlots = new WeakMap();
    let allocated = 0;

    function set(component, row, cell, text) {
        if (!component || typeof component.setValue !== 'function') {
            return Promise.reject(new Error('HMI component is unavailable'));
        }
        const value = text === undefined || text === null ? '' : String(text);
        if (isAscii(value)) {
            return component.setValue(row, cell, value, 'Text');
        }
        if (typeof component.getStringBundle !== 'function') {
            return Promise.reject(new Error('HMI StringBundle is unavailable'));
        }
        let slots = componentSlots.get(component);
        if (!slots) {
            slots = new Map();
            componentSlots.set(component, slots);
        }
        const key = String(row) + ':' + String(cell);
        let sid = slots.get(key);
        if (!sid) {
            if (allocated >= maxSlots) {
                const err = new Error('HMI dynamic text slots exhausted');
                err.code = 'text_slots_exhausted';
                return Promise.reject(err);
            }
            sid = slotId(allocated);
            allocated += 1;
            slots.set(key, sid);
        }
        const strings = {};
        strings[sid] = value;
        const bundle = component.getStringBundle();
        return Promise.resolve(bundle.setStrings(strings)).then(function () {
            return component.setValue(row, cell, sid, 'StringId');
        });
    }

    return { set: set };
}

module.exports = {
    SLOT_COUNT: SLOT_COUNT,
    slotId: slotId,
    createHmiText: createHmiText
};
```

`app/package/javascript/ui.js`：

```javascript
'use strict';

const configModule = require('./config');

const BUTTON_NAMES = [
    'BTN_MGU',
    'BTN_CLUSTER',
    'BTN_WIDTH_MINUS',
    'BTN_WIDTH_PLUS',
    'BTN_X_MINUS',
    'BTN_X_PLUS',
    'BTN_Y_MINUS',
    'BTN_Y_PLUS',
    'BTN_RADIUS_MINUS',
    'BTN_RADIUS_PLUS',
    'BTN_SAVE',
    'BTN_RESET'
];

const STATUS_TEXT = {
    zh_CN: {
        turnview_conflict: 'Turn View 冲突，请停用 Turn View',
        mgu_unavailable: '车机屏不可用',
        cluster_unavailable: '仪表屏不可用',
        cluster_no_slot: '仪表屏无可用视频槽位',
        frame_stale: '视频帧已过期',
        warming: '摄像头预热中',
        hazard: '双闪：已隐藏',
        left: '左转向：左侧视图',
        right: '右转向：右侧视图',
        off: '侧视已关闭'
    },
    en_US: {
        turnview_conflict: 'Turn View conflict: disable Turn View',
        mgu_unavailable: 'MGU display unavailable',
        cluster_unavailable: 'Cluster display unavailable',
        cluster_no_slot: 'No cluster video slot available',
        frame_stale: 'Video frame is stale',
        warming: 'Camera warming up',
        hazard: 'Hazard lights: hidden',
        left: 'Left side view',
        right: 'Right side view',
        off: 'Side View off'
    }
};

const BUTTON_TEXT = {
    zh_CN: {
        mguOn: '车机屏：开',
        mguOff: '车机屏：关',
        clusterOn: '仪表屏：开',
        clusterOff: '仪表屏：关'
    },
    en_US: {
        mguOn: 'MGU: on',
        mguOff: 'MGU: off',
        clusterOn: 'Cluster: on',
        clusterOff: 'Cluster: off'
    }
};

function clone(value) {
    return JSON.parse(JSON.stringify(value));
}

function resolveComponent(components, name) {
    if (!components) return null;
    if (typeof components === 'function') return components(name) || null;
    if (typeof components.get === 'function') return components.get(name) || null;
    if (components[name]) return components[name];
    return null;
}

function endpointUnavailable(endpoint) {
    if (!endpoint || typeof endpoint !== 'object') return false;
    return endpoint.ready === false || endpoint.connected === false;
}

function hasText(value, needle) {
    return typeof value === 'string' && value.toLowerCase().indexOf(needle.toLowerCase()) >= 0;
}

function bridgeEvent(bridgeStatus) {
    if (!bridgeStatus) return null;
    return bridgeStatus.lastEvent || bridgeStatus.event || null;
}

function deriveStatus(snapshot, bridgeStatus) {
    const snap = snapshot || {};
    const bridge = bridgeStatus || {};
    const config = snap.config || {};
    const mgu = config.mgu || {};
    const cluster = config.cluster || {};
    const indicator = snap.indicator || {};
    const event = bridgeEvent(bridge);
    const eventCode = event && event.code ? event.code : null;
    const clusterError = bridge.cluster && bridge.cluster.error ? String(bridge.cluster.error) : '';

    if (snap.error === 'turnview_conflict' ||
        snap.reason === 'turnview_conflict' ||
        (snap.priority && snap.priority.reason === 'turnview_conflict') ||
        eventCode === 'turnview_conflict') {
        return 'turnview_conflict';
    }
    if (snap.error === 'mgu_unavailable' ||
        eventCode === 'mgu_unavailable' ||
        (mgu.enabled && endpointUnavailable(bridge.mgu))) {
        return 'mgu_unavailable';
    }
    if (eventCode === 'cluster_no_slot' ||
        hasText(clusterError, 'cluster_no_slot') ||
        hasText(clusterError, 'too many video buffers')) {
        return 'cluster_no_slot';
    }
    if (snap.error === 'cluster_unavailable' ||
        eventCode === 'cluster_unavailable' ||
        (cluster.enabled && endpointUnavailable(bridge.cluster))) {
        return 'cluster_unavailable';
    }
    if (snap.error === 'frame_stale' ||
        eventCode === 'frame_stale' ||
        (bridge.visible === true && bridge.frame && bridge.frame.ok === false)) {
        return 'frame_stale';
    }
    if (snap.state === 'PREWARM' ||
        snap.reason === 'warming' ||
        bridge.awaitingFreshFrame === true) {
        return 'warming';
    }
    if (indicator.reason === 'hazard') return 'hazard';

    const perspective = snap.perspective || bridge.perspective || indicator.perspective;
    if (snap.state === 'ACTIVE' || bridge.visible === true) {
        if (perspective === 3) return 'left';
        if (perspective === 4) return 'right';
    }
    return 'off';
}

function createUi(options) {
    const opts = options || {};
    const components = opts.components || null;
    const hmiText = opts.hmiText || null;
    const locale = opts.locale === 'en_US' ? 'en_US' : 'zh_CN';
    const saveConfig = typeof opts.saveConfig === 'function' ? opts.saveConfig : null;
    const onConfigChange = typeof opts.onConfigChange === 'function' ? opts.onConfigChange : null;
    let config = configModule.validateConfig(opts.initialConfig || configModule.DEFAULT_CONFIG);
    let lastSnapshot = null;
    let lastBridgeStatus = null;
    let statusKey = 'off';
    let lastError = null;
    let bindings = [];

    function rememberError(err) {
        lastError = err && err.message ? err.message : String(err);
    }

    function statusText(key) {
        const table = STATUS_TEXT[locale] || STATUS_TEXT.zh_CN;
        return table[key] || table.off;
    }

    function writeText(name, text) {
        const component = resolveComponent(components, name);
        if (!component || !hmiText || typeof hmiText.set !== 'function') return Promise.resolve();
        try {
            return Promise.resolve(hmiText.set(component, 0, 0, text)).catch(function (err) {
                rememberError(err);
            });
        } catch (err) {
            rememberError(err);
            return Promise.resolve();
        }
    }

    function notifyConfigChange(next) {
        if (!onConfigChange) return;
        try {
            const result = onConfigChange(clone(next));
            if (result && typeof result.then === 'function') {
                Promise.resolve(result).catch(rememberError);
            }
        } catch (err) {
            rememberError(err);
        }
    }

    function saveCurrent() {
        if (!saveConfig) return Promise.resolve();
        return Promise.resolve().then(function () {
            return saveConfig(clone(config));
        }).catch(function (err) {
            rememberError(err);
        });
    }

    function render(snapshot, bridgeStatus) {
        lastSnapshot = snapshot || null;
        lastBridgeStatus = bridgeStatus || null;
        statusKey = deriveStatus(lastSnapshot, lastBridgeStatus);
        const labels = BUTTON_TEXT[locale] || BUTTON_TEXT.zh_CN;
        const mguEnabled = !!(config.mgu && config.mgu.enabled);
        const clusterEnabled = !!(config.cluster && config.cluster.enabled);
        const writes = [
            writeText('MAIN_STATUS', statusText(statusKey)),
            writeText('BTN_MGU', mguEnabled ? labels.mguOn : labels.mguOff),
            writeText('BTN_CLUSTER', clusterEnabled ? labels.clusterOn : labels.clusterOff)
        ];
        return Promise.all(writes).then(function () {
            return api.snapshot();
        });
    }

    function applyConfig(next) {
        config = configModule.validateConfig(next);
        notifyConfigChange(config);
        return saveCurrent().then(function () {
            return render(lastSnapshot, lastBridgeStatus);
        });
    }

    function handleAction(action) {
        const name = action && typeof action === 'object' && action.name ? action.name : String(action || '');
        let next = null;
        if (name === 'BTN_MGU') {
            next = configModule.updateConfig(config, { mgu: { enabled: !config.mgu.enabled } });
        } else if (name === 'BTN_CLUSTER') {
            next = configModule.updateConfig(config, { cluster: { enabled: !config.cluster.enabled } });
        } else if (name === 'BTN_WIDTH_MINUS') {
            next = configModule.updateConfig(config, { mgu: { w: config.mgu.w - 40 } });
        } else if (name === 'BTN_WIDTH_PLUS') {
            next = configModule.updateConfig(config, { mgu: { w: config.mgu.w + 40 } });
        } else if (name === 'BTN_X_MINUS') {
            next = configModule.updateConfig(config, { mgu: { x: config.mgu.x - 40 } });
        } else if (name === 'BTN_X_PLUS') {
            next = configModule.updateConfig(config, { mgu: { x: config.mgu.x + 40 } });
        } else if (name === 'BTN_Y_MINUS') {
            next = configModule.updateConfig(config, { mgu: { y: config.mgu.y - 40 } });
        } else if (name === 'BTN_Y_PLUS') {
            next = configModule.updateConfig(config, { mgu: { y: config.mgu.y + 40 } });
        } else if (name === 'BTN_RADIUS_MINUS') {
            next = configModule.updateConfig(config, { mgu: { radius: config.mgu.radius - 4 } });
        } else if (name === 'BTN_RADIUS_PLUS') {
            next = configModule.updateConfig(config, { mgu: { radius: config.mgu.radius + 4 } });
        } else if (name === 'BTN_RESET') {
            next = configModule.validateConfig(configModule.DEFAULT_CONFIG);
        } else if (name === 'BTN_SAVE') {
            return saveCurrent().then(function () {
                return render(lastSnapshot, lastBridgeStatus);
            });
        } else {
            return Promise.resolve(api.snapshot());
        }
        return applyConfig(next);
    }

    function unbind() {
        bindings.forEach(function (entry) {
            try {
                if (entry.component && typeof entry.component.off === 'function') {
                    entry.component.off('action', entry.handler);
                }
            } catch (err) {
                /* ignore HMI unsubscribe errors */
            }
        });
        bindings = [];
    }

    function bind() {
        if (bindings.length) return api;
        BUTTON_NAMES.forEach(function (name) {
            const component = resolveComponent(components, name);
            if (!component || typeof component.on !== 'function') return;
            const handler = function () {
                const result = handleAction(name);
                if (result && typeof result.catch === 'function') {
                    result.catch(rememberError);
                }
                return result;
            };
            component.on('action', handler);
            bindings.push({ name: name, component: component, handler: handler });
        });
        return api;
    }

    const api = {
        render: render,
        bind: bind,
        unbind: unbind,
        handleAction: handleAction,
        snapshot: function () {
            return {
                config: clone(config),
                statusKey: statusKey,
                statusText: statusText(statusKey),
                lastError: lastError,
                bound: bindings.length
            };
        }
    };

    return api;
}

module.exports = {
    BUTTON_NAMES: BUTTON_NAMES,
    STATUS_TEXT: STATUS_TEXT,
    BUTTON_TEXT: BUTTON_TEXT,
    deriveStatus: deriveStatus,
    createUi: createUi
};
```

`app/package/javascript/platform/oap.js`：

```javascript
'use strict';

const fsDefault = require('fs');
const path = require('path');

let defaultOapSdk = null;
try { defaultOapSdk = require('oap-sdk'); } catch (err) { defaultOapSdk = null; }
let defaultSomeip = null;
try { defaultSomeip = require('someip'); } catch (err) { defaultSomeip = null; }

const ICAM_INTERFACE = 'de.bmw.infotainment.video.cameraproxy.ICAM2Proxy';
const LIGHT_INTERFACE = 'de.bmw.body.Light';
const ICAM_INSTANCE = '1';
const LIGHT_INSTANCE = '1';
const APP_ROOT = path.resolve(__dirname, '..', '..', '..');
const DEFAULT_CONFIG_DIRS = [
    path.join(APP_ROOT, 'someipInterfaces'),
    path.resolve(__dirname, '..', '..', 'someipdefs')
];
const WIRE_VALUES = {
    CLIENT_INDIRECT: 1,
    DR_ACTIVE: 51,
    DR_STANDBY: 50,
    MODE_MOSAIK: 50,
    OFF: 0
};
const ATTACH_TYPES = { CLIENT_INDIRECT: 1 };
const CAMERA_APPLICATIONS = { DR_ACTIVE: 51, DR_STANDBY: 50, OFF: 0 };
const CAMERA_MODES = { MODE_MOSAIK: 50 };

function platformError(code, message) {
    const err = new Error(message || code);
    err.code = code;
    return err;
}

function resolveLogger(options) {
    if (options.logger) return options.logger;
    const sdk = options.oapSdk || defaultOapSdk;
    if (sdk && sdk.logging && typeof sdk.logging.getSDKLogger === 'function') {
        try { return sdk.logging.getSDKLogger(); } catch (err) { /* fall back to no-op logger */ }
    }
    return {
        info: function () {},
        warn: function () {},
        error: function () {}
    };
}

function loadConfig(iface, options) {
    const opts = options || {};
    const fs = opts.fs || fsDefault;
    const dirs = opts.configDirs && opts.configDirs.length ? opts.configDirs : DEFAULT_CONFIG_DIRS;
    const filename = iface.replace(/\./g, '_') + '.json';
    let lastError = null;
    for (let i = 0; i < dirs.length; i += 1) {
        const full = path.join(dirs[i], filename);
        try {
            if (typeof fs.existsSync === 'function' && !fs.existsSync(full)) continue;
            return JSON.parse(fs.readFileSync(full, 'utf8'));
        } catch (err) {
            lastError = err;
        }
    }
    const err = platformError('someip_config_missing', 'no SOME/IP config for ' + iface);
    err.lastError = lastError && lastError.message ? lastError.message : null;
    throw err;
}

function createNativeTick(options) {
    const opts = options || {};
    const schedule = opts.setImmediate || setImmediate || function (fn) { setTimeout(fn, 0); };
    let chain = Promise.resolve();
    return function nativeTick(fn) {
        const run = function () {
            return new Promise(function (resolve, reject) {
                schedule(function () {
                    try {
                        Promise.resolve(fn()).then(resolve, reject);
                    } catch (err) {
                        reject(err);
                    }
                });
            });
        };
        const next = chain.then(run, run);
        chain = next.catch(function () {});
        return next;
    };
}

function createProxy(someip, cfg, instance, nativeTick) {
    return nativeTick(function () {
        return Promise.resolve(someip.buildProxy(cfg, String(instance))).then(function (proxy) {
            if (!proxy || typeof proxy.init !== 'function') {
                throw platformError('someip_proxy_invalid', 'SOME/IP proxy has no init()');
            }
            return Promise.resolve(proxy.init()).then(function () { return proxy; });
        });
    });
}

function invokeNative(proxy, method, args) {
    if (!proxy) {
        return Promise.reject(platformError('someip_not_initialized', 'SOME/IP proxy is not initialized'));
    }
    if (typeof proxy[method] === 'function') {
        return Promise.resolve().then(function () { return proxy[method](args); });
    }
    if (proxy._someIpProxy && typeof proxy._someIpProxy.callMethod === 'function') {
        return Promise.resolve().then(function () {
            return proxy._someIpProxy.callMethod(method, args, 10000);
        });
    }
    return Promise.reject(platformError('someip_method_unavailable', 'proxy has no ' + method));
}

function invokeWithEnumFallback(proxy, method, namedArgs, numericArgs) {
    return invokeNative(proxy, method, namedArgs).catch(function (namedError) {
        if (!numericArgs) throw namedError;
        return invokeNative(proxy, method, numericArgs).catch(function (numericError) {
            numericError.namedError = namedError && namedError.message ? namedError.message : String(namedError);
            throw numericError;
        });
    });
}

function wireValue(value, table) {
    if (typeof value === 'number') return value;
    if (typeof value === 'string') {
        if (Object.prototype.hasOwnProperty.call(table, value)) return table[value];
        const upper = value.toUpperCase();
        if (Object.prototype.hasOwnProperty.call(table, upper)) return table[upper];
    }
    return value;
}

function wirePerspective(value) {
    if (typeof value === 'number') return value;
    const parsed = Number(value);
    return isNaN(parsed) ? value : parsed;
}

function normalizeCameraState(value) {
    let v = value;
    if (Array.isArray(v)) v = v[0];
    if (v && typeof v === 'object' && v.currentState !== undefined) v = v.currentState;
    if (v && typeof v === 'object' && v.v !== undefined) v = v.v;
    if (v && typeof v === 'object' && v.application === undefined &&
        v.value && typeof v.value === 'object') {
        v = v.value;
    }
    if (!v || typeof v !== 'object') return null;
    return {
        application: v.application,
        mode: v.mode,
        perspective: v.perspective
    };
}

function createLightField(getNative, fieldName, logger) {
    let listeners = [];
    let subscribed = false;

    function emit(value) {
        listeners.slice().forEach(function (listener) {
            try { listener(value); } catch (err) {
                logger.warn('SOME/IP light listener failed: ' + (err && err.message ? err.message : err));
            }
        });
    }

    return {
        subscribe: function (listener) {
            if (typeof listener !== 'function') return function () {};
            listeners.push(listener);
            const nativeProxy = getNative();
            if (!subscribed && nativeProxy && typeof nativeProxy.subscribe === 'function') {
                try {
                    const result = nativeProxy.subscribe({ name: fieldName, onReceive: emit });
                    subscribed = true;
                    if (result && typeof result.catch === 'function') {
                        result.catch(function (err) {
                            subscribed = false;
                            logger.warn('SOME/IP subscribe failed for ' + fieldName + ': ' +
                                (err && err.message ? err.message : err));
                        });
                    }
                } catch (err) {
                    logger.warn('SOME/IP subscribe failed for ' + fieldName + ': ' +
                        (err && err.message ? err.message : err));
                }
            }
            let active = true;
            return function () {
                if (!active) return;
                active = false;
                const index = listeners.indexOf(listener);
                if (index >= 0) listeners.splice(index, 1);
            };
        },
        getValue: function () {
            const nativeProxy = getNative();
            if (!nativeProxy || typeof nativeProxy.getValue !== 'function') {
                return Promise.reject(platformError('someip_getter_unavailable', fieldName + ' getter unavailable'));
            }
            return Promise.resolve().then(function () {
                return nativeProxy.getValue(fieldName, 3000);
            });
        }
    };
}

function createOapPlatform(options) {
    const opts = options || {};
    const logger = resolveLogger(opts);
    const someip = opts.someip || defaultSomeip;
    const nativeTick = opts.nativeTick || createNativeTick(opts);
    let cameraNative = null;
    let lightNative = null;
    let cameraState = null;
    let ready = false;
    let lastError = null;
    let initPromise = null;
    let shutdownPromise = null;

    function updateCameraState(value) {
        const normalized = normalizeCameraState(value);
        if (normalized) cameraState = normalized;
    }

    function subscribeCameraState(proxy) {
        if (typeof proxy.subscribe === 'function') {
            try {
                const result = proxy.subscribe({ name: 'currentState', onReceive: updateCameraState });
                if (result && typeof result.catch === 'function') {
                    result.catch(function (err) {
                        logger.warn('ICAM2Proxy currentState subscribe failed: ' +
                            (err && err.message ? err.message : err));
                    });
                }
            } catch (err) {
                logger.warn('ICAM2Proxy currentState subscribe failed: ' +
                    (err && err.message ? err.message : err));
            }
        }
        if (typeof proxy.getValue === 'function') {
            try {
                Promise.resolve(proxy.getValue('currentState', 3000)).then(updateCameraState, function (err) {
                    logger.warn('ICAM2Proxy currentState read failed: ' +
                        (err && err.message ? err.message : err));
                });
            } catch (err) {
                logger.warn('ICAM2Proxy currentState read failed: ' +
                    (err && err.message ? err.message : err));
            }
        }
    }

    const cameraProxy = {
        clientAttach: function (args) {
            const input = args || {};
            const type = input.type === undefined ? 'CLIENT_INDIRECT' : input.type;
            return invokeWithEnumFallback(cameraNative, 'clientAttach',
                { type: type },
                { type: wireValue(type, ATTACH_TYPES) });
        },
        changeState: function (args) {
            const input = args || {};
            const desired = input.desiredState || {};
            const application = desired.application === undefined ? 'DR_STANDBY' : desired.application;
            const mode = desired.mode === undefined ? 'MODE_MOSAIK' : desired.mode;
            const perspective = desired.perspective;
            return invokeWithEnumFallback(cameraNative, 'changeState',
                {
                    cookie: input.cookie,
                    desiredState: {
                        application: application,
                        mode: mode,
                        perspective: perspective
                    }
                },
                {
                    cookie: input.cookie,
                    desiredState: {
                        application: wireValue(application, CAMERA_APPLICATIONS),
                        mode: wireValue(mode, CAMERA_MODES),
                        perspective: wirePerspective(perspective)
                    }
                });
        },
        clientDetach: function (args) {
            const input = args || {};
            return invokeWithEnumFallback(cameraNative, 'clientDetach', { cookie: input.cookie }, null);
        }
    };

    const lightProxy = {
        StatusFunctionsIndicators: createLightField(function () { return lightNative; },
            'StatusFunctionsIndicators', logger),
        StatusFunctionsIndicators2: createLightField(function () { return lightNative; },
            'StatusFunctionsIndicators2', logger)
    };

    const api = {
        init: function () {
            if (ready) return Promise.resolve(api);
            if (initPromise) return initPromise;
            if (!someip || typeof someip.buildProxy !== 'function') {
                const err = platformError('someip_unavailable', 'someip module is unavailable');
                lastError = err.message;
                return Promise.reject(err);
            }
            let cameraCfg;
            let lightCfg;
            try {
                cameraCfg = loadConfig(ICAM_INTERFACE, opts);
                lightCfg = loadConfig(LIGHT_INTERFACE, opts);
            } catch (err) {
                lastError = err.message;
                return Promise.reject(err);
            }
            initPromise = createProxy(someip, cameraCfg, ICAM_INSTANCE, nativeTick).then(function (proxy) {
                cameraNative = proxy;
                return createProxy(someip, lightCfg, LIGHT_INSTANCE, nativeTick);
            }).then(function (proxy) {
                lightNative = proxy;
                subscribeCameraState(cameraNative);
                ready = true;
                lastError = null;
                return api;
            }).catch(function (err) {
                lastError = err && err.message ? err.message : String(err);
                const pending = cameraNative;
                cameraNative = null;
                lightNative = null;
                if (pending && typeof pending.shutdown === 'function') {
                    try { pending.shutdown(); } catch (cleanupErr) { /* best effort */ }
                }
                initPromise = null;
                throw err;
            });
            return initPromise;
        },
        getCameraState: function () {
            if (!cameraState) return null;
            return {
                application: cameraState.application,
                mode: cameraState.mode,
                perspective: cameraState.perspective
            };
        },
        cameraProxy: cameraProxy,
        lightProxy: lightProxy,
        shutdown: function () {
            if (shutdownPromise) return shutdownPromise;
            shutdownPromise = (function () {
                const proxies = [lightNative, cameraNative];
                let chain = Promise.resolve();
                proxies.forEach(function (proxy) {
                    if (!proxy || typeof proxy.shutdown !== 'function') return;
                    chain = chain.then(function () {
                        return nativeTick(function () { return proxy.shutdown(); }).catch(function (err) {
                            logger.warn('SOME/IP proxy shutdown failed: ' +
                                (err && err.message ? err.message : err));
                        });
                    });
                });
                return chain.then(function () {
                    lightNative = null;
                    cameraNative = null;
                    cameraState = null;
                    ready = false;
                    initPromise = null;
                    shutdownPromise = null;
                });
            })();
            return shutdownPromise;
        },
        snapshot: function () {
            return {
                ready: ready,
                camera: !!cameraNative,
                light: !!lightNative,
                cameraState: api.getCameraState(),
                lastError: lastError
            };
        }
    };

    return api;
}

module.exports = {
    ICAM_INTERFACE: ICAM_INTERFACE,
    LIGHT_INTERFACE: LIGHT_INTERFACE,
    ICAM_INSTANCE: ICAM_INSTANCE,
    LIGHT_INSTANCE: LIGHT_INSTANCE,
    APP_ROOT: APP_ROOT,
    DEFAULT_CONFIG_DIRS: DEFAULT_CONFIG_DIRS,
    WIRE_VALUES: WIRE_VALUES,
    createOapPlatform: createOapPlatform
};
```

`app/package/javascript/runtime.js`：

```javascript
'use strict';

const pathsModule = require('./paths');
const configModule = require('./config');
const configStoreModule = require('./config-store');
const cookieStoreModule = require('./cookie-store');
const indicatorsModule = require('./indicators');
const indicatorAdapterModule = require('./indicator-adapter');
const conflictModule = require('./conflict');
const cameraAdapterModule = require('./camera-adapter');
const cameraSessionModule = require('./camera-session');
const controllerModule = require('./controller');
const controlClientModule = require('./control-client');
const bridgeSupervisorModule = require('./bridge-supervisor');
const platformModule = require('./platform/oap');

function cloneConfig(config) {
    return JSON.parse(JSON.stringify(config));
}

function noopLogger() {
    return {
        info: function () {},
        warn: function () {},
        error: function () {}
    };
}

function endpointReady(endpoint) {
    if (!endpoint || typeof endpoint !== 'object') return false;
    if (endpoint.ready === false || endpoint.connected === false) return false;
    return endpoint.ready === true || endpoint.connected === true || endpoint.ok === true;
}

function createRuntime(options) {
    const opts = options || {};
    const logger = opts.logger || noopLogger();
    const now = opts.now || Date.now;
    const paths = opts.paths || pathsModule.resolvePaths(opts.env);
    const pollMs = opts.pollMs || paths.pollMs || pathsModule.DEFAULT_POLL_MS;
    const scheduleInterval = opts.setInterval || setInterval;
    const cancelInterval = opts.clearInterval || clearInterval;

    const configStore = opts.configStore || configStoreModule.createConfigStore({ dataDir: paths.dataDir });
    let initialConfig = opts.config || opts.initialConfig;
    if (!initialConfig) {
        try { initialConfig = configStore.load(); } catch (err) { initialConfig = null; }
    }
    if (!initialConfig) initialConfig = configModule.DEFAULT_CONFIG;
    initialConfig = configModule.validateConfig(initialConfig);
    let currentConfig = cloneConfig(initialConfig);

    const platform = opts.platform || platformModule.createOapPlatform({
        someip: opts.someip,
        app: opts.app,
        logger: logger,
        configDirs: opts.configDirs,
        fs: opts.fs,
        env: opts.env,
        setImmediate: opts.setImmediate
    });

    const cookieStore = opts.cookieStore || cookieStoreModule.createCookieStore({ dataDir: paths.dataDir });
    let cameraAdapter = null;
    let camera = opts.camera;
    if (!camera) {
        cameraAdapter = opts.cameraAdapter || cameraAdapterModule.createCameraAdapter(
            platform.cameraProxy,
            opts.cameraOptions
        );
        camera = cameraSessionModule.createCameraSession({
            adapter: cameraAdapter,
            cookieStore: cookieStore,
            warmupMs: opts.warmupMs,
            now: now,
            onState: opts.onCameraState
        });
    }

    const indicator = opts.indicatorMachine || indicatorsModule.createIndicatorStateMachine({
        holdMs: opts.holdMs
    });
    const indicatorAdapter = opts.indicatorAdapter || indicatorAdapterModule.createIndicatorAdapter(
        platform.lightProxy,
        function (status1, status2) {
            indicator.update(status1, status2, now());
        },
        opts.indicatorOptions
    );

    const control = opts.controlClient || opts.display || controlClientModule.createControlClient({
        socketPath: paths.controlSocket,
        env: opts.env,
        createConnection: opts.createConnection,
        requestTimeoutMs: opts.requestTimeoutMs,
        reconnectMs: opts.reconnectMs,
        setTimeout: opts.setTimeout,
        clearTimeout: opts.clearTimeout
    });
    const display = opts.display || control;
    const bridge = opts.bridgeSupervisor || bridgeSupervisorModule.createBridgeSupervisor({
        spawn: opts.spawn,
        bridgeScript: opts.bridgeScript,
        paths: paths,
        env: opts.env,
        backoffMs: opts.backoffMs,
        setTimeout: opts.setTimeout,
        clearTimeout: opts.clearTimeout
    });
    const findConflicts = opts.findConflicts || function () {
        return conflictModule.findTurnViewConflicts({
            procRoot: opts.procRoot,
            selfPid: opts.selfPid
        });
    };
    const controller = opts.controller || controllerModule.createController({
        camera: camera,
        display: display,
        config: initialConfig,
        indicator: indicator,
        now: now,
        onState: opts.onControllerState
    });

    let ui = opts.ui || null;
    let started = false;
    let stopped = false;
    let stopping = null;
    let timer = null;
    let ticking = false;
    let lastError = null;
    let lastConflicts = [];
    let lastEvent = null;
    let lastBridgeStatus = null;

    function recordError(err) {
        lastError = err && err.message ? err.message : String(err);
    }

    if (control && typeof control.on === 'function') {
        control.on('event', function (event) {
            lastEvent = event || null;
        });
        control.on('unavailable', function (info) {
            lastError = info && info.reason ? String(info.reason) : 'control_unavailable';
        });
        control.on('ready', function () {
            lastError = null;
        });
    }

    function getConfig() {
        return cloneConfig(currentConfig);
    }

    function saveConfig(next) {
        let validated;
        try {
            validated = configModule.validateConfig(next);
        } catch (err) {
            recordError(err);
            return Promise.reject(err);
        }
        return Promise.resolve().then(function () {
            return configStore.save(validated);
        }).catch(function (err) {
            recordError(err);
            throw err;
        });
    }

    function applyConfig(next) {
        let validated;
        try {
            validated = configModule.validateConfig(next);
        } catch (err) {
            recordError(err);
            return Promise.reject(err);
        }
        currentConfig = cloneConfig(validated);
        return Promise.resolve().then(function () {
            return controller.setConfig(validated);
        }).catch(function (err) {
            recordError(err);
            throw err;
        });
    }

    function readConflicts() {
        try {
            const list = findConflicts();
            return Array.isArray(list) ? list : [];
        } catch (err) {
            recordError(err);
            return [];
        }
    }

    function buildContext(conflicts, snapshot) {
        const snap = snapshot || {};
        return {
            cameraState: platform && typeof platform.getCameraState === 'function' ?
                platform.getCameraState() : null,
            expected: {
                active: snap.state === 'ACTIVE',
                perspective: snap.perspective
            },
            parkingActive: false,
            reverseActive: false,
            conflict: !!(conflicts && conflicts.length)
        };
    }

    function recoverEvent(status) {
        if (!lastEvent) return null;
        const code = lastEvent.code || lastEvent.event;
        const bridgeStatus = status || {};
        if (code === 'video_restored') {
            lastEvent = null;
            return null;
        }
        if (code === 'mgu_unavailable' && endpointReady(bridgeStatus.mgu)) {
            lastEvent = null;
            return null;
        }
        if (code === 'cluster_unavailable' && endpointReady(bridgeStatus.cluster)) {
            lastEvent = null;
            return null;
        }
        if (code === 'cluster_no_slot' && endpointReady(bridgeStatus.cluster)) {
            const clusterError = bridgeStatus.cluster && bridgeStatus.cluster.error ?
                String(bridgeStatus.cluster.error).toLowerCase() : '';
            if (clusterError.indexOf('cluster_no_slot') < 0 &&
                clusterError.indexOf('too many video buffers') < 0) {
                lastEvent = null;
                return null;
            }
        }
        if (code === 'frame_stale' && bridgeStatus.frame && bridgeStatus.frame.ok === true) {
            lastEvent = null;
            return null;
        }
        return lastEvent;
    }

    function mergeBridgeStatus(status) {
        const merged = Object.assign({}, status || {});
        const event = recoverEvent(merged);
        if (event) merged.lastEvent = event;
        else delete merged.lastEvent;
        return merged;
    }

    function renderUi(bridgeStatus) {
        if (!ui || typeof ui.render !== 'function') return Promise.resolve();
        const snapshot = controller.snapshot ? controller.snapshot() : null;
        return Promise.resolve(ui.render(snapshot, bridgeStatus || {})).catch(function (err) {
            recordError(err);
        });
    }

    function tick() {
        if (!started || stopped || ticking) return Promise.resolve();
        ticking = true;
        const at = now();
        let snapshot = controller.snapshot ? controller.snapshot() : null;
        return Promise.resolve()
            .then(function () {
                return controller.tick(at);
            })
            .then(function () {
                const conflicts = readConflicts();
                lastConflicts = conflicts;
                snapshot = controller.snapshot ? controller.snapshot() : snapshot;
                return controller.setContext(buildContext(conflicts, snapshot));
            })
            .then(function () {
                if (!control || typeof control.status !== 'function') return null;
                if (typeof control.snapshot === 'function') {
                    const controlState = control.snapshot();
                    if (controlState && controlState.connected === false) return null;
                }
                return Promise.resolve(control.status()).catch(function (err) {
                    recordError(err);
                    return null;
                });
            })
            .then(function (status) {
                const merged = mergeBridgeStatus(status || {});
                lastBridgeStatus = merged;
                return renderUi(merged);
            })
            .catch(function (err) {
                recordError(err);
                return renderUi(lastBridgeStatus || {});
            })
            .then(function () {
                ticking = false;
            });
    }

    function start() {
        if (started) return Promise.resolve(api);
        if (stopping) {
            return stopping.then(function () { return api.start(); });
        }
        stopped = false;
        started = true;
        return Promise.resolve()
            .then(function () {
                lastConflicts = readConflicts();
                if (platform && typeof platform.init === 'function') {
                    return Promise.resolve(platform.init()).catch(function (err) {
                        recordError(err);
                        logger.warn('platform init failed: ' + lastError);
                        return null;
                    });
                }
                return null;
            })
            .then(function () {
                return bridge && typeof bridge.start === 'function' ? bridge.start() : null;
            })
            .then(function () {
                return control && typeof control.start === 'function' ? control.start() : null;
            })
            .then(function () {
                if (indicatorAdapter && typeof indicatorAdapter.start === 'function') {
                    indicatorAdapter.start();
                }
                if (ui && typeof ui.bind === 'function') ui.bind();
                const snapshot = controller.snapshot ? controller.snapshot() : null;
                return Promise.resolve(controller.setContext(buildContext(lastConflicts, snapshot))).then(function () {
                    timer = scheduleInterval(function () { api.tick(); }, pollMs);
                    return api;
                });
            })
            .catch(function (err) {
                recordError(err);
                started = false;
                return api.stop().then(function () { throw err; });
            });
    }

    function stop() {
        if (stopping) return stopping;
        stopped = true;
        started = false;
        stopping = (function () {
            let chain = Promise.resolve();
            function step(name, fn) {
                chain = chain.then(function () {
                    try {
                        return Promise.resolve(fn()).catch(function (err) {
                            recordError(err);
                            logger.warn('stop ' + name + ' failed: ' + lastError);
                        });
                    } catch (err) {
                        recordError(err);
                        logger.warn('stop ' + name + ' failed: ' + lastError);
                        return null;
                    }
                });
            }
            step('indicator', function () {
                return indicatorAdapter && typeof indicatorAdapter.stop === 'function' ?
                    indicatorAdapter.stop() : null;
            });
            step('controller', function () {
                return controller && typeof controller.stop === 'function' ? controller.stop() : null;
            });
            step('bridge', function () {
                return bridge && typeof bridge.stop === 'function' ? bridge.stop() : null;
            });
            step('control', function () {
                return control && typeof control.close === 'function' ? control.close() : null;
            });
            step('platform', function () {
                return platform && typeof platform.shutdown === 'function' ? platform.shutdown() : null;
            });
            return chain.then(function () {
                if (timer !== null) {
                    cancelInterval(timer);
                    timer = null;
                }
                if (ui && typeof ui.unbind === 'function') {
                    try { ui.unbind(); } catch (err) { recordError(err); }
                }
                return api.snapshot();
            }).then(function (snapshot) {
                stopping = null;
                return snapshot;
            }, function (err) {
                stopping = null;
                throw err;
            });
        })();
        return stopping;
    }

    function attachUi(nextUi) {
        if (ui && ui !== nextUi && typeof ui.unbind === 'function') {
            try { ui.unbind(); } catch (err) { recordError(err); }
        }
        ui = nextUi || null;
        if (started && ui && typeof ui.bind === 'function') ui.bind();
        return api;
    }

    const api = {
        paths: paths,
        configStore: configStore,
        platform: platform,
        camera: camera,
        indicator: indicator,
        indicatorAdapter: indicatorAdapter,
        control: control,
        bridge: bridge,
        controller: controller,
        getConfig: getConfig,
        saveConfig: saveConfig,
        applyConfig: applyConfig,
        attachUi: attachUi,
        start: start,
        stop: stop,
        tick: tick,
        snapshot: function () {
            return {
                started: started,
                stopped: stopped,
                pollMs: pollMs,
                config: getConfig(),
                conflicts: lastConflicts.slice(),
                lastError: lastError,
                lastEvent: lastEvent,
                lastBridgeStatus: lastBridgeStatus,
                controller: controller && typeof controller.snapshot === 'function' ?
                    controller.snapshot() : null,
                control: control && typeof control.snapshot === 'function' ?
                    control.snapshot() : null,
                bridge: bridge && typeof bridge.snapshot === 'function' ?
                    bridge.snapshot() : null,
                platform: platform && typeof platform.snapshot === 'function' ?
                    platform.snapshot() : null
            };
        }
    };

    return api;
}

module.exports = {
    createRuntime: createRuntime
};
```

`app/package/javascript/app.js`：

```javascript
'use strict';

const fs = require('fs');
const path = require('path');
const runtimeModule = require('./runtime');
const uiModule = require('./ui');
const hmiTextModule = require('./hmi-text');

const PACKAGE_ROOT = path.resolve(__dirname, '..');
const APPLICATION_FILE = path.join(PACKAGE_ROOT, 'rhmiData', 'application.json');
const START_REASONS = ['ENTRY_POINT', 'BOOKMARK', 'LUM'];
const WAIT_ATTEMPTS = 150;
const WAIT_MS = 100;

let oapSdk = null;
try { oapSdk = require('oap-sdk'); } catch (err) { oapSdk = null; }

function noopLogger() {
    return {
        info: function () {},
        warn: function () {},
        error: function () {}
    };
}

function resolveLogger(sdk, explicit) {
    if (explicit) return explicit;
    if (sdk && sdk.logging && typeof sdk.logging.getSDKLogger === 'function') {
        try { return sdk.logging.getSDKLogger(); } catch (err) { /* fall back */ }
    }
    return noopLogger();
}

function loadEntryUuids(file) {
    try {
        const doc = JSON.parse(fs.readFileSync(file || APPLICATION_FILE, 'utf8'));
        const entries = doc && doc.application && Array.isArray(doc.application.entryPoints) ?
            doc.application.entryPoints : [];
        const out = [];
        entries.forEach(function (entry) {
            if (entry && entry.uuid) out.push(entry.uuid);
        });
        return out;
    } catch (err) {
        return [];
    }
}

function createStartApp(options) {
    const opts = options || {};
    const sdk = opts.sdk || oapSdk;
    const OnlineApp = opts.OnlineApp || (sdk && sdk.OnlineApp);
    const logger = resolveLogger(sdk, opts.logger);
    const wait = opts.wait || function (ms) {
        return new Promise(function (resolve) { setTimeout(resolve, ms); });
    };
    const exit = opts.exit || function (code) { process.exit(code); };
    const runtimeFactory = opts.createRuntime || runtimeModule.createRuntime;
    const createUi = opts.createUi || uiModule.createUi;
    const createHmiText = opts.createHmiText || hmiTextModule.createHmiText;

    if (typeof OnlineApp !== 'function') {
        return Promise.reject(new Error('OnlineApp is required'));
    }

    const app = opts.app || new OnlineApp();
    let runtime = null;
    let ui = null;
    let stopping = null;
    let openEntryFn = null;

    function log(level, message) {
        try {
            if (logger && typeof logger[level] === 'function') logger[level]('sideview-dual: ' + message);
        } catch (err) { /* never let logging break lifecycle */ }
    }

    function active() {
        if (!app || typeof app.registerActive !== 'function') return Promise.resolve();
        return Promise.resolve().then(function () {
            return app.registerActive();
        }).then(function () {
            log('info', 'registered active');
        }).catch(function (err) {
            log('warn', 'registerActive failed: ' + (err && err.message ? err.message : err));
        });
    }

    function safeCall(target, method, args) {
        if (!target || typeof target[method] !== 'function') return Promise.resolve();
        try {
            return Promise.resolve(target[method].apply(target, args || []));
        } catch (err) {
            return Promise.reject(err);
        }
    }

    function cleanup() {
        if (stopping) return stopping;
        stopping = Promise.resolve().then(function () {
            if (ui && typeof ui.unbind === 'function') {
                try { ui.unbind(); } catch (err) { log('warn', 'UI unbind failed: ' + err); }
            }
            if (runtime && typeof runtime.stop === 'function') {
                return Promise.resolve(runtime.stop()).catch(function (err) {
                    log('warn', 'runtime stop failed: ' + (err && err.message ? err.message : err));
                });
            }
            return null;
        }).then(function () {
            stopping = null;
        }, function (err) {
            stopping = null;
            log('warn', 'cleanup failed: ' + (err && err.message ? err.message : err));
        });
        return stopping;
    }

    function shutdown(code) {
        return cleanup().then(function () {
            exit(code || 0);
        });
    }

    function waitForHmi() {
        let rhmi = app.rhmiApplication;
        if (rhmi) return Promise.resolve(rhmi);
        log('warn', 'no HMI application yet after start: waiting');
        let attempt = 0;
        function next() {
            if (attempt >= WAIT_ATTEMPTS) return Promise.resolve(app.rhmiApplication || null);
            attempt += 1;
            return Promise.resolve(wait(WAIT_MS)).then(function () {
                rhmi = app.rhmiApplication;
                if (rhmi) return rhmi;
                return next();
            });
        }
        return next();
    }

    function resolveComponent(rhmi, name) {
        if (!rhmi || typeof rhmi.getByName !== 'function') return null;
        try {
            return rhmi.getByName(name) || null;
        } catch (err) {
            log('warn', 'component lookup failed for ' + name + ': ' +
                (err && err.message ? err.message : err));
            return null;
        }
    }

    function wireHmi(rhmi) {
        if (!rhmi) return Promise.resolve(null);
        const components = function (name) { return resolveComponent(rhmi, name); };
        const hmiText = createHmiText();
        ui = createUi({
            components: components,
            hmiText: hmiText,
            locale: opts.locale || 'zh_CN',
            saveConfig: function (config) {
                return runtime ? runtime.saveConfig(config) : Promise.resolve();
            },
            onConfigChange: function (config) {
                return runtime ? runtime.applyConfig(config) : Promise.resolve();
            }
        });
        if (runtime && typeof runtime.attachUi === 'function') runtime.attachUi(ui);

        const mainState = resolveComponent(rhmi, 'MAIN');
        const entryUuids = loadEntryUuids(opts.applicationFile);
        const mapped = {};
        let opening = null;

        function mapEntry(uuid) {
            if (!uuid || !mainState || !rhmi || typeof rhmi.mapEntryState !== 'function') {
                return Promise.resolve();
            }
            if (mapped[uuid]) return Promise.resolve();
            return Promise.resolve(rhmi.mapEntryState(uuid, mainState)).then(function () {
                mapped[uuid] = true;
            }).catch(function (err) {
                log('warn', 'map entry failed for ' + uuid + ': ' +
                    (err && err.message ? err.message : err));
            });
        }

        function openEntry(uuid) {
            if (!uuid) return Promise.resolve();
            if (opening) return opening;
            if (!rhmi || typeof rhmi.openEntryState !== 'function') {
                log('warn', 'entry point requested without HMI: ' + uuid);
                return Promise.resolve();
            }
            opening = mapEntry(uuid).then(function () {
                if (mainState && typeof mainState.updateResources === 'function') {
                    return Promise.resolve(mainState.updateResources()).catch(function (err) {
                        log('warn', 'updateResources failed: ' +
                            (err && err.message ? err.message : err));
                    });
                }
                return null;
            }).then(function () {
                return rhmi.openEntryState(uuid);
            }).catch(function (err) {
                log('error', 'open entry failed for ' + uuid + ': ' +
                    (err && err.message ? err.message : err));
            }).then(function () {
                opening = null;
            });
            return opening;
        }
        openEntryFn = openEntry;

        if (app && typeof app.on === 'function') {
            app.on('entryPointExecute', function (uuid) {
                openEntry(uuid);
            });
        }

        if (rhmi && typeof rhmi.on === 'function') {
            rhmi.on('applicationStackChanged', function (stack) {
                const visible = !!(stack && Object.keys(stack).length > 0 && ('ROOT_APP' in stack));
                if (visible) {
                    if (app && typeof app.registerHmiVisible === 'function') {
                        safeCall(app, 'registerHmiVisible').catch(function (err) {
                            log('warn', 'registerHmiVisible failed: ' +
                                (err && err.message ? err.message : err));
                        });
                    }
                } else if (app && typeof app.unregisterHmiVisible === 'function') {
                    safeCall(app, 'unregisterHmiVisible').catch(function (err) {
                        log('warn', 'unregisterHmiVisible failed: ' +
                            (err && err.message ? err.message : err));
                    });
                }
            });
        }

        return Promise.all(entryUuids.map(mapEntry)).then(function () {
            return {
                ui: ui,
                openEntry: openEntry,
                mainState: mainState
            };
        });
    }

    function run() {
        if (app && typeof app.on === 'function') {
            app.on('appStatusProxyReady', active);
            app.on('shutdown', function () {
                log('info', 'shutdown requested');
                shutdown(0);
            });
        }

        return Promise.resolve().then(function () {
            return app.start();
        }).then(function () {
            return active();
        }).then(function () {
            return waitForHmi();
        }).then(function (rhmi) {
            if (!rhmi) log('error', 'HMI application unavailable after wait');
            runtime = runtimeFactory(Object.assign({}, opts.runtimeOptions || {}, {
                env: opts.env,
                paths: opts.paths,
                configDirs: opts.configDirs,
                logger: logger
            }));
            return wireHmi(rhmi).then(function (wired) {
                return Promise.resolve(runtime.start()).then(function () {
                    if (app && typeof app.initialized === 'function') return app.initialized();
                    return null;
                }).then(function () {
                    const lastEntry = app && typeof app.getLastExecutedEntryPointUuid === 'function' ?
                        app.getLastExecutedEntryPointUuid() : null;
                    const reason = app && app.startReason ? String(app.startReason) : '';
                    if (lastEntry && START_REASONS.indexOf(reason) >= 0 && wired && wired.openEntry) {
                        return wired.openEntry(lastEntry);
                    }
                    return null;
                });
            });
        }).then(function () {
            return {
                app: app,
                runtime: runtime,
                ui: ui,
                openEntry: openEntryFn,
                shutdown: shutdown,
                cleanup: cleanup
            };
        }).catch(function (err) {
            log('error', 'start failed: ' + (err && err.message ? err.message : err));
            return cleanup().then(function () { throw err; });
        });
    }

    return run();
}

function startApp(options) {
    return createStartApp(options);
}

function main() {
    if (!oapSdk) {
        return Promise.reject(new Error('oap-sdk is unavailable'));
    }
    return startApp({ sdk: oapSdk });
}

if (oapSdk) {
    main().catch(function (err) {
        try {
            const logger = resolveLogger(oapSdk, null);
            if (logger && typeof logger.error === 'function') {
                logger.error('sideview-dual: fatal startup: ' +
                    (err && err.stack ? err.stack : err));
            }
        } catch (logErr) { /* ignore logger failure */ }
    });
}

module.exports = {
    APPLICATION_FILE: APPLICATION_FILE,
    START_REASONS: START_REASONS,
    WAIT_ATTEMPTS: WAIT_ATTEMPTS,
    WAIT_MS: WAIT_MS,
    loadEntryUuids: loadEntryUuids,
    startApp: startApp,
    main: main
};
```

- [ ] **Step 4: 运行测试确认通过**

Run: `npm test`
Expected: PASS，包含 `oap-package`、`control-client`、`bridge-supervisor`、`hmi-text`、`ui`、`platform-oap`、`runtime`、`app` 测试。

- [ ] **Step 5: 提交**

```bash
git add app/package tests/oap-package.test.js tests/control-client.test.js tests/bridge-supervisor.test.js tests/hmi-text.test.js tests/ui.test.js tests/platform-oap.test.js tests/runtime.test.js tests/app.test.js
git commit -m "feat: add OAP app UI, runtime and platform adapters"
```

---

### Task 14: 部署、回滚与 13 项实车验收运行手册

**Files:**
- Create: `docs/deployment.md`
- Create: `docs/vehicle-acceptance.md`
- Test: `tests/docs.test.js`

**Interfaces:**
- Consumes: Task 8 的 `sideview-dual-receiver.service`、`sideview-dual-receiver.socket`、`prepare-video-ring.sh` 与固定 shm 路径；Task 12 的 `/run/sideview-dual/control.sock`；Task 13 的 OAP 应用包与固定 UUID。
- Produces: `docs/deployment.md`（固定路径、Turn View 停用、安装、systemd 启动顺序、健康检查、日志诊断、回滚）；`docs/vehicle-acceptance.md`（安全规则与 13 项带操作步骤、预期结果、通过/失败记录栏的实车验收）；`tests/docs.test.js` 校验两份运行手册的固定契约。

- [ ] **Step 1: 写失败的文档契约测试**

`tests/docs.test.js`：

```javascript
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DEPLOYMENT = path.join(ROOT, 'docs', 'deployment.md');
const ACCEPTANCE = path.join(ROOT, 'docs', 'vehicle-acceptance.md');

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

    [
        '/var/opt/sideview-dual/current/',
        '/var/opt/sideview-dual/data/',
        '/run/sideview-dual/',
        '/dev/shm/mgu-video-sideview-dual',
        '/run/sideview-dual/ctl.sock',
        '/run/sideview-dual/control.sock',
        '/var/opt/sideview-dual/current/bridge/main.js'
    ].forEach(function (value) {
        has(deployment, value, 'deployment fixed path');
    });

    [
        'sideview-dual-receiver.service',
        'sideview-dual-receiver.socket',
        'prepare-video-ring.sh',
        'ExecStartPre=+/bin/sh /var/opt/sideview-dual/current/prepare-video-ring.sh',
        'ExecStart=/var/opt/sideview-dual/current/sideview-dual-receiver',
        'ExecStopPost=+/bin/rm -f /dev/shm/mgu-video-sideview-dual',
        'ListenStream=/run/sideview-dual/ctl.sock'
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
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm test`
Expected: FAIL，提示 `missing /Users/10moons/dodex/idrive7-apps/docs/deployment.md` 或 `missing docs/deployment.md`。

- [ ] **Step 3: 写部署与实车验收运行手册**

`docs/deployment.md`：

````markdown
# Side View Dual 部署与回滚手册

## 1. 适用范围与前置条件

本手册适用于 iDrive 7 MGU、原厂 360° 全景影像车辆。部署和回滚必须在停车状态下进行，并遵循车辆维修安全规范。

部署前必须具备：

- 已构建的 `sideview-dual-receiver`、`bridge/main.js` 和 `app/package/`。
- 目标主机上的 Node.js `>=8.7.0`，用于运行 bridge helper 和 OAP 应用。
- 目标主机的实际 OAP 安装/替换工具及其权限。
- 目标主机的 systemd 管理权限。
- 已备份 `/var/opt/sideview-dual/data/` 中的配置和 cookie。

## 2. 固定路径

| 用途 | 固定路径 |
| --- | --- |
| 当前版本文件 | `/var/opt/sideview-dual/current/` |
| 配置与 cookie 数据 | `/var/opt/sideview-dual/data/` |
| 运行时目录 | `/run/sideview-dual/` |
| receiver 控制 socket | `/run/sideview-dual/ctl.sock` |
| bridge 控制 socket | `/run/sideview-dual/control.sock` |
| 共享内存视频 ring | `/dev/shm/mgu-video-sideview-dual` |
| bridge 入口 | `/var/opt/sideview-dual/current/bridge/main.js` |
| receiver 可执行文件 | `/var/opt/sideview-dual/current/sideview-dual-receiver` |
| ring 创建脚本 | `/var/opt/sideview-dual/current/prepare-video-ring.sh` |

`/var/opt/sideview-dual/data/` 必须对 OAP 应用用户可写；本仓库的 systemd 单元使用 `hmi_5000` 用户和组。`/dev/shm/mgu-video-sideview-dual` 由 receiver 启动前脚本以 root 原子创建，权限为 `0664`，所有者为 `root:hmi_5000`。

## 3. 部署前检查

1. 停用或卸载 Turn View 及其后台摄像头、转向联动逻辑。使用目标主机现有的服务或 OAP 工具完成停用，不要只关闭前台页面。
2. 检查 Turn View 进程不存在。使用车机实际的服务名和进程名检查，并执行 `ps -ef | grep -i '[t]urn[-_ ]*view'`，输出必须为空；若实际进程名不同，以车机现有 Turn View 单元或进程名为准，不得跳过此检查。
3. 确认 `mgu-render` 和 `cluster-render` 处于运行状态。不得卸载 `mgu-render` 或 `cluster-render`，它们是本应用和原厂显示共同依赖的公共显示服务。
4. 检查旧版 sideview-dual 进程、控制 socket 和 shm 文件。若 receiver 已停止且确认无进程占用，清理残留的 `/dev/shm/mgu-video-sideview-dual`，避免原子链接因旧文件而失败。
5. 确认没有其他应用正在占用 `ICAM2Proxy` 的摄像头会话。Turn View 仍在运行或占用摄像头时，不得继续部署。

## 4. 安装文件与 OAP 应用

将构建产物放到 `/var/opt/sideview-dual/current/`：

- `sideview-dual-receiver`：可执行文件。
- `prepare-video-ring.sh`：root 执行的 ring 准备脚本。
- `bridge/main.js` 及其依赖的 `bridge/` 文件：由 OAP 应用启动的 bridge helper。
- `app/package/`：OAP 应用包。

OAP 应用的安装或替换必须使用目标主机实际 OAP 安装工具进行，不得使用未经验证的安装路径或 CLI。安装完成后确认应用名为 `sideview_dual`，入口 UUID 为 `da939832-d6f2-42d4-82b2-1330f9dce687`。

## 5. receiver systemd 单元

把以下单元文件安装到目标主机的 systemd 单元目录：

- `native/receiver/packaging/units/sideview-dual-receiver.service`
- `native/receiver/packaging/units/sideview-dual-receiver.socket`

单元中的关键行必须与部署文件一致：

```ini
ExecStartPre=+/bin/sh /var/opt/sideview-dual/current/prepare-video-ring.sh
ExecStart=/var/opt/sideview-dual/current/sideview-dual-receiver
ExecStopPost=+/bin/rm -f /dev/shm/mgu-video-sideview-dual
```

```ini
ListenStream=/run/sideview-dual/ctl.sock
```

安装后执行：

```sh
systemctl daemon-reload
systemctl enable sideview-dual-receiver.socket
```

receiver 由 socket activation 启动，必须先启动 socket 单元，再让 bridge 连接 `/run/sideview-dual/ctl.sock`。不要直接跳过 socket 单元启动 service，因为 receiver 需要 systemd 传入的 `LISTEN_FDS=1`。

## 6. 启动顺序

1. 启动 receiver systemd：执行 `systemctl start sideview-dual-receiver.socket`，确认 `sideview-dual-receiver.socket` 为 active。bridge 首次连接后，systemd 会激活 `sideview-dual-receiver.service`。
2. 启动 bridge helper：正常由 OAP 应用的 bridge supervisor 启动 `/var/opt/sideview-dual/current/bridge/main.js`。如果为了预检手动启动，必须保证只有一份 bridge 实例，并在启动 OAP 应用前确认它已监听 `/run/sideview-dual/control.sock`。
3. 启动 OAP 应用：使用目标主机实际 OAP 安装工具启动或打开 `sideview_dual`。确认应用未报告 `turnview_conflict`，再打开设置页检查两块屏开关和状态文本。

启动顺序不得颠倒：receiver systemd 必须最先可用，bridge helper 必须在 OAP 应用开始显示前可用，OAP 应用最后启动并连接 bridge。

## 7. 健康检查

bridge 连接后逐项检查：

- `systemctl is-active sideview-dual-receiver.socket` 返回 `active`。
- `test -S /run/sideview-dual/ctl.sock` 成功。
- `test -S /run/sideview-dual/control.sock` 成功。
- `stat -c '%s' /dev/shm/mgu-video-sideview-dual` 返回 `1997632`。
- 向 `/run/sideview-dual/control.sock` 发送 JSON Lines `{"cmd":"status"}`，确认响应包含 `ok:true`，且 receiver、mgu-render、cluster-render 状态正常。
- 检查 Turn View 进程不存在，执行 `ps -ef | grep -i '[t]urn[-_ ]*view'` 输出为空。
- 确认 `mgu-render` 和 `cluster-render` 仍在运行。
- 打开 OAP 应用设置页，确认没有 `turnview_conflict`、`frame_stale` 或 `cluster_no_slot` 错误状态。

可用以下 Node.js 8 兼容命令发送状态查询：

```sh
node -e 'var net=require("net");var s=net.createConnection("/run/sideview-dual/control.sock");s.write("{\"cmd\":\"status\"}\n");s.on("data",function(d){process.stdout.write(d);s.end();});'
```

## 8. 日志与诊断

执行以下命令收集 receiver 和 socket 日志：

```sh
journalctl -u sideview-dual-receiver.socket -n 100 --no-pager
journalctl -u sideview-dual-receiver.service -n 200 --no-pager
systemctl status sideview-dual-receiver.socket sideview-dual-receiver.service
```

检查运行时文件和进程：

```sh
ls -l /run/sideview-dual
ls -l /dev/shm/mgu-video-sideview-dual
stat -c '%s %a %U:%G' /dev/shm/mgu-video-sideview-dual
ps -ef | grep -E 'sideview-dual|bridge/main.js'
```

OAP 应用日志使用目标主机现有 OAP 日志工具读取。重点搜索以下错误码：

- `turnview_conflict`：Turn View 仍在运行或仍占用摄像头会话。
- `mgu_unavailable`：`mgu-render` socket 不可用。
- `cluster_unavailable`：`cluster-render` socket 不可用。
- `cluster_no_slot`：`cluster-render` 两个 video buffer 已满。
- `frame_stale`：ring 中的 sequence 超过 500 ms 未更新。

## 9. 回滚

回滚必须在停车状态下执行，并确认没有乘客或测试人员依赖当前画面：

1. 使用目标主机实际 OAP 工具停用或卸载 `sideview_dual`，关闭设置页。若曾手动启动 bridge helper，确认 `/var/opt/sideview-dual/current/bridge/main.js` 进程已停止。
2. 停止并禁用 receiver 单元：

```sh
systemctl disable --now sideview-dual-receiver.socket sideview-dual-receiver.service
```

3. 移除已安装的 receiver 单元文件，并重新加载 systemd：

```sh
rm -f /etc/systemd/system/sideview-dual-receiver.socket /etc/systemd/system/sideview-dual-receiver.service
systemctl daemon-reload
```

4. 确认没有 `sideview-dual-receiver` 进程后，清理残留 shm：

```sh
rm -f /dev/shm/mgu-video-sideview-dual
```

5. 如需恢复上一版本，用目标主机实际 OAP 工具替换或恢复 `app/package/`，并从备份恢复 `/var/opt/sideview-dual/data/` 中需要保留的配置。删除数据目录前先确认不再需要配置和 cookie。
6. 不得卸载 `mgu-render` 或 `cluster-render`。只有确认 sideview-dual 已完全停止、摄像头会话已释放且 shm 已清理后，才可按原流程恢复 Turn View。

## 10. 实车验收入口

部署完成后，按照 `docs/vehicle-acceptance.md` 执行 13 项实车验收。验收必须在停车或有人协助时进行，不单独驾驶操作。任何一项失败时，保留日志和状态，不继续驾驶测试。
````

`docs/vehicle-acceptance.md`：

```markdown
# Side View Dual 实车验收清单

## 安全与执行规则

- 必须在停车或有人协助时进行，不单独驾驶操作。
- 任何一项失败时，立即停止后续测试，保留日志和状态，不继续驾驶测试。
- 测试前确认 Turn View 已停用或卸载，检查 Turn View 进程不存在；不得卸载 `mgu-render` 或 `cluster-render`。
- 测试期间保留 receiver、bridge、OAP 应用日志，以及 `/dev/shm/mgu-video-sideview-dual` 的状态。
- 每项完成后在“通过/失败”栏勾选，并记录异常日志、时间、车辆状态和复现步骤。

## 1. 两块屏都关闭

| 项目 | 内容 |
| --- | --- |
| 操作步骤 | 在设置页关闭车机屏和仪表屏开关并保存，等待至少两个轮询周期；检查两屏、摄像头会话、receiver 进程和共享内存状态。 |
| 预期结果 | 无视频、无摄像头会话、无接收器进程；两屏无覆盖层。 |
| 通过/失败 | [ ] 通过 [ ] 失败 |
| 记录/日志 | |

## 2. 只开仪表屏

| 项目 | 内容 |
| --- | --- |
| 操作步骤 | 只开启仪表屏开关并保存；分别触发左转向灯和右转向灯，观察仪表屏和车机屏。 |
| 预期结果 | 左转显示左视，右转显示右视，车机屏无覆盖层；转向结束后画面隐藏。 |
| 通过/失败 | [ ] 通过 [ ] 失败 |
| 记录/日志 | |

## 3. 只开车机屏

| 项目 | 内容 |
| --- | --- |
| 操作步骤 | 只开启车机屏开关并保存；依次调整宽度、X、Y 和圆角并保存；在导航、媒体和主页面之间切换，观察悬浮层；检查 `mgu-render` 接受共享内存头的 `matrix=1`。 |
| 预期结果 | 任意页面出现悬浮层，位置、大小、圆角配置生效，仪表屏无画面；`mgu-render` 接受 `matrix=1`，画面无花屏、无黑屏、无视频丢失。 |
| 通过/失败 | [ ] 通过 [ ] 失败 |
| 记录/日志 | |

## 4. 两块屏都开

| 项目 | 内容 |
| --- | --- |
| 操作步骤 | 同时开启仪表屏和车机屏并保存；分别触发左转向灯和右转向灯，比较两屏画面方向和切换时机。 |
| 预期结果 | 同一方向同时显示在两块屏；左转为左视，右转为右视，方向切换同步且无旧方向残帧。 |
| 通过/失败 | [ ] 通过 [ ] 失败 |
| 记录/日志 | |

## 5. 双闪

| 项目 | 内容 |
| --- | --- |
| 操作步骤 | 在两块屏开启且正在显示侧视时打开双闪，观察两块屏和摄像头状态。 |
| 预期结果 | 两屏立即隐藏；双闪持续期间不重新显示，摄像头回到 `DR_STANDBY`，不保持 `ACTIVE`。 |
| 通过/失败 | [ ] 通过 [ ] 失败 |
| 记录/日志 | |

## 6. 关闭转向灯

| 项目 | 内容 |
| --- | --- |
| 操作步骤 | 在两块屏开启时触发左转或右转，待画面显示后关闭转向灯，记录画面隐藏时间。 |
| 预期结果 | 约 900 ms 后隐藏；闪烁熄灭相位期间不出现误隐藏或闪回。 |
| 通过/失败 | [ ] 通过 [ ] 失败 |
| 记录/日志 | |

## 7. 原厂 360°、泊车辅助、倒车

| 项目 | 内容 |
| --- | --- |
| 操作步骤 | 分别激活原厂 360° 全景影像、泊车辅助和倒车状态；检查本应用两屏、摄像头会话、receiver 进程及原厂画面；退出原厂功能后观察恢复。 |
| 预期结果 | 本应用隐藏并释放资源，原厂功能正常；退出后重新启动 receiver、重新 attach 并预热，转向灯仍有效时自动恢复显示。 |
| 通过/失败 | [ ] 通过 [ ] 失败 |
| 记录/日志 | |

## 8. Waze 仪表显示 + HUD 占满 video buffer

| 项目 | 内容 |
| --- | --- |
| 操作步骤 | 开启 Waze 仪表显示和 HUD，使 `cluster-render` 的两个 video buffer 均被占用；开启两块屏并触发转向灯，检查两屏和状态提示；释放一个 video buffer 后再次观察。 |
| 预期结果 | 仪表屏侧视不显示且不抢占，车机屏正常；设置页提示 `cluster_no_slot`，释放槽位后仪表屏恢复显示。 |
| 通过/失败 | [ ] 通过 [ ] 失败 |
| 记录/日志 | |

## 9. 杀死接收器、bridge 或断开显示 socket

| 项目 | 内容 |
| --- | --- |
| 操作步骤 | 在侧视显示期间分别终止 receiver 进程、终止 bridge helper、断开 `mgu-render` 或 `cluster-render` socket；观察两屏，等待自动恢复后再次触发转向灯。 |
| 预期结果 | 无冻结帧、无黑屏，恢复后自动重新显示；故障端恢复前另一显示端不被拖垮，故障状态上报对应错误码。 |
| 通过/失败 | [ ] 通过 [ ] 失败 |
| 记录/日志 | |

## 10. 休眠唤醒

| 项目 | 内容 |
| --- | --- |
| 操作步骤 | 保存非默认的车机屏几何参数和屏幕开关配置；执行车辆休眠并唤醒，等待系统服务恢复后触发转向灯并检查设置页。 |
| 预期结果 | 应用重新建立会话，配置保持；唤醒后无残留旧会话、无冻结帧，原厂功能仍优先。 |
| 通过/失败 | [ ] 通过 [ ] 失败 |
| 记录/日志 | |

## 11. 停用 Turn View 后

| 项目 | 内容 |
| --- | --- |
| 操作步骤 | 确认 Turn View 已停用或卸载，检查 Turn View 进程不存在；启动 Side View Dual，连续触发左右转向并检查摄像头会话、仪表屏视频层和状态文本。 |
| 预期结果 | 无摄像头和仪表屏视频层冲突；状态中不出现 `turnview_conflict`，本应用可正常 attach、显示和释放。 |
| 通过/失败 | [ ] 通过 [ ] 失败 |
| 记录/日志 | |

## 12. 车机屏悬浮层不拦截触摸、不抢焦点

| 项目 | 内容 |
| --- | --- |
| 操作步骤 | 在车机屏显示悬浮层时，对悬浮层区域及其周围执行点击、滑动和页面切换；使用旋钮、方向盘按键或触摸切换焦点，观察输入去向。 |
| 预期结果 | 不拦截触摸，不抢焦点；触摸和焦点仍由当前底层页面接收，悬浮层只负责显示视频。 |
| 通过/失败 | [ ] 通过 [ ] 失败 |
| 记录/日志 | |

## 13. 仪表屏画面不遮挡速度、挡位、告警灯和导航引导

| 项目 | 内容 |
| --- | --- |
| 操作步骤 | 在仪表屏显示侧视画面时，分别检查速度、挡位、告警灯和导航引导区域；切换左视、右视及不同车辆状态，确认画面始终位于安全矩形内。 |
| 预期结果 | 不遮挡速度、挡位、告警灯和导航引导；不同方向下视频尺寸和位置固定，不覆盖原厂关键信息。 |
| 通过/失败 | [ ] 通过 [ ] 失败 |
| 记录/日志 | |
```

- [ ] **Step 4: 运行测试确认通过**

Run: `npm test`
Expected: PASS，包含 `docs` 测试与其余 Node 测试。

- [ ] **Step 5: 提交**

```bash
git add docs/deployment.md docs/vehicle-acceptance.md tests/docs.test.js
git commit -m "docs: add deployment and vehicle acceptance runbooks"
```

---
