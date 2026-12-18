# Changelog

本文件记录 Side View Dual 的版本更新。发布 `vX.Y.Z` 时，GitHub Release 的更新说明取自对应版本小节；`catalog` Release 只作为 mgu-store 索引。

## [0.1.5] - 2026-12-18

### Added

- 应用声明 `oap-sdk: 24.10.2` 与空依赖 `npm-shrinkwrap.json`，打包时由 mgu-deploy 从车机已有应用注入 OAP SDK，不把 SDK 打进应用包。
- `manifest.json` 增加 `de.bmw.infotainment.certification.Certification` 代理声明，并补充 `en_GB` 文本资源。
- 发布独立 `v0.1.5` Release，保留 `v0.1.4` 历史版本。

### Fixed

- 重构应用生命周期为事件驱动：`app.start()` 不再等待 HMI 和 runtime，收到 `initialized` 后按“runtime/HMI → 入口映射 → registerActive → app.initialized → 可见性 → runtime 启动 → 打开入口”的顺序初始化，修复点击应用无反应、应用打不开和重复初始化。
- 处理 HMI 延迟到达：后台启动时只调用 `app.initialized()`，不创建 runtime/UI；之后 HMI 到达、`entryPointExecute` 或 `changeVisibility` 触发时自动恢复 runtime、UI、入口映射和上次入口。
- 修复初始化过程中收到入口点击时可能被丢弃的问题；`entryPointExecute` 在初始化前排队，在初始化后只打开一次入口。
- 移除 `mguAppStartType: autostart`，入口点显式声明 `availability: ENABLED`。
- 应用代码改为从 `oap-sdk` 导出对象读取 `someipBuilders`，不再依赖内部文件路径。
- 修复 RHMI 布局：改用 `LT_State_Wide` 和 `LT_Button_1Row`，Titlebar 放到 List 前，去掉 XML container 与 `uiDescription.json` 重复的 `MAIN` 名称。
- UI 改为逐按钮绑定并允许重试，单个按钮绑定失败不会导致整个设置页按钮全部失效。
- 重绘 140x140 极简透明圆角图标，并同步作为 receiver 工具图标。

## [0.1.4] - 2026-12-18

### Added

- 新增 receiver 工具图标 `sideview-dual-tool.png`，并在 `catalog.json` 中写入 `icon` 与 `iconSha256`。
- 发布流程改为“版本 Release + catalog 索引”：每个版本使用独立的 `vX.Y.Z` Release 保存安装包、图标和更新记录。

### Fixed

- 改进应用启动流程、入口点解析和初始化超时处理，避免应用打开后无响应或停在空白状态。
- 运行数据目录改为自动解析（`SIDEDUAL_DATA_DIR`、OAP 工作目录、应用数据目录、`~/.sideview-dual`），控制 socket 改为 `<dataDir>/control.sock`。
- receiver socket 改为 `/dev/shm/sideview-dual/ctl.sock`，bridge helper 安装路径改为 `/var/opt/sideview-dual-tool/current/`。
- 原厂 360° 全景影像、泊车辅助和倒车占用时，摄像头会话从 `ACTIVE` 先回 `DR_STANDBY`，随后始终释放并隐藏双屏；`turnview_conflict` 同样释放并进入 `FAULT`。
- 加强 OAP 摄像头状态订阅（`cameraProxyState`、`streamInfo`）、cookie/配置原子写入、bridge 重连和旧 socket 事件过滤。
- 加强 receiver 视频 ring 的安全创建与复用，systemd 单元增加 socket 依赖和失败自动重启。
- 同步部署、发布和实车验收文档，补充回归测试。

## [0.1.3] - 2026-12-18

### Fixed

- 保留已配置的仪表屏几何参数，规范化嵌套的 OAP 摄像头状态。
- 防止 bridge/controller 恢复过程中的旧 socket 事件和重试风暴。
- 预热阶段优先显示危险告警 UI，并绑定初始 UI 配置。

## [0.1.2] - 2026-12-17

### Added

- 启用 OAP 应用入口点。
- 添加应用图标。

## [0.1.1] - 2026-12-17

### Fixed

- 将日志 ID 改为符合要求的四字符大写格式。

## [0.1.0] - 2026-12-17

### Added

- 初始版本：转向灯状态机、摄像头会话与优先级管理、配置持久化、双屏控制器、AVB receiver、bridge helper、OAP 应用界面及 mgu-store 打包。
