'use strict';
const EventEmitter = require('events').EventEmitter;
const configModule = require('../app/package/javascript/config');
const mguModule = require('./mgu-client');
const clusterModule = require('./cluster-client');
const receiverModule = require('./receiver-client');
const ringReaderModule = require('./ring-reader');
const i420Module = require('./i420');

const DEFAULT_RING_PATH = '/dev/shm/mgu-video-sideview-dual';

function bridgeError(code, message) {
    const err = new Error(message);
    err.code = code;
    return err;
}

function cloneConfig(config) {
    return {
        mgu: Object.assign({}, config.mgu),
        cluster: Object.assign({}, config.cluster),
        prewarmAttach: config.prewarmAttach
    };
}

function createDisplayCoordinator(options) {
    options = options || {};
    const coordinator = new EventEmitter();
    const now = options.now || Date.now;
    const ringPath = options.ringPath || DEFAULT_RING_PATH;
    const i420 = options.i420 || i420Module;
    const mgu = options.mgu || mguModule.createMguClient(Object.assign({
        videoId: 1,
        videoPath: ringPath
    }, options.mguOptions || {}));
    const cluster = options.cluster || clusterModule.createClusterClient(Object.assign({
        socketPath: '/dev/shm/cluster-render/render.sock'
    }, options.clusterOptions || {}));
    const receiver = options.receiver || receiverModule.createReceiverClient(
        options.receiverOptions || {}
    );
    const ringReader = options.ringReader || ringReaderModule.createRingReader(
        Object.assign({ path: ringPath }, options.readerOptions || {})
    );

    let config = configModule.validateConfig(options.config || configModule.DEFAULT_CONFIG);
    let started = false;
    let stopped = false;
    let visible = false;
    let perspective = null;
    let awaitingFreshFrame = false;
    let baselineSequence = null;
    let lastGoodSequence = null;
    let mguShown = false;
    let clusterFrameSent = false;
    let mguNeedsFreshFrame = false;
    let mguBaselineSequence = null;
    let clusterNeedsFreshFrame = false;
    let clusterBaselineSequence = null;
    let staleReported = false;
    let frameStatus = {
        ok: false,
        reason: 'missing',
        sequence: 0,
        ageMs: 0
    };

    function emitEvent(name, payload) {
        const source = payload || {};
        const event = Object.assign({}, source, {
            event: name,
            code: source.code || name
        });
        coordinator.emit('event', event);
    }

    function safeCall(target, method, arg) {
        if (!target || typeof target[method] !== 'function') return undefined;
        try {
            return target[method](arg);
        } catch (err) {
            return undefined;
        }
    }

    function hideDisplays() {
        safeCall(mgu, 'hide');
        safeCall(cluster, 'hide');
        mguShown = false;
        clusterFrameSent = false;
    }

    function currentSequence() {
        try {
            const result = ringReader.read(now());
            return result && result.ok ? result.sequence : null;
        } catch (err) {
            return null;
        }
    }

    function receiverReady() {
        if (!receiver || typeof receiver.snapshot !== 'function') return true;
        const snap = receiver.snapshot();
        return !!(snap && snap.ready);
    }

    function mguReady() {
        if (!mgu || typeof mgu.snapshot !== 'function') return true;
        const snap = mgu.snapshot();
        return !!(snap && snap.ready);
    }

    function clusterReady() {
        if (!cluster || typeof cluster.snapshot !== 'function') return true;
        const snap = cluster.snapshot();
        return !!(snap && snap.ready);
    }

    function freshEnough(needsFresh, baseline, frame) {
        return !needsFresh || baseline === null || frame.sequence !== baseline;
    }

    function showMguIfReady(frame) {
        if (!config.mgu.enabled || mguShown || !mguReady()) return false;
        if (!freshEnough(mguNeedsFreshFrame, mguBaselineSequence, frame)) return false;
        safeCall(mgu, 'configure', config.mgu);
        safeCall(mgu, 'show', config.mgu);
        mguShown = true;
        mguNeedsFreshFrame = false;
        mguBaselineSequence = null;
        return true;
    }

    function sendClusterIfReady(frame) {
        if (!config.cluster.enabled || !clusterReady()) return false;
        if (!freshEnough(clusterNeedsFreshFrame, clusterBaselineSequence, frame)) return false;
        const atlas = i420.planarToAtlas(frame.frame);
        if (!cluster.sendFrame(atlas, frame.sequence)) return false;
        clusterFrameSent = true;
        clusterNeedsFreshFrame = false;
        clusterBaselineSequence = null;
        return true;
    }

    function markMguFreshWait() {
        mguShown = false;
        mguNeedsFreshFrame = true;
        mguBaselineSequence = currentSequence();
    }

    function markClusterFreshWait() {
        clusterFrameSent = false;
        clusterNeedsFreshFrame = true;
        clusterBaselineSequence = currentSequence();
    }

    function attachEvents() {
        if (mgu && typeof mgu.on === 'function') {
            mgu.on('unavailable', function (event) {
                markMguFreshWait();
                safeCall(mgu, 'hide');
                emitEvent('mgu_unavailable', event || {});
            });
            mgu.on('ready', function () {
                mguShown = false;
                if (!config.mgu.enabled || !visible) return;
                markMguFreshWait();
                safeCall(mgu, 'hide');
                safeCall(mgu, 'configure', config.mgu);
            });
        }
        if (cluster && typeof cluster.on === 'function') {
            cluster.on('unavailable', function (event) {
                markClusterFreshWait();
                safeCall(cluster, 'hide');
                const code = event && event.code === 'cluster_no_slot' ?
                    'cluster_no_slot' : 'cluster_unavailable';
                emitEvent(code, event || {});
            });
            cluster.on('ready', function () {
                clusterFrameSent = false;
                if (!config.cluster.enabled) return;
                markClusterFreshWait();
                safeCall(cluster, 'configure', config.cluster);
                if (visible) safeCall(cluster, 'show', config.cluster);
            });
        }
        if (receiver && typeof receiver.on === 'function') {
            receiver.on('unavailable', function (event) {
                if (visible) {
                    hideDisplays();
                    awaitingFreshFrame = true;
                    baselineSequence = currentSequence();
                }
                emitEvent('receiver_unavailable', event || {});
            });
            receiver.on('ready', function () {
                if (visible) {
                    awaitingFreshFrame = true;
                    baselineSequence = currentSequence();
                }
            });
        }
    }

    function applyConfig(previous) {
        const enabled = !!(config.mgu.enabled || config.cluster.enabled);
        if (started && config.mgu.enabled && !previous.mgu.enabled) {
            safeCall(mgu, 'connect');
        }
        if (started && config.cluster.enabled && !previous.cluster.enabled) {
            safeCall(cluster, 'connect');
        }
        if (config.mgu.enabled) {
            if (started) safeCall(mgu, 'configure', config.mgu);
        } else {
            safeCall(mgu, 'hide');
        }
        if (config.cluster.enabled) {
            if (started) safeCall(cluster, 'configure', config.cluster);
        } else {
            safeCall(cluster, 'hide');
        }

        if (!enabled) {
            visible = false;
            perspective = null;
            awaitingFreshFrame = false;
            baselineSequence = null;
            mguShown = false;
            clusterFrameSent = false;
            mguNeedsFreshFrame = false;
            mguBaselineSequence = null;
            clusterNeedsFreshFrame = false;
            clusterBaselineSequence = null;
            staleReported = false;
            safeCall(mgu, 'hide');
            safeCall(cluster, 'hide');
            safeCall(receiver, 'stop');
            return;
        }

        safeCall(receiver, 'start');
        if (visible) {
            hideDisplays();
            awaitingFreshFrame = true;
            baselineSequence = currentSequence();
        }
    }

    attachEvents();

    coordinator.start = function () {
        if (started || stopped) return coordinator.status();
        started = true;
        if (config.mgu.enabled) safeCall(mgu, 'connect');
        if (config.cluster.enabled) safeCall(cluster, 'connect');
        if (config.mgu.enabled || config.cluster.enabled) {
            safeCall(receiver, 'start');
        } else {
            safeCall(receiver, 'stop');
        }
        return coordinator.status();
    };

    coordinator.configure = function (patch) {
        const previous = cloneConfig(config);
        const next = configModule.updateConfig(config, patch || {});
        config = configModule.validateConfig(next);
        applyConfig(previous);
        return coordinator.status();
    };

    coordinator.show = function (nextPerspective) {
        if (nextPerspective !== 3 && nextPerspective !== 4) {
            throw bridgeError('invalid_perspective', 'perspective must be 3 or 4');
        }
        if (!config.mgu.enabled && !config.cluster.enabled) {
            throw bridgeError('not_ready', 'no enabled display');
        }
        if (!receiverReady()) {
            throw bridgeError('not_ready', 'receiver not ready');
        }
        if (visible && perspective === nextPerspective) {
            return coordinator.status();
        }

        visible = true;
        perspective = nextPerspective;
        awaitingFreshFrame = true;
        mguShown = false;
        clusterFrameSent = false;
        mguNeedsFreshFrame = false;
        mguBaselineSequence = null;
        clusterNeedsFreshFrame = false;
        clusterBaselineSequence = null;
        staleReported = false;

        if (config.mgu.enabled) {
            safeCall(mgu, 'hide');
            safeCall(mgu, 'configure', config.mgu);
        }
        if (config.cluster.enabled) {
            safeCall(cluster, 'hide');
            safeCall(cluster, 'show', config.cluster);
        }
        baselineSequence = currentSequence();
        return coordinator.status();
    };

    coordinator.hide = function () {
        if (!visible && perspective === null) return coordinator.status();
        visible = false;
        perspective = null;
        awaitingFreshFrame = false;
        baselineSequence = null;
        staleReported = false;
        hideDisplays();
        return coordinator.status();
    };

    coordinator.tick = function (nowMs) {
        const at = nowMs === undefined ? now() : nowMs;
        let frame;
        try {
            frame = ringReader.read(at);
        } catch (err) {
            frame = {
                ok: false,
                reason: 'io_error',
                sequence: 0,
                ageMs: 0,
                frame: null
            };
        }
        frameStatus = {
            ok: !!(frame && frame.ok),
            reason: frame && frame.reason ? frame.reason : null,
            sequence: frame && frame.sequence ? frame.sequence : 0,
            ageMs: frame && frame.ageMs ? frame.ageMs : 0
        };

        if (!frameStatus.ok) {
            const bad = frameStatus.reason === 'stale' ||
                frameStatus.reason === 'io_error' ||
                (frameStatus.reason && frameStatus.reason.indexOf('bad_') === 0);
            if (visible && bad) {
                hideDisplays();
                awaitingFreshFrame = true;
                baselineSequence = null;
                if (!staleReported) {
                    staleReported = true;
                    emitEvent('frame_stale', {
                        reason: frameStatus.reason,
                        sequence: frameStatus.sequence,
                        ageMs: frameStatus.ageMs
                    });
                }
            }
            return coordinator.status();
        }

        if (staleReported) {
            staleReported = false;
            emitEvent('video_restored', {
                sequence: frame.sequence,
                ageMs: frame.ageMs
            });
        }

        if (!visible) {
            lastGoodSequence = frame.sequence;
            return coordinator.status();
        }

        if (awaitingFreshFrame) {
            if (baselineSequence !== null && frame.sequence === baselineSequence) {
                return coordinator.status();
            }
            lastGoodSequence = frame.sequence;
            showMguIfReady(frame);
            sendClusterIfReady(frame);
            const pendingMgu = config.mgu.enabled && mguReady() && !mguShown &&
                freshEnough(mguNeedsFreshFrame, mguBaselineSequence, frame);
            const pendingCluster = config.cluster.enabled && clusterReady() && !clusterFrameSent &&
                freshEnough(clusterNeedsFreshFrame, clusterBaselineSequence, frame);
            awaitingFreshFrame = !!(pendingMgu || pendingCluster);
            return coordinator.status();
        }

        if (lastGoodSequence !== null && frame.sequence === lastGoodSequence) {
            return coordinator.status();
        }
        lastGoodSequence = frame.sequence;

        showMguIfReady(frame);
        sendClusterIfReady(frame);
        return coordinator.status();
    };

    coordinator.stop = function () {
        if (stopped) return coordinator.status();
        stopped = true;
        visible = false;
        perspective = null;
        awaitingFreshFrame = false;
        hideDisplays();
        safeCall(receiver, 'stop');
        if (ringReader && typeof ringReader.close === 'function') ringReader.close();
        safeCall(mgu, 'close');
        safeCall(cluster, 'close');
        return coordinator.status();
    };

    coordinator.status = function () {
        return {
            config: cloneConfig(config),
            visible: visible,
            perspective: perspective,
            awaitingFreshFrame: awaitingFreshFrame ||
                (config.mgu.enabled && mguReady() && mguNeedsFreshFrame) ||
                (config.cluster.enabled && clusterReady() && clusterNeedsFreshFrame),
            receiver: receiver && typeof receiver.snapshot === 'function' ?
                receiver.snapshot() : null,
            mgu: mgu && typeof mgu.snapshot === 'function' ? mgu.snapshot() : null,
            cluster: cluster && typeof cluster.snapshot === 'function' ?
                cluster.snapshot() : null,
            frame: Object.assign({}, frameStatus)
        };
    };

    return coordinator;
}

module.exports = {
    createDisplayCoordinator: createDisplayCoordinator
};
