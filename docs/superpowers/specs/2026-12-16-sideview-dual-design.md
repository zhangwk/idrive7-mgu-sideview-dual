# iDrive 7 MGU 双屏侧视摄像头应用设计

- 日期：2026-12-16
- 状态：已批准（2026-12-16）
- 目标平台：iDrive 7 MGU，原厂 360° 全景影像
- 工作名称：Side View Dual
- 内部命名空间：`sideview-dual`

## 1. 背景与目标

当前车辆已安装 Turn View，并已验证前置摄像头画面可以显示在仪表屏；车辆同时具备原厂 360° 全景影像。Turn View 与新的自研应用不能同时占用摄像头会话或仪表屏视频层。

本项目的目标是开发一个独立应用，统一管理侧视摄像头会话，并支持：

- 左右视角自动跟随转向灯：
  - 左转向灯 → `perspective=3`
  - 右转向灯 → `perspective=4`
- 同一路侧视画面可显示在仪表屏、车机屏，或同时显示在两块屏上。
- 仪表屏和车机屏可以分别独立开关。
- 车机屏使用悬浮层覆盖任意页面。
- 仪表屏画面不遮挡速度、挡位、告警灯等原厂关键信息。
- 原厂 360°、泊车辅助和倒车画面拥有最高优先级，新应用必须让出摄像头并隐藏画面。
- 替代 Turn View 的摄像头和转向联动功能，但不卸载 `mgu-render`、`cluster-render` 等公共显示服务。

## 2. 范围

### 2.1 本期包含

- 独立 OAP 应用：设置页、状态显示、转向灯监听、摄像头会话控制、原厂功能让权。
- 独立 native AVB 接收器：一次解码，写入独立共享内存 ring。
- 独立显示桥接 helper：同时服务 `cluster-render` 和 `mgu-render`。
- 仪表屏和车机屏的独立开关及持久化。
- 车机屏悬浮层位置、大小、圆角配置。
- 双闪隐藏、转向灯关闭隐藏、原厂功能优先、异常恢复。
- 单元测试、协议模拟测试和实车验收清单。

### 2.2 本期不包含

- 手动强制选择左/右视角。
- 两块屏显示不同方向的画面；两屏同时开启时显示同一路当前侧视画面。
- 行车记录、录像、拍照或云端上传。
- 替换原厂 360° 全景影像或原厂泊车辅助。
- 修改摄像头硬件或原厂摄像头标定。
- 支持 iDrive 8 或其他车型平台。
- 在仪表屏上任意拖动画面；仪表屏使用固定的安全区域。

## 3. 系统架构

### 3.1 组件关系

```text
BMW AVB 摄像头流
        │
        ▼
sideview-dual-receiver
        │  只解码一次，写入独立 3-slot ring
        ▼
/dev/shm/mgu-video-sideview-dual
        ├──► mgu-render：车机屏悬浮层
        └──► sideview-dual-bridge
                    │  I420 → atlas
                    ▼
             cluster-render：仪表屏 map 目标

sideview-dual-bridge ──► mgu-render：VIDEO(id=1, FILE) + layer 控制

OAP 应用（sideview-dual）
  ├─ 设置页与状态显示
  ├─ 监听转向灯状态
  ├─ 调用 ICAM2Proxy 控制摄像头
  ├─ 检测原厂 360/泊车/倒车占用
  └─ 通过本地控制 socket 指挥 bridge 显示或隐藏
```

### 3.2 组件职责

| 组件 | 职责 | 不负责 |
| --- | --- | --- |
| OAP 应用 `sideview-dual` | 设置页、状态提示、转向灯状态机、摄像头会话、原厂功能优先级、配置持久化 | AVB 解码、直接绘制视频帧 |
| `sideview-dual-receiver` | 订阅 BMW AVB 流，解码为 I420，写入独立 shm ring，维护 sequence 和时间戳 | 显示、摄像头会话控制、UI |
| `sideview-dual-bridge` | 读取最新有效帧；向 `mgu-render` 绑定视频并控制悬浮层；向 `cluster-render` 发送 atlas 帧；向应用上报显示端状态 | 转向灯判定、摄像头 attach/detach |
| `mgu-render` | 在车机屏创建悬浮视频层 | 摄像头控制、转向灯逻辑 |
| `cluster-render` | 在仪表屏 `map` 目标上承载视频层 | 摄像头控制、转向灯逻辑 |

