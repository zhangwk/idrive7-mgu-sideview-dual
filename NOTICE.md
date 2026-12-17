# NOTICE

- 本项目自有代码：MIT License，见 `LICENSE`。
- `native/receiver/` 自有集成代码：GPL-3.0-or-later。
- `native/receiver/vendor/woc`：GPL-3.0-or-later。
- `native/receiver/vendor/cr-kit/kit/yuv_atlas.h`、`native/receiver/vendor/cr-kit/kit/yuv_atlas.cpp` 和 `native/receiver/vendor/cr-kit/kit/frame_clock.h`：MPL-2.0。
- `native/receiver/vendor/cr-kit/src/log.h`、`native/receiver/vendor/cr-kit/src/log.cpp`：GPL-3.0-or-later。
- `native/receiver/tools/ramses_abi.py`、`native/receiver/tools/woc_abi.py`：GPL-3.0-or-later。
- `native/receiver/vendor/woc/abi/include/mfx/`：Intel Media SDK headers，MIT License。ABI 头、符号表和生成工具仅用于构建目标平台 link-only stub，不作为运行库打包。
- 上游来源为 bimmerhub-cam34 0.2.1，commit `b4bc5ec3a774ca8c696b4dd06feb6cf24d502859`；仓库内保留上游 `COPYING`、`vendor/UPSTREAM`、`native/receiver/vendor/woc/LICENSE`、`native/receiver/vendor/cr-kit/LICENSE` 和 `native/receiver/vendor/cr-kit/LICENSES/MPL-2.0.txt`。上游归档未包含 `NOTICE`，不创建上游 `NOTICE`；项目根目录 `NOTICE.md` 仅声明本项目及第三方来源。
- `native/receiver/vendor/cr-kit` 是上游 `vendor/cr` 的精选依赖子集，不是完整上游目录；文件映射见 `THIRD-PARTY-NOTICES.md`。
- 参考 M850i-amn/idrive7-apps 的 Side View 思路，commit `0dfa583151e0c59ba8d2a8d9272a1d8685b66d2a`；未复制 TCsF 的 `UNLICENSED` 代码。
- `mgu-render` 和 `cluster-render` 是运行环境中的公共服务，本仓库不包含其服务端二进制。
