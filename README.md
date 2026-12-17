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
  - `oap-sdk` 和 `oap-sdk/src/someip/someipBuilders` 由目标 OAP 运行时提供，不打包进本仓库产物。
  - 应用依赖 OAP 的 HMI、生命周期、资源包服务，`ICAM2Proxy` instance `1`，以及 `de.bmw.body.Light` instance `1`。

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
- **旧版 sideview-dual 残留**：同一套 systemd 单元、`/run/sideview-dual/` socket 和 `/dev/shm/mgu-video-sideview-dual` 只允许一个实例；升级前必须停止旧进程并清理残留 shm。
- `mgu-render` 和 `cluster-render` 本身不是冲突项，而是必须保留的显示服务；不要卸载它们。

## 发布到 mgu-store

发布包由 `npm run package:release` 生成到 `dist/`。mgu-store 来源类型必须选择 **Releases**，并在 GitHub 创建标签和名称均为 `catalog` 的 Release，上传两个 tgz 和 `catalog.json`。完整步骤见 `docs/PUBLISHING.md`。

发布前必须在 Ubuntu 18.04 amd64 执行 `make -C native/receiver receiver`；没有真实 receiver 二进制时，发布脚本会拒绝生成资产。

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
