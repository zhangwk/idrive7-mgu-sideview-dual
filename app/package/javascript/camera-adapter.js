'use strict';

function CameraError(code, message) {
    Error.call(this, message);
    this.name = 'CameraError';
    this.code = code;
    this.message = message;
}
CameraError.prototype = Object.create(Error.prototype);
CameraError.prototype.constructor = CameraError;

function isPromise(value) {
    return value && typeof value.then === 'function';
}

function createCameraAdapter(proxy, options) {
    const opts = options || {};
    const defaultTimeout = opts.timeoutMs || 4000;
    const schedule = opts.setTimeout || setTimeout;
    const cancel = opts.clearTimeout || clearTimeout;

    function invoke(method, arg, timeoutMs) {
        return new Promise(function (resolve, reject) {
            if (!proxy || typeof proxy[method] !== 'function') {
                reject(new CameraError('camera_unavailable', 'ICAM2Proxy.' + method + ' unavailable'));
                return;
            }
            let settled = false;
            let timer = null;
            function finish(err, value) {
                if (settled) return;
                settled = true;
                if (timer !== null) cancel(timer);
                if (err) {
                    reject(err instanceof CameraError ? err :
                        new CameraError('camera_call_failed', err.message || String(err)));
                } else {
                    resolve(value);
                }
            }
            timer = schedule(function () {
                finish(new CameraError('camera_timeout', method + ' timed out'));
            }, timeoutMs || defaultTimeout);
            try {
                const result = proxy[method].length >= 2 ?
                    proxy[method](arg, function (err, value) {
                        if (err) finish(err);
                        else finish(null, value);
                    }) :
                    proxy[method](arg);
                if (isPromise(result)) {
                    result.then(function (value) { finish(null, value); }, function (err) { finish(err); });
                } else if (result !== undefined) {
                    finish(null, result);
                }
            } catch (err) {
                finish(err);
            }
        });
    }

    function cookieOf(result) {
        const cookie = result && typeof result === 'object' ? result.cookie : result;
        if (typeof cookie !== 'number' || !isFinite(cookie) || Math.floor(cookie) !== cookie ||
            cookie < 0 || cookie > 0xffffffff) {
            throw new CameraError('invalid_cookie', 'ICAM2Proxy returned an invalid cookie');
        }
        return cookie;
    }

    return {
        attach: function (timeoutMs) {
            return invoke('clientAttach', { type: 'CLIENT_INDIRECT' }, timeoutMs).then(cookieOf);
        },
        changeState: function (cookie, desiredState, timeoutMs) {
            return invoke('changeState', { cookie: cookie, desiredState: desiredState }, timeoutMs);
        },
        detach: function (cookie, timeoutMs) {
            return invoke('clientDetach', { cookie: cookie }, timeoutMs);
        }
    };
}

module.exports = { CameraError: CameraError, createCameraAdapter: createCameraAdapter };
