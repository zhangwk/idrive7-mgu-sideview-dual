# Changelog

本文件记录 Side View Dual 的版本更新。发布 `vX.Y.Z` 时，GitHub Release 的更新说明取自对应版本小节；`catalog` Release 只作为 mgu-store 索引。

## [0.1.7] - 2026-12-21

### Changed

- 应用图标与工具图标替换为新的 140×140 双屏侧视图标（白色车顶、左右侧视画面与转向箭头），由导出图的 1024 母版缩放得到。

## [0.1.6] - 2026-12-20

### Fixed

- 应用不再改写入口点的名称和图标，只上报 `availability`：入口点由应用管理器从 `application.json` 用自身资源包插入，用应用自己的资源包写名称会在应用停止后让入口点失去名称；同时从 `rhmiData/application.json` 移除非标准的 `availability` 字段。
- 应用状态通道（`appStatusProxyReady`）就绪时，前台启动立即上报 `registerActive`，避免应用管理器在启动后停止应用。
- 修复 HMI 可见性判断：忽略启动过程中上报的空 `applicationStackChanged`，不再把应用误报为不可见；只有在前台出现过之后才上报隐藏。
- 打开入口状态（`openEntryState`）被 HMI 拒绝或超时（点按后约 10 秒）时，直接 `openState('MAIN')` 打开设置页，不再停留在空白。
- 修复 SOME/IP 代理创建：优先使用车机 oap-sdk 提供的 `someipBuilders.buildTypedProxy(interface, instance)`，随后 `init()` 与 `waitUntilAvailable()`；`buildAndInitTypedProxy` 仅作为回退。
- 修复设置页文本写入：`setValue` 的单元名使用 `Text`，并缓存 `getByName` 结果，避免每 100 ms 重复全量扫描组件。
- 启动过程写入 `<dataDir>/sideview-dual.log`（阶段、入口点与错误），便于车机排查。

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
