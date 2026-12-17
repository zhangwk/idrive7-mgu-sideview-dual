'use strict';
const net = require('net');
const EventEmitter = require('events').EventEmitter;

const TYPES = {
    JSON: 0x4a,
    FRAME: 0x46,
    MESH: 0x4d
};

const DEFAULT_SOCKET = '/dev/shm/cluster-render/render.sock';
const MAX_MESSAGE_BYTES = 5529664;
const FRAME_BYTES = 665856;
const FRAME_WIDTH = 1088;
const FRAME_HEIGHT = 408;
const DEFAULT_BACKOFF_MS = [250, 500, 1000, 2000];

function buildMessage(type, body) {
    const payload = body || Buffer.alloc(0);
    const length = payload.length + 1;
    if (type !== TYPES.JSON && type !== TYPES.FRAME && type !== TYPES.MESH) {
        throw new RangeError('invalid message type');
    }
    if (length > MAX_MESSAGE_BYTES) {
        throw new RangeError('message too large');
    }
    const out = Buffer.alloc(4 + length);
    out.writeUInt32LE(length, 0);
    out[4] = type;
    payload.copy(out, 5);
    return out;
}

function buildFrameMessage(ref, frameId, atlas) {
    if (!Buffer.isBuffer(atlas) || atlas.length !== FRAME_BYTES) {
        throw new RangeError('invalid atlas buffer size');
    }
    if (typeof frameId !== 'number' || !isFinite(frameId) || frameId < 0) {
        throw new RangeError('invalid frame id');
    }
    const body = Buffer.alloc(14 + atlas.length);
    body.writeUInt32LE(ref >>> 0, 0);
    body.writeUInt32LE(frameId % 0x100000000, 4);
    body.writeUInt32LE(Math.floor(frameId / 0x100000000) >>> 0, 8);
    body.writeUInt16LE(0, 12);
    atlas.copy(body, 14);
    return buildMessage(TYPES.FRAME, body);
}

function normalizeGeometry(geometry) {
    const g = geometry || {};
    return {
        x: Number(g.x) || 0,
        y: Number(g.y) || 0,
        w: Number(g.w) || 0,
        h: Number(g.h) || 0
    };
}

function layerMessage(geometry, frameWidth, frameHeight, fps, stallMs) {
    return {
        op: 'layer',
        ref: 1,
        target: 'map',
        kind: 'video',
        'class': 'overlay',
        z: 0,
        x: geometry.x,
        y: geometry.y,
        w: geometry.w,
        h: geometry.h,
        vw: frameWidth,
        vh: frameHeight,
        fps: fps,
        stall_ms: stallMs,
        exclusive: 0,
        contend: 0,
        guide_hold: 0
    };
}

function setMessage(visible) {
    return { op: 'set', ref: 1, visible: visible ? 1 : 0 };
}

function dropMessage() {
    return { op: 'drop', ref: 1 };
}

