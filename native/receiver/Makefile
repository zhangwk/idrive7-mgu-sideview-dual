CC      ?= cc
CXX     ?= c++
PYTHON  ?= python3
CXXFLAGS ?= -std=c++14 -O2 -g -Wall -Wextra -Werror
CPPFLAGS += -Iinclude -Isrc
RECEIVER_INC = -Iinclude -Isrc -Ivendor/woc -Ivendor/cr-kit/kit -Ivendor/cr-kit/src \
    -Ivendor/woc/abi/include
RECEIVER_LIBS ?=
ABI_DIR = vendor/woc/abi
STUB_DIR = build/stub
ABI_TOOL = tools/ramses_abi.py
IMPORT_TOOL = tools/woc_abi.py
MFX_STUB = $(STUB_DIR)/libmfxhw64.so
VA_STUB = $(STUB_DIR)/libva.so.1
VA_DRM_STUB = $(STUB_DIR)/libva-drm.so.1
IAS_AVB_STUB = $(STUB_DIR)/libias-media_transport-avb_ufipc_bridge.so.1
STUBS = $(MFX_STUB) $(VA_STUB) $(VA_DRM_STUB) $(IAS_AVB_STUB)
MFX_HEADERS = $(wildcard $(ABI_DIR)/include/mfx/*.h)
VENDOR_WOC_SRC = vendor/woc/video_producer.cpp vendor/woc/freeze_watch.cpp \
    vendor/woc/h264_source.cpp vendor/woc/udp_source.cpp vendor/woc/avb_source.cpp \
    vendor/woc/framing_probe.cpp vendor/woc/rtp_h264.cpp vendor/woc/sps_info.cpp \
    vendor/woc/decoder_msdk.cpp vendor/woc/nal_reader.cpp vendor/woc/stream_health.cpp
VENDOR_CR_SRC = vendor/cr-kit/kit/yuv_atlas.cpp vendor/cr-kit/src/log.cpp
RECEIVER_SRC = src/main.cpp src/session.cpp src/ring.cpp $(VENDOR_WOC_SRC) $(VENDOR_CR_SRC)

.PHONY: test clean receiver

test: tests/ring_test tests/session_test
	./tests/ring_test
	./tests/session_test

tests/ring_test: tests/ring_test.cpp src/ring.cpp include/sideview/ring.h
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) tests/ring_test.cpp src/ring.cpp -pthread -o $@

tests/session_test: tests/session_test.cpp src/session.cpp src/ring.cpp src/session.h include/sideview/ring.h
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) tests/session_test.cpp src/session.cpp src/ring.cpp -pthread -o $@

# Link-only stubs export the head unit's real ABI symbols and carry its
# SONAMEs, so the receiver records the correct DT_NEEDED entries. They are
# build artifacts only and are never packaged into the mgu-store release.
$(MFX_STUB): $(ABI_DIR)/libmfx.symbols $(ABI_TOOL)
	mkdir -p $(@D)
	$(PYTHON) $(ABI_TOOL) stub-source $< > $(@D)/mfx_stub.c
	$(CC) -fPIC -shared -Wl,-soname,libmfxhw64.so -o $@ $(@D)/mfx_stub.c

$(VA_STUB): $(ABI_DIR)/libva.symbols $(ABI_TOOL)
	mkdir -p $(@D)
	$(PYTHON) $(ABI_TOOL) stub-source $< > $(@D)/va_stub.c
	$(CC) -fPIC -shared -Wl,-soname,libva.so.1 -o $@ $(@D)/va_stub.c

$(VA_DRM_STUB): $(ABI_DIR)/libva-drm.symbols $(ABI_TOOL)
	mkdir -p $(@D)
	$(PYTHON) $(ABI_TOOL) stub-source $< > $(@D)/va_drm_stub.c
	$(CC) -fPIC -shared -Wl,-soname,libva-drm.so.1 -o $@ $(@D)/va_drm_stub.c

$(IAS_AVB_STUB): $(ABI_DIR)/libias_avb.symbols $(ABI_TOOL)
	mkdir -p $(@D)
	$(PYTHON) $(ABI_TOOL) stub-source $< > $(@D)/ias_avb_stub.c
	$(CC) -fPIC -shared -Wl,-soname,libias-media_transport-avb_ufipc_bridge.so.1 \
	    -o $@ $(@D)/ias_avb_stub.c

receiver: build/sideview-dual-receiver

build/sideview-dual-receiver: $(RECEIVER_SRC) $(MFX_HEADERS) $(STUBS)
	mkdir -p build
	$(CXX) $(RECEIVER_INC) $(CXXFLAGS) $(RECEIVER_SRC) $(STUBS) \
	    -Wl,--dynamic-linker=/lib/ld-linux-x86-64.so.2 $(RECEIVER_LIBS) -pthread -o $@
	$(PYTHON) $(IMPORT_TOOL) check-imports $@ --prefix MFX va ias_ -- \
	    $(ABI_DIR)/libmfx.symbols $(ABI_DIR)/libva.symbols \
	    $(ABI_DIR)/libva-drm.symbols $(ABI_DIR)/libias_avb.symbols

clean:
	rm -f tests/ring_test tests/session_test
	rm -rf build
