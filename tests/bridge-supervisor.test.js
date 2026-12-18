'use strict';
const assert = require('assert');
const EventEmitter = require('events').EventEmitter;
const supervisorModule = require('../app/package/javascript/bridge-supervisor');

function createScheduler() {
    let nextId = 1;
    const timers = {};
    return {
        setTimeout: function (fn, ms) {
            const id = nextId++;
            timers[id] = { fn: fn, ms: ms, active: true };
            return id;
        },
        clearTimeout: function (id) {
            if (timers[id]) timers[id].active = false;
        },
        run: function (id) {
            const timer = timers[id];
            if (!timer || !timer.active) throw new Error('timer is not active: ' + id);
            timer.active = false;
            timer.fn();
        },
        active: function () {
            return Object.keys(timers).filter(function (id) {
                return timers[id].active;
            }).map(function (id) {
                return { id: Number(id), ms: timers[id].ms };
            });
        }
    };
}

function createChild(pid) {
    const child = new EventEmitter();
    child.pid = pid;
    child.kills = [];
    child.kill = function (signal) {
        child.kills.push(signal);
        return true;
    };
    return child;
}

module.exports = async function run() {
    const scheduler = createScheduler();
    const children = [];
    const spawns = [];
    let nextPid = 100;
    const supervisor = supervisorModule.createBridgeSupervisor({
        bridgeScript: '/var/opt/sideview-dual-tool/current/bridge/main.js',
        paths: {
            controlSocket: '/tmp/sideview-dual-test-data/control.sock',
            receiverSocket: '/dev/shm/sideview-dual/ctl.sock',
            ringPath: '/dev/shm/mgu-video-sideview-dual',
            clusterSocket: '/dev/shm/cluster-render/render.sock',
            dataDir: '/tmp/sideview-dual-test-data',
            pollMs: 75,
            mguSocket: '/run/mgu-render/render.sock'
        },
        env: { EXISTING: 'keep' },
        spawn: function (command, args, options) {
            nextPid += 1;
            const child = createChild(nextPid);
            children.push(child);
            spawns.push({ command: command, args: args, options: options });
            return child;
        },
        setTimeout: scheduler.setTimeout,
        clearTimeout: scheduler.clearTimeout
    });

    supervisor.start();
    supervisor.start();
    assert.strictEqual(spawns.length, 1);
    assert.strictEqual(spawns[0].command, process.execPath);
    assert.deepStrictEqual(spawns[0].args, ['/var/opt/sideview-dual-tool/current/bridge/main.js']);
    assert.strictEqual(spawns[0].options.stdio, 'ignore');
    const env = spawns[0].options.env;
    assert.strictEqual(env.EXISTING, 'keep');
    assert.strictEqual(env.SIDEDUAL_CONTROL_SOCKET, '/tmp/sideview-dual-test-data/control.sock');
    assert.strictEqual(env.SIDEDUAL_RECEIVER_SOCKET, '/dev/shm/sideview-dual/ctl.sock');
    assert.strictEqual(env.SIDEDUAL_RING_PATH, '/dev/shm/mgu-video-sideview-dual');
    assert.strictEqual(env.SIDEDUAL_CLUSTER_SOCKET, '/dev/shm/cluster-render/render.sock');
    assert.strictEqual(env.SIDEDUAL_DATA_DIR, '/tmp/sideview-dual-test-data');
    assert.strictEqual(env.SIDEDUAL_POLL_MS, '75');
    assert.strictEqual(env.MGU_RENDER_SOCKET, '/run/mgu-render/render.sock');

    let snap = supervisor.snapshot();
    assert.strictEqual(snap.started, true);
    assert.strictEqual(snap.running, true);
    assert.strictEqual(snap.pid, 101);
    assert.strictEqual(snap.spawnCount, 1);
    assert.strictEqual(snap.failures, 0);
    assert.strictEqual(snap.lastError, null);
    assert.strictEqual(snap.restartScheduled, false);

    const expectedDelays = [1000, 2000, 4000, 10000, 10000];
    for (let i = 0; i < expectedDelays.length; i += 1) {
        children[i].emit('exit', 1, null);
        snap = supervisor.snapshot();
        assert.strictEqual(snap.running, false);
        assert.strictEqual(snap.failures, i + 1);
        assert.strictEqual(snap.lastError, 'exit 1');
        assert.strictEqual(snap.restartScheduled, true);
        const timers = scheduler.active();
        assert.strictEqual(timers.length, 1);
        assert.strictEqual(timers[0].ms, expectedDelays[i]);
        scheduler.run(timers[0].id);
        assert.strictEqual(spawns.length, i + 2);
    }

    assert.strictEqual(supervisor.snapshot().spawnCount, 6);
    children[5].emit('error', new Error('spawn failed later'));
    snap = supervisor.snapshot();
    assert.strictEqual(snap.running, false);
    assert.strictEqual(snap.failures, 6);
    assert.strictEqual(snap.lastError, 'spawn failed later');
    assert.strictEqual(scheduler.active().length, 1);
    assert.strictEqual(scheduler.active()[0].ms, 10000);

    supervisor.stop();
    assert.strictEqual(supervisor.snapshot().started, false);
    assert.strictEqual(supervisor.snapshot().restartScheduled, false);
    assert.strictEqual(scheduler.active().length, 0);

    supervisor.start();
    assert.strictEqual(supervisor.snapshot().started, true);
    assert.strictEqual(supervisor.snapshot().failures, 0);
    assert.strictEqual(supervisor.snapshot().spawnCount, 7);
    const activeChild = children[6];
    supervisor.stop();
    assert.deepStrictEqual(activeChild.kills, ['SIGTERM']);
    assert.strictEqual(supervisor.snapshot().running, false);
};
