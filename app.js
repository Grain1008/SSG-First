/* 听见课堂 · 演示版 —— 界面逻辑 */
(function () {
  'use strict';

  var C = window.HTCore;
  var L = window.HTLive;
  var $ = function (id) { return document.getElementById(id); };
  var LS_TERMS = 'ht_terms_v1';
  var LS_COURSE = 'ht_course_v1';
  var LS_API = 'ht_api_v1';

  var state = {
    rows: [],
    stats: null,
    agg: {},
    notes: '',
    plain: '',
    view: 'fixed',
    timer: null,
    paused: false,
    idx: 0,
    liveMode: 'browser',
    liveLines: [],
    liveInterim: '',
    pending: null
  };

  /* ---------------- 小工具 ---------------- */
  function toast(msg) {
    var t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(t._h);
    t._h = setTimeout(function () { t.classList.remove('show'); }, 2400);
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { toast('已复制'); }, fallback);
      return;
    }
    fallback();
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      toast(ok ? '已复制' : '复制失败，请手动选中');
    }
  }

  function download(name, text) {
    var blob = new Blob(['\uFEFF' + text], { type: 'text/markdown;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  function stamp() {
    var d = new Date();
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '_' + p(d.getHours()) + p(d.getMinutes());
  }

  /* ---------------- 主流程 ---------------- */
  function run() {
    var text = $('input').value.trim();
    if (!text) { toast('先贴一段课堂文字，或点「加载示例课堂」'); return; }

    var terms = C.parseTerms($('terms').value);
    var rows = C.toRows(text);
    if (!rows.length) { toast('没切出句子，检查一下输入'); return; }

    var res = C.correctRows(rows, terms);
    state.rows = res.rows.map(function (r) {
      r.manual = false;
      return r;
    });
    state.stats = res.stats;
    rebuildAgg();

    state.plain = state.rows.map(function (r) { return r.fixed; }).join('\n');

    renderStats();
    renderSubs();
    refreshNotes();
    $('result').classList.remove('hidden');
    $('result').scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (res.stats.hits === 0) toast('这段文字没命中术语表，试试在右侧加几条');
  }

  function rebuildAgg() {
    var agg = {};
    state.rows.forEach(function (r) {
      (r.hits || []).forEach(function (h) {
        var k = h.wrong + '\u0001' + h.right;
        if (!agg[k]) agg[k] = { wrong: h.wrong, right: h.right, n: 0 };
        agg[k].n += h.n;
      });
    });
    state.agg = agg;
  }

  function recalcStats() {
    var hits = 0, chars = 0, used = {};
    state.rows.forEach(function (r) {
      chars += (r.raw || '').length;
      (r.hits || []).forEach(function (h) {
        hits += h.n;
        used[h.right] = (used[h.right] || 0) + h.n;
      });
    });
    state.stats = {
      lines: state.rows.length,
      chars: chars,
      hits: hits,
      termsUsed: Object.keys(used).length,
      used: used,
      per100: chars ? +(hits / chars * 100).toFixed(1) : 0
    };
    rebuildAgg();
  }

  function renderStats() {
    var s = state.stats;
    if (!s) return;
    $('stats').innerHTML = [
      card(s.lines, '字幕行数'),
      card(s.chars, '字数'),
      card(s.hits, '术语纠正（处）'),
      card(s.termsUsed, '涉及术语'),
      card(s.per100, '每百字错误', true)
    ].join('');
    function card(v, label, hl) {
      return '<div class="stat' + (hl ? ' hl' : '') + '"><b>' + v + '</b><em>' + label + '</em></div>';
    }
  }

  function renderSubs() {
    var box = $('subs');
    box.className = 'subs' + (state.view === 'both' ? ' both' : '');
    box.innerHTML = state.rows.map(function (r, i) {
      var x = state.view === 'fixed'
        ? '<div class="x">' + r.html + '</div>'
        : '<div class="x"><div class="raw">' + C.escapeHtml(r.raw) + '</div><div>' +
        (r.hits && r.hits.length ? r.html : C.escapeHtml(r.fixed)) + '</div></div>';
      return '<div class="line" data-i="' + i + '">' +
        '<div class="t">' + (r.time || '') + '</div>' + x +
        '<button class="edit-btn" data-i="' + i + '" title="修改这一行">✎</button></div>';
    }).join('');
  }

  function refreshNotes() {
    var course = $('course').value.trim() || '课堂';
    state.notes = C.makeNotes(state.rows, {
      title: course + ' · 课堂笔记',
      course: course,
      hits: state.stats ? state.stats.hits : 0,
      used: state.stats ? state.stats.used : {},
      time: new Date().toLocaleString('zh-CN')
    });
    $('notes').value = state.notes;
  }

  /* ---------------- 教师复核：改一行 ---------------- */
  function editEl(i) { return document.querySelector('.line[data-i="' + i + '"]'); }

  function beginEdit(i) {
    // 同一时间只留一个编辑框，否则前一个没保存的内容会悄悄丢掉
    if (document.querySelector('.edit-ta')) renderSubs();
    var row = state.rows[i];
    var el = editEl(i);
    if (!row || !el) return;
    var x = el.querySelector('.x');
    x.className = 'x editor';
    x.innerHTML = '<textarea class="edit-ta" spellcheck="false"></textarea>' +
      '<div class="row"><button class="small primary" data-act="save" data-i="' + i + '">保存</button>' +
      '<button class="small ghost" data-act="cancel" data-i="' + i + '">取消</button>' +
      '<span class="hint">改完可以沉淀成术语，整节课一起改</span></div>';
    var ta = x.querySelector('.edit-ta');
    ta.value = row.fixed;
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }

  function saveEdit(i) {
    var ta = document.querySelector('.line[data-i="' + i + '"] .edit-ta');
    if (!ta) return;
    var text = ta.value.trim();
    var row = state.rows[i];
    if (!text || text === row.fixed) { renderSubs(); return; }

    var d = C.diffSpan(row.fixed, text);
    var usable = d.oldPart && d.newPart &&
      d.oldPart.length <= 16 && d.newPart.length <= 16 &&
      (d.oldPart.length >= 2 || d.newPart.length >= 2);
    state.pending = { i: i, text: text, d: d };
    if (usable) showFixModal(d, row.fixed);
    else applyEdit(i, text, false);
  }

  function showFixModal(d, context) {
    $('fixOld').value = d.oldPart;
    $('fixNew').value = d.newPart;
    $('fixContext').textContent = context ? '原句：' + (context.length > 60 ? context.slice(0, 60) + '…' : context) : '';
    refreshFixImpact();
    $('fixModal').classList.remove('hidden');
    setTimeout(function () { $('fixOld').focus(); $('fixOld').select(); }, 30);
  }

  // 这组词对到底会改动全课哪些地方：短词对很容易误伤（哈希→散列 会把「哈希函数」也改掉），
  // 先算出来给老师看一眼，再决定要不要记
  function refreshFixImpact() {
    var el = $('fixImpact');
    var o = ($('fixOld').value || '').trim();
    var n = ($('fixNew').value || '').trim();
    if (!o || !n || o === n) { el.textContent = ''; return; }
    var hits = 0, sample = '';
    state.rows.forEach(function (r) {
      var c = String(r.raw).split(o).length - 1;
      if (!c) return;
      hits += c;
      if (!sample) sample = r.raw.length > 26 ? r.raw.slice(0, 26) + '…' : r.raw;
    });
    if (!hits) el.textContent = '这段文字里没有别处用到这个词，记进去只对以后有用。';
    else el.textContent = '记入后全课还会改 ' + hits + ' 处，例如：' + sample + '（如果这里出现不该改的地方，就把词对改长一点）';
  }

  function closeFix() {
    $('fixModal').classList.add('hidden');
    state.pending = null;
  }

  function applyEdit(i, text, remember) {
    var pair = null;
    if (remember) {
      // 词对在弹窗里可以改：diff 出来的片段常常偏短（比如「哈希表→散列表」会退化成
      // 「哈希→散列」），让老师补全成完整术语再存，比自动猜一个短词安全
      var o = ($('fixOld').value || '').trim();
      var n = ($('fixNew').value || '').trim();
      if (!o || !n || o === n) {
        toast('把「错」和「对」都填上；只想改这一行就点中间那个按钮');
        return;
      }
      pair = { oldPart: o, newPart: n };
    }
    $('fixModal').classList.add('hidden');
    var row = state.rows[i];
    if (!row) { state.pending = null; return; }
    var beforeHits = state.stats ? state.stats.hits : 0;

    row.fixed = text;
    row.html = C.escapeHtml(text);
    row.hits = [];
    row.manual = true;

    if (remember && pair) {
      addTerm(pair.oldPart, pair.newPart);
      recorrect(true);
      var after = state.stats ? state.stats.hits : beforeHits;
      toast('已记入术语表，全课又改对 ' + Math.max(0, after - beforeHits) + ' 处');
    } else {
      recalcStats();
      renderSubs();
      refreshNotes();
      toast('已修改这一行');
    }
    state.pending = null;
  }

  function addTerm(wrong, right) {
    wrong = String(wrong).replace(/[|=>\t\n\r]/g, '').trim();
    right = String(right).replace(/[|=>\t\n\r]/g, '').trim();
    if (!wrong || !right || wrong === right) return false;
    var ta = $('terms');
    var exists = C.parseTerms(ta.value).some(function (t) { return t.wrong === wrong && t.right === right; });
    if (exists) return false;
    var line = wrong + ' => ' + right;
    var head = ta.value.indexOf('# —— 教师复核') === 0 ? '' : '# —— 教师复核 ——\n';
    ta.value = head + line + '\n' + ta.value;
    saveTerms();
    return true;
  }

  // 用新术语重新纠正全课，但保留教师手工改过的行
  function recorrect(keepManual) {
    var terms = C.parseTerms($('terms').value);
    var raws = state.rows.map(function (r) { return { time: r.time, text: r.raw }; });
    var manual = {};
    state.rows.forEach(function (r, i) { if (r.manual) manual[i] = r.fixed; });

    var res = C.correctRows(raws, terms);
    state.rows = res.rows.map(function (r, i) {
      if (keepManual && manual[i] !== undefined) {
        return {
          time: r.time, raw: r.raw, fixed: manual[i],
          html: C.escapeHtml(manual[i]), hits: [], manual: true
        };
      }
      r.manual = false;
      return r;
    });

    recalcStats();
    renderStats();
    renderSubs();
    refreshNotes();
    flashChanged();
  }

  function flashChanged() {
    var lines = document.querySelectorAll('.line');
    for (var i = 0; i < lines.length; i++) {
      var row = state.rows[i];
      if (row && row.hits && row.hits.length) lines[i].classList.add('flash');
    }
  }

  /* ---------------- 实时听写 ---------------- */
  function renderLive() {
    var box = $('liveBox');
    if (!state.liveLines.length && !state.liveInterim) {
      box.innerHTML = '<div class="live-empty">点「开始听写」，说一句话试试。停止后点「写入上方并生成」，就能接着做术语纠正和笔记。</div>';
      $('liveCount').textContent = '';
      $('btnLiveToInput').classList.add('hidden');
      return;
    }
    var html = state.liveLines.map(function (l) {
      return '<div class="live-line">' + l.html + '</div>';
    }).join('');
    if (state.liveInterim) {
      html += '<div class="live-line interim">' + C.escapeHtml(state.liveInterim) + '</div>';
    }
    box.innerHTML = html;
    box.scrollTop = box.scrollHeight;
    $('liveCount').textContent = state.liveLines.length ? state.liveLines.length + ' 句' : '识别中…';
    $('btnLiveToInput').classList.toggle('hidden', !state.liveLines.length);
  }

  function toggleLive() {
    if (L.isRunning()) { L.stop(); return; }
    // 不在这里改按钮文字，交给 onState：接口模式是异步打开麦克风的
    L.start(state.liveMode, {
      url: $('apiUrl').value.trim(),
      key: $('apiKey').value.trim(),
      model: $('apiModel').value.trim()
    });
  }

  function initLive() {
    L.onState(function (s) {
      var el = $('liveState');
      el.textContent = s.text;
      el.className = 'hint ' + (s.level === 'error' ? 'state-err' : s.level === 'live' ? 'state-live' : 'state-ok');
      // 按钮跟着真实运行状态走：接口模式要等麦克风真打开才算开始，
      // 被拒绝时不能一直停在「停止听写」
      var on = L.isRunning();
      $('btnLive').textContent = on ? '停止听写' : '开始听写';
      $('btnLive').classList.toggle('rec', on);
    });

    L.onFinal(function (text) {
      var terms = C.parseTerms($('terms').value);
      var a = C.applyTerms(text, terms);
      state.liveLines.push({ raw: text, fixed: a.plain, html: a.html, hits: a.hits });
      state.liveInterim = '';
      renderLive();
    });

    L.onInterim(function (text) {
      state.liveInterim = text;
      renderLive();
    });

    $('btnLive').addEventListener('click', toggleLive);

    $('liveSeg').addEventListener('click', function (e) {
      var b = e.target.closest('button');
      if (!b) return;
      state.liveMode = b.dataset.mode;
      Array.prototype.forEach.call(this.querySelectorAll('button'), function (x) {
        x.classList.toggle('on', x === b);
      });
      $('apiBox').open = state.liveMode === 'api';
      if (L.isRunning()) L.stop();
    });

    $('btnLiveClear').addEventListener('click', function () {
      state.liveLines = [];
      state.liveInterim = '';
      renderLive();
    });

    $('btnLiveToInput').addEventListener('click', function () {
      if (!state.liveLines.length) return;
      var text = state.liveLines.map(function (l) { return l.fixed; }).join('\n');
      var old = $('input').value.trim();
      $('input').value = old ? old + '\n' + text : text;
      run();
      toast('已写入 ' + state.liveLines.length + ' 句');
    });

    // 记住接口设置（只存在本机）
    try {
      var saved = JSON.parse(localStorage.getItem(LS_API) || '{}');
      if (saved.url) $('apiUrl').value = saved.url;
      if (saved.model) $('apiModel').value = saved.model;
      if (saved.key) $('apiKey').value = saved.key;
    } catch (e) { }
    ['apiUrl', 'apiModel', 'apiKey'].forEach(function (id) {
      $(id).addEventListener('change', function () {
        try {
          localStorage.setItem(LS_API, JSON.stringify({
            url: $('apiUrl').value.trim(),
            model: $('apiModel').value.trim(),
            key: $('apiKey').value.trim()
          }));
        } catch (e) { }
      });
    });

    renderLive();
  }

  /* ---------------- 投屏演示 ---------------- */
  function emitLine(txt) {
    var box = $('projText');
    Array.prototype.forEach.call(box.children, function (c) { c.classList.remove('now'); });
    var el = document.createElement('div');
    el.className = 'p-line now';
    el.textContent = txt;
    box.appendChild(el);
    while (box.children.length > 5) box.removeChild(box.firstChild);
  }

  function lineDelay(txt) { return Math.max(1300, Math.min(5200, txt.length * 75)); }

  function nextLine() {
    if (state.paused) return;
    if (state.idx >= state.rows.length) return;
    var txt = state.rows[state.idx].fixed;
    state.idx++;
    emitLine(txt);
    state.timer = setTimeout(nextLine, lineDelay(txt));
  }

  function startProjection() {
    if (!state.rows.length) { toast('先生成字幕，再投屏演示'); return; }
    $('projection').classList.remove('hidden');
    $('projText').innerHTML = '';
    state.idx = 0;
    state.paused = false;
    nextLine();
  }

  function stopProjection() {
    clearTimeout(state.timer);
    state.paused = false;
    $('projection').classList.add('hidden');
  }

  function togglePause() {
    if ($('projection').classList.contains('hidden')) return;
    state.paused = !state.paused;
    if (state.paused) { clearTimeout(state.timer); toast('已暂停'); }
    else { toast('继续'); nextLine(); }
  }

  /* ---------------- 术语表 ---------------- */
  function loadTerms() {
    var saved = null;
    try { saved = localStorage.getItem(LS_TERMS); } catch (e) { }
    $('terms').value = (saved && saved.trim()) ? saved : window.HT_TERMS;
    updateTermCount();
  }

  function updateTermCount() {
    var n = C.parseTerms($('terms').value).length;
    $('termCount').textContent = n ? n + ' 条对应关系' : '还没有术语';
  }

  function saveTerms() {
    try { localStorage.setItem(LS_TERMS, $('terms').value); } catch (e) { }
    updateTermCount();
  }

  function exportTable() {
    var keys = Object.keys(state.agg);
    if (!keys.length) { toast('先生成一次字幕，才有对照数据'); return; }
    var lines = ['# 术语纠正对照表', '', '| 识别结果（错） | 纠正为 | 次数 |', '| --- | --- | --- |'];
    keys.sort(function (a, b) { return state.agg[b].n - state.agg[a].n; }).forEach(function (k) {
      var v = state.agg[k];
      lines.push('| ' + v.wrong + ' | ' + v.right + ' | ' + v.n + ' |');
    });
    var s = state.stats;
    lines.push('');
    lines.push('合计：' + s.lines + ' 行字幕、' + s.chars + ' 字，纠正 ' + s.hits +
      ' 处，涉及 ' + s.termsUsed + ' 个术语，平均每百字 ' + s.per100 + ' 处错误。');
    download('术语对照表_' + stamp() + '.md', lines.join('\n'));
  }

  /* ---------------- 读文件 ---------------- */
  function readFile(file) {
    if (!file) return;
    var fr = new FileReader();
    fr.onload = function () {
      var buf = fr.result;
      var txt = '';
      try { txt = new TextDecoder('utf-8', { fatal: true }).decode(buf); }
      catch (e) {
        try { txt = new TextDecoder('gbk').decode(buf); }
        catch (e2) { txt = new TextDecoder('utf-8').decode(buf); }
      }
      $('input').value = txt;
      toast('已读取：' + file.name);
      run();
    };
    fr.readAsArrayBuffer(file);
  }

  /* ---------------- 事件 ---------------- */
  function bind() {
    $('btnRun').addEventListener('click', run);

    $('btnSample').addEventListener('click', function () {
      $('input').value = window.HT_SAMPLE.text;
      $('course').value = window.HT_SAMPLE.course;
      run();
    });

    $('btnClear').addEventListener('click', function () {
      $('input').value = '';
      $('result').classList.add('hidden');
      $('input').focus();
    });

    $('btnFile').addEventListener('click', function () { $('file').click(); });
    $('file').addEventListener('change', function (e) { readFile(e.target.files[0]); });
    $('btnProject').addEventListener('click', startProjection);

    $('viewSeg').addEventListener('click', function (e) {
      var b = e.target.closest('button');
      if (!b) return;
      state.view = b.dataset.view;
      Array.prototype.forEach.call(this.querySelectorAll('button'), function (x) {
        x.classList.toggle('on', x === b);
      });
      renderSubs();
    });

    // 字幕区的「改这一行」
    $('subs').addEventListener('click', function (e) {
      var act = e.target.closest('[data-act]');
      if (act) {
        var i = +act.dataset.i;
        if (act.dataset.act === 'save') saveEdit(i);
        else renderSubs();
        return;
      }
      var btn = e.target.closest('.edit-btn');
      if (btn) beginEdit(+btn.dataset.i);
    });

    $('fixAlways').addEventListener('click', function () {
      if (!state.pending) return;
      applyEdit(state.pending.i, state.pending.text, true);
    });
    $('fixOnce').addEventListener('click', function () {
      if (!state.pending) return;
      applyEdit(state.pending.i, state.pending.text, false);
    });
    $('fixCancel').addEventListener('click', function () {
      closeFix();
      renderSubs();
    });
    $('fixOld').addEventListener('input', refreshFixImpact);
    $('fixNew').addEventListener('input', refreshFixImpact);

    $('btnPrompt').addEventListener('click', function () {
      var plain = state.rows.map(function (r) { return r.fixed; }).join('\n');
      if (!plain) { toast('先生成字幕'); return; }
      copyText(C.buildPrompt(plain, $('course').value.trim()));
    });

    $('btnCopyNote').addEventListener('click', function () {
      if (!$('notes').value) { toast('还没有笔记'); return; }
      copyText($('notes').value);
    });

    $('btnSaveNote').addEventListener('click', function () {
      if (!$('notes').value) { toast('还没有笔记'); return; }
      download('课堂笔记_' + stamp() + '.md', $('notes').value);
    });

    $('btnSaveTable').addEventListener('click', exportTable);

    $('terms').addEventListener('input', function () {
      var self = this;
      clearTimeout(this._h);
      this._h = setTimeout(function () { saveTerms(); }, 400);
      updateTermCount();
    });

    $('btnTermsReset').addEventListener('click', function () {
      $('terms').value = window.HT_TERMS;
      saveTerms();
      toast('已恢复默认术语表');
    });

    $('course').addEventListener('input', function () {
      try { localStorage.setItem(LS_COURSE, this.value); } catch (e) { }
    });

    $('input').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); run(); }
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        stopProjection();
        $('help').classList.add('hidden');
        closeFix();
        // 正在改的那一行也要退出编辑，否则弹窗关了、编辑框还开着
        if (document.querySelector('.edit-ta')) renderSubs();
      }
      if (e.key === ' ' && !$('projection').classList.contains('hidden')) {
        e.preventDefault();
        togglePause();
      }
    });

    $('btnHelp').addEventListener('click', function () { $('help').classList.remove('hidden'); });
    $('btnHelpClose').addEventListener('click', function () { $('help').classList.add('hidden'); });
    $('help').addEventListener('click', function (e) { if (e.target.id === 'help') this.classList.add('hidden'); });

    var ta = $('input');
    ['dragenter', 'dragover'].forEach(function (ev) {
      ta.addEventListener(ev, function (e) { e.preventDefault(); ta.style.borderColor = '#1f6feb'; });
    });
    ['dragleave', 'drop'].forEach(function (ev) {
      ta.addEventListener(ev, function (e) { e.preventDefault(); ta.style.borderColor = ''; });
    });
    ta.addEventListener('drop', function (e) {
      var f = e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) readFile(f);
    });
  }

  function init() {
    loadTerms();
    try {
      var c = localStorage.getItem(LS_COURSE);
      if (c) $('course').value = c;
    } catch (e) { }
    bind();
    initLive();

    // 网址后面加 ?demo=1 打开就自动跑一遍示例，投屏时方便
    if (/(?:\?|&)demo=1/.test(location.search) || location.hash === '#demo') {
      $('input').value = window.HT_SAMPLE.text;
      $('course').value = window.HT_SAMPLE.course;
      setTimeout(run, 60);
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
