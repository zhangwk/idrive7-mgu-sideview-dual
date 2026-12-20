# 关注源上次检查记录

检查时间：2026-12-20 16:07（Asia/Shanghai）
数据源：GitHub API（主分支最新提交 / 最新 Release / 最新 Tags）

| 仓库 | 默认分支 | 最近推送 | 最新 Release | 最新提交 |
| --- | --- | --- | --- | --- |
| cauliflowermossgrape/idrive7-apps | main | 2026-12-19T23:21Z | 无 | 7f21a0d8 README: three ways to install (iDriveApps.com, MGU Store, build it yourself), in every README language |
| robertnisipeanu/idrive-apps | main | 2026-12-19T22:13Z | waze-on-cluster@0.18.3 (2026-12-19) | ecc91f43 Merge pull request #419 from robertnisipeanu/perf/host-next-cfde33 |
| robertnisipeanu/mgu-store | main | 2026-12-20T07:54Z | mgu-render@0.8.2 (2026-12-19) | cd2b9122 Merge pull request #505 from robertnisipeanu/docs/readme-app-sources |
| IterioDev/car-apps | main | 2026-12-19T21:16Z | 无（tags 至 1.1.102） | 68bf413d Merge pull request #78 from robertnisipeanu/fix/comfort-bcp-discovery |
| bimmer-lab/apps | main | 2026-11-28T23:23Z | 无 | bfecc14c Cluster Themes 0.19.11: power in hp or kW |
| M850i-amn/idrive7-apps | main | 2026-11-17T20:54Z | 无 | 0dfa5831 Side View 0.5.4: no mosaic on the cluster at start |
| Hyperionism/idrive7-cockpit-plus | main | 2026-12-12T19:50Z | v0.9.29 (2026-12-12) | 8459ae5f v0.9.29: upgrade idrive-apps, drop mgu-render … |

重点关注：
- bimmer-lab/apps PR #27（E36 主题）：state=open，merged=false，2026-11-21 更新（标题 Cluster Themes 0.20.7: E36 theme (+ HmiMediaState install fix)），无变化
- M850i-amn/idrive7-apps：main 最新仍为 Side View 0.5.4；`sideview-cam` 分支最新仍为 fad12ce0（2026-11-17，Side View 0.4.0 + amn-sideview-cam 0.2.0）
- robertnisipeanu/mgu-store：本次新增 Renderer 0.8.0–0.8.2、Deploy tool 0.8.48、Updater 0.8.88–0.8.90、Internet uplink 0.7.31、Store 0.9.61–0.9.63、Store fonts 1.0.0
- robertnisipeanu/idrive-apps：本次新增 Maps on cluster（waze-on-cluster）0.17.2、0.18.0–0.18.3 与 0.9.0、0.9.1、0.10.0、0.10.1，Cluster renderer 0.9.13、0.9.14、0.10.0；新增 iDrive 8 maps-on-cluster 功能（PR #350）
- cauliflowermossgrape/idrive7-apps：本次新增 Redline 2.1.31–2.1.35、M Vitals 2.28.16、Ambient config 2.8.22–2.8.24、README 三种安装方式说明
- IterioDev/car-apps：本次新增 Comfort 相关 PR #78–#80（ambient light 发现、Roof zone、诊断日志）；tags 仍至 1.1.102
- Hyperionism/idrive7-cockpit-plus：无变化（v0.9.29）
