'use strict';
var net = require('net');
var EventEmitter = require('events').EventEmitter;

var TYPES = {
    HELLO: 1,
    PLACE: 2,
    SHOW: 3,
    FRAME: 7,
    VIDEO: 13,
    DROP_VIDEO: 14,
    X_MODE: 0x4d520001,
    X_GRAB: 0x4d520002,
    X_READY: 0x4d520101,
    X_STATE: 0x4d520102,
    READY: 101
};
var OP_VIDEO = 19;
var MODES = { layer: 1, embed: 2 };
var MODE_NAMES = [null, 'layer', 'embed'];
var CAP_VIDEO = 16;
var CAP_VIDEO_NV12 = 256;
var DEFAULT_VIDEO_PATH = '/dev/shm/mgu-video-sideview-dual';
var DEFAULT_RETRY_MS = 3000;
var DEFAULT_GRAB_INTERVAL_MS = 500;
var MAX_MESSAGE_BYTES = 1 << 20;

function defaultSocketPaths() {
    if (process.env.MGU_RENDER_SOCKET) return [process.env.MGU_RENDER_SOCKET];
    return ['/run/mgu-render/render.sock', '/run/mgu-renderd/renderd.sock'];
}

function buildMessage(type, payload) {
    var len = payload ? payload.length : 0;
    var pad = (4 - (len & 3)) & 3;
    var out = Buffer.alloc(8 + len + pad);
    out.writeUInt32LE(type >>> 0, 0);
    out.writeUInt32LE((len + pad) >>> 0, 4);
    if (len) payload.copy(out, 8);
    return out;
}

function u32Buffer(values) {
    var out = Buffer.alloc(values.length * 4);
    for (var i = 0; i < values.length; i += 1) out.writeUInt32LE(values[i] >>> 0, i * 4);
    return out;
}

function helloPayload(appId) {
    return Buffer.concat([
        Buffer.from(appId, 'utf8'),
        Buffer.from([0]),
        Buffer.from('proto=mgu-render/1', 'utf8')
    ]);
}

function placePayload(geometry) {
    var out = Buffer.alloc(28);
    out.writeInt32LE(geometry.x | 0, 0);
    out.writeInt32LE(geometry.y | 0, 4);
    out.writeInt32LE(geometry.w | 0, 8);
    out.writeInt32LE(geometry.h | 0, 12);
    out.writeFloatLE(1, 16);
    out.writeFloatLE(0, 20);
    out.writeFloatLE(0, 24);
    return out;
}

function videoPayload(id, videoPath) {
    var idBuf = Buffer.alloc(4);
    idBuf.writeUInt32LE(id >>> 0, 0);
    return Buffer.concat([idBuf, Buffer.from(videoPath, 'utf8')]);
}

function videoOpWords(id, geometry) {
    var out = Buffer.alloc(28);
    out.writeUInt32LE(OP_VIDEO, 0);
    out.writeFloatLE(geometry.x, 4);
    out.writeFloatLE(geometry.y, 8);
    out.writeFloatLE(geometry.w, 12);
    out.writeFloatLE(geometry.h, 16);
    out.writeFloatLE(geometry.radius || 0, 20);
    out.writeUInt32LE(id >>> 0, 24);
    return out;
}

function normalizeGeometry(geometry) {
    return {
        x: Number(geometry.x) || 0,
        y: Number(geometry.y) || 0,
        w: Number(geometry.w) || 0,
        h: Number(geometry.h) || 0,
        radius: Number(geometry.radius) || 0
    };
}

