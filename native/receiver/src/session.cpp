// SPDX-License-Identifier: GPL-3.0-or-later
#include "session.h"
#include "sideview/ring.h"
#include <cerrno>
#include <cstring>
#include <fcntl.h>
#include <poll.h>
#include <sys/mman.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <time.h>
#include <unistd.h>

namespace sideview {
namespace receiver {
namespace {

void fail(std::string* error, const char* text) {
    if (error) *error = text;
}

int64_t default_now_ms() {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return static_cast<int64_t>(ts.tv_sec) * 1000 + ts.tv_nsec / 1000000;
}

int64_t current_ms(const SessionHooks& hooks) {
    return hooks.now_ms ? hooks.now_ms() : default_now_ms();
}

bool send_ready(int client_fd) {
    const char r = 'R';
    for (;;) {
        const ssize_t n = send(client_fd, &r, 1, MSG_NOSIGNAL);
        if (n == 1) return true;
        if (n < 0 && errno == EINTR) continue;
        return false;
    }
}

}  // namespace

bool open_shm(const char* path, size_t total_bytes, uint8_t** base_out, std::string* error) {
    if (!path || !base_out) {
        fail(error, "shm_open_failed");
        return false;
    }
    int fd = open(path, O_RDWR | O_NOFOLLOW | O_CLOEXEC);
    if (fd < 0) {
        fail(error, "shm_open_failed");
        return false;
    }
    struct stat st;
    if (fstat(fd, &st) < 0 || !S_ISREG(st.st_mode)) {
        close(fd);
        fail(error, "shm_not_regular");
        return false;
    }
    if (st.st_uid != 0) {
        close(fd);
        fail(error, "shm_owner");
        return false;
    }
    if (st.st_nlink != 1) {
        close(fd);
        fail(error, "shm_links");
        return false;
    }
    if (ftruncate(fd, static_cast<off_t>(total_bytes)) < 0) {
        close(fd);
        fail(error, "shm_truncate");
        return false;
    }
    void* map = mmap(nullptr, total_bytes, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    close(fd);
    if (map == MAP_FAILED) {
        fail(error, "shm_mmap");
        return false;
    }
    *base_out = static_cast<uint8_t*>(map);
    return true;
}

void close_shm(uint8_t* base, size_t total_bytes) {
    if (base) munmap(base, total_bytes);
}

SessionResult run_session(int client_fd, uint8_t* ring, FrameSource& source,
                          const SessionConfig& config, const SessionHooks& hooks,
                          std::string* error) {
    int64_t last_heartbeat = current_ms(hooks);
    bool ready_sent = false;
    bool have_current = false;
    std::vector<uint8_t> current;
    std::vector<uint8_t> frame;
    int iterations = 0;

    while (config.max_iterations == 0 || iterations < config.max_iterations) {
        ++iterations;
        struct pollfd fds[2];
        fds[0].fd = client_fd;
        fds[0].events = POLLIN;
        fds[0].revents = 0;
        fds[1].fd = source.ready_fd();
        fds[1].events = POLLIN;
        fds[1].revents = 0;
        const int nfds = fds[1].fd >= 0 ? 2 : 1;
        const int pr = poll(fds, static_cast<nfds_t>(nfds), static_cast<int>(config.poll_ms));
        if (pr < 0 && errno != EINTR) {
            fail(error, "poll_failed");
            return kSessionError;
        }

        if (fds[0].revents & POLLIN) {
            char buf[32];
            ssize_t n;
            do {
                n = recv(client_fd, buf, sizeof(buf), 0);
            } while (n < 0 && errno == EINTR);
            if (n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK)) {
                n = 0;
            } else if (n <= 0) {
                return kSessionDisconnected;
            }
            for (ssize_t i = 0; i < n; ++i) {
                if (buf[i] == 'H') {
                    last_heartbeat = current_ms(hooks);
                } else if (buf[i] == 'S') {
                    return kSessionEnded;
                }
            }
        }

        if (fds[0].revents & (POLLERR | POLLHUP | POLLNVAL)) {
            return kSessionDisconnected;
        }

        source.retry_sources(current_ms(hooks));

        if (!ready_sent && source.capture_ready()) {
            if (!send_ready(client_fd)) return kSessionDisconnected;
            ready_sent = true;
        }

        if (fds[1].fd >= 0 && (fds[1].revents & POLLIN)) {
            uint64_t id = 0;
            bool same = false;
            frame.clear();
            if (source.take(&frame, &id, &same)) {
                if (!same) {
                    if (frame.size() != sideview::ring::FRAME_BYTES) {
                        fail(error, "bad_frame_size");
                        return kSessionError;
                    }
                    current.swap(frame);
                    have_current = true;
                }
                if (have_current) {
                    std::string write_error;
                    if (!sideview::ring::write_atlas_frame(
                            ring, current.data(), current.size(), nullptr, &write_error)) {
                        fail(error, write_error.c_str());
                        return kSessionError;
                    }
                }
            }
        }

        if (current_ms(hooks) - last_heartbeat >= config.heartbeat_timeout_ms) {
            fail(error, "heartbeat_timeout");
            return kSessionHeartbeatTimeout;
        }
    }
    return kSessionEnded;
}

}
}
