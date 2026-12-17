CXX ?= c++
CXXFLAGS ?= -std=c++14 -O2 -g -Wall -Wextra -Werror
CPPFLAGS += -Iinclude

.PHONY: test clean
test: tests/ring_test
	./tests/ring_test

tests/ring_test: tests/ring_test.cpp src/ring.cpp include/sideview/ring.h
	$(CXX) $(CPPFLAGS) $(CXXFLAGS) tests/ring_test.cpp src/ring.cpp -pthread -o $@

clean:
	rm -f tests/ring_test
