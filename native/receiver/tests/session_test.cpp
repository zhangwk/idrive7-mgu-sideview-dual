// SPDX-License-Identifier: GPL-3.0-or-later
#include "sideview/ring.h"
#include "session.h"
#include <cassert>
#include <cstdlib>
#include <cstring>
#include <fcntl.h>
#include <iostream>
#include <string>
#include <sys/socket.h>
#include <sys/stat.h>
#include <thread>
#include <unistd.h>
#include <vector>

namespace {

int64_t g_fake_now = 0;
int64_t g_fake_step = 0;

int64_t fake_now() {
    g_fake_now += g_fake_step;
    return g_fake_now;
}

uint32_t load_u32(const uint8_t* p) {
    return __atomic_load_n(reinterpret_cast<const uint32_t*>(p), __ATOMIC_ACQUIRE);
}

std::string drain(int fd) {
    std::string out;
    char buf[64];
    for (;;) {
        const ssize_t n = recv(fd, buf, sizeof(buf), MSG_DONTWAIT);
        if (n <= 0) break;
        out.append(buf, static_cast<size_t>(n));
    }
    return out;
}

class FakeSource : public sideview::receiver::FrameSource {
public:
    FakeSource(bool ready_now, bool fresh_first, bool never_fresh, bool bad_size = false)
        : capture_after_(ready_now ? 0 : 2),
          fresh_first_(fresh_first),
          never_fresh_(never_fresh),
          bad_size_(bad_size),
          capture_calls_(0),
          take_calls_(0),
          retry_calls_(0) {
        if (pipe(pipe_) != 0) {
            pipe_[0] = -1;
            pipe_[1] = -1;
        } else {
            write_ready();
        }
    }
    ~FakeSource() override {
        if (pipe_[0] >= 0) close(pipe_[0]);
        if (pipe_[1] >= 0) close(pipe_[1]);
    }
    bool capture_ready() const override {
        ++capture_calls_;
        return capture_calls_ > capture_after_;
    }
    int ready_fd() const override { return pipe_[0]; }
    bool take(std::vector<uint8_t>* frame, uint64_t* id, bool* same) override {
        ++take_calls_;
        if (!never_fresh_ && fresh_first_ && take_calls_ == 1) {
            frame->assign(bad_size_ ? 1u : sideview::ring::FRAME_BYTES, 0x33);
            *same = false;
        } else {
            *same = true;
        }
        *id = static_cast<uint64_t>(take_calls_);
        write_ready();
        return true;
    }
    void retry_sources(int64_t) override { ++retry_calls_; }
private:
    void write_ready() {
        if (pipe_[1] >= 0) {
            const char b = 1;
            const ssize_t n = write(pipe_[1], &b, 1);
            (void)n;
        }
    }
    int capture_after_;
    bool fresh_first_;
    bool never_fresh_;
    bool bad_size_;
    mutable int capture_calls_;
    int take_calls_;
    int retry_calls_;
    int pipe_[2];
};

sideview::receiver::SessionConfig test_config(int64_t timeout_ms, int max_iterations) {
    sideview::receiver::SessionConfig cfg;
    cfg.heartbeat_timeout_ms = timeout_ms;
    cfg.poll_ms = 0;
    cfg.max_iterations = max_iterations;
    return cfg;
}

void test_ready_once() {
    int sv[2];
    assert(socketpair(AF_UNIX, SOCK_STREAM, 0, sv) == 0);
    std::vector<uint8_t> ring(sideview::ring::TOTAL_BYTES, 0);
    sideview::ring::reset(ring.data());
    FakeSource source(true, true, false);
    g_fake_now = 0;
    g_fake_step = 1;
    std::string err;
    sideview::receiver::SessionHooks hooks;
    hooks.now_ms = fake_now;
    const sideview::receiver::SessionResult result = sideview::receiver::run_session(
        sv[1], ring.data(), source, test_config(100000, 6), hooks, &err);
    assert(result == sideview::receiver::kSessionEnded);
    assert(drain(sv[0]) == "R");
    close(sv[0]);
    close(sv[1]);
}

void test_ready_waits_for_capture() {
    int sv[2];
    assert(socketpair(AF_UNIX, SOCK_STREAM, 0, sv) == 0);
    std::vector<uint8_t> ring(sideview::ring::TOTAL_BYTES, 0);
    sideview::ring::reset(ring.data());
    FakeSource source(false, false, true);
    g_fake_now = 0;
    g_fake_step = 1;
    std::string err;
    sideview::receiver::SessionHooks hooks;
    hooks.now_ms = fake_now;
    const sideview::receiver::SessionResult result = sideview::receiver::run_session(
        sv[1], ring.data(), source, test_config(100000, 8), hooks, &err);
    assert(result == sideview::receiver::kSessionEnded);
    assert(drain(sv[0]) == "R");
    close(sv[0]);
    close(sv[1]);
}

void test_stop_command() {
    int sv[2];
    assert(socketpair(AF_UNIX, SOCK_STREAM, 0, sv) == 0);
    std::vector<uint8_t> ring(sideview::ring::TOTAL_BYTES, 0);
    sideview::ring::reset(ring.data());
    FakeSource source(false, false, false);
    const char s = 'S';
    assert(send(sv[0], &s, 1, 0) == 1);
    g_fake_now = 0;
    g_fake_step = 1;
    std::string err;
    sideview::receiver::SessionHooks hooks;
    hooks.now_ms = fake_now;
    const sideview::receiver::SessionResult result = sideview::receiver::run_session(
        sv[1], ring.data(), source, test_config(100000, 100), hooks, &err);
    assert(result == sideview::receiver::kSessionEnded);
    close(sv[0]);
    close(sv[1]);
}

void test_unknown_bytes_are_ignored() {
    int sv[2];
    assert(socketpair(AF_UNIX, SOCK_STREAM, 0, sv) == 0);
    std::vector<uint8_t> ring(sideview::ring::TOTAL_BYTES, 0);
    sideview::ring::reset(ring.data());
    FakeSource source(false, false, false);
    const char commands[] = {'?', 'P', 'S'};
    assert(send(sv[0], commands, sizeof(commands), 0) == static_cast<ssize_t>(sizeof(commands)));
    g_fake_now = 0;
    g_fake_step = 1;
    std::string err;
    sideview::receiver::SessionHooks hooks;
    hooks.now_ms = fake_now;
    const sideview::receiver::SessionResult result = sideview::receiver::run_session(
        sv[1], ring.data(), source, test_config(100000, 100), hooks, &err);
    assert(result == sideview::receiver::kSessionEnded);
    close(sv[0]);
    close(sv[1]);
}

void test_disconnected_peer() {
    int sv[2];
    assert(socketpair(AF_UNIX, SOCK_STREAM, 0, sv) == 0);
    std::vector<uint8_t> ring(sideview::ring::TOTAL_BYTES, 0);
    sideview::ring::reset(ring.data());
    FakeSource source(false, false, false);
    close(sv[0]);
    g_fake_now = 0;
    g_fake_step = 1;
    std::string err;
    sideview::receiver::SessionHooks hooks;
    hooks.now_ms = fake_now;
    const sideview::receiver::SessionResult result = sideview::receiver::run_session(
        sv[1], ring.data(), source, test_config(100000, 100), hooks, &err);
    assert(result == sideview::receiver::kSessionDisconnected);
    close(sv[1]);
}

void test_heartbeat_timeout() {
    int sv[2];
    assert(socketpair(AF_UNIX, SOCK_STREAM, 0, sv) == 0);
    std::vector<uint8_t> ring(sideview::ring::TOTAL_BYTES, 0);
    sideview::ring::reset(ring.data());
    FakeSource source(true, true, false);
    g_fake_now = 0;
    g_fake_step = 500;
    std::string err;
    sideview::receiver::SessionHooks hooks;
    hooks.now_ms = fake_now;
    const sideview::receiver::SessionResult result = sideview::receiver::run_session(
        sv[1], ring.data(), source, test_config(1800, 0), hooks, &err);
    assert(result == sideview::receiver::kSessionHeartbeatTimeout);
    assert(err == "heartbeat_timeout");
    close(sv[0]);
    close(sv[1]);
}

void test_same_frame_rewrites_sequence() {
    int sv[2];
    assert(socketpair(AF_UNIX, SOCK_STREAM, 0, sv) == 0);
    std::vector<uint8_t> ring(sideview::ring::TOTAL_BYTES, 0);
    sideview::ring::reset(ring.data());
    FakeSource source(true, true, false);
    g_fake_now = 0;
    g_fake_step = 1;
    std::string err;
    sideview::receiver::SessionHooks hooks;
    hooks.now_ms = fake_now;
    const sideview::receiver::SessionResult result = sideview::receiver::run_session(
        sv[1], ring.data(), source, test_config(100000, 5), hooks, &err);
    assert(result == sideview::receiver::kSessionEnded);
    assert(load_u32(ring.data() + 16) == 5u);
    close(sv[0]);
    close(sv[1]);
}

void test_same_without_previous_frame_does_not_write() {
    int sv[2];
    assert(socketpair(AF_UNIX, SOCK_STREAM, 0, sv) == 0);
    std::vector<uint8_t> ring(sideview::ring::TOTAL_BYTES, 0);
    sideview::ring::reset(ring.data());
    FakeSource source(true, false, true);
    g_fake_now = 0;
    g_fake_step = 1;
    std::string err;
    sideview::receiver::SessionHooks hooks;
    hooks.now_ms = fake_now;
    const sideview::receiver::SessionResult result = sideview::receiver::run_session(
        sv[1], ring.data(), source, test_config(100000, 4), hooks, &err);
    assert(result == sideview::receiver::kSessionEnded);
    assert(load_u32(ring.data() + 16) == 0u);
    close(sv[0]);
    close(sv[1]);
}

void test_bad_frame_size_is_error() {
    int sv[2];
    assert(socketpair(AF_UNIX, SOCK_STREAM, 0, sv) == 0);
    std::vector<uint8_t> ring(sideview::ring::TOTAL_BYTES, 0);
    sideview::ring::reset(ring.data());
    FakeSource source(true, true, false, true);
    g_fake_now = 0;
    g_fake_step = 1;
    std::string err;
    sideview::receiver::SessionHooks hooks;
    hooks.now_ms = fake_now;
    const sideview::receiver::SessionResult result = sideview::receiver::run_session(
        sv[1], ring.data(), source, test_config(100000, 4), hooks, &err);
    assert(result == sideview::receiver::kSessionError);
    assert(err == "bad_frame_size");
    close(sv[0]);
    close(sv[1]);
}

void test_p_does_not_pause_publishing() {
    int sv[2];
    assert(socketpair(AF_UNIX, SOCK_STREAM, 0, sv) == 0);
    std::vector<uint8_t> ring(sideview::ring::TOTAL_BYTES, 0);
    sideview::ring::reset(ring.data());
    FakeSource source(true, true, false);
    sideview::receiver::SessionConfig cfg;
    cfg.heartbeat_timeout_ms = 3000;
    cfg.poll_ms = 1;
    cfg.max_iterations = 0;
    sideview::receiver::SessionHooks hooks;
    hooks.now_ms = nullptr;
    sideview::receiver::SessionResult result = sideview::receiver::kSessionError;
    std::string err;
    std::thread worker([&]() {
        result = sideview::receiver::run_session(sv[1], ring.data(), source, cfg, hooks, &err);
    });
    const char h = 'H';
    assert(send(sv[0], &h, 1, 0) == 1);
    char r = 0;
    assert(recv(sv[0], &r, 1, MSG_WAITALL) == 1);
    assert(r == 'R');
    for (int i = 0; i < 200 && load_u32(ring.data() + 16) == 0u; ++i) usleep(1000);
    assert(load_u32(ring.data() + 16) > 0u);
    const char p = 'P';
    assert(send(sv[0], &p, 1, 0) == 1);
    const uint32_t before = load_u32(ring.data() + 16);
    usleep(20000);
    const uint32_t after = load_u32(ring.data() + 16);
    assert(after > before);
    const char s = 'S';
    assert(send(sv[0], &s, 1, 0) == 1);
    worker.join();
    assert(result == sideview::receiver::kSessionEnded);
    close(sv[0]);
    close(sv[1]);
}

void test_open_shm_rejects_missing_and_symlink() {
    uint8_t* base = nullptr;
    std::string err;
    assert(!sideview::receiver::open_shm("/tmp/sideview-dual-missing-ring",
                                         sideview::ring::TOTAL_BYTES, &base, &err));
    assert(err == "shm_open_failed");
    char dir[] = "/tmp/sideview-dual-shm-XXXXXX";
    assert(mkdtemp(dir) != nullptr);
    const std::string real = std::string(dir) + "/real";
    const std::string link = std::string(dir) + "/link";
    const int fd = open(real.c_str(), O_CREAT | O_RDWR, 0600);
    assert(fd >= 0);
    close(fd);
    assert(symlink(real.c_str(), link.c_str()) == 0);
    err.clear();
    assert(!sideview::receiver::open_shm(link.c_str(), sideview::ring::TOTAL_BYTES, &base, &err));
    assert(err == "shm_open_failed");
    unlink(link.c_str());
    unlink(real.c_str());
    rmdir(dir);
}

void test_open_shm_rejects_non_regular() {
    uint8_t* base = nullptr;
    std::string err;
    assert(!sideview::receiver::open_shm("/dev/null", sideview::ring::TOTAL_BYTES, &base, &err));
    assert(err == "shm_not_regular");
}

}  // namespace

int main() {
    test_ready_once();
    test_ready_waits_for_capture();
    test_stop_command();
    test_unknown_bytes_are_ignored();
    test_disconnected_peer();
    test_heartbeat_timeout();
    test_same_frame_rewrites_sequence();
    test_same_without_previous_frame_does_not_write();
    test_bad_frame_size_is_error();
    test_p_does_not_pause_publishing();
    test_open_shm_rejects_missing_and_symlink();
    test_open_shm_rejects_non_regular();
    std::cout << "PASS session\n";
    return 0;
}
