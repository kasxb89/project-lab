import { open, unlink } from 'node:fs/promises';
import { constants } from 'node:fs';

export const MAX_VIDEO_SEGMENT_BYTES = 200 * 1024 * 1024;
// Four minutes at up to ~35 Mbit/s, bounded independently from single clips.
export const MAX_COMPOSED_VIDEO_BYTES = 1024 * 1024 * 1024;

async function checked(file, maximum, signal) {
  signal?.throwIfAborted();
  const details = await file.stat(), header = Buffer.alloc(16);
  if (!details.isFile() || details.size <= 12 || details.size > maximum) throw new Error('视频文件无效或超过本地保存上限。');
  const { bytesRead } = await file.read(header, 0, header.length, 0);
  if (bytesRead <= 12 || header.toString('ascii', 4, 8) !== 'ftyp') throw new Error('文件不是有效的 MP4。');
  return details;
}
export async function inspectVideoFile(path, maximum = MAX_VIDEO_SEGMENT_BYTES, signal) {
  let file;
  try { file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW || 0)); return await checked(file, maximum, signal); }
  finally { await file?.close(); }
}
export async function copyVideoFile(source, target, maximum = MAX_VIDEO_SEGMENT_BYTES, signal) {
  let input, output, created = false;
  try {
    input = await open(source, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    const details = await checked(input, maximum, signal);
    output = await open(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600); created = true;
    const buffer = Buffer.allocUnsafe(Math.min(256 * 1024, details.size));
    for (let position = 0; position < details.size;) {
      signal?.throwIfAborted();
      const { bytesRead } = await input.read(buffer, 0, Math.min(buffer.length, details.size - position), position);
      if (!bytesRead) throw new Error('源视频读取不完整。');
      for (let written = 0; written < bytesRead;) {
        const result = await output.write(buffer, written, bytesRead - written, position + written);
        if (!result.bytesWritten) throw new Error('视频写入未完成。');
        written += result.bytesWritten;
      }
      position += bytesRead;
    }
    if ((await output.stat()).size !== details.size) throw new Error('视频保存不完整。');
    signal?.throwIfAborted();
    return details.size;
  } catch (error) { if (created) await unlink(target).catch(() => {}); throw error; }
  finally { await Promise.allSettled([input?.close(), output?.close()]); }
}
