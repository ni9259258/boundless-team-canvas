'use strict';
// store-only zip 写入（不压缩，原文件打包导出用），CRC32 自行实现，零依赖。
const fs = require('fs');

// CRC32 查表
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf, crc = 0) {
  let c = crc ^ 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

// DOS 时间格式
function dosDateTime(date = new Date()) {
  const year = Math.max(1980, date.getFullYear());
  const dosDate =
    ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const dosTime =
    (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  return { dosDate, dosTime };
}

// 流式计算文件 CRC 与大小（大文件不进内存）
function fileCrcAndSize(filePath) {
  return new Promise((resolve, reject) => {
    let crc = 0;
    let size = 0;
    const rs = fs.createReadStream(filePath);
    rs.on('data', (chunk) => {
      crc = crc32(chunk, crc);
      size += chunk.length;
    });
    rs.on('end', () => resolve({ crc, size }));
    rs.on('error', reject);
  });
}

function writeAll(stream, buf) {
  return new Promise((resolve, reject) => {
    if (stream.destroyed || stream.writableEnded) return reject(new Error('stream closed'));
    const onError = (err) => { cleanup(); reject(err); };
    const onClose = () => { cleanup(); reject(new Error('stream closed')); };
    const cleanup = () => {
      stream.removeListener('error', onError);
      stream.removeListener('close', onClose);
    };
    stream.once('error', onError);
    stream.once('close', onClose);
    stream.write(buf, (err) => { cleanup(); err ? reject(err) : resolve(); });
  });
}

function pipeFile(stream, filePath) {
  // pipeline：目标断开（客户端取消导出）时源文件流立即 destroy，句柄释放
  const { pipeline } = require('stream');
  return new Promise((resolve, reject) => {
    const rs = fs.createReadStream(filePath);
    pipeline(rs, stream, { end: false }, (err) => (err ? reject(err) : resolve()));
  });
}

// 把 entries 写成 store-only zip 流到 stream（不结束 stream，由调用方 end）
// entries: [{name, data?: Buffer|string, filePath?: string, date?: Date}]
async function writeZip(stream, entries) {
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/\\/g, '/'), 'utf8');
    let crc;
    let size;
    let dataBuf = null;
    if (entry.filePath) {
      ({ crc, size } = await fileCrcAndSize(entry.filePath));
    } else {
      dataBuf = Buffer.isBuffer(entry.data)
        ? entry.data
        : Buffer.from(entry.data == null ? '' : String(entry.data), 'utf8');
      crc = crc32(dataBuf);
      size = dataBuf.length;
    }
    const { dosDate, dosTime } = dosDateTime(entry.date || new Date());
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); // local file header 签名
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // flag: 文件名 UTF-8
    local.writeUInt16LE(0, 8); // method: store
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(size, 18); // compressed size
    local.writeUInt32LE(size, 22); // uncompressed size
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28); // extra length
    await writeAll(stream, local);
    await writeAll(stream, nameBuf);
    if (entry.filePath) await pipeFile(stream, entry.filePath);
    else if (dataBuf.length) await writeAll(stream, dataBuf);
    central.push({ nameBuf, crc, size, dosDate, dosTime, offset });
    offset += 30 + nameBuf.length + size;
  }
  const centralStart = offset;
  for (const c of central) {
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0); // central directory 签名
    head.writeUInt16LE(20, 4); // version made by
    head.writeUInt16LE(20, 6); // version needed
    head.writeUInt16LE(0x0800, 8); // flag: UTF-8
    head.writeUInt16LE(0, 10); // store
    head.writeUInt16LE(c.dosTime, 12);
    head.writeUInt16LE(c.dosDate, 14);
    head.writeUInt32LE(c.crc, 16);
    head.writeUInt32LE(c.size, 20);
    head.writeUInt32LE(c.size, 24);
    head.writeUInt16LE(c.nameBuf.length, 28);
    // extra/comment/disk/attrs 均为 0（Buffer.alloc 已清零）
    head.writeUInt32LE(c.offset, 42);
    await writeAll(stream, head);
    await writeAll(stream, c.nameBuf);
    offset += 46 + c.nameBuf.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); // end of central directory 签名
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(offset - centralStart, 12);
  end.writeUInt32LE(centralStart, 16);
  await writeAll(stream, end);
  return offset + 22;
}

// 小数据直接生成 Buffer（测试/小导出用）
async function zipBuffer(entries) {
  const chunks = [];
  const { Writable } = require('stream');
  const sink = new Writable({
    write(chunk, _enc, cb) {
      chunks.push(chunk);
      cb();
    },
  });
  await writeZip(sink, entries);
  return Buffer.concat(chunks);
}

module.exports = { crc32, writeZip, zipBuffer };
