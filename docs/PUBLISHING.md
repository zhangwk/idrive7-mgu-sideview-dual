# Side View Dual 发布到 mgu-store

本项目的 mgu-store 来源使用 GitHub Releases，只发布预构建的 catalog 资产，不使用 Branch/Tags 布局。Branch/Tags 来源要求仓库根目录有 `mgu-repo.json`，本项目没有采用这种布局。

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

## 2. 生成发布资产

在仓库根目录执行：

```sh
npm run package:release
```

输出到 `dist/`：

- `sideview-dual-tool@0.1.3.tgz`：工具包，包含 receiver、bridge helper、systemd units 和许可证。
- `sideview_dual@0.1.3.tgz`：扁平 OAP 应用包，`package.json` 位于 tgz 根目录。
- `sideview-dual-tool.png`：receiver 工具图标，最大 128 KiB；打包脚本会校验 PNG 签名并写入 SHA256。
- `catalog.json`：schema 2 目录，声明两个组件、版本、sha256、size、下载 URL，以及工具的 `icon` / `iconSha256`。

打包是确定性的：成员按名称排序、固定 owner 和 mtime、gzip OS 字节为 Unix。重复运行会得到相同字节。

## 3. 创建 GitHub Release

在 `zhangwk/idrive7-mgu-sideview-dual` 创建 Release：

- 标签必须是 `catalog`。
- Release 名称也建议为 `catalog`。
- 上传 `dist/sideview-dual-tool@0.1.3.tgz`。
- 上传 `dist/sideview_dual@0.1.3.tgz`。
- 上传 `dist/sideview-dual-tool.png`。
- 最后上传 `dist/catalog.json`。

也可以在本机生成 `dist/` 后直接替换 Release 资产：

```sh
python3 tools/upload-release.py
```

脚本从 `GITHUB_TOKEN` 或 `GH_TOKEN` 读取 token；未设置时不回显地提示输入。它只会删除 `catalog` Release 中当前目录声明的资产以及旧 `.tgz`、`.png`，然后按工具包、应用包、工具图标、`catalog.json` 的顺序上传，不在终端或文件里保存 token。

不要创建 `v0.1.3` 或 `0.1.3` 之类的版本 Release 来代替 `catalog`。mgu-store 读取的是 `catalog` Release 里的 `catalog.json`；只有 catalog 中没有该文件时才会扫描 Release assets 中的 `<id>@<x.y.z>.tgz`。

`catalog.json` 中的下载地址固定为：

```text
https://github.com/zhangwk/idrive7-mgu-sideview-dual/releases/download/catalog/<asset>
```

## 4. 在 mgu-store 添加来源

在 mgu-store 添加仓库：

```text
zhangwk/idrive7-mgu-sideview-dual
```

来源类型选择 **Releases**，不要选择 Branch/Tags。

- 公共仓库无需 token。
- 私有仓库需要 token；token 只能保存在 mgu-store 的运行环境中，绝不能写入仓库、日志、回答或提交信息。
- 仅添加仓库不会让应用可安装。必须先创建上面的 `catalog` Release 并上传四个资产。

## 5. 安装顺序

catalog 中 `sideview_dual` 应用声明：

```json
{
  "requires": {
    "sideview-dual-tool": "0.1.3"
  }
}
```

因此 mgu-store 会先安装工具 `sideview-dual-tool`，再安装应用 `sideview_dual`。工具包含 receiver 和 bridge helper，应用包含 OAP 程序和 ID7 HMI 资源。两个组件都声明 `mguHmi: ["ID7"]`，不应安装到 ID8。

安装后的启动顺序和验收仍以 `docs/deployment.md`、`docs/vehicle-acceptance.md` 为准；部署前必须停用或卸载 Turn View，并不得卸载 `mgu-render` 或 `cluster-render`。
