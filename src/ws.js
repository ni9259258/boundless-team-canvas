'use strict';
// 手写 RFC6455 WebSocket 服务端：握手、文本/二进制帧、分片、ping/pong、close。零依赖。
const crypto = require('crypto');
const { EventEmitter } = require('events');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_PAYLOAD = 64 * 1024 * 1024; // 单条消息上限 64MB

const OP = { CONTINUATION: 0, TEXT: 1, BINARY: 2, CLOSE: 8, PING: 9, PONG: 10 };

function acceptKey(key) {
  return crypto.createHash('sha1').update(key + GUID).digest('base64');
}

// 编码一帧；mask=true 时按客户端规范加掩码（测试客户端复用）
function encodeFrame(opcode, payload, mask = false) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload == null ? '' : String(payload), 'utf8');
  const len = data.length;
  let headerLen = 2;
  if (len >= 65536) headerLen += 8;
  else if (len >= 126) headerLen += 2;
  if (mask) headerLen += 4;
  const frame = Buffer.alloc(headerLen + len);
  frame[0] = 0x80 | opcode; // FIN + opcode（发送不分片）
  let pos = 2;
  const maskBit = mask ? 0x80 : 0;
  if (len < 126) {
    frame[1] = maskBit | len;
  } else if (len < 65536) {
    frame[1] = maskBit | 126;
    frame.writeUInt16BE(len, pos);
    pos += 2;
  } else {
    frame[1] = maskBit | 127;
    frame.writeBigUInt64BE(BigInt(len), pos);
    pos += 8;
  }
  if (mask) {
    const key = crypto.randomBytes(4);
    key.copy(frame, pos);
    pos += 4;
    for (let i = 0; i < len; i++) frame[pos + i] = data[i] ^ key[i & 3];
  } else {
    data.copy(frame, pos);
  }
  return frame;
}

// 帧解析器：喂 Buffer，回调完整帧 {fin, opcode, payload}；处理掩码与长度扩展
class FrameParser {
  constructor(onFrame, onError) {
    this.buf = Buffer.alloc(0);
    this.onFrame = onFrame;
    this.onError = onError || (() => {});
  }
  push(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    for (;;) {
      const frame = this._tryParse();
      if (!frame) return;
      this.onFrame(frame);
    }
  }
  _tryParse() {
    const buf = this.buf;
    if (buf.length < 2) return null;
    const fin = (buf[0] & 0x80) !== 0;
    const opcode = buf[0] & 0x0f;
    const masked = (buf[1] & 0x80) !== 0;
    let len = buf[1] & 0x7f;
    let pos = 2;
    if (len === 126) {
      if (buf.length < pos + 2) return null;
      len = buf.readUInt16BE(pos);
      pos += 2;
    } else if (len === 127) {
      if (buf.length < pos + 8) return null;
      const big = buf.readBigUInt64BE(pos);
      if (big > BigInt(MAX_PAYLOAD)) {
        this.onError(new Error('消息过大'));
        this.buf = Buffer.alloc(0);
        return null;
      }
      len = Number(big);
      pos += 8;
    }
    let maskKey = null;
    if (masked) {
      if (buf.length < pos + 4) return null;
      maskKey = buf.subarray(pos, pos + 4);
      pos += 4;
    }
    if (buf.length < pos + len) return null;
    let payload = buf.subarray(pos, pos + len);
    if (masked) {
      const unmasked = Buffer.alloc(len);
      for (let i = 0; i < len; i++) unmasked[i] = payload[i] ^ maskKey[i & 3];
      payload = unmasked;
    } else {
      payload = Buffer.from(payload);
    }
    this.buf = buf.subarray(pos + len);
    return { fin, opcode, payload };
  }
}

