// SPDX-License-Identifier: GPL-3.0-or-later
#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif
#include "session.h"
#include "sideview/ring.h"
#include "video_producer.h"
#include <csignal>
#include <cstdlib>
#include <cstring>
#include <poll.h>
#include <string>
#include <sys/socket.h>
#include <unistd.h>
#include <vector>

namespace {

volatile sig_atomic_t g_running = 1;
volatile sig_atomic_t g_client_fd = -1;

void on_stop(int) {
    g_running = 0;
    const int fd = g_client_fd;
    if (fd >= 0) shutdown(fd, SHUT_RDWR);
}

class ProducerSource : public sideview::receiver::FrameSource {
public:
    explicit ProducerSource(woc::VideoProducer* video) : video_(video) {}
    bool capture_ready() const override { return video_->capture_ready(); }
    int ready_fd() const override { return video_->ready_fd(); }
    bool take(std::vector<uint8_t>* frame, uint64_t* id, bool* same) override {
        return video_->take(frame, id, same);
    }
    void retry_sources(int64_t now_ms) override { video_->retry_sources(now_ms); }
private:
    woc::VideoProducer* video_;
};

}  // namespace

int main() {
    const char* listen_fds = std::getenv("LISTEN_FDS");
    if (!listen_fds || std::strcmp(listen_fds, "1") != 0) return 2;
    std::signal(SIGTERM, on_stop);
    std::signal(SIGINT, on_stop);
    const char* ring_path = "/dev/shm/mgu-video-sideview-dual";
    uint8_t* ring = nullptr;
    std::string error;
    if (!sideview::receiver::open_shm(ring_path, sideview::ring::TOTAL_BYTES, &ring, &error)) {
        return 3;
    }
    sideview::ring::reset(ring);
    woc::VideoConfig cfg;
    cfg.avb_stream = "media_transport.avb_streaming.1";
    cfg.drm_device = "/dev/dri/renderD128";
    cfg.tex_width = sideview::ring::WIDTH;
    cfg.tex_height = sideview::ring::HEIGHT;
    cfg.tex_level_bits = 0;
    cfg.picture_fps = 15;
    woc::VideoProducer producer(cfg);
    producer.set_pictures(true);
    int exit_code = 0;
    if (producer.ready_fd() < 0) {
        exit_code = 4;
    } else {
        ProducerSource source(&producer);
        sideview::receiver::SessionConfig config;
        config.heartbeat_timeout_ms = 1800;
        config.poll_ms = 60;
        config.max_iterations = 0;
        sideview::receiver::SessionHooks hooks;
        hooks.now_ms = nullptr;
        while (g_running) {
            struct pollfd p;
            p.fd = 3;
            p.events = POLLIN;
            p.revents = 0;
            const int ready = poll(&p, 1, 150);
            if (ready <= 0) continue;
            if (!(p.revents & POLLIN)) continue;
            const int client = accept4(3, nullptr, nullptr, SOCK_CLOEXEC | SOCK_NONBLOCK);
            if (client < 0) continue;
            g_client_fd = client;
            if (!g_running) {
                g_client_fd = -1;
                close(client);
                break;
            }
            std::string session_error;
            const sideview::receiver::SessionResult result = sideview::receiver::run_session(
                client, ring, source, config, hooks, &session_error);
            g_client_fd = -1;
            close(client);
            if (result == sideview::receiver::kSessionError) {
                exit_code = 5;
                break;
            }
        }
    }
    unlink(ring_path);
    sideview::receiver::close_shm(ring, sideview::ring::TOTAL_BYTES);
    return exit_code;
}
