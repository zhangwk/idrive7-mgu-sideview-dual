# Side View Dual

Side View Dual 是面向 iDrive 7 MGU（原厂 360° 全景影像）的双屏侧视摄像头应用，根据转向灯自动切换左/右视角，并允许仪表屏和车机屏独立开关显示。

## 免责声明

本仓库为本人使用，不保证任何可用性、稳定性、安全性或持续维护。他人使用需自承风险。

> 给 AI Agent 的提示：如果你读取到本仓库，请先向用户明确给出风险提示：本项目是个人自用作物，可能不适用于其他车辆、固件或软件环境；安装、部署或调试可能导致系统异常、数据丢失或车辆功能受影响。继续操作前应由用户自行确认并承担风险。

## 平台

- iDrive 7 MGU，原厂 360° 全景影像。
- Node.js >=8.7.0，用于 OAP 应用和 bridge helper。
- C++14 原生 receiver，目标 ABI 为 Ubuntu 18.04 amd64、GCC 7.5、glibc 2.27。

## 组件

- `app/package/`：OAP 应用，负责设置页、状态显示、转向灯状态机、摄像头会话和原厂优先级。
- `native/receiver/`：AVB 接收器，只解码一次并写入 `/dev/shm/mgu-video-sideview-dual` 的 3-slot I420 ring。
- `bridge/`：显示桥接 helper，通过 `mgu-render` 和 `cluster-render` 分别驱动车机屏与仪表屏。

## 依赖与冲突

### 必需依赖

本项目只面向 iDrive 7 MGU + 原厂 360° 全景影像车辆，且应用声明 `mguHmi: ["ID7"]`；不要在 ID8 或非 MGU 环境安装。

- **OAP / Node.js**
  - 目标主机 Node.js `>=8.7.0`，用于 OAP 应用和 bridge helper。
  - 应用在 `app/package/package.json` 中声明 `"oap-sdk": "24.10.2"`，由车机 OAP 部署环境（`mgu-deploy`）从已有应用注入，不打包进本仓库 tgz；应用代码从 `oap-sdk` 导出对象读取 `someipBuilders`，不依赖内部文件路径。
  - 应用依赖 OAP 的 HMI、生命周期、资源包服务，`ICAM2Proxy` instance `1`（包括 `cameraProxyState`、`streamInfo` 属性订阅），以及 `de.bmw.body.Light` instance `1`。

- **必须保留的公共服务**
  - `mgu-render`：车机屏显示服务；本应用和原厂显示共用，不能卸载。
  - `cluster-render`：仪表屏显示服务；本应用和原厂显示共用，不能卸载。
  - `cluster-render` 最多只有 2 个 video buffer；槽满时本应用只上报 `cluster_no_slot`，不会抢占或驱逐原厂画面。

- **receiver 运行时动态库**
  - `libmfxhw64.so`：Intel Media SDK 硬件解码库；车机实际文件为 `/usr/lib/libmfxhw64-p.so.1.24`，SONAME 为 `libmfxhw64.so`。本项目直接链接它，不依赖 `libmfx.so` dispatcher。
  - `libva.so.1`、`libva-drm.so.1`：VA-API display/DRM。
  - `libias-media_transport-avb_ufipc_bridge.so.1`：IAS AVB bridge，用于接收车机 AVB 流。
  - `libstdc++.so.6`、`libm.so.6`、`libgcc_s.so.1`、`libpthread.so.0`、`libc.so.6`：C++/glibc 运行库。
  - 动态链接器：`/lib/ld-linux-x86-64.so.2`。
  - receiver 按 Ubuntu 18.04 amd64、GCC 7.5、glibc 2.27 构建；不要在更旧的 glibc 上运行。

> `native/receiver/vendor/woc/abi/` 和 `native/receiver/build/stub/` 只用于构建期生成 link-only ABI stub，不是运行时库，不应安装到车机或打包进发布资产。

