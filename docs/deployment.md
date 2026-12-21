# Side View Dual 部署与回滚手册

## 1. 适用范围与前置条件

本手册适用于 iDrive 7 MGU、原厂 360° 全景影像车辆。部署和回滚必须在停车状态下进行，并遵循车辆维修安全规范。

部署前必须具备：

- 已构建的 `sideview-dual-receiver`、`bridge/main.js` 和 `app/package/`。
- 目标主机上的 Node.js `>=8.7.0`，用于运行 bridge helper 和 OAP 应用。
- 目标主机的实际 OAP 安装/替换工具及其权限。
- 目标主机的 systemd 管理权限。
- 已备份目标机实际 `<dataDir>` 中的配置和 camera cookie；数据目录解析规则见第 2 节。

## 2. 固定路径与数据目录

| 用途 | 路径 |
| --- | --- |
| 当前版本文件 | `/var/opt/sideview-dual-tool/current/` |
| 应用数据目录 | `<dataDir>`，按下方顺序解析 |
| 设置文件 | `<dataDir>/settings.json` |
| camera cookie | `<dataDir>/camera-cookie.json`，并镜像到 `/dev/shm/sideview-dual-cookies` |
| receiver 控制 socket | `/dev/shm/sideview-dual/ctl.sock` |
| bridge 控制 socket | `<dataDir>/control.sock` |
| 共享内存视频 ring | `/dev/shm/mgu-video-sideview-dual` |
| bridge 入口 | `/var/opt/sideview-dual-tool/current/bridge/main.js` |
| receiver 可执行文件 | `/var/opt/sideview-dual-tool/current/sideview-dual-receiver` |
| ring 创建脚本 | `/var/opt/sideview-dual-tool/current/prepare-video-ring.sh` |

`<dataDir>` 按以下顺序解析：

1. 环境变量 `SIDEDUAL_DATA_DIR`。
2. OAP 工作目录中的 `oap_<uid>` 或 `oap_<uid>/data`。
3. 对 OAP 应用额外尝试可写的 `app/package/data`；bridge helper 不引用 `app/package`，手工启动时跳过这一项。
4. `~/.sideview-dual`。

正常由 OAP 应用启动 bridge helper 时，应用会通过 `SIDEDUAL_DATA_DIR` 把同一个 `<dataDir>` 传给 bridge。应用和 bridge 都会把 `<dataDir>` 权限设为 `0700`；设置和 cookie 文件以 `0600` 创建。

`/dev/shm/sideview-dual/ctl.sock` 由 `sideview-dual-receiver.socket` 创建，socket 文件权限为 `0660`、组为 `tm_oap_app`，目录权限为 `0755`。`/dev/shm/mgu-video-sideview-dual` 由 receiver 启动前脚本以 root 安全创建，权限为 `0664`、所有者为 `root:hmi_5000`；如果已有安全且可复用的单链接 root 文件则直接复用，遇到符号链接、非 root 文件或多链接文件会拒绝启动。

## 3. 部署前检查

1. 停用或卸载 Turn View 及其后台摄像头、转向联动逻辑。使用目标主机现有的服务或 OAP 工具完成停用，不要只关闭前台页面。
2. 检查 Turn View 进程不存在。使用车机实际的服务名和进程名检查，并执行 `ps -ef | grep -i '[t]urn[-_ ]*view'`，输出必须为空；若实际进程名不同，以车机现有 Turn View 单元或进程名为准，不得跳过此检查。
3. 确认 `mgu-render` 和 `cluster-render` 处于运行状态。不得卸载 `mgu-render` 或 `cluster-render`，它们是本应用和原厂显示共同依赖的公共显示服务。
4. 检查旧版 sideview-dual 进程、`/dev/shm/sideview-dual/ctl.sock`、`<dataDir>/control.sock` 和 shm 文件。确认没有 receiver 或 bridge 占用后，再处理残留文件；不要删除仍被进程使用的 socket 或 ring。
5. 确认没有其他应用正在占用 `ICAM2Proxy` 的摄像头会话。Turn View 仍在运行或占用摄像头时，不得继续部署。

## 4. 安装文件与 OAP 应用

将工具构建产物放到 `/var/opt/sideview-dual-tool/current/`：