function createClusterClient(options) {
    options = options || {};
    const client = new EventEmitter();
    const app = options.app || 'sideview-dual';
    const proto = options.proto === undefined ? 1 : options.proto;
    const socketPath = options.socketPath || DEFAULT_SOCKET;
    const frameWidth = options.frameWidth || FRAME_WIDTH;
    const frameHeight = options.frameHeight || FRAME_HEIGHT;
    const fps = options.fps === undefined ? 8 : options.fps;
    const stallMs = options.stallMs === undefined ? 500 : options.stallMs;
    const backoffMs = Array.isArray(options.backoffMs) ?
        options.backoffMs.slice() : DEFAULT_BACKOFF_MS.slice();
    const createConnection = options.createConnection || function (path) {
        return net.createConnection(path);
    };
    const setTimeoutFn = options.setTimeout || setTimeout;
    const clearTimeoutFn = options.clearTimeout || clearTimeout;

    let geometry = normalizeGeometry(options.geometry || { x: 544, y: 36, w: 544, h: 204 });
    let socket = null;
    let connected = false;
    let ready = false;
    let visible = false;
    let layerVisible = false;
    let waitingFreshFrame = true;
    let backend = '';
    let targets = '';
    let reconnects = 0;
    let backoffIndex = 0;
    let inbuf = Buffer.alloc(0);
    let retryTimer = null;
    let pendingFrame = null;
    let lastError = null;
    let closed = false;
    let nextFrameId = 0;

    function writeBuffer(buffer) {
        if (!socket || !connected) return false;
        socket.write(buffer);
        return true;
    }

    function sendJson(object) {
        if (!socket || !connected) return false;
        return writeBuffer(buildMessage(
            TYPES.JSON,
            Buffer.from(JSON.stringify(object), 'utf8')
        ));
    }

    function sendLayer() {
        if (!ready) return false;
        pendingFrame = null;
        layerVisible = false;
        waitingFreshFrame = true;
        const sentLayer = sendJson(layerMessage(
            geometry, frameWidth, frameHeight, fps, stallMs
        ));
        const sentHidden = sendJson(setMessage(false));
        return sentLayer && sentHidden;
    }

    function normalizeFrameId(value) {
        if (typeof value === 'number' && isFinite(value) && value >= 0) {
            return Math.floor(value);
        }
        nextFrameId += 1;
        return nextFrameId;
    }

    function reportUnavailable(code, reason, extra) {
        lastError = reason;
        client.emit('unavailable', Object.assign({
            code: code,
            reason: reason
        }, extra || {}));
    }

    function handleEvent(event) {
        if (!event || typeof event !== 'object') return;
        if (event.ev === 'hello') {
            ready = true;
            backoffIndex = 0;
            backend = typeof event.backend === 'string' ? event.backend : '';
            targets = typeof event.targets === 'string' ? event.targets : '';
            pendingFrame = null;
            layerVisible = false;
            waitingFreshFrame = true;
            sendLayer();
            client.emit('ready', {
                backend: backend,
                targets: targets,
                proto: event.proto === undefined ? proto : event.proto
            });
            return;
        }
        if (event.ev === 'layer') {
            client.emit('layer', {
                ref: event.ref,
                state: event.state,
                reason: event.reason || null
            });
            return;
        }
        if (event.ev === 'status') {
            client.emit('status', event.text || '');
            return;
        }
        if (event.ev === 'error') {
            const refused = {
                op: event.op === undefined ? null : event.op,
                ref: event.ref === undefined ? null : event.ref,
                reason: event.reason || 'cluster_error',
                line: event.line === undefined ? null : event.line
            };
            lastError = refused.reason;
            client.emit('refused', refused);
            const code = refused.reason.indexOf('too many video buffers on the display') >= 0 ?
                'cluster_no_slot' : 'cluster_unavailable';
            client.emit('unavailable', Object.assign({ code: code }, refused));
        }
    }

    function onData(chunk) {
        inbuf = inbuf.length ? Buffer.concat([inbuf, chunk]) : chunk;
        while (inbuf.length >= 5) {
            const length = inbuf.readUInt32LE(0);
            if (length < 1 || length > MAX_MESSAGE_BYTES) {
                reportUnavailable('cluster_unavailable', 'bad_framing');
                if (socket) socket.destroy();
                return;
            }
            if (inbuf.length < 4 + length) break;
            const type = inbuf[4];
            const body = inbuf.slice(5, 4 + length);
            inbuf = inbuf.slice(4 + length);
            if (type !== TYPES.JSON) continue;
            let event;
            try {
                event = JSON.parse(body.toString('utf8'));
            } catch (err) {
                reportUnavailable('cluster_unavailable', 'bad_json');
                if (socket) socket.destroy();
                return;
            }
            handleEvent(event);
        }
    }

    function scheduleReconnect() {
        if (closed || retryTimer !== null) return;
        const index = Math.min(backoffIndex, backoffMs.length - 1);
        const delay = backoffMs[index];
        backoffIndex += 1;
        retryTimer = setTimeoutFn(function () {
            retryTimer = null;
            if (closed) return;
            reconnects += 1;
            openSocket();
        }, delay);
    }

    function openSocket() {
        if (closed || socket) return;
        let s;
        try {
            s = createConnection(socketPath);
        } catch (err) {
            reportUnavailable('cluster_unavailable',
                (err && err.code) ? err.code : 'connect_failed');
            scheduleReconnect();
            return;
        }
        let reported = false;
        socket = s;
        connected = false;
        ready = false;
        layerVisible = false;
        waitingFreshFrame = true;
        pendingFrame = null;
        inbuf = Buffer.alloc(0);

        s.on('connect', function () {
            if (socket !== s) return;
            connected = true;
            lastError = null;
            if (typeof s.setNoDelay === 'function') s.setNoDelay(true);
            sendJson({ op: 'hello', app: app, proto: proto });
        });
        s.on('data', function (chunk) {
            if (socket === s) onData(chunk);
        });
        s.on('error', function (err) {
            if (socket !== s) return;
            const reason = (err && err.code) ? err.code : 'socket_error';
            lastError = reason;
            if (!reported && !closed) {
                reported = true;
                client.emit('unavailable', {
                    code: 'cluster_unavailable',
                    reason: reason
                });
            }
        });
        s.on('close', function () {
            if (socket !== s) return;
            const wasReady = ready;
            socket = null;
            connected = false;
            ready = false;
            layerVisible = false;
            waitingFreshFrame = true;
            pendingFrame = null;
            inbuf = Buffer.alloc(0);
            if (wasReady) {
                client.emit('closed');
                if (!closed && !reported) {
                    reported = true;
                    client.emit('unavailable', {
                        code: 'cluster_unavailable',
                        reason: 'disconnected'
                    });
                }
            }
            if (!closed) scheduleReconnect();
        });
    }

    client.connect = function () {
        if (closed || socket) return client;
        openSocket();
        return client;
    };

    client.configure = function (nextGeometry) {
        geometry = normalizeGeometry(nextGeometry);
        if (ready) sendLayer();
        return client;
    };

    client.show = function (nextGeometry) {
        if (nextGeometry) geometry = normalizeGeometry(nextGeometry);
        visible = true;
        pendingFrame = null;
        waitingFreshFrame = true;
        if (ready) sendLayer();
        return client;
    };

    client.hide = function () {
        visible = false;
        pendingFrame = null;
        waitingFreshFrame = true;
        layerVisible = false;
        if (ready) sendJson(setMessage(false));
        return client;
    };

    client.sendFrame = function (atlas, frameId) {
        if (!Buffer.isBuffer(atlas) || atlas.length !== FRAME_BYTES) {
            throw new RangeError('invalid atlas buffer size');
        }
        if (!ready || !visible || !socket || !connected) return false;
        const id = normalizeFrameId(frameId);
        const message = buildFrameMessage(1, id, atlas);
        pendingFrame = null;
        writeBuffer(message);
        if (!layerVisible) {
            sendJson(setMessage(true));
            layerVisible = true;
        }
        waitingFreshFrame = false;
        client.emit('frame_sent', { frameId: id });
        return true;
    };

    client.close = function () {
        if (closed) return;
        closed = true;
        if (retryTimer !== null) {
            clearTimeoutFn(retryTimer);
            retryTimer = null;
        }
        pendingFrame = null;
        if (socket) {
            if (connected && ready) {
                sendJson(setMessage(false));
                sendJson(dropMessage());
                socket.end();
            } else {
                socket.destroy();
            }
        } else {
            ready = false;
            client.emit('closed');
        }
    };

    client.snapshot = function () {
        return {
            connected: connected,
            ready: ready,
            visible: visible,
            layerVisible: layerVisible,
            waitingFreshFrame: waitingFreshFrame,
            geometry: Object.assign({}, geometry),
            backend: backend,
            targets: targets,
            reconnects: reconnects,
            error: lastError
        };
    };

    return client;
}

module.exports = {
    TYPES: TYPES,
    DEFAULT_SOCKET: DEFAULT_SOCKET,
    MAX_MESSAGE_BYTES: MAX_MESSAGE_BYTES,
    FRAME_BYTES: FRAME_BYTES,
    buildMessage: buildMessage,
    buildFrameMessage: buildFrameMessage,
    createClusterClient: createClusterClient
};
