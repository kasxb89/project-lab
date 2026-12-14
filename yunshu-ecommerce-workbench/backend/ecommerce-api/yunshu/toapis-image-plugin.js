export const meta = {
  apiVersion: 1,
  key: "toapis-image",
  name: "云枢视频 · GPT Image 2",
  icon: "text:TI",
  version: "1.3.0",
  author: { name: "Yunshu" },
  description: { en: "Async GPT Image 2 generation for Yunshu Video", zh: "云枢视频 GPT Image 2 异步生图" },
  baseUrl: "https://toapis.cn",
  models: ["yunshu-internal-gpt-image-2"],
  fetchMode: "per_task",
  usageSchema: {
    image_count: { type: "number", unit: "count", description: { en: "Image generation unit price", zh: "图片生成单价" } },
    resolution: {
      enum: ["1k", "2k", "4k"],
      description: { en: "Output image resolution", zh: "输出图片分辨率" },
      enumLabels: { "1k": { en: "1K", zh: "1K" }, "2k": { en: "2K", zh: "2K" }, "4k": { en: "4K", zh: "4K" } },
    },
  },
  usageExamples: [
    { label: "1K", facts: { image_count: 1, resolution: "1k" } },
    { label: "2K", facts: { image_count: 1, resolution: "2k" } },
    { label: "4K", facts: { image_count: 1, resolution: "4k" } },
  ],
  routes: [
    {
      method: "POST",
      path: "/toapis/v1/images/generations",
      type: "submit",
      models: ["yunshu-internal-gpt-image-2"],
      decode: "decodeSubmit",
      render: "renderSubmit",
    },
    { method: "GET", path: "/toapis/v1/images/generations/:task_id", type: "query", render: "renderTask" },
  ],
};

function record(value) {
  return value && typeof value === "object" && !Array.isArray(value);
}

function imageResolution(value) {
  if (value === undefined) return "1k";
  if (typeof value !== "string" || !/^(1k|2k|4k)$/i.test(value)) {
    throw new Error("resolution must be 1k, 2k or 4k");
  }
  return value.toLowerCase();
}

// ToAPIs uses size for aspect ratio, never a pixel count. Resolution owns the
// tariff; this product-specific plugin rejects pixel-size aliases.
const IMAGE_RATIOS = ["1:1", "3:2", "2:3", "4:3", "3:4", "5:4", "4:5", "16:9", "9:16", "2:1", "1:2", "21:9", "9:21"];
function imageAspectRatio(body) {
  let ratio;
  if (body.size !== undefined) {
    if (!IMAGE_RATIOS.includes(body.size)) throw new Error("size must be a supported image aspect ratio");
    ratio = body.size;
  }
  if (body.aspect_ratio !== undefined) {
    if (typeof body.aspect_ratio !== "string" || !IMAGE_RATIOS.includes(body.aspect_ratio))
      throw new Error("aspect_ratio must be a supported image aspect ratio");
    if (ratio && ratio !== body.aspect_ratio) throw new Error("image aspect ratio aliases must agree");
    ratio = body.aspect_ratio;
  }
  return ratio;
}

