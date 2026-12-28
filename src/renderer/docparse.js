'use strict';
/* Boundless 文档卡解析：txt / docx / xlsx 自写最小解析，零依赖。
   docx/xlsx 本质是 zip+XML：zip 目录自读，deflate 用平台 DecompressionStream
   （Electron/Chromium 与 Node 20+ 都有），XML 用受限正则提取文本节点，
   所有文本由渲染层转义后才进 DOM，本模块只产出纯数据，绝不产出 HTML。
   上限防卡死：文件、解压总量、段落/行列/字符数都有帽子，超限截断并标记。 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BoundlessDoc = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const LIMITS = {
    fileBytes: 40 * 1024 * 1024,      // 超过只下载不预览
    entryBytes: 24 * 1024 * 1024,     // 单个 zip 条目解压上限
    totalBytes: 48 * 1024 * 1024,     // 全部条目解压总量上限
    textChars: 600000,                // 提取文本总字符上限
    blocks: 4000,                     // 段落/块上限
    rows: 2000, cols: 64,             // 表格行列上限（每表）
    sheets: 20,
    images: 24, imageBytes: 8 * 1024 * 1024,
  };

  function docTypeOf(name) {
    const n = String(name || '').toLowerCase();
    if (/\.txt$/.test(n)) return 'txt';
    if (/\.docx$/.test(n)) return 'docx';
    if (/\.xlsx$/.test(n)) return 'xlsx';
    return null;
  }

  /* ---------- zip 读取 ---------- */
  function findEocd(u8) {
    const min = Math.max(0, u8.length - 65557);
    for (let i = u8.length - 22; i >= min; i--) {
      if (u8[i] === 0x50 && u8[i + 1] === 0x4b && u8[i + 2] === 0x05 && u8[i + 3] === 0x06) return i;
    }
    return -1;
  }
  function zipEntries(u8) {
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const eocd = findEocd(u8);
    if (eocd < 0) throw new Error('不是有效的 Office 文档（zip 目录缺失）');
    const count = dv.getUint16(eocd + 10, true);
    let off = dv.getUint32(eocd + 16, true);
    const entries = new Map();
    for (let i = 0; i < count; i++) {
      if (off + 46 > u8.length || dv.getUint32(off, true) !== 0x02014b50) break;
      const method = dv.getUint16(off + 10, true);
      const compSize = dv.getUint32(off + 20, true);
      const rawSize = dv.getUint32(off + 24, true);
      const nameLen = dv.getUint16(off + 28, true);
      const extraLen = dv.getUint16(off + 30, true);
      const commentLen = dv.getUint16(off + 32, true);
      const localOff = dv.getUint32(off + 42, true);
      const name = new TextDecoder('utf-8').decode(u8.subarray(off + 46, off + 46 + nameLen));
      entries.set(name, { name, method, compSize, rawSize, localOff });
      off += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  }
  async function inflateRaw(bytes) {
    if (typeof DecompressionStream === 'undefined') throw new Error('当前环境不支持解压');
    const ds = new DecompressionStream('deflate-raw');
    const stream = new Blob([bytes]).stream().pipeThrough(ds);
    const buf = await new Response(stream).arrayBuffer();
    return new Uint8Array(buf);
  }
  async function readEntry(u8, entry, budget) {
    if (entry.rawSize > LIMITS.entryBytes) throw new Error('文档内部文件过大，已停止预览');
    budget.total += entry.rawSize;
    if (budget.total > LIMITS.totalBytes) throw new Error('文档解压后过大，已停止预览');
    const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const off = entry.localOff;
    if (off + 30 > u8.length || dv.getUint32(off, true) !== 0x04034b50) throw new Error('文档结构损坏');
    const nameLen = dv.getUint16(off + 26, true);
    const extraLen = dv.getUint16(off + 28, true);
    const dataOff = off + 30 + nameLen + extraLen;
    const comp = u8.subarray(dataOff, dataOff + entry.compSize);
    if (entry.method === 0) return comp.slice();
    if (entry.method === 8) return inflateRaw(comp);
    throw new Error('不支持的压缩方式');
  }

  /* ---------- XML 小工具（只提取，不拼 HTML） ---------- */
  function xmlUnescape(s) {
    return String(s == null ? '' : s)
      .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
      .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  }
  function attrOf(tag, name) {
    const m = new RegExp(name.replace(/[:]/g, '\\:') + '="([^"]*)"').exec(tag);
    return m ? xmlUnescape(m[1]) : null;
  }
  function textOfRuns(xml, tag) {
    // 提取 <w:t>/<a:t>/<t> 等文本节点并拼接，<w:tab/> 与 <w:br/> 转空格/换行
    let out = '';
    const re = new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag + '>|<w:tab\\s*/>|<w:br(?:\\s[^>]*)?/>', 'g');
    let m;
    while ((m = re.exec(xml))) {
      if (m[1] !== undefined) out += xmlUnescape(m[1]);
      else out += m[0].startsWith('<w:br') ? '\n' : ' ';
      if (out.length > LIMITS.textChars) break;
    }
    return out;
  }

  /* ---------- txt ---------- */
  function parseTxt(u8) {
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(u8); }
    catch (e) {
      try { text = new TextDecoder('gb18030').decode(u8); }
      catch (e2) { text = new TextDecoder('utf-8').decode(u8); }
    }
    let truncated = false;
    if (text.length > LIMITS.textChars) { text = text.slice(0, LIMITS.textChars); truncated = true; }
    const blocks = text.split(/\r\n|\r|\n/).map((line) => ({ kind: 'p', text: line }));
    return { type: 'txt', blocks: blocks.slice(0, LIMITS.blocks), truncated: truncated || blocks.length > LIMITS.blocks };
  }

  /* ---------- docx ---------- */
  async function parseDocx(u8) {
    const entries = zipEntries(u8);
    const budget = { total: 0 };
    const docEntry = entries.get('word/document.xml');
    if (!docEntry) throw new Error('docx 里没有正文（word/document.xml）');
    const xml = new TextDecoder('utf-8').decode(await readEntry(u8, docEntry, budget));

    // 图片关系：rId -> word/media/xxx
    const rels = new Map();
    const relEntry = entries.get('word/_rels/document.xml.rels');
    if (relEntry) {
      const relXml = new TextDecoder('utf-8').decode(await readEntry(u8, relEntry, budget));
      const re = /<Relationship\b[^>]*>/g;
      let m;
      while ((m = re.exec(relXml))) {
        const id = attrOf(m[0], 'Id'), target = attrOf(m[0], 'Target');
        if (id && target && /media\//.test(target)) {
          rels.set(id, target.startsWith('/') ? target.slice(1) : 'word/' + target.replace(/^\.\//, ''));
        }
      }
    }

    const blocks = [];
    let chars = 0, truncated = false, imageCount = 0;
    const push = (b) => {
      if (blocks.length >= LIMITS.blocks || chars > LIMITS.textChars) { truncated = true; return false; }
      blocks.push(b);
      chars += (b.text || '').length;
      return true;
    };
    // 按文档顺序走段落与表格：先切出 body，再逐个匹配 w:p / w:tbl（表格内部段落不重复）
    const bodyM = /<w:body>([\s\S]*)<\/w:body>/.exec(xml);
    const body = bodyM ? bodyM[1] : xml;
    const tokenRe = /<w:tbl>([\s\S]*?)<\/w:tbl>|<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>|<w:p(?:\s[^>]*)?\/>/g;
    let m;
    while ((m = tokenRe.exec(body))) {
      if (m[1] !== undefined) {
        // 表格：行 w:tr，格 w:tc，格内段落以空格拼接
        const rows = [];
        const trRe = /<w:tr(?:\s[^>]*)?>([\s\S]*?)<\/w:tr>/g;
        let tr;
        while ((tr = trRe.exec(m[1])) && rows.length < LIMITS.rows) {
          const cells = [];
          const tcRe = /<w:tc>([\s\S]*?)<\/w:tc>/g;
          let tc;
          while ((tc = tcRe.exec(tr[1])) && cells.length < LIMITS.cols) {
            cells.push(textOfRuns(tc[1], 'w:t').trim());
          }
          rows.push(cells);
        }
        if (!push({ kind: 'table', rows })) break;
        continue;
      }
      const pXml = m[2] || '';
      // 段落内图片（顺序在段落文本之前展示，足够预览）
      const blipRe = /r:embed="([^"]+)"/g;
      let blip;
      while ((blip = blipRe.exec(pXml))) {
        const path = rels.get(blip[1]);
        const entry = path && entries.get(path);
        if (entry && imageCount < LIMITS.images && entry.rawSize <= LIMITS.imageBytes) {
          try {
            const bytes = await readEntry(u8, entry, budget);
            const ext = (path.split('.').pop() || '').toLowerCase();
            const mime = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp' }[ext];
            if (mime) { push({ kind: 'image', mime, bytes }); imageCount++; }
          } catch (e) { /* 单图失败不拖垮整篇 */ }
        }
      }
      const styleM = /<w:pStyle w:val="([^"]+)"/.exec(pXml);
      const style = styleM ? styleM[1] : '';
      const heading = /^(?:Heading|标题)\s*([1-6])$/i.exec(style) || /^([1-6])$/.exec(style);
      const text = textOfRuns(pXml, 'w:t');
      if (!text.trim() && !heading) continue;
      if (!push({ kind: heading ? 'h' : 'p', level: heading ? Number(heading[1]) : 0, text })) break;
    }
    return { type: 'docx', blocks, truncated };
  }

  /* ---------- xlsx ---------- */
  function colIndex(ref) {
    const m = /^([A-Z]+)/.exec(ref || '');
    if (!m) return 0;
    let n = 0;
    for (const ch of m[1]) n = n * 26 + (ch.charCodeAt(0) - 64);
    return n - 1;
  }
  async function parseXlsx(u8) {
    const entries = zipEntries(u8);
    const budget = { total: 0 };
    const readText = async (name) => {
      const e = entries.get(name);
      return e ? new TextDecoder('utf-8').decode(await readEntry(u8, e, budget)) : null;
    };
    // 共享字符串
    const shared = [];
    const ssXml = await readText('xl/sharedStrings.xml');
    if (ssXml) {
      const siRe = /<si>([\s\S]*?)<\/si>/g;
      let m;
      while ((m = siRe.exec(ssXml)) && shared.length < 200000) shared.push(textOfRuns(m[1], 't'));
    }
    // 工作表清单 + 关系
    const wbXml = await readText('xl/workbook.xml');
    if (!wbXml) throw new Error('xlsx 里没有工作簿（xl/workbook.xml）');
    const rels = new Map();
    const relXml = await readText('xl/_rels/workbook.xml.rels');
    if (relXml) {
      const re = /<Relationship\b[^>]*>/g;
      let m;
      while ((m = re.exec(relXml))) {
        const id = attrOf(m[0], 'Id'), target = attrOf(m[0], 'Target');
        if (id && target) rels.set(id, target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, ''));
      }
    }
    const sheetDefs = [];
    const sheetRe = /<sheet\b[^>]*>/g;
    let sm;
    while ((sm = sheetRe.exec(wbXml)) && sheetDefs.length < LIMITS.sheets) {
      const name = attrOf(sm[0], 'name') || ('表' + (sheetDefs.length + 1));
      const rid = attrOf(sm[0], 'r:id');
      const path = (rid && rels.get(rid)) || ('xl/worksheets/sheet' + (sheetDefs.length + 1) + '.xml');
      sheetDefs.push({ name, path });
    }
    let truncated = false;
    const sheets = [];
    for (const def of sheetDefs) {
      const xml = await readText(def.path);
      const rows = [];
      if (xml) {
        const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>|<row\b[^>]*\/>/g;
        let rm;
        while ((rm = rowRe.exec(xml))) {
          if (rows.length >= LIMITS.rows) { truncated = true; break; }
          const cells = [];
          const cellRe = /<c\b([^>]*)>([\s\S]*?)<\/c>|<c\b([^>]*)\/>/g;
          let cm;
          while ((cm = cellRe.exec(rm[1] || ''))) {
            const attrs = cm[1] || cm[3] || '';
            const inner = cm[2] || '';
            const ref = attrOf(attrs, 'r');
            const type = attrOf(attrs, 't');
            let value = '';
            if (type === 's') {
              const v = /<v>([\s\S]*?)<\/v>/.exec(inner);
              value = v ? (shared[Number(v[1])] || '') : '';
            } else if (type === 'inlineStr') {
              value = textOfRuns(inner, 't');
            } else if (type === 'str' || type === 'e') {
              const v = /<v>([\s\S]*?)<\/v>/.exec(inner);
              value = v ? xmlUnescape(v[1]) : '';
            } else if (type === 'b') {
              const v = /<v>([\s\S]*?)<\/v>/.exec(inner);
              value = v && v[1] === '1' ? 'TRUE' : 'FALSE';
            } else {
              const v = /<v>([\s\S]*?)<\/v>/.exec(inner);
              value = v ? xmlUnescape(v[1]) : '';
            }
            const idx = ref ? colIndex(ref) : cells.length;
            if (idx >= LIMITS.cols) { truncated = true; continue; }
            while (cells.length < idx) cells.push('');
            cells[idx] = value;
          }
          rows.push(cells);
        }
      }
      sheets.push({ name: def.name, rows });
    }
    // 统一成 blocks 方便渲染层双模式分页；sheets 原样保留供页签切换
    return { type: 'xlsx', sheets, blocks: sheets.map((s) => ({ kind: 'sheet', name: s.name, rows: s.rows })), truncated };
  }

  /* ---------- 入口 ---------- */
  async function parseDocument(bytes, name) {
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const type = docTypeOf(name);
    if (!type) throw new Error('不支持的文档格式');
    if (u8.length > LIMITS.fileBytes) {
      return { type, blocks: [], truncated: true, tooLarge: true };
    }
    if (type === 'txt') return parseTxt(u8);
    if (type === 'docx') return parseDocx(u8);
    return parseXlsx(u8);
  }

  /* 双模式分页：把 blocks 切成页（翻页模式用）。
     每页预算按字符/行估算：段落按字数、表格/工作表按行数。 */
  function paginate(blocks, opts) {
    const o = opts || {};
    const charBudget = o.charBudget || 1400;
    const rowBudget = o.rowBudget || 42;
    const pages = [];
    let page = [], chars = 0, rows = 0;
    const flush = () => { if (page.length) { pages.push(page); page = []; chars = 0; rows = 0; } };
    for (const b of blocks || []) {
      if (b.kind === 'sheet') {
        // 工作表整表单独成页组：按行切，保留表名
        flush();
        const all = b.rows || [];
        if (!all.length) { pages.push([{ kind: 'sheet', name: b.name, rows: [], rowStart: 0 }]); continue; }
        for (let i = 0; i < all.length; i += rowBudget) {
          pages.push([{ kind: 'sheet', name: b.name, rows: all.slice(i, i + rowBudget), rowStart: i }]);
        }
        continue;
      }
      if (b.kind === 'table') {
        const all = b.rows || [];
        if (rows + all.length > rowBudget && page.length) flush();
        if (all.length > rowBudget) {
          flush();
          for (let i = 0; i < all.length; i += rowBudget) {
            pages.push([{ kind: 'table', rows: all.slice(i, i + rowBudget), rowStart: i }]);
          }
          continue;
        }
        page.push(b); rows += all.length;
        continue;
      }
      const cost = Math.max(40, (b.text || '').length) + (b.kind === 'image' ? 700 : 0);
      if (chars + cost > charBudget && page.length) flush();
      page.push(b); chars += cost;
    }
    flush();
    return pages.length ? pages : [[]];
  }

  return { LIMITS, docTypeOf, parseDocument, paginate, xmlUnescape, _zipEntries: zipEntries };
});
