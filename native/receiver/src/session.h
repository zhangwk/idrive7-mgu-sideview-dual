// SPDX-License-Identifier: GPL-3.0-or-later
#ifndef SIDEVIEW_RECEIVER_SESSION_H
#define SIDEVIEW_RECEIVER_SESSION_H

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace sideview {
namespace receiver {

struct SessionConfig {
    int64_t heartbeat_timeout_ms;
    int64_t poll_ms;
    int max_iterations;
};

struct FrameSource {
    virtual ~FrameSource() {}
    virtual bool capture_ready() const = 0;
    virtual int ready_fd() const = 0;
    virtual bool take(std::vector<uint8_t>* frame, uint64_t* id, bool* same) = 0;
    virtual void retry_sources(int64_t now_ms) = 0;
};

struct SessionHooks {
    int64_t (*now_ms)();
};

enum SessionResult {
    kSessionEnded = 0,
    kSessionDisconnected = 1,
    kSessionHeartbeatTimeout = 2,
    kSessionError = 3
};

SessionResult run_session(int client_fd, uint8_t* ring, FrameSource& source,
                          const SessionConfig& config, const SessionHooks& hooks,
                          std::string* error);
bool open_shm(const char* path, size_t total_bytes, uint8_t** base_out, std::string* error);
void close_shm(uint8_t* base, size_t total_bytes);

}
}

#endif