- `sideview-dual-receiver`：可执行文件。
- `prepare-video-ring.sh`：root 执行的 ring 准备脚本。
- `bridge/main.js` 及其依赖的 `bridge/` 文件：由 OAP 应用启动的 bridge helper。
- `app/package/`：OAP 应用包，由 mgu-store 或目标主机实际 OAP 安装工具安装。

OAP 应用的安装或替换必须使用目标主机实际 OAP 安装工具进行，不得使用未经验证的安装路径或 CLI。安装完成后确认应用名为 `sideview_dual`，入口 UUID 为 `da939832-d6f2-42d4-82b2-1330f9dce687`。

## 5. receiver systemd 单元

把以下单元文件安装到目标主机的 systemd 单元目录：

- `native/receiver/packaging/units/sideview-dual-receiver.service`
- `native/receiver/packaging/units/sideview-dual-receiver.socket`

单元中的关键行必须与部署文件一致：

```ini
ExecStartPre=+/bin/sh /var/opt/sideview-dual-tool/current/prepare-video-ring.sh
ExecStart=/var/opt/sideview-dual-tool/current/sideview-dual-receiver
Restart=on-failure
RestartSec=5
```

```ini
ListenStream=/dev/shm/sideview-dual/ctl.sock
```

不要在单元中添加用于删除 ring 的 `ExecStopPost` 指令；receiver 重启时应由 `prepare-video-ring.sh` 安全复用或拒绝不安全的已有条目。安装后执行：

```sh
systemctl daemon-reload
systemctl enable sideview-dual-receiver.socket
```

receiver 由 socket activation 启动，必须先启动 socket 单元，再让 bridge 连接 `/dev/shm/sideview-dual/ctl.sock`。不要直接跳过 socket 单元启动 service，因为 receiver 需要 systemd 传入的 `LISTEN_FDS=1`。

## 6. 启动顺序

1. 启动 receiver systemd：执行 `systemctl start sideview-dual-receiver.socket`，确认 `sideview-dual-receiver.socket` 为 active。bridge 首次连接 `/dev/shm/sideview-dual/ctl.sock` 后，systemd 会激活 `sideview-dual-receiver.service`。
2. 启动 bridge helper：正常由 OAP 应用的 bridge supervisor 启动 `/var/opt/sideview-dual-tool/current/bridge/main.js`。bridge 监听 `<dataDir>/control.sock`，并连接 `/dev/shm/sideview-dual/ctl.sock`。如果为了预检手动启动，必须保证只有一份 bridge 实例，并在启动 OAP 应用前确认它已监听 `<dataDir>/control.sock`。
3. 启动 OAP 应用：使用目标主机实际 OAP 安装工具启动或打开 `sideview_dual`。确认应用未报告 `turnview_conflict`，再打开设置页检查两块屏开关和状态文本。

启动顺序不得颠倒：receiver systemd 必须最先可用，bridge helper 必须在 OAP 应用开始显示前可用，OAP 应用最后启动并连接 bridge。

## 7. 健康检查

bridge 连接后逐项检查：

- `systemctl is-active sideview-dual-receiver.socket` 返回 `active`。
- `test -S /dev/shm/sideview-dual/ctl.sock` 成功。
- `test -S <dataDir>/control.sock` 成功；如果使用默认数据目录，则为 `$HOME/.sideview-dual/control.sock`。
- `stat -c '%s' /dev/shm/mgu-video-sideview-dual` 返回 `1997632`。
- 向 `<dataDir>/control.sock` 发送 JSON Lines `{"cmd":"status"}`，确认响应包含 `ok:true`，且 receiver、mgu-render、cluster-render 状态正常。
- 检查 Turn View 进程不存在，执行 `ps -ef | grep -i '[t]urn[-_ ]*view'` 输出为空。
- 确认 `mgu-render` 和 `cluster-render` 仍在运行。
- 打开 OAP 应用设置页，确认没有 `turnview_conflict`、`frame_stale` 或 `cluster_no_slot` 错误状态。

可用以下 Node.js 8 兼容命令发送状态查询；先把 `DATA_DIR` 替换为实际 `<dataDir>`：

