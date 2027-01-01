/* 自动保存调度器：去抖、串行排队、失败保留待重试、取消后忽略过期回调。
 * 同时支持浏览器（window.MoyanAutosave）与 Node（require）以便单元测试。 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.MoyanAutosave = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function createAutosaver(options) {
    const opts = options || {};
    const delay = Math.max(0, Number(opts.delay) || 0);
    const save = opts.save;
    const onSuccess = opts.onSuccess || function () {};
    const onError = opts.onError || function () {};
    if (typeof save !== 'function') throw new TypeError('createAutosaver 需要 save 函数');

    let timer = null;
    let inflight = null;
    let pending = false;
    let lastSnapshot = null;
    let version = 0;

    function clearTimer() {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    }

    // 立即执行一次保存。若已有保存在途，则标记 pending，等它结束后自动补一次最新的保存。
    function run() {
      clearTimer();
      if (inflight) {
        pending = true;
        return inflight;
      }
      if (lastSnapshot === null) return Promise.resolve();

      const snapshot = lastSnapshot;
      lastSnapshot = null;
      const myVersion = version;

      inflight = Promise.resolve()
        .then(function () {
          return save(snapshot);
        })
        .then(
          function (result) {
            if (myVersion === version) onSuccess(snapshot, result);
          },
          function (err) {
            if (myVersion === version) {
              // 失败时保留待保存内容，下一次触发会自动重试
              if (lastSnapshot === null) lastSnapshot = snapshot;
              onError(err, snapshot);
            }
          }
        )
        .then(function () {
          inflight = null;
          if (pending) {
            pending = false;
            if (lastSnapshot !== null) return run();
          }
          return undefined;
        });

      return inflight;
    }

    function schedule(snapshot) {
      lastSnapshot = snapshot;
      clearTimer();
      timer = setTimeout(function () {
        timer = null;
        run();
      }, delay);
    }

    function flush() {
      return run();
    }

    function cancel() {
      version += 1;
      clearTimer();
      pending = false;
      lastSnapshot = null;
    }

    function hasPending() {
      return timer !== null || pending || lastSnapshot !== null || inflight !== null;
    }

    return { schedule: schedule, flush: flush, cancel: cancel, hasPending: hasPending };
  }

  return { createAutosaver: createAutosaver };
});
