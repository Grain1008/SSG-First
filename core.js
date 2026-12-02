/* 听见课堂 · 演示版 —— 核心逻辑（纯函数，不依赖任何库）
 * 1) 解析术语表    2) 把课堂文字切成字幕行    3) 术语纠正    4) 生成结构化笔记
 * 在浏览器里挂到 window.HTCore；在 Node 里挂到 globalThis，方便自测。
 */
(function (root) {
  'use strict';

  var SENT_END = /[。！？!?；;…]/;

  /* ---------- 1. 术语表 ---------- */
  // 文本格式： 错写法|另一种错写法 => 正确写法      （# 开头为注释，空行忽略）
  function parseTerms(text) {
    var out = [];
    String(text || '').split(/\r?\n/).forEach(function (line) {
      var s = line.trim();
      if (!s || s.charAt(0) === '#') return;
      var m = s.split(/=>|→|\t/);
      if (m.length < 2) return;
      var right = m[1].trim();
      if (!right) return;
      m[0].split('|').forEach(function (w) {
        w = w.trim();
        if (w && w !== right) out.push({ wrong: w, right: right });
      });
    });
    // 先长后短，避免「哈希表」被「哈希」这样的短词先吃掉
    out.sort(function (a, b) { return b.wrong.length - a.wrong.length; });

    // 术语链收敛：有 A=>B、B=>C 时让 A 直接指向 C。
    // 否则一次替换只会把 A 改成 B，占位符已经把那个位置占了，B 不会再被改一次，
    // 结果就是「老师改一处、整节课跟着改对」在链式术语上失效。
    var map = Object.create(null);
    out.forEach(function (t) { if (!map[t.wrong]) map[t.wrong] = t.right; });

    var seenPair = Object.create(null), dedup = [];
    out.forEach(function (t) {
      var right = t.right, guard = 0, seen = Object.create(null);
      while (map[right] && map[right] !== right && !seen[right] && guard++ < 8) {
        seen[right] = 1;
        right = map[right];
      }
      var key = t.wrong + '\u0001' + right;
      if (seenPair[key]) return;
      seenPair[key] = 1;
      dedup.push({ wrong: t.wrong, right: right });
    });
    return dedup;
  }

  /* ---------- 2. 切字幕行 ---------- */
  function looksLikeSrt(text) {
    return /^\s*\d+\s*\r?\n\s*\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}\s*-->/.test(text);
  }

  function parseSrt(text) {
    var rows = [];
    String(text).replace(/\r/g, '').split(/\n{2,}/).forEach(function (block) {
      var lines = block.split('\n').filter(function (l) { return l.trim(); });
      if (!lines.length) return;
      var time = '', body = [];
      lines.forEach(function (l) {
        var m = l.match(/^(\d{1,2}:\d{2}:\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,2}:\d{2}:\d{2})[,.](\d{1,3})/);
        if (m) time = m[1];
        else if (!/^\d+$/.test(l.trim())) body.push(l.trim());
      });
      if (body.length) rows.push({ time: time, text: body.join(' ') });
    });
    return rows;
  }

  // 纯文本：先按换行，再按句末标点切句（标点留在句尾）
  function splitSentences(text) {
    var rows = [];
    String(text).replace(/\r/g, '').split(/\n+/).forEach(function (para) {
      var s = para.trim();
      if (!s) return;
      var buf = '';
      for (var i = 0; i < s.length; i++) {
        buf += s.charAt(i);
        if (SENT_END.test(s.charAt(i))) {
          var t = buf.trim();
          if (t.length > 1) rows.push({ time: '', text: t });
          buf = '';
        }
      }
      var rest = buf.trim();
      if (rest.length > 1) rows.push({ time: '', text: rest });
    });
    return rows;
  }

  function toRows(text) {
    var raw = String(text || '').replace(/^\uFEFF/, '');
    if (looksLikeSrt(raw)) return parseSrt(raw);
    return splitSentences(raw);
  }

  /* ---------- 3. 术语纠正 ---------- */
  // 用占位符标记被改对的位置，避免后一轮替换污染前一轮的结果
  function applyTerms(text, terms) {
    var out = String(text), hits = [], marks = [];
    for (var i = 0; i < terms.length; i++) {
      var t = terms[i];
      var parts = out.split(t.wrong);
      if (parts.length < 2) continue;
      var n = parts.length - 1;
      var res = parts[0];
      for (var j = 1; j < parts.length; j++) {
        var id = marks.length;
        marks.push(t.right);
        res += '\u0001' + id + '\u0002' + parts[j];
      }
      out = res;
      hits.push({ wrong: t.wrong, right: t.right, n: n });
    }
    return {
      plain: tidy(out.replace(/\u0001(\d+)\u0002/g, function (_, id) { return marks[+id]; })),
      html: markedHtml(out, marks),
      hits: hits
    };
  }

  // 把带占位符的文本变成 HTML：占位符换成 <mark>，其余原文一律转义。
  // 只转义替换词、不转义原文的话，粘贴进来的 <img onerror=…> 会直接执行。
  function markedHtml(out, marks) {
    var html = '', last = 0;
    out.replace(/\u0001(\d+)\u0002/g, function (m, id, idx) {
      html += escapeHtml(out.slice(last, idx)) + '<mark>' + escapeHtml(marks[+id]) + '</mark>';
      last = idx + m.length;
      return m;
    });
    return html + escapeHtml(out.slice(last));
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // 纠正后收一下口：「哈希表，也就是哈希表」→「哈希表」
  function tidy(text) {
    return String(text).replace(
      /([\u4e00-\u9fa5A-Za-z0-9]{2,12})\s*[，,]\s*(?:也就是|也叫|即|又叫)\s*\1/g,
      '$1'
    );
  }

  function correctRows(rows, terms) {
    var hitsTotal = 0, charTotal = 0, used = {};
    var out = rows.map(function (r) {
      var a = applyTerms(r.text, terms);
      hitsTotal += a.hits.reduce(function (s, h) { return s + h.n; }, 0);
      charTotal += r.text.length;
      a.hits.forEach(function (h) { used[h.right] = (used[h.right] || 0) + h.n; });
      return { time: r.time, raw: r.text, fixed: a.plain, html: a.html, hits: a.hits };
    });
    return {
      rows: out,
      stats: {
        lines: rows.length,
        chars: charTotal,
        hits: hitsTotal,
        termsUsed: Object.keys(used).length,
        used: used,
        per100: charTotal ? +(hitsTotal / charTotal * 100).toFixed(1) : 0
      }
    };
  }

  /* ---------- 4. 规则版结构化笔记 ---------- */
  var SEC_RE = /^(?:[一二三四五六七八九十]+\s*[、.．]|第\s*[一二三四五六七八九十0-9]+\s*[章节讲部]|(?:下面|接下来|最后)\s*(?:我们)?\s*(?:来)?(?:讲|看|说))/;

  var SEC_LEAD = /^(?:下面|接下来|最后)\s*(?:我们)?\s*(?:来)?\s*(?:讲|看|说)\s*[，,、]?\s*/;

  function classify(s) {
    if (/是指|被称[之为]|叫做|定义为|指的是|也就是说|所谓/.test(s)) return 'def';
    if (/注意|重点|考点|记住|务必|容易(?:错|搞错|混)|考试|别忘|易错/.test(s)) return 'note';
    if (/例如|比如|举例|假设|举个/.test(s)) return 'example';
    if (/[=＝]|公式|mod|除以|求导|积分/.test(s)) return 'formula';
    return 'point';
  }

  function stripLead(s) {
    return String(s).replace(/^(?:注意|好|另外|这里|然后|那么|我们|大家|所以)\s*[，,、]?\s*/, '');
  }

  function trimPunct(s) { return s.replace(/[。；;，,、\s]+$/, ''); }

  function makeNotes(rows, meta) {
    meta = meta || {};
    var title = meta.title || '课堂笔记';
    var secs = [{ title: '本节课要点', items: [] }];
    rows.forEach(function (r) {
      var s = (r.fixed || r.text || '').trim();
      if (!s) return;
      if (SEC_RE.test(s)) {
        var rest = trimPunct(s.replace(SEC_LEAD, ''));
        // 「下面讲第二节，二叉树」这种短句是引出下一节；太长的多半是正文，别当标题
        if (rest && rest.length <= 14) {
          secs.push({ title: rest, items: [], lead: s });
          return;
        }
      }
      secs[secs.length - 1].items.push({ kind: classify(s), text: s });
    });

    // 只有标题、后面一直没内容的句子不能就这么丢掉：退回上一个有小节的要点里
    var kept = [secs[0]];
    for (var k = 1; k < secs.length; k++) {
      if (secs[k].items.length) kept.push(secs[k]);
      else if (secs[k].lead) kept[kept.length - 1].items.push({ kind: 'point', text: secs[k].lead });
    }

    var md = [];
    md.push('# ' + title);
    md.push('');
    md.push('- 生成时间：' + (meta.time || new Date().toLocaleString('zh-CN')));
    md.push('- 字幕行数：' + rows.length + '；术语纠正：' + (meta.hits || 0) + ' 处');
    if (meta.course) md.push('- 课程：' + meta.course);
    md.push('');

    kept.forEach(function (sec) {
      if (!sec.items.length) return;
      md.push('## ' + sec.title);
      md.push('');
      sec.items.forEach(function (it) {
        var t = trimPunct(it.text);
        if (it.kind === 'def') md.push('- **定义**：' + t);
        else if (it.kind === 'note') md.push('- **注意**：' + trimPunct(stripLead(t)));
        else if (it.kind === 'formula') md.push('- 公式 / 复杂度：`' + t + '`');
        else if (it.kind === 'example') {
          md.push('- 例子：' + t.replace(/^(?:我们)?(?:再)?(?:看|举)?(?:一个|个)?(?:例子|例)[，,、]?\s*/, ''));
        } else md.push('- ' + t);
      });
      md.push('');
    });

    var used = meta.used || {};
    var keys = Object.keys(used).sort(function (a, b) { return used[b] - used[a]; }).slice(0, 8);
    if (keys.length) {
      md.push('## 关键术语');
      md.push('');
      keys.forEach(function (k) { md.push('- ' + k + '（纠正 ' + used[k] + ' 次）'); });
      md.push('');
    }

    var todos = [];
    rows.forEach(function (r) {
      var s = (r.fixed || '').trim();
      if (/注意|重点|考点|记住|务必|考试|别忘/.test(s)) todos.push(trimPunct(stripLead(s)));
    });
    if (todos.length) {
      md.push('## 复习待办');
      md.push('');
      todos.slice(0, 6).forEach(function (t) {
        md.push('- [ ] ' + (t.length > 42 ? t.slice(0, 42) + '…' : t));
      });
      md.push('');
    }
    return md.join('\n');
  }

  /* ---------- 5. 给大模型的提示词 ---------- */  function buildPrompt(plainText, course) {
    return [
      '你是一名课堂笔记助手，服务对象是听障学生。下面是一节课的语音转写文本（已做过专业术语纠正）。',
      '请把它整理成可复习的结构化笔记，严格按以下要求：',
      '1. 用 Markdown 输出，层级为「章节 — 知识点 — 要点」，最多三级；',
      '2. 保留老师强调的考点、易错点、公式和作业布置；',
      '3. 合并口语重复与语气词，不要编造文中没有的内容；',
      '4. 每节末尾用 3 条以内的话总结这一节讲了什么；',
      '5. 最后单列「关键术语」与「复习待办」两个部分。',
      course ? '课程名称：' + course : '',
      '',
      '【转写文本】',
      plainText
    ].filter(Boolean).join('\n');
  }

  /* ---------- 6. 教师复核：找出这次改动的那一小段 ---------- */
  // 用于把「老师手工改的一处」沉淀成一条术语，回流给整节课
  function diffSpan(a, b) {
    a = String(a); b = String(b);
    var i = 0;
    while (i < a.length && i < b.length && a.charAt(i) === b.charAt(i)) i++;
    var j = 0;
    while (j < a.length - i && j < b.length - i &&
      a.charAt(a.length - 1 - j) === b.charAt(b.length - 1 - j)) j++;
    return { oldPart: a.slice(i, a.length - j), newPart: b.slice(i, b.length - j), start: i };
  }

  var api = {
    parseTerms: parseTerms,
    toRows: toRows,
    parseSrt: parseSrt,
    splitSentences: splitSentences,
    applyTerms: applyTerms,
    correctRows: correctRows,
    makeNotes: makeNotes,
    buildPrompt: buildPrompt,
    escapeHtml: escapeHtml,
    diffSpan: diffSpan
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.HTCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