```sh
DATA_DIR="${SIDEDUAL_DATA_DIR:-$HOME/.sideview-dual}"
node -e 'var net=require("net");var s=net.createConnection(process.argv[1]);s.write("{\"cmd\":\"status\"}\n");s.on("data",function(d){process.stdout.write(d);s.end();});' "$DATA_DIR/control.sock"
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
ls -l /dev/shm/sideview-dual
ls -l /dev/shm/mgu-video-sideview-dual
stat -c '%s %a %U:%G' /dev/shm/mgu-video-sideview-dual
ls -ld "${SIDEDUAL_DATA_DIR:-$HOME/.sideview-dual}"
ps -ef | grep -E 'sideview-dual|bridge/main.js'
```

OAP 应用日志使用目标主机现有 OAP 日志工具读取。OAP 应用还会把启动阶段写入 `<dataDir>/sideview-dual.log`（超过 1 MiB 时轮转为 `sideview-dual.log.1`），内容包括模块加载、`oap-sdk` 是否可用、HMI 是否就绪、入口点映射与打开结果；应用打不开时先看这个文件：

```sh
tail -n 100 "${SIDEDUAL_DATA_DIR:-$HOME/.sideview-dual}/sideview-dual.log"
```

重点搜索以下错误码：

- `turnview_conflict`：Turn View 仍在运行或仍占用摄像头会话。
- `mgu_unavailable`：`mgu-render` socket 不可用。
- `cluster_unavailable`：`cluster-render` socket 不可用。
- `cluster_no_slot`：`cluster-render` 两个 video buffer 已满。
- `frame_stale`：ring 中的 sequence 超过 500 ms 未更新。

## 9. 回滚

回滚必须在停车状态下执行，并确认没有乘客或测试人员依赖当前画面：

1. 使用目标主机实际 OAP 工具停用或卸载 `sideview_dual`，关闭设置页。若曾手动启动 bridge helper，确认 `/var/opt/sideview-dual-tool/current/bridge/main.js` 进程已停止。
2. 停止并禁用 receiver 单元：

```sh
systemctl disable --now sideview-dual-receiver.socket sideview-dual-receiver.service
```

3. 移除已安装的 receiver 单元文件，并重新加载 systemd：

```sh
rm -f /etc/systemd/system/sideview-dual-receiver.socket /etc/systemd/system/sideview-dual-receiver.service
systemctl daemon-reload
```

4. 确认没有 `sideview-dual-receiver` 进程后，再按需清理残留 socket 和 shm：

```sh
rm -f /dev/shm/sideview-dual/ctl.sock /dev/shm/mgu-video-sideview-dual
```

5. 如需恢复上一版本，用目标主机实际 OAP 工具替换或恢复 `app/package/`，并从备份恢复 `<dataDir>` 中需要保留的配置和 camera cookie。删除数据目录前先确认不再需要这些文件。
6. 不得卸载 `mgu-render` 或 `cluster-render`。只有确认 sideview-dual 已完全停止、摄像头会话已释放且 shm 已清理后，才可按原流程恢复 Turn View。

## 10. 实车验收入口

部署完成后，按照 `docs/vehicle-acceptance.md` 执行 13 项实车验收。验收必须在停车或有人协助时进行，不单独驾驶操作。任何一项失败时，保留日志和状态，不继续驾驶测试。

## 11. mgu-store 发布资产

通过 mgu-store 安装时，来源为 `zhangwk/idrive7-mgu-sideview-dual` 的 GitHub **Releases**，不是 Branch/Tags。发布采用“版本 Release + `catalog` 索引”：

- 版本 Release `v0.1.7`：保存完整发布资产和更新记录，包括 `sideview-dual-tool@0.1.7.tgz`（receiver、bridge helper、systemd units 和许可证）、`sideview_dual@0.1.7.tgz`（扁平 OAP 应用包）、`sideview-dual-tool.png`（receiver 工具图标）和 `catalog.json`。每次版本更新新增独立的 `vX.Y.Z` Release，旧版本保留。
- 索引 Release `catalog`：只保存 `sideview-dual-tool.png` 和 `catalog.json`，供 mgu-store 读取组件清单。`catalog.json` 中的 `artifact.url` 指向当前 `v0.1.7` Release。

catalog 中应用 `sideview_dual` 通过 `requires` 依赖工具 `sideview-dual-tool`，因此工具会先安装。公共仓库无需 token；私有仓库只能在 mgu-store 运行环境中配置 token，不得写入仓库或日志。生成与校验步骤见 `docs/PUBLISHING.md`。
