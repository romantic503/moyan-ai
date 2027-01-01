const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { createAutosaver } = require('../public/autosave.js');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('自动保存：连续输入只触发一次保存，且保存最后一次内容', async () => {
  const saved = [];
  const autosaver = createAutosaver({
    delay: 15,
    save: (s) => {
      saved.push(s);
      return Promise.resolve('ok');
    },
  });

  autosaver.schedule({ workId: 'w1', content: '第一版' });
  autosaver.schedule({ workId: 'w1', content: '第二版' });
  autosaver.schedule({ workId: 'w1', content: '第三版' });

  await sleep(45);
  assert.equal(saved.length, 1);
  assert.deepEqual(saved[0], { workId: 'w1', content: '第三版' });
});

test('边界修复：保存在途期间产生的新改动不会丢失，会在在途完成后自动补存', async () => {
  const calls = [];
  const gates = [];
  const successes = [];
  const autosaver = createAutosaver({
    delay: 10,
    save: (s) => {
      calls.push(s);
      const d = deferred();
      gates.push(d);
      return d.promise;
    },
    onSuccess: (s) => successes.push(s),
  });

  autosaver.schedule({ workId: 'w1', content: 'A' });
  await sleep(30);
  assert.equal(calls.length, 1, '第一版应已在途');

  // 在途期间继续输入：旧实现会直接 return 并丢掉这次保存
  autosaver.schedule({ workId: 'w1', content: 'B' });
  await sleep(30);
  assert.equal(calls.length, 1, '在途未完成前不应并发第二个请求');

  gates[0].resolve('ok');
  await sleep(15);
  assert.equal(calls.length, 2, '在途完成后应自动补存最新内容');
  assert.deepEqual(calls[1], { workId: 'w1', content: 'B' });

  gates[1].resolve('ok');
  await sleep(15);
  assert.deepEqual(successes, [
    { workId: 'w1', content: 'A' },
    { workId: 'w1', content: 'B' },
  ]);
  assert.equal(autosaver.hasPending(), false);
});

test('边界修复：在途期间多次修改，只会补存最新的一次，不堆积旧版本', async () => {
  const calls = [];
  const gates = [];
  const autosaver = createAutosaver({
    delay: 10,
    save: (s) => {
      calls.push(s);
      const d = deferred();
      gates.push(d);
      return d.promise;
    },
  });

  autosaver.schedule({ workId: 'w1', content: 'A' });
  await sleep(25);
  assert.equal(calls.length, 1);

  autosaver.schedule({ workId: 'w1', content: 'B' });
  await sleep(25); // 定时器触发，标记 pending
  autosaver.schedule({ workId: 'w1', content: 'C' });
  await sleep(25);

  gates[0].resolve('ok');
  await sleep(15);
  assert.equal(calls.length, 2, '只补存一次');
  assert.deepEqual(calls[1], { workId: 'w1', content: 'C' }, '补存的必须是最新内容');

  gates[1].resolve('ok');
  await sleep(10);
  assert.equal(calls.length, 2);
});

test('flush 会立即保存（不等去抖延时），并等待补存完成', async () => {
  const calls = [];
  const gates = [];
  const autosaver = createAutosaver({
    delay: 5000,
    save: (s) => {
      calls.push(s);
      const d = deferred();
      gates.push(d);
      return d.promise;
    },
  });

  autosaver.schedule({ workId: 'w1', content: '手动保存前的内容' });
  const p1 = autosaver.flush();
  await sleep(5);
  assert.equal(calls.length, 1, 'flush 应立即触发保存');

  autosaver.schedule({ workId: 'w1', content: '在途期间的新内容' });
  const p2 = autosaver.flush();
  gates[0].resolve('ok');
  await sleep(15);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], { workId: 'w1', content: '在途期间的新内容' });
  gates[1].resolve('ok');
  await Promise.all([p1, p2]);
  assert.equal(autosaver.hasPending(), false);
});

test('保存失败时保留待保存内容并通知错误，下一次 flush 可重试成功', async () => {
  let shouldFail = true;
  const calls = [];
  const errors = [];
  const successes = [];
  const autosaver = createAutosaver({
    delay: 10,
    save: (s) => {
      calls.push(s);
      return shouldFail ? Promise.reject(new Error('网络中断')) : Promise.resolve('ok');
    },
    onError: (err) => errors.push(err.message),
    onSuccess: (s) => successes.push(s),
  });

  autosaver.schedule({ workId: 'w1', content: '重要内容' });
  await autosaver.flush();

  assert.equal(calls.length, 1);
  assert.deepEqual(errors, ['网络中断']);
  assert.equal(successes.length, 0);
  assert.equal(autosaver.hasPending(), true, '失败后仍有未保存内容');

  shouldFail = false;
  await autosaver.flush();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], { workId: 'w1', content: '重要内容' }, '重试时必须还是同一份内容');
  assert.deepEqual(successes, [{ workId: 'w1', content: '重要内容' }]);
  assert.equal(autosaver.hasPending(), false);
});

test('cancel 会丢弃未触发的保存，并忽略在途请求的回调', async () => {
  const calls = [];
  const successes = [];
  const errors = [];
  const gates = [];
  const autosaver = createAutosaver({
    delay: 15,
    save: (s) => {
      calls.push(s);
      const d = deferred();
      gates.push(d);
      return d.promise;
    },
    onSuccess: (s) => successes.push(s),
    onError: (e) => errors.push(e),
  });

  // 1) 未触发的定时器被丢弃
  autosaver.schedule({ workId: 'w1', content: '未保存' });
  autosaver.cancel();
  await sleep(40);
  assert.equal(calls.length, 0);

  // 2) 在途请求被取消后，成功/失败回调都不再影响新作品
  autosaver.schedule({ workId: 'w1', content: '在途内容' });
  await sleep(35);
  assert.equal(calls.length, 1);
  autosaver.cancel();
  gates[0].resolve('ok');
  await sleep(15);
  assert.equal(successes.length, 0, '取消后不应再触发 onSuccess');
  assert.equal(autosaver.hasPending(), false);
});

test('前端接线检查：autosave.js 在 app.js 之前加载，且旧的跳过式实现已移除', () => {
  const root = path.join(__dirname, '..');
  const html = fs.readFileSync(path.join(root, 'public', 'index.html'), 'utf8');
  const appSrc = fs.readFileSync(path.join(root, 'public', 'app.js'), 'utf8');

  assert.ok(html.includes('src="autosave.js"'));
  assert.ok(html.includes('src="app.js"'));
  assert.ok(html.indexOf('src="autosave.js"') < html.indexOf('src="app.js"'), 'autosave.js 必须先于 app.js 加载');
  assert.ok(appSrc.includes('MoyanAutosave.createAutosaver'));
  assert.ok(!appSrc.includes('autosaveTimer'), '旧的在途保存期间直接跳过的实现应已移除');
  assert.ok(!appSrc.includes('if (!state.currentWorkId || state.saving) return'), '不应残留旧跳过逻辑');
});