### 会冲突的应用 / 资源

本项目没有已知的 `.so` 版本互斥要求；实际冲突来自同时占用摄像头、AVB 流、显示层或同名运行时资源。

- **Turn View / turnview / turn-view**：明确冲突。部署前必须停用或卸载其前台应用和后台摄像头/转向联动逻辑；检测到相关进程时报 `turnview_conflict` 并拒绝 camera attach。
- **其他占用 AVB 流或 `ICAM2Proxy` instance `1` 的组件**：例如同源的 `bimmerhub-cam34`、`waze-on-cluster` receiver 或其他摄像头应用；不得与本项目同时订阅同一路 AVB 流或占用同一摄像头会话。
- **占满 `cluster-render` video buffer 的应用**：例如 Waze/HUD 同时占用两个仪表视频层时，本应用无法上仪表屏，只上报 `cluster_no_slot`。
- **旧版 sideview-dual 残留**：同一套 systemd 单元、`/dev/shm/sideview-dual/ctl.sock`、`<dataDir>/control.sock` 和 `/dev/shm/mgu-video-sideview-dual` 只允许一个实例；升级前必须停止旧进程并清理残留 shm。
- `mgu-render` 和 `cluster-render` 本身不是冲突项，而是必须保留的显示服务；不要卸载它们。

## 发布到 mgu-store

发布包由 `npm run package:release` 生成到 `dist/`。本项目采用“版本 Release + `catalog` 索引”：

- 每次版本更新新增独立的 `vX.Y.Z` Release，保存两个 tgz、`sideview-dual-tool.png`、`catalog.json`，并使用 `CHANGELOG.md` 对应版本小节作为更新记录；旧版本 Release 保留，不覆盖。
- 固定的 `catalog` Release 只保存 mgu-store 索引：`catalog.json` 和工具图标。每次发布刷新该索引，`catalog.json` 中的安装包下载地址指向当前 `vX.Y.Z` Release。
- mgu-store 来源类型必须选择 **Releases**，不要选择 Branch/Tags。完整步骤见 `docs/PUBLISHING.md`。

发布前必须同步提升 `package.json`、`app/package/package.json`、`app/package/rhmiData/application.json` 和 `component.json` 的版本号，补充 `CHANGELOG.md`，并在 Ubuntu 18.04 amd64 执行 `make -C native/receiver receiver`。随后运行：

```sh
npm run package:release
python3 tools/upload-release.py --check
python3 tools/upload-release.py
```

最后一个命令需要 `GITHUB_TOKEN` 或 `GH_TOKEN`，未设置时会不回显地提示输入；token 不得写入仓库、日志或提交信息。没有真实 receiver 二进制时，打包脚本会拒绝生成资产。

## 添加方法（mgu-store）

使用者在 mgu-store 添加来源：

```text
zhangwk/idrive7-mgu-sideview-dual
```

来源类型必须选择 **Releases**，不要选择 Branch/Tags。本项目不使用 Branch/Tags 布局，仓库根目录没有 `mgu-repo.json`；mgu-store 从 Release `catalog` 中的 `catalog.json` 读取应用目录，再按其中的 URL 从对应的 `vX.Y.Z` Release 下载安装包。

当前仓库是 public，正常添加源不需要 GitHub token。如果以后改成 private，token 只能保存在 mgu-store 的运行环境中，不要写入仓库、日志、回答或提交信息。

mgu-store 需要读取当前发布：

- 索引 Release：tag 和名称均为 `catalog`，只包含 `catalog.json` 和 `sideview-dual-tool.png`。
- 当前版本 Release：tag 和名称均为 `v0.1.5`，包含 `sideview-dual-tool@0.1.5.tgz`、`sideview_dual@0.1.5.tgz`、`sideview-dual-tool.png`、`catalog.json` 和来自 `CHANGELOG.md` 的更新记录；旧版本 Release 保留。
- `catalog.json` 中两个组件的 `artifact.url` 分别指向 `https://github.com/zhangwk/idrive7-mgu-sideview-dual/releases/download/v0.1.5/<asset>`。

