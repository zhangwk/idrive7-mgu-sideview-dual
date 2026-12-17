// SPDX-License-Identifier: GPL-3.0-or-later
#include "sideview/ring.h"
#include <atomic>
#include <cassert>
#include <cstring>
#include <iostream>
#include <string>
#include <thread>
#include <vector>

static uint32_t u32(const uint8_t* p) {
    uint32_t v = 0;
    std::memcpy(&v, p, sizeof(v));
    return v;
}

static void test_header() {
    std::vector<uint8_t> base(sideview::ring::TOTAL_BYTES, 0xaa);
    sideview::ring::reset(base.data());
    std::string err;
    assert(sideview::ring::validate(base.data(), base.size(), &err));
    assert(std::memcmp(base.data(), "MGVF", 4) == 0);
    assert(u32(base.data() + 4) == 1);
    assert(u32(base.data() + 8) == 1088);
    assert(u32(base.data() + 12) == 408);
    assert(u32(base.data() + 24) == 3);
    assert(u32(base.data() + 28) == 1);
    assert(u32(base.data() + 32) == 0);
    assert(u32(base.data() + 36) == 0);
    for (size_t i = 40; i < 64; ++i) assert(base[i] == 0);
    base[0] = 0;
    assert(!sideview::ring::validate(base.data(), base.size(), &err));
    assert(err == "bad_magic");
}

static std::vector<uint8_t> make_i420(uint8_t y, uint8_t u, uint8_t v) {
    std::vector<uint8_t> frame(sideview::ring::FRAME_BYTES);
    std::memset(frame.data(), y, 1088u * 408u);
    std::memset(frame.data() + 1088u * 408u, u, 544u * 204u);
    std::memset(frame.data() + 1088u * 408u + 544u * 204u, v, 544u * 204u);
    return frame;
}

static void test_write_read() {
    std::vector<uint8_t> base(sideview::ring::TOTAL_BYTES, 0);
    sideview::ring::reset(base.data());
    const std::vector<uint8_t> a = make_i420(11, 22, 33);
    const std::vector<uint8_t> b = make_i420(44, 55, 66);
    uint64_t seq = 0;
    std::string err;
    assert(sideview::ring::write_i420(base.data(), a.data(), a.size(), &seq, &err));
    assert(seq == 1);
    std::vector<uint8_t> out(sideview::ring::FRAME_BYTES);
    assert(sideview::ring::read_latest(base.data(), base.size(), out.data(), out.size(), &seq, &err));
    assert(seq == 1 && out == a);
    assert(sideview::ring::write_i420(base.data(), b.data(), b.size(), &seq, &err));
    assert(seq == 2 && u32(base.data() + 20) == 2);
    assert(sideview::ring::read_slot(base.data(), base.size(), 1, out.data(), out.size(), &err));
    assert(out == a);
    assert(sideview::ring::read_slot(base.data(), base.size(), 2, out.data(), out.size(), &err));
    assert(out == b);
    assert(sideview::ring::read_latest(base.data(), base.size(), out.data(), out.size(), &seq, &err));
    assert(seq == 2 && out == b);
    assert(!sideview::ring::write_i420(base.data(), a.data(), a.size() - 1, &seq, &err));
    assert(err == "bad_frame_size");
}

static void test_atlas_conversion() {
    const std::vector<uint8_t> planar = make_i420(17, 23, 29);
    std::vector<uint8_t> atlas(sideview::ring::FRAME_BYTES);
    std::memcpy(atlas.data(), planar.data(), 1088u * 408u);
    for (size_t row = 0; row < 204; ++row) {
        uint8_t* dst = atlas.data() + 1088u * 408u + row * 1088u;
        std::memset(dst, 23, 544);
        std::memset(dst + 544, 29, 544);
    }
    std::vector<uint8_t> converted(sideview::ring::FRAME_BYTES);
    sideview::ring::atlas_to_i420(atlas.data(), converted.data());
    assert(converted == planar);

    std::vector<uint8_t> base(sideview::ring::TOTAL_BYTES, 0);
    sideview::ring::reset(base.data());
    uint64_t seq = 0;
    std::string err;
    assert(sideview::ring::write_atlas_frame(base.data(), atlas.data(), atlas.size(), &seq, &err));
    std::vector<uint8_t> out(sideview::ring::FRAME_BYTES);
    assert(sideview::ring::read_latest(base.data(), base.size(), out.data(), out.size(), &seq, &err));
    assert(out == planar);
}

static void test_sequence_race() {
    std::vector<uint8_t> base(sideview::ring::TOTAL_BYTES, 0);
    sideview::ring::reset(base.data());
    const std::vector<uint8_t> a = make_i420(1, 2, 3);
    const std::vector<uint8_t> b = make_i420(200, 201, 202);
    std::atomic<bool> done(false);
    std::thread writer([&]() {
        uint64_t seq = 0;
        std::string err;
        for (int i = 0; i < 200; ++i) {
            sideview::ring::write_i420(base.data(), (i % 2) ? b.data() : a.data(), a.size(), &seq, &err);
        }
        done.store(true);
    });
    std::vector<uint8_t> out(sideview::ring::FRAME_BYTES);
    std::string err;
    uint64_t seq = 0;
    while (!done.load()) {
        if (!sideview::ring::read_latest(base.data(), base.size(), out.data(), out.size(), &seq, &err)) {
            assert(err == "empty_ring" || err == "sequence_changed");
            continue;
        }
        assert(out == a || out == b);
    }
    writer.join();
}

int main() {
    test_header();
    test_write_read();
    test_atlas_conversion();
    test_sequence_race();
    std::cout << "PASS ring\n";
    return 0;
}
