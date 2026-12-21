# Side View Dual 发布到 mgu-store

本项目的 mgu-store 来源使用 GitHub **Releases**，不使用 Branch/Tags 布局。Branch/Tags 来源要求仓库根目录有 `mgu-repo.json`，本项目没有采用这种布局。

发布采用“版本 Release + `catalog` 索引”：

- 每次版本更新新增独立的 `vX.Y.Z` Release，保存完整安装资产和来自 `CHANGELOG.md` 的更新记录；旧版本 Release 保留，不覆盖。
- 固定的 `catalog` Release 只作为 mgu-store 索引，保存 `catalog.json` 和工具图标，每次发布刷新。
- `catalog.json` 中的 `artifact.url` 指向对应的 `vX.Y.Z` Release；安装包不再从 `catalog` Release 下载。

## 1. 先构建 receiver

发布包必须包含真实的 Ubuntu 18.04 amd64 x86-64 receiver 二进制。不要在仓库里提交占位文件或假 ELF。先在 Ubuntu 18.04 amd64 环境构建。仓库内已包含上游 ABI 头和 symbol lists，Makefile 会生成 link-only stubs 并把真实 SONAME 写入 `DT_NEEDED`；这些 stubs 只是构建产物，不进入发布包。

```sh
docker run --rm -v "$PWD:/work" -w /work ubuntu:18.04 bash -lc \
  'apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends build-essential python3 python3-pyelftools && make -C native/receiver receiver'
```

如果已经在 Ubuntu 18.04 amd64 环境中，也可以直接执行：

```sh
make -C native/receiver receiver
```

构建后确认它是 little-endian x86-64 ELF，并具备可执行权限：

```sh
file native/receiver/build/sideview-dual-receiver
ldd native/receiver/build/sideview-dual-receiver
```

`npm run package:release` 会检查 magic、ELF class、字节序、`e_machine` 和可执行位。检查失败时不会生成发布资产。

## 2. 更新版本号和 CHANGELOG

每次发布前，将以下文件同步提升到同一个 `x.y.z` 版本：

- `package.json`
- `app/package/package.json`
- `app/package/rhmiData/application.json`
- `component.json`

在 `CHANGELOG.md` 顶部增加当前版本小节，例如：

```markdown
## [0.1.7] - 2026-12-18

### Added

- 本次新增功能。
```

`tools/upload-release.py` 会把当前版本小节作为 `vX.Y.Z` Release 的更新说明；缺少版本小节或内容为空时，脚本会拒绝上传。不要把多个版本混在同一个 Release 中，也不要覆盖旧版本 Release。

## 3. 生成并校验发布资产

在仓库根目录执行：

```sh
npm run package:release
python3 tools/upload-release.py --check
```

输出到 `dist/`：

- `sideview-dual-tool@0.1.7.tgz`：工具包，包含 receiver、bridge helper、systemd units 和许可证。
- `sideview_dual@0.1.7.tgz`：扁平 OAP 应用包，`package.json` 和 `npm-shrinkwrap.json` 位于 tgz 根目录，不包含 `node_modules/oap-sdk`。
- `sideview-dual-tool.png`：receiver 工具图标，最大 128 KiB；打包脚本会校验 PNG 签名并写入 SHA256。
- `catalog.json`：schema 2 目录，声明两个组件、版本、sha256、size、下载 URL，以及工具的 `icon` / `iconSha256`。

打包是确定性的：成员按名称排序、固定 owner 和 mtime、gzip OS 字节为 Unix。重复运行会得到相同字节。

`--check` 会在不联网的情况下检查 `catalog.json`、版本一致性、资产大小、SHA-256、`CHANGELOG.md` 当前版本更新记录和下载 URL。`catalog.json` 中的下载地址必须指向版本 Release：

```text
https://github.com/zhangwk/idrive7-mgu-sideview-dual/releases/download/v0.1.7/<asset>
```

## 4. 发布版本 Release 和 catalog 索引

设置 GitHub token 后执行上传脚本：

```sh
export GITHUB_TOKEN='<你的 GitHub token>'
python3 tools/upload-release.py
unset GITHUB_TOKEN
```

脚本也读取 `GH_TOKEN`；两个环境变量都未设置时会不回显地提示输入。token 不得写入仓库、脚本、日志、回答或提交信息。

上传脚本按以下顺序执行并回读校验：

1. 创建或更新独立版本 Release：tag 和名称均为 `v0.1.7`，更新说明来自 `CHANGELOG.md`，上传 `sideview-dual-tool@0.1.7.tgz`、`sideview_dual@0.1.7.tgz`、`sideview-dual-tool.png` 和 `catalog.json`。版本 Release 会设置为 latest。
2. 创建或更新 `catalog` Release：tag 和名称均为 `catalog`，只保留 `sideview-dual-tool.png` 和 `catalog.json`，并删除旧布局遗留的 tgz 资产。`catalog` Release 不设置为 latest。
3. 回读两个 Release，校验 tag、名称、draft/prerelease 状态、资产列表、大小、SHA-256 和更新说明。

以后每次版本更新只需提升版本号、补充 `CHANGELOG.md`、重新打包并运行上传脚本，就会新增下一个 `vX.Y.Z` Release；不要删除旧版本 Release。

手工操作时必须保持相同布局：

- `v0.1.7` Release：上传两个 tgz、工具图标和 `catalog.json`，填写更新记录。
- `catalog` Release：只上传工具图标和 `catalog.json`，不要保留 tgz 资产。

## 5. 在 mgu-store 添加来源

在 mgu-store 添加仓库：

```text
zhangwk/idrive7-mgu-sideview-dual
```

来源类型选择 **Releases**，不要选择 Branch/Tags。

- 公共仓库无需 token。
- 私有仓库需要 token；token 只能保存在 mgu-store 的运行环境中，绝不能写入仓库、日志、回答或提交信息。
- 仅添加仓库不会让应用可安装。必须先发布上面的 `catalog` Release（含 `catalog.json` 和图标）以及当前 `vX.Y.Z` Release（含两个 tgz）。

## 6. 安装顺序

catalog 中 `sideview_dual` 应用声明：

```json
{
  "requires": {
    "sideview-dual-tool": "0.1.7"
  }
}
```

因此 mgu-store 会先安装工具 `sideview-dual-tool`，再安装应用 `sideview_dual`。工具包含 receiver 和 bridge helper，应用包含 OAP 程序和 ID7 HMI 资源。两个组件都声明 `mguHmi: ["ID7"]`，不应安装到 ID8。

安装后的启动顺序和验收仍以 `docs/deployment.md`、`docs/vehicle-acceptance.md` 为准；部署前必须停用或卸载 Turn View，并不得卸载 `mgu-render` 或 `cluster-render`。
