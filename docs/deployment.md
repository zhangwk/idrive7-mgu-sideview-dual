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

## 11. mgu-store 发布资产

通过 mgu-store 安装时，来源为 `zhangwk/idrive7-mgu-sideview-dual` 的 GitHub **Releases**，不是 Branch/Tags。Release 标签和名称必须为 `catalog`，资产为：

- `sideview-dual-tool@0.1.3.tgz`：receiver、bridge helper、systemd units 和许可证。
- `sideview_dual@0.1.3.tgz`：扁平 OAP 应用包。
- `sideview-dual-tool.png`：receiver 工具图标。
- `catalog.json`：最后上传，供 mgu-store 读取组件清单。

catalog 中应用 `sideview_dual` 通过 `requires` 依赖工具 `sideview-dual-tool`，因此工具会先安装。公共仓库无需 token；私有仓库只能在 mgu-store 运行环境中配置 token，不得写入仓库或日志。生成与校验步骤见 `docs/PUBLISHING.md`。
