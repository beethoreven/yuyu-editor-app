import {
  ALL_FORMATS, AudioBufferSink, AudioBufferSource, BufferSource, BufferTarget, CanvasSource, EncodedPacketSink,
  Input, Mp4OutputFormat, Output, VideoSampleSink,
} from 'mediabunny';
import { Compositor } from './compositor';
import { counted, type ByteSource } from './source';

const round = (n: number, d = 1) => Number(n.toFixed(d));
const pause = () => new Promise((r) => setTimeout(r));

export async function capabilities() {
  const video = async (codec: string, framerate: number, hardwareAcceleration: HardwareAcceleration) =>
    (await VideoEncoder.isConfigSupported({
      codec, width: 1920, height: 1080, framerate, bitrate: 12e6, hardwareAcceleration,
    }).catch(() => ({ supported: false }))).supported;
  const decode = async (codec: string, hardwareAcceleration: HardwareAcceleration) =>
    (await VideoDecoder.isConfigSupported({
      codec, codedWidth: 1920, codedHeight: 1080, hardwareAcceleration,
    }).catch(() => ({ supported: false }))).supported;
  const pair = async (f: (h: HardwareAcceleration) => Promise<boolean | undefined>) =>
    ({ hardware: await f('prefer-hardware'), software: await f('prefer-software') });
  return {
    userAgent: navigator.userAgent,
    cores: navigator.hardwareConcurrency,
    renderer: new Compositor(16, 16).renderer(),
    encodeH264_1080p30: await pair((h) => video('avc1.640028', 30, h)),
    encodeH264_1080p60: await pair((h) => video('avc1.64002a', 60, h)),
    decodeH264: await pair((h) => decode('avc1.640028', h)),
    decodeHevc8: await pair((h) => decode('hvc1.1.6.L120.B0', h)),
    decodeHevc10: await pair((h) => decode('hvc1.2.4.L120.B0', h)),
    encodeAac: (await AudioEncoder.isConfigSupported({
      codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 192000,
    }).catch(() => ({ supported: false }))).supported,
  };
}

async function open(src: ByteSource) {
  const { source, stats } = counted(src);
  const input = new Input({ source, formats: ALL_FORMATS });
  const track = await input.getPrimaryVideoTrack();
  if (!track) throw new Error('沒有影片軌');
  return { input, track, stats };
}

export async function inspect(src: ByteSource) {
  const { input, track } = await open(src);
  try {
    return {
      codec: await track.getCodecParameterString(),
      size: [await track.getDisplayWidth(), await track.getDisplayHeight()],
      rotation: await track.getRotation(),
      hdr: await track.hasHighDynamicRange(),
      colorSpace: await track.getColorSpace(),
      canDecode: await track.canDecode(),
      seconds: round(await input.computeDuration(), 2),
    };
  } finally { input.dispose(); }
}

/** 解碼加合成的速度；layers 是疊幾層，limit 是最多量幾秒的素材。 */
export async function throughput(src: ByteSource, layers = 1, limit = 8) {
  const { input, track } = await open(src);
  try {
    const rotation = await track.getRotation();
    const comp = new Compositor(await track.getDisplayWidth(), await track.getDisplayHeight());
    const first = await track.getFirstTimestamp();
    const iterators = Array.from({ length: layers }, () =>
      new VideoSampleSink(track).samples(first, first + limit));
    const times: number[] = [];
    let frames = 0;
    let left: number[] = [];
    let right: number[] = [];
    let format = '';
    const start = performance.now();
    while (true) {
      const got = await Promise.all(iterators.map((it) => it.next()));
      if (got.some((g) => g.done)) {
        for (const g of got) if (!g.done) g.value.close();
        break;
      }
      got.forEach((g, i) => {
        const sample = g.value!;
        const frame = sample.toVideoFrame();
        if (!format) format = String(frame.format);
        comp.draw(frame, rotation, i ? [0.6, 0.6, 0.35, 0.35] : [0, 0, 1, 1]);
        frame.close();
        if (!i) times.push(sample.timestamp);
        sample.close();
      });
      frames++;
      if (frames === 10) { left = comp.pixel(0.25, 0.5); right = comp.pixel(0.75, 0.25); }
    }
    comp.pixel(0, 0);
    const seconds = (performance.now() - start) / 1000;
    const gaps = times.slice(1).map((t, i) => t - times[i]);
    return {
      layers, frames, fps: round(frames / seconds), format, canvas: [comp.canvas.width, comp.canvas.height],
      left, right, gapMs: [round(Math.min(...gaps) * 1000), round(Math.max(...gaps) * 1000)],
      times: times.map((t) => round(t, 4)),
    };
  } finally { input.dispose(); }
}