// The sandbox has no WHATWG URL class or DNS resolver. Accept unambiguous
// authorities and reject local/reserved literals and local DNS suffixes here;
// the vendor remains responsible for DNS resolution and redirect policy.
function publicImageURL(value, apiKey) {
  if (typeof value !== "string" || value.length > 8192 || /[\s\\\x00-\x1f\x7f]/.test(value) || apiKey && value.includes(apiKey)) return false;
  const match = /^(https?):\/\/([^/?#]+)(?:[/?#]|$)/i.exec(value);
  if (!match || /[@%\x80-\uffff]/.test(match[2])) return false;
  let host;
  let port;
  if (match[2].startsWith("[")) {
    const literal = /^\[([0-9a-f:]+)\](?::([0-9]+))?$/i.exec(match[2]);
    if (!literal) return false;
    host = literal[1].toLowerCase();
    port = literal[2];
    const halves = host.split("::");
    if (halves.length > 2) return false;
    const left = halves[0] ? halves[0].split(":") : [];
    const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
    if (left.length + right.length > 8) return false;
    const groups = halves.length === 1 ? left : left.concat(Array(8 - left.length - right.length).fill("0"), right);
    if (groups.length !== 8 || halves.length === 2 && left.length + right.length >= 8 || groups.some(function (part) { return !/^[0-9a-f]{1,4}$/.test(part); })) return false;
    const words = groups.map(function (part) { return parseInt(part, 16); });
    // Restrict literals to global unicast; exclude translation/tunnel and
    // documentation ranges that can disguise a local IPv4 destination.
    if (words[0] < 0x2000 || words[0] > 0x3fff || words[0] === 0x2002 || words[0] === 0x2001 && (words[1] === 0 || words[1] === 0x0db8) || words[0] === 0x3fff && words[1] < 0x1000) return false;
  } else {
    const authority = /^([^:]+)(?::([0-9]+))?$/.exec(match[2]);
    if (!authority) return false;
    host = authority[1].toLowerCase().replace(/\.$/, "");
    port = authority[2];
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
      const parts = host.split(".");
      if (parts.some(function (part) { return !/^(0|[1-9]\d{0,2})$/.test(part) || Number(part) > 255; })) return false;
      const octets = parts.map(Number);
      if (octets[0] === 0 || octets[0] === 10 || octets[0] === 127 || octets[0] >= 224 ||
          octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127 ||
          octets[0] === 169 && octets[1] === 254 || octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31 ||
          octets[0] === 192 && (octets[1] === 168 || octets[1] === 0 && (octets[2] === 0 || octets[2] === 2)) ||
          octets[0] === 198 && (octets[1] === 18 || octets[1] === 19 || octets[1] === 51 && octets[2] === 100) ||
          octets[0] === 203 && octets[1] === 0 && octets[2] === 113) return false;
    } else {
      const labels = host.split(".");
      if (host.length > 253 || labels.length < 2 || labels.some(function (label) { return !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label); }) ||
          /^(?:0x[0-9a-f]+|\d+)$/i.test(labels[labels.length - 1]) ||
          /(?:^|\.)(?:localhost|local|localdomain|internal|lan|home|test|invalid)$/.test(host)) return false;
    }
  }
  return port === undefined || Number(port) >= 1 && Number(port) <= 65535;
}

function referenceImages(body) {
  if (body.reference_images === undefined) return undefined;
  if (!Array.isArray(body.reference_images) || body.reference_images.length > 14 || body.reference_images.some(function (url) { return !publicImageURL(url); })) {
    throw new Error("reference_images must contain up to fourteen public HTTP or HTTPS URLs");
  }
  return body.reference_images.slice();
}

function images(body) {
  return Array.isArray(body && body.result && body.result.data)
    ? body.result.data.filter(function (item) {
        return record(item) && typeof item.url === "string" && item.url.startsWith("https://");
      })
    : [];
}

function imageCount(body) {
  return images(body).length;
}

function publicResults(body, apiKey) {
  const values = images(body);
  if (values.some(function (item) { return !publicImageURL(item.url, apiKey); })) return [];
  return values.map(function (item) { return { url: item.url }; });
}

export function buildSubmitRequest(ctx) {
  if (ctx.requestBody.n !== undefined && ctx.requestBody.n !== 1) throw new Error("only one image per task is supported");
  const body = { model: "gpt-image-2", prompt: ctx.requestBody.prompt, n: 1, resolution: imageResolution(ctx.requestBody.resolution), response_format: "url" };
  const ratio = imageAspectRatio(ctx.requestBody);
  if (ratio !== undefined) body.size = ratio;
  const references = referenceImages(ctx.requestBody);
  if (references !== undefined) body.reference_images = references;
  return {
    url: ctx.baseUrl + "/v1/images/generations",
    method: "POST",
    headers: { Authorization: "Bearer " + ctx.apiKey, "Content-Type": "application/json", Accept: "application/json" },
    body,
    action: "generate",
  };
}

export function parseSubmitResponse(ctx, response) {
  const body = response.body;
  if (!record(body) || typeof body.id !== "string" || !/^[a-zA-Z0-9_-]{1,200}$/.test(body.id) || ctx.apiKey && body.id.includes(ctx.apiKey) || body.object !== "generation.task") {
    throw new Error("ToAPIs did not return an image task");
  }
  // Persist the validated upstream tariff selector before any polling. The
  // query context has no requestBody, and result pixels are not tariff facts.
  const result = { taskId: body.id, taskData: body, state: { resolution: imageResolution(ctx.requestBody.resolution) } };
  const outputImages = publicResults(body, ctx.apiKey);
  if (body.status === "completed" && outputImages.length > 0) {
    result.immediate = { status: "SUCCESS", progress: "100%", remoteUrl: outputImages[0].url };
  } else if (body.status === "failed") {
    result.immediate = { status: "FAILURE", progress: "100%", reason: "Image generation failed" };
  }
  return result;
}