function createMguClient(options) {
    options = options || {};
    var client = new EventEmitter();
    var appId = options.appId || 'sideview_dual';
    var videoId = options.videoId === undefined ? 1 : options.videoId;
    var videoPath = options.videoPath || DEFAULT_VIDEO_PATH;
    var socketPaths = options.socketPaths || defaultSocketPaths();
    if (!Array.isArray(socketPaths)) socketPaths = [socketPaths];
    var retryMs = options.retryMs === undefined ? DEFAULT_RETRY_MS : options.retryMs;
    var grabIntervalMs = options.grabIntervalMs === undefined ? DEFAULT_GRAB_INTERVAL_MS : options.grabIntervalMs;
    var mode = options.mode || 'layer';
    var createConnection = options.createConnection || net.createConnection;
    var setIntervalFn = options.setInterval || setInterval;
    var clearIntervalFn = options.clearInterval || clearInterval;
    var setTimeoutFn = options.setTimeout || setTimeout;
    var clearTimeoutFn = options.clearTimeout || clearTimeout;

    var socket = null;
    var connected = false;
    var native = false;
    var ready = false;
    var visible = false;
    var videoSent = false;
    var geometry = null;
    var screen = { w: 1920, h: 720 };
    var info = null;
    var inbuf = Buffer.alloc(0);
    var grabTimer = null;
    var retryTimer = null;
    var closed = false;
    var lastError = null;

    function stopGrabTimer() {
        if (grabTimer !== null) {
            clearIntervalFn(grabTimer);
            grabTimer = null;
        }
    }

    function startGrabTimer() {
        stopGrabTimer();
        grabTimer = setIntervalFn(function () {
            if (native) write(buildMessage(TYPES.X_GRAB, u32Buffer([0])));
        }, grabIntervalMs);
    }

    function write(buffer) {
        if (!socket || !connected) return false;
        socket.write(buffer);
        return true;
    }

    function sendMode() {
        var value = MODES[mode];
        if (value) write(buildMessage(TYPES.X_MODE, u32Buffer([value])));
    }

    function sendVideo() {
        write(buildMessage(TYPES.VIDEO, videoPayload(videoId, videoPath)));
        videoSent = true;
    }

    function sendGeometry() {
        if (!geometry) return;
        write(buildMessage(TYPES.PLACE, placePayload(geometry)));
        if (!videoSent) sendVideo();
        write(buildMessage(TYPES.FRAME, videoOpWords(videoId, geometry)));
    }

    function sendVisible() {
        write(buildMessage(TYPES.SHOW, u32Buffer([visible ? 1 : 0])));
    }

    function scheduleReconnect() {
        if (closed || retryTimer !== null) return;
        retryTimer = setTimeoutFn(function () {
            retryTimer = null;
            if (!closed) openPath(0);
        }, retryMs);
    }

    function failConnection(reason) {
        lastError = reason;
        client.emit('unavailable', { code: 'mgu_unavailable', reason: reason });
    }

    function onMessage(type, payload) {
        if (type === TYPES.X_READY) {
            if (payload.length < 52) return;
            native = true;
            var modesBits = payload.readUInt32LE(4);
            var caps = payload.readUInt32LE(8);
            info = {
                version: payload.readUInt32LE(0),
                modes: modesBits,
                appArea: {
                    x: payload.readInt32LE(28), y: payload.readInt32LE(32),
                    w: payload.readInt32LE(36), h: payload.readInt32LE(40)
                },
                embedBox: {
                    x: payload.readInt32LE(12), y: payload.readInt32LE(16),
                    w: payload.readInt32LE(20), h: payload.readInt32LE(24)
                },
                video: !!(caps & CAP_VIDEO),
                videoNv12: !!(caps & CAP_VIDEO_NV12)
            };
            write(buildMessage(TYPES.X_GRAB, u32Buffer([0])));
            startGrabTimer();
        } else if (type === TYPES.READY) {
            if (!native) {
                failConnection('missing_x_ready');
                if (socket) socket.destroy();
                return;
            }
            ready = true;
            lastError = null;
            if (payload.length >= 12) {
                screen = { w: payload.readUInt32LE(4), h: payload.readUInt32LE(8) };
            }
            sendMode();
            if (geometry) {
                write(buildMessage(TYPES.PLACE, placePayload(geometry)));
                sendVideo();
                write(buildMessage(TYPES.FRAME, videoOpWords(videoId, geometry)));
            }
            if (visible) sendVisible();
            client.emit('ready', { screen: screen, info: info });
        } else if (type === TYPES.X_STATE) {
            if (payload.length >= 12) {
                client.emit('state', {
                    mode: MODE_NAMES[payload.readUInt32LE(0)] || null,
                    onScreen: !!payload.readUInt32LE(4),
                    front: !!payload.readUInt32LE(8)
                });
            }
        }
    }

    function onData(chunk) {
        inbuf = inbuf.length ? Buffer.concat([inbuf, chunk]) : chunk;
        while (inbuf.length >= 8) {
            var type = inbuf.readUInt32LE(0);
            var len = inbuf.readUInt32LE(4);
            if (len > MAX_MESSAGE_BYTES || (len & 3) !== 0) {
                failConnection('bad_framing');
                if (socket) socket.destroy();
                return;
            }
            if (inbuf.length < 8 + len) break;
            var payload = inbuf.slice(8, 8 + len);
            inbuf = inbuf.slice(8 + len);
            onMessage(type, payload);
        }
    }

    function openPath(index) {
        if (closed) return;
        if (!socketPaths.length) {
            scheduleReconnect();
            return;
        }
        var s = createConnection(socketPaths[index]);
        var switched = false;
        socket = s;
        connected = false;
        native = false;
        ready = false;
        videoSent = false;
        inbuf = Buffer.alloc(0);

        s.on('connect', function () {
            if (socket !== s) return;
            connected = true;
            lastError = null;
            if (typeof s.setNoDelay === 'function') s.setNoDelay(true);
            write(buildMessage(TYPES.HELLO, helloPayload(appId)));
        });
        s.on('data', function (chunk) {
            if (socket === s) onData(chunk);
        });
        s.on('error', function (err) {
            if (socket !== s) return;
            lastError = (err && err.code) ? err.code : 'socket_error';
            if (!connected && index + 1 < socketPaths.length) {
                switched = true;
                return;
            }
            failConnection(lastError);
        });
        s.on('close', function () {
            if (socket !== s) return;
            var wasReady = ready;
            stopGrabTimer();
            socket = null;
            connected = false;
            native = false;
            ready = false;
            videoSent = false;
            inbuf = Buffer.alloc(0);
            if (wasReady) client.emit('closed');
            if (closed) return;
            if (switched) {
                openPath(index + 1);
                return;
            }
            if (wasReady) failConnection('disconnected');
            scheduleReconnect();
        });
    }

    client.connect = function () {
        if (closed || socket) return client;
        openPath(0);
        return client;
    };

    client.configure = function (nextGeometry) {
        geometry = normalizeGeometry(nextGeometry);
        if (ready && native) sendGeometry();
        return client;
    };

    client.show = function (nextGeometry) {
        if (nextGeometry) geometry = normalizeGeometry(nextGeometry);
        visible = true;
        if (ready && native) {
            sendGeometry();
            sendVisible();
        }
        return client;
    };

    client.hide = function () {
        visible = false;
        if (ready && native) sendVisible();
        return client;
    };

    client.close = function () {
        if (closed) return;
        closed = true;
        stopGrabTimer();
        if (retryTimer !== null) {
            clearTimeoutFn(retryTimer);
            retryTimer = null;
        }
        if (socket) {
            if (ready && native && connected) {
                write(buildMessage(TYPES.SHOW, u32Buffer([0])));
                write(buildMessage(TYPES.DROP_VIDEO, u32Buffer([videoId])));
                socket.end();
            } else {
                socket.destroy();
            }
        }
    };

    client.snapshot = function () {
        return {
            connected: connected,
            ready: ready,
            native: native,
            visible: visible,
            videoSent: videoSent,
            geometry: geometry ? Object.assign({}, geometry) : null,
            screen: { w: screen.w, h: screen.h },
            info: info,
            error: lastError
        };
    };

    return client;
}

module.exports = {
    TYPES: TYPES,
    OP_VIDEO: OP_VIDEO,
    MODES: MODES,
    buildMessage: buildMessage,
    videoOpWords: videoOpWords,
    createMguClient: createMguClient
};
