// Native input schemas may allow larger files; the configured file upload
// endpoint accepts at most 50 MiB for each image, video or audio file.
export const YCAPI_MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

export function effectiveYcapiMaxUploadBytes(nativeMaxBytes) {
  return typeof nativeMaxBytes === 'number' && Number.isFinite(nativeMaxBytes) && nativeMaxBytes > 0
    ? Math.min(nativeMaxBytes, YCAPI_MAX_UPLOAD_BYTES)
    : YCAPI_MAX_UPLOAD_BYTES;
}
