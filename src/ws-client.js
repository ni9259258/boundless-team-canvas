'use strict';
// 测试用 WebSocket 客户端（手写 RFC6455，发送帧带掩码）。
// 支持 connect/send/onmessage/close，同时也是 EventEmitter（open/message/close/error）。
const net = require('net');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { Connection, acceptKey } = require('./ws');

class WSClient extends EventEmitter {
  constructor() {
    super();
    this.conn = null;
    this.onmessage = null;
    this.onopen = null;
    this.onclose = null;
    this.onerror = null;
  }

  // url 形如 ws://127.0.0.1:52777/ ；返回 Promise<WSClient>
  static connect(url) {
    const client = new WSClient();
    return client.connect(url).then(() => client);
  }

  connect(url) {
    return new Promise((resolve, reject) => {
      const u = new URL(url);
      const port = Number(u.port) || 80;
      const host = u.hostname;
      const path = (u.pathname || '/') + (u.search || '');
      const key = crypto.randomBytes(16).toString('base64');
      const socket = net.connect(port, host);
      let settled = false;
      let buf = Buffer.alloc(0);
      const fail = (err) => {
        if (settled) return;
        settled = true;
        try { socket.destroy(); } catch (_) {}
        reject(err);
      };
      socket.once('error', fail);
      socket.on('connect', () => {
        socket.write(
          [
            `GET ${path} HTTP/1.1`,
            `Host: ${u.host}`,
            'Upgrade: websocket',
            'Connection: Upgrade',
            `Sec-WebSocket-Key: ${key}`,
            'Sec-WebSocket-Version: 13',
            '',
            '',
          ].join('\r\n')
        );
      });
      const onData = (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        const idx = buf.indexOf('\r\n\r\n');
        if (idx < 0) {
          if (buf.length > 16384) fail(new Error('握手响应过大'));
          return;
        }
        const headerText = buf.subarray(0, idx).toString('utf8');
        const rest = buf.subarray(idx + 4);
        socket.removeListener('data', onData);
        socket.removeListener('error', fail);
        if (!/^HTTP\/1\.1 101/.test(headerText)) {
          fail(new Error(`握手失败：${headerText.split('\r\n')[0]}`));
          return;
        }
        const m = headerText.match(/sec-websocket-accept:\s*(\S+)/i);
        if (!m || m[1] !== acceptKey(key)) {
          fail(new Error('握手校验失败'));
          return;
        }
        settled = true;
        const conn = new Connection(socket, { maskSend: true });
        this.conn = conn;
        conn.on('message', (data, isBinary) => {
          this.emit('message', data, isBinary);
          if (this.onmessage) this.onmessage(data, isBinary);
        });
        conn.on('close', (code, reason) => {
          this.emit('close', code, reason);
          if (this.onclose) this.onclose(code, reason);
        });
        conn.on('error', (err) => {
          if (this.listenerCount('error')) this.emit('error', err);
          if (this.onerror) this.onerror(err);
        });
        conn.on('pong', (data) => this.emit('pong', data));
        if (rest.length) conn.feed(rest);
        this.emit('open');
        if (this.onopen) this.onopen();
        resolve(this);
      };
      socket.on('data', onData);
    });
  }

  // 发送文本；传对象自动 JSON 序列化
  send(data) {
    if (!this.conn) throw new Error('尚未连接');
    return this.conn.send(typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data));
  }
  ping(data) {
    if (this.conn) this.conn.ping(data);
  }
  close(code, reason) {
    if (this.conn) this.conn.close(code, reason);
  }
  terminate() {
    if (this.conn) this.conn.terminate();
  }
  get closed() {
    return !this.conn || this.conn.closed;
  }
}

module.exports = { WSClient, connect: (url) => WSClient.connect(url) };
