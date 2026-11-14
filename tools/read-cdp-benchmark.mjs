const port = Number(process.argv[2] ?? 9224);
const pageNeedle = process.argv[3] ?? 'avs-superscope-gpu-browser-benchmark';
const deadline = Date.now() + 120_000;
let pages = [];
while (Date.now() < deadline) {
  try {
    pages = await fetch(`http://127.0.0.1:${port}/json/list`).then(response => response.json());
    if (pages.length) break;
  } catch {}
  await delay(100);
}
const page = pages.find(entry => entry.type === 'page' && entry.url.includes(pageNeedle));
if (!page) throw new Error('Benchmark page did not appear on Chrome DevTools endpoint');
const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
let nextId = 0;
const pending = new Map();
socket.onmessage = event => {
  const message = JSON.parse(event.data);
  const callback = pending.get(message.id);
  if (callback) { pending.delete(message.id); callback(message); }
};
const command = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++nextId;
  pending.set(id, message => message.error ? reject(new Error(message.error.message)) : resolve(message.result));
  socket.send(JSON.stringify({ id, method, params }));
});
let text = '';
while (Date.now() < deadline) {
  const result = await command('Runtime.evaluate', {
    expression: `document.documentElement.dataset.done === 'true' ? document.querySelector('pre').textContent : ''`,
    returnByValue: true,
  });
  text = result.result.value;
  if (text) break;
  await delay(250);
}
if (!text) throw new Error('Timed out waiting for benchmark result');
console.log(text);
await command('Browser.close').catch(() => {});
socket.close();

function delay(milliseconds) { return new Promise(resolve => setTimeout(resolve, milliseconds)); }
