#!/bin/sh
# 以 root 在私有临时目录创建 ring 文件，再原子链接到 /dev/shm 且不覆盖已有条目。
set -eu
umask 077

root=/dev/shm
name=mgu-video-sideview-dual
target="$root/$name"

reuse_existing() {
    [ -e "$target" ] || [ -L "$target" ] || return 1
    [ -L "$target" ] && return 1
    [ -f "$target" ] || return 1
    meta=$(stat -c '%u:%h' "$target" 2>/dev/null || true)
    [ "$meta" = "0:1" ] || return 1
    [ -L "$target" ] && return 1
    chown -h root:hmi_5000 "$target"
    [ -L "$target" ] && return 1
    chmod 0664 "$target"
    return 0
}

if [ -e "$target" ] || [ -L "$target" ]; then
    if reuse_existing; then
        exit 0
    fi
    echo "refusing to reuse unsafe video ring: $target" >&2
    exit 1
fi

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

if ln "$stage/$name" "$target" 2>/dev/null; then
    exit 0
fi

if reuse_existing; then
    exit 0
fi

echo "failed to create safe video ring: $target" >&2
exit 1