// 一条 WS 连接：事件 message(data, isBinary) / ping / pong / close / error
class Connection extends EventEmitter {
  constructor(socket, { maskSend = false } = {}) {
    super();
    this.socket = socket;
    this.maskSend = maskSend;
    this.closed = false;
    this._closeSent = false;
    this._fragOpcode = -1;
    this._fragChunks = [];
    this._fragSize = 0;
    this.lastPongAt = Date.now();
    this.parser = new FrameParser(
      (frame) => this._onFrame(frame),
      () => this.close(1009, '消息过大')
    );
    socket.on('data', (chunk) => {
      try {
        this.parser.push(chunk);
      } catch (err) {
        if (this.listenerCount('error')) this.emit('error', err);
        this.terminate();
      }
    });
    socket.on('error', (err) => {
      if (this.listenerCount('error')) this.emit('error', err);
      this._emitClose(1006, '');
    });
    socket.on('close', () => this._emitClose(1006, ''));
    socket.setNoDelay(true);
  }
  feed(chunk) {
    if (chunk && chunk.length) this.parser.push(chunk);
  }
  _onFrame({ fin, opcode, payload }) {
    switch (opcode) {
      case OP.PING:
        this._sendFrame(OP.PONG, payload);
        this.emit('ping', payload);
        return;
      case OP.PONG:
        this.lastPongAt = Date.now();
        this.emit('pong', payload);
        return;
      case OP.CLOSE: {
        let code = 1005;
        let reason = '';
        if (payload.length >= 2) {
          code = payload.readUInt16BE(0);
          reason = payload.subarray(2).toString('utf8');
        }
        if (!this._closeSent) this._sendFrame(OP.CLOSE, payload);
        this._closeSent = true;
        try { this.socket.end(); } catch (_) {}
        this._emitClose(code, reason);
        return;
      }
      case OP.TEXT:
      case OP.BINARY:
        if (fin) {
          this._deliver(opcode, payload);
        } else {
          this._fragOpcode = opcode;
          this._fragChunks = [payload];
          this._fragSize = payload.length;
        }
        return;
      case OP.CONTINUATION:
        if (this._fragOpcode < 0) return;
        this._fragChunks.push(payload);
        this._fragSize += payload.length;
        if (this._fragSize > MAX_PAYLOAD) {
          this.close(1009, '消息过大');
          return;
        }
        if (fin) {
          const full = Buffer.concat(this._fragChunks);
          const op = this._fragOpcode;
          this._fragOpcode = -1;
          this._fragChunks = [];
          this._fragSize = 0;
          this._deliver(op, full);
        }
        return;
      default:
        this.close(1002, '协议错误');
    }
  }
  _deliver(opcode, payload) {
    if (opcode === OP.TEXT) this.emit('message', payload.toString('utf8'), false);
    else this.emit('message', payload, true);
  }
  _emitClose(code, reason) {
    if (this.closed) return;
    this.closed = true;
    this.emit('close', code, reason);
  }
  _sendFrame(opcode, payload) {
    if (this.socket.destroyed || !this.socket.writable) return false;
    try {
      this.socket.write(encodeFrame(opcode, payload, this.maskSend));
      return true;
    } catch (_) {
      return false;
    }
  }
  send(data) {
    if (Buffer.isBuffer(data)) return this._sendFrame(OP.BINARY, data);
    return this._sendFrame(OP.TEXT, String(data));
  }
  ping(data) {
    return this._sendFrame(OP.PING, data == null ? Buffer.alloc(0) : data);
  }
  close(code = 1000, reason = '') {
    if (this.closed) return;
    if (!this._closeSent) {
      const reasonBuf = Buffer.from(reason, 'utf8').subarray(0, 123);
      const payload = Buffer.alloc(2 + reasonBuf.length);
      payload.writeUInt16BE(code, 0);
      reasonBuf.copy(payload, 2);
      this._sendFrame(OP.CLOSE, payload);
      this._closeSent = true;
    }
    try { this.socket.end(); } catch (_) {}
    // 对端不回 close 时兜底销毁，避免连接悬挂
    const t = setTimeout(() => this.terminate(), 1000);
    if (t.unref) t.unref();
  }
  terminate() {
    try { this.socket.destroy(); } catch (_) {}
    this._emitClose(1006, '');
  }
}

// HTTP upgrade 握手；成功回调 onConnection(conn)，失败返回 false
function handleUpgrade(req, socket, head, onConnection) {
  const upgrade = String(req.headers.upgrade || '').toLowerCase();
  const key = req.headers['sec-websocket-key'];
  if (upgrade !== 'websocket' || !key) {
    socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return false;
  }
  const lines = [
    'HTTP/1.1 101 Switching Protocols',
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Accept: ${acceptKey(key)}`,
    '',
    '',
  ];
  socket.write(lines.join('\r\n'));
  const conn = new Connection(socket);
  onConnection(conn, req);
  if (head && head.length) conn.feed(head);
  return true;
}

module.exports = { handleUpgrade, Connection, FrameParser, encodeFrame, acceptKey, OP };
