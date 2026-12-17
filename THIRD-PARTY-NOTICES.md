# Third-Party Notices

## GPL-3.0-or-later

- `native/receiver/` 自有集成代码：GPL-3.0-or-later；修改文件保留 SPDX 头并注明修改说明。
- `native/receiver/vendor/woc`：AVB 解码与帧生产实现，来源为 bimmerhub-cam34 0.2.1，commit `b4bc5ec3a774ca8c696b4dd06feb6cf24d502859`；保留上游 `COPYING`、`vendor/UPSTREAM` 和 `native/receiver/vendor/woc/LICENSE`。上游归档未包含 `NOTICE`，不创建上游 `NOTICE`。
- `native/receiver/vendor/cr-kit/src/log.h`、`native/receiver/vendor/cr-kit/src/log.cpp`：GPL-3.0-or-later，来源映射为上游 `vendor/cr/src/log.h` 与 `vendor/cr/src/log.cpp`。
- `native/receiver/tools/ramses_abi.py`、`native/receiver/tools/woc_abi.py`：GPL-3.0-or-later，来源为 bimmerhub-cam34 0.2.1 的 `vendor/cr/tools/ramses_abi.py` 和 `vendor/woc/tools/woc_abi.py`；用于生成 link-only ABI stub 和校验动态库导入。

## MIT

- `native/receiver/vendor/woc/abi/include/mfx/`：Intel Media SDK headers，Copyright (c) 2007-2019 Intel Corporation，MIT License；仓库内保留 `native/receiver/vendor/woc/abi/include/mfx/LICENSE`。这些头文件仅用于编译 target receiver，不会进入发布包。

## MPL-2.0

- `native/receiver/vendor/cr-kit/kit/yuv_atlas.h`、`native/receiver/vendor/cr-kit/kit/yuv_atlas.cpp` 与 `native/receiver/vendor/cr-kit/kit/frame_clock.h`：MPL-2.0，来源映射为上游 `vendor/cr/kit/` 下同名文件；仓库内保留 `native/receiver/vendor/cr-kit/LICENSE` 和 `native/receiver/vendor/cr-kit/LICENSES/MPL-2.0.txt`。
- `cluster-render` 客户端协议参考文件为 MPL-2.0；本项目自行实现最小 Node 8 客户端，不复制该参考文件代码。

## 上游来源映射

- 上游根目录：`/tmp/tcsf_turnview/src/bimmerhub-cam34-0.2.1-source/`（仅作为导入时核对来源，不写入仓库）。
- 上游 commit：`b4bc5ec3a774ca8c696b4dd06feb6cf24d502859`。
- `native/receiver/vendor/cr-kit` 是上游 `vendor/cr` 的精选依赖子集，仅包含 `kit/yuv_atlas.h`、`kit/yuv_atlas.cpp`、`kit/frame_clock.h`、`src/log.h`、`src/log.cpp`、`LICENSE` 和 `LICENSES/MPL-2.0.txt`；来源 commit 记录在 `vendor/UPSTREAM`，许可证文件分别来自上游 `vendor/cr/LICENSE` 与 `vendor/cr/LICENSES/MPL-2.0.txt`。

## 禁止复制

- TCsF 的 `indicators.js`、`sideview-camera.js`、`icam-warm.js`、`parking.js`、`mgu_render_client.js` 等文件为 UNLICENSED，仅用于核对协议事实，不复制其代码。