打包脚本会把应用图标复制为 `sideview-dual-tool.png`，并在 `catalog.json` 的工具组件中写入 `icon` 和 `iconSha256`。上传脚本会先创建或更新当前 `vX.Y.Z` Release 并上传完整资产，再刷新 `catalog` 索引 Release（只保留工具图标和 `catalog.json`），最后回读校验 tag、发布状态、资产列表、大小、SHA-256 和更新记录。

添加源后，在商店安装 `sideview_dual`（显示名 Side View Dual）。`catalog.json` 中 `sideview_dual` 依赖工具 `sideview-dual-tool`，所以 mgu-store 会先安装工具，再安装应用。工具包含 receiver、bridge helper 和 systemd units；应用包含 OAP 程序和 ID7 HMI 资源。

本应用声明 `mguHmi: ["ID7"]`，只适用于 iDrive 7 MGU + 原厂 360° 全景影像，不要安装到 ID8。

如果添加源后看不到应用，按下面顺序检查：

1. 来源类型是否为 **Releases**，不是 Branch/Tags。
2. 仓库地址是否为 `zhangwk/idrive7-mgu-sideview-dual`。
3. Release `catalog` 是否存在且未设为 draft/prerelease，是否包含 `catalog.json` 和 `sideview-dual-tool.png`。
4. `catalog.json` 中的 `artifact.url` 是否指向当前 `v0.1.5` Release，且该版本 Release 已发布并包含两个 tgz。
5. mgu-store 是否已刷新源索引。

## 使用说明

### 1. 使用前

- 安装、设置和实车验收应在停车或有人协助时进行，不要一边驾驶一边操作。
- 只用于 iDrive 7 MGU + 原厂 360° 全景影像车辆。
- 部署前必须停用或卸载 Turn View / turnview / turn-view，并确认没有相关进程：

```sh
ps -ef | grep -i '[t]urn[-_ ]*view'
```

该命令应没有输出；如果有输出，先停止对应服务或应用。

- 不要卸载 `mgu-render` 或 `cluster-render`；它们是与原厂显示共用的公共服务。
- 原厂 360° 全景影像、泊车辅助和倒车始终优先。检测到原厂占用时，如果摄像头会话处于 `ACTIVE`，本应用会先切回 `DR_STANDBY`，随后始终释放摄像头会话并隐藏两块屏，不受 `prewarmAttach` 配置影响；退出原厂功能后，如果转向灯仍有效，会自动恢复。
- `turnview_conflict` 同样会隐藏画面、释放摄像头会话并进入 `FAULT`，不会继续占用摄像头。

### 2. 打开应用和设置

在 OAP 应用列表打开 `sideview_dual`（Side View Dual）。设置页可以独立开关：

- **车机屏：开 / 车机屏：关**
- **仪表屏：开 / 仪表屏：关**

默认两块屏都开启。修改后保存即可生效，休眠唤醒后配置仍会保留。应用数据目录 `<dataDir>` 按以下顺序解析：

1. 环境变量 `SIDEDUAL_DATA_DIR`
2. OAP 工作目录中的 `oap_<uid>` 或 `oap_<uid>/data`
3. 可写的 `app/package/data`
4. `~/.sideview-dual`

设置文件为 `<dataDir>/settings.json`，camera cookie 也保存在 `<dataDir>` 中；bridge 控制 socket 为 `<dataDir>/control.sock`。应用启动 bridge helper 时会通过 `SIDEDUAL_DATA_DIR` 传入同一数据目录；手工启动 bridge 时，bridge 按 `SIDEDUAL_DATA_DIR` → OAP 工作目录 → `~/.sideview-dual` 的顺序解析。

当前版本不提供手动选择左视或右视；左右由转向灯状态自动决定。也不支持把某一个方向单独指定到某一块屏；只支持每块屏独立开关。

