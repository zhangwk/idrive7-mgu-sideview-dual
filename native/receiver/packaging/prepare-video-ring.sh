#!/bin/sh
# 以 root 在私有临时目录创建 ring 文件，再原子链接到 /dev/shm 且不覆盖已有条目。
set -eu
umask 077

root=/dev/shm
name=mgu-video-sideview-dual
stage=$(mktemp -d "$root/.sideview-dual.XXXXXX")
cleanup() {
    rm -f "$stage/$name"
    rmdir "$stage" 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

: > "$stage/$name"
chown root:hmi_5000 "$stage/$name"
chmod 0664 "$stage/$name"
ln "$stage/$name" "$root/"