### 3.3 隔离原则

- 所有自有组件、服务、shm 文件、video id 和 socket 使用 `sideview-dual` 独立命名空间。
- 不复用 Turn View、TCsF 或其他应用已有的：
  - OAP 包名和 app id
  - 共享内存帧文件路径
  - video id
  - helper/service 名称
  - 控制 socket 路径
- 部署新应用前必须停用或卸载 Turn View 及其后台摄像头/转向联动逻辑。`mgu-render` 和 `cluster-render` 服务本身保持运行。

## 4. 摄像头与视频数据

### 4.1 摄像头控制接口

OAP 应用通过以下接口控制摄像头：

- 接口：`de.bmw.infotainment.video.cameraproxy.ICAM2Proxy`
- 实例：`1`
- 建立客户端会话：`clientAttach(CLIENT_INDIRECT)`，保存返回的 cookie。
- 激活显示：`changeState(cookie, { application: 'DR_ACTIVE', mode: 'MODE_MOSAIK', perspective: 3 | 4 })`。
- 空闲预热：attach 后保持摄像头原有的 `DR_STANDBY`，不主动调用 `changeState`。
- 释放会话：`clientDetach(cookie)`。
- attach 后允许约 10 秒预热；预热完成前不显示视频，设置页显示“摄像头预热中”。
- 任何原厂摄像头占用出现时，优先级高于本应用；如果本应用曾请求 `DR_ACTIVE`，先切回 `DR_STANDBY`，再按原厂占用需要执行 `clientDetach`。

### 4.2 AVB 流与共享帧文件

接收器订阅：

- `media_transport.avb_streaming.1`

写入独立的 3-slot ring：

- 路径：`/dev/shm/mgu-video-sideview-dual`。`mgu-render` 仅接受 `/dev/shm/mgu-video-<name>`，其中 `<name>` 只能包含字母、数字、`-`、`_`、`.`，不以 `.` 开头且不超过 64 个字符。
- 文件头：64 字节
- magic：`0x4656474d`（字节序列 `MGVF`）
- version：`1`
- 宽：`1088`
- 高：`408`
- slot 数：`3`
- offset 16：`sequence`
- offset 20：当前 slot 索引
- offset 24：slot 数量
- offset 28：matrix `1`（BT.709）
- offset 32：range `0`（limited）
- offset 36：format `0`（I420）
- offset 40–63：保留为 0
- slot 内容：planar I420，即 `Y(w×h)`、`U(w/2×h/2)`、`V(w/2×h/2)`

接收器负责：

- 维护单调递增的 `sequence`。
- 只在完整写入一个 slot 后更新当前 slot 索引。
- 写入前校验帧尺寸和格式，拒绝不完整帧。
- 在退出或被停止时清理本应用的 shm 文件，不影响其他应用。

### 4.3 车机屏视频路径

- `sideview-dual-bridge` 通过 `mgu-render` 的 socket 连接：
  - 首选：`/run/mgu-render/render.sock`
  - 兼容：`/run/mgu-renderd/renderd.sock`
- 使用 native `VIDEO` 消息绑定 `/dev/shm/mgu-video-sideview-dual`：载荷为小端 `u32 id`（本应用固定为 `1`）后接 UTF-8 路径原始字节；消息 framing 只做 4 字节对齐零填充，不额外写入 NUL 字节。
- 使用 `videoOp(1, x, y, w, h, radius)` 在 `layer` 中绘制视频；`id` 必须与 `VIDEO` 消息中的数值一致。
- 车机屏分辨率为 1920×720。
- 视频保持 1088:408 的宽高比，默认几何参数为：
  - `w=640`，`h=240`
  - `x=640`，`y=432`
  - `radius=16`
- 默认位置为底部居中，距屏幕底部 48 px。
- 设置页允许调整宽度（320–1920 px，保持宽高比）、x/y 位置和圆角（0–32 px）；位置必须限制在屏幕范围内。
- 悬浮层不得抢占输入焦点，不得拦截触摸事件；该行为必须通过实车验证。

### 4.4 仪表屏视频路径

- `sideview-dual-bridge` 连接 `cluster-render`：
  - socket：`/dev/shm/cluster-render/render.sock`
  - 目标：`map`