export function extractUsage(ctx) {
  return { image_count: Number((ctx.requestBody || {}).n) || 1, resolution: imageResolution((ctx.requestBody || {}).resolution) };
}

export function extractUsageOnComplete(ctx, result, body) {
  const facts = { image_count: imageCount(body) };
  // Older tasks did not persist resolution. Keep their historical usage
  // unchanged instead of inventing a verified tariff fact for them.
  if (record(ctx.state) && ctx.state.resolution !== undefined) {
    facts.resolution = imageResolution(ctx.state.resolution);
  }
  return facts;
}

export function buildQueryRequest(ctx) {
  return {
    url: ctx.baseUrl + "/v1/images/generations/" + encodeURIComponent(ctx.taskId),
    method: "GET",
    headers: { Authorization: "Bearer " + ctx.apiKey, Accept: "application/json" },
  };
}

export function parseTaskResult(ctx, body) {
  if (!record(body) || body.object !== "generation.task" || body.id !== ctx.taskId) {
    return { status: "UNKNOWN", reason: "unrecognized image task" };
  }
  const progress = Number(body.progress);
  const pct = Number.isFinite(progress) ? Math.max(0, Math.min(100, progress)) + "%" : "0%";
  if (body.status === "completed") {
    const outputImages = publicResults(body, ctx.apiKey);
    if (outputImages.length === 0) return { status: "UNKNOWN", reason: "completed task has no image" };
    return { status: "SUCCESS", progress: "100%", remoteUrl: outputImages[0].url };
  }
  if (body.status === "failed") {
    return { status: "FAILURE", progress: "100%", reason: "Image generation failed" };
  }
  if (body.status === "queued" || body.status === "pending") return { status: "SUBMITTED", progress: pct };
  if (body.status === "in_progress") return { status: "IN_PROGRESS", progress: pct };
  return { status: "UNKNOWN", reason: "unrecognized image status" };
}

function response(task) {
  const data = record(task.data) ? task.data : {};
  const outputImages = publicResults(data);
  // UNKNOWN is never presented as a terminal failure or a fresh queued task.
  // The host can retain a preceding status after an unrecognized poll.
  let status = "unknown";
  if (task.status === "SUCCESS" && data.status === "completed" && outputImages.length > 0) status = "completed";
  else if (task.status === "FAILURE" && data.status === "failed") status = "failed";
  else if (task.status === "IN_PROGRESS" && data.status === "in_progress") status = "in_progress";
  else if (task.status === "SUBMITTED" && (data.status === "queued" || data.status === "pending")) status = "queued";
  const progress = Number(String(task.progress || "").replace("%", ""));
  return {
    id: task.task_id,
    object: "generation.task",
    model: "gpt-image-2",
    status,
    progress: status === "completed" ? 100 : Number.isFinite(progress) ? progress : 0,
    created_at: Number.isFinite(task.created_at) && task.created_at >= 0 ? task.created_at : 0,
    ...(status === "completed" ? { result: { data: outputImages } } : {}),
    ...(status === "failed" ? { error: { code: "generation_failed", message: "Image generation failed" } } : {}),
  };
}

export const native = {
  decodeSubmit(ctx) {
    if (!ctx.body || ctx.body.kind !== "json" || !record(ctx.body.value)) throw new Error("JSON body required");
    const body = ctx.body.value;
    if (body.model !== "yunshu-internal-gpt-image-2" || typeof body.prompt !== "string" || !body.prompt.trim() || body.prompt.length > 32000) {
      throw new Error("gpt-image-2 and a prompt are required");
    }
    if (body.n !== undefined && body.n !== 1) throw new Error("only one image per task is supported");
    const ratio = imageAspectRatio(body);
    if (body.response_format !== undefined && body.response_format !== "url") throw new Error("response_format must be url");
    const references = referenceImages(body);
    const requestBody = { model: "yunshu-internal-gpt-image-2", prompt: body.prompt, n: 1, resolution: imageResolution(body.resolution), response_format: "url" };
    if (ratio !== undefined) requestBody.size = ratio;
    if (references !== undefined) requestBody.reference_images = references;
    return { kind: "submit", model: "yunshu-internal-gpt-image-2", action: "generate", requestBody };
  },
  renderSubmit(ctx, task) {
    return response(task);
  },
  renderTask(ctx, task) {
    return response(task);
  },
  error() {
    return { error: { code: "toapis_image_error", message: "Image request could not be completed; check the existing task before submitting again" } };
  },
};
