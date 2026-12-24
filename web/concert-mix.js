// Post-production only. All inputs are complete 24-bit stereo recordings.
// Keep the strings, bass, winds etc. on one clock, including the release
// after the last note. Nothing in this file writes a score or adds a part.
const rate = 44100;
const invalid =
  "협연에는 소리이음에서 내보낸 44.1 kHz 스테레오 WAV가 필요해요.";
const studioCredit =
  "Versilian Studios Chamber Orchestra 2 · Community Edition (CC0) · https://versilian-studios.com/vsco-community/";
const eq = {
  // Relative active level, high-pass Hz, bell Hz and dB
  strings: [-4.0, 128, 290, -2.3],
  bass: [-5.9, 35, 249, -3.1],
  piano: [-7.8, 100, 355, -2.1],
  winds: [-8.8, 120, 1570, -2],
  harp: [-7.9, 132, 333, -1.8],
  brass: [-9.5, 88, 1370, -2.6],
  drums: [-11.0, 45, 300, -1.7],
};
const toGain = (db) => 10 ** (db / 20);

// Accept the exact PCM layout used by both local exporters. Keep the
// original LIST/INFO block so all National Gugak Center notices survive.
function wave(bytes) {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u32 = (at) => data.getUint32(at, true);
  const u16 = (at) => data.getUint16(at, true);
  if (
    bytes.length < 56 ||
    u32(0) !== 0x46464952 ||
    u32(4) + 8 !== bytes.length ||
    u32(8) !== 0x45564157 ||
    u32(12) !== 0x20746d66 ||
    u32(16) !== 16 ||
    u16(20) !== 1 ||
    u16(22) !== 2 ||
    u32(24) !== rate ||
    u32(28) !== rate * 6 ||
    u16(32) !== 6 ||
    u16(34) !== 24 ||
    u32(36) !== 0x5453494c ||
    u32(44) !== 0x4f464e49
  )
    throw Error(invalid);
  const end = 44 + u32(40);
  if (
    end < 48 ||
    end % 2 ||
    end + 8 >= bytes.length ||
    end > 65536 ||
    u32(end) !== 0x61746164 ||
    u32(end + 4) !== bytes.length - end - 8 ||
    u32(end + 4) % 6
  )
    throw Error(invalid);
  const length = u32(end + 4) / 6;
  if (length < rate * 0.1 || length > rate * 40)
    throw Error("협연할 반주 녹음은 40초까지예요.");
  const buffer = new AudioBuffer({
    numberOfChannels: 2,
    length,
    sampleRate: rate,
  });
  for (let ch = 0; ch < 2; ch++) {
    const channel = buffer.getChannelData(ch);
    for (let i = 0, k = end + 8 + ch * 3; i < length; i++, k += 6) {
      channel[i] =
        (((bytes[k] << 8) | (bytes[k + 1] << 16) | (bytes[k + 2] << 24)) >> 8) /
        8388608;
    }
  }
  return { buffer, header: bytes.slice(0, end) };
}

function activity(buffer) {
  const l = buffer.getChannelData(0),
    r = buffer.getChannelData(1);
  const blocks = [];
  let total = 0;
  for (let first = 0; first < l.length; first += 4410) {
    let sum = 0;
    const stop = Math.min(first + 4410, l.length);
    for (let i = first; i < stop; i++) sum += l[i] ** 2 + r[i] ** 2;
    blocks.push(sum / 8820);
    total += sum / 8820;
  }
  const active = blocks.filter((b) => b > (total * 0.1) / blocks.length);
  return active.length
    ? Math.sqrt(active.reduce((a, b) => a + b, 0) / active.length)
    : 0;
}

function route(context, recording, part, reference) {
  const [relative, cutoff, hz, depth] = eq[part.name];
  const power = activity(recording);
  if (power < 0.0001) return false;
  const source = context.createBufferSource();
  source.buffer = recording;
  const low = context.createBiquadFilter();
  low.type = "highpass";
  low.frequency.value = cutoff;
  low.Q.value = -3;
  const bell = context.createBiquadFilter();
  bell.type = "peaking";
  bell.frequency.value = hz;
  bell.Q.value = 1;
  bell.gain.value = depth;
  const pan = context.createStereoPanner();
  pan.pan.value = part.setting.pan / 100;
  const fader = context.createGain();
  const target = (reference * toGain(relative) * part.setting.level) / 100;
  fader.gain.value = Math.min(2, target / power);
  source
    .connect(low)
    .connect(bell)
    .connect(pan)
    .connect(fader)
    .connect(context.destination);
  source.start(0);
  return true;
}

export async function prepareConcert(mix, archive, signal, progress) {
  const { header, buffer } = wave(new Uint8Array(await mix.arrayBuffer()));
  const reference = activity(buffer);
  let context,
    enabled = 0;
  for (const [i, part] of archive.parts.entries()) {
    signal.throwIfAborted();
    progress(i + 1, archive.parts.length);
    const take = wave(await part.read()).buffer;
    if (!context) context = new OfflineAudioContext(2, take.length, rate);
    if (take.length !== context.length)
      throw Error("스튜디오 반주 트랙들의 길이가 달라요.");
    if (route(context, take, part, reference)) enabled++;
  }
  if (!enabled) throw Error("선택한 반주 트랙에 들리는 소리가 없어요.");
  signal.throwIfAborted();
  const backing = await context.startRendering();
  signal.throwIfAborted();
  return { header, buffer, backing, offset: archive.offset };
}

function encode(header, stereo, gain) {
  const credit = new TextEncoder().encode(studioCredit + "\0");
  const chunk = 8 + credit.length + (credit.length % 2);
  const start = header.length + chunk;
  const result = new Uint8Array(start + 8 + stereo[0].length * 6);
  const view = new DataView(result.buffer);
  result.set(header);
  const u32 = (at, value) => view.setUint32(at, value, true);
  u32(4, result.length - 8);
  u32(40, view.getUint32(40, true) + chunk);
  u32(header.length, 0x504f4349); // ICOP
  u32(header.length + 4, credit.length);
  result.set(credit, header.length + 8);
  u32(start, 0x61746164); // data
  u32(start + 4, result.length - start - 8);
  for (let ch = 0; ch < 2; ch++) {
    const channel = stereo[ch];
    for (let i = 0, k = start + 8 + ch * 3; i < channel.length; i++, k += 6) {
      const value = Math.round(channel[i] * gain * 8388607);
      result[k] = value;
      result[k + 1] = value >> 8;
      result[k + 2] = value >> 16;
    }
  }
  return new Blob([result], { type: "audio/wav" });
}

export function mixConcert({ header, buffer, backing, offset }, percent) {
  const a = Math.max(-offset, 0),
    b = Math.max(offset, 0);
  const length = Math.max(a + buffer.length, b + backing.length);
  const stereo = [];
  let peak = 0;
  for (let ch = 0; ch < 2; ch++) {
    const output = new Float32Array(length);
    output.set(buffer.getChannelData(ch), a);
    const layer = backing.getChannelData(ch);
    for (let i = 0; i < layer.length; i++)
      output[b + i] += (layer[i] * percent) / 100;
    for (let i = 0; i < length; i++) peak = Math.max(peak, Math.abs(output[i]));
    stereo.push(output);
  }
  if (!Number.isFinite(peak) || peak === 0) throw Error(invalid);
  return encode(header, stereo, Math.min(1, 0.84 / peak));
}