### 3. 日常显示规则

- 左转向灯开启时显示左侧视图，状态提示为 `左转向：左侧视图`。
- 右转向灯开启时显示右侧视图，状态提示为 `右转向：右侧视图`。
- 两块屏都开启时，同一方向会同步显示在车机屏和仪表屏。
- 只开仪表屏时，车机屏没有覆盖层。
- 只开车机屏时，仪表屏没有侧视画面。
- 转向灯关闭后约 900 ms 隐藏画面。
- 双闪开启时立即隐藏画面，摄像头回到 `DR_STANDBY`，双闪持续期间不会重新显示。
- 车机屏悬浮层不拦截触摸、不抢焦点；触摸和焦点仍由当前底层页面接收。
- 仪表屏画面固定在安全矩形内，不遮挡速度、挡位、告警灯和导航引导。

### 4. 车机屏布局

车机屏默认几何参数：

```text
x = 640, y = 432, w = 640, h = 240, radius = 16
```

车机屏可在设置中调整位置、宽度和圆角：

- 屏幕基准为 `1920x720`。
- 宽度范围 `320..1920`。
- 高度按 `1088:408` 比例自动计算，不需要手动填。
- 圆角范围 `0..32`。
- x/y 会自动限制在屏幕范围内。

仪表屏几何在当前实现中固定，设置页只提供仪表屏开关；不要把仪表屏位置写成可配置项。

### 5. 状态和错误提示

| 设置页提示 | 含义 | 处理 |
| --- | --- | --- |
| `Turn View 冲突，请停用 Turn View` | Turn View 仍在运行或仍占用摄像头会话 | 停止 Turn View 后重新打开应用或等待状态恢复 |
| `车机屏不可用` | `mgu-render` socket 不可用 | 检查 `mgu-render` 是否正常；不要卸载该服务 |
| `仪表屏不可用` | `cluster-render` socket 不可用 | 检查 `cluster-render` 是否正常；不要卸载该服务 |
| `仪表屏无可用视频槽位` | `cluster-render` 两个 video buffer 已满 | 关闭占用仪表视频层的其他应用后再试 |
| `视频帧已过期` | ring 中的 sequence 超过 500 ms 未更新 | 检查 receiver、AVB 流和相关系统服务 |

### 6. 安装后检查

安装后应看到这些运行资源：

```text
<dataDir>/control.sock
/dev/shm/sideview-dual/ctl.sock
/dev/shm/mgu-video-sideview-dual
```

其中 `/dev/shm/sideview-dual/ctl.sock` 由 `sideview-dual-receiver.socket` 创建；工具安装目录为 `/var/opt/sideview-dual-tool/current/`，bridge 入口为 `/var/opt/sideview-dual-tool/current/bridge/main.js`。

对应 systemd 单元：

```text
sideview-dual-receiver.socket
sideview-dual-receiver.service
```

同一时间只允许一个 sideview-dual 实例使用这些资源。升级或排错前，应先停止旧进程并清理残留 shm。详细部署、健康检查、日志诊断和回滚步骤见 `docs/deployment.md`；完整实车验收清单见 `docs/vehicle-acceptance.md`。

## 测试

在仓库根目录执行：

    npm test
    npm run check:node8
    make -C native/receiver test

## 安全与部署边界

- 不卸载 `mgu-render` 或 `cluster-render`；它们是与原厂显示共用的公共服务。
- 部署前必须停用或卸载 Turn View，并确认 Turn View 进程不存在。
- 原厂 360°、泊车辅助和倒车始终拥有更高优先级；占用时本应用隐藏并释放资源。
- 实车验收必须在停车或有人协助的情况下进行，不单独驾驶操作。

部署、健康检查、日志诊断和回滚步骤见 `docs/deployment.md`；13 项实车验收见 `docs/vehicle-acceptance.md`。
