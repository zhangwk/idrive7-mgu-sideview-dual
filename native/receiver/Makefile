CXX ?= c++
CXXFLAGS ?= -std=c++14 -O2 -g -Wall -Wextra -Werror
CPPFLAGS += -Iinclude -Isrc
RECEIVER_INC = -Iinclude -Isrc -Ivendor/woc -Ivendor/cr-kit/kit -Ivendor/cr-kit/src
RECEIVER_LIBS ?= -lmfx -lva -lva-drm -lpthread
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

receiver: build/sideview-dual-receiver
build/sideview-dual-receiver: $(RECEIVER_SRC)
	mkdir -p build
	$(CXX) $(RECEIVER_INC) $(CXXFLAGS) $(RECEIVER_SRC) $(RECEIVER_LIBS) -o $@

clean:
	rm -f tests/ring_test tests/session_test
	rm -rf build
