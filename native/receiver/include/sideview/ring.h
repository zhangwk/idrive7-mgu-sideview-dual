// SPDX-License-Identifier: GPL-3.0-or-later
#ifndef SIDEVIEW_RING_H
#define SIDEVIEW_RING_H
#include <cstddef>
#include <cstdint>
#include <string>

namespace sideview {
namespace ring {
const uint32_t MAGIC = 0x4656474du;
const uint32_t VERSION = 1u;
const uint32_t WIDTH = 1088u;
const uint32_t HEIGHT = 408u;
const uint32_t SLOTS = 3u;
const uint32_t MATRIX = 1u;
const uint32_t RANGE = 0u;
const uint32_t FORMAT = 0u;
const size_t HEADER_SIZE = 64u;
const size_t Y_BYTES = WIDTH * HEIGHT;
const size_t UV_BYTES = (WIDTH / 2u) * (HEIGHT / 2u);
const size_t FRAME_BYTES = Y_BYTES + 2u * UV_BYTES;
const size_t TOTAL_BYTES = HEADER_SIZE + SLOTS * FRAME_BYTES;

void reset(uint8_t* base);
bool validate(const uint8_t* base, size_t size, std::string* error);
void atlas_to_i420(const uint8_t* atlas, uint8_t* planar);
bool write_i420(uint8_t* base, const uint8_t* frame, size_t size, uint64_t* sequence, std::string* error);
bool write_atlas_frame(uint8_t* base, const uint8_t* atlas, size_t size, uint64_t* sequence, std::string* error);
bool read_slot(const uint8_t* base, size_t size, uint32_t slot, uint8_t* out, size_t out_size, std::string* error);
bool read_latest(const uint8_t* base, size_t size, uint8_t* out, size_t out_size, uint64_t* sequence, std::string* error);
}
}
#endif
