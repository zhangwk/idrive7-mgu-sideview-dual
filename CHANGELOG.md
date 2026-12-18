# Changelog

本文件记录 Side View Dual 的版本更新。发布 `vX.Y.Z` 时，GitHub Release 的更新说明取自对应版本小节；`catalog` Release 只作为 mgu-store 索引。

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
