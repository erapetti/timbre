// Página del visitante (SPECS 6). Va inline en el HTML y tiene que seguir siendo ES2017:
// sin `?.`, `??`, spread de objetos ni `catch` sin parámetro (Samsung Internet 12, Safari 14).
function visitorPage(cfg) {
  'use strict';
  const ES = {
    home: 'Tocá para avisar que llegaste', bell: 'Tocar el timbre', ringing: 'Avisando en la casa…', privacy: 'Privacidad',
    going: 'Alguien de la casa va para la puerta', since: 'Avisó hace {t}',
    going_no_call: 'Alguien de la casa va para la puerta y no puede atender la llamada ahora', arriving: 'Alguien de la casa está llegando',
    contacting_owner: 'Alguien de la casa va para la puerta. Intentando comunicarte…', call_retrying: 'No se pudo conectar, reintentando…',
    call_failed: 'No se pudo conectar la llamada', voice: 'Llamada de voz', video: 'Videollamada', cancel: 'Cancelar', again: 'Volver a timbrar', againIn: 'Volver a timbrar ({t})',
    reminded: 'Volvimos a avisar', permAudio: 'Tu navegador te va a pedir acceso al micrófono para hablar con la casa',
    permVideo: 'Tu navegador te va a pedir acceso al micrófono y a la cámara para hablar con la casa',
    deniedAudio: 'No pudimos acceder al micrófono', deniedVideo: 'No pudimos acceder al micrófono o a la cámara',
    deniedHelp: 'Podés seguir esperando o habilitarlo en la configuración del navegador.', retry: 'Reintentar', skip: 'Seguir sin llamada',
    calling: 'Llamando a la casa…', connecting: 'Conectando…', incall: 'Hablando con la casa', reconnecting: 'Se cortó la conexión. Reconectando…',
    mute: 'Silenciar micrófono', camera: 'Cámara', flip: 'Cambiar de cámara', hangup: 'Colgar', cameraFailed: 'No pudimos usar la cámara',
    ended: 'Gracias. La visita terminó.', cancelled: 'Cancelaste la visita.', lasted: 'La llamada duró {t}.', back: 'Volvés al inicio en {t}',
    lost: 'Se cortó la llamada.', expired: 'No pudimos contactar a nadie de la casa', declined: 'En este momento no pueden atenderte', leave: 'Podés dejar un mensaje:',
    placeholder: 'Hola, estoy en la puerta…', record: 'Grabar un mensaje de audio', stop: 'Terminar la grabación', send: 'Enviar mensaje', discard: 'Descartar la grabación',
    play: 'Escuchar la grabación', pause: 'Pausar', recording: 'Grabando', sending: 'Enviando…', noMic: 'No pudimos acceder al micrófono, podés escribir un mensaje',
    sent: 'Tu mensaje fue enviado a la casa', another: 'Enviar otro', start: 'Volver al inicio', sendFailed: 'No se pudo enviar. Probá de nuevo.',
    offline: 'Sin conexión. Reintentando…', netError: 'No pudimos conectarnos. Revisá tu conexión y probá de nuevo.', failed: 'Hubo un problema. Probá de nuevo.',
    rate_limited: 'Esperá un momento antes de volver a tocar', blocked: 'Demasiados intentos. Probá más tarde', paused: 'El timbre está desactivado temporalmente',
    invalid_qr: 'Este código QR ya no es válido', too_many_messages: 'Ya dejaste 3 mensajes en esta visita', audio_too_long: 'El audio es demasiado largo',
    house: 'La casa dice:',
  };
  const EN = {
    home: 'Tap to let them know you are here', bell: 'Ring the doorbell', ringing: 'Letting the house know…', privacy: 'Privacy',
    going: 'Someone is coming to the door', since: 'Answered {t} ago',
    going_no_call: 'Someone is coming to the door and can’t take the call right now', arriving: 'Someone is almost at the door',
    contacting_owner: 'Someone is coming to the door. Trying to reach them…', call_retrying: 'Couldn’t connect, trying again…',
    call_failed: 'The call couldn’t be connected', voice: 'Voice call', video: 'Video call', cancel: 'Cancel', again: 'Ring again', againIn: 'Ring again ({t})',
    reminded: 'We let them know again', permAudio: 'Your browser will ask for microphone access so you can talk to the house',
    permVideo: 'Your browser will ask for microphone and camera access so you can talk to the house',
    deniedAudio: 'We couldn’t access the microphone', deniedVideo: 'We couldn’t access the microphone or camera',
    deniedHelp: 'You can keep waiting or allow it in your browser settings.', retry: 'Try again', skip: 'Continue without a call',
    calling: 'Calling the house…', connecting: 'Connecting…', incall: 'Talking to the house', reconnecting: 'Connection lost. Reconnecting…',
    mute: 'Mute microphone', camera: 'Camera', flip: 'Switch camera', hangup: 'Hang up', cameraFailed: 'We couldn’t use the camera',
    ended: 'Thank you. The visit has ended.', cancelled: 'You cancelled the visit.', lasted: 'The call lasted {t}.', back: 'Back to the start in {t}',
    lost: 'The call was cut off.', expired: 'We couldn’t reach anyone in the house', declined: 'They can’t come to the door right now', leave: 'You can leave a message:',
    placeholder: 'Hi, I’m at the door…', record: 'Record an audio message', stop: 'Stop recording', send: 'Send message', discard: 'Discard recording',
    play: 'Listen to the recording', pause: 'Pause', recording: 'Recording', sending: 'Sending…', noMic: 'We couldn’t access the microphone, but you can write a message',
    sent: 'Your message was sent to the house', another: 'Send another', start: 'Back to the start', sendFailed: 'It couldn’t be sent. Try again.',
    offline: 'No connection. Trying again…', netError: 'We couldn’t connect. Check your connection and try again.', failed: 'Something went wrong. Try again.',
    rate_limited: 'Wait a moment before ringing again', blocked: 'Too many attempts. Try again later', paused: 'The doorbell is temporarily off',
    invalid_qr: 'This QR code is no longer valid', too_many_messages: 'You already left 3 messages on this visit', audio_too_long: 'The recording is too long',
    house: 'The house says:',
  };
  const english = !/^es/i.test(navigator.language || 'es');
  const T = english ? EN : ES;
  const $ = (id) => document.getElementById(id);
  const put = (el, text) => { if (el.textContent !== text) el.textContent = text; };
  const label = (el, text) => { if (el.getAttribute('aria-label') !== text) { el.setAttribute('aria-label', text); el.title = text; } };
  const clock = (s) => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));

  document.documentElement.lang = english ? 'en' : 'es';
  document.querySelectorAll('[data-t]').forEach((el) => put(el, T[el.dataset.t]));
  document.querySelectorAll('[data-l]').forEach((el) => label(el, T[el.dataset.l]));
  $('text').placeholder = T.placeholder;

  const canCapture = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  const canCall = cfg.calls && canCapture && !!window.RTCPeerConnection;
  const MIMES = ['audio/webm;codecs=opus', 'audio/mp4'];
  const mime = canCapture && window.MediaRecorder && MediaRecorder.isTypeSupported ? MIMES.find((m) => MediaRecorder.isTypeSupported(m)) : null;
  let canRecord = cfg.voice && !!mime;

  // ───────── Estado ─────────
  const KEY = 'timbre';
  /** {id, token, left}: lo único que se guarda, y solo en esta pestaña. */
  let visit = null;
  let st = null; // último visit_state recibido
  let stSeq = 0;
  let lastSeq = 0; // último evento procesado
  /** Pantallas propias de la página: 'ringing' | 'perm' | 'denied' | 'sent' | 'error'. Si es null, manda el servidor. */
  let mode = null;
  let error = '';
  let offline = false;
  let said = '';
  let note = '';
  let againAt = 0;
  let resetAt = 0;
  let clockSkew = -Infinity;
  let resumed = false;
  let lostCall = false;
  const isFinal = (s) => s === 'ENDED' || s === 'EXPIRED' || s === 'CANCELLED';
  const isCall = (s) => s === 'CALL_REQUESTED' || s === 'CALL_CONNECTING' || s === 'IN_CALL';
  const save = () => {
    try { if (visit) sessionStorage.setItem(KEY, JSON.stringify(visit)); else sessionStorage.removeItem(KEY); } catch (e) { /* sin storage */ }
  };

  // ───────── Pantalla ─────────
  const VIEWS = {
    home: ['home'], ringing: ['anim', 'calls', 'cancel'], going: ['calls', 'again'], perm: ['cancel'], denied: ['denied'], calling: ['call'], incall: ['call'],
    ended: ['new'], expired: ['compose', 'new'], sent: ['sent'], error: ['retry'],
  };
  const PARTS = Object.keys(VIEWS).reduce((a, k) => a.concat(VIEWS[k]), []);
  let shown = '';
  const currentView = () => {
    if (mode) return mode;
    if (!st) return visit ? 'ringing' : 'home';
    if (st.state === 'EXPIRED') return 'expired';
    if (isFinal(st.state)) return 'ended';
    if (st.state === 'GOING') return 'going';
    if (st.state === 'CALL_REQUESTED') return 'calling';
    return isCall(st.state) ? 'incall' : 'ringing';
  };
  const title = (view) => {
    if (view === 'error') return error;
    if (view === 'perm') return wanted === 'video' ? T.permVideo : T.permAudio;
    if (view === 'denied') return wanted === 'video' ? T.deniedVideo : T.deniedAudio;
    if (view === 'expired') return st.declined ? T.declined : T.expired;
    if (view === 'ended') return st.state === 'CANCELLED' ? T.cancelled : T.ended;
    if (view === 'incall') return poor ? T.reconnecting : st.state === 'IN_CALL' ? T.incall : T.connecting;
    return (st && st.notice && !mode && T[st.notice]) || T[view];
  };
  function render() {
    const view = currentView();
    const on = VIEWS[view];
    PARTS.forEach((id) => { $(id).hidden = on.indexOf(id) < 0; });
    document.body.dataset.view = view;
    if (!canCall) $('calls').hidden = true;
    $('video').hidden = !cfg.video;
    $('voiceInstead').hidden = wanted !== 'video';
    $('another').hidden = !(visit && visit.left > 0);
    if (view === 'expired' && visit.left < 1) $('compose').hidden = true;
    put($('title'), title(view));
    put($('callStatus'), title(view));
    $('bubble').hidden = !said || view === 'home' || view === 'error';
    put($('said'), said);
    const extra = view === 'denied' ? T.deniedHelp
      : view === 'ended' && lostCall ? T.lost
      : view === 'ended' && st.call_duration_s ? T.lasted.replace('{t}', clock(st.call_duration_s)) : '';
    put($('sub'), extra);
    $('sub').hidden = !extra;
    const warn = offline && view !== 'error' && view !== 'home' ? T.offline : note;
    put($('note'), warn);
    $('note').hidden = !warn;
    put($('callNote'), warn);
    renderCall();
    renderComposer();
    tick();
    // Si desapareció el botón que tenía el foco, un lector de pantalla quedaría al principio de la página.
    if (shown && shown !== view && !document.activeElement.offsetParent) $('title').focus({ preventScroll: true });
    shown = view;
  }
  /** Textos que cambian cada segundo. Quedan fuera de las regiones aria-live. */
  function tick() {
    const view = currentView();
    const now = Date.now();
    let t = '';
    if (view === 'going' && st.going_since) t = T.since.replace('{t}', clock(Math.max(0, now + clockSkew - Date.parse(st.going_since)) / 1000));
    if (view === 'ended' && resetAt) t = T.back.replace('{t}', clock(Math.max(0, resetAt - now) / 1000));
    put($('tick'), t);
    $('tick').hidden = !t;
    const wait = Math.ceil((againAt - now) / 1000);
    $('again').disabled = wait > 0;
    put($('again'), wait > 0 ? T.againIn.replace('{t}', clock(wait)) : T.again);
    put($('timer'), view === 'incall' && connectedAt ? clock((now - connectedAt) / 1000) : '');
    if (resetAt && now >= resetAt) reset();
  }
  setInterval(tick, 500);

  // ───────── Red ─────────
  const base = () => '/api/v1/public/visits/' + visit.id;
  const auth = () => ({ Authorization: 'Bearer ' + visit.token });
  /** POST que nunca rechaza: {ok, status, body}. status 0 es falta de conexión. */
  async function post(url, data, headers, keepalive) {
    try {
      const r = await fetch(url, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, headers), body: JSON.stringify(data), keepalive: !!keepalive });
      return { ok: r.ok, status: r.status, body: await r.json().catch(() => null) }; // nginx responde los 429 sin JSON
    } catch (e) {
      return { ok: false, status: 0, body: null };
    }
  }
  const errorText = (r) => {
    if (r.status === 0) return T.netError;
    const code = r.body && r.body.error && r.body.error.code;
    return T[code] || (r.status === 429 ? T.rate_limited : T.failed);
  };
  async function action(data) {
    const v = visit;
    const r = await post(base() + '/actions', data, auth());
    if (visit !== v) return null; // la visita terminó mientras tanto
    if (r.ok) {
      note = '';
      if (r.body.seq > stSeq) onState(r.body, r.body.seq);
    } else if (r.status === 401 || r.status === 410) reset();
    else if (r.status === 409) catchUp();
    else note = errorText(r);
    render();
    return r;
  }

  let source = null;
  let polling = null;
  function onEvent(e) {
    if (e.seq <= lastSeq) return;
    lastSeq = e.seq;
    clockSkew = Math.max(clockSkew, Date.parse(e.ts) - Date.now()); // los eventos reenviados traen fechas viejas
    if (e.type === 'visit_state') onState(e, e.seq);
    else if (e.type === 'message') { said = e.text; if (navigator.vibrate) navigator.vibrate(60); }
    else if (e.type === 'call_accepted') openPeer(e);
    else if (e.type === 'signal') onSignal(e);
    render();
  }
  function onState(s, seq) {
    if (seq <= stSeq) return;
    const before = st;
    st = s;
    stSeq = seq;
    if (resumed) {
      // Se recargó la página en plena llamada: el micrófono y la conexión se perdieron.
      resumed = false;
      if (s.state === 'CALL_REQUESTED') action({ type: 'hangup' });
      else if (isCall(s.state)) signalOut('bye', { reason: 'connection_lost' });
    }
    if (s.state === 'GOING' && (!before || before.going_since !== s.going_since)) againAt = Date.parse(s.going_since) - clockSkew + 60000;
    if (s.state === 'IN_CALL' && !connectedAt) connectedAt = Date.now();
    if (s.state === 'CALL_REQUESTED') closePeer();
    if (!isCall(s.state) && !requesting) endMedia();
    if (before && before.state !== s.state) {
      note = '';
      if (mode === 'denied') mode = null; // importa más lo que pasó en la casa
    }
    if (isFinal(s.state)) {
      stopListening();
      if (before && isCall(before.state)) catchUp(); // el motivo del corte ("bye") llega después del estado
      if (mode !== 'sent') mode = null;
      if (s.state === 'EXPIRED') save();
      else {
        resetAt = Date.now() + 10000;
        try { sessionStorage.removeItem(KEY); } catch (e) { /* sin storage */ }
      }
    } else if (isCall(s.state) && mode !== 'perm') mode = null;
    keepAwake();
  }
  function stopListening() {
    if (source) source.close();
    source = null;
    clearTimeout(polling);
    polling = null;
  }
  function listen() {
    if (!window.EventSource) { poll(); return; }
    const es = source = new EventSource(base() + '/events?t=' + encodeURIComponent(visit.token));
    ['visit_state', 'message', 'call_accepted', 'signal'].forEach((type) => es.addEventListener(type, (e) => { if (e.data && source === es) onEvent(JSON.parse(e.data)); }));
    es.onopen = () => { offline = false; render(); };
    es.onerror = () => {
      if (source !== es) return;
      offline = true;
      render();
      if (es.readyState === 2) { source = null; poll(); } // el navegador no va a reintentar: se sigue por polling
    };
  }
  /** Trae lo que falte. Los eventos repetidos se descartan por seq. */
  async function catchUp() {
    const v = visit;
    if (!v) return;
    try {
      const r = await fetch(base() + (lastSeq ? '?after=' + lastSeq : ''), { headers: auth(), cache: 'no-store' });
      if (visit !== v) return;
      if (r.status === 401 || r.status === 410) { reset(); return; }
      if (!r.ok) return;
      const body = await r.json();
      if (visit !== v) return;
      offline = false;
      body.events.forEach(onEvent);
      render();
    } catch (e) {
      if (visit === v) { offline = true; render(); }
    }
  }
  async function poll() {
    clearTimeout(polling);
    const v = visit;
    await catchUp();
    if (v && visit === v && !(st && isFinal(st.state))) polling = setTimeout(poll, 2000);
  }

  // ───────── Timbre ─────────
  async function ring() {
    if (mode === 'ringing') return;
    const token = visit && visit.token;
    reset();
    mode = 'ringing';
    render();
    const r = await post('/api/v1/public/' + cfg.qr + '/visits', token ? { visit_token: token } : {});
    if (!r.ok || !r.body) {
      mode = 'error';
      error = errorText(r);
      render();
      return;
    }
    mode = null;
    visit = { id: r.body.visit_id, token: r.body.visit_token, left: 3 };
    save();
    if (navigator.vibrate) navigator.vibrate(80);
    listen();
    render();
  }
  function reset() {
    stopListening();
    requesting = 0;
    endMedia();
    dropRecording();
    visit = null; st = null; stSeq = 0; lastSeq = 0; mode = null; said = ''; note = ''; offline = false; againAt = 0; resetAt = 0; resumed = false; lostCall = false;
    clockSkew = -Infinity;
    $('text').value = '';
    save();
    keepAwake();
    render();
  }
  /** Con la pantalla apagada, el celular puede cortar la conexión y la visita se daría por abandonada. */
  let lock = null;
  async function keepAwake() {
    const want = !!st && !isFinal(st.state) && document.visibilityState === 'visible';
    if (!navigator.wakeLock) return;
    if (!want && lock) { const l = lock; lock = null; l.release().catch(() => {}); }
    if (!want || lock) return;
    try {
      const l = await navigator.wakeLock.request('screen');
      if (lock || !st || isFinal(st.state)) { l.release().catch(() => {}); return; }
      lock = l;
      l.addEventListener('release', () => { if (lock === l) lock = null; });
    } catch (e) { /* batería baja o pestaña oculta */ }
  }

  // ───────── Llamada (WebRTC) ─────────
  let wanted = 'audio';
  /** Número del pedido de permiso en curso; 0 si no hay. Cancelar lo invalida. */
  let requesting = 0;
  let requests = 0;
  let regretted = false;
  let local = null;
  let facing = 'user';
  let cameras = 0;
  let pc = null;
  let remote = null;
  let making = false;
  let poor = false;
  let lostTimer = 0;
  let connectedAt = 0;
  let outbox = Promise.resolve();
  let inbox = Promise.resolve();
  const stopTracks = (s) => { if (s) s.getTracks().forEach((t) => t.stop()); };
  const videoTrack = () => (local && local.getVideoTracks()[0]) || null;
  const videoOptions = (f) => ({ facingMode: f, width: { ideal: 640 }, height: { ideal: 480 } });

  async function startCall(media) {
    if (!visit || requesting) return;
    const id = requesting = ++requests;
    wanted = media;
    regretted = false;
    mode = 'perm';
    note = '';
    render();
    let stream = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: media === 'video' ? videoOptions('user') : false });
    } catch (e) { /* denegado, sin dispositivo u ocupado: se sigue sin llamada */ }
    if (requesting !== id || !st || isFinal(st.state)) {
      stopTracks(stream);
      if (requesting === id) requesting = 0;
      return;
    }
    if (!stream) {
      requesting = 0;
      mode = 'denied';
      render();
      return;
    }
    endMedia();
    local = stream;
    facing = 'user';
    countCameras();
    mode = 'calling';
    render();
    await action({ type: 'request_call', media });
    if (requesting !== id) return;
    requesting = 0;
    mode = null;
    if (!st || !isCall(st.state)) endMedia();
    else if (regretted) hangup();
    render();
  }
  async function countCameras() {
    try { cameras = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput').length; } catch (e) { cameras = 0; }
    renderCall();
  }
  /** Los envíos van de a uno para que los candidatos no lleguen antes que la oferta. */
  function signalOut(kind, data) {
    const url = base() + '/signal';
    const headers = auth();
    outbox = outbox.then(async () => {
      for (let i = 0; i < 4; i++) {
        const r = await post(url, { kind, data }, headers);
        if (r.ok || (r.status !== 0 && r.status !== 429 && r.status < 500)) return;
        await pause(400 * (i + 1));
      }
    });
  }
  function openPeer(e) {
    if (!local) return; // la página se recargó: ya se avisó que se perdió la llamada
    closePeer();
    const p = pc = new RTCPeerConnection({ iceServers: e.ice_servers });
    remote = new MediaStream();
    $('remote').srcObject = remote;
    p.onicecandidate = (ev) => { if (ev.candidate && pc === p) signalOut('ice', ev.candidate.toJSON()); };
    p.ontrack = (ev) => {
      const t = ev.track;
      if (pc !== p) return;
      if (remote.getTracks().indexOf(t) < 0) remote.addTrack(t);
      t.onmute = t.onunmute = t.onended = renderCall;
      playRemote();
      renderCall();
    };
    p.onnegotiationneeded = () => negotiate(p);
    p.oniceconnectionstatechange = () => onIce(p);
    local.getTracks().forEach((t) => p.addTrack(t, local));
  }
  function playRemote() {
    const r = $('remote').play();
    if (r) r.catch((err) => { if (err.name === 'NotAllowedError') document.addEventListener('click', playRemote, { once: true }); });
  }
  async function negotiate(p) {
    try {
      making = true;
      const offer = await p.createOffer();
      if (pc !== p || p.signalingState !== 'stable') return;
      await p.setLocalDescription(offer);
      signalOut('offer', { type: 'offer', sdp: p.localDescription.sdp });
    } catch (e) { /* si no conecta, el servidor reintenta a los 20 s */ } finally { making = false; }
  }
  let early = [];
  function onSignal(e) {
    const p = pc;
    if (e.kind === 'bye') { lostCall = !!e.data && e.data.reason === 'connection_lost'; closePeer(); return; }
    if (!p) return;
    inbox = inbox.then(async () => {
      if (pc !== p) return;
      if (e.kind === 'ice') {
        if (p.remoteDescription) await p.addIceCandidate(e.data); else early.push(e.data);
        return;
      }
      if (e.kind === 'answer' && p.signalingState !== 'have-local-offer') return;
      // Si las dos puntas ofrecen a la vez, cede el visitante.
      if (e.kind === 'offer' && p.signalingState === 'have-local-offer') await p.setLocalDescription({ type: 'rollback' });
      await p.setRemoteDescription({ type: e.kind, sdp: e.data.sdp });
      for (const c of early.splice(0)) await p.addIceCandidate(c);
      if (e.kind === 'offer') {
        await p.setLocalDescription(await p.createAnswer());
        signalOut('answer', { type: 'answer', sdp: p.localDescription.sdp });
      }
    }).catch(() => { /* señal vieja o inválida */ });
  }
  function onIce(p) {
    if (pc !== p) return;
    const s = p.iceConnectionState;
    if (s === 'connected' || s === 'completed') {
      poor = false;
      clearTimeout(lostTimer);
      lostTimer = 0;
      if (st && st.state === 'CALL_CONNECTING') reportConnected(p);
    } else if (s === 'disconnected' || s === 'failed') {
      poor = !!connectedAt;
      if (connectedAt && !lostTimer) lostTimer = setTimeout(() => { if (pc === p) { lostCall = true; signalOut('bye', { reason: 'connection_lost' }); closePeer(); } }, 30000);
      if (s === 'failed' && p.restartIce) p.restartIce();
    }
    render();
  }
  async function reportConnected(p) {
    for (let i = 0; i < 5 && pc === p && st && st.state === 'CALL_CONNECTING'; i++) {
      const r = await action({ type: 'call_connected' });
      if (!r || r.ok) return;
      await pause(500);
    }
  }
  function closePeer() {
    clearTimeout(lostTimer);
    lostTimer = 0;
    poor = false;
    connectedAt = 0;
    early = [];
    if (!pc) return;
    const p = pc;
    pc = null;
    remote = null;
    p.close();
    $('remote').srcObject = null;
  }
  function endMedia() {
    closePeer();
    stopTracks(local);
    local = null;
  }
  function hangup() {
    if (requesting) { regretted = true; return; } // el pedido todavía no llegó: se cuelga apenas llegue
    if (st && st.state !== 'CALL_REQUESTED' && isCall(st.state)) signalOut('bye', { reason: 'hangup' });
    else action({ type: 'hangup' });
  }
  function toggleMute() {
    if (local) local.getAudioTracks().forEach((t) => { t.enabled = !t.enabled; });
    renderCall();
  }
  let busyCamera = false;
  /** Pide una cámara y la pone en la llamada. Si la llamada era de voz, hay que renegociar (7.3-g). */
  async function useCamera(f) {
    const s = await navigator.mediaDevices.getUserMedia({ video: videoOptions(f) });
    const t = s.getVideoTracks()[0];
    if (!local) { t.stop(); return; }
    const old = videoTrack();
    if (old) { local.removeTrack(old); old.stop(); }
    local.addTrack(t);
    facing = f;
    if (!pc) return;
    const sender = pc.getSenders().find((x) => x.track && x.track.kind === 'video');
    if (sender) await sender.replaceTrack(t); else pc.addTrack(t, local);
  }
  async function withCamera(fn) {
    if (busyCamera || !local) return;
    busyCamera = true;
    note = '';
    renderCall();
    try { await fn(); } catch (e) { note = T.cameraFailed; }
    busyCamera = false;
    if (local) countCameras();
    render();
  }
  const toggleCamera = () => withCamera(async () => {
    const t = videoTrack();
    if (t) t.enabled = !t.enabled; else await useCamera('user');
  });
  const flipCamera = () => withCamera(async () => {
    const old = videoTrack();
    const from = facing;
    if (old) old.stop(); // en Android no se pueden abrir las dos cámaras a la vez
    try { await useCamera(from === 'user' ? 'environment' : 'user'); } catch (e) { await useCamera(from); throw e; }
  });
  function renderCall() {
    const v = videoTrack();
    const showing = !!v && v.enabled;
    const talking = currentView() === 'incall';
    const el = $('local');
    if (el.srcObject !== local) el.srcObject = local;
    el.hidden = !showing;
    el.className = facing === 'user' ? 'front' : '';
    $('avatar').hidden = !!remote && remote.getVideoTracks().some((t) => !t.muted && t.readyState === 'live');
    const muted = !!local && local.getAudioTracks().some((t) => !t.enabled);
    $('mute').hidden = !talking;
    $('mute').className = muted ? 'round off' : 'round';
    $('mute').setAttribute('aria-pressed', String(muted));
    $('camera').hidden = !talking || !cfg.video;
    $('camera').disabled = busyCamera;
    $('camera').className = showing ? 'round' : 'round off';
    $('camera').setAttribute('aria-pressed', String(showing));
    $('flip').hidden = !talking || !showing || cameras < 2;
    $('flip').disabled = busyCamera;
  }

  // ───────── Mensaje (texto y audio) ─────────
  let rec = null; // {recorder, stream, chunks, startedAt, timer, ctx, cancelled}
  let clip = null; // {blob, url, duration}
  let asking = false;
  let sending = false;
  const player = new Audio();
  player.onplay = player.onpause = player.onended = () => renderComposer();
  player.ontimeupdate = () => { if (clip) level(player.currentTime / clip.duration); };
  const level = (x) => { $('level').style.transform = 'scaleX(' + Math.max(0, Math.min(1, x)) + ')'; };

  function dropRecording() {
    if (rec) { rec.cancelled = true; stopRecording(); }
    player.pause();
    if (clip) URL.revokeObjectURL(clip.url);
    clip = null;
    level(0);
  }
  async function startRecording() {
    if (rec || asking) return;
    const v = visit;
    asking = true;
    note = '';
    renderComposer();
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
    } catch (e) {
      asking = false;
      canRecord = false;
      note = T.noMic;
      render();
      return;
    }
    asking = false;
    if (visit !== v) { stopTracks(stream); return; }
    const r = { stream, chunks: [], startedAt: Date.now(), cancelled: false, timer: 0, ctx: null, recorder: null };
    try {
      r.recorder = new MediaRecorder(stream, { mimeType: mime, audioBitsPerSecond: 32000 });
      r.recorder.ondataavailable = (e) => { if (e.data.size) r.chunks.push(e.data); };
      r.recorder.onstop = () => finishRecording(r);
      r.recorder.start();
    } catch (e) {
      stopTracks(stream);
      canRecord = false;
      note = T.noMic;
      render();
      return;
    }
    rec = r;
    r.timer = setTimeout(() => { if (navigator.vibrate) navigator.vibrate(120); stopRecording(); }, cfg.maxS * 1000);
    meter(r);
    render();
  }
  function meter(r) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    let data = null;
    let node = null;
    if (Ctx) {
      r.ctx = new Ctx();
      node = r.ctx.createAnalyser();
      node.fftSize = 256;
      data = new Uint8Array(node.fftSize);
      r.ctx.createMediaStreamSource(r.stream).connect(node);
    }
    const frame = () => {
      if (rec !== r) return;
      put($('recTime'), clock((Date.now() - r.startedAt) / 1000) + ' / ' + clock(cfg.maxS));
      if (node) {
        node.getByteTimeDomainData(data);
        level(data.reduce((m, x) => Math.max(m, Math.abs(x - 128)), 0) / 90);
      }
      requestAnimationFrame(frame);
    };
    frame();
  }
  function stopRecording() {
    const r = rec;
    if (!r) return;
    rec = null;
    clearTimeout(r.timer);
    r.duration = Math.max(1, (Date.now() - r.startedAt) / 1000);
    if (r.recorder.state !== 'inactive') r.recorder.stop();
    if (r.ctx) r.ctx.close();
  }
  function finishRecording(r) {
    if (rec === r) stopRecording(); // el sistema cortó el micrófono
    stopTracks(r.stream);
    if (r.cancelled || !r.chunks.length) { render(); return; }
    const blob = new Blob(r.chunks, { type: mime.split(';')[0] });
    clip = { blob, url: URL.createObjectURL(blob), duration: r.duration };
    player.src = clip.url;
    level(0);
    render();
  }
  function renderComposer() {
    const text = $('text').value;
    const sendable = !!clip || !!text.trim();
    put($('count'), text.length + ' / 280');
    $('rec').hidden = !rec && !clip;
    $('play').hidden = !clip;
    $('dot').hidden = !rec;
    label($('play'), player.paused ? T.play : T.pause);
    $('iPlay').toggleAttribute('hidden', !player.paused);
    $('iPause').toggleAttribute('hidden', player.paused);
    if (clip) put($('recTime'), clock(clip.duration));
    const kind = rec ? 'stop' : sendable || !canRecord ? 'send' : 'record';
    const b = $('go');
    b.dataset.kind = kind;
    b.className = 'round ' + (rec ? 'stop' : 'primary');
    b.disabled = sending || asking || (kind === 'send' && !sendable);
    label(b, T[kind]);
    $('iMic').toggleAttribute('hidden', kind !== 'record');
    $('iStop').toggleAttribute('hidden', kind !== 'stop');
    $('iSend').toggleAttribute('hidden', kind !== 'send');
    $('text').disabled = sending;
    $('discard').disabled = sending;
    put($('live'), rec ? T.recording : sending ? T.sending : '');
  }
  /** XHR y no fetch, para poder mostrar el progreso. */
  const upload = (form) => new Promise((resolve) => {
    const x = new XMLHttpRequest();
    x.open('POST', base() + '/message');
    x.setRequestHeader('Authorization', 'Bearer ' + visit.token);
    x.upload.onprogress = (e) => { if (e.lengthComputable) level(e.loaded / e.total); };
    x.onloadend = () => {
      let body = null;
      try { body = JSON.parse(x.responseText); } catch (e) { /* respuesta de nginx o sin conexión */ }
      resolve({ ok: x.status === 201, status: x.status, body });
    };
    x.send(form);
  });
  async function sendMessage() {
    const v = visit;
    const text = $('text').value.trim();
    if (sending || (!text && !clip)) return;
    sending = true;
    note = '';
    player.pause();
    render();
    const form = new FormData();
    if (text) form.append('text', text);
    if (clip) form.append('audio', clip.blob, 'mensaje');
    let r;
    for (let i = 0; i < 3 && visit === v; i++) {
      if (i) await pause(1000 * i);
      if (visit !== v) break;
      r = await upload(form);
      if (r.status !== 0 && r.status < 500) break;
    }
    sending = false;
    if (visit !== v) { render(); return; }
    if (r.ok) {
      visit.left = r.body.remaining;
      save();
      dropRecording();
      $('text').value = '';
      mode = 'sent';
    } else if (r.status === 401 || r.status === 410) { reset(); return; } else {
      level(0);
      note = r.body && r.body.error && T[r.body.error.code] ? T[r.body.error.code] : T.sendFailed;
      if (r.body && r.body.error && r.body.error.code === 'too_many_messages') { visit.left = 0; save(); }
    }
    render();
  }

  // ───────── Botones ─────────
  const ACTIONS = {
    voice: () => startCall('audio'),
    video: () => startCall('video'),
    voiceInstead: () => startCall('audio'),
    retryCall: () => startCall(wanted),
    skip: () => { mode = null; render(); },
    cancel: () => {
      if (mode === 'perm') { requesting = 0; mode = null; render(); } else if (visit) action({ type: 'cancel' });
    },
    again: async () => {
      const r = await action({ type: 'ring_again' });
      if (!r) return;
      const wait = r.ok ? 60 : r.body && r.body.error && r.body.error.retry_after_s;
      if (wait) againAt = Date.now() + wait * 1000;
      if (r.ok) note = T.reminded;
      render();
    },
    new: () => ring(), retry: () => ring(), start: () => reset(),
    another: () => { mode = null; render(); $('text').focus(); },
    hangup, mute: toggleMute, camera: toggleCamera, flip: flipCamera,
    go: () => { const k = $('go').dataset.kind; if (k === 'record') startRecording(); else if (k === 'stop') stopRecording(); else sendMessage(); },
    discard: () => { dropRecording(); render(); },
    play: () => { if (player.paused) player.play().catch(() => {}); else player.pause(); },
  };
  document.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b && ACTIONS[b.id]) ACTIONS[b.id]();
  });
  $('home').addEventListener('submit', (e) => { e.preventDefault(); ring(); });
  $('text').addEventListener('input', renderComposer);
  window.addEventListener('online', catchUp);
  document.addEventListener('visibilitychange', () => { keepAwake(); if (document.visibilityState === 'visible') { if (!(st && isFinal(st.state))) catchUp(); } });
  // Si se cierra la pestaña en plena llamada, la otra punta no tiene que esperar a que venza la conexión.
  window.addEventListener('pagehide', () => { if (pc && visit) post(base() + '/signal', { kind: 'bye', data: { reason: 'connection_lost' } }, auth(), true); });

  try { visit = JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch (e) { /* sin storage */ }
  if (visit) { resumed = true; listen(); }
  render();
}
