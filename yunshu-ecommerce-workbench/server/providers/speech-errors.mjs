export class SpeechError extends Error {
  constructor(message, { code = 'SPEECH_ERROR', status } = {}) {
    super(message); this.name = 'SpeechError'; this.code = code;
    if (status !== undefined) this.status = status;
  }
}
