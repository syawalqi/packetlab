CC ?= gcc
PKGS = gtk4 pangocairo gio-unix-2.0 json-glib-1.0
CPPFLAGS += $(shell pkg-config --cflags $(PKGS)) -Isrc
CFLAGS ?= -Os -g
HARDENING_CFLAGS ?= -fstack-protector-strong -D_FORTIFY_SOURCE=2
HARDENING_LDFLAGS ?= -Wl,-z,relro,-z,now
CFLAGS += -std=c23 -D_GNU_SOURCE -Wall -Wextra -Wformat=2 -Wno-unused-parameter $(HARDENING_CFLAGS)
LDFLAGS += $(HARDENING_LDFLAGS)
LDLIBS += $(shell pkg-config --libs $(PKGS)) -lm

CORE_SOURCES = src/model.c src/theme.c src/client.c src/canvas.c src/console.c src/sidebar.c src/window.c
APP_SOURCES = src/main.c $(CORE_SOURCES)
APP_OBJECTS = $(APP_SOURCES:src/%.c=build/%.o)
CORE_OBJECTS = $(CORE_SOURCES:src/%.c=build/%.o)

SANITIZERS = -O1 -g -fsanitize=address,undefined -fno-omit-frame-pointer

.PHONY: all test-model test-ui clean

all: build/packetlab-ui

build/%.o: src/%.c src/pl.h Makefile
	@mkdir -p build
	$(CC) $(CPPFLAGS) $(CFLAGS) -MMD -MP -c $< -o $@

-include $(APP_OBJECTS:.o=.d)

build/packetlab-ui: $(APP_OBJECTS)
	$(CC) $(CFLAGS) $(LDFLAGS) $^ $(LDLIBS) -o $@

build/test-model: tests/test_model.c src/model.c src/pl.h Makefile
	@mkdir -p build
	$(CC) $(CPPFLAGS) -std=c23 -D_GNU_SOURCE -Wall -Wextra -Wno-unused-parameter $(SANITIZERS) tests/test_model.c src/model.c $(LDLIBS) -o $@

test-model: build/test-model
	timeout -k 5s 20s ./build/test-model

build/test-ui: tests/test_ui.c $(CORE_OBJECTS) src/pl.h Makefile
	@mkdir -p build
	$(CC) $(CPPFLAGS) $(CFLAGS) $(LDFLAGS) tests/test_ui.c $(CORE_OBJECTS) $(LDLIBS) -o $@

test-ui: build/test-ui
	GSK_RENDERER=cairo timeout -k 5s 45s ./build/test-ui

clean:
	rm -rf build