export async function seeking(src: ByteSource) {
  const { input, track, stats } = await open(src);
  try {
    const duration = await track.computeDuration();
    const openBytes = stats.bytes;
    const sink = new VideoSampleSink(track);
    const ms: number[] = [];
    const errors: number[] = [];
    // 固定的跳轉位置，每次執行才比得起來。
    for (const p of [0.91, 0.07, 0.53, 0.34, 0.78, 0.12, 0.66, 0.99, 0.02, 0.45]) {
      const target = duration * p;
      const start = performance.now();
      const sample = await sink.getSample(target);
      ms.push(round(performance.now() - start));
      errors.push(sample ? round((target - sample.timestamp) * 1000) : -1);
      sample?.close();
      await pause();
    }
    return {
      fileMB: round(src.size / 1e6), openMB: round(openBytes / 1e6, 2),
      seekMB: round((stats.bytes - openBytes) / 1e6, 2), reads: stats.calls, ms, offsetMs: errors,
      heapMB: round(((performance as any).memory?.usedJSHeapSize ?? 0) / 1e6),
    };
  } finally { input.dispose(); }
}

/** 解碼 → WebGL 合成 → H.264/AAC 輸出，再把輸出檔打開檢查。 */
export async function exporting(src: ByteSource, limit = 8) {
  const { input, track } = await open(src);
  try {
    const rotation = await track.getRotation();
    const w = await track.getDisplayWidth();
    const h = await track.getDisplayHeight();
    const scale = Math.min(1, 1080 / Math.min(w, h));
    const comp = new Compositor(Math.round((w * scale) / 2) * 2, Math.round((h * scale) / 2) * 2);
    const output = new Output({ format: new Mp4OutputFormat(), target: new BufferTarget() });
    let config: VideoEncoderConfig | undefined;
    const video = new CanvasSource(comp.canvas, {
      codec: 'avc', bitrate: 12e6, keyFrameInterval: 2, onEncoderConfig: (c) => { config = c; },
    });
    output.addVideoTrack(video, { frameRate: 30 });
    const audioTrack = await input.getPrimaryAudioTrack();
    const audio = audioTrack && new AudioBufferSource({ codec: 'aac', bitrate: 192000 });
    if (audio) output.addAudioTrack(audio);
    const first = await track.getFirstTimestamp();
    const length = Math.min(limit, (await track.computeDuration()) - first);
    const total = Math.round(length * 30);
    const start = performance.now();
    await output.start();
    const writeAudio = async () => {
      if (!audio || !audioTrack) return;
      for await (const { buffer } of new AudioBufferSink(audioTrack).buffers(first, first + length)) await audio.add(buffer);
      audio.close();
    };
    const writeVideo = async () => {
      let n = 0;
      const stamps = Array.from({ length: total }, (_, i) => first + i / 30);
      for await (const sample of new VideoSampleSink(track).samplesAtTimestamps(stamps)) {
        if (sample) {
          const frame = sample.toVideoFrame();
          comp.draw(frame, rotation);
          frame.close();
          sample.close();
        }
        await video.add(n++ / 30, 1 / 30);
      }
      video.close();
    };
    await Promise.all([writeVideo(), writeAudio()]);
    await output.finalize();
    const seconds = (performance.now() - start) / 1000;
    const buffer = output.target.buffer!;

    const check = new Input({ source: new BufferSource(buffer), formats: ALL_FORMATS });
    const outTrack = (await check.getPrimaryVideoTrack())!;
    let packets = 0;
    for await (const _ of new EncodedPacketSink(outTrack).packets()) packets++;
    const outAudio = await check.getPrimaryAudioTrack();
    const result = {
      expected: total, packets, fps: round(total / seconds), realtime: round(length / seconds, 2),
      codec: config?.codec, acceleration: config?.hardwareAcceleration ?? 'no-preference',
      size: [comp.canvas.width, comp.canvas.height], MB: round(buffer.byteLength / 1e6),
      videoSeconds: round(await outTrack.computeDuration(), 3),
      audioSeconds: outAudio ? round(await outAudio.computeDuration(), 3) : null,
    };
    check.dispose();
    return { result, buffer };
  } finally { input.dispose(); }
}
