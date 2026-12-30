import test from 'node:test'
import assert from 'node:assert/strict'
import { intent, revision, dimensions } from '../core/intent.mjs'
test('中文数量、时长、画幅和包装偏好', () => {
  const x = intent('再剪十二条竖屏快剪，每条一分二十秒，标题“光的练习”，不要音乐')
  assert.deepEqual([x.n, x.pace, x.duration, x.title, x.music], [12, 'fast', 80, '光的练习', false])
  assert.deepEqual(dimensions(x, { width: 1920, height: 1080 }), [1080, 1920])
  assert.equal(intent('再剪几条不同感觉的').n, 3)
  assert.equal(intent('纯画面').caption, false)
  assert.equal(intent('剪 3 秒，标题“6秒之后”').duration, 3)
  assert.equal(revision('第八秒换一个近景').at, 8)
  assert.deepEqual([revision('第2秒到第4秒替换').at, revision('第2秒到第4秒替换').end], [2, 4])
  assert.equal(revision('音乐轻一点，保留现场声音').volume, 0.55)
})
