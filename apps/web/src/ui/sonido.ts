/** Sonido de caja registradora al confirmarse un pago: se genera en el navegador, sin archivos. Se silencia por computadora. */
const CLAVE = 'dermofarm.sonido';
export const sonidoActivo = () => { try { return localStorage.getItem(CLAVE) !== 'no'; } catch { return true; } };
export const guardarSonido = (si: boolean) => { try { localStorage.setItem(CLAVE, si ? 'si' : 'no'); } catch { /* sin almacenamiento */ } };

let ctx: AudioContext | null = null;

export function sonarCaja() {
  if (!sonidoActivo()) return;
  try {
    ctx ??= new AudioContext();
    void ctx.resume();
    const a = ctx, t0 = a.currentTime + 0.02;
    const salida = a.createGain();
    salida.gain.value = 0.3;
    salida.connect(a.destination);

    // «Cha»: dos golpes secos del mecanismo (ruido filtrado).
    const ruido = a.createBuffer(1, Math.ceil(a.sampleRate * 0.06), a.sampleRate);
    const d = ruido.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length) ** 3;
    for (const [cuando, tono, fuerza] of [[0, 1900, 0.9], [0.085, 3200, 0.7]]) {
      const golpe = a.createBufferSource(), filtro = a.createBiquadFilter(), g = a.createGain();
      golpe.buffer = ruido; filtro.type = 'bandpass'; filtro.frequency.value = tono; g.gain.value = fuerza;
      golpe.connect(filtro).connect(g).connect(salida);
      golpe.start(t0 + cuando);
    }
    // «Ching»: la campanilla, con armónicos de metal que se apagan solos.
    for (const [frec, fuerza, dura] of [[2093, 0.5, 1.1], [2637, 0.35, 0.9], [4186, 0.18, 0.6], [5588, 0.1, 0.4]]) {
      const osc = a.createOscillator(), g = a.createGain(), t = t0 + 0.16;
      osc.frequency.value = frec;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(fuerza, t + 0.006);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dura);
      osc.connect(g).connect(salida);
      osc.start(t); osc.stop(t + dura);
    }
  } catch { /* sin audio en este equipo: la venta ya quedó registrada */ }
}
