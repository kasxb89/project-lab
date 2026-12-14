import { access, readFile, writeFile, mkdir, unlink, open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { inspectVideoFile, MAX_VIDEO_SEGMENT_BYTES } from '../streamed-video.mjs';
import { runLocalMedia } from '../media-concurrency.mjs';
import { createHash } from 'node:crypto';
import { dirname } from 'node:path';
import { H3_MAX_TARGET_DURATION } from '../../shared/video-duration-limits.mjs';
import {audioOutputType} from '../audio-output.mjs';

const run = promisify(execFile);
export function saveGeneratedImage(media, result, signal) {
  return result?.imageBytes instanceof Uint8Array
    ? media.saveImageBytes(result.imageBytes, signal)
    : media.download(result?.imageUrl, 'image', signal);
}
export async function findFfmpeg(configured) {
  if (configured) return configured;
  for (const candidate of ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/Applications/乐一 AI.app/Contents/Resources/ffmpeg/ffmpeg']) {
    try { await access(candidate, constants.X_OK); return candidate; } catch { /* Try the next installed binary. */ }
  }
  return 'ffmpeg';
}
export class MediaFiles {
  constructor({ dataDir, ffmpegPath, fetchImpl = fetch }) { this.dataDir = dataDir; this.ffmpegPath = ffmpegPath; this.fetch = fetchImpl; }
  async ready(signal) {
    this.ffmpeg = await findFfmpeg(this.ffmpegPath);
    try { await run(this.ffmpeg, ['-version'], { signal, timeout: 10000, maxBuffer: 1024 * 1024 }); }
    catch (error) { if (signal?.aborted) throw signal.reason; throw new Error('真实生成需要 FFmpeg，请在 .env 中设置 FFMPEG_PATH 后重启服务。'); }
    await mkdir(join(this.dataDir, 'outputs'), { recursive: true });
  }
  path(asset) {
    if (!/^[a-f0-9-]{36}$/.test(asset.id)) throw new Error('素材 ID 无效');
    return join(this.dataDir, 'assets', asset.id);
  }
  async command(args, signal, { timeoutMs = 120000 } = {}) {
    return runLocalMedia(async () => {
      try { return await run(this.ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', ...args], { signal, timeout: timeoutMs, maxBuffer: 1024 * 1024 }); }
      catch (error) { if (signal?.aborted) throw signal.reason; throw new Error('素材转换失败，请检查图片、视频或音频是否可以正常播放。'); }
    }, { signal });
  }
  async duration(asset, signal, probeSeconds = 16) {
    let stderr;
    try { ({ stderr } = await run(this.ffmpeg, ['-nostdin', '-hide_banner', '-i', this.path(asset)], { signal, timeout: 10000, maxBuffer: 1024 * 1024 })); }
    catch (error) { if (signal?.aborted) throw signal.reason; stderr = error.stderr; }
    const match = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr || '');
    if (match) return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
    // Browser-recorded WebM often has no container duration. Decode at most 16
    // seconds to measure a short clip and reject input longer than H3 accepts.
    const { stdout } = await this.command(['-i', this.path(asset), '-t', String(probeSeconds), '-progress', 'pipe:1', '-nostats', '-f', 'null', '-'], signal);
    const times = [...stdout.matchAll(/out_time_us=(\d+)/g)].map(item => Number(item[1]) / 1000000);
    const duration = Math.max(0, ...times);
    if (!duration) throw new Error(`无法读取「${asset.name}」的实际时长，请重新上传有效媒体文件。`);
    return duration;
  }
  async converted(asset, suffix, args, signal, sourcePath = this.path(asset)) {
    const temporary = join(this.dataDir, 'outputs', `${crypto.randomUUID()}.${suffix}`);
    try {
      await this.command(['-y', '-i', sourcePath, ...args, temporary], signal);
      signal?.throwIfAborted();
      return await readFile(temporary, { signal });
    } finally { await unlink(temporary).catch(() => {}); }
  }
  async image(asset, signal) {
    // A small JPEG can expand past the gateway's byte budget when decoded into
    // PNG. Keep the best fitting PNG instead of discarding the reference. The
    // smaller passes preserve alpha and aspect ratio and never upscale input.
    signal?.throwIfAborted();
    let source;
    try { source = await open(this.path(asset), constants.O_RDONLY | (constants.O_NOFOLLOW || 0)); }
    catch { signal?.throwIfAborted(); throw new Error('无法读取参考图片，请重新上传有效的普通图片文件。'); }
    const snapshot = join(this.dataDir, 'outputs', `${crypto.randomUUID()}.input`);
    try {
      const details = await source.stat();
      const inputLimit = 20 * 1024 * 1024;
      if (!details.isFile() || !details.size || details.size > inputLimit) throw new Error('参考图片须为不超过 20 MB 的普通图片文件。');
      const original = await source.readFile({ signal });
      signal?.throwIfAborted();
      if (!original.length || original.length > inputLimit) throw new Error('参考图片超过 20 MB 本地读取上限。');
      // Decode our private snapshot, rather than following a replaced asset path.
      await writeFile(snapshot, original, { mode: 0o600, flag: 'wx', signal });
      for (const maximum of [4096, 2048, 1600, 1280]) {
        signal?.throwIfAborted();
        const bytes = await this.converted(asset, 'png', ['-frames:v', '1', '-vf', `scale=w=min(${maximum}\\,iw):h=min(${maximum}\\,ih):force_original_aspect_ratio=decrease,format=rgba`, '-compression_level', '9'], signal, snapshot);
        if (bytes.length && bytes.length <= 10 * 1024 * 1024) return { bytes, mime: 'image/png', name: `${asset.id}.png` };
      }
      throw new Error(`「${asset.name}」无法转换到图片接口 10 MB 限制以内，请重新上传较小图片。`);
    } finally { await source.close(); await unlink(snapshot).catch(() => {}); }
  }
  async video(asset, signal) {
    const duration = await this.duration(asset, signal);
    if (duration < 2 || duration > 15) throw new Error(`参考视频实际时长为 ${duration.toFixed(2)} 秒；H3 单次参考视频需为 2–15 秒，请先截取片段。`);
    const bytes = await this.converted(asset, 'mp4', ['-vf', 'scale=w=min(1920\\,iw):h=min(1920\\,ih):force_original_aspect_ratio=decrease:force_divisible_by=2', '-r', '30', '-c:v', 'libx264', '-preset', 'fast', '-crf', '22', '-c:a', 'aac', '-movflags', '+faststart'], signal);
    if (bytes.length > 50 * 1024 * 1024) throw new Error('参考视频转换后超过 H3 的 50 MB 限制，请上传更小的片段。');
    return { bytes, mime: 'video/mp4', name: `${asset.id}.mp4`, duration };
  }
  async audio(asset, signal) {
    const duration = await this.duration(asset, signal);
    if (duration < 2 || duration > 15) throw new Error(`音频「${asset.name}」需为 2–15 秒。`);
    const bytes = await this.converted(asset, 'mp3', ['-vn', '-c:a', 'libmp3lame', '-b:a', '128k'], signal);
    if (bytes.length > 15 * 1024 * 1024) throw new Error('参考音频转换后超过 H3 的 15 MB 限制。');
    return { bytes, mime: 'audio/mpeg', name: `${asset.id}.mp3`, duration };
  }
  async nativeReference(asset, { kind, maxDuration, minDuration = 2, start, end }, signal) {
    if (!['video', 'audio'].includes(kind) || !Number.isFinite(minDuration) || minDuration <= 0 || !Number.isFinite(maxDuration) || maxDuration < minDuration || maxDuration > 30) throw new Error('原生参考媒体能力设置无效。');
    const total = await this.duration(asset, signal, start === undefined ? maxDuration + 1 : 121);
    if (!Number.isFinite(total) || total < minDuration) throw new Error('原生参考媒体真实时长不足。');
    const ranged = start !== undefined || end !== undefined;
    if (ranged && (kind !== 'video' || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || end > total + 0.05 || total > 120)) throw new Error('原生参考切片范围或真实源时长无效。');
    if (ranged) {
      end = Math.min(end, total);
      if (end - start < minDuration) { start = Math.max(0, Math.min(total - minDuration, (start + end) / 2 - minDuration / 2)); end = start + minDuration; }
    }
    const duration = ranged ? end - start : total;
    if (!Number.isFinite(duration) || duration < minDuration || duration > maxDuration) throw new Error('参考媒体真实时长超出所选原生模型范围。');
    const bytes = kind === 'audio'
      ? await this.converted(asset, 'mp3', ['-vn', '-c:a', 'libmp3lame', '-b:a', '128k'], signal)
      : await this.converted(asset, 'mp4', [...(ranged ? ['-ss', String(start), '-t', String(duration)] : []), '-map', '0:v:0', '-map', '0:a?', '-vf', 'scale=w=min(1920\\,iw):h=min(1920\\,ih):force_original_aspect_ratio=decrease:force_divisible_by=2', '-r', '30', '-c:v', 'libx264', '-preset', 'fast', '-crf', '22', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart'], signal);
    if (!bytes.length || bytes.length > (kind === 'audio' ? 15 : 50) * 1024 * 1024) throw new Error('原生参考转换超过本地媒体大小限制。');
    return { bytes, mime: kind === 'audio' ? 'audio/mp3' : 'video/mp4', name: `${asset.id}.${kind === 'audio' ? 'mp3' : 'mp4'}`, duration, ...(ranged ? { sourceStart: start, sourceEnd: end } : {}) };
  }
  async characterReplacementVideo(asset, signal) {
    // Keep the original edit input intact. Do not trim, resize or manufacture
    // its duration from the browser's upload metadata.
    if (!['video/mp4', 'video/quicktime'].includes(asset.mime)) throw new Error('人物替换原视频需为MP4或MOV格式。');
    const path = this.path(asset), file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    const identity = value => ({ dev:String(value.dev), ino:String(value.ino), size:String(value.size), mtimeNs:String(value.mtimeNs), ctimeNs:String(value.ctimeNs) });
    try {
      const before = await file.stat({ bigint:true });
      if (!before.isFile() || before.size <= 0n || before.size > 200n * 1024n * 1024n) throw new Error('人物替换原视频需为不超过200MB的普通视频文件。');
      const bytes = await file.readFile({signal});
      if (BigInt(bytes.length) !== before.size) throw new Error('原视频读取期间发生变化，请重新上传后核价。');
      let ffprobe = 'ffprobe';
      const sibling = join(dirname(this.ffmpeg || await findFfmpeg(this.ffmpegPath)), 'ffprobe');
      try { await access(sibling, constants.X_OK); ffprobe = sibling; } catch {}
      let raw;
      try {
        const result = await runLocalMedia(() => run(ffprobe, ['-v','error','-protocol_whitelist','file,pipe','-probesize','10000000','-analyzeduration','10000000','-show_streams','-show_format','-of','json',path], {signal,timeout:20000,maxBuffer:2*1024*1024}), {signal});
        raw = JSON.parse(result.stdout);
      } catch (error) { signal?.throwIfAborted(); throw new Error('无法核验原视频的真实时长、尺寸和帧率，请重新上传有效视频。'); }
      const after = await file.stat({bigint:true}), current = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
      try { if (JSON.stringify(identity(before)) !== JSON.stringify(identity(after)) || JSON.stringify(identity(before)) !== JSON.stringify(identity(await current.stat({bigint:true})))) throw new Error('原视频在核价期间发生变化，请重新上传后核价。'); }
      finally { await current.close(); }
      const videos = (raw.streams || []).filter(item => item.codec_type === 'video' && !item.disposition?.attached_pic), video = videos[0];
      const positive = value => Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : undefined;
      const rate = value => { const [n,d] = String(value).split('/').map(Number); return positive(d > 0 ? n/d : NaN); };
      const videoDuration = positive(video?.duration), containerDuration = positive(raw.format?.duration), duration = Math.max(videoDuration || 0, containerDuration || 0);
      const width = positive(video?.width), height = positive(video?.height), fps = rate(video?.avg_frame_rate) || rate(video?.r_frame_rate);
      if (!/(?:^|,)(?:mov|mp4)(?:,|$)/.test(raw.format?.format_name || '') || videos.length !== 1 || !['h264','hevc'].includes(video?.codec_name) || (raw.streams || []).some(item => item.codec_type === 'audio' && !/^(?:aac|mp3|pcm_)/.test(item.codec_name || ''))) throw new Error('原视频编码需为H.264/H.265，音频需为AAC、MP3或MOV的PCM。');
      if (!Number.isFinite(duration) || duration < 2 || duration > 45 || !width || !height || Math.min(width,height) < 240 || Math.max(width,height) > 4096 || Math.max(width/height,height/width) > 8 || !fps || fps < 24 || fps > 60) throw new Error('人物替换原视频需为2–45秒、24–60fps，单边240–4096像素且长宽比不超过8:1。');
      return {bytes,mime:asset.mime,name:`${asset.id}.${asset.mime === 'video/quicktime' ? 'mov' : 'mp4'}`,duration,videoDuration,containerDuration,width,height,fps,sha256:createHash('sha256').update(bytes).digest('hex'),identity:identity(before)};
    } finally { await file.close(); }
  }
  async preserveNativeOutput(output, { audio = true }, signal) {
    if (typeof audio !== 'boolean') throw new Error('原生成片音轨设置无效。');
    const before = await this.probeOutput(output, signal);
    if (!Number.isFinite(before.duration) || before.duration <= 0 || before.duration > 60) throw new Error('原生成片的实际时长无效。');
    const name = `${crypto.randomUUID()}.mp4`, target = this.outputPath({ name });
    try {
      await this.command(['-n', '-i', this.outputPath(output), '-map', '0:v:0', '-c:v', 'libx264', '-preset', 'fast', '-crf', '18', '-pix_fmt', 'yuv420p',
        ...(audio && before.audio ? ['-map', '0:a:0', '-c:a', 'aac', '-b:a', '128k'] : ['-an']), '-movflags', '+faststart', target], signal);
      const actual = await this.probeOutput({ name }, signal);
      if (Math.abs(actual.duration - before.duration) > 0.05) throw new Error('原生成片转码改变了实际时长。');
      return { name, url: `/api/outputs/${name}`, duration: actual.duration, audio: actual.audio, mime: 'video/mp4' };
    } catch (error) { await unlink(target).catch(() => {}); throw error; }
  }
  async download(url, kind, signal) {
    let parsed;
    try { parsed = new URL(url); } catch { throw new Error('模型返回了无效的结果地址。'); }
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('模型结果必须使用 HTTP 或 HTTPS 地址。');
    let response;
    try { response = await this.fetch(parsed, { signal: AbortSignal.any([signal, AbortSignal.timeout(120000)].filter(Boolean)) }); }
    catch (error) { if (signal?.aborted) throw signal.reason; throw new Error('下载模型结果失败，请检查网络后重试。'); }
    if (!response.ok || !response.body) throw new Error(`下载模型结果失败（HTTP ${response.status}）。`);
    const maximum = (kind === 'video' ? 200 : 20) * 1024 * 1024;
    if (Number(response.headers.get('content-length')) > maximum) { await response.body.cancel(); throw new Error('模型结果超过本地保存上限。'); }
    if (kind === 'video') {
      const name = `${crypto.randomUUID()}.mp4`, path = join(this.dataDir, 'outputs', name);
      let file;
      try {
        await mkdir(join(this.dataDir, 'outputs'), { recursive: true });
        file = await open(path, 'wx', 0o600); let size = 0;
        for await (const chunk of response.body) {
          signal?.throwIfAborted(); size += chunk.length;
          if (size > maximum) throw new Error('模型结果超过本地保存上限。');
          await file.writeFile(chunk, { signal });
        }
        await file.close(); file = undefined;
        await inspectVideoFile(path, maximum, signal);
        return { name, size, mime: 'video/mp4', url: `/api/outputs/${name}` };
      } catch (error) {
        await file?.close().catch(() => {}); await unlink(path).catch(() => {});
        if (signal?.aborted) throw signal.reason;
        if (/MP4/.test(error.message)) throw new Error('模型结果不是有效的图片或 MP4 文件。');
        throw error;
      }
    }
    const chunks = []; let length = 0;
    for await (const chunk of response.body) { length += chunk.length; if (length > maximum) { await response.body.cancel().catch(() => {}); throw new Error('模型结果超过本地保存上限。'); } chunks.push(chunk); }
    const bytes = Buffer.concat(chunks);
    return this.saveBytes(bytes,kind,signal);
  }
  async saveImageBytes(bytes, signal) {
    if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length>20*1024*1024) throw new Error('模型图片须为不超过20MB的有效图片字节。');
    return this.saveBytes(Buffer.from(bytes), 'image', signal);
  }
  async saveBytes(bytes, kind, signal) {
    if(kind==='audio'){
      const type=audioOutputType(bytes);if(!type||!bytes.length||bytes.length>20*1024*1024)throw new Error('模型结果不是支持的有效音频文件');
      signal?.throwIfAborted();await mkdir(join(this.dataDir,'outputs'),{recursive:true});
      const name=`${crypto.randomUUID()}.${type.extension}`;await writeFile(join(this.dataDir,'outputs',name),bytes,{mode:0o600});
      return {bytes,name,mime:type.mime,url:`/api/outputs/${name}`};
    }
    const png = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    const jpg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    const webp = bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
    const mp4 = bytes.length > 12 && bytes.toString('ascii', 4, 8) === 'ftyp';
    if (kind === 'video' ? !mp4 : !(png || jpg || webp)) throw new Error('模型结果不是有效的图片或 MP4 文件。');
    const extension = kind === 'video' ? 'mp4' : png ? 'png' : jpg ? 'jpg' : 'webp';
    signal?.throwIfAborted();
    const filename = `${crypto.randomUUID()}.${extension}`;
    await writeFile(join(this.dataDir, 'outputs', filename), bytes, { mode: 0o600 });
    return { bytes, name: filename, mime: kind === 'video' ? 'video/mp4' : `image/${extension === 'jpg' ? 'jpeg' : extension}`, url: `/api/outputs/${filename}` };
  }
  async readImageOutput(url, signal) {
    signal?.throwIfAborted();
    const match = typeof url === 'string'
      ? /^\/api\/outputs\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.(png|jpg|webp))$/.exec(url)
      : null;
    if (!match || match[0] !== url) throw new Error('已保存分镜地址无效；需要本地 UUID 图片文件。');
    const name = match[1]; const extension = match[2];
    let file;
    try { file = await open(join(this.dataDir, 'outputs', name), constants.O_RDONLY | (constants.O_NOFOLLOW || 0)); }
    catch { if (signal?.aborted) throw signal.reason; throw new Error('无法读取已保存分镜，请核对本地图片文件。'); }
    try {
      const maximum = 20 * 1024 * 1024;
      const details = await file.stat();
      signal?.throwIfAborted();
      if (!details.isFile()) throw new Error('已保存分镜不是普通图片文件。');
      if (details.size > maximum) throw new Error('已保存分镜超过 20 MB 本地读取上限。');
      const bytes = await file.readFile({ signal });
      signal?.throwIfAborted();
      if (bytes.length > maximum) throw new Error('已保存分镜超过 20 MB 本地读取上限。');
      const valid = extension === 'png'
        ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        : extension === 'jpg'
          ? bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
          : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
      if (!valid) throw new Error('已保存分镜内容与图片格式不符。');
      return { bytes, mime: `image/${extension === 'jpg' ? 'jpeg' : extension}`, name, url };
    } finally { await file.close(); }
  }
  outputPath(output) {
    if (typeof output?.name !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.mp4$/.test(output.name)) throw new Error('镜头视频文件名无效；需要本地 UUID.mp4 文件。');
    return join(this.dataDir, 'outputs', output.name);
  }
  async readVideoOutput(url, signal, { includeBytes = true } = {}) {
    signal?.throwIfAborted();
    const match = typeof url === 'string' && /^\/api\/outputs\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.mp4)$/.exec(url);
    if (!match || match[0] !== url) throw new Error('已保存镜头地址无效；需要本地 UUID.mp4 文件。');
    if (!includeBytes) {
      const details = await inspectVideoFile(this.outputPath({ name: match[1] }), MAX_VIDEO_SEGMENT_BYTES, signal);
      return { name: match[1], url, size: details.size, mime: 'video/mp4' };
    }
    let file;
    try { file = await open(this.outputPath({ name: match[1] }), constants.O_RDONLY | (constants.O_NOFOLLOW || 0)); }
    catch { signal?.throwIfAborted(); throw new Error('无法读取已保存镜头视频，请核对本地文件。'); }
    try {
      const maximum = 200 * 1024 * 1024;
      const details = await file.stat();
      if (!details.isFile() || details.size > maximum) throw new Error('已保存镜头必须为不超过 200 MB 的普通视频文件。');
      const bytes = await file.readFile({ signal }); signal?.throwIfAborted();
      if (bytes.length > maximum || bytes.length < 12 || bytes.toString('ascii', 4, 8) !== 'ftyp') throw new Error('已保存镜头不是有效的 MP4 文件。');
      return { name: match[1], url, bytes, mime: 'video/mp4' };
    } finally { await file.close(); }
  }
  async probeOutput(output, signal) {
    let stderr;
    try { ({ stderr } = await run(this.ffmpeg, ['-nostdin', '-hide_banner', '-i', this.outputPath(output)], { signal, timeout: 10000, maxBuffer: 1024 * 1024 })); }
    catch (error) { signal?.throwIfAborted(); stderr = error.stderr; }
    const match = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr || '');
    if (!match || !/Video:/.test(stderr || '')) throw new Error('无法读取生成镜头的真实时长或视频轨道。');
    const line=(stderr||'').split('\n').find(value=>/Stream #.*Video:/.test(value));
    const size=/Video:[^\n]*?\b(\d{1,5})x(\d{1,5})\b/.exec(line||'');
    let width=size?Number(size[1]):undefined,height=size?Number(size[2]):undefined;
    const rotation=/displaymatrix:\s*rotation of\s*(-?[\d.]+)\s*degrees/i.exec(stderr||'');
    if(rotation&&Math.abs(Math.round(Number(rotation[1])/90)%2)===1)[width,height]=[height,width];
    const fps=/\b([\d.]+)\s*fps\b/.exec(line||'');
    return { duration: Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]), audio: /Audio:/.test(stderr),
      ...(width>0&&height>0?{width,height}:{}),...(fps&&Number(fps[1])>0?{fps:Number(fps[1])}:{}) };
  }
  async probeVideoTrack(output, signal) {
    // Stream-copy packet PTS + duration rather than container duration: a long
    // audio tail must never make a one-second picture look like fifteen seconds.
    // Packet order can differ from presentation order (H.264 B frames).
    const { stdout } = await runLocalMedia(() => run(this.ffmpeg, ['-nostdin','-v','error','-i',this.outputPath(output),'-map','0:v:0','-an','-c:v','copy','-f','framecrc','pipe:1'], { signal, timeout:60000, maxBuffer:8*1024*1024 }), { signal });
    const timebase = /^#tb\s+0:\s*(\d+)\/(\d+)/m.exec(stdout);
    if (!timebase || !Number(timebase[2])) throw new Error('无法核验视频轨的真实时间轴。');
    const scale = Number(timebase[1]) / Number(timebase[2]); let start=Infinity,end=-Infinity,packets=0;
    for (const line of stdout.split('\n')) {
      if (!/^0,/.test(line)) continue;
      const columns=line.split(','),pts=Number(columns[2]),duration=Number(columns[3]);
      if (!Number.isFinite(pts) || !Number.isFinite(duration) || duration<=0) throw new Error('视频轨缺少可核验的帧时间。');
      start=Math.min(start,pts*scale);end=Math.max(end,(pts+duration)*scale);packets++;
    }
    if (!packets || !Number.isFinite(end-start) || end<=start) throw new Error('视频轨不含有效画面。');
    return { duration:end-start,packets };
  }
  async referenceClip(asset, { start, end }, signal) {
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) throw new Error('镜头参考来源时间范围无效。');
    const total = await this.duration(asset, signal, 121);
    if (total < 2 || total > 120) throw new Error('分阶段参考视频实际时长需为 2–120 秒。');
    if (end > total + 0.05) throw new Error('镜头来源结束时间超出参考视频实际时长。');
    end = Math.min(end, total);
    if (end - start > 15.005) throw new Error('单镜参考来源超过 H3 的 15 秒限制，请拆分镜头或缩短来源区间。');
    // Short shots use neighbouring reference context; their generated output is
    // still trimmed to the confirmed target duration, never padded with frames.
    if (end - start < 2) {
      const middle = (start + end) / 2;
      start = Math.max(0, Math.min(total - 2, middle - 1)); end = start + 2;
    }
    const duration = Math.min(15, end - start);
    const bytes = await this.converted(asset, 'mp4', ['-ss', String(start), '-t', String(duration), '-map', '0:v:0', '-map', '0:a?',
      '-vf', 'scale=w=min(1920\\,iw):h=min(1920\\,ih):force_original_aspect_ratio=decrease:force_divisible_by=2',
      '-r', '30', '-c:v', 'libx264', '-preset', 'fast', '-crf', '22', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart'], signal);
    if (bytes.length > 50 * 1024 * 1024) throw new Error('参考镜头转换后超过 H3 的 50 MB 限制。');
    return { bytes, mime: 'video/mp4', name: `${crypto.randomUUID()}.mp4`, duration, sourceStart: start, sourceEnd: start + duration };
  }
  async frameAt(asset, time, signal) {
    if (!Number.isFinite(time) || time < 0) throw new Error('参考抽帧时间无效。');
    const duration = await this.duration(asset, signal, 121);
    if (time >= duration) throw new Error('参考抽帧时间超出视频实际时长。');
    const bytes = await this.converted(asset, 'png', ['-ss', String(time), '-frames:v', '1', '-vf', 'scale=w=min(1280\\,iw):h=min(1280\\,ih):force_original_aspect_ratio=decrease'], signal);
    return { bytes, mime: 'image/png', name: `${crypto.randomUUID()}.png` };
  }
  async previewReferenceClip(asset, { start, end, duration, ratio, resolution, audio }, signal) {
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || !Number.isFinite(duration) || duration < 1 / 30) throw new Error('模拟镜头来源或目标时长无效。');
    const total = await this.duration(asset, signal, 121);
    if (end > total + 0.05 || total > 120) throw new Error('模拟镜头来源超出参考视频实际时长或 120 秒限制。');
    end = Math.min(end, total);
    const span = end - start; let tempo = span / duration; const audioFilters = [];
    while (tempo < 0.5) { audioFilters.push('atempo=0.5'); tempo *= 2; }
    while (tempo > 2) { audioFilters.push('atempo=2'); tempo /= 2; }
    audioFilters.push(`atempo=${tempo}`);
    const name = `${crypto.randomUUID()}.mp4`; const target = this.outputPath({ name });
    try {
      await this.command(['-n', '-ss', String(start), '-t', String(span), '-i', this.path(asset), '-map', '0:v:0',
        ...(audio ? ['-map', '0:a?', '-af', audioFilters.join(',')] : ['-an']),
        '-vf', `setpts=${duration / span}*(PTS-STARTPTS),tpad=stop_mode=clone:stop_duration=${duration},fps=30,trim=duration=${duration}`, '-c:v', 'libx264', '-preset', 'fast', '-crf', '20', '-pix_fmt', 'yuv420p',
        ...(audio ? ['-c:a', 'aac'] : []), '-t', String(duration), '-movflags', '+faststart', target], signal);
      return await this.normalizeClip({ name }, { duration, ratio, resolution, audio }, signal);
    } finally { await unlink(target).catch(() => {}); }
  }
  clipDimensions({ ratio, resolution, width, height }) {
    const shortSides = { '480p': 480, '720p': 720, '768P': 768, '1080p': 1080, '2K': 1440 };
    const parts=typeof ratio==='string'&&/^[1-9]\d{0,4}:[1-9]\d{0,4}$/.test(ratio)?ratio.split(':').map(Number):[];
    const aspect=parts[0]/parts[1];
    if (!Number.isFinite(aspect)||aspect<0.1||aspect>10||!shortSides[resolution]) throw new Error('镜头合成比例或分辨率不支持。');
    const explicit = width !== undefined || height !== undefined;
    if (explicit && ![width, height].every(value => Number.isInteger(value) && value >= 2 && value <= 8192 && value % 2 === 0)) throw new Error('原生成片尺寸须为有效的偶数像素宽高。');
    if (explicit && Math.abs(width - height * aspect) > Math.max(2, height * aspect * 0.01)) throw new Error('原生成片实际比例与确认比例不一致，不能擅自改画面比例。');
    const short = shortSides[resolution];
    const dimensions=explicit ? { width, height } : { width: Math.round((aspect >= 1 ? short * aspect : short) / 2) * 2, height: Math.round((aspect >= 1 ? short : short / aspect) / 2) * 2 };
    if(Math.max(dimensions.width,dimensions.height)>8192||dimensions.width*dimensions.height>33554432)throw new Error('镜头合成尺寸超过本地处理上限。');
    return dimensions;
  }
  async normalizeClip(output, { duration, ratio, resolution, audio, width: targetWidth, height: targetHeight }, signal) {
    this.outputPath(output);
    if (!Number.isFinite(duration) || duration < 1 / 30 || duration > 60 || typeof audio !== 'boolean') throw new Error('镜头成片时长或音轨设置无效。');
    const { width, height } = this.clipDimensions({ ratio, resolution, width: targetWidth, height: targetHeight });
    signal?.throwIfAborted();
    const source = await this.probeOutput(output, signal);
    if (source.duration < duration - 0.04) throw new Error(`生成镜头只有 ${source.duration.toFixed(2)} 秒，短于确认的 ${duration.toFixed(2)} 秒；请重生成该镜头。`);
    const picture = await this.probeVideoTrack(output, signal);
    if (picture.duration < duration - 1/30 - 0.001) throw new Error(`生成镜头实际画面只有${picture.duration.toFixed(2)}秒，短于确认的${duration.toFixed(2)}秒；不能用长音轨或补帧冒充完整镜头。`);
    const name = `${crypto.randomUUID()}.mp4`; const target = this.outputPath({ name });
    try {
      const args = ['-n', '-i', this.outputPath(output)];
      if (audio && !source.audio) args.push('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo');
      args.push('-map', '0:v:0', '-vf', `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,trim=duration=${duration},setpts=PTS-STARTPTS`,
        '-c:v', 'libx264', '-preset', 'fast', '-crf', '18', '-pix_fmt', 'yuv420p', '-video_track_timescale', '90000');
      if (audio) args.push('-map', source.audio ? '0:a:0' : '1:a:0', '-af', `aresample=48000,apad,atrim=duration=${duration},asetpts=PTS-STARTPTS`, '-ac', '2', '-c:a', 'aac', '-b:a', '128k');
      else args.push('-an');
      args.push('-t', String(duration), '-movflags', '+faststart', target);
      await this.command(args, signal); signal?.throwIfAborted();
      const normalized = { name, url: `/api/outputs/${name}`, duration, width, height };
      const actual = await this.probeOutput(normalized, signal);
      if (actual.duration < duration - 0.04) throw new Error('镜头实际画面不足确认时长，未使用补帧掩盖不足。');
      return normalized;
    } catch (error) { await unlink(target).catch(() => {}); throw error; }
  }
  async mixVoiceovers(output, entries, { duration, replaceAudio = true }, signal) {
    if (!Array.isArray(entries) || !entries.length || entries.length > 60 || !Number.isFinite(duration) || duration < 4 || duration > H3_MAX_TARGET_DURATION || typeof replaceAudio !== 'boolean') throw new Error('角色配音合成参数无效。');
    const source = await this.probeOutput(output, signal);
    if (source.duration < duration - 0.04) throw new Error('成片视频不足目标时长。');
    const args = ['-n', '-i', this.outputPath(output)];
    const filters = []; const tracks = [];
    for (const [index, entry] of entries.entries()) {
      if (!entry.asset?.mime?.startsWith('audio/') || !Number.isFinite(entry.start) || !Number.isFinite(entry.end) || entry.start < 0 || entry.end <= entry.start || entry.end > duration + 0.01) throw new Error('配音音轨或时间范围无效。');
      const actual = await this.duration(entry.asset, signal, 121);
      if (actual <= 0 || actual > entry.end - entry.start + 0.04) throw new Error('配音长于对应镜头，请调整文案后重新生成。');
      args.push('-i', this.path(entry.asset));
      filters.push(`[${index + 1}:a:0]aresample=48000,asetpts=PTS-STARTPTS,adelay=${Math.round(entry.start * 1000)}:all=1[voice${index}]`);
      tracks.push(`[voice${index}]`);
    }
    if (!replaceAudio && source.audio) { filters.push('[0:a:0]aresample=48000,volume=0.25[original]'); tracks.unshift('[original]'); }
    filters.push(`${tracks.join('')}amix=inputs=${tracks.length}:duration=longest:normalize=0,alimiter=limit=0.95:level=0,apad,atrim=duration=${duration}[mix]`);
    const name = `${crypto.randomUUID()}.mp4`; const target = this.outputPath({ name });
    try {
      await this.command([...args, '-filter_complex', filters.join(';'), '-map', '0:v:0', '-map', '[mix]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-ac', '2', '-t', String(duration), '-movflags', '+faststart', target], signal);
      signal?.throwIfAborted(); const mixed = { name, url: `/api/outputs/${name}`, duration };
      const actual = await this.probeOutput(mixed, signal);
      if (!actual.audio || Math.abs(actual.duration - duration) > 0.08) throw new Error('配音合成后的实际音轨或时长校验失败。');
      return mixed;
    } catch (error) { await unlink(target).catch(() => {}); throw error; }
  }
  async composeClips(clips, { duration, ratio, resolution, audio, width, height }, signal) {
    if (!Array.isArray(clips) || !clips.length || clips.length > 60) throw new Error('合成需提供 1–60 个有效镜头。');
    if (!Number.isFinite(duration) || duration < 4 || duration > H3_MAX_TARGET_DURATION) throw new Error('合成目标时长需为 4–240 秒。');
    if (typeof audio !== 'boolean') throw new Error('合成音轨设置须为布尔值。');
    const dimensions = this.clipDimensions({ ratio, resolution, width, height });
    if (Math.abs(clips.reduce((sum, clip) => sum + clip.duration, 0) - duration) > 0.005) throw new Error('合成镜头总时长与目标时长不一致。');
    let timeline = 0;
    for (const clip of clips) {
      if (!Number.isFinite(clip.duration) || clip.duration <= 0 || clip.start !== undefined && (!Number.isFinite(clip.start) || Math.abs(clip.start - timeline) > 0.005) || clip.end !== undefined && (!Number.isFinite(clip.end) || Math.abs(clip.end - timeline - clip.duration) > 0.005)) throw new Error('合成镜头的顺序、起止时间与确认时间轴不一致。');
      timeline += clip.duration;
    }
    const normalized = [];
    const name = `${crypto.randomUUID()}.mp4`; const target = this.outputPath({ name });
    try {
      let previousFrames = 0;
      for (const clip of clips) {
        const file = await this.readVideoOutput(clip.url, signal, { includeBytes: false });
        // Round the cumulative timeline, avoiding cumulative one-frame errors
        // when many shots have fractional-second boundaries.
        const endFrames = Math.round((clip.end ?? (previousFrames / 30 + clip.duration)) * 30);
        const frames = endFrames - previousFrames;
        if (frames <= 0) throw new Error('镜头时长不足一帧，请合并相邻镜头后再合成。');
        normalized.push(await this.normalizeClip(file, { duration: frames / 30, ratio, resolution, audio, ...dimensions }, signal));
        previousFrames = endFrames;
      }
      const filters = normalized.flatMap((file, index) => [
        `[${index}:v:0]trim=duration=${file.duration},setpts=PTS-STARTPTS[v${index}]`,
        ...(audio ? [`[${index}:a:0]atrim=duration=${file.duration},asetpts=PTS-STARTPTS[a${index}]`] : []),
      ]);
      const inputs = normalized.map((_, index) => `[v${index}]${audio ? `[a${index}]` : ''}`).join('');
      filters.push(`${inputs}concat=n=${normalized.length}:v=1:a=${audio ? 1 : 0}[video]${audio ? '[audio]' : ''}`);
      await this.command(['-n', ...normalized.flatMap(file => ['-i', this.outputPath(file)]), '-filter_complex', filters.join(';'), '-map', '[video]',
        ...(audio ? ['-map', '[audio]', '-c:a', 'aac', '-ar', '48000', '-ac', '2'] : ['-an']),
        '-c:v', 'libx264', '-preset', 'fast', '-crf', '18', '-pix_fmt', 'yuv420p', '-r', '30', '-t', String(duration), '-movflags', '+faststart', target], signal, { timeoutMs: Math.max(120000, duration * 2000) });
      signal?.throwIfAborted();
      const result = { name, url: `/api/outputs/${name}` };
      const actual = await this.probeOutput(result, signal);
      if (Math.abs(actual.duration - duration) > 0.12) throw new Error('合成实际时长与确认时间轴不一致，请核对镜头文件。');
      const picture = await this.probeVideoTrack(result, signal);
      if (Math.abs(picture.duration-duration) > 1/30 + 0.001) throw new Error('合成视频轨的真实画面时长与确认时间轴不一致，未使用音轨长度替代。');
      return { ...result, ...dimensions, duration: actual.duration, audio: actual.audio };
    } catch (error) { await unlink(target).catch(() => {}); throw error; }
    finally { await Promise.all(normalized.map(file => unlink(this.outputPath(file)).catch(() => {}))); }
  }
  async mute(output, signal) {
    const filename = `${crypto.randomUUID()}.mp4`;
    await this.command(['-y', '-i', join(this.dataDir, 'outputs', output.name), '-c:v', 'copy', '-an', '-movflags', '+faststart', join(this.dataDir, 'outputs', filename)], signal);
    return { name: filename, url: `/api/outputs/${filename}` };
  }
  async finalize(output, { duration, audio } = {}, signal) {
    if (typeof output?.name !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.mp4$/.test(output.name)) {
      throw new Error('成片文件名无效；需要本地 UUID.mp4 文件。');
    }
    if (!Number.isFinite(duration) || duration <= 0) throw new Error('成片时长需为有限的正数。');
    if (typeof audio !== 'boolean') throw new Error('成片音轨设置需为布尔值。');
    signal?.throwIfAborted();
    const filename = `${crypto.randomUUID()}.mp4`;
    const target = join(this.dataDir, 'outputs', filename);
    try {
      await this.command([
        '-n', '-i', join(this.dataDir, 'outputs', output.name), '-t', String(duration),
        '-map', '0:v:0', ...(audio ? ['-map', '0:a?', '-c:a', 'aac'] : ['-an']),
        // Keep input dimensions and timestamps. Passthrough avoids duplicating
        // frames to fill a requested duration when the source is shorter.
        '-vf', 'setpts=PTS-STARTPTS', '-fps_mode', 'passthrough',
        '-c:v', 'libx264', '-preset', 'fast', '-crf', '18', '-movflags', '+faststart', target,
      ], signal);
      signal?.throwIfAborted();
      return { name: filename, url: `/api/outputs/${filename}` };
    } catch (error) {
      await unlink(target).catch(() => {});
      throw error;
    }
  }
}
