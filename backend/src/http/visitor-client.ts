/**
 * JavaScript de la página del visitante, inline en el HTML. Va como texto para que el empaquetador no lo
 * transforme: tiene que seguir siendo ES2017 (Samsung Internet 12, Safari 14).
 */
export const VISITOR_CLIENT = `function client(cfg) {
  const $ = (id) => document.getElementById(id);
  const KEY = 'timbre';
  const TEXT = {
    RINGING_P1: 'Avisando en la casa…', RINGING_P2: 'Avisando en la casa…', GOING: 'Alguien de la casa va para la puerta',
    CALL_REQUESTED: 'Llamando a la casa…', CALL_CONNECTING: 'Conectando…', IN_CALL: 'Hablando con la casa',
    ENDED: 'Gracias. La visita terminó.', CANCELLED: 'Visita cancelada.',
  };
  let visit = null;
  let source = null;
  let againTimer = 0;
  let resetTimer = 0;
  const save = () => { try { visit ? sessionStorage.setItem(KEY, JSON.stringify(visit)) : sessionStorage.removeItem(KEY); } catch (e) { /* sin storage */ } };
  const show = (id, on) => { $(id).hidden = !on; };
  const status = (t) => { $('status').textContent = t; };
  const call = (path, data) => fetch('/api/v1/public/' + path, {
    method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, visit ? { Authorization: 'Bearer ' + visit.token } : {}), body: JSON.stringify(data),
  });
  const reset = () => {
    if (source) source.close();
    source = null; visit = null; save(); clearTimeout(againTimer); clearTimeout(resetTimer);
    document.body.className = ''; $('bell').disabled = false;
    ['msg', 'again', 'cancel', 'bubble'].forEach((i) => show(i, false));
    status('Tocá para avisar que llegaste');
  };
  const render = (s) => {
    const ringing = s.state.indexOf('RINGING') === 0;
    const final = s.state === 'ENDED' || s.state === 'CANCELLED' || s.state === 'EXPIRED';
    document.body.className = ringing ? 'on' : '';
    $('bell').disabled = true;
    show('cancel', !final);
    show('msg', s.can_leave_message);
    clearTimeout(againTimer);
    show('again', final || s.state === 'GOING');
    $('again').disabled = s.state === 'GOING';
    if (s.state === 'GOING') againTimer = setTimeout(() => { $('again').disabled = false; }, Math.max(0, 60000 - (Date.now() - Date.parse(s.going_since))));
    status(s.state === 'EXPIRED' ? (s.declined ? 'En este momento no pueden atenderte.' : 'No pudimos contactar a nadie de la casa.') : TEXT[s.state]);
    $('again').onclick = final ? () => { reset(); ring(); } : async () => {
      const r = await call('visits/' + visit.id + '/actions', { type: 'ring_again' }).catch(() => null);
      if (r && r.ok) { $('again').disabled = true; againTimer = setTimeout(() => { $('again').disabled = false; }, 60000); }
    };
    if (final && source) source.close();
    if (s.state === 'ENDED' || s.state === 'CANCELLED') resetTimer = setTimeout(reset, 10000);
  };
  const listen = () => {
    source = new EventSource('/api/v1/public/visits/' + visit.id + '/events?t=' + encodeURIComponent(visit.token));
    source.addEventListener('visit_state', (e) => render(JSON.parse(e.data)));
    source.addEventListener('message', (e) => { if (e.data) { $('bubble').textContent = JSON.parse(e.data).text; show('bubble', true); } });
    source.onerror = () => {
      if (source && source.readyState === 2) fetch('/api/v1/public/visits/' + visit.id, { headers: { Authorization: 'Bearer ' + visit.token } })
        .then((r) => { if (r.status === 401 || r.status === 410) reset(); else if (r.ok) return r.json().then(render); else setTimeout(listen, 2000); }, () => setTimeout(listen, 2000));
    };
  };
  const ring = async () => {
    $('bell').disabled = true;
    status('Avisando en la casa…');
    try {
      const r = await call(cfg.qr + '/visits', { visit_token: visit && visit.token });
      const j = await r.json();
      if (!r.ok) { reset(); status(j.error.message); return; }
      visit = { id: j.visit_id, token: j.visit_token };
      save();
      if (navigator.vibrate) navigator.vibrate(80);
      listen();
    } catch (e) {
      $('bell').disabled = false;
      status('Sin conexión. Tocá para reintentar.');
    }
  };
  $('f').addEventListener('submit', (e) => { e.preventDefault(); ring(); });
  $('cancel').onclick = () => { call('visits/' + visit.id + '/actions', { type: 'cancel' }).catch(() => status('Sin conexión. Probá de nuevo.')); };
  $('send').onclick = async () => {
    const text = $('text').value.trim();
    if (!text) return;
    $('send').disabled = true;
    const r = await call('visits/' + visit.id + '/actions', { type: 'leave_message', text }).catch(() => null);
    $('send').disabled = false;
    if (r && r.ok) { $('text').value = ''; status('Tu mensaje fue enviado a la casa.'); show('msg', (await r.json()).remaining > 0); }
    else status(r ? (await r.json()).error.message : 'Sin conexión. Probá de nuevo.');
  };
  try { visit = JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch (e) { /* sin storage */ }
  if (visit) { $('bell').disabled = true; listen(); }
}`;