- 从 shm ring 读取最新有效 slot 后，将 I420 转换为 `cluster-render` 所需的 atlas 布局：
  - Y 平面保持不变。
  - 色度区按行排列：每个色度行先写 `U` 的 `w/2` 字节，再写 `V` 的 `w/2` 字节，形成宽度为 `w` 的色度行。
- 仪表屏画面只允许位于右侧安全矩形内，具体矩形在实车验证阶段锁定。
- 安全矩形必须避开速度、挡位、告警灯和导航引导等原厂关键信息。
- 仪表屏不提供自由拖动或缩放；视频层尺寸和位置由应用配置固定。

### 4.5 控制通道

OAP 应用与 `sideview-dual-bridge` 使用本地 Unix socket：

- 路径：`<dataDir>/control.sock`
- 协议：UTF-8 JSON Lines，每行一条消息
- 命令：
  - `configure`：更新车机屏几何参数和仪表屏/车机屏显示开关。
  - `show`：在已启用的屏幕上显示指定 `perspective`（3 或 4）。
  - `hide`：隐藏两块屏上的本应用视频层。
  - `status`：查询 receiver、mgu-render、cluster-render 和当前帧状态。
- 响应：
  - `{"ok":true,...}` 表示命令已接受。
  - `{"ok":false,"error":"..."}` 表示命令失败。
- 异步事件：
  - bridge 通过同一连接发送 `event` 行，至少覆盖 `mgu_unavailable`、`cluster_unavailable`、`cluster_no_slot`、`frame_stale` 和 `video_restored`。

## 5. 行为规格

### 5.1 转向灯输入

监听 `de.bmw.body.Light` 的 `StatusFunctionsIndicators` 和 `StatusFunctionsIndicators2`，读取并合并：

- `controlIndicateDirection`
- `activeFunctionIndicateDirection`

转向灯是闪烁信号，不能按瞬时电平直接隐藏画面。控制器采用“方向锁存 + 超时关闭”：

| 输入条件 | 判定 | 行为 |
| --- | --- | --- |
| 仅左侧有效 | 左转 | 显示 `perspective=3` |
| 仅右侧有效 | 右转 | 显示 `perspective=4` |
| 左右同时有效 | 双闪或冲突 | 立即隐藏；若本应用曾进入 `ACTIVE`，则切回 `DR_STANDBY`；不进入 `ACTIVE` |
| 左转切右转或右转切左转 | 方向切换 | 立即切换到新方向 |
| 连续 900 ms 未再检测到当前方向有效脉冲 | 转向结束 | 隐藏画面 |

900 ms 保持窗口用于覆盖转向灯闪烁周期，避免闪烁的熄灭相位导致画面误隐藏。

### 5.2 屏幕开关

- 仪表屏和车机屏分别有独立开关，配置持久化到应用数据目录。
- 两个开关都关闭时，功能视为禁用：隐藏视频、释放摄像头会话、停止 AVB 接收器。
- 只开仪表屏时，不创建 `mgu-render` 视频层。
- 只开车机屏时，不向 `cluster-render` 发送视频。
- 两个都开启时，两块屏显示同一路当前侧视画面；左转显示左视，右转显示右视。
- 设置变化在下一个显示周期生效，不要求重启应用。

### 5.3 摄像头会话与预热

控制器维护以下高层状态：

| 状态 | 条件 | 摄像头 | 接收器 | 显示 |
| --- | --- | --- | --- | --- |
| `DISABLED` | 两块屏都关闭 | 释放 | 停止 | 全部隐藏 |
| `PREWARM` | 功能启用、无原厂占用、无转向灯 | attach，保持原有 `DR_STANDBY`，不调用 `changeState` | 运行 | 全部隐藏 |
| `ACTIVE` | 有有效转向灯、至少一块屏启用、无原厂占用 | `DR_ACTIVE` | 运行 | 在启用屏幕显示 |
| `YIELD` | 原厂 360/泊车/倒车占用 | 若曾进入 `ACTIVE` 先 `DR_STANDBY`，随后始终 detach | 停止 | 全部隐藏 |
| `FAULT` | 接收器、helper 或摄像头会话故障 | 释放 | 停止或退避重启 | 全部隐藏 |

状态说明：

- `ACTIVE` 中的“有效转向灯”指只有单侧有效；双闪或两侧同时有效时隐藏画面，按 `PREWARM` 处理。
- 功能启用且无原厂占用时，转向灯关闭或双闪期间可以保持 `PREWARM`，以缩短下一次显示的首帧延迟。

