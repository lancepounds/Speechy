/* Voice to text. The browser's own speech recognizer turns speech into text and
   Speechy matches that text against the board's phrases. When the user picks the
   phrase they meant, Speechy saves what the recognizer heard (voiceHeard), so the
   same unclear speech finds that phrase next time. No account or API key is needed.
   Training is saved with the board, so it is included in backups. */
(() => {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const $ = id => document.getElementById(id);
  const dialog = $('voiceDialog');
  const MAX_SAMPLES = 20, MAX_LEN = 200, PAUSE_MS = 3000;
  let rec = null, listening = false, ignoreResults = false, purpose = 'talk';
  let finals = [], pauseTimer = 0, errorShown = false;
  let current = null, trainTarget = '', corpus = [];

  /* ---------- matching: spelling and rough sound, scored 0 to 1 ---------- */
  const norm = s => String(s || '').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  const phon = s => norm(s).split(' ').map(w => {
    w = w.replace(/ph/g, 'f').replace(/[ckqg]/g, 'k').replace(/[bp]/g, 'p').replace(/[dt]/g, 't')
      .replace(/[sz]/g, 's').replace(/[vf]/g, 'f').replace(/[mn]/g, 'n').replace(/h/g, '').replace(/(.)\1+/g, '$1');
    return (w[0] || '') + w.slice(1).replace(/[aeiouyw]/g, '');
  }).join(' ');
  const pairCache = new Map();
  function pairs(s) {
    if (pairCache.has(s)) return pairCache.get(s);
    const m = new Map(), t = ' ' + s + ' ';
    for (let i = 0; i < t.length - 1; i++) { const k = t.slice(i, i + 2); m.set(k, (m.get(k) || 0) + 1); }
    m.total = Math.max(0, t.length - 1);
    if (pairCache.size > 5000) pairCache.clear();
    pairCache.set(s, m); return m;
  }
  function dice(a, b) {
    if (!a || !b) return 0; if (a === b) return 1;
    const A = pairs(a), B = pairs(b); let shared = 0;
    for (const [k, n] of A) shared += Math.min(n, B.get(k) || 0);
    return (2 * shared) / (A.total + B.total || 1);
  }
  const prep = s => ({n: norm(s), p: phon(s)});
  function similar(a, b) {
    if (!a.n || !b.n) return 0;
    if (a.n === b.n) return 1;
    return Math.max(dice(a.n, b.n), 0.92 * dice(a.p, b.p));
  }

  function buildCorpus() {
    const seen = new Set(); corpus = [];
    const add = (text, cat) => {
      const n = norm(text); if (!n || seen.has(n)) return;
      seen.add(n); corpus.push({text, cat, n, p: phon(text)});
    };
    CATS.forEach(cat => {
      if (cat.id === 'recent' || cat.id === 'starred') return;
      try { phrasesFor(cat.id).forEach(p => add(p, cat)); } catch (e) {}
    });
    Object.keys(voiceHeard).forEach(text => add(text, null));
  }

  function rank(heard) {
    const tries = heard.map(prep).filter(h => h.n);
    const taught = {};
    for (const [text, list] of Object.entries(voiceHeard)) taught[norm(text)] = list.map(prep);
    return corpus.map(c => {
      let score = 0;
      for (const h of tries) {
        score = Math.max(score, similar(h, c));
        for (const sample of taught[c.n] || []) {
          const s = similar(h, sample);
          score = Math.max(score, s === 1 ? 1 : s * 0.98);
        }
      }
      return {c, score};
    }).sort((a, b) => b.score - a.score);
  }

  function learn(heard, text) {
    heard = String(heard || '').trim().slice(0, MAX_LEN);
    if (!heard || !text || norm(heard) === norm(text)) return false;
    const list = voiceHeard[text] || (voiceHeard[text] = []);
    if (list.some(h => norm(h) === norm(heard))) return false;
    list.push(heard);
    if (list.length > MAX_SAMPLES) list.splice(0, list.length - MAX_SAMPLES);
    save();
    if (!corpus.some(c => c.n === norm(text))) buildCorpus();
    return true;
  }

  /* ---------- speaking and choices ---------- */
  function tile(text, note, extra, onClick) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'tile' + (extra ? ' ' + extra : '');
    b.style.setProperty('--cat', 'var(--c-now)');
    const main = document.createElement('span'); main.textContent = text;
    const small = document.createElement('small'); small.textContent = note;
    b.append(main, small); b.onclick = onClick; return b;
  }
  function use(text, {from = '', keepChoices = false} = {}) {
    stopListening(true);
    const taught = from ? learn(from, text) : false;
    if (mode === 'build') addToBuffer(text, false);
    else { speak(text); bump(text); }
    $('voiceHeardLine').textContent = (mode === 'build' ? 'Added to your message: “' : 'Said: “') + text + '”'
      + (taught ? '. Speechy will remember how that sounds.' : keepChoices ? '. Not right? Tap the right one.' : '');
    if (!keepChoices) { $('voiceChoices').replaceChildren(); current = null; }
  }
  function showResults(heard) {
    const raw = heard[0];
    current = {raw, heard};
    $('voiceScreen').textContent = raw;
    const best = rank(heard).filter(r => r.score >= 0.3).slice(0, 5);
    const box = $('voiceChoices'); box.replaceChildren();
    best.forEach((r, i) => box.appendChild(tile(r.c.text,
      (i === 0 ? 'Best match' : 'Also close') + (r.c.cat ? ' · ' + r.c.cat.name : ' · Your phrase'),
      i === 0 ? 'voice-best' : '', () => use(r.c.text, {from: raw}))));
    box.appendChild(tile(raw, 'Use the exact words it heard', '', () => use(raw)));
    $('voiceHeardLine').textContent = best.length
      ? 'Tap what you meant. Your choice teaches Speechy your voice.'
      : 'No close phrase. Tap the words it heard, or type what you said below.';
    const top = best[0], next = best[1];
    if (settings.voiceAuto && top && top.score >= 0.85 && (!next || top.score - next.score >= 0.08)) {
      use(top.c.text, {keepChoices: true});
    }
  }

  /* ---------- the browser's speech recognizer ---------- */
  function setUI() {
    const talk = listening && purpose === 'talk', train = listening && purpose === 'train';
    $('voiceMic').setAttribute('aria-pressed', String(talk));
    $('voiceMicLabel').textContent = talk ? 'Listening… tap to stop' : 'Start listening';
    $('voiceTrainRec').setAttribute('aria-pressed', String(train));
    $('voiceTrainRecLabel').textContent = train ? 'Listening… tap when done' : 'Record a sample';
    $('voiceMic').disabled = !Recognition || train;
    $('voiceTrainRec').disabled = !Recognition || talk;
  }
  function liveText(text) { (purpose === 'train' ? $('voiceTrainLive') : $('voiceScreen')).textContent = text; }
  function armPause() { clearTimeout(pauseTimer); pauseTimer = setTimeout(() => { try { rec && rec.stop(); } catch (e) {} }, PAUSE_MS); }
  const problems = {
    'not-allowed': 'Speechy needs permission to use the microphone. Allow it in your browser’s settings for this site, then try again.',
    'service-not-allowed': 'Speech recognition is turned off in this browser or device. Check its settings, then try again.',
    'audio-capture': 'No microphone was found. Check that one is connected and not in use by another app.',
    'network': 'Your browser’s speech recognizer needs an internet connection. You can still type what you said below.',
    'no-speech': 'Didn’t hear anything. Try again, a little closer to the microphone.',
    'language-not-supported': 'This browser can’t recognize English speech here.'
  };
  function startListening(why) {
    if (!Recognition || listening) return;
    if (window.speechSynthesis) speechSynthesis.cancel();
    purpose = why; finals = []; ignoreResults = false; errorShown = false;
    if (why === 'talk') { $('voiceChoices').replaceChildren(); $('voiceHeardLine').textContent = ''; current = null; }
    try {
      rec = new Recognition();
      rec.lang = /^en/i.test(navigator.language || '') ? navigator.language : 'en-US';
      rec.continuous = true; rec.interimResults = true; rec.maxAlternatives = 5;
      rec.onresult = event => {
        if (ignoreResults) return;
        let interim = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i];
          if (result.isFinal) {
            const options = [...result].map(a => a.transcript.trim()).filter(Boolean);
            if (options.length) finals.push(options);
          } else interim += result[0].transcript;
        }
        liveText((finals.map(f => f[0]).join(' ') + ' ' + interim).trim());
        armPause();
      };
      rec.onerror = event => {
        if (event.error === 'aborted') return;
        errorShown = true;
        liveText(problems[event.error] || 'Listening stopped. Try again.');
      };
      rec.onend = finish;
      rec.start(); listening = true; setUI();
      liveText(why === 'train' ? 'Listening… say “' + trainTarget + '”' : 'Listening…');
    } catch (error) {
      rec = null; listening = false; setUI();
      liveText('Could not start listening. Try again.');
    }
  }
  function stopListening(abort) {
    clearTimeout(pauseTimer);
    if (!rec) return;
    if (abort) ignoreResults = true;
    try { abort ? rec.abort() : rec.stop(); } catch (e) {}
  }
  function finish() {
    clearTimeout(pauseTimer);
    const wasFor = purpose, ignored = ignoreResults;
    rec = null; listening = false; setUI();
    if (ignored) return;
    const heard = !finals.length ? [] : finals.length === 1 ? finals[0] : [finals.map(f => f[0]).join(' ')];
    if (wasFor === 'train') { saveSample(heard[0]); return; }
    if (heard.length) showResults(heard);
    else if (!errorShown) $('voiceScreen').textContent = 'Didn’t catch that. Tap Start listening and try again.';
  }

  /* ---------- teach my voice ---------- */
  function choose(text) {
    trainTarget = text;
    $('voiceTrainCurrent').hidden = false;
    $('voiceTrainPhrase').textContent = text;
    $('voiceTrainLive').textContent = '';
    drawSamples();
    $('voiceTrainRec').focus();
  }
  function drawSamples() {
    const list = voiceHeard[trainTarget] || [];
    $('voiceTrainMeter').style.width = Math.min(100, list.length * 20) + '%';
    $('voiceTrainCount').textContent = list.length >= 5
      ? list.length + ' samples. That’s a good start; more always helps.'
      : list.length + ' of about 5 samples';
    const ul = $('voiceTrainList'); ul.replaceChildren();
    if (!list.length) {
      const li = document.createElement('li'); li.textContent = 'No samples yet.'; ul.appendChild(li);
    }
    list.forEach((heard, i) => {
      const li = document.createElement('li');
      const span = document.createElement('span'); span.textContent = '“' + heard + '”';
      const remove = document.createElement('button');
      remove.type = 'button'; remove.className = 'act secondary'; remove.textContent = 'Remove';
      remove.setAttribute('aria-label', 'Remove sample ' + (i + 1));
      remove.onclick = () => {
        list.splice(i, 1);
        if (!list.length) delete voiceHeard[trainTarget];
        save(); drawSamples(); drawTaught();
      };
      li.append(span, remove); ul.appendChild(li);
    });
  }
  function drawTaught() {
    const box = $('voiceTaught'); box.replaceChildren();
    const names = Object.keys(voiceHeard).filter(t => voiceHeard[t].length).sort();
    if (!names.length) {
      const p = document.createElement('p'); p.className = 'settings-hint'; p.style.gridColumn = '1 / -1';
      p.textContent = 'None yet. Every time you tap the phrase you meant on the Talk tab, Speechy learns too.';
      box.appendChild(p); return;
    }
    names.forEach(t => box.appendChild(tile(t, voiceHeard[t].length + (voiceHeard[t].length === 1 ? ' sample' : ' samples'), '', () => choose(t))));
  }
  function saveSample(heard) {
    if (!heard) { if (!errorShown) $('voiceTrainLive').textContent = 'Didn’t catch anything. Try again.'; return; }
    if (norm(heard) === norm(trainTarget)) {
      $('voiceTrainLive').textContent = 'It heard you exactly right: “' + heard + '”. Nothing to teach this time.';
      return;
    }
    learn(heard, trainTarget);
    $('voiceTrainLive').textContent = 'Saved. It heard “' + heard + '”.';
    drawSamples(); drawTaught();
  }
  function findTiles(query, box, onPick, exactNote) {
    box.replaceChildren();
    const q = norm(query); if (!q) return;
    corpus.filter(c => c.n.includes(q)).slice(0, 8)
      .forEach(c => box.appendChild(tile(c.text, c.cat ? c.cat.name : 'Your phrase', '', () => onPick(c.text))));
    if (exactNote) box.appendChild(tile(query.trim(), exactNote, '', () => onPick(query.trim())));
  }

  /* ---------- panel ---------- */
  function setTab(tab) {
    stopListening(true);
    $('voiceTabTalk').setAttribute('aria-pressed', String(tab === 'talk'));
    $('voiceTabTrain').setAttribute('aria-pressed', String(tab === 'train'));
    $('voiceTalk').hidden = tab !== 'talk';
    $('voiceTrain').hidden = tab !== 'train';
    if (tab === 'train') drawTaught();
  }
  $('voiceBtn').onclick = () => {
    buildCorpus(); setTab('talk');
    $('voiceAuto').checked = !!settings.voiceAuto;
    $('voiceSupport').textContent = Recognition
      ? 'Speech is turned into text by your browser’s speech service; some browsers send the audio online to do this. Your voice training stays on this device and in your backups.'
      : 'This browser doesn’t include speech recognition. Try Chrome or Edge, or Safari on iPhone or iPad. You can still type what you said below.';
    if (!Recognition) $('voiceFix').open = true;
    setUI(); dialog.showModal(); (Recognition ? $('voiceMic') : $('voiceFixInput')).focus();
  };
  $('voiceClose').onclick = () => dialog.close();
  dialog.addEventListener('close', () => { stopListening(true); $('voiceBtn').focus(); });
  $('voiceTabTalk').onclick = () => setTab('talk');
  $('voiceTabTrain').onclick = () => setTab('train');
  $('voiceMic').onclick = () => listening ? stopListening(false) : startListening('talk');
  $('voiceTrainRec').onclick = () => listening ? stopListening(false) : trainTarget && startListening('train');
  $('voiceAuto').onchange = event => { settings.voiceAuto = event.target.checked; save(); };
  $('voiceFixInput').addEventListener('input', event => findTiles(event.target.value, $('voiceFixResults'),
    text => { use(text, {from: current && current.raw}); event.target.value = ''; $('voiceFixResults').replaceChildren(); },
    'Say these exact words and remember them'));
  $('voiceTrainFind').addEventListener('input', event => findTiles(event.target.value, $('voiceTrainResults'),
    text => { choose(text); event.target.value = ''; $('voiceTrainResults').replaceChildren(); },
    'Teach this as a new phrase'));
  setUI();
  window.SpeechyVoice = {rank: heard => (buildCorpus(), rank(heard)), learn, norm};
})();
