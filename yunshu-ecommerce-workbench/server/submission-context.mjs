import { AsyncLocalStorage } from 'node:async_hooks';

const submission = new AsyncLocalStorage();
// These are creation endpoints used by the workbench adapters. Uploads,
// polling, downloads and Gemini file lifecycle requests are not billed here.
const creationPath = /(?:\/images\/(?:generations|edits)|\/chat\/completions|\/v2\/video_generation|\/models\/[^/]+:generateContent|\/api\/v1\/model-runtime\/invoke|\/v1\/videos\/generations|\/v1\/media\/generate)\/?$/;

export const withSubmissionTracking = (beforeSubmit, work) => submission.run(beforeSubmit, work);

export function trackSubmissionFetch(fetchImpl = fetch) {
  return async (input, options = {}) => {
    const beforeSubmit = submission.getStore();
    const method = String(options.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const url = new URL(input instanceof Request ? input.url : String(input));
    const signal = options.signal || (input instanceof Request ? input.signal : undefined);
    if (beforeSubmit && method === 'POST' && creationPath.test(url.pathname)) {
      signal?.throwIfAborted();
      let notSent;
      try { notSent = await beforeSubmit(); }
      catch (error) { error.mediaRequestNotSent = true; throw error; }
      try { signal?.throwIfAborted(); }
      catch (error) { await notSent?.(); error.mediaRequestNotSent = true; throw error; }
    }
    return fetchImpl(input, options);
  };
}
