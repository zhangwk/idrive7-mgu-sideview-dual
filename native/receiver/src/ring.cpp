// SPDX-License-Identifier: GPL-3.0-or-later
#include "sideview/ring.h"
#include <cstring>

namespace sideview {
namespace ring {
namespace {
void put_u32(uint8_t* p, uint32_t v) { std::memcpy(p, &v, sizeof(v)); }
uint32_t get_u32(const uint8_t* p) { uint32_t v = 0; std::memcpy(&v, p, sizeof(v)); return v; }
uint32_t load_seq(const uint8_t* base) { return __atomic_load_n(reinterpret_cast<const uint32_t*>(base + 16), __ATOMIC_ACQUIRE); }
uint32_t load_slot(const uint8_t* base) { return __atomic_load_n(reinterpret_cast<const uint32_t*>(base + 20), __ATOMIC_ACQUIRE); }
void store_seq(uint8_t* base, uint32_t v) { __atomic_store_n(reinterpret_cast<uint32_t*>(base + 16), v, __ATOMIC_RELEASE); }
void store_slot(uint8_t* base, uint32_t v) { __atomic_store_n(reinterpret_cast<uint32_t*>(base + 20), v, __ATOMIC_RELEASE); }
void fail(std::string* error, const char* text) { if (error) *error = text; }
}

void reset(uint8_t* base) {
    std::memset(base, 0, HEADER_SIZE);
    put_u32(base + 0, MAGIC);
    put_u32(base + 4, VERSION);
    put_u32(base + 8, WIDTH);
    put_u32(base + 12, HEIGHT);
    put_u32(base + 16, 0);
    put_u32(base + 20, 0);
    put_u32(base + 24, SLOTS);
    put_u32(base + 28, MATRIX);
    put_u32(base + 32, RANGE);
    put_u32(base + 36, FORMAT);
}

bool validate(const uint8_t* base, size_t size, std::string* error) {
    if (!base || size != TOTAL_BYTES) { fail(error, "bad_size"); return false; }
    if (get_u32(base) != MAGIC) { fail(error, "bad_magic"); return false; }
    if (get_u32(base + 4) != VERSION) { fail(error, "bad_version"); return false; }
    if (get_u32(base + 8) != WIDTH || get_u32(base + 12) != HEIGHT) { fail(error, "bad_dimensions"); return false; }
    if (get_u32(base + 24) != SLOTS) { fail(error, "bad_slots"); return false; }
    if (get_u32(base + 28) != MATRIX || get_u32(base + 32) != RANGE || get_u32(base + 36) != FORMAT) {
        fail(error, "bad_format");
        return false;
    }
    for (size_t i = 40; i < HEADER_SIZE; ++i) {
        if (base[i] != 0) { fail(error, "bad_reserved"); return false; }
    }
    if (load_slot(base) >= SLOTS) { fail(error, "bad_current_slot"); return false; }
    return true;
}

void atlas_to_i420(const uint8_t* atlas, uint8_t* planar) {
    std::memcpy(planar, atlas, Y_BYTES);
    const uint8_t* chroma = atlas + Y_BYTES;
    uint8_t* u = planar + Y_BYTES;
    uint8_t* v = u + UV_BYTES;
    for (uint32_t row = 0; row < HEIGHT / 2u; ++row) {
        const uint8_t* src = chroma + static_cast<size_t>(row) * WIDTH;
        std::memcpy(u + static_cast<size_t>(row) * (WIDTH / 2u), src, WIDTH / 2u);
        std::memcpy(v + static_cast<size_t>(row) * (WIDTH / 2u), src + WIDTH / 2u, WIDTH / 2u);
    }
}

bool write_i420(uint8_t* base, const uint8_t* frame, size_t size, uint64_t* sequence, std::string* error) {
    if (!base || !frame || size != FRAME_BYTES) { fail(error, "bad_frame_size"); return false; }
    if (!validate(base, TOTAL_BYTES, error)) return false;
    const uint32_t previous = load_seq(base);
    const uint32_t nextSlot = (load_slot(base) + 1u) % SLOTS;
    std::memcpy(base + HEADER_SIZE + static_cast<size_t>(nextSlot) * FRAME_BYTES, frame, FRAME_BYTES);
    store_slot(base, nextSlot);
    __atomic_thread_fence(__ATOMIC_RELEASE);
    store_seq(base, previous + 1u);
    if (sequence) *sequence = static_cast<uint64_t>(previous + 1u);
    return true;
}

bool write_atlas_frame(uint8_t* base, const uint8_t* atlas, size_t size, uint64_t* sequence, std::string* error) {
    if (!atlas || size != FRAME_BYTES) { fail(error, "bad_frame_size"); return false; }
    std::string scratch(FRAME_BYTES, 0);
    atlas_to_i420(atlas, reinterpret_cast<uint8_t*>(&scratch[0]));
    return write_i420(base, reinterpret_cast<const uint8_t*>(scratch.data()), scratch.size(), sequence, error);
}

bool read_slot(const uint8_t* base, size_t size, uint32_t slot, uint8_t* out, size_t out_size, std::string* error) {
    if (!base || !out || out_size != FRAME_BYTES) { fail(error, "bad_output_size"); return false; }
    if (!validate(base, size, error)) return false;
    if (slot >= SLOTS) { fail(error, "bad_slot"); return false; }
    std::memcpy(out, base + HEADER_SIZE + static_cast<size_t>(slot) * FRAME_BYTES, FRAME_BYTES);
    return true;
}

bool read_latest(const uint8_t* base, size_t size, uint8_t* out, size_t out_size, uint64_t* sequence, std::string* error) {
    if (!base || !out || out_size != FRAME_BYTES) { fail(error, "bad_output_size"); return false; }
    if (!validate(base, size, error)) return false;
    for (int attempt = 0; attempt < 4; ++attempt) {
        const uint32_t before = load_seq(base);
        if (before == 0) { fail(error, "empty_ring"); return false; }
        const uint32_t slot = load_slot(base);
        std::memcpy(out, base + HEADER_SIZE + static_cast<size_t>(slot) * FRAME_BYTES, FRAME_BYTES);
        __atomic_thread_fence(__ATOMIC_ACQUIRE);
        const uint32_t after = load_seq(base);
        const uint32_t slotAfter = load_slot(base);
        if (before == after && slot == slotAfter) {
            if (sequence) *sequence = static_cast<uint64_t>(after);
            return true;
        }
    }
    fail(error, "sequence_changed");
    return false;
}
}
}
