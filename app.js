/* Choir rehearsal app
 * - Playlist of MusicXML files from ./music, listed in songs.json (written by songlist.py)
 * - Score rendered by OpenSheetMusicDisplay (OSMD)
 * - Audio generated from the MusicXML itself, played with WebAudioFont samples
 * - Mix centred on "my part", remembered per song in localStorage
 * Repeats are NOT followed yet: the score plays straight through as written.
 */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);

  // ---------- storage ----------
  const store = {
    get(k, d) { try { const v = localStorage.getItem('choir.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('choir.' + k, JSON.stringify(v)); } catch { /* ignore */ } },
  };

  // ---------- state ----------
  let song = null;      // parsed score model
  let osmd = null;
  let G = null;         // graphic model (positions on screen)
  let ctx = null, player = null, preset = null, presetKey = null;
  let nodes = [];       // per track {gain, pan}
  let master = null;
  const mix = { mine: -1, mode: store.get('mode', 'louder'), vol: [], mute: [], solo: [], pan: [] };
  const P = { playing: false, posSec: 0, startSec: 0, startCtx: 0, rate: 1, idx: 0, timer: 0, raf: 0, clicks: [], ci: 0 };

  // ---------- anonymous usage log ----------
  // Events go to api/event (a Cloudflare Pages Function writing to D1). A random device ID is kept in this
  // browser; no names, no IP addresses. "Don't count me" on the song list switches it off and deletes the ID.
  // It stops by itself wherever api/event doesn't exist (local testing, the Node server, plain static hosts).
  const usage = {
    live: true,
    get optedOut() { return store.get('noCount', false); },
    device() {
      let id = store.get('device', null);
      if (!id) {
        id = crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
        store.set('device', id);
      }
      return id;
    },
    send(event, data = {}, beacon = false) {
      if (!usage.live || usage.optedOut) return;
      const screen = window.matchMedia('(max-width: 700px), (max-height: 500px)').matches ? 'phone' : 'desktop';
      const body = JSON.stringify({ event, device: usage.device(), screen, ...data });
      if (beacon && navigator.sendBeacon) { navigator.sendBeacon('api/event', new Blob([body], { type: 'text/plain' })); return; }
      fetch('api/event', { method: 'POST', body, keepalive: true, headers: { 'Content-Type': 'application/json' } })
        .then(r => { if ([404, 405, 501, 503].includes(r.status)) usage.live = false; })
        .catch(() => { /* offline: ignore */ });
    },
    setOptOut(off) {
      store.set('noCount', off);
      if (off) { try { localStorage.removeItem('choir.device'); } catch { /* ignore */ } }
    },
  };
  const myPartName = () => (song && mix.mine >= 0 ? song.tracks[mix.mine].name : null);
  // seconds actually played, summed across pauses, seeks and tempo changes; sent as one "listen" event
  const listen = { acc: 0, start: null };
  function flushListen(beacon = false) {
    if (!song || !ctx) return;
    let secs = listen.acc;
    if (listen.start !== null) { secs += ctx.currentTime - listen.start; listen.start = ctx.currentTime; }
    listen.acc = 0;
    if (secs >= 1) usage.send('listen', { song: song.file, part: myPartName(), detail: { seconds: Math.round(secs) } }, beacon);
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushListen(true); });

  // ---------- routing ---------- (started at the end of this file, once everything is defined)
  function route() {
    const h = location.hash;
    if (h.startsWith('#/song/')) openSong(decodeURIComponent(h.slice(7)));
    else showList();
  }

  async function showList() {
    stopPlayback(true);
    flushListen();
    $('#playerView').hidden = true;
    $('#listView').hidden = false;
    $('#songTitle').textContent = '';
    document.title = 'Choir Rehearsal';
    const ul = $('#songList');
    ul.innerHTML = '<li class="muted">Loading...</li>';
    try {
      const songs = await loadSongList();
      ul.innerHTML = '';
      if (!songs.length) ul.innerHTML = '<li class="muted">No songs yet. Put .mxl or .musicxml files in the music folder.</li>';
      for (const s of songs) {
        const li = document.createElement('li');
        const a = document.createElement('a');
        a.href = '#/song/' + encodeURIComponent(s.file);
        const part = store.get('part:' + s.file, null);
        a.innerHTML = `<span></span><span class="part"></span>`;
        a.firstChild.textContent = s.title;
        a.lastChild.textContent = part ? 'Your part: ' + part : '';
        li.appendChild(a);
        ul.appendChild(li);
      }
    } catch (e) {
      ul.innerHTML = '<li class="muted">Could not load the song list (songs.json). Run python3 songlist.py?</li>';
    }
  }

  // songs.json: playlist order and display titles (from music/order.txt)
  let songList = null;
  async function loadSongList() {
    songList = await (await fetch('songs.json', { cache: 'no-store' })).json();
    return songList;
  }
  async function titleFor(file) {
    try { if (!songList) await loadSongList(); } catch { /* fall back to the file name */ }
    return songList?.find(s => s.file === file)?.title || file.replace(/\.(mxl|musicxml|xml)$/i, '');
  }

  // ---------- open a song ----------
  async function openSong(file) {
    stopPlayback(true);
    flushListen();
    $('#listView').hidden = true;
    $('#playerView').hidden = false;
    setStatus('Loading score...');
    try {
      const xml = await loadXmlText('music/' + encodeURIComponent(file));
      song = parseScore(xml);
      song.file = file;
      $('#songTitle').textContent = await titleFor(file);
      document.title = $('#songTitle').textContent + ' - Choir Rehearsal';
      await renderScore(xml);
      setupAudioGraph();
      choosePartOnOpen();
      usage.send('open', { song: song.file, part: myPartName() });
      buildMixerUI();
      applyMode(mix.mode, false);
      P.posSec = 0;
      metroBar = -1;
      setCollapsed(compactDefault());
      updateCursor(0, true);
      $('#barTotal').textContent = song.measures.length ? song.measures[song.measures.length - 1].number : '-';
      setStatus('');
      loadInstrument($('#instrument').value).catch(err => setStatus('Sound failed to load: ' + err.message));
    } catch (e) {
      console.error(e);
      setStatus('Could not open this file: ' + e.message);
    }
  }

  async function loadXmlText(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const buf = await res.arrayBuffer();
    const b = new Uint8Array(buf);
    if (b[0] === 0x50 && b[1] === 0x4b) { // zip = .mxl
      const zip = await JSZip.loadAsync(buf);
      let rootPath = null;
      const container = zip.file('META-INF/container.xml');
      if (container) {
        const c = new DOMParser().parseFromString(await container.async('string'), 'application/xml');
        rootPath = c.querySelector('rootfile')?.getAttribute('full-path');
      }
      if (!rootPath) rootPath = Object.keys(zip.files).find(n => /\.(xml|musicxml)$/i.test(n) && !n.startsWith('META-INF'));
      return await zip.file(rootPath).async('string');
    }
    return new TextDecoder().decode(buf);
  }

  // ---------- MusicXML -> notes ----------
  const STEP = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  const ACCOMP = /piano|klavier|pianoforte|reduction|accomp|organ|orgel|keyboard/i;

  function parseScore(xml) {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    if (doc.querySelector('parsererror')) throw new Error('Not valid MusicXML');
    const partNames = {};
    doc.querySelectorAll('part-list > score-part').forEach(sp => {
      partNames[sp.getAttribute('id')] = (sp.querySelector('part-name')?.textContent || sp.getAttribute('id')).replace(/\s+/g, ' ').trim();
    });
    const partEls = [...doc.querySelectorAll('score-partwise > part')];
    if (!partEls.length) throw new Error('Only "partwise" MusicXML is supported');

    const nMeasures = Math.max(...partEls.map(p => p.querySelectorAll(':scope > measure').length));
    const mDur = new Array(nMeasures).fill(0);
    const mNumber = new Array(nMeasures).fill('');
    const raw = [];      // notes with measure index + offset
    const tempoMarks = []; // {m, off, bpm}
    const timeSig = [];    // per measure index, where it changes: {num, den}

    partEls.forEach((partEl, pi) => {
      const partId = partEl.getAttribute('id');
      let div = 1;
      // <transpose>: semitones from written to sounding pitch, e.g. a tenor written an octave up in a plain treble clef.
      // Some exports (Finale) also add it to a tenor clef that already has the small 8 (<clef-octave-change>), with the
      // notes already at sounding pitch; there the clef has carried the octave, so only the chromatic part applies.
      let trChrom = 0, trOct = 0, clefOct = 0;
      [...partEl.querySelectorAll(':scope > measure')].forEach((mEl, mi) => {
        if (pi === 0) mNumber[mi] = mEl.getAttribute('number') || String(mi + 1);
        let pos = 0, maxPos = 0, lastStart = 0;
        for (const el of mEl.children) {
          switch (el.tagName) {
            case 'attributes': {
              const d = el.querySelector('divisions');
              if (d) div = Number(d.textContent) || div;
              const tr = el.querySelector('transpose');
              if (tr) { trChrom = num(tr, 'chromatic'); trOct = num(tr, 'octave-change'); }
              const clef = el.querySelector('clef');
              if (clef) clefOct = num(clef, 'clef-octave-change');
              const ts = pi === 0 && el.querySelector('time');
              if (ts && !ts.querySelector('senza-misura')) {
                // "3+2" style beats are summed; only the first beats/beat-type pair is used
                const b = (ts.querySelector('beats')?.textContent || '').split('+').reduce((s, x) => s + (Number(x) || 0), 0);
                const bt = Number(ts.querySelector('beat-type')?.textContent);
                if (b > 0 && bt > 0) timeSig[mi] = { num: b, den: bt };
              }
              break;
            }
            case 'backup': pos -= num(el, 'duration') / div; break;
            case 'forward': pos += num(el, 'duration') / div; maxPos = Math.max(maxPos, pos); break;
            case 'direction':
            case 'sound': {
              const snd = el.tagName === 'sound' ? el : el.querySelector('sound');
              let bpm = snd && snd.getAttribute('tempo') ? Number(snd.getAttribute('tempo')) : null;
              if (!bpm) {
                const pm = el.querySelector('metronome per-minute');
                const bu = el.querySelector('metronome beat-unit');
                if (pm && bu) bpm = Number(pm.textContent) * beatUnitQuarters(bu.textContent, !!el.querySelector('metronome beat-unit-dot'));
              }
              if (bpm > 0) tempoMarks.push({ m: mi, off: pos, bpm });
              break;
            }
            case 'note': {
              if (el.querySelector('grace') || el.querySelector('cue')) break;
              const dur = num(el, 'duration') / div;
              const isChord = !!el.querySelector('chord');
              const start = isChord ? lastStart : pos;
              const pitch = el.querySelector('pitch');
              if (pitch && !el.querySelector('rest')) {
                const step = pitch.querySelector('step').textContent.trim();
                const alter = Math.round(Number(pitch.querySelector('alter')?.textContent || 0));
                const octave = Number(pitch.querySelector('octave').textContent);
                const ties = [...el.querySelectorAll(':scope > tie')].map(t => t.getAttribute('type'));
                raw.push({
                  partId, voice: (el.querySelector('voice')?.textContent || '1').trim(),
                  midi: (octave + 1) * 12 + STEP[step] + alter + trChrom + (clefOct ? 0 : 12 * trOct),
                  m: mi, off: start, dur,
                  tieStart: ties.includes('start'), tieStop: ties.includes('stop'),
                });
              }
              if (!isChord) { lastStart = pos; pos += dur; }
              maxPos = Math.max(maxPos, pos);
              break;
            }
          }
        }
        mDur[mi] = Math.max(mDur[mi], maxPos);
      });
    });

    // measure start positions (quarters)
    const measures = [];
    let q = 0;
    let ts = { num: 4, den: 4 };
    for (let i = 0; i < nMeasures; i++) {
      if (timeSig[i]) ts = timeSig[i];
      measures.push({ index: i, number: mNumber[i], startQ: q, durQ: mDur[i], ts });
      q += mDur[i];
    }
    const totalQ = q;

    // tempo map
    const tm = new Map();
    for (const t of tempoMarks) tm.set(measures[t.m].startQ + t.off, t.bpm);
    let tempos = [...tm.entries()].map(([q, bpm]) => ({ q, bpm })).sort((a, b) => a.q - b.q);
    if (!tempos.length || tempos[0].q > 0) tempos.unshift({ q: 0, bpm: tempos[0]?.bpm || 90 });
    let sec = 0;
    tempos.forEach((t, i) => { if (i) sec += (t.q - tempos[i - 1].q) * 60 / tempos[i - 1].bpm; t.sec = sec; });

    // absolute positions, tie merging
    let notes = raw.map(n => ({ ...n, q: measures[n.m].startQ + n.off }))
      .sort((a, b) => a.q - b.q || a.midi - b.midi);
    const open = new Map();
    const merged = [];
    for (const n of notes) {
      const key = n.partId + '|' + n.voice + '|' + n.midi;
      const prev = open.get(key);
      if (n.tieStop && prev && Math.abs(prev.q + prev.dur - n.q) < 1e-6) {
        prev.dur += n.dur;
        if (!n.tieStart) open.delete(key);
        continue;
      }
      merged.push(n);
      if (n.tieStart) open.set(key, n); else open.delete(key);
    }
    notes = merged;

    // Tracks. A part becomes one track, unless its name lists several voices
    // ("Sopran Alt", "S/A", "Tenor & Bass") - then it is split into lines by pitch, bar by bar,
    // because notation programs number the voice layers inconsistently.
    const parts = partEls.map(p => ({ id: p.getAttribute('id'), name: partNames[p.getAttribute('id')] || p.getAttribute('id') }));
    const VOICE_WORD = /^(s|a|t|b|sop|soprano?|alto?|alt|ten|tenor|bass?|baß|bariton[e]?|mezzo|cantus|altus|tenore?|bassus|superius|quintus|sextus|discantus|[ivx]+|\d)$/i;
    const tracks = [];
    const noteKeyToTrack = new Map(); // `${partId}|${m}|${voice}` -> track index (for colouring)
    for (const part of parts) {
      if (ACCOMP.test(part.name)) continue; // rehearsal piano etc: not sung, not played
      const pn = notes.filter(n => n.partId === part.id);
      if (!pn.length) continue;
      const words = part.name.split(/\s*(?:\/|&|,|\+|\band\b|\bund\b)\s*|\s+/i).filter(Boolean);
      const splittable = words.length >= 2 && words.length <= 4 && words.every(w => VOICE_WORD.test(w)) && !words.some(w => /^([ivx]+|\d)$/i.test(w));
      const k = splittable ? words.length : 1;
      const base = tracks.length;
      for (let i = 0; i < k; i++) tracks.push({ index: base + i, name: k === 1 ? part.name : words[i], partId: part.id });
      if (k === 1) {
        for (const n of pn) { n.tracks = [base]; noteKeyToTrack.set(`${part.id}|${n.m}|${n.voice}`, base); }
        continue;
      }
      // split by pitch within each bar
      const byM = new Map();
      for (const n of pn) { if (!byM.has(n.m)) byM.set(n.m, []); byM.get(n.m).push(n); }
      for (const [m, ns] of byM) {
        const byV = new Map();
        for (const n of ns) { if (!byV.has(n.voice)) byV.set(n.voice, []); byV.get(n.voice).push(n); }
        const vs = [...byV.entries()].map(([v, list]) => ({ v, list, mean: list.reduce((s, n) => s + n.midi, 0) / list.length }))
          .sort((a, b) => b.mean - a.mean);
        if (vs.length >= 2) {
          const top = vs[0].mean, bottom = vs[vs.length - 1].mean;
          vs.forEach((x, i) => {
            let line;
            if (i === 0) line = 0;
            else if (i === vs.length - 1) line = k - 1;
            else line = Math.round(((top - x.mean) / Math.max(1e-6, top - bottom)) * (k - 1));
            for (const n of x.list) n.tracks = [base + line];
            noteKeyToTrack.set(`${part.id}|${m}|${x.v}`, base + line);
          });
        } else {
          // one layer: chords are split top-to-bottom, single notes are sung by all lines (unison)
          const byQ = new Map();
          for (const n of vs[0].list) { if (!byQ.has(n.q)) byQ.set(n.q, []); byQ.get(n.q).push(n); }
          for (const grp of byQ.values()) {
            grp.sort((a, b) => b.midi - a.midi);
            if (grp.length === 1) grp[0].tracks = tracks.slice(base, base + k).map(t => t.index);
            else grp.forEach((n, i) => { n.tracks = [base + Math.round((i / (grp.length - 1)) * (k - 1))]; });
          }
          noteKeyToTrack.set(`${part.id}|${m}|${vs[0].v}`, base);
        }
      }
    }
    // make names unique
    const seen = {};
    tracks.forEach(t => { seen[t.name] = (seen[t.name] || 0) + 1; });
    const cnt = {};
    tracks.forEach(t => { if (seen[t.name] > 1) { cnt[t.name] = (cnt[t.name] || 0) + 1; t.name += ' ' + cnt[t.name]; } });

    const qToSec = qq => {
      let t = tempos[0];
      for (const x of tempos) { if (x.q <= qq) t = x; else break; }
      return t.sec + (qq - t.q) * 60 / t.bpm;
    };
    const events = [];
    for (const n of notes) {
      const s = qToSec(n.q);
      for (const t of n.tracks || []) events.push({ sec: s, durSec: qToSec(n.q + n.dur) - s, midi: n.midi, track: t });
    }
    events.sort((a, b) => a.sec - b.sec);
    measures.forEach(m => { m.startSec = qToSec(m.startQ); });

    const bpmAtQ = qq => {
      let t = tempos[0];
      for (const x of tempos) { if (x.q <= qq + 1e-9) t = x; else break; }
      return t.bpm;
    };
    return { parts, tracks, noteKeyToTrack, measures, tempos, events, totalQ, totalSec: qToSec(totalQ), qToSec, bpmAtQ };
  }

  function num(el, sel) { return Number(el.querySelector(sel)?.textContent || 0); }
  function beatUnitQuarters(u, dot) {
    const m = { whole: 4, half: 2, quarter: 1, eighth: 0.5, '16th': 0.25 }[u.trim()] || 1;
    return dot ? m * 1.5 : m;
  }

  // ---------- score rendering ----------
  async function renderScore(xml) {
    const el = $('#score');
    el.innerHTML = '';
    osmd = new opensheetmusicdisplay.OpenSheetMusicDisplay(el, {
      autoResize: false,
      backend: 'svg',
      pageFormat: 'Endless',
      drawTitle: true,
      drawComposer: true,
      drawCredits: false,
      drawPartNames: true,
      drawMeasureNumbers: true,
      measureNumberInterval: 1,
      drawMeasureNumbersOnlyAtSystemStart: false,
      followCursor: false,
    });
    await osmd.load(xml);
    for (const inst of osmd.Sheet.Instruments) if (ACCOMP.test(inst.Name || '')) inst.Visible = false;
    osmd.zoom = window.innerWidth < 700 ? 0.7 : 0.95;
    osmd.render();
    buildGraphics();
  }

  function buildGraphics() {
    const U = 10 * osmd.zoom;
    const svg = $('#score svg');
    const wrap = $('#scoreWrap').getBoundingClientRect();
    const sr = svg.getBoundingClientRect();
    const ox = sr.left - wrap.left, oy = sr.top - wrap.top;
    const instruments = osmd.Sheet.Instruments;
    const measures = [];
    const list = osmd.GraphicSheet.MeasureList;
    list.forEach((staves, mi) => {
      const cols = new Map();
      let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
      const staffBoxes = [];
      const noteEls = [];
      staves.forEach(gm => {
        if (!gm || gm.ParentStaff?.ParentInstrument?.Visible === false) return;
        const ps = gm.PositionAndShape;
        const x = ps.AbsolutePosition.x * U + ox, y = ps.AbsolutePosition.y * U + oy;
        const w = ps.Size.width * U;
        left = Math.min(left, x); right = Math.max(right, x + w);
        top = Math.min(top, y); bottom = Math.max(bottom, y + 4 * U);
        const instIdx = instruments.indexOf(gm.ParentStaff.ParentInstrument);
        const partId = song.parts[instIdx]?.id;
        staffBoxes.push({ partId, x, y, w });
        for (const se of gm.staffEntries) {
          const q = se.relInMeasureTimestamp.RealValue * 4;
          const sx = se.PositionAndShape.AbsolutePosition.x * U + ox;
          if (!cols.has(q) || sx < cols.get(q)) cols.set(q, sx);
          for (const gve of se.graphicalVoiceEntries) {
            for (const gn of gve.notes) {
              const sn = gn.sourceNote;
              if (!sn || sn.isRest?.()) continue;
              let el = null;
              try { el = gn.getSVGGElement?.(); } catch { /* ignore */ }
              if (!el) continue;
              let track;
              try { track = song.noteKeyToTrack.get(`${partId}|${mi}|${sn.ParentVoiceEntry.ParentVoice.VoiceId}`); } catch { /* ignore */ }
              if (track === undefined) {
                const tr = song.tracks.filter(t => t.partId === partId);
                if (tr.length === 1) track = tr[0].index;
              }
              noteEls.push({ q, el, track });
            }
          }
        }
      });
      measures.push({
        cols: [...cols.entries()].map(([q, x]) => ({ q, x })).sort((a, b) => a.q - b.q),
        left, right, top, bottom, staffBoxes, noteEls,
      });
    });
    G = { U, measures };
    drawPartHighlight();
    colorNotes();
  }

  function drawPartHighlight() {
    const ov = $('#overlay');
    ov.querySelectorAll('.parthl').forEach(e => e.remove());
    if (!G || mix.mine < 0) return;
    const t = song.tracks[mix.mine];
    const frag = document.createDocumentFragment();
    for (const m of G.measures) {
      for (const sb of m.staffBoxes) {
        if (sb.partId !== t.partId) continue;
        const d = document.createElement('div');
        d.className = 'parthl';
        Object.assign(d.style, { left: sb.x + 'px', top: (sb.y - 1.5 * G.U) + 'px', width: sb.w + 'px', height: (7 * G.U) + 'px' });
        frag.appendChild(d);
      }
    }
    ov.insertBefore(frag, ov.firstChild);
  }

  function paint(el, color) {
    el.querySelectorAll('path, rect').forEach(p => {
      if (p.getAttribute('fill') !== 'none') p.setAttribute('fill', color);
      if (p.getAttribute('stroke') && p.getAttribute('stroke') !== 'none') p.setAttribute('stroke', color);
    });
  }
  function baseColor(n) { return n.track === mix.mine && mix.mine >= 0 ? getVar('--mine') : '#000000'; }
  function colorNotes() {
    if (!G) return;
    for (const m of G.measures) for (const n of m.noteEls) paint(n.el, baseColor(n));
    lit = [];
  }
  function getVar(v) { return getComputedStyle(document.documentElement).getPropertyValue(v).trim(); }

  // ---------- cursor / following ----------
  let lit = [];
  let lastKey = '';
  let lastTop = -1;
  function measureAtSec(s) {
    const ms = song.measures;
    let lo = 0, hi = ms.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (ms[mid].startSec <= s + 1e-6) lo = mid; else hi = mid - 1; }
    return lo;
  }
  function secToQ(s) {
    const t = [...song.tempos].reverse().find(x => x.sec <= s + 1e-9) || song.tempos[0];
    return t.q + (s - t.sec) * t.bpm / 60;
  }
  function updateCursor(s, force) {
    if (!G || !song.measures.length) return;
    const mi = measureAtSec(s);
    const m = song.measures[mi], gm = G.measures[mi];
    $('#barNow').textContent = m.number;
    metroInfo(false);
    if (!gm || !gm.cols.length) return;
    const off = secToQ(s) - m.startQ;
    let col = gm.cols[0];
    for (const c of gm.cols) { if (c.q <= off + 1e-6) col = c; else break; }
    const key = mi + ':' + col.q;
    if (key === lastKey && !force) return;
    lastKey = key;
    const cur = $('#cursor');
    cur.hidden = false;
    Object.assign(cur.style, { left: col.x + 'px', top: (gm.top - 2 * G.U) + 'px', height: (gm.bottom - gm.top + 4 * G.U) + 'px' });
    // note highlight
    for (const n of lit) paint(n.el, baseColor(n));
    lit = gm.noteEls.filter(n => Math.abs(n.q - col.q) < 1e-6);
    for (const n of lit) paint(n.el, getVar('--now'));
    // follow: keep the current line in view
    if (gm.top !== lastTop || force) {
      lastTop = gm.top;
      const wrapTop = $('#scoreWrap').getBoundingClientRect().top + window.scrollY;
      const controlsH = $('.controls').getBoundingClientRect().bottom;
      const yDoc = wrapTop + gm.top - 2 * G.U;
      const visTop = window.scrollY + controlsH, visBottom = window.scrollY + window.innerHeight;
      const lineBottom = wrapTop + gm.bottom;
      if (yDoc < visTop || lineBottom > visBottom - 40 || force) {
        if (!(force && yDoc >= visTop && lineBottom <= visBottom)) {
          window.scrollTo({ top: Math.max(0, yDoc - controlsH - 12), behavior: force ? 'auto' : 'smooth' });
        }
      }
    }
  }

  // click to jump
  $('#scoreWrap').addEventListener('click', ev => {
    if (!G) return;
    const r = $('#scoreWrap').getBoundingClientRect();
    const x = ev.clientX - r.left, y = ev.clientY - r.top;
    let best = null;
    G.measures.forEach((m, mi) => {
      if (x >= m.left && x <= m.right && y >= m.top - 3 * G.U && y <= m.bottom + 3 * G.U) best = mi;
    });
    if (best === null) return;
    const gm = G.measures[best];
    let col = gm.cols[0];
    for (const c of gm.cols) if (Math.abs(c.x - x) < Math.abs(col.x - x)) col = c;
    const q = song.measures[best].startQ + (col ? col.q : 0);
    seek(song.qToSec(q));
  });

  // ---------- audio ----------
  function setupAudioGraph() {
    if (!ctx) {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      player = new WebAudioFontPlayer();
      master = ctx.createGain();
      master.gain.value = 0.9;
      master.connect(ctx.destination);
      metro.gain = ctx.createGain();
      metro.gain.connect(master);
      refreshMetro();
    }
    nodes.forEach(n => { try { n.gain.disconnect(); n.pan.disconnect(); } catch { /* ignore */ } });
    nodes = song.tracks.map(() => {
      const gain = ctx.createGain();
      const pan = ctx.createStereoPanner();
      gain.connect(pan); pan.connect(master);
      return { gain, pan };
    });
  }

  function loadInstrument(key) {
    store.set('instrument', key);
    const varName = '_tone_' + key;
    const done = () => { preset = window[varName]; presetKey = key; player.adjustPreset(ctx, preset); };
    if (window[varName]) { done(); return Promise.resolve(); }
    setStatus('Loading sound...');
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'vendor/sounds/' + key + '.js';
      s.onload = () => { done(); setStatus(''); resolve(); };
      s.onerror = () => reject(new Error(key));
      document.head.appendChild(s);
    });
  }

  // ---------- metronome ----------
  // Follows the score's time signatures and tempo changes. The click unit is the bar's natural beat
  // (dotted beat in compound time), then halved/thirded while slower than 60 clicks a minute, or grouped
  // (2 beats, or the whole bar) while faster than 180. Judged at the speed you actually hear (tempo slider).
  const METRO_MIN = 60, METRO_MAX = 180;
  const metro = { on: false, vol: store.get('metroVol', 0.6), gain: null, srcs: [] };
  const near = (x, b) => Math.abs(x / b - Math.round(x / b)) < 1e-6;
  const UNIT_NAME = { 4: 'semibreve', 3: 'dotted minim', 2: 'minim', 1.5: 'dotted crotchet', 1: 'crotchet', 0.75: 'dotted quaver', 0.5: 'quaver', 0.25: 'semiquaver', 0.125: 'demisemiquaver' };

  function clickUnit(m, rate) {
    const { num, den } = m.ts;
    const barQ = num * 4 / den;
    const compound = num > 3 && num % 3 === 0 && den >= 8;
    const natural = compound ? 12 / den : 4 / den; // quarters
    const bpmQ = song.bpmAtQ(m.startQ) * rate;     // crotchets a minute, as heard
    let beat = natural, split = compound ? 3 : 2;
    for (let g = 0; g < 6 && bpmQ / beat > METRO_MAX; g++) {
      if (beat * 2 <= barQ + 1e-6 && near(barQ, beat * 2)) beat *= 2;
      else if (beat < barQ - 1e-6) beat = barQ;   // e.g. fast 3/4: one click a bar
      else break;
    }
    for (let g = 0; g < 6 && bpmQ / beat < METRO_MIN; g++) { beat /= split; split = 2; }
    return { beat, natural, barQ, perMin: bpmQ / beat };
  }

  function buildClicks(rate) {
    const out = [];
    song.measures.forEach((m, i) => {
      if (m.durQ <= 0) return;
      const { beat, natural, barQ } = clickUnit(m, rate);
      // a short first bar is a pickup: line its beats up with the end of the bar
      const pickup = i === 0 && m.durQ < barQ - 1e-6;
      const shift = pickup ? barQ - m.durQ : 0; // position in an imaginary full bar = offset + shift
      let o = pickup ? ((m.durQ - barQ) % beat + beat) % beat : 0;
      for (; o < m.durQ - 1e-6; o += beat) {
        const rel = o + shift;
        const level = near(rel, barQ) || rel < 1e-6 ? 'bar' : near(rel, natural) || beat >= natural ? 'beat' : 'sub';
        out.push({ sec: song.qToSec(m.startQ + o), level });
      }
    });
    return out;
  }

  // Short pitched "tick" like a MIDI / DAW metronome; higher and louder on beat 1 of the bar
  function clickAt(t, level) {
    const o = ctx.createOscillator(), g = ctx.createGain();
    const f = level === 'bar' ? 2000 : 1500;
    const peak = level === 'bar' ? 1 : level === 'beat' ? 0.5 : 0.25;
    o.type = 'sine';
    o.frequency.setValueAtTime(f * 1.4, t);
    o.frequency.exponentialRampToValueAtTime(f, t + 0.008);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.045);
    o.connect(g); g.connect(metro.gain);
    o.start(t); o.stop(t + 0.06);
    metro.srcs.push(o);
    o.onended = () => { const k = metro.srcs.indexOf(o); if (k >= 0) metro.srcs.splice(k, 1); };
  }
  function cancelClicks() {
    for (const o of metro.srcs) { try { o.stop(); } catch { /* ignore */ } }
    metro.srcs = [];
  }
  function refreshMetro() {
    $('#metroBtn').classList.toggle('on', metro.on);
    $('#metroBtn').setAttribute('aria-pressed', String(metro.on));
    $('#metroVol').value = metro.vol;
    if (metro.gain) metro.gain.gain.setTargetAtTime(metro.on ? metro.vol * 1.2 : 0, ctx.currentTime, 0.01);
    metroInfo(true);
  }
  let metroBar = -1;
  function metroInfo(force) {
    if (!song || !song.measures.length) return;
    const mi = measureAtSec(curSec());
    if (mi === metroBar && !force) return;
    metroBar = mi;
    if (!metro.on) { $('#metroInfo').textContent = ''; return; }
    const u = clickUnit(song.measures[mi], P.rate);
    const name = UNIT_NAME[u.beat] || (u.beat * 4 + ' beats');
    $('#metroInfo').textContent = `${name} = ${Math.round(u.perMin)}`;
  }
  $('#metroBtn').addEventListener('click', () => { metro.on = !metro.on; refreshMetro(); });
  $('#metroVol').addEventListener('input', e => {
    metro.vol = Number(e.target.value);
    store.set('metroVol', metro.vol);
    refreshMetro();
  });

  function curSec() {
    return P.playing ? P.startSec + (ctx.currentTime - P.startCtx) * P.rate : P.posSec;
  }

  async function play() {
    if (!song || P.playing) return;
    if (ctx.state !== 'running') await ctx.resume();
    if (!preset) await loadInstrument($('#instrument').value);
    if (P.posSec >= song.totalSec - 0.01) P.posSec = 0;
    P.startSec = P.posSec;
    P.startCtx = ctx.currentTime + 0.08;
    const ev = song.events;
    P.idx = 0;
    while (P.idx < ev.length && ev[P.idx].sec < P.startSec - 1e-4) P.idx++;
    P.clicks = buildClicks(P.rate);
    P.ci = 0;
    while (P.ci < P.clicks.length && P.clicks[P.ci].sec < P.startSec - 1e-4) P.ci++;
    P.playing = true;
    listen.start = P.startCtx;
    $('#playBtn').textContent = 'Pause';
    schedule();
    P.timer = setInterval(schedule, 60);
    const loop = () => {
      if (!P.playing) return;
      const s = curSec();
      if (s >= song.totalSec) { stopPlayback(false); flushListen(); P.posSec = 0; updateCursor(0, true); setCollapsed(compactDefault()); return; }
      updateCursor(Math.max(0, s));
      P.raf = requestAnimationFrame(loop);
    };
    P.raf = requestAnimationFrame(loop);
  }

  function schedule() {
    const ev = song.events;
    const horizon = ctx.currentTime + 0.5;
    while (P.idx < ev.length) {
      const e = ev[P.idx];
      const when = P.startCtx + (e.sec - P.startSec) / P.rate;
      if (when > horizon) break;
      if (when >= ctx.currentTime - 0.03) {
        const dur = Math.max(0.05, e.durSec / P.rate - 0.03);
        player.queueWaveTable(ctx, nodes[e.track].gain, preset, Math.max(when, ctx.currentTime), e.midi, dur, 0.5);
      }
      P.idx++;
    }
    // clicks are always scheduled; the metronome button just opens or closes their gain
    const cl = P.clicks;
    while (P.ci < cl.length) {
      const c = cl[P.ci];
      const when = P.startCtx + (c.sec - P.startSec) / P.rate;
      if (when > horizon) break;
      if (when >= ctx.currentTime - 0.01) clickAt(Math.max(when, ctx.currentTime), c.level);
      P.ci++;
    }
  }

  function pause() {
    if (!P.playing) return;
    P.posSec = Math.max(0, curSec());
    stopPlayback(false);
  }

  function stopPlayback(resetPos) {
    if (listen.start !== null && ctx) { listen.acc += Math.max(0, ctx.currentTime - listen.start); listen.start = null; }
    P.playing = false;
    clearInterval(P.timer);
    cancelAnimationFrame(P.raf);
    if (player && ctx) player.cancelQueue(ctx);
    cancelClicks();
    $('#playBtn').textContent = 'Play';
    if (resetPos) P.posSec = 0;
  }

  function seek(s) {
    const was = P.playing;
    if (was) stopPlayback(false);
    P.posSec = Math.max(0, Math.min(s, song.totalSec));
    updateCursor(P.posSec, true);
    if (was) play();
  }

  // ---------- my part + mix ----------
  const norm = s => s.toLowerCase().replace(/ß/g, 'ss').replace(/[^a-z0-9 ]/g, '');
  function choosePartOnOpen() {
    const saved = store.get('part:' + song.file, null);
    let idx = song.tracks.findIndex(t => t.name === saved);
    let note = '';
    if (idx < 0) {
      const last = store.get('lastPart', null);
      if (last) {
        const nl = norm(last);
        idx = song.tracks.findIndex(t => norm(t.name) === nl);
        if (idx < 0) idx = song.tracks.findIndex(t => norm(t.name).slice(0, 3) === nl.slice(0, 3));
        if (idx >= 0) note = 'Guessed from your last song - change it if wrong.';
      }
      if (idx >= 0) savePart(idx);
    }
    mix.mine = idx;
    const sel = $('#partSelect');
    sel.innerHTML = '<option value="-1">Choose your part...</option>' +
      song.tracks.map(t => `<option value="${t.index}">${escapeHtml(t.name)}</option>`).join('');
    sel.value = String(idx);
    $('#partNote').textContent = idx < 0 ? 'Pick your part to centre the mix on it.' : note;
  }
  function savePart(idx) {
    store.set('part:' + song.file, song.tracks[idx].name);
    store.set('lastPart', song.tracks[idx].name);
  }

  $('#partSelect').addEventListener('change', e => {
    mix.mine = Number(e.target.value);
    if (mix.mine >= 0) savePart(mix.mine);
    if (mix.mine >= 0) usage.send('part', { song: song.file, part: myPartName() });
    $('#partNote').textContent = mix.mine < 0 ? 'Pick your part to centre the mix on it.' : '';
    buildMixerUI();
    applyMode(mix.mode, false);
    drawPartHighlight();
    colorNotes();
    lastKey = '';
    updateCursor(curSec(), false);
  });

  const MODES = {
    louder: { mine: [1.0, 0], other: [0.3, 0] },
    without: { mine: [0, 0], other: [0.8, 0] },
    only: { mine: [1.0, 0], other: [0, 0] },
    split: { mine: [1.0, -0.8], other: [0.6, 0.8] },
  };
  function applyMode(mode, save = true) {
    mix.mode = mode;
    if (save) store.set('mode', mode);
    const n = song.tracks.length;
    mix.mute = new Array(n).fill(false);
    mix.solo = new Array(n).fill(false);
    for (let i = 0; i < n; i++) {
      const [v, p] = mix.mine < 0 ? [0.8, 0] : (i === mix.mine ? MODES[mode].mine : MODES[mode].other);
      mix.vol[i] = v; mix.pan[i] = p;
    }
    document.querySelectorAll('#modes button').forEach(b => {
      b.classList.toggle('on', mix.mine >= 0 && b.dataset.mode === mode);
      b.disabled = mix.mine < 0;
    });
    refreshMixer();
  }
  document.querySelectorAll('#modes button').forEach(b => b.addEventListener('click', () => applyMode(b.dataset.mode)));

  function buildMixerUI() {
    const box = $('#mixer');
    box.innerHTML = '';
    song.tracks.forEach((t, i) => {
      const d = document.createElement('div');
      d.className = 'track' + (i === mix.mine ? ' mine' : '');
      d.innerHTML = `<span class="name"></span>
        <button data-k="mute" title="Mute">M</button>
        <button data-k="solo" title="Solo">S</button>
        <input type="range" min="0" max="1" step="0.05" title="Volume">`;
      d.querySelector('.name').textContent = t.name + (i === mix.mine ? ' (you)' : '');
      d.querySelector('[data-k=mute]').onclick = () => { mix.mute[i] = !mix.mute[i]; refreshMixer(); };
      d.querySelector('[data-k=solo]').onclick = () => { mix.solo[i] = !mix.solo[i]; refreshMixer(); };
      d.querySelector('input').oninput = e => { mix.vol[i] = Number(e.target.value); refreshMixer(); };
      box.appendChild(d);
    });
  }
  function refreshMixer() {
    const anySolo = mix.solo.some(Boolean);
    [...$('#mixer').children].forEach((d, i) => {
      d.querySelector('[data-k=mute]').classList.toggle('on', mix.mute[i]);
      d.querySelector('[data-k=solo]').classList.toggle('on', mix.solo[i]);
      d.querySelector('input').value = mix.vol[i];
      const g = (anySolo ? mix.solo[i] : !mix.mute[i]) ? mix.vol[i] : 0;
      if (nodes[i]) {
        nodes[i].gain.gain.setTargetAtTime(g, ctx.currentTime, 0.02);
        nodes[i].pan.pan.setTargetAtTime(mix.pan[i], ctx.currentTime, 0.02);
      }
    });
  }

  // ---------- collapsing the controls ----------
  // Collapsed while playing (any screen), and by default on phones (portrait or landscape).
  // Pausing or stopping returns to the default for the screen. Not remembered between visits.
  const compactMQ = window.matchMedia('(max-width: 700px), (max-height: 500px)');
  const compactDefault = () => compactMQ.matches;
  function setCollapsed(c) {
    const box = $('#controls');
    if (box.classList.contains('collapsed') === c) return;
    box.classList.toggle('collapsed', c);
    $('#toggleControls').setAttribute('aria-expanded', String(!c));
    $('.tl-verb').textContent = c ? 'Show' : 'Hide';
    $('#moreControls').inert = c;
    // the score follower keeps the current line just under the controls: re-check once they've moved
    setTimeout(() => { lastTop = -1; updateCursor(curSec(), false); }, 320);
  }
  compactMQ.addEventListener('change', () => { if (!P.playing) setCollapsed(compactDefault()); });
  $('#toggleControls').addEventListener('click', () => setCollapsed(!$('#controls').classList.contains('collapsed')));
  function userPlay() {
    if (!song || P.playing) return;
    const bar = song.measures.length ? song.measures[measureAtSec(P.posSec >= song.totalSec - 0.01 ? 0 : P.posSec)].number : null;
    usage.send('play', { song: song.file, part: myPartName(), detail: { mode: mix.mine >= 0 ? mix.mode : null, tempo: P.rate, metronome: metro.on, bar } });
    setCollapsed(true);
    play();
  }
  function userPause() { pause(); flushListen(); setCollapsed(compactDefault()); }
  function userToggle() { P.playing ? userPause() : userPlay(); }

  // ---------- controls ----------
  $('#playBtn').addEventListener('click', userToggle);
  $('#stopBtn').addEventListener('click', () => { stopPlayback(true); flushListen(); updateCursor(0, true); setCollapsed(compactDefault()); });
  metroInfo(true);
  refreshMetro();
  $('#tempo').value = store.get('tempo', 1);
  P.rate = Number($('#tempo').value);
  tempoLabel();
  $('#tempo').addEventListener('input', e => {
    const was = P.playing;
    if (was) pause();
    P.rate = Number(e.target.value);
    store.set('tempo', P.rate);
    tempoLabel();
    metroInfo(true);
    if (was) play();
  });
  function tempoLabel() { $('#tempoLabel').textContent = Math.round(P.rate * 100) + '%'; }
  $('#instrument').value = store.get('instrument', '0000_FluidR3_GM_sf2_file');
  $('#instrument').addEventListener('change', async e => {
    const was = P.playing;
    if (was) pause();
    await loadInstrument(e.target.value);
    if (was) play();
  });

  document.addEventListener('keydown', e => {
    if ($('#playerView').hidden || e.target.matches('input, select, textarea')) return;
    if (e.code === 'Space') { e.preventDefault(); userToggle(); }
    else if (e.code === 'ArrowRight' || e.code === 'ArrowLeft') {
      e.preventDefault();
      const mi = measureAtSec(curSec()) + (e.code === 'ArrowRight' ? 1 : -1);
      const m = song.measures[Math.max(0, Math.min(song.measures.length - 1, mi))];
      seek(m.startSec);
    }
  });

  let rz = 0;
  window.addEventListener('resize', () => {
    clearTimeout(rz);
    rz = setTimeout(() => {
      if (!osmd || $('#playerView').hidden) return;
      osmd.render();
      buildGraphics();
      lastKey = ''; lastTop = -1;
      updateCursor(curSec(), false);
    }, 300);
  });

  function setStatus(t) { $('#status').textContent = t; }
  function escapeHtml(s) { return s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

  // "Don't count me" note on the song list (hidden where nothing is counted)
  function refreshCountNote() {
    $('#countNote').hidden = !usage.live;
    $('#countText').textContent = usage.optedOut ? 'You are not being counted on this device.' : 'Anonymous usage is counted to help improve this app.';
    $('#countToggle').textContent = usage.optedOut ? 'Count me again' : "Don't count me";
  }
  $('#countToggle').addEventListener('click', () => { usage.setOptOut(!usage.optedOut); refreshCountNote(); });
  refreshCountNote();

  window.addEventListener('hashchange', route);
  route();

  // expose for debugging
  window.__choir = { get song() { return song; }, get G() { return G; }, get osmd() { return osmd; }, P, mix, metro, buildClicks, clickUnit };
})();