预热策略：

- 功能启用且没有原厂占用时，允许提前 attach 并保持摄像头原有 `DR_STANDBY`，不主动调用 `changeState`，以缩短转向灯触发后的首帧延迟。
- 从 `ACTIVE` 退回 `PREWARM`（转向灯关闭或双闪）时，发送 `DR_STANDBY`，perspective 使用上次方向；从未激活过时默认使用 `3`。
- 一旦检测到原厂摄像头会话、泊车辅助或倒车状态，立即进入 `YIELD`，优先保证原厂功能。
- 如果实车验证发现预热会话会导致原厂 360° 启动失败或延迟，则必须改为只在 `ACTIVE` 状态 attach；该替代方案以增加首帧延迟换取原厂功能绝对优先，验收以原厂功能不受影响为准。

### 5.4 原厂功能优先级

以下任一条件出现时，本应用必须进入 `YIELD`：

- 原厂 360° 全景影像激活。
- 原厂泊车辅助激活。
- 倒车状态激活。
- 摄像头代理报告其他高优先级客户端占用。

`YIELD` 期间：

- 立即隐藏仪表屏和车机屏上的本应用画面。
- 停止本应用 AVB 接收器，避免与原厂视频流竞争。
- 如果本应用曾请求 `DR_ACTIVE`，先将摄像头会话切到 `DR_STANDBY`；随后无论会话处于 `ACTIVE`、`PREWARM` 还是已经回到 `DR_STANDBY`，都执行 `clientDetach` 释放摄像头会话。
- 不弹出遮挡原厂画面的提示。

检测到 Turn View 冲突时同样立即隐藏两屏并释放摄像头会话，进入 `FAULT` 状态并上报 `turnview_conflict`，不持续占用摄像头。

原厂功能退出后：

- 重新启动接收器并等待有效帧。
- 重新 attach 摄像头并预热。
- 如果此时转向灯仍然有效，预热完成后自动显示当前方向。

### 5.5 帧有效性与过期处理

- 只有通过 magic、version、尺寸、格式和 slot 索引校验的帧才允许显示。
- 显示前检查读取期间 `sequence` 是否变化；若变化则丢弃并重新读取。
- 默认 500 ms 内 `sequence` 没有更新，视为 `frame_stale`：
  - 隐藏两屏画面。
  - 不显示冻结帧或黑帧。
  - 向 OAP 应用上报状态，按 `FAULT` 处理并退避重启接收器。
- 切换方向时，如果新方向的帧尚未到达，保持隐藏，直到收到新方向的有效帧。

## 6. 资源约束与冲突处理

- `cluster-render` 同时最多承载 2 个 video buffer。
- 如果 Waze 仪表显示和 HUD 已占满两个 video buffer，仪表屏侧视不可用：
  - 不抢占、不驱逐其他应用的 video buffer。
  - 车机屏侧视继续工作。
  - 在 OAP 应用设置页显示明确提示，并建议用户调整 Waze 显示位置。
- `mgu-render` 和 `cluster-render` 的故障相互隔离：
  - 车机屏不可用时，仪表屏继续工作。
  - 仪表屏不可用或槽位满时，车机屏继续工作。
- 任何情况下都不得与 Turn View 同时运行摄像头会话或同时占用仪表屏视频层。

## 7. 错误处理与恢复

| 故障 | 行为 | 恢复 |
| --- | --- | --- |
| `mgu-render` socket 不存在或断开 | 隐藏车机屏层，上报 `mgu_unavailable`；仪表屏不受影响 | socket 恢复后重新绑定视频并恢复显示 |
| `cluster-render` socket 不存在或断开 | 隐藏仪表屏层，上报 `cluster_unavailable`；车机屏不受影响 | socket 恢复后重新建立视频层 |
| `cluster-render` 无可用 video slot | 不上仪表屏，上报 `cluster_no_slot`；车机屏继续 | 槽位释放后重试 |
| 摄像头 attach 或 `changeState` 失败 | 保持隐藏，不阻塞原厂摄像头 | 指数退避重试，最大间隔 10 秒 |
| 非 `YIELD` 状态下接收器启动失败或异常退出 | 隐藏两屏，释放摄像头 | 1 秒、2 秒、4 秒、最大 10 秒退避重启 |
| 帧 sequence 停滞或帧损坏 | 隐藏两屏，上报 `frame_stale` | 重启接收器并等待有效帧 |
| bridge 或 OAP 应用异常退出 | 由对端或 watchdog 关闭视频层、清理 shm、释放摄像头 | 下次启动重新建立会话 |
| 原厂功能占用 | 进入 `YIELD`，隐藏并释放资源 | 原厂功能退出后重新预热 |

