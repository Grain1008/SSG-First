/* 听见课堂 · 实时听写
 * 两种模式：
 *   browser —— 浏览器自带听写（Chrome / Edge），零配置、边说边出字
 *   api     —— 自备接口 + Key，每 6 秒切一段上传，延迟约 7 秒
 * 统一回调：onFinal(一句话) / onInterim(半句) / onState({level,text})
 */
(function (root) {
  'use strict';

  var st = {
    mode: 'browser',
    running: false,
    sr: null,
    stream: null,
    mr: null,
    timer: null,
    url: '',
    key: '',
    model: '',
    // 分段的顺序控制：网络快慢不一，谁先回来不一定，按编号排队再吐字
    epoch: 0,
    seq: 0,
    nextSeq: 0,
    queue: {}
  };

  var cbs = { onFinal: null, onInterim: null, onState: function () { } };

  function say(level, text) {
    try { cbs.onState({ level: level, text: text }); } catch (e) { }
  }

  function errText(code) {
    var map = {
      'not-allowed': '麦克风被拒绝了。点地址栏左边的小锁 → 允许麦克风，再试一次。',
      'service-not-allowed': '浏览器禁用了听写服务，换 Edge 试试。',
      'network': '连不上听写服务。国内 Chrome 经常这样，换 Edge 或切到「接口听写」。',
      'no-speech': '没听到声音，把麦克风靠近一点。',
      'audio-capture': '找不到麦克风设备。',
      'aborted': '听写被中断了。'
    };
    return map[code] || ('听写出错：' + code);
  }

  /* ---------- 模式一：浏览器听写 ---------- */
  function startBrowser() {
    var SR = root.SpeechRecognition || root.webkitSpeechRecognition;
    if (!SR) {
      say('error', '这个浏览器不支持听写。请用 Edge 或 Chrome 打开，或切到「接口听写」。');
      return false;
    }
    var r = new SR();
    r.lang = 'zh-CN';
    r.continuous = true;
    r.interimResults = true;
    r.maxAlternatives = 1;

    r.onstart = function () { say('live', '正在听……对着麦克风说话就会出字'); };

    r.onresult = function (e) {
      for (var i = e.resultIndex; i < e.results.length; i++) {
        var res = e.results[i];
        var txt = res[0].transcript;
        if (res.isFinal) {
          if (txt.trim() && cbs.onFinal) cbs.onFinal(txt.trim());
        } else if (cbs.onInterim) {
          cbs.onInterim(txt.trim());
        }
      }
    };

    r.onerror = function (e) {
      say('error', errText(e.error));
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed' || e.error === 'network') {
        stop();
      }
    };

    // 浏览器听写停下来就不再继续，这里自动接上
    r.onend = function () {
      if (st.running && st.mode === 'browser') {
        try { r.start(); } catch (e) { /* 已在运行，忽略 */ }
      }
    };

    st.sr = r;
    st.running = true;
    st.mode = 'browser';
    try {
      r.start();
    } catch (e) {
      say('error', '启动失败：' + e.message);
      st.running = false;
      st.sr = null;
      return false;
    }
    return true;
  }

  /* ---------- 模式二：接口听写 ---------- */
  function pickMime() {
    var list = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'];
    for (var i = 0; i < list.length; i++) {
      if (root.MediaRecorder && MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(list[i])) return list[i];
    }
    return '';
  }

  function startApi() {
    if (!st.key) {
      say('error', '接口听写需要先填 API Key（在下面的设置里）。');
      return false;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      say('error', '这个浏览器拿不到麦克风，换 Edge 或 Chrome 试试。');
      return false;
    }
    st.mode = 'api';
    navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
      st.stream = stream;
      st.running = true;
      say('live', '正在录音，每 6 秒上传一段，约 7 秒出字');
      segment();
    }).catch(function (e) {
      st.running = false;
      say('error', '麦克风打不开：' + (e && e.message ? e.message : e) + '（检查系统麦克风权限）');
    });
    return true;
  }

  function segment() {
    if (!st.running || st.mode !== 'api') return;
    var ep = st.epoch;
    var myId = st.seq++;
    var chunks = [];
    var mime = pickMime();
    var opts = mime ? { mimeType: mime } : undefined;
    var mr;
    try { mr = new MediaRecorder(st.stream, opts); } catch (e) {
      st.running = false;
      say('error', '录音失败：' + e.message);
      enqueue(ep, myId, '');   // 占住这个编号，否则排队会一直卡在这里
      return;
    }
    st.mr = mr;

    mr.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };

    mr.onstop = function () {
      if (st.epoch !== ep) return;
      var blob = new Blob(chunks, { type: mr.mimeType || 'audio/webm' });
      // 先把下一段接上，再上传。原来的写法是等上传回来才续录，
      // 那一秒左右麦克风是关着的，每隔 6 秒就会吞掉一句话。
      if (st.running && st.mode === 'api') segment();
      if (blob.size < 3000) { enqueue(ep, myId, ''); return; }
      send(blob).then(function (text) {
        enqueue(ep, myId, text || '');
      }).catch(function (e) {
        enqueue(ep, myId, '');
        say('error', '接口返回失败：' + e.message);
      });
    };

    mr.start();
    st.timer = setTimeout(function () {
      try { if (mr.state === 'recording') mr.stop(); } catch (e) { }
    }, 6000);
  }

  // 按编号顺序出字，避免慢的那段后到、把字幕顺序打乱
  function enqueue(ep, id, text) {
    if (ep !== st.epoch) return;
    st.queue[id] = text;
    while (Object.prototype.hasOwnProperty.call(st.queue, st.nextSeq)) {
      var t = st.queue[st.nextSeq];
      delete st.queue[st.nextSeq];
      st.nextSeq++;
      if (t && cbs.onFinal) cbs.onFinal(t.trim());
    }
  }

  function send(blob) {
    var fd = new FormData();
    fd.append('file', blob, 'chunk.webm');
    fd.append('model', st.model);
    return fetch(st.url, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + st.key },
      body: fd
    }).then(function (res) {
      if (!res.ok) {
        throw new Error('HTTP ' + res.status + (res.status === 401 ? '（Key 不对）' : res.status === 404 ? '（地址或模型名不对）' : ''));
      }
      return res.json();
    }).then(function (data) {
      if (data.text) return data.text;
      if (data.segments && data.segments.length) return data.segments.map(function (s) { return s.text; }).join('');
      if (data.choices && data.choices[0]) return String(data.choices[0].message ? data.choices[0].message.content : '');
      return '';
    });
  }

  /* ---------- 对外接口 ---------- */
  function start(mode, opts) {
    stop();
    opts = opts || {};
    st.url = opts.url || st.url;
    st.key = opts.key || st.key;
    st.model = opts.model || st.model;
    st.mode = mode || 'browser';
    // 新一轮会话：作废上一轮还在路上的分段，重置排队编号
    st.epoch++;
    st.seq = 0;
    st.nextSeq = 0;
    st.queue = {};
    if (st.mode === 'api') return startApi();
    return startBrowser();
  }

  function stop() {
    st.running = false;
    st.epoch++;
    clearTimeout(st.timer);
    if (st.sr) {
      try { st.sr.onend = null; st.sr.stop(); } catch (e) { }
      st.sr = null;
    }
    if (st.mr) {
      try { if (st.mr.state === 'recording') st.mr.stop(); } catch (e) { }
      st.mr = null;
    }
    if (st.stream) {
      st.stream.getTracks().forEach(function (t) { t.stop(); });
      st.stream = null;
    }
    say('idle', '已停止');
  }

  root.HTLive = {
    start: start,
    stop: stop,
    isRunning: function () { return st.running; },
    onFinal: function (fn) { cbs.onFinal = fn; return this; },
    onInterim: function (fn) { cbs.onInterim = fn; return this; },
    onState: function (fn) { cbs.onState = fn; return this; }
  };
})(typeof window !== 'undefined' ? window : globalThis);