所有后台进程必须实现退出清理：删除本应用创建的 shm 文件、关闭控制 socket、移除 `mgu-render` 视频层、关闭 `cluster-render` 视频层，并释放 ICAM2Proxy cookie。

## 8. 测试策略

### 8.1 单元测试

- 转向灯状态机：
  - 左转、右转、方向切换
  - 双闪隐藏
  - 900 ms 超时关闭
  - 单次闪烁脉冲不导致画面闪烁
- 原厂优先级：
  - 360/泊车/倒车进入 `YIELD`
  - 退出后重新预热
- 双屏独立开关与配置持久化。
- shm ring 头校验、slot 读取和 sequence 竞争检测。
- I420 → atlas 转换，逐字节验证 Y/U/V 布局。
- 帧过期检测。
- 控制通道 JSON Lines 命令解析和错误响应。

### 8.2 协议模拟测试

- 模拟 `mgu-render` socket：
  - 正常绑定、更新几何参数、隐藏、断开重连
- 模拟 `cluster-render` socket：
  - 正常发送 atlas 帧
  - 无可用 video slot
  - 连接中断和恢复
- 模拟摄像头代理：
  - attach 成功/失败
  - `DR_STANDBY` → `DR_ACTIVE` 切换
  - 原厂占用抢占
- 模拟 AVB 接收器异常退出和帧停滞。

### 8.3 实车验收

实车测试必须在停车或有人协助的情况下进行，不单独驾驶操作。验收项目：

1. 两块屏都关闭：无视频、无摄像头会话、无接收器进程。
2. 只开仪表屏：左转显示左视，右转显示右视，车机屏无覆盖层。
3. 只开车机屏：任意页面出现悬浮层，位置/大小/圆角配置生效，仪表屏无画面。
4. 两块屏都开：同一方向同时显示在两块屏。
5. 双闪：两屏立即隐藏。
6. 关闭转向灯：约 900 ms 后隐藏。
7. 原厂 360°、泊车辅助、倒车：本应用隐藏并释放资源，原厂功能正常。
8. Waze 仪表显示 + HUD 占满 video buffer：仪表屏侧视不显示且不抢占，车机屏正常。
9. 杀死接收器、bridge 或断开显示 socket：无冻结帧、无黑屏，恢复后自动重新显示。
10. 休眠唤醒：应用重新建立会话，配置保持。
11. 停用 Turn View 后：无摄像头和仪表屏视频层冲突。
12. 车机屏悬浮层不拦截触摸、不抢焦点。
13. 仪表屏画面不遮挡速度、挡位、告警灯和导航引导。

## 9. 验收标准

满足以下条件视为设计实现完成：

- 左右转向灯自动切换到正确视角，关闭转向灯后隐藏，双闪不显示。
- 仪表屏和车机屏可独立开关，也可同时显示同一路侧视画面。
- 车机屏悬浮层可配置且不拦截触摸、不抢焦点。
- 仪表屏画面位于安全区，不遮挡原厂关键信息。
- 原厂 360°、泊车和倒车始终优先，本应用在占用时立即让出摄像头和 AVB 流。
- `mgu-render` 或 `cluster-render` 单端故障不会导致另一端崩溃或显示冻结帧。
- 视频 buffer 不足时不抢占其他应用，并给出明确状态提示。
- 退出、崩溃或休眠唤醒后无残留 shm、视频层和摄像头会话。
- Turn View 已停用或卸载；如果检测到 Turn View 仍在运行，本应用拒绝启动摄像头会话并提示冲突，不同时占用。

## 10. 后续流程

本设计文档评审通过后，下一步使用 `superpowers:writing-plans` 编写实施计划，明确：

- 项目目录和构建方式
- OAP 应用、native 接收器和 bridge 的具体实现文件
- 协议与配置格式
- 分阶段实现顺序和每阶段验证方式
- 实车部署和回滚步骤

在实施计划确认前，不创建项目代码。
